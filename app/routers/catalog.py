from __future__ import annotations
import io
import re
import uuid
import zipfile
from datetime import datetime

import csv
import openpyxl
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from app.core.fastjson import FastRoute
from app.core.config import CATALOG_F, TZ
from app.core.db import save as _db_save
from app.core.authz import require_role
from app.core.oplog import log_op
from app.services.dm_bitmap import ean13_check_digit
from app.services.suz_client import (fetch_declaration_from_nk, fetch_shelf_life_from_nk, true_api_call,
                                     numeric_only, qty_unit, to_base, unit_norm, KIND_UNITS)
from app.stores import state
from app.core.logging_setup import get_logger

log = get_logger("sglmark.catalog")

router = APIRouter(route_class=FastRoute, prefix="/api/catalog", tags=["catalog"])


def _parse_shelf_life_days(text: str) -> str:
    """Срок годности из текста атрибута НК («2 недели», «1 год») — в сутках.

    Приблизительно (месяц = 30, год = 365): это автоподстановка, правится вручную."""
    import re
    m = re.search(r"(\d+(?:[.,]\d+)?)", text or "")
    if not m:
        return ""
    num = float(m.group(1).replace(",", "."))
    lower = (text or "").lower()
    if "час" in lower or re.search(r"(?<![а-яё])ч(?![а-яё])", lower):
        # Скоропортящееся — в часах; неполные сутки не округляем вверх.
        return str(int(num // 24)) if num >= 24 else ""
    mult = 1
    if "недел" in lower:
        mult = 7
    elif "месяц" in lower:
        mult = 30
    elif "год" in lower or "лет" in lower:
        mult = 365
    return str(round(num * mult))


def _kind(item: dict) -> str:
    """Характеристика товара из True API: wt / vol / len / unit или ""."""
    k = str(item.get("variableProperty") or "").strip().lower()
    return k if k in KIND_UNITS else ""


def _net_weight(item: dict, nk_net: tuple = ("", "")) -> tuple[str, str]:
    """Вес / объём / длина / количество фиксированного товара с единицей — по
    документации True API (product/info): «volumeWeight» («Заявленный объём /
    вес нетто», строка с единицей: «400 г», «0,5 л»); без единицы — по
    «variableProperty» (wt — кг/г, vol — л/мл, len — м/мм, unit — шт) и
    «variablePropertyMax» (в согласованной единице: г, мл, мм, шт); затем
    «netWeight» («Масса нетто»), атрибуты НК, «coreWeight» (г) и «coreVolume» (мл)."""
    kind = _kind(item)
    base = KIND_UNITS[kind][0] if kind else "г"
    vw = item.get("volumeWeight")
    if vw not in (None, ""):
        num, unit = qty_unit(vw)
        if num and unit:
            return num, unit
    vpm = item.get("variablePropertyMax")
    if vpm not in (None, "", 0, "0") and kind:
        return numeric_only(vpm), base
    if vw not in (None, ""):
        num, _u = qty_unit(vw)
        if num:
            return num, base
    nw = item.get("netWeight")
    if nw not in (None, ""):
        num, unit = qty_unit(nw, item.get("weightUnit") or "")
        if num:
            return num, unit or "г"
    if nk_net[0]:
        return nk_net[0], nk_net[1] or "г"
    for key, unit in (("coreWeight", "г"), ("coreVolume", "мл")):
        v = item.get(key)
        if v not in (None, "", 0, "0"):
            return numeric_only(v), unit
    # Старые ответы: weight / volume с weightUnit / volumeUnit
    for key, ukey in (("weight", "weightUnit"), ("volume", "volumeUnit")):
        v = item.get(key)
        if v not in (None, ""):
            num, unit = qty_unit(v, item.get(ukey) or "")
            if num:
                return num, unit or "г"
    return "", ""


def _range(item: dict, fb_min: str, fb_max: str) -> tuple[str, str, str]:
    """Диапазон переменной характеристики: (от, до) в согласованной единице
    (г, мл, мм, шт) и единица для показа в карточке. «variablePropertyMin/Max»
    True API уже в согласованной единице; «weightMin/Max» бывают в кг («0,3 кг»)."""
    kind = _kind(item) or "wt"
    base, big = KIND_UNITS[kind]
    lo, hi = item.get("variablePropertyMin"), item.get("variablePropertyMax")
    if hi not in (None, "", 0, "0") and _kind(item):
        return numeric_only(lo) if lo not in (None, "") else "", numeric_only(hi), base
    show = base
    out = []
    for key, fb in (("weightMin", fb_min), ("weightMax", fb_max)):
        v = item.get(key)
        if v in (None, ""):
            out.append(fb)
            continue
        if qty_unit(v, base)[1] == big:
            show = big
        out.append(to_base(v, base)[0])
    return out[0], out[1], show


def _card_from_nk_item(item: dict, declaration: str = "", declaration_date: str = "",
                        shelf_life: str = "", shelf_life_attrs: list = None, category: str = "",
                        weight_min_fallback: str = "", weight_max_fallback: str = "",
                        composition: str = "", gost_tu: str = "", storage_conditions: str = "",
                        energy_value: str = "", nk_net: tuple = ("", "")) -> dict:
    # /product/info не всегда отдаёт isVarQuantity — смотрим и на диапазон веса.
    is_var_weight = bool(item.get("isVarQuantity")) or bool(item.get("weightMin")) or bool(item.get("weightMax")) \
        or bool(weight_min_fallback) or bool(weight_max_fallback)
    w_min, w_max, r_unit = _range(item, weight_min_fallback, weight_max_fallback) if is_var_weight else ("", "", "г")
    net, unit = ("", "") if is_var_weight else _net_weight(item, nk_net)
    return {
        "gtin": item.get("gtin", ""),
        "name": item.get("name", ""),
        "productGroup": item.get("productGroup", ""),
        "brand": item.get("brand", ""),
        "tnved": item.get("tnVedCode10", item.get("tnVedCode", item.get("tnvedCode", item.get("tnvedCode10", "")))),  # noinspection SpellCheckingInspection
        "weight": net,
        "unit": unit or "г",
        "packageType": item.get("packageType", ""),
        "inn": item.get("inn", ""),
        "variableWeight": str(is_var_weight).lower(),
        # Диапазон веса (только переменный вес) — для проверки при взвешивании.
        "weightMin": w_min,
        "weightMax": w_max,
        # В чём показывать диапазон (г/кг, мл/л, мм/м, шт); хранится в г / мл / мм / шт.
        "weightRangeUnit": r_unit,
        "declaration": declaration,
        "declarationDate": declaration_date,
        "shelfLife": shelf_life,
        "shelfLifeAttrs": shelf_life_attrs or [],
        "category": category,
        "composition": composition,
        "gostTu": gost_tu,
        "storageConditions": storage_conditions,
        "energyValue": energy_value,
        "innerUnitCount": item.get("innerUnitCount", 1),
        "productGroupId": item.get("productGroupId", 0),
    }


def _upsert_cards(results: list) -> tuple[int, int, int]:
    """Добавляет/обновляет карточки. Возвращает (added, updated, declarations_fetched).

    True API не отдаёт декларацию — её берём из НК отдельным методом; срок
    годности — из НК, а если там нет — из expireDuration карточки ГИС МТ. У каждого свой лимит: после HTTP 429 перестаём звать только его."""
    added = updated = decl_fetched = 0
    decl_rate_limited = False
    shelf_rate_limited = False
    # Ссылки на те же словари, что в state.catalog_db: update() меняет карточку.
    by_gtin = {c.get("gtin"): c for c in state.catalog_db if c.get("gtin")}
    new_cards = []
    for item in results:
        gtin = item.get("gtin", "")
        if not gtin:
            continue
        existing = by_gtin.get(gtin)
        decl_num = decl_date = ""
        if not decl_rate_limited:
            r = fetch_declaration_from_nk(gtin, item.get("inn", ""))
            if r.get("ok") and r.get("found"):
                decl_num, decl_date = r["number"], r["date"]
                decl_fetched += 1
            elif r.get("status_code") == 429:
                decl_rate_limited = True
        shelf_life = existing.get("shelfLife", "") if existing else ""
        shelf_life_attrs = existing.get("shelfLifeAttrs", []) if existing else []
        category = existing.get("category", "") if existing else ""
        composition = existing.get("composition", "") if existing else ""
        gost_tu = existing.get("gostTu", "") if existing else ""
        storage_conditions = existing.get("storageConditions", "") if existing else ""
        energy_value = existing.get("energyValue", "") if existing else ""
        weight_min_fb = existing.get("weightMin", "") if existing else ""
        weight_max_fb = existing.get("weightMax", "") if existing else ""
        nk_net = ("", "")
        # У /v3/product строгий лимит (100 в серии) — только для карточек без категории.
        if not shelf_rate_limited and not category:
            rs = fetch_shelf_life_from_nk(gtin)
            if rs.get("ok"):
                # "found" — только про срок годности, остальные поля независимы.
                category = rs.get("category", "")
                weight_min_fb = rs.get("weightMin", "") or weight_min_fb
                weight_max_fb = rs.get("weightMax", "") or weight_max_fb
                nk_net = (rs.get("netWeight", ""), rs.get("netUnit", ""))
                composition = rs.get("composition", "") or composition
                gost_tu = rs.get("gostTu", "") or gost_tu
                # storageConditions/energyValue — только ручной ввод, из НК не берём.
                if rs.get("found"):
                    shelf_life_attrs = rs["matches"]
                    primary = next((m for m in shelf_life_attrs if "годност" in m["name"].lower()), shelf_life_attrs[0])
                    shelf_life = _parse_shelf_life_days(primary["value"])
            elif rs.get("status_code") == 429:
                shelf_rate_limited = True
        # Срок годности из карточки ГИС МТ (expireDuration, True API v731.0+) — если НК его не дал.
        if not shelf_life and item.get("expireDuration"):
            shelf_life = _parse_shelf_life_days(str(item["expireDuration"]))
            if shelf_life:
                shelf_life_attrs = [{"name": "Срок годности (ГИС МТ)", "value": str(item["expireDuration"])}]
        card = _card_from_nk_item(item, decl_num, decl_date, shelf_life, shelf_life_attrs, category,
                                   weight_min_fb, weight_max_fb, composition, gost_tu, storage_conditions,
                                   energy_value, nk_net)
        if existing:
            if not card.get("weight") and card.get("variableWeight") != "true" and existing.get("weight"):
                card["weight"], card["unit"] = existing["weight"], existing.get("unit") or "г"
            for fld in ("declaration", "declarationDate", "inn", "packageType", "shelfLife", "category",
                        "weightMin", "weightMax", "minStock", "composition", "gostTu", "storageConditions", "energyValue"):
                if not card.get(fld) and existing.get(fld):
                    card[fld] = existing[fld]
            if not card.get("shelfLifeAttrs") and existing.get("shelfLifeAttrs"):
                card["shelfLifeAttrs"] = existing["shelfLifeAttrs"]
            existing.update(card)
            updated += 1
        else:
            card["id"] = str(uuid.uuid4())
            card["addedAt"] = datetime.now(TZ).isoformat()
            new_cards.append(card)
            by_gtin[gtin] = card  # чтобы дубли внутри ОДНОЙ партии тоже находились
            added += 1
    if new_cards:
        # Одной вставкой: insert(0, …) в цикле — O(n×N).
        state.catalog_db[:0] = new_cards
    return added, updated, decl_fetched


@router.post("/load-from-nk")
def load_from_national_catalog(body: dict):
    """Загрузка карточек из НК по списку GTIN (True API product/info, до 1000 за раз)."""
    gtins = body.get("gtins", [])
    if not gtins:
        return JSONResponse({"ok": False, "error": "Укажите список GTIN"}, 400)
    if len(gtins) > 1000:
        gtins = gtins[:1000]

    r = true_api_call("POST", "/api/v4/true-api/product/info", body={"gtins": gtins})
    if not r["ok"]:
        return JSONResponse({"ok": False, "error": r["error"]}, 200)

    try:
        data = r["data"]
        results = data.get("results", []) if isinstance(data, dict) else []
    except (KeyError, AttributeError) as e:
        return JSONResponse({"ok": False, "error": f"Ошибка парсинга: {e}"}, 200)

    added, updated, decl_fetched = _upsert_cards(results)
    _db_save(CATALOG_F, state.catalog_db)
    log_op(body.get("actor", ""), "Загрузка карточек из НК (по GTIN)",
           f"добавлено {added}, обновлено {updated}, деклараций получено {decl_fetched}, всего GTIN {len(gtins)}")
    return {"ok": True, "added": added, "updated": updated, "declarationsFetched": decl_fetched, "total": len(results), "results": results}


@router.post("/load-by-group")
def load_catalog_by_group(body: dict):
    """Загрузка карточек по товарной группе: product/gtin → список GTIN, product/info → карточки."""
    pg = body.get("productGroup", "milk")
    limit = min(body.get("limit", 100), 1000)

    try:
        r1 = true_api_call("GET", "/api/v4/true-api/product/gtin", params={
            "pg": pg, "limit": str(limit), "page": "0", "includeSubaccount": "false",
        })
        if not r1["ok"]:
            return JSONResponse({"ok": False, "error": f"Ошибка получения GTIN: {r1['error']}"}, 200)

        data1 = r1["data"]
        if isinstance(data1, str):
            return JSONResponse({"ok": False, "error": f"Неожиданный ответ: {data1[:200]}"}, 200)

        results1 = data1.get("results", []) if isinstance(data1, dict) else []
        if not results1:
            return {"ok": True, "added": 0, "updated": 0, "totalGtins": 0, "totalCards": 0, "msg": "Нет GTIN для этой товарной группы"}

        gtins = []
        for item in results1:
            g = item.get("gtin", "") if isinstance(item, dict) else str(item)
            if g:
                gtins.append(g)

        if not gtins:
            return {"ok": True, "added": 0, "updated": 0, "totalGtins": 0, "totalCards": 0, "msg": "Нет GTIN"}

        r2 = true_api_call("POST", "/api/v4/true-api/product/info", body={"gtins": gtins[:1000]})
        if not r2["ok"]:
            return JSONResponse({"ok": False, "error": f"Ошибка загрузки карточек: {r2['error']}"}, 200)

        data2 = r2["data"]
        results2 = data2.get("results", []) if isinstance(data2, dict) else []
        added, updated, decl_fetched = _upsert_cards(results2)
        _db_save(CATALOG_F, state.catalog_db)
        log_op(body.get("actor", ""), "Загрузка карточек из НК (по товарной группе)",
               f"группа {pg}: добавлено {added}, обновлено {updated}, деклараций получено {decl_fetched}, всего GTIN {len(gtins)}")
        return {"ok": True, "added": added, "updated": updated, "declarationsFetched": decl_fetched, "totalGtins": len(gtins), "totalCards": len(results2)}
    except (KeyError, TypeError, AttributeError) as e:
        # Неожиданная форма ответа True API.
        log.info(f"[CATALOG] Error: {e}")
        return JSONResponse({"ok": False, "error": str(e)}, 200)


# ── Локальный CRUD каталога ──
def _internal_ean13(value: object) -> str:
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return ""
        if re.fullmatch(r"[0-9]{13}", value) and value[-1] == ean13_check_digit(value[:12]):
            return value
    raise HTTPException(422, "Введите 13 цифр внутреннего GTIN с верной контрольной цифрой")


@router.get("")
def get_catalog():
    return state.catalog_db


@router.post("")
def add_cat(body: dict):
    require_role(str(body.get("actor") or ""), "admin")
    item = {
        "id": str(uuid.uuid4()), "gtin": body.get("gtin", ""), "name": body.get("name", ""),
        "internalEan13": _internal_ean13(body.get("internalEan13", "")),
        # Порог остатка КМ для подсветки «пора заказывать».
        "minStock": int(body.get("minStock") or 0),
        "productGroup": body.get("productGroup", ""), "brand": body.get("brand", ""),
        "subBrand": body.get("subBrand", ""), "model": body.get("model", ""),
        "tnved": body.get("tnved", ""), "weight": body.get("weight", ""), "unit": unit_norm(body.get("unit")) or "г",  # noinspection SpellCheckingInspection
        "packageType": body.get("packageType", ""), "innerUnitCount": body.get("innerUnitCount", 1),
        "inn": body.get("inn", ""), "variableWeight": body.get("variableWeight", "false"),
        "declaration": body.get("declaration", ""), "declarationDate": body.get("declarationDate", ""),
        # Цена за кг, ₽: при выводе из оборота («Фасовка») цена = цена × вес КМ (AI 3103).
        "retailPricePerKg": body.get("retailPricePerKg", ""),
        "retailPricePerUnit": body.get("retailPricePerUnit", ""),
        "shelfLife": body.get("shelfLife", ""),
        # Срок годности для печати — текст, вручную; shelfLife — сутки для «Годен до».
        "shelfLifeLabel": body.get("shelfLifeLabel", ""),
        "category": body.get("category", ""),
        "composition": body.get("composition", ""),
        "gostTu": body.get("gostTu", ""),
        "storageConditions": body.get("storageConditions", ""),
        "energyValue": body.get("energyValue", ""),
        # Только ручной ввод, из НК не подтягиваются.
        "calories": body.get("calories", ""),
        "additionalInfo": body.get("additionalInfo", ""),
        # Диапазон веса — только для variableWeight="true".
        "weightMin": body.get("weightMin", ""),
        "weightMax": body.get("weightMax", ""),
        # В чём показывать диапазон в карточке (г / кг); хранится всегда в граммах.
        "weightRangeUnit": body.get("weightRangeUnit", "г"),
        "addedAt": datetime.now(TZ).isoformat(),
    }
    state.catalog_db.insert(0, item)
    _db_save(CATALOG_F, state.catalog_db)
    log_op(body.get("actor", ""), "Добавлена карточка товара", f"{item['name'] or item['gtin']} ({item['gtin']})")
    return item


@router.put("/{cid}")
def upd_cat(cid: str, body: dict):
    require_role(str(body.get("actor") or ""), "admin")
    c = next((x for x in state.catalog_db if x["id"] == cid), None)
    if not c:
        raise HTTPException(404)
    if "internalEan13" in body:
        c["internalEan13"] = _internal_ean13(body["internalEan13"])
    # noinspection SpellCheckingInspection
    for k in ("gtin", "name", "productGroup", "brand", "subBrand", "model", "tnved", "weight", "unit",
              "packageType", "innerUnitCount", "inn", "variableWeight", "declaration", "declarationDate",
              "retailPricePerKg", "retailPricePerUnit", "shelfLife", "shelfLifeLabel", "category",
              "weightMin", "weightMax", "weightRangeUnit", "minStock",
              "composition", "gostTu", "storageConditions", "energyValue", "calories", "additionalInfo"):
        if k in body:
            c[k] = body[k]
    if "unit" in body:
        c["unit"] = unit_norm(body.get("unit")) or "г"
    _db_save(CATALOG_F, state.catalog_db)
    log_op(body.get("actor", ""), "Изменена карточка товара", f"{c.get('name') or c.get('gtin', '')} ({c.get('gtin', '')})")
    return c


@router.post("/{cid}/fetch-declaration")
def fetch_declaration(cid: str):
    """Номер и дата декларации о соответствии из НК (/v4/rd-info-by-gtin) для одной карточки.

    У метода жёсткий лимит — только точечно."""
    c = next((x for x in state.catalog_db if x["id"] == cid), None)
    if not c:
        raise HTTPException(404)
    gtin = c.get("gtin", "")
    if not gtin:
        return {"ok": False, "error": "У карточки не указан GTIN"}
    r = fetch_declaration_from_nk(gtin, c.get("inn", ""))
    if not r["ok"]:
        return {"ok": False, "error": r["error"]}
    if not r.get("found"):
        return {"ok": False, "error": "Декларация о соответствии не найдена в Национальном каталоге для этого GTIN"}
    c["declaration"] = r["number"]
    c["declarationDate"] = r["date"]
    _db_save(CATALOG_F, state.catalog_db)
    return {"ok": True, "declaration": r["number"], "declarationDate": r["date"]}


@router.post("/{cid}/fetch-shelf-life")
def fetch_shelf_life(cid: str):
    """Срок годности/хранения, категория, состав и диапазон веса из НК (/v3/product).

    Единого attr_id срока нет — ищем атрибуты по названию, сохраняем все найденные.
    Прочие поля сохраняются, даже если срок не найден."""
    c = next((x for x in state.catalog_db if x["id"] == cid), None)
    if not c:
        raise HTTPException(404)
    gtin = c.get("gtin", "")
    if not gtin:
        return {"ok": False, "error": "У карточки не указан GTIN"}
    r = fetch_shelf_life_from_nk(gtin)
    if not r["ok"]:
        return {"ok": False, "error": r["error"]}
    category = r.get("category", "")
    if category:
        c["category"] = category
    # Найденный диапазон веса сам означает переменный вес.
    if r.get("weightMin") or r.get("weightMax"):
        c["variableWeight"] = "true"
        c["weightMin"] = r.get("weightMin", "")
        c["weightMax"] = r.get("weightMax", "")
    elif r.get("netWeight") and str(c.get("variableWeight")) != "true":
        # Масса нетто с единицей из НК («0,4 кг», «500 мл») — как в каталоге
        c["weight"], c["unit"] = r["netWeight"], r.get("netUnit") or "г"
    if r.get("composition"):
        c["composition"] = r["composition"]
    if r.get("gostTu"):
        c["gostTu"] = r["gostTu"]
    # storageConditions/energyValue — только ручной ввод.
    extras_found = r.get("composition") or r.get("gostTu") or r.get("netWeight")
    if not r.get("found"):
        if category or extras_found:
            _db_save(CATALOG_F, state.catalog_db)
            return {"ok": True, "shelfLife": c.get("shelfLife", ""), "matches": [], "category": category,
                    "composition": c.get("composition", ""), "gostTu": c.get("gostTu", ""),
                    "storageConditions": c.get("storageConditions", ""), "energyValue": c.get("energyValue", ""),
                    "warning": "Срок годности не нашёлся, но остальные найденные поля сохранены"}
        return {"ok": False, "error": "В карточке Национального каталога не нашлось ни одного из искомых полей"}
    # Основной срок — первый атрибут с «годност», все найденные — в shelfLifeAttrs.
    primary = next((m for m in r["matches"] if "годност" in m["name"].lower()), r["matches"][0])
    days = _parse_shelf_life_days(primary["value"])
    c["shelfLife"] = days
    c["shelfLifeAttrs"] = r["matches"]
    _db_save(CATALOG_F, state.catalog_db)
    return {"ok": True, "shelfLife": days, "matches": r["matches"], "category": category,
            "composition": c.get("composition", ""), "gostTu": c.get("gostTu", ""),
            "storageConditions": c.get("storageConditions", ""), "energyValue": c.get("energyValue", "")}


@router.delete("/{cid}")
def del_cat(cid: str, actor: str = ""):
    require_role(actor, "admin")
    removed = next((c for c in state.catalog_db if c["id"] == cid), None)
    state.catalog_db[:] = [c for c in state.catalog_db if c["id"] != cid]
    _db_save(CATALOG_F, state.catalog_db)
    if removed:
        log_op(actor, "Удалена карточка товара", f"{removed.get('name') or removed.get('gtin', '')} ({removed.get('gtin', '')})")
    return {"ok": True}


@router.post("/import")
async def import_cat(file: UploadFile = File(...), actor: str = Form("")):
    require_role(actor, "admin")
    data = await file.read()
    # Без pandas: сначала .xlsx через openpyxl, при неудаче — .csv.
    def _rows_to_dicts(header, body):
        header = ["" if h is None else str(h).strip() for h in header]
        out = []
        for r in body:
            out.append({header[i]: ("" if i >= len(r) or r[i] is None else str(r[i]))
                        for i in range(len(header))})
        return out
    try:
        wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        all_rows = list(wb.active.iter_rows(values_only=True))
        wb.close()
        if not all_rows:
            return JSONResponse({"ok": False, "error": "Пустой файл"}, 400)
        rows = _rows_to_dicts(all_rows[0], all_rows[1:])
    except (ValueError, OSError, zipfile.BadZipFile, UnicodeDecodeError, KeyError):
        # Не .xlsx — пробуем .csv.
        try:
            text = data.decode("utf-8-sig", errors="replace")
            reader = list(csv.reader(io.StringIO(text)))
            if not reader:
                return JSONResponse({"ok": False, "error": "Пустой файл"}, 400)
            rows = _rows_to_dicts(reader[0], reader[1:])
        except (ValueError, OSError, UnicodeDecodeError, csv.Error) as e:
            return JSONResponse({"ok": False, "error": str(e)}, 400)
    added = 0
    for row in rows:
        g = str(row.get("gtin", row.get("GTIN", ""))).strip()
        if not g:
            continue
        state.catalog_db.insert(0, {
            "id": str(uuid.uuid4()), "gtin": g,
            "name": str(row.get("name", row.get("Наименование", ""))).strip(),
            "productGroup": str(row.get("productGroup", row.get("Товарная группа", ""))).strip(),
            "brand": str(row.get("brand", row.get("Бренд", ""))).strip(), "tnved": "", "weight": "", "unit": "г",  # noinspection SpellCheckingInspection
            "addedAt": datetime.now(TZ).isoformat(),
        })
        added += 1
    _db_save(CATALOG_F, state.catalog_db)
    log_op(actor, "Импорт карточек из файла", f"{file.filename}: добавлено {added}")
    return {"ok": True, "added": added}
