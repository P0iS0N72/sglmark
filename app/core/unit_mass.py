"""Тип товара и масса штучного товара по карточке каталога.

У штучного товара в коде нет AI 3103 — массу берём из карточки
(вес нетто × количество). Переменный вес — масса только из кода/весов.
"""
from __future__ import annotations

import re
import time

from app.stores import state

_TO_G = {"мг": 0.001, "г": 1.0, "гр": 1.0, "g": 1.0, "кг": 1000.0, "kg": 1000.0}


# Указатель GTIN → карточка: каталог читается на каждую строку отчётов
# (тысячи раз на запрос), поиск перебором по списку был заметен под нагрузкой.
# Пересобирается, когда список каталога заменён или изменилась его длина.
_index: dict = {"src": None, "n": -1, "at": 0.0, "map": {}}


def _build(cat: list) -> dict:
    m: dict = {}
    for c in cat:
        g = c.get("gtin")
        if g and g not in m:
            m[g] = c
    _index.update(src=cat, n=len(cat), at=time.monotonic(), map=m)
    return m


def _card(gtin: str) -> dict | None:
    if not gtin:
        return None
    cat = state.catalog_db
    m = _index["map"]
    if _index["src"] is not cat or _index["n"] != len(cat):
        m = _build(cat)
    c = m.get(gtin)
    if c is not None and c.get("gtin") == gtin:
        return c
    # Нет в указателе или карточку правили на месте (сменили GTIN) —
    # пересобрать, но не чаще раза в 5 секунд.
    if time.monotonic() - _index["at"] > 5:
        c = _build(cat).get(gtin)
        if c is not None and c.get("gtin") == gtin:
            return c
    return None


def goods_type(gtin: str) -> str:
    """"weight" / "unit" / "" (нет карточки)."""
    c = _card(gtin)
    if not c:
        return ""
    return "weight" if str(c.get("variableWeight", "")).lower() == "true" else "unit"


def unit_g(gtin: str) -> float:
    """Масса одной штуки, г; 0 — весовой товар, нет карточки или веса."""
    c = _card(gtin)
    if not c or str(c.get("variableWeight", "")).lower() == "true":
        return 0.0
    m = re.search(r"\d+(?:[.,]\d+)?", str(c.get("weight") or ""))
    k = _TO_G.get(str(c.get("unit") or "г").strip().lower())
    if not m or k is None:
        return 0.0
    return float(m.group(0).replace(",", ".")) * k


_TO_ML = {"мл": 1.0, "ml": 1.0, "л": 1000.0, "l": 1000.0}


def unit_ml(gtin: str) -> float:
    """Объём одной штуки, мл — для товара, у которого в карточке объём (мл, л);
    0 — весовой товар, нет карточки или единица не объёмная."""
    c = _card(gtin)
    if not c or str(c.get("variableWeight", "")).lower() == "true":
        return 0.0
    m = re.search(r"\d+(?:[.,]\d+)?", str(c.get("weight") or ""))
    k = _TO_ML.get(str(c.get("unit") or "").strip().lower())
    if not m or k is None:
        return 0.0
    return float(m.group(0).replace(",", ".")) * k


def gtin_of(code: str) -> str:
    m = re.match(r"^01(\d{14})", str(code or "").replace("\x1d", ""))
    return m.group(1) if m else ""
