"""Агрегация коробок (КИТУ) с ТСД: список, сканирование кодов и печать этикеток.

Доступно администратору и оператору; права на принтеры (users.printers) и
шаблоны этикеток с полем «Код коробки (КИТУ)» (labels.operators) проверяются на сервере.
"""
from __future__ import annotations

from datetime import datetime
import re
import uuid

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool

from app.core import agg_store
from app.core.config import TZ
from app.core.oplog import log_op
from app.routers import aggregation, labels, tsd
from app.stores import state

router = APIRouter(prefix="/api/tsd/agg", tags=["tsd-agg"])


def _now_iso() -> str:
    return datetime.now(TZ).isoformat()


def _catalog_card(gtin: str) -> dict:
    return next((c for c in state.catalog_db if c.get("gtin") == gtin), None) or {}


def _tpl_has_kitu(t: dict) -> bool:
    return any(f.get("binding") == "kitu" for f in (t.get("fields") or []))


def _user_printers(u: dict) -> list[dict]:
    if u.get("role") == "admin":
        return list(state.printers_db or [])
    allowed = {str(x) for x in (u.get("printers") or [])}
    return [p for p in (state.printers_db or []) if str(p.get("id")) in allowed]


def _user_kitu_templates(u: dict) -> list[dict]:
    uid = str(u.get("id") or "")
    is_admin = u.get("role") == "admin"
    out = []
    for t in state.labels_db or []:
        if not _tpl_has_kitu(t):
            continue
        if is_admin or uid in [str(x) for x in (t.get("operators") or [])]:
            out.append(t)
    return out


def print_options(u: dict) -> dict:
    """Доступные пользователю принтеры и шаблоны этикеток с КИТУ."""
    prns = _user_printers(u)
    tpls = _user_kitu_templates(u)
    cfg = aggregation.settings()
    want_tpl = str(cfg.get("templateId") or "")
    def_tpl = want_tpl if any(str(t.get("id")) == want_tpl for t in tpls) else (str(tpls[0]["id"]) if tpls else "")
    return {
        "printers": [{"id": str(p["id"]), "name": p.get("name") or p.get("ip") or ""} for p in prns],
        "templates": [{"id": str(t["id"]), "name": t.get("name") or "", "widthMm": t.get("widthMm") or 58,
                       "heightMm": t.get("heightMm") or 40} for t in tpls],
        "defaultTemplateId": def_tpl,
        "defaultCapacity": int(cfg.get("capacity") or 10),
    }


def _media_for(t: dict, p: dict) -> str:
    """Подбирает рулон принтера под размер шаблона коробки (как _agMediaFor в agg.js)."""
    def _eq(a, b) -> bool:
        return abs(float(a or 0) - float(b or 0)) < 0.05

    tw, th = t.get("widthMm"), t.get("heightMm")
    for m in p.get("media") or []:
        if _eq(m.get("widthMm"), tw) and _eq(m.get("heightMm"), th):
            return str(m.get("name") or "")
    if _eq(p.get("widthMm"), tw) and _eq(p.get("heightMm"), th):
        return ""
    return labels.MEDIA_FROM_TEMPLATE


def _label_record(box: dict) -> dict:
    codes = box.get("codes") or []
    grams = sum(int(c.get("grams") or 0) for c in codes)
    names = list(dict.fromkeys(str(c.get("name") or "") for c in codes if c.get("name")))
    gtins = list(dict.fromkeys(str(c.get("gtin") or "") for c in codes if c.get("gtin")))
    dd = datetime.now(TZ).strftime("%d.%m.%Y")
    kg_str = f"{grams / 1000:.3f}".replace(".", ",")
    return {
        "kitu": box.get("kitu", ""),
        "boxCount": str(len(codes)),
        "boxWeight": kg_str,
        "name": ", ".join(names),
        "gtin": gtins[0] if len(gtins) == 1 else "",
        "weight": kg_str if grams else "",
        "date": dd,
        "productionDate": dd,
        "code": "",
    }


@router.get("/boxes")
def list_boxes(request: Request):
    u = tsd.auth(request, "operator", "admin")
    boxes = agg_store.list_boxes(statuses=("open", "closed", "error"), limit=100)
    out = {"ok": True, "boxes": [aggregation.box_summary(b) for b in boxes]}
    out.update(print_options(u))
    return out


@router.post("/boxes")
def create_box(request: Request, body: dict):
    u = tsd.auth(request, "operator", "admin")
    return aggregation.create_box({"capacity": body.get("capacity"), "actor": u["login"]})


@router.get("/boxes/{box_id}")
def get_box(request: Request, box_id: str):
    tsd.auth(request, "operator", "admin")
    return aggregation.get_box(box_id)


@router.post("/boxes/{box_id}/codes")
def add_code(request: Request, box_id: str, body: dict):
    u = tsd.auth(request, "operator", "admin")
    payload = dict(body or {}, actor=u["login"])
    res = aggregation.add_code(box_id, payload)
    if res.get("ok"):
        box = agg_store.get(box_id)
        if box:
            res["codes"] = box.get("codes") or []
    return res


@router.post("/boxes/{box_id}/remove")
def remove_code(request: Request, box_id: str, body: dict):
    tsd.auth(request, "operator", "admin")
    res = aggregation.remove_code(box_id, body or {})
    if res.get("ok"):
        box = agg_store.get(box_id)
        if box:
            res["codes"] = box.get("codes") or []
    return res


@router.post("/boxes/{box_id}/status")
def set_status(request: Request, box_id: str, body: dict):
    u = tsd.auth(request, "operator", "admin")
    payload = dict(body or {}, actor=u["login"])
    return aggregation.set_status(box_id, payload)


@router.post("/boxes/{box_id}/print")
async def print_box(request: Request, box_id: str, body: dict):
    u = tsd.auth(request, "operator", "admin")
    pid = str(body.get("printerId") or "").strip()
    tid = str(body.get("templateId") or "").strip()
    prn = next((p for p in _user_printers(u) if str(p.get("id")) == pid), None)
    tpl = next((t for t in _user_kitu_templates(u) if str(t.get("id")) == tid), None)
    if not prn:
        return {"ok": False, "error": "Нет доступа к выбранному принтеру"}
    if not tpl:
        return {"ok": False, "error": "Нет доступа к выбранному шаблону с кодом КИТУ"}
    box = agg_store.get(box_id)
    if not box:
        return {"ok": False, "error": "Коробка не найдена"}
    try:
        copies = max(1, min(20, int(body.get("copies") or 1)))
    except (TypeError, ValueError):
        copies = 1
    rec = _label_record(box)
    media = _media_for(tpl, prn)
    return await run_in_threadpool(
        labels.print_labels,
        str(tpl["id"]),
        {"printerId": str(prn["id"]), "records": [rec], "copies": copies, "mediaName": media},
        u["login"],
    )


@router.post("/sync")
def sync_boxes(request: Request, body: dict):
    """Синхронизация коробок КИТУ, собранных на ТСД в офлайне."""
    u = tsd.auth(request, "operator", "admin")
    raw_boxes = list((body or {}).get("boxes") or [])[:100]
    cfg = aggregation.settings()
    def_cap = int(cfg.get("capacity") or 10)
    results = []
    for item in raw_boxes:
        client_id = str((item or {}).get("clientId") or "").strip() or str(uuid.uuid4())
        srv_id = str((item or {}).get("id") or "").strip()
        existing = None
        if srv_id and not srv_id.startswith("loc_"):
            existing = agg_store.get(srv_id)
        if not existing:
            existing = agg_store.find_by_client_id(client_id)
        if existing and existing.get("status") not in ("open", "closed", "error"):
            results.append({"clientId": client_id, "ok": False, "error": "Коробка уже отправлена в ГИС МТ"})
            continue
        try:
            cap = max(1, min(10000, int((item or {}).get("capacity") or (existing or {}).get("capacity") or def_cap)))
        except (TypeError, ValueError):
            cap = def_cap
        want_status = "closed" if (item or {}).get("status") == "closed" else "open"
        valid_codes = []
        seen_ki = set()
        warnings = []
        first_pg = str((item or {}).get("pg") or (existing or {}).get("pg") or "")
        for c in (item or {}).get("codes") or []:
            raw_code = str((c or {}).get("code") or (c or {}).get("ki") or "").strip()
            if not raw_code:
                continue
            ki = aggregation.ki_of(raw_code)
            if not re.match(r"^01\d{14}21.", ki):
                warnings.append(f"Неверный формат КМ: {raw_code[:24]}")
                continue
            if ki in seen_ki:
                continue
            other = agg_store.find_code(ki)
            if other and (not existing or other.get("id") != existing.get("id")):
                warnings.append(f"КИ {ki[:21]} уже в коробке {other.get('kitu')}")
                continue
            seen_ki.add(ki)
            gtin = ki[2:16]
            card = _catalog_card(gtin)
            grams = (c or {}).get("grams")
            if grams in (None, ""):
                mw = re.search(r"3103(\d{6})$", raw_code.replace("\x1d", ""))
                grams = int(mw.group(1)) if mw else 0
            pg = card.get("productGroup") or str((c or {}).get("pg") or "") or ""
            if not first_pg and pg:
                first_pg = pg
            valid_codes.append({
                "ki": ki,
                "code": raw_code,
                "gtin": gtin,
                "name": str((c or {}).get("name") or card.get("name") or ""),
                "grams": int(grams or 0),
                "pg": pg,
                "at": str((c or {}).get("at") or _now_iso()),
            })
        if existing:
            existing["clientId"] = existing.get("clientId") or client_id
            existing["codes"] = valid_codes
            existing["capacity"] = cap
            existing["status"] = want_status
            if first_pg:
                existing["pg"] = first_pg
            agg_store.save(existing)
            box = existing
        else:
            try:
                kitu = aggregation.new_kitu()
            except ValueError as e:
                results.append({"clientId": client_id, "ok": False, "error": str(e)})
                continue
            box = {
                "id": str(uuid.uuid4()),
                "clientId": client_id,
                "kitu": kitu,
                "status": want_status,
                "pg": first_pg,
                "capacity": cap,
                "terminalId": "",
                "createdAt": str((item or {}).get("createdAt") or _now_iso()),
                "createdBy": u["login"],
                "codes": valid_codes,
            }
            agg_store.save(box)
            log_op(u["login"], "Агрегация (ТСД офлайн): коробка", f"{kitu} ({len(valid_codes)} КМ)")
        results.append({
            "clientId": client_id,
            "ok": True,
            "box": box,
            "summary": aggregation.box_summary(box),
            "warnings": warnings,
        })
    out = {"ok": True, "results": results}
    out.update(print_options(u))
    return out
