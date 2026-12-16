from __future__ import annotations
import base64 as b64m
import json
import re
import time
import uuid
from datetime import datetime

import requests as http_req
from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.core.fastjson import FastRoute
from app.core.config import ORDERS_F, TZ
from app.core.marking_rules import PRODUCT_GROUPS
from app.core import hist_store
from app.core.db import save as _db_save
from app.core.oplog import log_op
from app.core import km_events
from app.services import doc_link
from app.services.suz_client import mark_token_expired, suz_call, true_api_call
from app.stores import state
from app.core.logging_setup import get_logger
from app.services.doc_send import (
    codes_weight_kg, weight_kg_for_doc, doc_goods_type, send_timeout, codes_count, doc_preview,
    save_unconfirmed, hist_save, json_or_none, find_dups, SendGuard, util_codes, doc_codes,
)

log = get_logger("sglmark.suz_reports")

router = APIRouter(route_class=FastRoute, prefix="/api/suz", tags=["suz-reports"])

CISES_CHECK_CHUNK = 1000     # лимит /cises/check за один запрос
CISES_CHECK_PAUSE = 2.1      # не чаще раза в 2 секунды
CISES_CHECK_MAX = 20000      # больше — слишком долго ждать ответа (~40 с)


@router.post("/check-duplicates")
def check_duplicates(body: dict):
    """Не отправляли ли эти коды уже раньше (документ в ГИС МТ не отменить).

    Отклонённые ГИС МТ документы не считаются.
    """
    codes = body.get("codes") or []
    kinds = tuple(body.get("kinds") or ("util", "circ"))
    keys = []
    seen = set()
    for c in codes[:5000]:
        k = doc_link.km_key(c)
        if k and k not in seen:
            seen.add(k)
            keys.append(k)
    if not keys:
        return {"ok": True, "duplicates": []}

    out = find_dups(keys, kinds)
    out.sort(key=lambda x: x["createdAt"], reverse=True)
    return {"ok": True, "duplicates": out[:10], "checked": len(keys)}


@router.post("/report/utilisation-direct")
def suz_util_direct(body: dict):
    """Обёртка с защитой от двойной отправки (см. SendGuard)."""
    with SendGuard(util_codes(body.get("reportBodyStr", "")), ("util",), bool(body.get("allowDuplicates"))) as g:
        if g.error:
            log.info(f"[DUP] /report/utilisation-direct отклонён: {g.error}")
            return {"ok": False, "duplicate": True, "error": g.error}
        return _suz_util_direct_impl(body)


def _suz_util_direct_impl(body: dict):
    """POST /api/v3/utilisation?omsId= с X-Signature"""
    report_body_str = body.get("reportBodyStr", "")
    signature = body.get("signature", "")
    dl_id = body.get("dl_id", "")
    task_id = body.get("task_id", "")
    # Отчёт валидации-источник пишем прямо в документ (см. doc_link.py).
    val_session_id = str(body.get("val_session_id") or "")
    user_id = body.get("user_id", "")
    user_login = body.get("user_login", "")
    if not report_body_str:
        return {"ok": False, "error": "reportBodyStr обязателен"}
    if not state.suz_config.get("clientToken"):
        return {"ok": False, "error": "clientToken не настроен"}

    base = state.suz_config.get("apiUrl", "https://suzgrid.crpt.ru").rstrip("/")
    url = f"{base}/api/v3/utilisation?omsId={state.suz_config['omsId']}"
    headers = {"Content-Type": "application/json", "Accept": "application/json",
               "clientToken": state.suz_config.get("clientToken", "")}
    if signature:
        headers["X-Signature"] = signature
    # Состав партии — до отправки: для тайм-аута и для истории без ответа.
    try:
        _rb = json.loads(report_body_str)
        _sntins = _rb.get("sntins", []) or []
    except (ValueError, TypeError):
        _sntins = []
    try:
        resp = http_req.post(url, headers=headers, data=report_body_str.encode("utf-8"),
                             timeout=send_timeout(len(_sntins)))
        log.info(f"[UTIL] POST {url} → {resp.status_code} {resp.text[:300]}")
        if resp.status_code == 200:
            # Отчёт принят ГИС МТ: дальше нельзя ни упасть, ни вернуть ok:false.
            d = json_or_none(resp) or {}
            rid = d.get("reportId", "") if isinstance(d, dict) else ""
            if not rid:
                # reportId иногда приходит не в JSON — вытащим из текста.
                m_rid = re.search(r'"reportId"\s*:\s*"([^"]+)"', resp.text or "")
                rid = m_rid.group(1) if m_rid else ""
            sntins, gtins, nm = [], set(), ""
            try:
                rb = json.loads(report_body_str)
                sntins = rb.get("sntins", []) or []
                pgroup = rb.get("productGroup", "")
                for s_code in sntins:
                    gm = re.match(r"01(\d{14})", s_code)
                    if gm:
                        gtins.add(gm.group(1))
                for g in gtins:
                    cd = next((x for x in state.catalog_db if x.get("gtin") == g), None)
                    if cd:
                        nm = cd.get("name", "")
                        break
            except Exception as e:  # noqa: BLE001
                # Запись создаём и без деталей: факт отправки важнее.
                pgroup = ""
                log.error(f"[UTIL] не удалось разобрать тело отчёта: {e}")
            hist_save("util", {
                "id": rid or str(uuid.uuid4()), "reportId": rid, "name": nm,
                "gtin": next(iter(gtins), ""),
                "codes": list(sntins), "count": len(sntins),
                "totalWeightKg": codes_weight_kg(sntins),
                "goodsType": doc_goods_type(next(iter(gtins), ""), codes_weight_kg(sntins)),
                "productGroup": pgroup,
                "createdAt": datetime.now(TZ).isoformat(), "status": "PENDING",
                "dl_id": dl_id, "task_id": task_id, "val_session_id": val_session_id,
                "user_id": user_id, "user_login": user_login,
            })
            km_events.add_many(sntins, "util", user_login, rid or "")
            log_op(user_login, "Отчёт о нанесении", f"{nm or next(iter(gtins), '')} — {len(sntins)} КМ")
            return {"ok": True, "reportId": rid}
        try:
            em = resp.json().get("fieldErrors") or resp.json().get("error_message") or resp.text[:300]
        except (ValueError, AttributeError):
            # ValueError — не JSON; AttributeError — JSON, но не dict.
            em = resp.text[:300]
        return {"ok": False, "error": f"HTTP {resp.status_code}: {em}"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.post("/report/circulation")
def suz_circ_report(body: dict):
    """Обёртка с защитой от двойной отправки (см. SendGuard)."""
    with SendGuard(doc_codes(body.get("productDocument", ""), "uit_code"), ("circ",), bool(body.get("allowDuplicates"))) as g:
        if g.error:
            log.info(f"[DUP] /report/circulation отклонён: {g.error}")
            return {"ok": False, "duplicate": True, "error": g.error}
        return _suz_circ_report_impl(body)


def _suz_circ_report_impl(body: dict):
    """Ввод в оборот (производство РФ) — LP_INTRODUCE_GOODS через True API.

    POST {base}/api/v3/true-api/lk/documents/create?pg= — путь метода добавляется
    к базе с версией (документация True API, «Информация о стендах»); адрес без
    префикса — запасной. productDocument приходит уже в base64.
    """
    product_document = body.get("productDocument", "")
    signature = body.get("signature", "")
    pg = body.get("productGroup", "meat")
    dl_id = body.get("dl_id", "")
    task_id = body.get("task_id", "")
    # Отчёт валидации-источник (см. _suz_util_direct_impl).
    val_session_id = str(body.get("val_session_id") or "")
    user_id = body.get("user_id", "")
    user_login = body.get("user_login", "")
    if not product_document:
        return {"ok": False, "error": "productDocument обязателен"}

    token = state.suz_config.get("trueApiToken", "") or state.suz_config.get("clientToken", "")
    if not token:
        return {"ok": False, "error": "Токен True API не настроен"}
    base = state.suz_config.get("trueApiUrl", "https://markirovka.crpt.ru").rstrip("/")
    urls = [
        f"{base}/api/v3/true-api/lk/documents/create?pg={pg}",
        f"{base}/lk/documents/create?pg={pg}",
    ]
    req_body = {
        "document_format": "MANUAL",
        "product_document": product_document,
        "type": "LP_INTRODUCE_GOODS",
        "signature": signature,
    }
    create_attempts = []
    for url in urls:
        try:
            resp = http_req.post(url, headers={
                "Content-Type": "application/json", "Accept": "application/json",
                "Authorization": f"Bearer {token}",
            }, json=req_body, timeout=send_timeout(codes_count(product_document)),
                allow_redirects=False)
            log.info(f"[CIRC] POST {url} → {resp.status_code} {resp.text[:300]}")
            create_attempts.append(f"{url} → HTTP {resp.status_code}: {resp.text[:300]}")
            if resp.status_code in (200, 201):
                try:
                    data = resp.json()
                except ValueError:
                    data = resp.text
                # Документ принят ГИС МТ; ниже только разбор для истории,
                # его ошибки не должны оставить документ без записи.
                doc_id = data if isinstance(data, str) else (data.get("value", "") if isinstance(data, dict) else "")
                cnt, nm, gtin2, inn = 0, "", "", ""
                products = []
                try:
                    doc = json.loads(b64m.b64decode(product_document).decode("utf-8"))
                    products = doc.get("products", []) or []
                    cnt = len(products)
                    inn = doc.get("participant_inn", "")
                    for p in products:
                        gm2 = re.match(r"01(\d{14})", p.get("uit_code", ""))
                        if gm2:
                            if not gtin2:
                                gtin2 = gm2.group(1)
                            cd2 = next((x for x in state.catalog_db if x.get("gtin") == gm2.group(1)), None)
                            if cd2 and not nm:
                                nm = cd2.get("name", "")
                            if nm and gtin2:
                                break
                except Exception as e:  # noqa: BLE001
                    log.error(f"[CIRC] не удалось разобрать документ: {e}")
                km_events.add_many([p.get("uit_code", "") for p in products], "circ", user_login, doc_id or "")
                hist_save("circ", {
                    "id": str(uuid.uuid4()), "docId": doc_id, "name": nm, "gtin": gtin2,
                    "productDoc": product_document, "count": cnt,
                    # Коды отдельным полем, чтобы не раскодировать productDoc при сопоставлении.
                    "codes": [p.get("uit_code", "") for p in products],
                    # uit_code идёт без AI 3103 — источники массы см. weight_kg_for_doc.
                    "totalWeightKg": weight_kg_for_doc(body, products),
                    "goodsType": doc_goods_type(gtin2, weight_kg_for_doc(body, products)),
                    "productGroup": pg, "inn": inn,
                    "createdAt": datetime.now(TZ).isoformat(), "status": "SENT", "data": data,
                    "dl_id": dl_id, "task_id": task_id, "val_session_id": val_session_id,
                    "user_id": user_id, "user_login": user_login,
                    # Диагностика: какой URL сработал и что вернул ГИС МТ.
                    "createUrl": url, "createRaw": resp.text[:500],
                })
                log_op(user_login, "Ввод в оборот", f"{nm or gtin2} — {cnt} КМ")
                return {"ok": True, "data": data, "createUrl": url, "docId": doc_id, "attempts": create_attempts}
            if resp.status_code == 405:
                continue  # try next URL
            if resp.status_code in (401, 403):
                mark_token_expired("trueApiToken" if state.suz_config.get("trueApiToken") else "clientToken")
            try:
                ed = resp.json()
                em = ed.get("error_message") or ed.get("description") or json.dumps(ed, ensure_ascii=False)[:500]
            except (ValueError, AttributeError):
                em = resp.text[:500]
            return {"ok": False, "error": f"HTTP {resp.status_code}: {em}", "attempts": create_attempts}
        except Exception as e:
            # Ответа нет, но документ мог быть принят — второй URL не пробуем,
            # иначе возможен дубль в ГИС МТ.
            create_attempts.append(f"{url} → исключение: {e}")
            log.error(f"[CIRC] ответ не получен: {e}")
            _pre = doc_preview(product_document)
            save_unconfirmed("circ", {
                "id": str(uuid.uuid4()), "docId": "", "name": _pre["name"], "gtin": _pre["gtin"],
                "productDoc": product_document, "count": _pre["count"],
                "totalWeightKg": weight_kg_for_doc(body, _pre["products"]),
                "goodsType": doc_goods_type(_pre["gtin"], weight_kg_for_doc(body, _pre["products"])),
                "productGroup": pg, "inn": _pre["inn"],
                "codes": [p.get("uit_code", "") for p in _pre["products"]],
                "createdAt": datetime.now(TZ).isoformat(), "data": "",
                "dl_id": dl_id, "task_id": task_id, "val_session_id": val_session_id,
                "user_id": user_id, "user_login": user_login,
                "createUrl": url, "sendError": str(e)[:300],
            }, "Ввод в оборот", user_login)
            return {"ok": False, "attempts": create_attempts,
                    "error": f"Ответ ГИС МТ не получен ({e}). Документ мог быть принят — "
                             f"проверьте в ГИС МТ перед повторной отправкой."}
    return {"ok": False, "error": "HTTP 405 на обоих URL. Проверьте настройки trueApiUrl.", "attempts": create_attempts}


@router.post("/report/withdrawal")
def suz_withdraw_report(body: dict):
    """Обёртка с защитой от двойной отправки (см. SendGuard)."""
    with SendGuard(doc_codes(body.get("productDocument", ""), "cis"), ("withdraw",), bool(body.get("allowDuplicates"))) as g:
        if g.error:
            log.info(f"[DUP] /report/withdrawal отклонён: {g.error}")
            return {"ok": False, "duplicate": True, "error": g.error}
        return _suz_withdraw_report_impl(body)


def _suz_withdraw_report_impl(body: dict):
    """Вывод из оборота — LK_RECEIPT через True API (документация ГИС МТ, п. 4.1.8).

    Как ввод в оборот, но код в products — поле "cis", а не "uit_code".
    """
    product_document = body.get("productDocument", "")
    signature = body.get("signature", "")
    pg = body.get("productGroup", "meat")
    dl_id = body.get("dl_id", "")
    task_id = body.get("task_id", "")
    user_id = body.get("user_id", "")
    user_login = body.get("user_login", "")
    if not product_document:
        return {"ok": False, "error": "productDocument обязателен"}

    token = state.suz_config.get("trueApiToken", "") or state.suz_config.get("clientToken", "")
    if not token:
        return {"ok": False, "error": "Токен True API не настроен"}
    base = state.suz_config.get("trueApiUrl", "https://markirovka.crpt.ru").rstrip("/")
    urls = [
        f"{base}/api/v3/true-api/lk/documents/create?pg={pg}",
        f"{base}/lk/documents/create?pg={pg}",
    ]
    req_body = {
        "document_format": "MANUAL",
        "product_document": product_document,
        "type": "LK_RECEIPT",
        "signature": signature,
    }
    create_attempts = []
    for url in urls:
        try:
            resp = http_req.post(url, headers={
                "Content-Type": "application/json", "Accept": "application/json",
                "Authorization": f"Bearer {token}",
            }, json=req_body, timeout=send_timeout(codes_count(product_document)),
                allow_redirects=False)
            log.info(f"[WITHDRAW] POST {url} → {resp.status_code} {resp.text[:300]}")
            create_attempts.append(f"{url} → HTTP {resp.status_code}: {resp.text[:300]}")
            if resp.status_code in (200, 201):
                try:
                    data = resp.json()
                except ValueError:
                    data = resp.text
                # Документ принят ГИС МТ; ниже только разбор для истории.
                doc_id = data if isinstance(data, str) else (data.get("value", "") if isinstance(data, dict) else "")
                cnt, nm, gtin2, inn, action = 0, "", "", "", ""
                products, products_summary = [], []   # [{gtin, name, count}]
                try:
                    doc = json.loads(b64m.b64decode(product_document).decode("utf-8"))
                    products = doc.get("products", []) or []
                    cnt = len(products)
                    inn, action = doc.get("inn", ""), doc.get("action", "")
                    # Все товары документа: в LK_RECEIPT штатно несколько GTIN.
                    _by_gtin = {}
                    for p in products:
                        gm2 = re.match(r"01(\d{14})", p.get("cis", ""))
                        if not gm2:
                            continue
                        g = gm2.group(1)
                        if g not in _by_gtin:
                            cd2 = next((x for x in state.catalog_db if x.get("gtin") == g), None)
                            entry = {"gtin": g, "name": (cd2.get("name", "") if cd2 else ""), "count": 0}
                            _by_gtin[g] = entry
                            products_summary.append(entry)
                        _by_gtin[g]["count"] += 1
                    nm = products_summary[0]["name"] if products_summary else ""
                    gtin2 = products_summary[0]["gtin"] if products_summary else ""
                except Exception as e:  # noqa: BLE001
                    log.error(f"[WITHDRAW] не удалось разобрать документ: {e}")
                km_events.add_many([p.get("cis", "") for p in products], "withdraw", user_login, doc_id or "")
                # Коды из отчётов магазинов — выбывшими (отчёт загорится зелёным).
                from app.routers import shop_reports as _shop_reports
                _shop_reports.apply_withdraw([p.get("cis", "") for p in products], doc_id or "", user_login)
                hist_save("withdraw", {
                    "id": str(uuid.uuid4()), "docId": doc_id, "name": nm, "gtin": gtin2,
                    "products_summary": products_summary,
                    "productDoc": product_document, "count": cnt,
                    "totalWeightKg": weight_kg_for_doc(body, products),
                    "goodsType": doc_goods_type(gtin2, weight_kg_for_doc(body, products)),
                    "productGroup": pg, "inn": inn, "action": action,
                    "createdAt": datetime.now(TZ).isoformat(), "status": "SENT", "data": data,
                    "dl_id": dl_id, "task_id": task_id, "user_id": user_id, "user_login": user_login,
                    "createUrl": url, "createRaw": resp.text[:500],
                })
                _prod_log = ", ".join(f"{p['name'] or p['gtin']} ({p['count']})" for p in products_summary) or (nm or gtin2)
                log_op(user_login, "Вывод из оборота", f"{_prod_log} — {cnt} КМ, причина: {action}")
                return {"ok": True, "data": data, "createUrl": url, "docId": doc_id, "attempts": create_attempts}
            if resp.status_code == 405:
                continue  # try next URL
            if resp.status_code in (401, 403):
                mark_token_expired("trueApiToken" if state.suz_config.get("trueApiToken") else "clientToken")
            try:
                ed = resp.json()
                em = ed.get("error_message") or ed.get("description") or json.dumps(ed, ensure_ascii=False)[:500]
            except (ValueError, AttributeError):
                em = resp.text[:500]
            return {"ok": False, "error": f"HTTP {resp.status_code}: {em}", "attempts": create_attempts}
        except Exception as e:
            # Ответа нет, но документ мог быть принят — второй URL не пробуем.
            create_attempts.append(f"{url} → исключение: {e}")
            log.error(f"[WITHDRAW] ответ не получен: {e}")
            _pre = doc_preview(product_document)
            save_unconfirmed("withdraw", {
                "id": str(uuid.uuid4()), "docId": "", "name": _pre["name"], "gtin": _pre["gtin"],
                "productDoc": product_document, "count": _pre["count"],
                "totalWeightKg": weight_kg_for_doc(body, _pre["products"]),
                "goodsType": doc_goods_type(_pre["gtin"], weight_kg_for_doc(body, _pre["products"])),
                "productGroup": pg, "inn": _pre["inn"], "action": _pre["action"],
                "createdAt": datetime.now(TZ).isoformat(), "data": "",
                "dl_id": dl_id, "task_id": task_id, "user_id": user_id, "user_login": user_login,
                "createUrl": url, "sendError": str(e)[:300],
            }, "Вывод из оборота", user_login)
            return {"ok": False, "attempts": create_attempts,
                    "error": f"Ответ ГИС МТ не получен ({e}). Документ мог быть принят — "
                             f"проверьте в ГИС МТ перед повторной отправкой."}
    return {"ok": False, "error": "HTTP 405 на обоих URL. Проверьте настройки trueApiUrl.", "attempts": create_attempts}


# ── Очередь ввода в оборот после нанесения (app/services/circ_queue.py) ──

@router.post("/circ-queue")
def circ_queue_add(body: dict):
    """Подписанный документ ввода в оборот — отправить, как только ГИС МТ
    примет отчёт о нанесении utilId."""
    from app.services import circ_queue
    circ = body.get("circ") or {}
    if not isinstance(circ, dict) or not circ.get("productDocument") or not circ.get("signature"):
        return {"ok": False, "error": "Нет подписанного документа"}
    util_id = str(body.get("utilId") or "").strip()
    if not util_id:
        return {"ok": False, "error": "Нет номера отчёта о нанесении"}
    rec = circ_queue.enqueue(util_id, circ, {"valSessionId": body.get("valSessionId"), "name": body.get("name")})
    return {"ok": True, "item": rec}


@router.get("/circ-queue")
def circ_queue_list(ids: str = ""):
    from app.services import circ_queue
    return {"ok": True, "items": circ_queue.list_items([x for x in ids.split(",") if x] or None)}


@router.post("/circ-queue/run")
def circ_queue_run(body: dict):
    """Проверить нанесение и отправить ввод в оборот сейчас — по отчётам из окна
    пакетной отправки (окно опрашивает, пока оно открыто). Фоновый проход
    ведущего процесса тоже работает; двойной отправки нет — общий замок."""
    from app.services import circ_queue
    ids = [str(x) for x in (body.get("ids") or [])][:200]
    if not ids:
        return {"ok": True, "sent": 0, "items": []}
    sent = circ_queue.process_once(ids)
    return {"ok": True, "sent": sent, "items": circ_queue.list_items(ids)}


@router.delete("/circ-queue/{qid}")
def circ_queue_cancel(qid: str):
    from app.services import circ_queue
    return {"ok": circ_queue.cancel(qid)}


_BAD_ST = {"REJECTED", "FAILED", "PARTIALLY", "CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR",
           "CANCELLED", "NOT_VALID"}


_ERR_MAX = 1000   # ошибок одного документа: по одной на код, документ до ~1000 кодов


def doc_errors(d) -> list:
    """Тексты ошибок из ответа СУЗ / ГИС МТ: errorReason (отчёт о нанесении
    отклонён), errors (документ ГИС МТ: строки или {code, text|description,
    cis}), rejectionReason, errorMessage. Код из ошибки — в конце строки."""
    out: list = []

    def add(x, cis=""):
        t = str(x or "").strip()
        if t and len(out) < _ERR_MAX:
            if cis and cis not in t:
                t = f"{t} (код {cis})"
            if t not in out:
                out.append(t)

    def walk(v, depth=0):
        if depth > 4 or len(out) >= _ERR_MAX:
            return
        if isinstance(v, dict):
            for k in ("errorReason", "rejectionReason", "errorMessage", "error_message"):
                if isinstance(v.get(k), str):
                    add(v[k])
            errs = v.get("errors")
            if isinstance(errs, list):
                for e in errs:
                    if isinstance(e, str):
                        add(e)
                    elif isinstance(e, dict):
                        c = e.get("cis")
                        c = ", ".join(map(str, c[:3])) if isinstance(c, list) else str(c or "")
                        if not c and isinstance(e.get("data"), dict) and isinstance(e["data"].get("cis"), list):
                            c = ", ".join(map(str, e["data"]["cis"][:3]))
                        add(e.get("text") or e.get("description") or e.get("message")
                            or (f"Ошибка {e.get('code')}" if e.get("code") is not None else ""), c)
            for k in ("details", "data", "result"):
                if isinstance(v.get(k), (dict, list)):
                    walk(v[k], depth + 1)
        elif isinstance(v, list):
            for x in v[:50]:
                walk(x, depth + 1)

    walk(d)
    return out


@router.get("/report/{rid}/status")
def suz_report_status(rid: str):
    """GET /api/v3/report/info?reportId=&omsId="""
    r = suz_call("GET", "/api/v3/report/info", params={"reportId": rid})
    if r["ok"]:
        d = r["data"]
        st = d.get("reportStatus", "UNKNOWN")
        with state.orders_lock:
            touched = False
            for o in state.orders_db:
                if o.get("reportId") == rid:
                    o["reportStatus"] = st
                    touched = True
                if o.get("circReportId") == rid:
                    o["circStatus"] = st
                    touched = True
            if touched:
                _db_save(ORDERS_F, state.orders_db)
        # Статус сохраняем сразу на сервере, не полагаясь на браузер.
        hist_store.set_status_by_doc("util", rid, st)
        errs = doc_errors(d) if st in _BAD_ST else []
        if errs or st not in _BAD_ST:
            # Принят после повторной проверки — старые ошибки больше не показываем.
            hist_store.set_errors_by_doc("util", rid, errs)
        return {"ok": True, "reportId": rid, "status": st, "data": d, "errors": errs}
    return JSONResponse({"ok": False, "error": r["error"]}, 200)


def _diagnose_doc(doc_id: str) -> list:
    """ГИС МТ отклонил документ без текста причины — смотрим статусы его кодов."""
    from app.services import cis_info
    for kind, need in (("circ", "APPLIED"), ("withdraw", "INTRODUCED")):
        codes = hist_store.codes_by_doc(kind, doc_id)
        if codes:
            try:
                return cis_info.diagnose(codes, need, state.suz_config.get("inn", ""))
            except Exception as e:  # noqa: BLE001 — диагностика не должна ронять проверку статуса
                log.warning(f"[CIRC] проверка кодов документа {doc_id}: {e}")
                return []
    return []


@router.get("/circ/{doc_id}/status")
def check_circ_status(doc_id: str, pg: str = "meat"):
    """Статус документа ввода/вывода из оборота.

    Путь — /api/v4/true-api/doc/{docId}/info (True API v759.0, п. 6.3).
    Варианты v3 (/doc/{id}/info, /documents/{id}/info) ЦРПТ отключил — см.
    «Отключение устаревших методов True API». Запасной /lk/documents/{id}/info —
    на случай прокси, где v4 не проброшен. Родовая ошибка роутера («метод с
    указанным URL не найден») — пробуем следующий путь; содержательный ответ
    («Документ не найден») возвращаем сразу.
    pg — товарная группа самого документа (поиск в ГИС МТ зависит от неё);
    глобальный конфиг — только если pg не передан.
    """
    pg_val = pg or state.suz_config.get("productGroup", "meat")
    candidates = [
        f"/api/v4/true-api/doc/{doc_id}/info",
        f"/lk/documents/{doc_id}/info",
    ]
    _generic_not_found_markers = (
        "метод с указанным url не найден", "method not found", "not found on this server",
        "вернул html вместо json",
    )
    attempts = []
    for path in candidates:
        r = true_api_call("GET", path, params={"pg": pg_val})
        if r["ok"]:
            d = r["data"]
            if isinstance(d, list) and d:
                d = d[0]
            if isinstance(d, dict):
                st = d.get("status", "")
                # Сохраняем сразу; проверка общая для ввода и вывода — обновляем обе истории.
                errs = doc_errors(d) if st in _BAD_ST else []
                if st in _BAD_ST and not errs:
                    errs = _diagnose_doc(doc_id)
                if st:
                    hist_store.set_status_by_doc("circ", doc_id, st)
                    hist_store.set_status_by_doc("withdraw", doc_id, st)
                    if errs or st not in _BAD_ST:
                        hist_store.set_errors_by_doc("circ", doc_id, errs)
                        hist_store.set_errors_by_doc("withdraw", doc_id, errs)
                    from app.routers import shop_reports as _shop_reports
                    _shop_reports.apply_doc_status(doc_id, st)
                return {"ok": True, "status": st, "data": d, "errors": errs}
            return {"ok": True, "status": str(d)}
        sc = r.get("status_code", 0)
        err = r.get("error", "") or ("HTTP " + str(sc))
        attempts.append(f"{path} → {err}")
        is_generic_route_miss = sc in (405, 410) or any(m in err.lower() for m in _generic_not_found_markers)
        if is_generic_route_miss:
            continue
        # Содержательный ответ настоящего эндпоинта — это результат проверки.
        return {"ok": False, "error": err, "attempts": attempts}
    return {
        "ok": False,
        "error": (
            "Не найден рабочий путь True API для проверки статуса — перепробовано "
            f"{len(candidates)} вариантов, все ответили общей ошибкой роутера (см. attempts). "
            "Нужен точный путь из документации ГИС МТ или от поддержки СУЗ."
        ),
        "attempts": attempts,
    }


# Товарные группы: productGroupId → (alias, название) — из общих правил маркировки.
_PRODUCT_GROUP_NAMES = {g["code"]: (g["alias"], g["name"]) for g in PRODUCT_GROUPS}


@router.get("/balance")
def suz_balance():
    """Баланс денежных средств по всем подключённым товарным группам.
    GET /elk/product-groups/balance/all (True API/ГИС МТ, раздел 3.8.1).
    Баланс в ответе — в копейках; переводим в рубли для отображения.
    Группы без выставленного баланса (нулевой или неактивированный статус)
    могут вообще не содержать поля "balance" — трактуем это как 0.

    Путь в документации дан относительно базы "<домен>/api/v3/true-api"
    (см. раздел «Информация о стендах») — так же, как /lk/documents/create
    для создания документов. Голый домен + путь на практике вернул HTML
    вместо JSON — значит, как и с созданием документа, нужен явный
    префикс версии. Пробуем несколько вариантов."""
    candidates = [
        "/api/v3/true-api/elk/product-groups/balance/all",
        "/elk/product-groups/balance/all",
        "/api/v4/true-api/elk/product-groups/balance/all",
    ]
    attempts = []
    r = None
    for path in candidates:
        r = true_api_call("GET", path)
        if r["ok"]:
            break
        attempts.append(f"{path} → {r.get('error', '')}")
    if not r or not r["ok"]:
        return {"ok": False, "error": (r.get("error", "") if r else "нет ответа"), "attempts": attempts}
    data = r["data"]
    if not isinstance(data, list):
        return {"ok": False, "error": "Неожиданный формат ответа от True API"}
    rows = []
    for item in data:
        if not isinstance(item, dict):
            continue
        pgid = item.get("productGroupId")
        alias, name = _PRODUCT_GROUP_NAMES.get(pgid, ("", f"Группа #{pgid}"))
        rows.append({
            "productGroupId": pgid,
            "productGroup": alias,
            "name": name,
            "balanceKopecks": item.get("balance", 0),
            "balanceRub": round(item.get("balance", 0) / 100, 2),
            "contractId": item.get("contractId"),
            "organisationId": item.get("organisationId"),
        })
    return {"ok": True, "balances": rows}


@router.post("/cises/info")
def suz_cises_info(body: dict):
    """Сведения о кодах из ГИС МТ: статус (нанесён / в обороте / выбыл …),
    производитель, владелец, товар, даты — app/services/cis_info.py."""
    from app.services import cis_info
    return cis_info.fetch(body.get("codes") or [], state.suz_config.get("inn", ""))


@router.post("/cz/check")
def cz_code_check(body: dict):
    """Проверка КМ: сведения «Честного ЗНАКа» (как в мобильном приложении) и
    статус кода в ГИС МТ (эмитирован / нанесён / в обороте / выбыл / не найден)
    — app/services/cz_check.py, full_check()."""
    from app.services import cz_check
    return cz_check.full_check(str(body.get("code") or ""))


@router.post("/cises/check")
def suz_cises_check(body: dict):
    """Реальная проверка кодов маркировки в ГИС МТ — /cises/check (True API/
    ГИС МТ, раздел 5.1.7 «Метод верификации кода маркировки»).

    В отличие от локальной «Валидации» (которая проверяет только СТРУКТУРУ
    кода — правильную длину, наличие AI 01/21/93 и т.п.), этот метод
    подтверждает, что код с указанной криптографической частью
    ДЕЙСТВИТЕЛЬНО зарегистрирован в ГИС МТ и не является подделкой/уже
    использованным. Требует полный код С крипто-хвостом (не путать с
    _stripCryptoTail(), который используется для другого — для полей
    uit_code при вводе в оборот).

    Ограничения метода: не чаще раза в 2 секунды, максимум 1000 кодов за
    запрос — поэтому большой список проверяется частями по 1000."""
    codes = body.get("codes", [])
    if not codes:
        return {"ok": False, "error": "Список кодов пуст"}
    if len(codes) > CISES_CHECK_MAX:
        return {"ok": False, "error": f"Слишком много кодов (максимум {CISES_CHECK_MAX}, передано {len(codes)})"}

    # Лимит метода — 1000 кодов за запрос и не чаще раза в 2 секунды:
    # большой список отправляем частями по 1000 с паузой между ними.
    # Документация непоследовательна насчёт префикса версии в пути — пробуем
    # по порядку, найденный путь используем для остальных частей.
    candidates = [
        "/api/v3/true-api/cises/check",
        "/cises/check",
        "/api/v4/true-api/cises/check",
    ]
    attempts = []
    path_ok = None
    all_ok = True
    quantity = 0
    invalid = []
    for n, i in enumerate(range(0, len(codes), CISES_CHECK_CHUNK)):
        part = codes[i:i + CISES_CHECK_CHUNK]
        if n:
            time.sleep(CISES_CHECK_PAUSE)
        r = None
        for path in ([path_ok] if path_ok else candidates):
            r = true_api_call("POST", path, body={"codes": part})
            if r["ok"]:
                path_ok = path
                break
            attempts.append(f"{path} → {r.get('error', '')}")
        if not r or not r["ok"]:
            done = f" (проверено {i} из {len(codes)})" if i else ""
            return {"ok": False, "error": (r.get("error", "") if r else "нет ответа") + done, "attempts": attempts}
        data = r["data"]
        if not isinstance(data, dict):
            return {"ok": False, "error": "Неожиданный формат ответа от True API"}
        if not data.get("result"):
            all_ok = False
            bad = data.get("codes") or []
            # result=false без списка — ни один код этой части не подтверждён
            invalid.extend(bad if bad else part)
        try:
            quantity += int(data.get("quantity") or len(part))
        except (TypeError, ValueError):
            quantity += len(part)
    return {
        "ok": True,
        "result": all_ok,
        "quantity": quantity,
        "invalidCodes": invalid,
        "parts": (len(codes) + CISES_CHECK_CHUNK - 1) // CISES_CHECK_CHUNK,
    }
