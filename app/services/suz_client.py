"""HTTP-клиент СУЗ (clientToken) и True API ГИС МТ (Bearer)."""
from __future__ import annotations
import json
import re

import requests as http_req

from app.stores import state
from app.core.logging_setup import get_logger

log = get_logger("sglmark.suz_client")


def is_meaningful_value(raw) -> bool:
    """Значение из Национального каталога, которое реально стоит печатать.

    Заглушки НК («отсутствует», «не указано», «-», «н/д»…) считаются пустыми,
    чтобы поле не печаталось на этикетке."""
    s = str(raw or "").strip().lower().rstrip(".")
    if not s:
        return False
    placeholders = {
        "отсутствует", "отсутствуют", "не указано", "не указан", "не указана",
        "нет данных", "нет", "н/д", "нд", "не применимо", "не требуется",
        "не установлено", "не установлен", "информация отсутствует",
        "-", "—", "--", "0", "null", "none", "n/a", "na",
    }
    return s not in placeholders


def _suz_headers():
    return {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "clientToken": state.suz_config.get("clientToken", ""),
    }


def mark_token_expired(token_key: str) -> None:
    """Помечает токен истёкшим после 401/403: сервер мог отозвать его раньше
    срока, и без пометки проактивное обновление не сработает."""
    from datetime import datetime as _dt, timezone as _tz
    state.suz_config[token_key + "Expire"] = _dt.now(_tz.utc).isoformat()
    try:
        state.save_suz_config()
    except OSError:
        # Пометки в памяти достаточно до перезапуска.
        pass


def suz_call(method, path, params=None, body=None, timeout=30):
    if not state.suz_config.get("omsId"):
        return {"ok": False, "error": "omsId не настроен"}
    if not state.suz_config.get("clientToken"):
        return {"ok": False, "error": "clientToken не настроен"}
    params = params or {}
    params["omsId"] = state.suz_config["omsId"]
    base = state.suz_config.get("apiUrl", "https://suzgrid.crpt.ru").rstrip("/")
    qs = "&".join(f"{k}={v}" for k, v in params.items() if v)
    url = f"{base}{path}?{qs}" if qs else f"{base}{path}"
    headers = _suz_headers()
    try:
        if method.upper() == "GET":
            resp = http_req.get(url, headers=headers, timeout=timeout)
        else:
            resp = http_req.post(url, headers=headers, json=body, timeout=timeout)
        log.info(f"[СУЗ] {method} {url} → {resp.status_code}")
        if resp.status_code == 200 and not _looks_like_html(resp):
            try:
                data = resp.json()
            except ValueError:
                data = resp.text
            return {"ok": True, "data": data, "status_code": 200}
        if resp.status_code == 200:
            return {"ok": False, "error": f"Путь {path} вернул HTML вместо JSON (страница не найдена/неверный путь API)", "status_code": 404}
        else:
            try:
                ed = resp.json()
                em = ed.get("error_message") or ed.get("errorMessage") or ed.get("description") or json.dumps(ed, ensure_ascii=False)
            except (ValueError, AttributeError):
                em = resp.text[:500]
            if resp.status_code in (401, 403):
                mark_token_expired("clientToken")
            return {"ok": False, "error": f"HTTP {resp.status_code}: {em}", "status_code": resp.status_code}
    except http_req.exceptions.ConnectionError as e:
        return {"ok": False, "error": f"Нет соединения с СУЗ: {e}"}
    except http_req.exceptions.Timeout:
        return {"ok": False, "error": "Таймаут СУЗ"}
    except http_req.exceptions.RequestException as e:
        return {"ok": False, "error": str(e)}


# noinspection SpellCheckingInspection
def _looks_like_html(resp) -> bool:
    """Ответ — HTML-страница SPA (history fallback отдаёт index.html с кодом 200
    на любой неизвестный путь), а не JSON от API."""
    ct = (resp.headers.get("Content-Type") or "").lower()
    if "text/html" in ct:
        return True
    t = (resp.text or "").lstrip()[:200].lower()
    return t.startswith("<!doctype") or t.startswith("<html")


def true_api_call(method, path, params=None, body=None, timeout=30, extra_headers=None):
    token = state.suz_config.get("trueApiToken", "") or state.suz_config.get("clientToken", "")
    if not token:
        return {"ok": False, "error": "Токен True API не настроен. Нажмите «Проверить подключение»."}
    base = state.suz_config.get("trueApiUrl", "https://markirovka.crpt.ru").rstrip("/")
    params = params or {}
    qs = "&".join(f"{k}={v}" for k, v in params.items() if v)
    url = f"{base}{path}?{qs}" if qs else f"{base}{path}"
    headers = {"Content-Type": "application/json", "Accept": "application/json", "Authorization": f"Bearer {token}"}
    if extra_headers:
        headers.update(extra_headers)
    try:
        if method.upper() == "GET":
            resp = http_req.get(url, headers=headers, timeout=timeout)
        else:
            resp = http_req.post(url, headers=headers, json=body, timeout=timeout)
        log.info(f"[TrueAPI] {method} {url} → {resp.status_code}")
        if resp.status_code == 200 and not _looks_like_html(resp):
            try:
                data = resp.json()
            except ValueError:
                data = resp.text
            return {"ok": True, "data": data, "status_code": 200}
        if resp.status_code == 200:
            return {"ok": False, "error": f"Путь {path} вернул HTML вместо JSON (страница не найдена/неверный путь API)", "status_code": 404}
        ed = None
        try:
            ed = resp.json()
            em = (ed.get("error_message") or ed.get("errorMessage") or ed.get("description")
                  or ed.get("message") or ed.get("detail") or ed.get("title")
                  or json.dumps(ed, ensure_ascii=False))
        except (ValueError, AttributeError):
            em = resp.text[:500]
        # RFC 8594: в Link сервер может указать замену устаревшего эндпоинта.
        link_hdr = resp.headers.get("Link", "")
        if link_hdr:
            em = f"{em} [Link: {link_hdr}]"
        if resp.status_code in (401, 403):
            # Помечаем тот токен, что реально использовался.
            mark_token_expired("trueApiToken" if state.suz_config.get("trueApiToken") else "clientToken")
        out: dict = {"ok": False, "error": f"HTTP {resp.status_code}: {em}", "status_code": resp.status_code}
        if isinstance(ed, list):
            out["data"] = ed   # ответ по каждому коду (напр. /cises/info: 404 «КИ не найден»)
        return out
    except http_req.exceptions.RequestException as e:
        return {"ok": False, "error": str(e)}


def numeric_only(text) -> str:
    """Извлекает число из текста, отбрасывая единицу измерения и прочее.

    НК отдаёт "150 г": такое не парсится в <input type="number"> и задваивает
    единицу ("150 гг"), которая хранится отдельным полем."""
    if text is None:
        return ""
    m = re.search(r"\d+(?:[.,]\d+)?", str(text))
    if not m:
        return ""
    return m.group(0).replace(",", ".")


# API Национального каталога (апи.национальный-каталог.рф) в punycode.
_NK_API_BASE = "https://xn--80aqu.xn----7sbabas4ajkhfocclk9d3cvfsa.xn--p1ai"


def fetch_declaration_from_nk(gtin: str, inn: str = "", timeout: int = 20) -> dict:
    """Номер и дата декларации о соответствии по GTIN (НК API /v4/rd-info-by-gtin, п. 3.3.6).

    True API отдаёт только внутренний ID без даты. Токен ГИС МТ (trueApiToken,
    иначе clientToken). У метода жёсткий лимит — вызывать точечно, не в цикле."""
    token = state.suz_config.get("trueApiToken", "") or state.suz_config.get("clientToken", "")
    if not token:
        return {"ok": False, "error": "Токен True API не настроен. Нажмите «Проверить подключение»."}
    url = f"{_NK_API_BASE}/v4/rd-info-by-gtin"
    headers = {"Content-Type": "application/json", "Accept": "application/json", "Authorization": f"Bearer {token}"}
    body = {"gtin": gtin}
    if inn:
        body["inn"] = inn
    try:
        resp = http_req.post(url, headers=headers, json=body, timeout=timeout)
        log.info(f"[NK-API] POST {url} gtin={gtin} → {resp.status_code}")
        try:
            data = resp.json()
        except ValueError:
            return {"ok": False, "error": f"HTTP {resp.status_code}: ответ не JSON (возможно, неверный путь/хост)", "status_code": resp.status_code}
        if resp.status_code != 200:
            msg = data.get("message") or json.dumps(data, ensure_ascii=False)
            return {"ok": False, "error": f"HTTP {resp.status_code}: {msg}", "status_code": resp.status_code}
        documents = (data.get("result") or {}).get("documents") or []
        # attr_id "23557" — «Декларация о соответствии» (НК API, п. 3.3.6).
        decl = next((d for d in documents if str(d.get("attr_id")) == "23557"), None)
        if not decl:
            return {"ok": True, "found": False, "number": "", "date": ""}
        return {"ok": True, "found": True, "number": decl.get("number", ""), "date": decl.get("from_date", "")}
    except http_req.exceptions.RequestException as e:
        return {"ok": False, "error": str(e)}


# Единицы из НК и True API («г», «Грамм», «кг.», «Литр», «ml», «ШТ»…) — к одному
# виду. По документации True API (product/info, «variableProperty») у товара
# четыре характеристики: вес (кг, г), объём (л, мл), длина (м, мм), количество
# (шт). Порядок важен: «мл»/«мм» раньше «л»/«м», «кг»/«мг» раньше «г».
_UNIT_ALIASES = (
    ("мг", ("мг", "mg", "миллиграм")),
    ("кг", ("кг", "kg", "килограм")),
    ("г", ("г", "гр", "g", "gr", "грам")),
    ("мл", ("мл", "ml", "миллилит")),
    ("л", ("л", "l", "литр")),
    ("мм", ("мм", "mm", "миллиметр")),
    ("м", ("м", "m", "метр")),
    ("шт", ("шт", "pcs", "pc", "штук", "ед")),
)
# Характеристика True API → согласованная (базовая) единица, в которой приходят
# «variablePropertyMin/Max», и крупная единица для показа.
KIND_UNITS = {"wt": ("г", "кг"), "vol": ("мл", "л"), "len": ("мм", "м"), "unit": ("шт", "шт")}
# Крупная единица → базовая и множитель
_TO_BASE = {"кг": ("г", 1000.0), "л": ("мл", 1000.0), "м": ("мм", 1000.0), "мг": ("г", 0.001)}


def to_base(text, unit_hint="") -> tuple[str, str]:
    """Значение в согласованной единице (г, мл, мм, шт): «0,3 кг» → ("300", "г")."""
    num, unit = qty_unit(text, unit_hint)
    if not num:
        return "", ""
    base, k = _TO_BASE.get(unit, (unit, 1.0))
    v = float(num) * k
    return (str(int(v)) if v == int(v) else str(round(v, 3))), base
_TO_G = {"мг": 0.001, "г": 1.0, "кг": 1000.0}


def unit_norm(text) -> str:
    """Единица измерения к виду г / кг / мг / мл / л / шт; не узнали — ""."""
    t = re.sub(r"[^a-zа-яё]", "", str(text or "").lower())
    if not t:
        return ""
    for unit, keys in _UNIT_ALIASES:
        if any(t == k or (len(k) > 2 and t.startswith(k)) for k in keys):
            return unit
    return ""


def qty_unit(text, unit_hint="") -> tuple[str, str]:
    """«0,4 кг» → ("0.4", "кг"); «400» с подсказкой «г» → ("400", "г").
    Единица — из текста после числа, иначе из подсказки (attr_value_type НК)."""
    num = numeric_only(text)
    if not num:
        return "", ""
    m = re.search(r"\d+(?:[.,]\d+)?\s*([^\d\s].*)?$", str(text).strip())
    unit = unit_norm(m.group(1)) if m and m.group(1) else ""
    return num, unit or unit_norm(unit_hint)


def to_grams(text, unit_hint="г") -> str:
    """Вес в граммах (для диапазона веса и проверки на весах): «0,3 кг» → "300"."""
    num, unit = qty_unit(text, unit_hint)
    if not num:
        return ""
    g = float(num) * _TO_G.get(unit or "г", 1.0)
    return str(int(g)) if g == int(g) else str(round(g, 3))


def fetch_shelf_life_from_nk(gtin: str, timeout: int = 20) -> dict:
    """Срок годности, категория, диапазон веса, состав, ГОСТ/ТУ, условия хранения
    и энергоценность по GTIN — одним запросом НК API /v3/product (п. 3.1.2).

    Атрибуты good_attrs ищутся по названию: attr_id не задокументированы и
    различаются по товарным группам. Токен — как в fetch_declaration_from_nk."""
    token = state.suz_config.get("trueApiToken", "") or state.suz_config.get("clientToken", "")
    if not token:
        return {"ok": False, "error": "Токен True API не настроен. Нажмите «Проверить подключение»."}
    url = f"{_NK_API_BASE}/v3/product"
    headers = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
    try:
        resp = http_req.get(url, headers=headers, params={"gtin": gtin}, timeout=timeout)
        log.info(f"[NK-API] GET {url} gtin={gtin} → {resp.status_code}")
        try:
            data = resp.json()
        except ValueError:
            return {"ok": False, "error": f"HTTP {resp.status_code}: ответ не JSON (возможно, неверный путь/хост)", "status_code": resp.status_code}
        if resp.status_code != 200:
            msg = data.get("message") or json.dumps(data, ensure_ascii=False)
            return {"ok": False, "error": f"HTTP {resp.status_code}: {msg}", "status_code": resp.status_code}
        result = data.get("result") or []
        good = result[0] if result else {}
        attrs = good.get("good_attrs") or []
        matches = [
            {"name": a.get("attr_name", ""), "value": a.get("attr_value", "")}
            for a in attrs
            if isinstance(a, dict) and ("срок" in a.get("attr_name", "").lower())
            and ("годност" in a.get("attr_name", "").lower() or "хранен" in a.get("attr_name", "").lower())
        ]
        # Диапазон веса — атрибуты «Диапазон веса, от» / «Диапазон веса, до»;
        # единица — в attr_value_type (или в самом значении), храним в граммах.
        # Масса нетто — «Заявленный объём / вес нетто» или «Масса нетто» с её единицей.
        weight_min = weight_max = net = net_unit = ""
        for a in attrs:
            if not isinstance(a, dict):
                continue
            an = a.get("attr_name", "").lower()
            av, at = a.get("attr_value", ""), a.get("attr_value_type") or ""
            if "диапазон" in an and "вес" in an:
                if "от" in an:
                    weight_min = to_grams(av, at or "г")
                elif "до" in an:
                    weight_max = to_grams(av, at or "г")
            elif not net and ("масса нетто" in an or "вес нетто" in an or ("заявлен" in an and "объ" in an)):
                net, net_unit = qty_unit(av, at)
        # Категория — первая запись "categories" (дальше идут ТН ВЭД, ОКПД2).
        categories = good.get("categories") or []
        category = next(
            (c.get("cat_name", "") for c in categories if isinstance(c, dict) and c.get("cat_name")),
            "",
        )
        if not category:
            # Запасной вариант — атрибут «Тип продукта» (почти всегда заполнен).
            type_attr = next(
                (a for a in attrs if isinstance(a, dict) and "тип продукт" in a.get("attr_name", "").lower()),
                None,
            )
            if type_attr:
                category = type_attr.get("attr_value", "")
        # Состав — из нескольких совпадений берём самое длинное значение.
        composition_values = [
            a.get("attr_value", "")
            for a in attrs
            if isinstance(a, dict) and "состав" in a.get("attr_name", "").lower()
            and is_meaningful_value(a.get("attr_value"))
        ]
        composition = max(composition_values, key=len) if composition_values else ""
        # ГОСТ/ТУ, условия хранения, энергоценность — по ключевым словам названия.
        def _pick_by_keywords(*keyword_sets) -> str:
            vals = [
                a.get("attr_value", "")
                for a in attrs
                if isinstance(a, dict) and is_meaningful_value(a.get("attr_value"))
                and any(all(kw in a.get("attr_name", "").lower() for kw in kws) for kws in keyword_sets)
            ]
            return max(vals, key=len) if vals else ""
        gost_tu = _pick_by_keywords(("гост",))
        storage_conditions = _pick_by_keywords(("эксплуатац",), ("услови", "хранен"))
        energy_value = _pick_by_keywords(("энергетическ",))
        return {
            "ok": True, "found": bool(matches), "matches": matches, "category": category,
            "weightMin": weight_min, "weightMax": weight_max, "netWeight": net, "netUnit": net_unit,
            "composition": composition,
            "gostTu": gost_tu, "storageConditions": storage_conditions, "energyValue": energy_value,
        }
    except http_req.exceptions.RequestException as e:
        return {"ok": False, "error": str(e)}
