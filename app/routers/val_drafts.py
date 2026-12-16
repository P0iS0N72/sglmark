"""Черновики отчётов валидации — снимок сканов сохраняется на сервере сразу.

Браузер шлёт снимок после каждого скана (PUT /api/val-drafts/{id}); сервер
заодно ищет новые коды в других отчётах и черновиках и возвращает предупреждения.
Черновик удаляется при сохранении отчёта; забытые — через DRAFT_KEEP_DAYS.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta

from fastapi import APIRouter, Query
from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core.fastjson import dumps as _jdumps, loads as _jloads
from app.core.fastjson import FastRoute
from app.core.authz import require_role
from app.core.config import TZ
from app.core import cluster
from app.core.db import changed as db_changed, db_read, in_list, pg_engine, write_lock
from app.core.logging_setup import get_logger
from app.services.doc_link import km_key
from app.stores import state

log = get_logger("sglmark.val_drafts")

router = APIRouter(route_class=FastRoute, prefix="/api/val-drafts", tags=["val-drafts"])

DRAFT_KEEP_DAYS = 2
MAX_DRAFT_BYTES = 8 * 1024 * 1024

_idx_lock = threading.Lock()
# Закрытые черновики: запоздавший снимок не должен воскресить черновик
# уже сохранённого отчёта.
_closed: dict = {}            # id → время закрытия (timestamp)
_CLOSED_TTL = 24 * 3600
_idx: dict | None = None      # id → {"login": str, "keys": set, "label": str, "at": str}


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("drafts"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS val_drafts (
                id          TEXT PRIMARY KEY,
                login       TEXT NOT NULL DEFAULT '',
                updated_at  TEXT NOT NULL,
                n           INTEGER NOT NULL DEFAULT 0,
                label       TEXT NOT NULL DEFAULT '',
                data        TEXT NOT NULL,
                -- рабочее место (браузер): под одной учёткой работают на разных
                -- ПК, черновик восстанавливается только там, где его начали
                device      TEXT NOT NULL DEFAULT ''
            )
        """))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_vd_login ON val_drafts (login)"))
        # закрытые (сохранённые или удалённые) черновики — чтобы запоздалый
        # снимок из другой вкладки не создал их заново, в том числе после
        # перезапуска сервера
        conn.execute(_sql("CREATE TABLE IF NOT EXISTS val_drafts_closed (id TEXT PRIMARY KEY, at TEXT NOT NULL)"))


try:
    _ensure_schema()
except SQLAlchemyError as _exc:  # не роняем приложение из-за черновиков
    log.error(f"[DRAFT] таблица черновиков не создана: {_exc}")


def _now() -> str:
    return datetime.now(TZ).isoformat()


def _ok_codes(st: dict) -> list:
    """Провалидированные коды снимка (для индекса дублей)."""
    ok = st.get("okMap") or {}
    rows = st.get("rows")
    out = []
    for k, v in ok.items():
        if not v:
            continue
        code = v if isinstance(v, str) else ""
        if rows and not code:
            try:
                code = (rows[int(k)] or {}).get("code", "")
            except (ValueError, IndexError, TypeError):
                code = ""
        if code:
            out.append(code)
    return out


def _label(st: dict) -> str:
    name = ""
    for r in st.get("rows") or []:
        if isinstance(r, dict) and r.get("name"):
            name = r["name"]
            break
    return str(name or st.get("dlName") or "")[:200]


def _index() -> dict:
    """Индекс кодов всех черновиков — строится один раз из базы."""
    global _idx
    with _idx_lock:
        cur = _idx
    if cur is not None:
        if _dirty:
            _refresh_dirty(cur)
        return cur
    with _idx_lock:
        if _idx is not None:
            return _idx
        idx = {}
        try:
            # noinspection PyTypeChecker
            with db_read() as conn:
                rows = conn.execute(_sql("SELECT id, login, updated_at, label, data FROM val_drafts")).fetchall()
            for r in rows:
                try:
                    st = _jloads(r[4] or "{}")
                except ValueError:
                    st = {}
                idx[r[0]] = {"login": r[1] or "", "at": r[2], "label": r[3] or "",
                             "keys": {km_key(c) for c in _ok_codes(st) if km_key(c)}}
        except SQLAlchemyError as e:
            log.warning(f"[DRAFT] индекс черновиков не построен: {e}")
        _idx = idx
        return _idx


_dirty: set = set()           # черновики, изменённые другим процессом


def _remote_change(ids) -> None:
    """Черновики изменены другим процессом — индекс поправится при обращении."""
    global _idx
    with _idx_lock:
        if _idx is None:
            return
        if ids is None:
            _idx = None            # перестроится при обращении
            _dirty.clear()
            return
        _dirty.update(ids)


def _refresh_dirty(idx: dict) -> None:
    """Перечитать изменённые другим процессом черновики в индекс."""
    with _idx_lock:
        ids = list(_dirty)
        _dirty.clear()
    if not ids:
        return
    params: dict = {}
    cond = in_list("i", ids, params)
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            rows = conn.execute(_sql(f"SELECT id, login, updated_at, label, data FROM val_drafts WHERE id {cond}"),
                                params).fetchall()
    except SQLAlchemyError as e:
        log.warning(f"[DRAFT] индекс черновиков не обновлён: {e}")
        with _idx_lock:
            _dirty.update(ids)
        return
    found = {}
    for r in rows:
        try:
            st = _jloads(r[4] or "{}")
        except ValueError:
            st = {}
        found[r[0]] = {"login": r[1] or "", "at": r[2], "label": r[3] or "",
                       "keys": {km_key(c) for c in _ok_codes(st) if km_key(c)}}
    with _idx_lock:
        for i in ids:
            if i in found:
                idx[i] = found[i]
            else:
                idx.pop(i, None)


cluster.on_change("drafts", _remote_change)
cluster.on_full_reload(lambda: _remote_change(None))


def _prune() -> None:
    cutoff = (datetime.now(TZ) - timedelta(days=DRAFT_KEEP_DAYS)).isoformat()
    try:
        # noinspection PyTypeChecker
        with write_lock("drafts"), pg_engine.begin() as conn:
            gone = [r[0] for r in conn.execute(_sql("SELECT id FROM val_drafts WHERE updated_at < :c"),
                                               {"c": cutoff}).fetchall()]
            if gone:
                conn.execute(_sql("DELETE FROM val_drafts WHERE updated_at < :c"), {"c": cutoff})
                db_changed("drafts", gone, conn)
            conn.execute(_sql("DELETE FROM val_drafts_closed WHERE at < :c"), {"c": cutoff})
        if gone:
            idx = _index()
            with _idx_lock:
                for i in gone:
                    idx.pop(i, None)
    except SQLAlchemyError as e:
        log.warning(f"[DRAFT] очистка старых черновиков не выполнена: {e}")


def _sess_label(sid: str) -> str:
    with state.val_sessions_lock:
        s = next((x for x in state.val_sessions if str(x.get("id", "")) == str(sid)), None)
    if not s:
        return ""
    dt = str(s.get("date") or "")[:16].replace("T", " ")
    return f"отчёт {s.get('dlName') or ''} от {dt}".replace("  ", " ").strip()


def _fmt_at(iso: str) -> str:
    try:
        d = datetime.fromisoformat(str(iso))
        if d.tzinfo is not None:
            d = d.astimezone(TZ)
        return d.strftime("%d.%m %H:%M")
    except (ValueError, TypeError):
        return str(iso or "")[:16].replace("T", " ")


def _check_dups(draft_id: str, codes: list, saved_sess_id: str) -> list:
    """Где ещё провалидированы эти коды: сохранённые отчёты и чужие черновики.

    Свой черновик и свой сохранённый отчёт (saved_sess_id) не считаются."""
    want = {}
    for c in codes[:2000]:
        k = km_key(c)
        if k and k not in want:
            want[k] = c
    if not want:
        return []
    out, seen = [], set()
    # 1) сохранённые отчёты — по журналу кодов
    try:
        keys = list(want)
        # noinspection PyTypeChecker
        with db_read() as conn:
            step = 20000
            for i in range(0, len(keys), step):
                params: dict = {}
                cond = in_list("k", keys[i:i + step], params)
                rows = conn.execute(_sql(
                    f"SELECT km_key, detail, login, at FROM km_events "
                    f"WHERE event = 'val' AND km_key {cond}"), params).fetchall()
                for r in rows:
                    if str(r[1] or "") == str(saved_sess_id or "") or r[0] in seen:
                        continue
                    seen.add(r[0])
                    lbl = _sess_label(str(r[1] or ""))
                    out.append({"code": want[r[0]], "where": lbl or "сохранённый отчёт валидации",
                                "login": r[2] or "", "at": _fmt_at(r[3])})
    except SQLAlchemyError as e:
        log.warning(f"[DRAFT] проверка по журналу кодов не выполнена: {e}")
    # 2) чужие незавершённые черновики
    idx = _index()
    with _idx_lock:
        items = [(i, d) for i, d in idx.items() if i != draft_id]
    for k, c in want.items():
        if k in seen:
            continue
        for i, d in items:
            if k in d["keys"]:
                seen.add(k)
                out.append({"code": c, "where": "незавершённый отчёт" + (f" «{d['label']}»" if d["label"] else ""),
                            "login": d["login"], "at": _fmt_at(d["at"])})
                break
    return out


def close_draft(draft_id) -> None:
    """Отчёт сохранён — черновик удаляется сразу и больше не создаётся."""
    if not draft_id:
        return
    draft_id = str(draft_id)[:80]
    now = time.time()
    with _idx_lock:
        _closed[draft_id] = now
        for k in [k for k, t in _closed.items() if now - t > _CLOSED_TTL]:
            _closed.pop(k, None)
    try:
        # noinspection PyTypeChecker
        with write_lock("drafts"), pg_engine.begin() as conn:
            conn.execute(_sql("INSERT INTO val_drafts_closed (id, at) VALUES (:id, :at) "
                              "ON CONFLICT(id) DO UPDATE SET at = excluded.at"), {"id": draft_id, "at": _now()})
    except SQLAlchemyError as e:
        log.warning(f"[DRAFT] отметка закрытия {draft_id} не сохранена: {e}")
    _delete_row(draft_id)


def _is_closed(draft_id: str) -> bool:
    with _idx_lock:
        if draft_id in _closed:
            return True
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            return conn.execute(_sql("SELECT 1 FROM val_drafts_closed WHERE id = :id"),
                                {"id": draft_id}).fetchone() is not None
    except SQLAlchemyError:
        return False


@router.put("/{draft_id}")
def save_draft(draft_id: str, body: dict):
    """Снимок черновика + проверка новых кодов по всем операторам."""
    draft_id = str(draft_id)[:80]
    if _is_closed(draft_id):
        return {"ok": True, "closed": True, "dups": []}
    st = body.get("state") or {}
    login = str(body.get("login") or "")[:80]
    device = str(body.get("device") or "")[:80]
    data = _jdumps(st)
    if len(data) > MAX_DRAFT_BYTES:
        return {"ok": False, "error": "Черновик слишком большой"}
    codes = _ok_codes(st)
    now = _now()
    try:
        # noinspection PyTypeChecker
        with write_lock("drafts"), pg_engine.begin() as conn:
            conn.execute(_sql(
                "INSERT INTO val_drafts (id, login, device, updated_at, n, label, data) "
                "VALUES (:id, :l, :dv, :u, :n, :lb, :d) "
                "ON CONFLICT(id) DO UPDATE SET login = excluded.login, device = excluded.device, "
                "updated_at = excluded.updated_at, n = excluded.n, label = excluded.label, data = excluded.data"),
                {"id": draft_id, "l": login, "dv": device, "u": now, "n": len(codes), "lb": _label(st), "d": data})
            db_changed("drafts", [draft_id], conn)
    except SQLAlchemyError as e:
        log.error(f"[DRAFT] черновик {draft_id} не сохранён: {e}")
        return {"ok": False, "error": "Не удалось сохранить черновик"}
    idx = _index()
    with _idx_lock:
        idx[draft_id] = {"login": login, "at": now, "label": _label(st),
                         "keys": {km_key(c) for c in codes if km_key(c)}}
    dups = []
    new_codes = body.get("newCodes") or []
    if new_codes:
        dups = _check_dups(draft_id, [str(c) for c in new_codes], str(st.get("savedSessId") or ""))
    return {"ok": True, "savedAt": now, "dups": dups}


@router.get("")
def list_drafts(login: str = "", device: str = "", actor: str = "", all_: bool = Query(False, alias="all")):
    """Черновики пользователя на этом рабочем месте (без содержимого).
    all=1 — все, только админу."""
    _prune()
    q = "SELECT id, login, updated_at, n, label FROM val_drafts"
    params = {}
    if all_:
        require_role(actor, "admin")
    else:
        q += " WHERE login = :l AND device = :dv"
        params["l"] = login
        params["dv"] = device
    q += " ORDER BY updated_at DESC"
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            rows = conn.execute(_sql(q), params).fetchall()
    except SQLAlchemyError as e:
        return {"ok": False, "error": str(e), "items": []}
    return {"ok": True, "items": [{"id": r[0], "login": r[1], "updatedAt": r[2], "n": r[3], "label": r[4]}
                                  for r in rows]}


@router.get("/{draft_id}")
def get_draft(draft_id: str):
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            r = conn.execute(_sql("SELECT id, login, updated_at, data FROM val_drafts WHERE id = :id"),
                             {"id": draft_id}).fetchone()
    except SQLAlchemyError as e:
        return {"ok": False, "error": str(e)}
    if not r:
        return {"ok": False, "error": "Черновик не найден"}
    try:
        st = _jloads(r[3] or "{}")
    except ValueError:
        st = {}
    return {"ok": True, "id": r[0], "login": r[1], "updatedAt": r[2], "state": st}


@router.delete("")
def delete_user_drafts(login: str = "", device: str = ""):
    """Удалить черновики пользователя на этом рабочем месте (кнопка «Удалить»
    в окне восстановления)."""
    if not login:
        return {"ok": False, "error": "login обязателен"}
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            ids = [r[0] for r in conn.execute(_sql("SELECT id FROM val_drafts WHERE login = :l AND device = :dv"),
                                              {"l": login, "dv": device}).fetchall()]
    except SQLAlchemyError as e:
        return {"ok": False, "error": str(e)}
    for i in ids:
        close_draft(i)
    return {"ok": True, "deleted": len(ids)}


@router.delete("/{draft_id}")
def delete_draft(draft_id: str):
    """Удалить черновик; запоздалые снимки с этим id больше его не создадут."""
    close_draft(draft_id)
    return {"ok": True}


def _delete_row(draft_id: str):
    try:
        # noinspection PyTypeChecker
        with write_lock("drafts"), pg_engine.begin() as conn:
            conn.execute(_sql("DELETE FROM val_drafts WHERE id = :id"), {"id": draft_id})
            db_changed("drafts", [draft_id], conn)
    except SQLAlchemyError as e:
        return {"ok": False, "error": str(e)}
    idx = _index()
    with _idx_lock:
        idx.pop(draft_id, None)
    return {"ok": True}
