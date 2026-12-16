"""Администратор на ТСД: отчёты валидации, отчёты магазинов, поиск по коду.

  GET  /api/tsd/admin/val?seg=&q=&page=  — отчёты валидации (фильтры и счётчики
                                           как в программе), статусы, ВСД;
  PUT  /api/tsd/admin/val/{id}/vsd       — выбрать ВСД («-» — убрать, пусто — подобрать);
  POST /api/tsd/admin/request            — запрос «отправить в ГИС МТ» ({kind: val|shop,
                                           ids, cancel});
  GET  /api/tsd/admin/shop/{id}          — отчёт магазина с кодами;
  GET  /api/tsd/admin/find?code=         — где этот код: отчёты валидации и магазинов.

Документы в ГИС МТ подписываются электронной подписью (КриптоПро) на ПК, где
открыта программа, — на ТСД подписи нет. Поэтому с ТСД отправка — запрос:
программа показывает его в уведомлениях («колокольчик») и одной кнопкой
открывает окно отправки (GET /api/tsd-requests). Выполненный запрос снимается
сам, когда документы ушли.
"""
from __future__ import annotations

from datetime import datetime
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from app.core import pool_store
from app.core.authz import require_role
from app.core.config import TZ
from app.core.oplog import log_op
from app.routers import shop_reports, val_sessions
from app.routers.tsd import auth
from app.stores import state

router = APIRouter(prefix="/api/tsd/admin", tags=["tsd"])
# Для программы (вход по сессии администратора): запросы с ТСД
req_router = APIRouter(prefix="/api/tsd-requests", tags=["tsd"])

_IDS_MAX = 200


@router.get("/val")
def admin_val(request: Request, seg: str = "", q: str = "", page: int = 1):
    auth(request, "admin")
    return val_sessions.tsd_page(seg=seg, q=q[:100], page=page, limit=20)


@router.put("/val/{sess_id}/vsd")
async def admin_val_vsd(sess_id: str, request: Request):
    u = auth(request, "admin")
    body = await request.json()
    uuid_ = str((body or {}).get("uuid") or "").strip()[:64]
    return await run_in_threadpool(val_sessions.set_vsd, sess_id, uuid_, u["login"])


@router.post("/request")
async def admin_request(request: Request):
    u = auth(request, "admin")
    body = await request.json() or {}
    kind = body.get("kind")
    ids = [str(x) for x in (body.get("ids") or [])][:_IDS_MAX]
    if kind not in ("val", "shop") or not ids:
        raise HTTPException(400, "Не указаны отчёты")
    cancel = bool(body.get("cancel"))
    req = None if cancel else {
        "at": datetime.now(TZ).isoformat(), "by": u["login"], "byName": u.get("name") or u["login"],
        "device": unquote(request.headers.get("x-tsd-device") or "")[:60]}
    fn = val_sessions.set_send_request if kind == "val" else shop_reports.set_send_req
    n = await run_in_threadpool(fn, ids, req)
    what = "отчётов валидации" if kind == "val" else "отчётов магазинов"
    log_op(u["login"], ("Отменён запрос на отправку с ТСД" if cancel else "Запрошена отправка в ГИС МТ с ТСД"),
           f"{what}: {n}")
    return {"ok": True, "n": n}


@router.get("/shop/{rid}")
def admin_shop(rid: str, request: Request):
    auth(request, "admin")
    r = shop_reports.get_full(rid)
    if not r:
        raise HTTPException(404, "Отчёт не найден")
    codes = [{"code": c.get("code") or "", "name": c.get("name") or "", "gtin": c.get("gtin") or "",
              "weightG": c.get("weightG") or 0, "costKop": c.get("costKop") or 0, "out": bool(c.get("out"))}
             for c in (r.get("codes") or [])]
    head = {k: r.get(k) for k in ("id", "shopName", "login", "createdAt", "action", "actionName", "actionDate",
                                  "other", "status", "docId", "kpp", "sendReq", "count", "productGroup")}
    return {"ok": True, "report": head, "codes": codes}


@router.get("/find")
def admin_find(request: Request, code: str = ""):
    auth(request, "admin")
    code = str(code or "")[:400]
    plain = code.replace("\x1d", "")
    gtin = plain[2:16] if plain.startswith("01") and len(plain) >= 16 else ""
    card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None) if gtin else None
    pool = sum(b["count"] for b in pool_store.batch_stats() if b["gtin"] == gtin) if gtin else 0
    return {"ok": True, "gtin": gtin, "name": (card or {}).get("name") or "", "pool": pool,
            "val": val_sessions.find_code(code), "shop": shop_reports.find_code(code)}


# ── программа: запросы с ТСД ──

def pending() -> dict:
    """Открытые запросы с ТСД: отчёты валидации и отчёты магазинов."""
    return {"val": val_sessions.send_requests(), "shop": shop_reports.send_requests()}


@req_router.get("")
def requests_list(actor: str = ""):
    require_role(actor, "admin")
    p = pending()
    return {"ok": True, "val": [{"id": str(it.get("id")), "name": val_sessions.tsd_item(it)["name"],
                                 "sendReq": it.get("sendReq")} for it in p["val"]],
            "shop": [{"id": r.get("id"), "shop": r.get("shopName") or r.get("login") or "", "sendReq": r.get("sendReq")}
                     for r in p["shop"]]}


def notify_items() -> list:
    """Уведомления (колокольчик): «С ТСД запрошена отправка»."""
    p = pending()
    out = []
    val = p["val"]
    if val:
        reqs = sorted((it.get("sendReq") or {} for it in val), key=lambda req: str(req.get("at") or ""))
        last = reqs[-1]
        names = ", ".join((val_sessions.tsd_item(it)["name"] or "отчёт")[:40] for it in val[:3]) \
            + (" и др." if len(val) > 3 else "")
        out.append({"id": f"tsdreq-val-{last.get('at', '')}-{len(val)}", "level": "warn",
                    "title": f"С ТСД запрошена отправка в ГИС МТ: {len(val)} отч. валидации",
                    "text": f"{last.get('byName') or last.get('by') or ''}"
                            f"{' («' + last['device'] + '»)' if last.get('device') else ''}: {names}. "
                            "Нажмите — откроется окно отправки.",
                    "section": "tsdreq:val", "at": last.get("at") or ""})
    for r in p["shop"]:
        q = r.get("sendReq") or {}
        out.append({"id": f"tsdreq-shop-{r.get('id')}-{q.get('at', '')}", "level": "warn",
                    "title": "С ТСД запрошена отправка отчёта магазина",
                    "text": f"{r.get('shopName') or r.get('login') or ''}: {r.get('actionName') or r.get('action') or ''},"
                            f" {r.get('count') or 0} КМ. Нажмите — отчёт откроется в «Выводе из оборота».",
                    "section": f"tsdreq:shop:{r.get('id')}", "at": q.get("at") or ""})
    return out
