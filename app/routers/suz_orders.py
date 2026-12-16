from __future__ import annotations
import asyncio
import json
import time
from datetime import datetime

import requests as http_req
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from app.core.fastjson import FastRoute
from app.core.config import ORDERS_F, ORDERS_DAILY_F, TZ
from app.core.db import eph_get, eph_set, load as _db_load, save as _db_save, write_lock
from app.core.oplog import log_op
from app.core.tmpfiles import temp_file_response, tmp_path
from app.routers.pool import add_to_pool
from app.services.suz_client import suz_call
from app.stores import state
from app.core.logging_setup import get_logger

log = get_logger("sglmark.suz_orders")

def _order_label(o: dict, oid: str = "") -> str:
    """Подпись заказа для журнала: наименование, GTIN и количество.

    Имя — сперва из записи заказа (карточку могли переименовать), затем из каталога.
    """
    o = o or {}
    gtin = str(o.get("gtin") or "")
    name = str(o.get("name") or "") or state.catalog_name(gtin, fallback="")
    qty = o.get("quantity") or 0
    parts = [name or gtin or oid or "—"]
    if gtin and name and name != gtin:
        parts.append(f"({gtin})")
    tail = f"{qty} шт." if qty else ""
    return " ".join(parts) + (f" — {tail}" if tail else "")


def orders_daily_add(qty) -> None:
    """+qty к счётчику «заказано» за сегодня ({день: кодов}, хранится 60 дней).

    Главная строит график «Заказано» и по нему: заказ могут удалить из списка
    сразу после получения кодов, а на графике он должен остаться."""
    try:
        n = int(qty or 0)
    except (TypeError, ValueError):
        n = 0
    if n <= 0:
        return
    try:
        # Прочитать-прибавить-сохранить — под замком ключа (и между процессами).
        with write_lock("kv:" + ORDERS_DAILY_F):
            data = _db_load(ORDERS_DAILY_F, {}) or {}
            if not isinstance(data, dict):
                data = {}
            day = datetime.now(TZ).date().isoformat()
            data[day] = int(data.get(day) or 0) + n
            keep = sorted(data)[-60:]
            _db_save(ORDERS_DAILY_F, {d: data[d] for d in keep})
    except Exception as e:  # noqa: BLE001 — счётчик вспомогательный
        log.error("Не удалось обновить счётчик заказанных кодов: %s", e)


router = APIRouter(route_class=FastRoute, prefix="/api/suz/order", tags=["suz-orders"])
orders_router = APIRouter(route_class=FastRoute, prefix="/api/orders", tags=["orders"])

# ── Автоматическое получение КМ по заказу ──
# Опрос стартует при создании заказа: _POLL_ATTEMPTS попыток раз в 10 с;
# итог пишется в заказ (kmStatus/kmError). Ошибка 3390 «буфер PENDING» —
# не сбой, а очередь СУЗ: бюджет расширяется до _POLL_ATTEMPTS_PENDING.
_POLL_ATTEMPTS = 5
_POLL_ATTEMPTS_PENDING = 30  # 30×10с = 5 минут — запас на очередь из нескольких заказов
_POLL_INTERVAL_SEC = 10

# Ссылки на задачи: asyncio держит Task по weak reference, и по одному
# заказу не должно быть двух опросов.
_pending_polls: dict[str, asyncio.Task] = {}

# Кэш последнего результата получения КМ: опрашивают и вкладка оператора, и
# фоновая задача; кто первым получил КМ — удаляет заказ, второй узнаёт итог здесь.
# Хранится в eph_set (при нескольких процессах — в базе): вторая сторона
# гонки может спросить итог у другого процесса.
_RECENT_RESULT_TTL_SEC = 600  # 10 минут — с запасом, пока оператор не закрыл уведомление


def _remember_result(oid: str, gtin: str, quantity: int, codes: list) -> None:
    eph_set("order_result:" + oid, {"gtin": gtin, "quantity": quantity, "codes": list(codes), "at": time.time()})


def _recent_result(oid: str) -> dict | None:
    res = eph_get("order_result:" + oid)
    if not res or time.time() - float(res.get("at") or 0) > _RECENT_RESULT_TTL_SEC:
        return None
    return res


def _update_order_status(oid: str) -> dict:
    """Опрашивает статус заказа в СУЗ и обновляет запись в orders_db."""
    with state.orders_lock:
        return _update_order_status_locked(oid)


def _update_order_status_locked(oid: str) -> dict:
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        return {"ok": False, "error": "order not found"}
    p = {"orderId": oid}
    if o.get("gtin"):
        p["gtin"] = o["gtin"]
    r = suz_call("GET", "/api/v3/order/status", params=p)
    if r["ok"]:
        d = r["data"]
        if isinstance(d, dict):
            o["status"] = d.get("orderStatus", o.get("status", ""))
            o["bufferStatus"] = d.get("bufferStatus", o.get("bufferStatus", ""))
            infos = d.get("bufferInfos", [])
            if infos and isinstance(infos, list) and len(infos) > 0:
                bi = infos[0]
                o["bufferStatus"] = bi.get("bufferStatus", o["bufferStatus"])
        _db_save(ORDERS_F, state.orders_db)
        return {"ok": True, "data": d, "status": o.get("status", ""), "bufferStatus": o.get("bufferStatus", "")}
    return {"ok": False, "error": r.get("error", "")}


def _move_to_stock(o: dict, oid: str, codes: list) -> None:
    """Коды заказа — в «Остаток КМ», сам заказ удаляется: коды хранятся
    только в одном месте и не задваиваются."""
    with state.orders_lock:
        add_to_pool(o.get("gtin", ""), o.get("productGroup", ""), codes, o.get("createdAt", ""))
        state.orders_db[:] = [x for x in state.orders_db if x["id"] != oid]
        _db_save(ORDERS_F, state.orders_db)


def _fetch_order_codes(oid: str, gtin: str = "", quantity: int = 0) -> dict:
    """Забирает КМ по готовому заказу.

    «Отправить КМ в остаток» (toStock, по умолчанию да) — коды сразу в
    «Остаток КМ», заказ удаляется. Иначе коды остаются в заказе; перенести
    их в остаток можно позже (POST /api/orders/{oid}/to-stock).

    Под замком заказов: вкладка оператора и автоопрос (в том числе из
    другого процесса) не заберут коды дважды — второй увидит итог первого."""
    with state.orders_lock:
        o = next((x for x in state.orders_db if x["id"] == oid), None)
        if not o:
            res = _recent_result(oid)
            if res:
                return {"ok": True, "codes": res["codes"], "blockId": "", "count": len(res["codes"])}
        return _fetch_order_codes_locked(oid, gtin, quantity)


def _fetch_order_codes_locked(oid: str, gtin: str = "", quantity: int = 0) -> dict:
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        return {"ok": False, "error": "order not found"}
    g = gtin or o.get("gtin", "")
    q = quantity or o.get("quantity", 0)
    r = suz_call("GET", "/api/v3/codes", params={"orderId": oid, "gtin": g, "quantity": str(q)})
    if r["ok"]:
        d = r["data"]
        codes = d.get("codes", []) if isinstance(d, dict) else []
        _remember_result(oid, g, q, codes)
        if o.get("toStock", True):
            _move_to_stock(o, oid, codes)
        else:
            o["codes"] = list(codes)
            o["kmStatus"] = "ok"
            _db_save(ORDERS_F, state.orders_db)
        return {"ok": True, "codes": codes, "blockId": d.get("blockId", "") if isinstance(d, dict) else "", "count": len(codes)}
    return {"ok": False, "error": r.get("error", "")}


def _is_token_expired_error(msg: str) -> bool:
    m = (msg or "").lower()
    return any(s in m for s in ("1160", "истек", "expired", "маркер", "401", "403"))


def _is_buffer_pending_error(msg: str) -> bool:
    """Ошибка 3390 «Буфер не активный, статус PENDING» — СУЗ ещё готовит буфер."""
    m = (msg or "").lower()
    return "3390" in m or ("pending" in m and "буфер" in m)


def _poll_one_order(oid: str) -> tuple[bool, str]:
    """Одна попытка: статус → коды. Возвращает (получены_ли_коды, текст_ошибки).

    Ошибки не пробрасываются: сбой одной попытки не прерывает опрос."""
    try:
        sr = _update_order_status(oid)
    except Exception as e:
        log.error(f"[ORDER-POLL] {oid}: ошибка статуса — {e}")
        return False, str(e)
    if not sr.get("ok"):
        err = sr.get("error", "")
        log.info(f"[ORDER-POLL] {oid}: статус не получен — {err}")
        if _is_token_expired_error(err):
            msg = "Токен СУЗ истёк — переавторизуйтесь в «Настройки → СУЗ» (браузером; сервер сам продлить токен не может)."
            log.info(f"[ORDER-POLL] {oid}: {msg}")
            return False, msg
        return False, err
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o or o.get("codes"):
        return True, ""
    log.info(f"[ORDER-POLL] {oid}: status={o.get('status')} bufferStatus={o.get('bufferStatus')}")
    try:
        fr = _fetch_order_codes(oid)
        if fr.get("ok"):
            log.info(f"[ORDER-POLL] {_order_label(o, oid)}: получено {fr.get('count', 0)} КМ автоматически")
            kept = any(x["id"] == oid for x in state.orders_db)
            log_op("", "Получены КМ по заказу",
                   f"{_order_label(o, oid)}: {fr.get('count', 0)} КМ "
                   + ("оставлены в заказе" if kept else "в остатке"))
            return True, ""
        err = fr.get("error", "")
        log.error(f"[ORDER-POLL] {oid}: не удалось получить КМ — {err}")
        if _is_token_expired_error(err):
            msg = "Токен СУЗ истёк — переавторизуйтесь в «Настройки → СУЗ»."
            log.info(f"[ORDER-POLL] {oid}: {msg}")
            return False, msg
        return False, err
    except Exception as e:
        log.info(f"[ORDER-POLL] {oid}: исключение при получении КМ — {e}")
        return False, str(e)


def _set_km_status(oid: str, status: str, error) -> None:
    """Итог автополучения КМ — в запись заказа (под замком заказов)."""
    with state.orders_lock:
        o = next((x for x in state.orders_db if x["id"] == oid), None)
        if not o:
            return
        if status == "error" and o.get("codes"):
            return
        o["kmStatus"] = status
        o["kmError"] = error
        _db_save(ORDERS_F, state.orders_db)
    if status == "error":
        log_op("", "КМ по заказу не получены", f"{_order_label(o, oid)}: {error}")


async def _poll_order_after_create(oid: str) -> None:
    """Автополучение КМ после создания заказа; итог — в kmStatus/kmError.

    Первая попытка сразу, далее раз в _POLL_INTERVAL_SEC; при 3390 бюджет
    растёт до _POLL_ATTEMPTS_PENDING. suz_call синхронный — через to_thread."""
    last_err = ""
    max_attempts = _POLL_ATTEMPTS
    try:
        attempt = 0
        while attempt < max_attempts:
            attempt += 1
            if attempt > 1:
                await asyncio.sleep(_POLL_INTERVAL_SEC)
            log.info(f"[ORDER-POLL] {_order_label(next((x for x in state.orders_db if x['id'] == oid), None), oid)}: "
                     f"попытка {attempt}/{max_attempts}")
            done, err = await asyncio.to_thread(_poll_one_order, oid)
            if done:
                await asyncio.to_thread(_set_km_status, oid, "ok", None)
                return
            last_err = err
            if _is_buffer_pending_error(err) and max_attempts < _POLL_ATTEMPTS_PENDING:
                log.info(f"[ORDER-POLL] {oid}: буфер ещё PENDING — расширяю бюджет попыток до {_POLL_ATTEMPTS_PENDING}")
                max_attempts = _POLL_ATTEMPTS_PENDING
        log.info(f"[ORDER-POLL] {oid}: КМ не получены за {attempt} попыток — автоопрос для этого заказа завершён")
        await asyncio.to_thread(_set_km_status, oid, "error", last_err or f"КМ не получены за {attempt} попыток")
    finally:
        # noinspection PyAsyncCall
        _pending_polls.pop(oid, None)


def schedule_order_poll(oid: str) -> None:
    """Запускает автоопрос после создания заказа (ссылка на задачу — в _pending_polls)."""
    if oid in _pending_polls:
        return
    _set_km_status(oid, "pending", None)
    task = asyncio.create_task(_poll_order_after_create(oid))
    _pending_polls[oid] = task


def _insert_order(rec: dict) -> None:
    with state.orders_lock:
        state.orders_db.insert(0, rec)
        _db_save(ORDERS_F, state.orders_db)


def _drop_broken_orders() -> int:
    """Убрать записи заказов без номера: их записывал ошибочный маршрут создания
    (тело запроса вместо заказа) — пустые карточки «Ждут КМ» без товара."""
    with state.orders_lock:
        bad = [o for o in state.orders_db if not isinstance(o, dict) or not (o.get("id") or o.get("orderId"))]
        if not bad:
            return 0
        state.orders_db[:] = [o for o in state.orders_db if isinstance(o, dict) and (o.get("id") or o.get("orderId"))]
        _db_save(ORDERS_F, state.orders_db)
    log.warning(f"[ORDER] удалено пустых записей заказов: {len(bad)}")
    return len(bad)


_drop_broken_orders()


@router.post("/create")
async def suz_create_order(body: dict):
    """Создание заказа: POST /api/v3/order?omsId= с X-Signature.

    orderBodyStr — ровно та JSON-строка, что подписана; отправляется байт в байт.
    """
    order_body_str = body.get("orderBodyStr", "")
    signature = body.get("signature", "")
    if not order_body_str:
        return JSONResponse({"ok": False, "error": "orderBodyStr обязателен"}, 400)
    if not state.suz_config.get("omsId"):
        return {"ok": False, "error": "omsId не настроен"}
    if not state.suz_config.get("clientToken"):
        return {"ok": False, "error": "clientToken не настроен"}

    base = state.suz_config.get("apiUrl", "https://suzgrid.crpt.ru").rstrip("/")
    url = f"{base}/api/v3/order?omsId={state.suz_config['omsId']}"
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "clientToken": state.suz_config.get("clientToken", ""),
    }
    if signature:
        headers["X-Signature"] = signature

    try:
        # Отправляем ТОЧНО подписанные байты — не пересериализуем.
        # requests синхронный — выполняем в отдельном потоке.
        # noinspection PyTypeChecker
        resp = await asyncio.to_thread(
            http_req.post, url, headers=headers, data=order_body_str.encode("utf-8"), timeout=30
        )
        log.info(f"[ORDER] POST {url} → {resp.status_code} {resp.text[:300]}")
        if resp.status_code == 200:
            d = resp.json()
            oid = d.get("orderId", "")
            pg = gtin = cis = ""
            qty = 0
            payment_type = 2
            try:
                ob = json.loads(order_body_str)
            except json.JSONDecodeError:
                ob = {}
            if isinstance(ob, dict):
                pg = ob.get("productGroup", "") or ""
                products = ob.get("products")
                if isinstance(products, list) and products and isinstance(products[0], dict):
                    prod = products[0]
                    gtin = prod.get("gtin", "") or ""
                    qty = prod.get("quantity", 0) or 0
                    cis = prod.get("cisType", "UNIT") or "UNIT"
                attrs = ob.get("attributes")
                if isinstance(attrs, dict):
                    payment_type = attrs.get("paymentType", 2)
            # Наименование — в саму запись: карточку могут переименовать или удалить.
            goods_name = state.catalog_name(gtin)
            await asyncio.to_thread(_insert_order, {
                "id": oid, "orderId": oid, "gtin": gtin, "name": goods_name,
                "quantity": qty, "productGroup": pg,
                "cisType": cis, "status": "CREATED", "bufferStatus": "PENDING",
                "paymentType": payment_type,
                "expectedCompleteTimestamp": d.get("expectedCompleteTimestamp", 0),
                "createdAt": datetime.now(TZ).isoformat(), "codes": [], "reportId": None,
                "toStock": bool(body.get("toStock", True)),
                "reportStatus": None, "circReportId": None, "circStatus": None,
            })
            orders_daily_add(qty)
            log_op(body.get("actor", ""), "Создан заказ КМ",
                   f"{goods_name}"
                   + (f" ({gtin})" if gtin and goods_name != gtin else "")
                   + f": {qty} шт., группа {pg or '—'}")
            if oid:
                schedule_order_poll(oid)
            return {"ok": True, "orderId": oid}
        try:
            ed = resp.json()
            em = ed.get("error_message") or ed.get("fieldErrors") or json.dumps(ed, ensure_ascii=False)
        except (ValueError, AttributeError):
            # ValueError — тело не JSON; AttributeError — JSON, но не dict.
            em = resp.text[:500]
        return {"ok": False, "error": f"HTTP {resp.status_code}: {em}"}
    except Exception as e:  # noinspection PyBroadException
        # Любую ошибку возвращаем клиенту текстом.
        return {"ok": False, "error": str(e)}


@router.get("/{oid}/result")
def suz_order_result(oid: str):
    """Результат уже завершённого получения КМ из _recent_results, без запроса в СУЗ.

    Нужен второй стороне гонки (вкладка/автоопрос): заказ к этому моменту удалён."""
    res = _recent_result(oid)
    if not res:
        return {"ok": False}
    return {"ok": True, "gtin": res["gtin"], "quantity": res["quantity"], "codes": res["codes"], "count": len(res["codes"])}


@router.get("/{oid}/status")
def suz_order_status(oid: str, _gtin: str = ""):
    """GET /api/v3/order/status?omsId=&orderId=&gtin=

    _gtin не используется: gtin берётся из сохранённого заказа."""
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        raise HTTPException(404)
    try:
        return _update_order_status(oid)
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.get("/{oid}/codes")
def suz_get_codes(oid: str, gtin: str = "", quantity: int = 0):
    """GET /api/v3/codes?omsId=&orderId=&gtin=&quantity="""
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        raise HTTPException(404)
    try:
        return _fetch_order_codes(oid, gtin, quantity)
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.get("/{oid}/codes/download")
def suz_download_codes(oid: str):
    """Скачать КМ из заказа как CSV файл"""
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        raise HTTPException(404)
    codes = o.get("codes", [])
    if not codes:
        raise HTTPException(404, "Нет КМ")
    content = "\n".join(codes)
    # Временный файл удаляется сразу после отдачи — коды не остаются на диске.
    path = tmp_path(f"codes_{oid[:8]}.csv")
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    return temp_file_response(path, f"КМ_{o.get('gtin', '')}.csv", "text/csv; charset=utf-8")


@router.post("/{oid}/close")
def suz_close_order(oid: str, actor: str = ""):
    """POST /api/v3/order/close?omsId="""
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        raise HTTPException(404)
    cb = {"orderId": oid}
    if o.get("gtin"):
        cb["gtin"] = o["gtin"]
    r = suz_call("POST", "/api/v3/order/close", body=cb)
    if r["ok"]:
        with state.orders_lock:
            o = next((x for x in state.orders_db if x["id"] == oid), o)
            o["status"] = "CLOSED"
            _db_save(ORDERS_F, state.orders_db)
        log_op(actor, "Закрыт заказ КМ", _order_label(o, oid))
        return {"ok": True}
    return JSONResponse({"ok": False, "error": r["error"]}, 200)


# ── Orders CRUD (просмотр/удаление локальной копии заказов) ──
@orders_router.get("")
def get_orders():
    """Список заказов без кодов (их число — codesCount); коды — /{oid}/codes."""
    return [{**{k: v for k, v in o.items() if k != "codes"}, "codesCount": len(o.get("codes") or [])}
            for o in state.orders_db]


@orders_router.get("/{oid}/codes")
def get_order_codes(oid: str):
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        raise HTTPException(404)
    return {"ok": True, "codes": o.get("codes") or []}


@orders_router.post("/{oid}/to-stock")
def order_to_stock(oid: str, actor: str = ""):
    """Коды, оставленные в заказе, — в «Остаток КМ»; заказ удаляется."""
    o = next((x for x in state.orders_db if x["id"] == oid), None)
    if not o:
        raise HTTPException(404)
    codes = list(o.get("codes") or [])
    if not codes:
        return {"ok": False, "error": "В заказе нет кодов"}
    _move_to_stock(o, oid, codes)
    log_op(actor, "КМ из заказа переданы в остаток", f"{_order_label(o, oid)}: {len(codes)} КМ")
    return {"ok": True, "count": len(codes)}


@orders_router.delete("/{oid}")
def del_order(oid: str, actor: str = ""):
    with state.orders_lock:
        removed = next((o for o in state.orders_db if o["id"] == oid), None)
        state.orders_db[:] = [o for o in state.orders_db if o["id"] != oid]
        _db_save(ORDERS_F, state.orders_db)
    if removed:
        log_op(actor, "Удалён заказ КМ (локальная запись)", _order_label(removed, oid))
    return {"ok": True}
