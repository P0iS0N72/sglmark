"""Запас (пул) кодов маркировки.

КМ от СУЗ попадают в общий запас независимо от заказов; оператор берёт коды по
товару, старейшие первыми (FIFO), выданный код из запаса уходит. Хранится в своей
таблице БД (app/core/pool_store.py). Срок хранения — POOL_RETENTION_DAYS
от даты заказа.
"""
from __future__ import annotations
import math
import threading
import time
from datetime import datetime, timedelta

from fastapi import APIRouter, Query, Request

from app.core.fastjson import FastRoute
from app.core import pool_store
from app.core.config import CATALOG_F, POOL_RETENTION_DAYS, TZ
from app.core.db import save as _db_save
from app.core.oplog import log_op
from app.stores import state

router = APIRouter(route_class=FastRoute, prefix="/api/pool", tags=["pool"])


def add_to_pool(gtin: str, product_group: str, codes: list[str], ordered_at: str = "") -> None:
    """Добавляет коды в запас сразу после получения от СУЗ.

    ordered_at — дата создания заказа: от неё считаются FIFO и срок хранения
    (при дозапросе по старому заказу коды не должны «молодеть»).
    Нет даты или она некорректна — текущий момент."""
    if not codes:
        return
    ts = (ordered_at or "").strip()
    if ts:
        try:
            datetime.fromisoformat(ts)
        except (ValueError, TypeError):
            ts = ""
    if not ts:
        ts = datetime.now(TZ).isoformat()
    pool_store.add_codes(gtin, product_group, list(codes), ts)


# Срок брони кодов, мин; протухшие брони снимаются автоматически.
_RESERVATION_TTL_MIN = 30
# Публичное имя для app/core/housekeeping.py.
RESERVATION_TTL_MIN = _RESERVATION_TTL_MIN

# ── Срок жизни КМ («сгорание») ──
# Не нанесённый за 30 дней код ГИС МТ аннулирует. Берём POOL_RETENTION_DAYS (25):
# 5 дней запаса на печать и ввод в оборот, и счётчик совпадает с реальной чисткой.
_KM_LIFETIME_DAYS_DEFAULT = POOL_RETENTION_DAYS
_KM_LIFETIME_DAYS_BY_GROUP: dict[str, int] = {
    # alias товарной группы -> дней. Пусто: чистка запаса одна для всех групп.
}
# За сколько дней до аннулирования подсвечивать позицию.
_KM_EXPIRY_WARN_DAYS = 7


def _km_lifetime_days(product_group: str) -> int:
    return _KM_LIFETIME_DAYS_BY_GROUP.get((product_group or "").strip(), _KM_LIFETIME_DAYS_DEFAULT)


def _km_expires_at(ordered_at: str, product_group: str) -> datetime | None:
    """Дата, когда код будет аннулирован, если его не нанести."""
    if not ordered_at:
        return None
    try:
        dt = datetime.fromisoformat(ordered_at)
    except (ValueError, TypeError):
        return None
    # Даты в запасе aware, «сейчас» — naive: приводим к naive.
    if dt.tzinfo is not None:
        dt = dt.replace(tzinfo=None)
    return dt + timedelta(days=_km_lifetime_days(product_group))


def _km_days_left(ordered_at: str, product_group: str, now: datetime | None = None) -> int | None:
    """Сколько суток осталось до сгорания.

    Округляем вверх: при 23 ч 59 мин остатка .days дал бы 0."""
    exp = _km_expires_at(ordered_at, product_group)
    if exp is None:
        return None
    delta = exp - (now or datetime.now())
    return math.ceil(delta.total_seconds() / 86400)


# Пороги предупреждений о сгорании, дней; каждый порог — отдельное уведомление.
EXPIRY_STAGES = (7, 3, 1)


def expiring_batches(max_days: int = _KM_EXPIRY_WARN_DAYS) -> list[dict]:
    """Партии остатка (товар + дата заказа), которым до сгорания ≤ max_days суток.

    Самые срочные первыми."""
    merged: dict = {}
    now = datetime.now()
    cards = {c.get("gtin", ""): c for c in state.catalog_db if c.get("gtin")}
    for b in pool_store.batch_stats():
        if not b["gtin"] or not b["count"]:
            continue
        left = _km_days_left(b["orderedAt"], b["productGroup"], now)
        if left is None or left > max_days:
            continue
        stage = next((s for s in sorted(EXPIRY_STAGES) if left <= s), max(EXPIRY_STAGES))
        exp = _km_expires_at(b["orderedAt"], b["productGroup"])
        card = cards.get(b["gtin"]) or {}
        # Партии одного товара, заказанные в один день, — одно уведомление.
        key = (b["gtin"], str(b["orderedAt"])[:10])
        if key in merged:
            m = merged[key]
            m["count"] += b["count"]
            if left < m["daysLeft"]:
                m.update(daysLeft=max(left, 0), stage=stage, expiresAt=exp.isoformat() if exp else "")
            continue
        merged[key] = {"gtin": b["gtin"], "name": card.get("name") or b["gtin"],
                       "productGroup": b["productGroup"] or card.get("productGroup", ""),
                       "orderedAt": b["orderedAt"], "count": b["count"], "daysLeft": max(left, 0),
                       "expiresAt": exp.isoformat() if exp else "", "stage": stage}
    out = sorted(merged.values(), key=lambda x: (x["daysLeft"], -x["count"]))
    return out


_REFRESH_EVERY_SEC = 30
_last_refresh = [0.0]
_refresh_lock = threading.Lock()


def _refresh_pool() -> None:
    """Чистит просроченные коды и протухшие брони перед обращением к запасу.

    Сервер может работать неделями без рестарта. Не чаще раза в
    _REFRESH_EVERY_SEC секунд: брони живут минуты, коды — дни, а при многих
    пользователях запись на каждое открытие остатка выстраивала бы очередь."""
    now = time.monotonic()
    if now - _last_refresh[0] < _REFRESH_EVERY_SEC or not _refresh_lock.acquire(blocking=False):
        return
    try:
        _last_refresh[0] = now
        pool_store.prune()
        pool_store.release_stale(_RESERVATION_TTL_MIN)
    finally:
        _refresh_lock.release()


def _card_name(gtin: str) -> str:
    card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None)
    return (card or {}).get("name", "") or gtin


def commit_reservation(rid: str, actor: str = "", target: str = "") -> int:
    """Фаза 2 (успех): забронированные коды окончательно списываются.

    Вызывается ПЕРЕД отправкой на принтер/весы, чтобы коды не вышли повторно.
    0 — брони уже нет, отправлять нельзя. target — куда ушли коды (для журнала)."""
    n, gtin = pool_store.commit(rid)
    if not n:
        return 0
    log_op(actor, "Выдано из остатка КМ",
           f"{_card_name(gtin)}: {n} шт. ({target or 'выдача подтверждена'})")
    return n


def release_reservation(rid: str, actor: str = "", reason: str = "") -> int:
    """Фаза 2 (неудача): бронь снимается, коды снова доступны. Возвращает их число."""
    n = pool_store.release(rid)
    if n:
        log_op(actor, "Возврат брони в остаток КМ", f"{n} шт." + (f" — {reason}" if reason else ""))
    return n


@router.get("/summary")
def pool_summary(user_id: str = Query("", alias="userId"), role: str = ""):
    """Сколько кодов доступно в запасе, по товарам (GTIN).

    Оператор видит товар, только если он есть в poolOperators карточки;
    администратор видит всё. userId/role — от клиента (доверенная локальная сеть)."""
    _refresh_pool()
    is_admin = role == "admin"
    by_gtin: dict[str, dict] = {}
    hidden: set[str] = set()  # GTIN, скрытые от этого оператора списком доступа
    now = datetime.now()
    cards_by_gtin = {c.get("gtin", ""): c for c in state.catalog_db if c.get("gtin")}

    def _blank(row_gtin: str, row_card: dict | None, row_allowed: list, row_product_group: str = "") -> dict:
        """Пустая строка сводки по одному товару."""
        return {
            "gtin": row_gtin,
            "name": (row_card or {}).get("name", "") or row_gtin,
            "productGroup": row_product_group or (row_card or {}).get("productGroup", ""),
            "category": (row_card or {}).get("category", ""),
            "operators": row_allowed if is_admin else [],
            "count": 0,
            # Порог остатка для подсветки; 0 — не задан.
            "minStock": int((row_card or {}).get("minStock") or 0),
            # Старейший код — первым сгорит.
            "oldestOrderedAt": "",
            "expiresAt": "",
            "daysLeft": None,
            "expiringCount": 0,
            # Разбивка по партиям — у каждой своя дата сгорания.
            "batches": [],
        }

    # Администратору — все карточки, включая нулевой остаток.
    if is_admin:
        for card in state.catalog_db:
            gtin = card.get("gtin", "")
            if gtin and gtin not in by_gtin:
                by_gtin[gtin] = _blank(gtin, card, card.get("poolOperators") or [])

    # Запас уже свёрнут по партиям (товар + дата заказа).
    for batch in pool_store.batch_stats():
        gtin = batch["gtin"]
        if not gtin or gtin in hidden:
            continue
        product_group = batch["productGroup"]
        if gtin not in by_gtin:
            card = cards_by_gtin.get(gtin)
            allowed = (card or {}).get("poolOperators") or []
            if not is_admin and user_id not in allowed:
                hidden.add(gtin)
                continue
            by_gtin[gtin] = _blank(gtin, card, allowed, product_group)
        row = by_gtin[gtin]
        if not row.get("productGroup"):
            row["productGroup"] = product_group
        available = batch["count"]  # забронированное (идёт загрузка) недоступно
        if not available:
            continue
        row["count"] += available
        ordered = batch["orderedAt"] or ""
        if ordered and (not row["oldestOrderedAt"] or ordered < row["oldestOrderedAt"]):
            row["oldestOrderedAt"] = ordered
        left = _km_days_left(ordered, product_group, now)
        if left is not None and left <= _KM_EXPIRY_WARN_DAYS:
            row["expiringCount"] += available
        exp_b = _km_expires_at(ordered, product_group)
        row["batches"].append({
            "orderedAt": ordered,
            "count": available,
            "daysLeft": left,
            "expiresAt": exp_b.isoformat() if exp_b else "",
        })

    for row in by_gtin.values():
        # Старые партии первыми — они сгорят раньше.
        row["batches"].sort(key=lambda b: b["orderedAt"] or "9999")
        if row["oldestOrderedAt"]:
            row["daysLeft"] = _km_days_left(row["oldestOrderedAt"], row["productGroup"], now)
            exp = _km_expires_at(row["oldestOrderedAt"], row["productGroup"])
            row["expiresAt"] = exp.isoformat() if exp else ""
    return sorted(by_gtin.values(), key=lambda x: x["name"])


@router.post("/clear")
async def pool_clear(request: Request):
    """Удаляет из запаса все коды одного GTIN (в СУЗ они остаются)."""
    body = await request.json()
    gtin = (body.get("gtin") or "").strip()
    actor = body.get("actor", "")
    if not gtin:
        return {"ok": False, "error": "Укажите товар"}
    removed = pool_store.clear_gtin(gtin)
    log_op(actor, "Очищен остаток КМ по товару", f"{_card_name(gtin)}: удалено {removed} шт.")
    return {"ok": True, "removed": removed}


@router.get("/batches")
def pool_batches(gtin: str = ""):
    """Разбивка запаса по товару на партии (одна дата заказа) — у каждой свой срок."""
    _refresh_pool()
    gtin = (gtin or "").strip()
    if not gtin:
        return []
    now = datetime.now()
    rows = []
    # Забронированные — отдельной цифрой: они тоже в запасе и тоже сгорают.
    for b in pool_store.batch_stats(gtin):
        ts = b["orderedAt"] or ""
        exp = _km_expires_at(ts, b["productGroup"])
        rows.append({
            "orderedAt": ts,
            "productGroup": b["productGroup"],
            "count": b["count"],
            "reserved": b["reserved"],
            "daysLeft": _km_days_left(ts, b["productGroup"], now),
            "expiresAt": exp.isoformat() if exp else "",
        })
    # Старые партии первыми, пустая дата в конец.
    return sorted(rows, key=lambda r: r["orderedAt"] or "9999")


@router.post("/batch-delete")
async def pool_batch_delete(request: Request):
    """Удаляет из запаса одну партию — коды товара с указанной датой заказа.

    Только локально: в СУЗ коды остаются."""
    body = await request.json()
    gtin = (body.get("gtin") or "").strip()
    ordered_at = (body.get("orderedAt") or "").strip()
    actor = body.get("actor", "")
    if not gtin or not ordered_at:
        return {"ok": False, "error": "Укажите товар и дату заказа партии"}
    removed = pool_store.delete_batch(gtin, ordered_at)
    log_op(actor, "Удалена партия кодов из остатка КМ",
           f"{_card_name(gtin)}, заказ от {ordered_at[:10]}: удалено {removed} шт.")
    return {"ok": True, "removed": removed}


@router.post("/access")
async def pool_access(request: Request):
    """Сохраняет poolOperators карточки; пустой список — видит только администратор."""
    body = await request.json()
    gtin = (body.get("gtin") or "").strip()
    operators = body.get("operators") or []
    actor = body.get("actor", "")
    if not gtin:
        return {"ok": False, "error": "Укажите товар"}
    if not isinstance(operators, list):
        return {"ok": False, "error": "operators должен быть списком"}
    card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None)
    if not card:
        return {"ok": False, "error": "Карточка товара не найдена"}
    card["poolOperators"] = [str(o) for o in operators]
    _db_save(CATALOG_F, state.catalog_db)
    name = card.get("name", "") or gtin
    log_op(actor, "Изменён доступ к остатку КМ", f"{name}: операторов в списке — {len(card['poolOperators'])}" + ("" if card["poolOperators"] else " (виден только администратору)"))
    return {"ok": True}


@router.post("/reserve")
async def pool_reserve(request: Request):
    """Бронирует `quantity` кодов товара `gtin`, старейшие первыми (FIFO).

    Не хватает — ничего не трогает, ok:false с числом доступных (частично не выдаём)."""
    body = await request.json()
    gtin = (body.get("gtin") or "").strip()
    try:
        quantity = int(body.get("quantity") or 0)
    except (TypeError, ValueError):
        quantity = 0
    # Журнал пишется при списании (commit_reservation), не здесь.
    user_id = str(body.get("userId") or "")
    role = body.get("role", "")
    if not gtin or quantity <= 0:
        return {"ok": False, "error": "Укажите товар и количество"}
    _refresh_pool()

    # Та же проверка доступа, что в summary: иначе коды можно забрать прямым запросом.
    card_acc = next((c for c in state.catalog_db if c.get("gtin") == gtin), None)
    allowed = (card_acc or {}).get("poolOperators") or []
    if role != "admin" and user_id not in allowed:
        return {"ok": False, "error": "Нет доступа к этой номенклатуре"}

    # Фаза 1: бронь, не удаление (списание — commit_reservation).
    # Выбор и бронь — одной транзакцией, чтобы параллельный запрос не взял те же коды.
    rid, taken, available = pool_store.reserve(gtin, quantity)
    if not rid:
        return {"ok": False, "error": f"В остатке доступно только {available} шт. по этому товару",
                "available": available}
    return {"ok": True, "codes": taken, "gtin": gtin, "name": _card_name(gtin), "reservationId": rid}


@router.post("/release")
async def pool_release(request: Request):
    """Снятие брони фронтендом, если загрузка упала до старта серверной задачи.

    Не дошёл запрос — бронь снимется по TTL."""
    body = await request.json()
    rid = (body.get("reservationId") or "").strip()
    n = release_reservation(rid, body.get("actor", ""), "загрузка не запустилась")
    return {"ok": True, "released": n}
