"""
Проверка кода маркировки так же, как в мобильном приложении «Честный ЗНАК».

Запрос — POST https://mobile.api.crpt.ru/v2/mobile/check, тело
{"code": "{FNC1}<код как отсканирован, с GS>", "codeType": "datamatrix"}.
Токен не нужен: сведения общедоступные и приходят по любому коду, в том числе
чужого производителя. Ничего из базы программы (каталог, заказы, пул) не
используется — только ответ ГИС МТ.

Метод не документирован, форма ответа взята по живым ответам: поля
необязательные, незнакомые пропускаются. 403 / 451 — сервер отказал (обычно
запрос не из России).
"""
from __future__ import annotations

import html
import re
from datetime import datetime, timezone

import requests as http_req

from app.core.logging_setup import get_logger
from app.services.cis_info import cis_of

log = get_logger("sglmark.cz_check")

CZ_CHECK_URL = "https://mobile.api.crpt.ru/v2/mobile/check"
CZ_TIMEOUT = 15
FNC1 = "{FNC1}"
_HEADERS = {"Content-Type": "application/json", "Accept": "application/json",
            "Accept-Language": "ru", "User-Agent": "SglMark/1.0"}

# Тон по статусу (statusV2 / status / outerStatus): ok — в продаже, out — продан /
# выбыл, bad — заблокирован или нарушение, wait — ещё не в обороте.
_TONE_RULES = (
    (("block", "violat", "fake", "error", "wrong", "invalid", "written_off", "utiliz"), "bad"),
    (("sold", "retire", "withdraw", "out_of", "removed", "export", "disagg"), "out"),
    (("emit", "applied", "not_paid", "wait", "not_in"), "wait"),
    (("sale", "circulat", "introduc", "ok"), "ok"),
)
_CARD_TONE = {"positive": "ok", "success": "ok", "ok": "ok", "negative": "bad", "error": "bad",
              "danger": "bad", "warning": "wait", "attention": "wait", "neutral": ""}
_STATUS_RU = {
    "in_sale": "В продаже", "item_in_sale": "В продаже", "introduced": "В обороте",
    "item_sold_receipt": "Товар продан", "item_sold_receipt_interm": "Товар продан",
    "sold": "Товар продан", "retired": "Выбыл из оборота", "withdrawn": "Выбыл из оборота",
    "written_off": "Списан", "emitted": "Эмитирован, не нанесён", "applied": "Нанесён, не в обороте",
    "blocked": "Заблокирован",
}
_ATTR_SKIP = {"Показания к применению", "Противопоказания", "Способ применения и дозы", "Комплектность"}
_TAG_RE = re.compile(r"<[^>]+>")
# DataMatrix кода маркировки: 01 + GTIN + [3103 вес] + 21 + серийный (без крипто-хвоста)
_DM_RE = re.compile(r"^01\d{14}(?:3103\d{6})?21[\x21-\x7e]{4,}$")


def _txt(v) -> str:
    s = _TAG_RE.sub(" ", html.unescape(str(v or "")))
    s = re.sub(r"\s+", " ", s).strip()
    return "" if s in ("~", "-", "—") else s


def _iso(ms) -> str:
    try:
        ms = int(ms)
    except (TypeError, ValueError):
        return ""
    if ms <= 0:
        return ""
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat()


def _tone(st: str, card_type: str, blocked: bool) -> str:
    if blocked:
        return "bad"
    t = _CARD_TONE.get(card_type.lower(), "")
    if t:
        return t
    for keys, tone in _TONE_RULES:
        if any(k in st for k in keys):
            return tone
    return "info"


def _images(items) -> list:
    out = []
    for it in items:
        for im in it.get("images") or []:
            u = im if isinstance(im, str) else next((im.get(k) for k in ("url", "link", "src", "image", "original") if isinstance(im, dict) and im.get(k)), "")
            if isinstance(u, str) and u.startswith("https://") and u not in out:
                out.append(u)
        pd = it.get("pharmacyData") or {}
        u = pd.get("image") if isinstance(pd, dict) else ""
        if isinstance(u, str) and u.startswith("https://") and u not in out:
            out.append(u)
    return out[:4]


def _life(st: str, outer: str, title: str) -> str:
    """Этап кода по статусу «Честного ЗНАКа» — на случай, когда ГИС МТ (True API)
    недоступен: нет токена или не ответил. EMITTED / APPLIED / INTRODUCED /
    RETIRED / WRITTEN_OFF или "" — если по ответу этап не понять."""
    s = f"{st} {outer}".lower()
    t = (title or "").lower()
    if any(k in s for k in ("written", "utiliz", "destroy")) or "списан" in t:
        return "WRITTEN_OFF"
    if any(k in s for k in ("sold", "retire", "withdraw", "out_of_turnover", "removed", "export")) \
            or any(w in t for w in ("продан", "выбыл", "выведен из оборота")):
        return "RETIRED"
    if "emit" in s or "эмитирован" in t:
        return "EMITTED"
    if any(k in s for k in ("applied", "not_in_turnover", "not_introduced")) or "нанес" in t:
        return "APPLIED"
    if any(k in s for k in ("sale", "turnover", "circulat", "introduc")) or any(w in t for w in ("в продаже", "в обороте")):
        return "INTRODUCED"
    return ""


def parse(d: dict, code: str = "") -> dict:
    """Ответ mobile/check → плоский словарь для интерфейса."""
    if not isinstance(d, dict) or not d.get("codeFounded"):
        return {"ok": True, "found": False, "code": code}
    items = sorted([i for i in ((d.get("screen") or {}).get("items") or []) if isinstance(i, dict)],
                   key=lambda i: i.get("order") or 0)
    main = next((i for i in items if i.get("itemType") == "main_card"), {})
    card = main.get("statusCard") or {}
    chips, texts = {}, []
    for it in items:
        for c in it.get("chips") or []:
            if isinstance(c, dict) and _txt(c.get("value")):
                kind, val = str(c.get("chipType") or ""), _txt(c.get("value"))
                chips.setdefault(kind, val)
                if kind == "simple_text" and val not in texts:
                    texts.append(val)   # метки карточки: «Без ГМО», имя производителя у лекарств и т.п.
    attrs, seen = [], set()
    for it in items:
        if it.get("itemType") == "instruction":
            continue
        for a in it.get("attrList") or []:
            if not isinstance(a, dict):
                continue
            k, v = _txt(a.get("label")), _txt(a.get("value"))
            if k and v and k not in seen and k not in _ATTR_SKIP:
                seen.add(k)
                attrs.append({"k": k, "v": v})
    amap = {a["k"]: a["v"] for a in attrs}
    exp = {}
    for it in items:
        for e in it.get("expirations") or []:
            for x in (e or {}).get("expirationDescription") or []:
                if isinstance(x, dict) and not exp:
                    exp = {"text": _txt(x.get("expiration")), "until": _txt(x.get("conditions")), "icon": str(x.get("icon") or "")}
    pharm = next((i.get("pharmacyData") for i in items if isinstance(i.get("pharmacyData"), dict)), {}) or {}
    st = str(d.get("statusV2") or d.get("status") or "").lower()
    outer = str(d.get("outerStatus") or "").lower()
    blocked = bool(d.get("isBlocked"))
    tone = _tone(st or outer, str(card.get("statusType") or ""), blocked)
    status_ru = _txt(card.get("title")) or ("Заблокирован" if blocked else "") \
        or _STATUS_RU.get(st) or _STATUS_RU.get(outer) or (st.replace("_", " ").capitalize() if st else "")
    batch = next((_txt(i.get("batch")) for i in items if i.get("batch")), "") or amap.get("Серия", "")
    return {
        "ok": True, "found": True, "code": code,
        "cis": cis_of(d.get("code") or code),
        "gtin": _txt(d.get("gtin")), "serial": _txt(d.get("serial")),
        "productName": _txt(d.get("productName")) or _txt(main.get("title")) or _txt(pharm.get("title")),
        "category": str(d.get("categoryV2") or d.get("category") or ""),
        "status": st, "outerStatus": outer, "statusRu": status_ru, "tone": tone,
        "lifeStatus": _life(st, outer, _txt(card.get("title"))),
        "blocked": blocked, "verified": d.get("verified"),
        # Производитель — только из атрибута: фишка simple_text бывает просто меткой («Без ГМО»)
        "producer": amap.get("Производитель", ""),
        "importer": amap.get("Импортёр") or amap.get("Импортер", ""),
        "country": chips.get("country", ""),
        "batch": batch,
        "applicationDate": _iso(d.get("applicationDate")),
        "receiptDate": _iso(d.get("receiptDate")),
        "lastOperationDate": _iso(d.get("lastOperationDate")),
        "expireDate": _iso(d.get("expireDate")),
        "expiration": exp,
        "pharmacy": {k: _txt(pharm.get(k)) for k in ("activeSubstance", "form", "dosage", "quantity") if _txt(pharm.get(k))},
        "attributes": [a for a in attrs if a["k"] not in ("Производитель", "Импортёр", "Импортер", "Серия")],
        "images": _images(items),
        # Метки под названием; «Без ГМО» и подобные про ГМО не показываем
        "labels": [t for t in texts if t != amap.get("Производитель") and t != amap.get("Импортёр")
                   and "гмо" not in str(t).lower()][:6],
    }


def check(code: str) -> dict:
    """{ok, found, …} или {ok: False, kind: refused|offline|server, error}."""
    raw = str(code or "").strip()
    if raw.startswith(FNC1):
        raw = raw[len(FNC1):]
    raw = raw.lstrip("\xe8]").removeprefix("d2")   # FNC1 / префикс AIM от некоторых сканеров
    if not raw:
        return {"ok": False, "kind": "empty", "error": "Код пустой"}
    try:
        resp = http_req.post(CZ_CHECK_URL, json={"code": FNC1 + raw, "codeType": "datamatrix"},
                             headers=_HEADERS, timeout=CZ_TIMEOUT)
    except http_req.RequestException as e:
        log.warning(f"[ЧЗ] нет связи: {e}")
        return {"ok": False, "kind": "offline", "error": "Нет связи с сервером «Честного ЗНАКа»"}
    log.info(f"[ЧЗ] mobile/check → {resp.status_code}")
    if resp.status_code in (404, 400):
        return {"ok": True, "found": False, "code": raw}
    if resp.status_code in (403, 451):
        return {"ok": False, "kind": "refused",
                "error": "Сервер «Честного ЗНАКа» отклонил запрос (обычно — запрос не из России)"}
    if resp.status_code != 200:
        return {"ok": False, "kind": "server", "error": f"Сервер «Честного ЗНАКа» ответил {resp.status_code}"}
    try:
        data = resp.json()
    except ValueError:
        return {"ok": False, "kind": "server", "error": "Сервер «Честного ЗНАКа» вернул не JSON"}
    return parse(data, raw)


# ── Статус кода в ГИС МТ (True API) ──
# Мобильный метод говорит «в продаже / продан», но не «эмитирован / нанесён /
# в обороте / выбыл». Эти статусы, даты этапов и владельца даёт True API
# (/cises/info, app/services/cis_info.py) — нужен токен из настроек СУЗ.

def _gis(code: str) -> dict:
    from app.services import cis_info
    from app.stores import state
    if not (state.suz_config.get("trueApiToken") or state.suz_config.get("clientToken")):
        return {"ok": False, "kind": "token", "error": "Токен True API не настроен"}
    try:
        r = cis_info.fetch([code], state.suz_config.get("inn", ""))
    except Exception as e:  # noqa: BLE001 — статус ГИС МТ дополняет проверку, не ломает её
        log.warning(f"[ЧЗ] статус ГИС МТ не получен: {e}")
        return {"ok": False, "kind": "server", "error": "ГИС МТ не ответил"}
    if not r.get("ok"):
        return {"ok": False, "kind": "token" if "токен" in str(r.get("error", "")).lower() else "server",
                "error": r.get("error") or "ГИС МТ не ответил"}
    x = (r.get("items") or [{}])[0]
    if not x.get("ok"):
        if x.get("errorCode") == "404":
            return {"ok": True, "found": False, "statusRu": "Не найден", "tone": "bad"}
        if x.get("errorCode") == "422":
            return {"ok": True, "found": True, "closed": True, "statusRu": "Сведения закрыты", "tone": "wait"}
        return {"ok": False, "kind": "server", "error": x.get("error") or "ГИС МТ не ответил по коду"}
    keep = ("status", "statusRu", "tone", "statusExRu", "emissionDate", "applicationDate", "introducedDate",
            "producedDate", "expirationDate", "ownerName", "ownerInn", "producerName", "producerInn",
            "productName", "gtin", "withdrawReasonRu", "markWithdraw")
    out: dict = {"ok": True, "found": True, **{k: x[k] for k in keep if k in x}}
    # Зелёный — только «В обороте»; нанесён / эмитирован — ещё не в обороте
    if out.get("tone") == "ok" and out.get("status") != "INTRODUCED":
        out["tone"] = "wait"
    return out


def full_check(code: str) -> dict:
    """Оба запроса параллельно: check() — карточка «Честного ЗНАКа», _gis() — статус в ГИС МТ."""
    flat = str(code or "").strip().removeprefix(FNC1).lstrip("\xe8").split("\x1d")[0]
    flat = flat[3:] if flat.startswith("]d2") else flat   # префикс AIM от некоторых сканеров
    if not _DM_RE.match(flat):
        return {"ok": False, "kind": "format", "error": "Это не код маркировки DataMatrix"}
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=2) as ex:
        f_cz, f_gis = ex.submit(check, code), ex.submit(_gis, code)
        res, gis = f_cz.result(), f_gis.result()
    if not res.get("ok") and gis.get("ok") and gis.get("found") and not gis.get("closed"):
        # «Честный ЗНАК» не ответил — карточка по данным ГИС МТ
        res = {"ok": True, "found": True, "code": code, "cis": cis_of(code), "gtin": gis.get("gtin", ""),
               "productName": gis.get("productName", ""), "producer": gis.get("producerName", ""),
               "expireDate": gis.get("expirationDate", ""), "applicationDate": gis.get("applicationDate", ""),
               "statusRu": "", "tone": gis.get("tone", "info"), "czError": "«Честный ЗНАК» не ответил — показаны данные ГИС МТ"}
    elif res.get("ok") and not res.get("found") and gis.get("ok") and gis.get("found"):
        res = {**res, "found": True, "cis": cis_of(code), "gtin": gis.get("gtin", ""),
               "productName": gis.get("productName", ""), "producer": gis.get("producerName", ""),
               "expireDate": gis.get("expirationDate", ""), "tone": gis.get("tone", "info")}
    if not res.get("ok"):
        return res
    res["gis"] = gis
    if not res.get("producer") and gis.get("producerName"):
        res["producer"] = gis["producerName"]
        res["producerInn"] = gis.get("producerInn", "")
    return res
