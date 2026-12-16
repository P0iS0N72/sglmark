"""Состояние системы — один экран для администратора: сборка, печать,
токены ГИС МТ, документы в обработке, «Меркурий», база, резервные копии, ТСД.

Каждая строка — {group, key, title, state, value, detail}; state:
ok — всё в порядке, warn — стоит посмотреть, bad — не работает, off — не настроено.
Всё читается из своей базы и памяти процесса — внешние системы не опрашиваются,
поэтому экран открывается сразу и его можно обновлять сколько угодно.
"""
from __future__ import annotations

import json
import os
import platform
import time
from datetime import datetime, timedelta

from fastapi import APIRouter
from sqlalchemy import text as _sql

from app.core.authz import require_role
from app.core.config import TZ
from app.core.db import WORKERS, db_read
from app.core.fastjson import FastRoute
from app.core.logging_setup import get_logger
from app.stores import state

log = get_logger("sglmark.system")

router = APIRouter(prefix="/api/system", tags=["system"], route_class=FastRoute)

_STARTED = time.time()
_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_BAD = ("FAILED", "REJECTED", "CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "CANCELLED")


def _now() -> datetime:
    return datetime.now(TZ)


def _dt(iso) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(iso or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=TZ)


def _when(iso) -> str:
    d = _dt(iso)
    return d.astimezone(TZ).strftime("%d.%m.%Y %H:%M") if d else ""


def _ago(iso) -> str:
    d = _dt(iso)
    if not d:
        return ""
    sec = max(0, int((_now() - d).total_seconds()))
    if sec < 90:
        return "только что"
    if sec < 3600:
        return f"{sec // 60} мин назад"
    if sec < 86400 * 2:
        return f"{sec // 3600} ч назад"
    return f"{sec // 86400} дн назад"


def _left(sec: int) -> str:
    if sec < 3600:
        return f"{max(0, sec) // 60} мин"
    if sec < 86400:
        return f"{sec // 3600} ч {sec % 3600 // 60} мин"
    return f"{sec // 86400} дн"


def _size(n: int) -> str:
    for unit, k in (("ГБ", 1 << 30), ("МБ", 1 << 20), ("КБ", 1 << 10)):
        if n >= k:
            return f"{n / k:.1f} {unit}".replace(".", ",")
    return f"{n} Б"


def _row(group: str, key: str, title: str, st: str, value: str, detail: str = "") -> dict:
    return {"group": group, "key": key, "title": title, "state": st, "value": value, "detail": detail}


def _safe(fn, group: str, key: str, title: str) -> list:
    """Строка не собралась — показываем ошибку вместо неё, экран не падает."""
    try:
        out = fn()
        return out if isinstance(out, list) else [out]
    except Exception as e:  # noqa: BLE001 — экран диагностики не должен падать
        log.warning("Состояние системы: %s: %s", key, e)
        return [_row(group, key, title, "bad", "Не удалось проверить", f"{type(e).__name__}: {e}")]


# ── Программа ──
def _build() -> list:
    from app.routers.tsd import APK_VERSION
    stamp = os.path.join(_ROOT, "static", "build-stamp.json")
    h, built = "", ""
    try:
        with open(stamp, encoding="utf-8") as f:
            h = str(json.load(f).get("js/app-core.min.js") or "")[:10]
        built = datetime.fromtimestamp(os.path.getmtime(stamp), TZ).isoformat()
    except (OSError, ValueError):
        pass
    up = int(time.time() - _STARTED)
    started = datetime.fromtimestamp(_STARTED, TZ).isoformat()
    return [
        _row("app", "build", "Сборка", "ok" if h else "warn", h or "нет отметки",
             (f"собрана {_when(built)} · " if built else "") + f"приложение ТСД {APK_VERSION}"),
        _row("app", "uptime", "Сервер работает", "ok", _left(up) if up >= 60 else "меньше минуты",
             f"с {_when(started)} · процессов: {WORKERS} · Python {platform.python_version()}"),
    ]


def _in_path(name: str) -> str:
    """Исполняемый файл по имени в PATH (с PATHEXT в Windows) — как main._find_in_path.
    Не shutil.which: в Windows до Python 3.12 он ошибается с путеподобным аргументом."""
    exts = [""]
    if os.name == "nt":
        exts = [e for e in os.environ.get("PATHEXT", ".EXE;.BAT;.CMD").split(os.pathsep) if e] + [""]
    for directory in os.environ.get("PATH", "").split(os.pathsep):
        for ext in exts:
            cand = os.path.join(directory, name + ext) if directory else ""
            if cand and os.path.isfile(cand) and os.access(cand, os.X_OK):
                return cand
    return ""


def _print() -> dict:
    from app.services.dm_bitmap import resolve_font_path, gs_binary_path
    font = resolve_font_path("")
    try:
        gs: str = str(gs_binary_path() or "")
    except RuntimeError:  # TreepoemError — Ghostscript не установлен
        gs = ""
    gs_ok = bool(gs) and (os.path.exists(gs) if os.path.sep in gs else bool(_in_path(gs)))
    miss = [n for n, ok in (("шрифт с кириллицей", bool(font)), ("Ghostscript", gs_ok)) if not ok]
    return _row("app", "print", "Печать этикеток", "bad" if miss else "ok",
                "не работает" if miss else "в порядке",
                ("нет: " + ", ".join(miss) + " — на этикетках пропадёт текст или коды") if miss
                else "шрифт с кириллицей и Ghostscript на месте")


# ── ГИС МТ ──
def _tokens() -> list:
    from app.routers.suz_auth import suz_token_status
    st = suz_token_status()
    out = []
    for key, title in (("trueApiToken", "Токен True API"), ("clientToken", "Токен СУЗ")):
        t = st.get(key) or {}
        if t.get("notConfigured"):
            out.append(_row("gis", key, title, "off", "не нужен", "заказов КМ через СУЗ нет"))
            continue
        if not t.get("present"):
            out.append(_row("gis", key, title, "bad", "нет токена", "получите его в «Подключение СУЗ» — нужна ЭЦП"))
            continue
        left = t.get("secondsLeft")
        fmt = t.get("format") or ""
        fmt_prefix = f"{fmt} · " if fmt else ""
        if left is None:
            out.append(_row("gis", key, title, "warn", "срок неизвестен", f"{fmt_prefix}обновится при следующей подписи"))
        elif left <= 0:
            out.append(_row("gis", key, title, "warn", "истёк", f"{fmt_prefix}истёк {_when(t.get('expiresAt'))} — "
                                                               "программа попросит подпись при отправке"))
        else:
            st_level = "warn" if fmt == "JWT" else ("ok" if left > 1800 else "warn")
            jwt_note = " (устаревший JWT)" if fmt == "JWT" else ""
            out.append(_row("gis", key, title, st_level, f"ещё {_left(left)}",
                            f"{fmt_prefix}до {_when(t.get('expiresAt'))}{jwt_note}"))
    return out


def _docs() -> list:
    from app.services.doc_link import FINAL_DOC_STATUSES, FINAL_UTIL_STATUSES
    now = _now()
    hour = (now - timedelta(hours=1)).isoformat()
    week = (now - timedelta(days=7)).isoformat()
    day = (now - timedelta(days=1)).isoformat()
    with db_read() as conn:
        stuck = 0
        for kind, final in (("util", FINAL_UTIL_STATUSES), ("circ", FINAL_DOC_STATUSES)):
            stuck += int(conn.execute(_sql(
                "SELECT COUNT(*) FROM doc_history WHERE kind = :k AND created_at < :h AND created_at > :w "
                "AND status <> ALL(CAST(:f AS text[]))"), {"k": kind, "h": hour, "w": week, "f": list(final)}).scalar() or 0)
        bad = conn.execute(_sql(
            "SELECT kind, COUNT(*) FROM doc_history WHERE created_at > :d AND status = ANY(CAST(:b AS text[])) "
            "GROUP BY kind"), {"d": day, "b": list(_BAD)}).fetchall()
    names = {"util": "нанесение", "circ": "ввод в оборот", "withdraw": "вывод из оборота"}
    n_bad = sum(int(r[1]) for r in bad)
    return [
        _row("gis", "pending", "Документы в обработке",
             "warn" if stuck else "ok", str(stuck) if stuck else "нет зависших",
             "ждут ответа ГИС МТ дольше часа — статус проверяется сам каждые полторы минуты" if stuck else ""),
        _row("gis", "rejected", "Отклонено за сутки", "warn" if n_bad else "ok",
             str(n_bad) if n_bad else "нет",
             ", ".join(f"{names.get(k, k)}: {n}" for k, n in bad) if n_bad else ""),
    ]


def _queue() -> dict:
    from app.services import circ_queue
    items = circ_queue.list_items()
    wait = sum(1 for x in items if x.get("state") == "wait")
    err = sum(1 for x in items if x.get("state") == "error")
    if err:
        return _row("gis", "queue", "Очередь ввода в оборот", "bad", f"ошибок: {err}",
                    "документы из очереди не ушли — отправьте их вручную из отчёта валидации"
                    + (f"; ждут: {wait}" if wait else ""))
    return _row("gis", "queue", "Очередь ввода в оборот", "ok",
                f"ждут нанесения: {wait}" if wait else "пусто",
                "отправятся сами после подтверждения нанесения" if wait else "")


# ── Меркурий ──
def _vetis() -> dict:
    from app.core import vsd_store
    from app.routers import vetis
    from app.routers.val_sessions import vsd_off, vsd_warning
    stamp = vetis.sync_stamp()
    n = vsd_store.count()
    val = f"обновлено {_ago(stamp)}" if stamp else "ВСД не загружались"
    if vsd_off():
        return _row("vetis", "vetis", "«Меркурий»", "off", "не настроен", "ВСД не подбираются к отчётам")
    warn = vsd_warning()
    if state.vetis_pwd_lost or vsd_store.sync_error():
        return _row("vetis", "vetis", "«Меркурий»", "bad", val, warn)
    return _row("vetis", "vetis", "«Меркурий»", "warn" if warn else "ok", val,
                warn or f"ВСД в базе: {n} · обновляются сами по расписанию")


# ── Данные ──
def _disk() -> list:
    from app.core.diskspace import disk_info
    d = disk_info()
    if not d.get("ok"):
        return [_row("data", "disk", "Место на диске", "bad", "не удалось узнать", d.get("error", ""))]
    lvl = {"ok": "ok", "warn": "warn"}.get(d.get("level"), "bad")
    return [
        _row("data", "disk", "Место на диске", lvl, f"{_size(d['free'])} свободно",
             f"из {_size(d['total'])} · {str(d.get('freePct')).replace('.', ',')}%"
             + (" — освободите место, иначе база перестанет записывать" if lvl != "ok" else "")),
        _row("data", "db", "База данных", "ok", _size(int(d.get("dbSize") or 0)), "PostgreSQL"),
    ]


def _backups() -> dict:
    from app.core import backups
    items = backups.list_backups()
    if not items:
        return _row("data", "backup", "Резервная копия", "bad", "ни одной",
                    "создайте копию в «БД» → «Резервные копии» и скачайте её на другой компьютер")
    last = items[0]
    d = _dt(last.get("created"))
    age = (_now() - d).total_seconds() / 3600 if d else 1e9
    st = "ok" if age < 36 else "warn" if age < 24 * 7 else "bad"
    return _row("data", "backup", "Резервная копия", st, _ago(last.get("created")),
                f"{_when(last.get('created'))} · {str(last.get('kindText') or last.get('kind')).lower()} · "
                f"{_size(int(last.get('size') or 0))} · всего копий: {len(items)}")


def _maint() -> dict:
    m = state.db_maintenance or {}
    last = m.get("lastRun", "")
    d = _dt(last)
    if not d:
        return _row("data", "maint", "Обслуживание базы", "off", "ещё не было", "запускается само по расписанию ночью")
    return _row("data", "maint", "Обслуживание базы", "ok" if (_now() - d).days < 10 else "warn", _when(last),
                str(m.get("lastResult") or "")[:200])


# ── Устройства ──
def _tsd() -> dict:
    from app.core import tsd_devices
    rows = tsd_devices.all_rows()
    if not rows:
        return _row("dev", "tsd", "ТСД", "off", "не подключались", "")
    now = _now()
    online = sum(1 for r in rows if (d := _dt(r.get("last_seen"))) and (now - d).total_seconds() < 900)
    pend = [r for r in rows if int(r.get("pending") or 0) > 0]
    old = [r for r in pend if (d := _dt(r.get("last_seen"))) and (now - d).total_seconds() > 3600 * 3]
    detail = ", ".join(f"{r.get('name') or r.get('id')}: {r.get('pending')}" for r in pend[:6])
    return _row("dev", "tsd", "ТСД", "warn" if old else "ok",
                f"{online} из {len(rows)} на связи",
                ("не переданы отчёты — " + detail) if pend else "все отчёты переданы")


def _val() -> dict:
    with state.val_sessions_lock:
        sess = list(state.val_sessions)
    req = sum(1 for s in sess if s.get("sendReq"))
    return _row("dev", "val", "Отчёты валидации", "warn" if req else "ok", str(len(sess)),
                f"запрошена отправка с ТСД: {req}" if req else "в списке на сервере")


_PARTS = (
    (_build, "app", "build", "Сборка"),
    (_print, "app", "print", "Печать этикеток"),
    (_tokens, "gis", "tokens", "Токены"),
    (_docs, "gis", "pending", "Документы"),
    (_queue, "gis", "queue", "Очередь ввода в оборот"),
    (_vetis, "vetis", "vetis", "«Меркурий»"),
    (_disk, "data", "disk", "Место на диске"),
    (_backups, "data", "backup", "Резервная копия"),
    (_maint, "data", "maint", "Обслуживание базы"),
    (_tsd, "dev", "tsd", "ТСД"),
    (_val, "dev", "val", "Отчёты валидации"),
)
_GROUPS = [{"key": "app", "title": "Программа", "icon": "ic-gear"},
           {"key": "gis", "title": "ГИС МТ", "icon": "ic-link"},
           {"key": "data", "title": "Данные", "icon": "ic-db"},
           {"key": "vetis", "title": "Ветеринария", "icon": "ic-doc"},
           {"key": "dev", "title": "Устройства и отчёты", "icon": "ic-tsd"}]


def status_data() -> dict:
    """Все проверки и итог — для экрана на ПК и панели администратора на ТСД."""
    rows: list = []
    for fn, group, key, title in _PARTS:
        rows += _safe(fn, group, key, title)
    worst = "bad" if any(r["state"] == "bad" for r in rows) else "warn" if any(r["state"] == "warn" for r in rows) else "ok"
    return {"ok": True, "state": worst, "at": _now().isoformat(), "groups": _GROUPS, "items": rows,
            "counts": {s: sum(1 for r in rows if r["state"] == s) for s in ("ok", "warn", "bad", "off")}}


@router.get("/status")
def system_status(actor: str = ""):
    require_role(actor, "admin")
    return status_data()
