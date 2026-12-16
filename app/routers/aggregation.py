"""Агрегация: коробки (КИТУ) — сборка, документ «Формирование упаковки» в ГИС МТ.

True API v759.0, п. 4.1.2.1 «Формирование упаковки» (AGGREGATION_DOCUMENT)
и 4.1.2.3 «Расформирование упаковки» (DISAGGREGATION_DOCUMENT). Подача —
единым методом /lk/documents/create?pg= в формате JSON (XML отключён с v757.0).

Требования ГИС МТ, которые проверяем до подписи:
  • КИТУ уникален во всей системе маркировки, 18–74 символа, в одном
    документе — одной длины; не по маске 02[gtin]37[count];
  • коды в коробке — в одном статусе («Нанесён» или «В обороте»), без особого
    состояния, не вложены в другой агрегат, владелец — отправитель;
  • если коробка сформирована до ввода в оборот, ввод в оборот нужно подавать по
    коду коробки, иначе коробка расформируется. SglMark вводит в оборот по кодам
    пачек, поэтому коробки отправляем после ввода в оборот.
"""
from __future__ import annotations

import base64 as b64m
import json
import re
import uuid
from datetime import datetime

import requests as http_req
from fastapi import APIRouter

from app.core import agg_store
from app.core.config import TZ
from app.core.db import load as _kv_load, save as _kv_save
from app.core.fastjson import FastRoute
from app.core.logging_setup import get_logger
from app.core.marking_rules import PG_NAMES
from app.core.oplog import log_op
from app.services import cis_info
from app.services.suz_client import mark_token_expired, true_api_call
from app.stores import state

log = get_logger("sglmark.agg")

router = APIRouter(route_class=FastRoute, prefix="/api/agg", tags=["aggregation"])

_SETTINGS_KEY = "agg_settings"
_DEFAULTS = {"kituFormat": "own", "gs1Prefix": "", "ssccExt": "1", "capacity": 10, "templateId": ""}

# Свой формат КИТУ: ИНН (12) + ГГММДД + порядковый номер (16) = 34 цифры
# (рекомендация ГИС МТ для своего формата — от 34 символов). Длина постоянная —
# в одном документе КИТУ должны быть одной длины.
_KITU_RE = re.compile(r"""^[A-Za-z0-9%&'"()*+,\-_./:;<=>?!]{18,74}$""")
_KITU_FORBIDDEN_RE = re.compile(r"^02\d{14}37\d{1,8}(3103\d{9})?$")

# Код маркировки без GS: короткий (21 + серия + 93 + 4) и длинный (91 + 4 + 92 + 44).
_FULL_RE = re.compile(r"^01(\d{14})(?:3103\d{6})?21(.+?)91.{4}92.{44}(?:3103\d{6})?$")
_SHORT_RE = re.compile(r"^01(\d{14})(?:3103\d{6})?21(.+?)93.{4}(?:3103\d{6})?$")
_WEIGHT_RE = re.compile(r"3103(\d{6})$")

_DOC_TYPES = {"agg": "AGGREGATION_DOCUMENT", "unpack": "DISAGGREGATION_DOCUMENT",
              "reagg": "REAGGREGATION_DOCUMENT"}


def _now() -> str:
    return datetime.now(TZ).isoformat()


# ── Настройки ──

def settings() -> dict:
    s = dict(_DEFAULTS)
    s.update(_kv_load(_SETTINGS_KEY, {}) or {})
    return s


@router.get("/settings")
def get_settings():
    return {"ok": True, "settings": settings(), "inn": state.suz_config.get("inn", "")}


@router.put("/settings")
def put_settings(body: dict):
    fmt = "sscc" if body.get("kituFormat") == "sscc" else "own"
    prefix = re.sub(r"\D", "", str(body.get("gs1Prefix") or ""))
    ext = re.sub(r"\D", "", str(body.get("ssccExt") or "1"))[:1] or "1"
    try:
        cap = max(1, min(10000, int(body.get("capacity") or 10)))
    except (TypeError, ValueError):
        cap = 10
    if fmt == "sscc" and not 6 <= len(prefix) <= 12:
        return {"ok": False, "error": "Префикс компании GS1 — от 6 до 12 цифр (выдаёт ГС1 РУС)"}
    tpl = str(body.get("templateId") or "").strip()[:64]
    s = {"kituFormat": fmt, "gs1Prefix": prefix, "ssccExt": ext, "capacity": cap, "templateId": tpl}
    _kv_save(_SETTINGS_KEY, s)
    log_op(str(body.get("actor") or ""), "Агрегация: настройки", f"КИТУ: {'SSCC' if fmt == 'sscc' else 'свой формат'}")
    return {"ok": True, "settings": s}


# ── КИТУ ──

def _gs1_check(body: str) -> str:
    """Контрольная цифра GS1 (mod 10): веса 3/1 справа налево."""
    total = sum(int(d) * (3 if i % 2 == 0 else 1) for i, d in enumerate(reversed(body)))
    return str((10 - total % 10) % 10)


def new_kitu() -> str:
    s = settings()
    seq = agg_store.next_seq()
    if s["kituFormat"] == "sscc":
        prefix = s["gs1Prefix"]
        width = 16 - len(prefix)
        if seq >= 10 ** width:
            raise ValueError("Номера SSCC для этого префикса закончились")
        body = s["ssccExt"] + prefix + str(seq).zfill(width)
        return "00" + body + _gs1_check(body)
    inn = re.sub(r"\D", "", str(state.suz_config.get("inn") or "")).zfill(12)[-12:]
    return f"{inn}{datetime.now(TZ):%y%m%d}{seq:016d}"


# ── Коды ──

def ki_of(code: str) -> str:
    """КИ (01 + GTIN + 21 + серия) — так коды указываются в документе агрегации."""
    c = str(code or "").strip()
    if "\x1d" in c:
        return cis_info.cis_of(c)
    m = _FULL_RE.match(c) or _SHORT_RE.match(c)
    if m:
        return f"01{m.group(1)}21{m.group(2)}"
    return cis_info.cis_of(c)


def _card(gtin: str) -> dict:
    return next((c for c in state.catalog_db if c.get("gtin") == gtin), None) or {}


def box_summary(box: dict) -> dict:
    """Коробка без списка кодов — для списков."""
    out = {k: v for k, v in box.items() if k != "codes"}
    codes = box.get("codes") or []
    out["count"] = len(codes)
    out["grams"] = sum(int(c.get("grams") or 0) for c in codes)
    gtins = list(dict.fromkeys(c.get("gtin", "") for c in codes if c.get("gtin")))
    out["gtins"] = gtins
    out["names"] = list(dict.fromkeys(c.get("name", "") for c in codes if c.get("name")))[:3]
    out["pendingAdd"] = len(box.get("pendingAdd") or [])
    out["pendingRemove"] = len(box.get("pendingRemove") or [])
    return out


@router.get("/boxes")
def list_boxes(status: str = "", terminal_id: str = "", limit: int = 500):
    sts = tuple(s for s in status.split(",") if s in agg_store.STATUSES)
    boxes = agg_store.list_boxes(sts, terminal_id, limit)
    return {"ok": True, "boxes": [box_summary(b) for b in boxes]}


@router.get("/boxes/{box_id}")
def get_box(box_id: str):
    b = agg_store.get(box_id)
    if not b:
        return {"ok": False, "error": "Коробка не найдена"}
    return {"ok": True, "box": b, "summary": box_summary(b)}


@router.post("/boxes")
def create_box(body: dict):
    try:
        kitu = new_kitu()
    except ValueError as e:
        return {"ok": False, "error": str(e)}
    try:
        cap = max(1, int(body.get("capacity") or settings()["capacity"]))
    except (TypeError, ValueError):
        cap = settings()["capacity"]
    box = {
        "id": str(uuid.uuid4()), "kitu": kitu, "status": "open", "pg": str(body.get("pg") or ""),
        "capacity": cap, "terminalId": str(body.get("terminalId") or ""),
        "createdAt": _now(), "createdBy": str(body.get("actor") or ""), "codes": [],
    }
    agg_store.save(box)
    log_op(box["createdBy"], "Агрегация: новая коробка", kitu)
    return {"ok": True, "box": box, "summary": box_summary(box)}


@router.post("/boxes/{box_id}/codes")
def add_code(box_id: str, body: dict):
    box = agg_store.get(box_id)
    if not box:
        return {"ok": False, "error": "Коробка не найдена"}
    if box.get("status") != "open":
        return {"ok": False, "error": "Коробка закрыта — откройте её, чтобы добавить коды"}
    code = str(body.get("code") or "").strip()
    ki = ki_of(code)
    if not re.match(r"^01\d{14}21.", ki):
        return {"ok": False, "error": "Это не код маркировки"}
    if any(c.get("ki") == ki for c in box.get("codes") or []):
        return {"ok": False, "dup": True, "error": "Код уже в этой коробке"}
    other = agg_store.find_code(ki)
    if other:
        return {"ok": False, "dup": True, "error": f"Код уже в коробке {other.get('kitu')}"}
    gtin = ki[2:16]
    card = _card(gtin)
    # Группы в коробке могут быть разными — мультитоварный КИТУ (True API, 4.1.2.1):
    # группа коробки — по первому коду, вложения разных групп должны быть «В обороте».
    pg = card.get("productGroup") or str(body.get("pg") or "") or ""
    grams = body.get("grams")
    if grams in (None, ""):
        m = _WEIGHT_RE.search(code.replace("\x1d", ""))
        grams = int(m.group(1)) if m else 0
    box.setdefault("codes", []).append({
        "ki": ki, "code": code, "gtin": gtin, "name": str(body.get("name") or card.get("name") or ""),
        "grams": int(grams or 0), "pg": pg, "at": _now(),
    })
    if not box.get("pg"):
        box["pg"] = pg or state.suz_config.get("productGroup", "")
    agg_store.save(box)
    s = box_summary(box)
    return {"ok": True, "box": s, "full": s["count"] >= int(box.get("capacity") or 0) > 0}


def _code_entry(code: str, body: dict) -> tuple[dict | None, str]:
    """Запись кода для коробки или текст ошибки."""
    ki = ki_of(code)
    if not re.match(r"^01\d{14}21.", ki):
        return None, "Это не код маркировки"
    gtin = ki[2:16]
    card = _card(gtin)
    grams = body.get("grams")
    if grams in (None, ""):
        m = _WEIGHT_RE.search(code.replace("\x1d", ""))
        grams = int(m.group(1)) if m else 0
    return {"ki": ki, "code": code, "gtin": gtin, "name": str(body.get("name") or card.get("name") or ""),
            "grams": int(grams or 0), "pg": card.get("productGroup") or "", "at": _now()}, ""


# ── Трансформация сформированной коробки (REAGGREGATION_DOCUMENT) ──
# Изменения копятся в коробке (pendingAdd / pendingRemove) и уходят двумя
# документами: «изъятие» и «добавление» (в одном документе — один тип).

@router.post("/boxes/{box_id}/edit")
def edit_box(box_id: str, body: dict):
    """op: add — добавить код; remove — изъять / вернуть код; cancel — сбросить изменения."""
    box = agg_store.get(box_id)
    if not box:
        return {"ok": False, "error": "Коробка не найдена"}
    if box.get("status") != "done":
        return {"ok": False, "error": "Менять состав можно у сформированной в ГИС МТ коробки"}
    op = body.get("op")
    adds = box.setdefault("pendingAdd", [])
    rems = box.setdefault("pendingRemove", [])
    if op == "cancel":
        box["pendingAdd"], box["pendingRemove"] = [], []
    elif op == "add":
        entry, err = _code_entry(str(body.get("code") or "").strip(), body)
        if not entry:
            return {"ok": False, "error": err}
        if entry["ki"] in rems:
            rems.remove(entry["ki"])          # изъятие передумали — код остаётся в коробке
        elif any(c.get("ki") == entry["ki"] for c in box.get("codes") or []):
            return {"ok": False, "dup": True, "error": "Код уже в этой коробке"}
        elif any(c.get("ki") == entry["ki"] for c in adds):
            return {"ok": False, "dup": True, "error": "Код уже добавлен"}
        else:
            other = agg_store.find_code(entry["ki"])
            if other and other["id"] != box_id:
                return {"ok": False, "dup": True, "error": f"Код уже в коробке {other.get('kitu')}"}
            adds.append(entry)
    elif op == "remove":
        ki = ki_of(str(body.get("ki") or body.get("code") or ""))
        if any(c.get("ki") == ki for c in adds):
            box["pendingAdd"] = [c for c in adds if c.get("ki") != ki]
        elif any(c.get("ki") == ki for c in box.get("codes") or []):
            if ki in rems:
                rems.remove(ki)
            else:
                rems.append(ki)
        else:
            return {"ok": False, "error": "Кода нет в коробке"}
    else:
        return {"ok": False, "error": "Неизвестное действие"}
    agg_store.save(box)
    return {"ok": True, "box": box, "summary": box_summary(box)}


@router.post("/boxes/{box_id}/clone")
def clone_box(box_id: str, body: dict):
    """Пересобрать расформированную коробку: новая коробка (новый КИТУ — старый
    в ГИС МТ занят навсегда) с теми же кодами."""
    src = agg_store.get(box_id)
    if not src:
        return {"ok": False, "error": "Коробка не найдена"}
    if src.get("status") not in ("unpacked", "error"):
        return {"ok": False, "error": "Пересобрать можно расформированную коробку"}
    busy = [c["ki"] for c in src.get("codes") or [] if (agg_store.find_code(c["ki"]) or {}).get("id") not in (None, box_id)]
    if busy:
        return {"ok": False, "error": f"{len(busy)} код(ов) уже лежат в других коробках"}
    try:
        kitu = new_kitu()
    except ValueError as e:
        return {"ok": False, "error": str(e)}
    box = {"id": str(uuid.uuid4()), "kitu": kitu, "status": "open", "pg": src.get("pg", ""),
           "capacity": src.get("capacity") or settings()["capacity"], "terminalId": src.get("terminalId", ""),
           "createdAt": _now(), "createdBy": str(body.get("actor") or ""),
           "codes": [dict(c, at=_now()) for c in src.get("codes") or []], "fromKitu": src["kitu"]}
    if src.get("status") == "error":
        agg_store.delete(box_id)              # в ГИС МТ не сформирован — старая запись не нужна
    agg_store.save(box)
    log_op(box["createdBy"], "Агрегация: коробка пересобрана", f"{src['kitu']} → {kitu}")
    return {"ok": True, "box": box, "summary": box_summary(box)}


@router.post("/boxes/{box_id}/remove")
def remove_code(box_id: str, body: dict):
    box = agg_store.get(box_id)
    if not box:
        return {"ok": False, "error": "Коробка не найдена"}
    if box.get("status") not in ("open", "closed", "error"):
        return {"ok": False, "error": "Коробка уже отправлена в ГИС МТ — состав менять нельзя"}
    ki = ki_of(str(body.get("code") or body.get("ki") or ""))
    before = len(box.get("codes") or [])
    box["codes"] = [c for c in box.get("codes") or [] if c.get("ki") != ki]
    if len(box["codes"]) == before:
        return {"ok": False, "error": "Кода нет в коробке"}
    agg_store.save(box)
    return {"ok": True, "box": box_summary(box)}


@router.post("/boxes/{box_id}/status")
def set_status(box_id: str, body: dict):
    """Закрыть (open → closed) или открыть снова (closed / error → open)."""
    box = agg_store.get(box_id)
    if not box:
        return {"ok": False, "error": "Коробка не найдена"}
    want = body.get("status")
    cur = box.get("status")
    if want == "closed" and cur == "open":
        if not box.get("codes"):
            return {"ok": False, "error": "Коробка пустая"}
        box["closedAt"] = _now()
    elif want == "open" and cur in ("closed", "error"):
        box.pop("closedAt", None)
    else:
        return {"ok": False, "error": "Так изменить статус коробки нельзя"}
    box["status"] = want
    agg_store.save(box)
    log_op(str(body.get("actor") or ""), "Агрегация: " + ("коробка собрана" if want == "closed" else "коробка открыта"),
           f"{box['kitu']} — {len(box.get('codes') or [])} шт")
    return {"ok": True, "box": box_summary(box)}


@router.post("/boxes/{box_id}/delete")
def delete_box(box_id: str, body: dict):
    box = agg_store.get(box_id)
    if not box:
        return {"ok": True}
    # Отправленный / сформированный — только явно (force): из ГИС МТ он не исчезнет,
    # удаляется лишь запись в SglMark (например, пробные коробки).
    if box.get("status") not in ("open", "closed", "error", "unpacked") and not body.get("force"):
        return {"ok": False, "needForce": True,
                "error": "Коробка отправлена в ГИС МТ — сначала расформируйте её"}
    agg_store.delete(box_id)
    log_op(str(body.get("actor") or ""), "Агрегация: коробка удалена", box.get("kitu", ""))
    return {"ok": True}


# ── Документы ──

def _check_codes(boxes: list) -> tuple[list, list]:
    """Статусы кодов в ГИС МТ: (ошибки, предупреждения) — строки «КИТУ: текст»."""
    inn = str(state.suz_config.get("inn") or "")
    pairs = [(b, c) for b in boxes for c in b.get("codes") or []]
    r = cis_info.fetch([c["ki"] for _b, c in pairs], inn)
    if not r.get("ok"):
        raise RuntimeError(r.get("error") or "Не удалось проверить коды в ГИС МТ")
    errors, warns = [], []
    by_box: dict = {}
    for (b, c), it in zip(pairs, r["items"]):
        by_box.setdefault(b["id"], []).append((c, it))
    for b in boxes:
        rows = by_box.get(b["id"], [])
        statuses = set()
        applied = 0
        for c, it in rows:
            tag = f"{b['kitu']}: {c['ki']}"
            if not it.get("ok"):
                errors.append(f"{tag} — {it.get('error') or 'код не найден в ГИС МТ'}")
                continue
            st = it.get("status", "")
            statuses.add(st)
            if st not in ("APPLIED", "INTRODUCED"):
                errors.append(f"{tag} — статус «{it.get('statusRu') or st}»: в коробку можно только «Нанесён» или «В обороте»")
            if st == "APPLIED":
                applied += 1
            if it.get("statusEx") and it.get("statusEx") != "WAIT_TRANSFER_TO_OWNER":
                errors.append(f"{tag} — особое состояние «{it.get('statusExRu') or it.get('statusEx')}»")
            if it.get("parent"):
                errors.append(f"{tag} — уже вложен в упаковку {it['parent']}")
            if it.get("foreign") and st != "INTRODUCED":
                errors.append(f"{tag} — владелец другая организация")
        groups = {str(it.get("productGroup") or c.get("pg") or "") for c, it in rows} - {""}
        if len(statuses) > 1:
            errors.append(f"{b['kitu']}: у кодов разные статусы — в коробке они должны совпадать")
        elif len(groups) > 1 and applied:
            errors.append(f"{b['kitu']}: в коробке товары разных групп — такая (мультитоварная) коробка "
                          f"собирается только из кодов «В обороте»; сначала введите коды в оборот")
        elif applied:
            warns.append(f"{b['kitu']}: коды ещё не введены в оборот ({applied} шт). Если отправить коробку сейчас, "
                         f"ввод в оборот по кодам пачек её расформирует — сначала введите коды в оборот")
    return errors, warns


def _prepare_reagg(boxes: list, inn: str, skip_check: bool) -> dict:
    """Трансформация: по документу на тип (изъятие / добавление) и коробку."""
    docs, errors, warns = [], [], []
    to_check: list = []
    for b in boxes:
        k = b["kitu"]
        if b.get("status") != "done":
            errors.append(f"{k}: менять состав можно у сформированной в ГИС МТ коробки")
            continue
        adds = b.get("pendingAdd") or []
        rems = b.get("pendingRemove") or []
        if not adds and not rems:
            errors.append(f"{k}: изменений нет")
            continue
        left = [c for c in b.get("codes") or [] if c["ki"] not in rems]
        if not left:
            errors.append(f"{k}: изымаются все коды — это расформирование: используйте «Расформировать»")
            continue
        pg = b.get("pg") or state.suz_config.get("productGroup", "meat")
        for op, items in (("REMOVING", rems), ("ADDING", [c["ki"] for c in adds])):
            if not items:
                continue
            doc = {"participant_inn": inn, "reaggregation_type": op, "uitu": k,
                   "uit_uitu_list": [{"uit_uitu": ki} for ki in items]}
            docs.append({"pg": pg, "pgName": PG_NAMES.get(pg, pg), "ids": [b["id"]], "op": op,
                         "json": json.dumps(doc, ensure_ascii=False, separators=(",", ":"))})
        if adds:
            to_check.append((b, left[0], adds))
    if to_check and not skip_check and not errors:
        org = str(state.suz_config.get("inn") or "")
        flat = [x for _b, ref, adds in to_check for x in [ref["ki"]] + [c["ki"] for c in adds]]
        r = cis_info.fetch(flat, org)
        if not r.get("ok"):
            return {"ok": False, "checkFailed": True, "error": f"Проверка кодов в ГИС МТ не удалась: {r.get('error')}"}
        items = iter(r["items"])
        for b, _ref, adds in to_check:
            ref_it = next(items)
            box_st = ref_it.get("status", "") if ref_it.get("ok") else ""
            for c in adds:
                it = next(items)
                tag = f"{b['kitu']}: {c['ki']}"
                if not it.get("ok"):
                    errors.append(f"{tag} — {it.get('error') or 'код не найден в ГИС МТ'}")
                    continue
                st = it.get("status", "")
                if st not in ("APPLIED", "INTRODUCED"):
                    errors.append(f"{tag} — статус «{it.get('statusRu') or st}»: добавить можно «Нанесён» или «В обороте»")
                elif box_st and st != box_st:
                    errors.append(f"{tag} — статус «{it.get('statusRu') or st}», а у кодов коробки другой: "
                                  f"статусы добавляемых кодов и коробки должны совпадать")
                if it.get("statusEx"):
                    errors.append(f"{tag} — особое состояние «{it.get('statusExRu') or it.get('statusEx')}»")
                if it.get("parent"):
                    errors.append(f"{tag} — уже вложен в упаковку {it['parent']}")
                if it.get("foreign"):
                    errors.append(f"{tag} — владелец другая организация")
    return {"ok": True, "docs": docs if not errors else [], "errors": errors, "warnings": warns}


@router.post("/prepare")
def prepare(body: dict):
    """Документы на подпись: по одному на товарную группу.

    kind: agg — формирование упаковки (коробки closed / error);
          unpack — расформирование (коробки done)."""
    kind = body.get("kind") or "agg"
    boxes = agg_store.get_many(body.get("ids") or [])
    inn = str(state.suz_config.get("inn") or "")
    if not inn:
        return {"ok": False, "error": "Не указан ИНН организации — «Подключение СУЗ»"}
    if not boxes:
        return {"ok": False, "error": "Не выбраны коробки"}
    if kind == "reagg":
        return _prepare_reagg(boxes, inn, bool(body.get("skipCheck")))
    if kind == "unpack":
        bad = [b["kitu"] for b in boxes if b.get("status") != "done"]
        if bad:
            return {"ok": False, "error": "Расформировать можно только сформированные в ГИС МТ коробки: " + ", ".join(bad[:5])}
    else:
        bad = [b["kitu"] for b in boxes if b.get("status") not in ("closed", "error")]
        if bad:
            return {"ok": False, "error": "Отправить можно только собранные коробки: " + ", ".join(bad[:5])}
        for b in boxes:
            k = b["kitu"]
            if not _KITU_RE.match(k) or _KITU_FORBIDDEN_RE.match(k):
                return {"ok": False, "error": f"КИТУ {k} не подходит под требования ГИС МТ"}
        if len({len(b["kitu"]) for b in boxes}) > 1:
            return {"ok": False, "error": "В одном документе КИТУ должны быть одной длины — "
                                          "отправьте коробки разных форматов отдельно"}
    errors, warns = [], []
    if kind == "agg" and not body.get("skipCheck"):
        try:
            errors, warns = _check_codes(boxes)
        except RuntimeError as e:
            return {"ok": False, "checkFailed": True, "error": f"Проверка кодов в ГИС МТ не удалась: {e}"}
    docs = []
    by_pg: dict = {}
    for b in boxes:
        by_pg.setdefault(b.get("pg") or state.suz_config.get("productGroup", "meat"), []).append(b)
    for pg, group in by_pg.items():
        if kind == "unpack":
            doc = {"participant_inn": inn, "products_list": [{"uitu": b["kitu"]} for b in group]}
        else:
            units = []
            for b in group:
                u = {"unitSerialNumber": b["kitu"], "aggregationType": "AGGREGATION",
                     "sntins": [c["ki"] for c in b.get("codes") or []]}
                # True API v765.0 (п. 4.1.2.1): unitSerialNumberType обязателен
                # для всех товарных групп, кроме табачных.
                if pg not in ("tobacco", "otp", "ncp"):
                    u["unitSerialNumberType"] = "BOX"
                units.append(u)
            doc = {"participantId": inn, "aggregationUnits": units}
        docs.append({"pg": pg, "pgName": PG_NAMES.get(pg, pg), "ids": [b["id"] for b in group],
                     "json": json.dumps(doc, ensure_ascii=False, separators=(",", ":"))})
    return {"ok": True, "docs": docs, "errors": errors, "warnings": warns}


def _post_doc(pg: str, doc_type: str, product_document: str, signature: str) -> dict:
    token = state.suz_config.get("trueApiToken", "") or state.suz_config.get("clientToken", "")
    if not token:
        return {"ok": False, "error": "Токен True API не настроен"}
    base = state.suz_config.get("trueApiUrl", "https://markirovka.crpt.ru").rstrip("/")
    urls = [f"{base}/api/v3/true-api/lk/documents/create?pg={pg}", f"{base}/lk/documents/create?pg={pg}"]
    req = {"document_format": "MANUAL", "product_document": product_document, "type": doc_type, "signature": signature}
    for url in urls:
        try:
            resp = http_req.post(url, headers={"Content-Type": "application/json", "Accept": "application/json",
                                               "Authorization": f"Bearer {token}"},
                                 json=req, timeout=60, allow_redirects=False)
        except http_req.RequestException as e:
            # Документ мог быть принят — второй адрес не пробуем, чтобы не задвоить.
            return {"ok": False, "unconfirmed": True,
                    "error": f"Ответ ГИС МТ не получен ({e}). Документ мог быть принят — проверьте статус"}
        log.info(f"[AGG] POST {url} {doc_type} → {resp.status_code} {resp.text[:300]}")
        if resp.status_code in (200, 201):
            try:
                data = resp.json()
            except ValueError:
                data = resp.text
            doc_id = data if isinstance(data, str) else (data.get("value", "") if isinstance(data, dict) else "")
            return {"ok": True, "docId": str(doc_id).strip('"')}
        if resp.status_code == 405:
            continue
        if resp.status_code in (401, 403):
            mark_token_expired("trueApiToken" if state.suz_config.get("trueApiToken") else "clientToken")
        try:
            ed = resp.json()
            em = ed.get("error_message") or ed.get("description") or json.dumps(ed, ensure_ascii=False)[:500]
        except (ValueError, AttributeError):
            em = resp.text[:500]
        return {"ok": False, "error": f"HTTP {resp.status_code}: {em}"}
    return {"ok": False, "error": "HTTP 405 на обоих адресах — проверьте адрес True API в «Подключении СУЗ»"}


@router.post("/send")
def send(body: dict):
    kind = body.get("kind") or "agg"
    doc_type = _DOC_TYPES.get(kind)
    if not doc_type:
        return {"ok": False, "error": "Неизвестный тип документа"}
    pg = str(body.get("pg") or "")
    product_document = str(body.get("productDocument") or "")
    boxes = agg_store.get_many(body.get("ids") or [])
    if not boxes or not product_document or not pg:
        return {"ok": False, "error": "Нет данных документа"}
    try:
        doc = json.loads(b64m.b64decode(product_document).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return {"ok": False, "error": "Документ повреждён"}
    if kind == "agg":
        in_doc = {u.get("unitSerialNumber") for u in doc.get("aggregationUnits") or []}
    elif kind == "unpack":
        in_doc = {u.get("uitu") for u in doc.get("products_list") or []}
    else:
        in_doc = {doc.get("uitu")}
    if {b["kitu"] for b in boxes} != in_doc:
        return {"ok": False, "error": "Состав документа не совпадает с выбранными коробками — подготовьте заново"}
    op = str(doc.get("reaggregation_type") or "")
    if kind == "reagg":
        if len(boxes) != 1 or op not in ("REMOVING", "ADDING"):
            return {"ok": False, "error": "Документ трансформации — на одну коробку, изъятие или добавление"}
        rd = (boxes[0].get("reaggDocs") or {}).get(op) or {}
        if rd.get("status") == "IN_PROGRESS":
            return {"ok": False, "error": "Эти изменения уже отправлены — дождитесь обработки ГИС МТ"}
    r = _post_doc(pg, doc_type, product_document, str(body.get("signature") or ""))
    actor = str(body.get("actor") or "")
    if not r["ok"] and not r.get("unconfirmed"):
        return r
    for b in boxes:
        if kind == "reagg":
            # Что именно ушло — фиксируем: пока документ в обработке, правки не мешают.
            sent_items = [x.get("uit_uitu") for x in doc.get("uit_uitu_list") or []]
            b.setdefault("reaggDocs", {})[op] = {"docId": r.get("docId", ""), "status": "IN_PROGRESS",
                                                 "items": sent_items, "at": _now(), "by": actor}
            b.update({"status": "reagg", "docStatus": "IN_PROGRESS", "errors": []})
        elif kind == "agg":
            b.update({"status": "sent", "docId": r.get("docId", ""), "docStatus": "IN_PROGRESS",
                      "sentAt": _now(), "sentBy": actor, "errors": []})
        else:
            b.update({"status": "unpacking", "unpackDocId": r.get("docId", ""), "docStatus": "IN_PROGRESS",
                      "unpackAt": _now(), "unpackBy": actor, "errors": []})
        agg_store.save(b)
    what = {"agg": "Формирование упаковки", "unpack": "Расформирование упаковки",
            "reagg": "Трансформация упаковки (" + ("изъятие" if op == "REMOVING" else "добавление") + ")"}[kind]
    log_op(actor, f"Агрегация: {what}", f"{len(boxes)} кор., {sum(len(b.get('codes') or []) for b in boxes)} КМ")
    return {"ok": r["ok"], "docId": r.get("docId", ""), "error": r.get("error", "")}


def _doc_errors(d: dict) -> list:
    out = []
    for k in ("errorReason", "error_message", "errorMessage"):
        if d.get(k):
            out.append(str(d[k]))
    for e in d.get("errors") or []:
        out.append(e if isinstance(e, str) else str(e.get("text") or e.get("description") or e.get("message") or e))
    body = d.get("body") or {}
    if isinstance(body, dict):
        for e in body.get("errors") or []:
            out.append(e if isinstance(e, str) else str(e.get("text") or e.get("description") or e))
    return list(dict.fromkeys(x for x in out if x))[:20]


@router.post("/refresh")
def refresh(body: dict):
    """Статусы отправленных документов (GET /api/v4/true-api/doc/{docId}/info)."""
    ids = body.get("ids") or []
    boxes = agg_store.get_many(ids) if ids else agg_store.list_boxes(("sent", "unpacking", "reagg"), "", 200)
    errors: list = []
    changed = sum(_refresh_reagg(b, errors) for b in boxes if b.get("status") == "reagg")
    docs: dict = {}
    for b in boxes:
        if b.get("status") == "sent" and b.get("docId"):
            docs.setdefault(("agg", b["docId"], b.get("pg") or ""), []).append(b)
        elif b.get("status") == "unpacking" and b.get("unpackDocId"):
            docs.setdefault(("unpack", b["unpackDocId"], b.get("pg") or ""), []).append(b)
    for (kind, doc_id, pg), group in docs.items():
        r = true_api_call("GET", f"/api/v4/true-api/doc/{doc_id}/info", params={"pg": pg})
        if not r["ok"]:
            errors.append(f"{doc_id}: {r.get('error', '')}")
            continue
        d = r["data"][0] if isinstance(r["data"], list) and r["data"] else r["data"]
        if not isinstance(d, dict):
            continue
        st = str(d.get("status") or "")
        errs = _doc_errors(d)
        for b in group:
            b["docStatus"] = st
            if st == "CHECKED_OK":
                b["status"] = "done" if kind == "agg" else "unpacked"
                b["doneAt"] = _now()
            elif st in ("CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR"):
                b["status"] = "error" if kind == "agg" else "done"
                b["errors"] = errs or ["ГИС МТ отклонил документ без пояснения"]
            agg_store.save(b)
            changed += 1
    n_reagg = sum(1 for b in boxes if b.get("reaggDocs"))
    return {"ok": True, "checked": len(docs) + n_reagg, "changed": changed, "errors": errors}


def _refresh_reagg(b: dict, errors: list) -> int:
    """Статусы документов трансформации коробки; принятые — применяем к составу."""
    rdocs = b.get("reaggDocs") or {}
    pg = b.get("pg") or ""
    touched = 0
    for op, rd in rdocs.items():
        if rd.get("status") != "IN_PROGRESS" or not rd.get("docId"):
            continue
        r = true_api_call("GET", f"/api/v4/true-api/doc/{rd['docId']}/info", params={"pg": pg})
        if not r["ok"]:
            errors.append(f"{rd['docId']}: {r.get('error', '')}")
            continue
        d = r["data"][0] if isinstance(r["data"], list) and r["data"] else r["data"]
        if not isinstance(d, dict):
            continue
        st = str(d.get("status") or "")
        if st == "CHECKED_OK":
            rd["status"] = "OK"
            items = set(rd.get("items") or [])
            if op == "REMOVING":
                b["codes"] = [c for c in b.get("codes") or [] if c["ki"] not in items]
                b["pendingRemove"] = [k for k in b.get("pendingRemove") or [] if k not in items]
            else:
                moved = [c for c in b.get("pendingAdd") or [] if c["ki"] in items]
                b["codes"] = (b.get("codes") or []) + moved
                b["pendingAdd"] = [c for c in b.get("pendingAdd") or [] if c["ki"] not in items]
            touched += 1
        elif st in ("CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR"):
            rd["status"] = "FAILED"
            what = "изъятие" if op == "REMOVING" else "добавление"
            b["errors"] = (b.get("errors") or []) + [f"Трансформация ({what}): {e}" for e in
                                                     (_doc_errors(d) or ["ГИС МТ отклонил документ без пояснения"])]
            touched += 1
    if not any(rd.get("status") == "IN_PROGRESS" for rd in rdocs.values()):
        b["status"] = "done"
        b["docStatus"] = "CHECKED_OK" if all(rd.get("status") == "OK" for rd in rdocs.values()) else "CHECKED_NOT_OK"
        b["reaggDocs"] = {}
    if touched:
        agg_store.save(b)
    return touched
