"""Уведомления для администратора («колокольчик» в верхней панели).

Своего хранилища нет: список собирается на лету из рабочих данных (истории
отправок, остаток КМ, каталог, журнал операций). Отметки «прочитано» браузер
хранит локально по устойчивому id пункта. Доступ — только admin.
"""
from __future__ import annotations

import re
import threading
import time
from datetime import datetime, timedelta

from fastapi import APIRouter
from sqlalchemy.exc import SQLAlchemyError

from app.core.fastjson import FastRoute
from app.core import pool_store
from app.core.authz import require_role
from app.core.config import OPS_LOG_F, TZ
from app.core.db import load as _db_load
from app.core import hist_store
from app.stores import state
from app.routers import shop_reports

router = APIRouter(route_class=FastRoute, prefix="/api", tags=["notifications"])

# За сколько дней до «сгорания» кодов предупреждать — как _KM_EXPIRY_WARN_DAYS в pool.py.
_EXPIRY_WARN_DAYS = 7

# Глубина просмотра отправок в ГИС МТ, дней.
_SEND_LOOKBACK_DAYS = 7

# Про токены СУЗ не предупреждаем: они обновляются автоматически.

# Работа операторов — за последние сутки.
_ACTIVITY_HOURS = 24
# Лимит на каждый вид событий, чтобы один вид не вытеснял остальные.
_ACTIVITY_MAX_PER_KIND = 50
# Общий потолок списка активности.
_ACTIVITY_MAX = 150


def _local_iso(iso: str) -> str:
    """Время события в одной таймзоне приложения.

    Браузер пишет время в UTC («…Z»), сервер — в местной зоне; без приведения
    сортировка строк не хронологическая.
    """
    try:
        dt = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TZ)
    return dt.astimezone(TZ).isoformat()


def _item(nid: str, level: str, title: str, text: str, section: str = "", at: str = "") -> dict:
    """Один пункт списка.

    nid — устойчивый id из сути события (по нему браузер помнит «прочитано»).
    level — "error" | "warn" | "success" | "info"; section — раздел по нажатию;
    at — время события (ISO), у состояний вроде сгорающих кодов пусто.
    """
    return {"id": nid, "level": level, "title": title, "text": text,
            "section": section, "at": at}


def _recent(records: list, days: int) -> list:
    cutoff = datetime.now(TZ) - timedelta(days=days)
    out = []
    for r in records:
        try:
            if datetime.fromisoformat(r.get("createdAt", "")) >= cutoff:
                out.append(r)
        except (ValueError, TypeError):
            continue
    return out


def _send_problems() -> list:
    """Документы, ушедшие в ГИС МТ неудачно или без ответа.

    UNKNOWN — ответ не получен, документ мог быть принят: нужна ручная сверка.
    """
    out = []
    for kind, what, section in (
        ("util", "Отчёт о нанесении", "hist-util"),
        ("circ", "Ввод в оборот", "hist-circ"),
        ("withdraw", "Вывод из оборота", "hist-withdraw"),
    ):
        # Облегчённые записи: для статуса тело и коды не нужны.
        hist = hist_store.list_docs(kind, light=True, limit=100)
        for r in _recent(hist, _SEND_LOOKBACK_DAYS):
            status = str(r.get("status", ""))
            name = r.get("name") or r.get("gtin") or "—"
            if status == "UNKNOWN":
                out.append(_item(
                    f"send-unknown-{r.get('id')}", "error",
                    f"{what}: ответ ГИС МТ не получен",
                    f"{name}, {r.get('count', 0)} КМ. Документ мог быть принят — "
                    f"сверьтесь в ГИС МТ перед повторной отправкой.",
                    section, r.get("createdAt", "")))
            elif status in ("FAILED", "REJECTED", "CHECKED_NOT_OK", "PARSE_ERROR"):
                out.append(_item(
                    f"send-failed-{r.get('id')}", "error",
                    f"{what}: документ не принят",
                    f"{name}, {r.get('count', 0)} КМ.", section, r.get("createdAt", "")))
    return out


# Окончательные статусы приёма документа; промежуточные не показываем.
_FINAL_OK = {
    "util": ("SUCCESS",),
    "circ": ("CHECKED_OK",),
    "withdraw": ("CHECKED_OK",),
}


def _doc_finals() -> list:
    """Документы, по которым ГИС МТ дал окончательный положительный ответ.

    В тексте — номенклатура, чтобы было видно, какая партия прошла.
    """
    out = []
    for kind, what, section in (
        ("util", "Нанесение", "hist-util"),
        ("circ", "Ввод в оборот", "hist-circ"),
        ("withdraw", "Вывод из оборота", "hist-withdraw"),
    ):
        for r in _recent(hist_store.list_docs(kind, light=True, limit=100), _SEND_LOOKBACK_DAYS):
            if str(r.get("status", "")) not in _FINAL_OK[kind]:
                continue
            name = r.get("name") or r.get("gtin") or "—"
            # Групповой документ — не выдаём первый товар за всю партию.
            if int(r.get("gtinCount") or 0) > 1:
                name += f" и ещё {int(r['gtinCount']) - 1}"
            done = {"util": "нанесение подтверждено",
                    "circ": "партия в обороте",
                    "withdraw": "партия выведена из оборота"}[kind]
            out.append(_item(
                f"doc-ok-{kind}-{r.get('id')}", "success", f"{what}: документ принят",
                f"{name}, {r.get('count', 0)} КМ — {done}.",
                section, r.get("createdAt", "")))
    return out


def _disk_problems() -> list:
    """Мало места на диске с базой — запись скоро остановится."""
    from app.core.diskspace import disk_info, fmt_gb
    d = disk_info()   # ошибки перехватывает сама (ok=False)
    if not d.get("ok") or d["level"] == "ok":
        return []
    crit = d["level"] == "error"
    text = (f"Свободно {fmt_gb(d['free'])} из {fmt_gb(d['total'])} ({d['freePct']}%). "
            + ("Когда место кончится, сканы, отчёты и документы перестанут сохраняться. "
               if crit else "")
            + "Освободите место на сервере или очистите старые данные в «Настройки → БД».")
    return [_item(f"disk-{d['level']}", d["level"],
                  "Критически мало места на диске" if crit else "Заканчивается место на диске",
                  text, "settings:db")]


def _pool_problems() -> list:
    """Коды, которые скоро сгорят, и позиции ниже минимального остатка."""
    out = []
    cards = {c.get("gtin", ""): c for c in state.catalog_db if c.get("gtin")}
    available: dict[str, int] = {}
    for b in pool_store.batch_stats():
        gtin, count = b["gtin"], b["count"]
        if gtin and count:
            available[gtin] = available.get(gtin, 0) + count

    # Сгорающие коды — по партиям и порогам 7/3/1 день; у порога свой id,
    # поэтому при переходе через порог уведомление снова непрочитанное.
    from app.routers.pool import expiring_batches
    for b in expiring_batches(_EXPIRY_WARN_DAYS):
        d = b["daysLeft"]
        when = "сегодня" if d <= 0 else ("завтра" if d == 1 else f"через {d} {_days_word(d)}")
        exp = b["expiresAt"][:10]
        exp_ru = f"{exp[8:10]}.{exp[5:7]}" if len(exp) == 10 else ""
        ordered = str(b["orderedAt"])[:10]
        ordered_ru = f"{ordered[8:10]}.{ordered[5:7]}" if len(ordered) == 10 else ""
        out.append(_item(
            f"pool-exp-{b['gtin']}-{ordered}-{b['stage']}",
            "error" if b["stage"] <= 3 else "warn",
            "Коды сгорают " + when,
            f"{b['name']}: {b['count']} шт. из заказа от {ordered_ru} — срок до {exp_ru}. "
            f"Выдавайте их первыми: остаток отдаётся по порядку заказа.",
            "stock"))

    for gtin, card in cards.items():
        # Порог из карточки, иначе DEFAULT_MIN_STOCK — но только для товаров,
        # которые есть в остатке, чтобы не предупреждать по всему каталогу.
        explicit = int(card.get("minStock") or 0)
        low = explicit or DEFAULT_MIN_STOCK
        have = available.get(gtin, 0)
        if not explicit and have <= 0:
            continue
        if have < low:
            out.append(_item(
                f"pool-low-{gtin}-{have}", "warn", "Остаток КМ ниже минимума",
                f"{card.get('name') or gtin}: в запасе {have} шт. при минимуме {low}. "
                f"Пора заказывать.",
                "orders"))
    return out


DEFAULT_MIN_STOCK = 500


def _days_word(n: int) -> str:
    n = abs(n) % 100
    if 10 < n < 20:
        return "дней"
    n %= 10
    return "день" if n == 1 else ("дня" if 1 < n < 5 else "дней")


def _session_goods_name(sess: dict, cards: dict) -> str:
    """Товар отчёта валидации.

    Сначала строки отчёта и каталог, затем dlName: без выгрузки в dlName
    лежит метка способа («КМ без выгрузки»), а не товар.
    """
    for row in (sess.get("report") or []):
        if row.get("name"):
            return row["name"]
    for row in (sess.get("report") or []):
        gtin = row.get("gtin")
        if gtin:
            card = cards.get(gtin)
            return (card or {}).get("name") or gtin
    return sess.get("dlName") or "—"


def _operator_activity() -> list:
    """Работа операторов за сутки: выгрузки с весов, отчёты валидации, печать, загрузка.

    Уровень info — идут в списке последними.
    """
    cutoff = datetime.now(TZ) - timedelta(hours=_ACTIVITY_HOURS)
    cards = {c.get("gtin", ""): c for c in state.catalog_db if c.get("gtin")}
    # Каждый вид — в свой список (см. _ACTIVITY_MAX_PER_KIND).
    downloads: list = []
    sessions: list = []

    def _fresh(iso: str) -> bool:
        loc = _local_iso(iso)
        return bool(loc) and datetime.fromisoformat(loc) >= cutoff

    for d in state.downloads_db[:_ACTIVITY_MAX_PER_KIND * 4]:
        if len(downloads) >= _ACTIVITY_MAX_PER_KIND:
            break
        if not _fresh(d.get("createdAt", "")):
            continue
        # fileType = 0 — запись валидации «без выгрузки», не выгрузка с весов.
        if not int(d.get("fileType") or 0):
            continue
        who = d.get("user_login") or "—"
        device = d.get("device") or "весы"
        grams = int(d.get("totalWeight") or 0)
        weight = f", {grams / 1000:.3f} кг" if grams else ""
        # Товар хранится в строках (в выгрузке он один): имя или каталог по GTIN.
        goods = ""
        for r in (d.get("records") or []):
            goods = str(r.get("name") or "").strip()
            if goods:
                break
            gtin = str(r.get("gtin") or "").strip()
            if gtin:
                goods = (cards.get(gtin) or {}).get("name") or gtin
                break
        downloads.append(_item(
            f"dl-{d.get('id')}", "info", "Выгрузка с весов",
            f"{who}: {goods or '—'}, {d.get('count', 0)} КМ{weight} → {device}.",
            "hist-dl", _local_iso(d.get("createdAt", ""))))

    for s_ in state.val_sessions[:_ACTIVITY_MAX_PER_KIND * 4]:
        if len(sessions) >= _ACTIVITY_MAX_PER_KIND:
            break
        if not _fresh(s_.get("date", "")):
            continue
        who = s_.get("user_login") or "—"
        name = _session_goods_name(s_, cards)
        ok = int(s_.get("okCount") or 0)
        fails = int(s_.get("failCount") or 0)
        tail = f", ошибок {fails}" if fails else ""
        sessions.append(_item(
            f"vs-{s_.get('id')}", "info", "Сохранён отчёт валидации",
            f"{who}: {name}, проверено {ok} КМ{tail}.",
            "hist-valrep", _local_iso(s_.get("date", ""))))

    out = downloads + sessions + _oplog_activity(cutoff)

    # Свежие сверху по времени события (ISO в одной таймзоне — строки
    # сортируются хронологически); без времени — вниз.
    out.sort(key=lambda i: i.get("at") or "", reverse=True)
    return out[:_ACTIVITY_MAX]


# Действия журнала операций для колокольчика → раздел по нажатию.
_OPLOG_WATCH = {
    "Печать этикеток": "labels",
    "Загрузка КМ в весы": "upload",
    "Загрузка КМ в весы (файл)": "upload",
}


# «…: 1 шт. × 1 (шаблон → принтер)» — одна этикетка, в уведомления не попадает.
_SINGLE_PRINT_RE = re.compile(r": 1 шт\. × 1 \(")


def _oplog_activity(cutoff) -> list:
    out = []
    for e in _db_load(OPS_LOG_F, [])[:_ACTIVITY_MAX * 6]:
        section = _OPLOG_WATCH.get(e.get("action"))
        if not section:
            continue
        if _SINGLE_PRINT_RE.search(str(e.get("details") or "")):
            continue   # поштучная печать (весы «Тензо-М») — не шумим в колокольчике
        ts = e.get("ts", "")
        try:
            if datetime.fromisoformat(ts) < cutoff:
                break   # журнал отсортирован свежими вперёд — дальше только старее
        except (ValueError, TypeError):
            continue
        out.append(_item(
            f"op-{ts}-{e.get('user', '')}", "info", e.get("action", ""),
            f"{e.get('user') or '—'}: {e.get('details', '')}",
            section, _local_iso(ts) or ts))
    return out


def _circ_queue_items() -> list:
    """Очередь ввода в оборот (пакетная отправка): что ушло, что не ушло, что
    застряло. Записи очереди живут 3 дня (circ_queue.KEEP_DAYS)."""
    try:
        from app.services import circ_queue
        rows = circ_queue.list_items()
    except (ImportError, SQLAlchemyError, OSError, TypeError, ValueError):
        return []   # уведомления вспомогательные: нет очереди — нет и строк
    out = []
    now = datetime.now(TZ)
    for q in rows:
        st, name = q.get("state"), q.get("name") or "отчёт валидации"
        at = _local_iso(q.get("doneAt") or q.get("createdAt") or "")
        if st == "sent":
            out.append(_item(f"cq-ok-{q.get('id')}", "success", "Ввод в оборот отправлен из очереди",
                             f"{name}: нанесение подтверждено, документ {str(q.get('docId') or '')[:12]} отправлен.",
                             "hist-valrep", at))
        elif st == "error":
            out.append(_item(f"cq-err-{q.get('id')}", "error", "Ввод в оборот из очереди не отправлен",
                             f"{name}: {q.get('error') or 'ошибка'}. Отправьте вручную кнопкой «Оборот».",
                             "hist-valrep", at))
        elif st == "wait":
            try:
                age_h = (now - datetime.fromisoformat(q.get("createdAt") or "")).total_seconds() / 3600
            except (TypeError, ValueError):
                age_h = 0
            if q.get("checkError"):
                out.append(_item(f"cq-link-{q.get('id')}-{int(age_h)}", "warn", "Очередь ввода в оборот: нет связи с СУЗ",
                                 f"{name}: статус нанесения не получен — {q.get('checkError')}. Проверьте подключение СУЗ.",
                                 "settings", _local_iso(q.get("checkedAt") or "")))
            elif age_h >= 2:
                out.append(_item(f"cq-slow-{q.get('id')}-{int(age_h)}", "warn", "Ввод в оборот долго ждёт нанесения",
                                 f"{name}: ГИС МТ не подтверждает нанесение {int(age_h)} ч"
                                 f" (статус {q.get('utilStatus') or '—'}).", "hist-valrep", at))
    return out


# Общая часть списка одинакова для всех администраторов, а колокольчик
# опрашивает каждый открытый браузер: считаем её не чаще раза в _SHARED_TTL с.
_SHARED_TTL = 20
_shared = {"at": 0.0, "head": [], "tail": []}
_shared_lock = threading.Lock()


def _shared_items() -> tuple[list, list]:
    """(проблемы и итоги документов, активность операторов) — общие для всех."""
    with _shared_lock:
        if time.monotonic() - _shared["at"] >= _SHARED_TTL:
            _shared["head"] = (_disk_problems() + _send_problems() + _pool_problems() + _doc_finals()
                               + _circ_queue_items())
            _shared["tail"] = _operator_activity()
            _shared["at"] = time.monotonic()
        return list(_shared["head"]), list(_shared["tail"])


@router.get("/notifications")
def notifications(actor: str = ""):
    """Список уведомлений: ошибки, предупреждения, принятые документы, активность."""
    require_role(actor, "admin")
    user = next((u for u in state.users_db if u.get("login") == actor), {})
    head, tail = _shared_items()
    from app.routers import tsd_admin
    try:
        reqs = tsd_admin.notify_items()
    except (SQLAlchemyError, OSError, TypeError, ValueError):
        reqs = []      # уведомления вспомогательные
    items = reqs + head + shop_reports.notify_items(user) + tail
    order = {"error": 0, "warn": 1, "success": 2, "info": 3}
    items.sort(key=lambda i: order.get(i["level"], 3))
    return {"ok": True, "items": items}
