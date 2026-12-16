"""Клиент ВетИС.API — шлюза ФГИС «ВетИС» Россельхознадзора.

Нужен для номера производственного ВСД (vsd_number), обязательного при вводе
в оборот подконтрольных товаров. API — SOAP, заявочный: submit → опрос
receiveApplicationResult (ACCEPTED/IN_PROCESS — ждать, COMPLETED, REJECTED).
Доступ: HTTP Basic к шлюзу, apiKey системы, issuerId + login пользователя ХС.
Конверт собирается строкой, разбор — xml.etree (без zeep).
"""
from __future__ import annotations

import time
import uuid
from xml.etree import ElementTree
from datetime import datetime, timedelta

import requests

from app.core.logging_setup import get_logger
from app.stores import state

log = get_logger("sglmark.vetis")

# ── Контуры и версия профиля API ──
# По «MercuryG2B:Services:v3.0». Реквизиты тестового и боевого контуров разные.
# noinspection HttpUrlsUsage
API_PROFILES = {
    "3.0": {
        "prod": "https://api.vetrf.ru/platform/services/3.0/ApplicationManagementService",
        "test": "https://api2.vetrf.ru:8002/platform/services/3.0/ApplicationManagementService",
        "serviceId": "mercury-g2b.service:3.0",
        "merc": "http://api.vetrf.ru/schema/cdm/mercury/g2b/applications/v3",
    },
}
DEFAULT_PROFILE = "3.0"

# Пространства имён XML (merc — из API_PROFILES). Это идентификаторы, а не
# адреса: «http» менять на https нельзя.
# noinspection HttpUrlsUsage
_NS = {
    "soap": "http://schemas.xmlsoap.org/soap/envelope/",
    "apldef": "http://api.vetrf.ru/schema/cdm/application/ws-definitions",
    "apl": "http://api.vetrf.ru/schema/cdm/application",
    "vd": "http://api.vetrf.ru/schema/cdm/mercury/vet-document/v2",
    "bs": "http://api.vetrf.ru/schema/cdm/base",
    "dt": "http://api.vetrf.ru/schema/cdm/dictionary/v2",
    "cl": "http://api.vetrf.ru/schema/cdm/codelist/v2/r1",
}

# Опрос результата: интервал не чаще 5 с (рекомендация Россельхознадзора).
POLL_ATTEMPTS = 12
POLL_DELAY = 5.0


def _cfg() -> dict:
    return state.vetis_config or {}


def _profile() -> dict:
    return API_PROFILES.get(_cfg().get("apiVersion") or DEFAULT_PROFILE,
                            API_PROFILES[DEFAULT_PROFILE])


def _envelope(body: str) -> str:
    """Конверт SOAP с объявлением всех используемых пространств имён."""
    ns = dict(_NS, merc=_profile()["merc"])
    attrs = " ".join('xmlns:%s="%s"' % (k, v) for k, v in ns.items())
    return f"<soap:Envelope {attrs}><soap:Header/><soap:Body>{body}</soap:Body></soap:Envelope>"


def configured() -> bool:
    """Заполнены ли реквизиты настолько, чтобы вообще пробовать запрос."""
    c = _cfg()
    return bool(c.get("apiKey") and c.get("issuerId") and c.get("login")
                and c.get("vetisLogin") and c.get("vetisPassword"))


def endpoint() -> str:
    """Адрес шлюза, на который реально уходят запросы, — для интерфейса."""
    return _endpoint()


def current_site_guid(guid: str = "") -> str:
    """Площадка для запроса: переданная явно или первая из настроек."""
    return _enterprise_guid(guid)


def _endpoint() -> str:
    custom = (_cfg().get("endpoint") or "").strip()
    if custom:
        return custom
    p = _profile()
    return p["test"] if _cfg().get("demo") else p["prod"]


def _post(body: str, timeout: int = 40) -> dict:
    c = _cfg()
    xml = _envelope(body)
    try:
        r = requests.post(
            _endpoint(),
            data=xml.encode("utf-8"),
            headers={"Content-Type": "text/xml; charset=utf-8", "SOAPAction": ""},
            auth=(c.get("vetisLogin", ""), c.get("vetisPassword", "")),
            timeout=timeout,
        )
    except requests.Timeout:
        return {"ok": False, "error": "ВетИС.API не ответил вовремя"}
    except requests.RequestException as e:
        return {"ok": False, "error": f"Нет связи с ВетИС.API: {e}"}

    if r.status_code == 401:
        return {"ok": False, "error": "ВетИС.API отклонил логин или пароль (базовая аутентификация)"}
    if r.status_code >= 400:
        # SOAP-ошибка — HTTP 500 с человекочитаемым faultstring.
        fault = _fault_text(r.text)
        return {"ok": False, "error": fault or f"ВетИС.API вернул HTTP {r.status_code}"}
    try:
        return {"ok": True, "root": ElementTree.fromstring(r.text)}
    except ElementTree.ParseError:
        return {"ok": False, "error": "ВетИС.API вернул неразбираемый ответ"}


def _fault_text(text: str) -> str:
    try:
        root = ElementTree.fromstring(text)
    except ElementTree.ParseError:
        return ""
    for tag in ("faultstring", "{%s}faultstring" % _NS["soap"]):
        el = root.iter(tag)
        for e in el:
            if (e.text or "").strip():
                return e.text.strip()
    return ""


def _submit(operation_xml: str) -> dict:
    """Положить заявку и вернуть её идентификатор."""
    c = _cfg()
    body = (
        "<apldef:submitApplicationRequest>"
        f"<apldef:apiKey>{c.get('apiKey','')}</apldef:apiKey>"
        "<apl:application>"
        f"<apl:serviceId>{_profile()['serviceId']}</apl:serviceId>"
        f"<apl:issuerId>{c.get('issuerId','')}</apl:issuerId>"
        f"<apl:issueDate>{datetime.now().strftime('%Y-%m-%dT%H:%M:%S')}</apl:issueDate>"
        f"<apl:data>{operation_xml}</apl:data>"
        "</apl:application>"
        "</apldef:submitApplicationRequest>"
    )
    r = _post(body)
    if not r["ok"]:
        return r
    app_id = _text(r["root"], ".//{%s}applicationId" % _NS["apl"])
    if not app_id:
        return {"ok": False, "error": "ВетИС.API не вернул идентификатор заявки"}
    return {"ok": True, "applicationId": app_id}


def _receive(application_id: str) -> dict:
    """Забрать результат заявки, дождавшись готовности."""
    c = _cfg()
    # Все три элемента — в пространстве ws-definitions (apldef), не apl,
    # иначе шлюз ответит ошибкой разбора.
    body = (
        "<apldef:receiveApplicationResultRequest>"
        f"<apldef:apiKey>{c.get('apiKey','')}</apldef:apiKey>"
        f"<apldef:issuerId>{c.get('issuerId','')}</apldef:issuerId>"
        f"<apldef:applicationId>{application_id}</apldef:applicationId>"
        "</apldef:receiveApplicationResultRequest>"
    )
    for _ in range(POLL_ATTEMPTS):
        r = _post(body)
        if not r["ok"]:
            return r
        root = r["root"]
        status = _text(root, ".//{%s}status" % _NS["apl"])
        if status == "COMPLETED":
            return {"ok": True, "root": root}
        if status == "REJECTED":
            return {"ok": False, "error": _reject_reason(root)}
        time.sleep(POLL_DELAY)
    return {"ok": False, "error": "ВетИС.API не успел обработать заявку — повторите позже"}


# Подсказки к частым причинам отказа «Меркурия».
_ERROR_HINTS = {
    "предприятие с указанным идентификатором": (
        "В поле «Идентификатор площадки (GUID)» указан идентификатор организации, а нужен "
        "идентификатор производственной площадки — это разные значения. В 1С площадки "
        "с их GUID лежат в списке площадок хозяйствующего субъекта (в «Контур.Меркурии» — "
        "«Данные конвертации площадок по ХС»); если список пуст, его сначала синхронизируют "
        "ссылкой «синх. привязанные пл.» в карточке ХС."
    ),
    "инициатор": (
        "Проверьте «Логин пользователя ХС»: это логин пользователя в самом «Меркурии» "
        "(тот, которым входят в веб-интерфейс), а НЕ логин из письма о доступе к шлюзу — "
        "последний указывается только в поле «Ветис логин». Если логины совпадают, "
        "убедитесь, что реквизиты и контур совпадают: ключ тестового контура в боевом не работает."
    ),
}


def _reject_reason(root) -> str:
    """Текст отказа заявки вместе с кодом ошибки «Меркурия».

    Ошибки — элементы error с атрибутом code (например MERC36369).
    """
    parts = []
    for el in root.iter():
        if not el.tag.endswith("}error") and el.tag != "error":
            continue
        code = el.get("code") or el.get("id") or ""
        text = (el.text or "").strip()
        if not text:
            text = _text(el, "{%s}text" % _NS["apl"])
        if code or text:
            parts.append(f"{code}: {text}".strip(": "))
    if not parts:
        msg = _text(root, ".//{%s}errorMessage" % _NS["apl"])
        parts = [msg] if msg else []
    if not parts:
        return "ВетИС.API отклонил заявку"
    full = "; ".join(parts)
    low = full.lower()
    for key, hint in _ERROR_HINTS.items():
        if key in low:
            return f"{full}\n\n{hint}"
    return full


def _call(operation_xml: str) -> dict:
    """Полный цикл: отправить заявку и дождаться результата."""
    if not configured():
        return {"ok": False, "error": "Подключение к «Меркурию» не настроено — Настройки → Меркурий"}
    sub = _submit(operation_xml)
    if not sub["ok"]:
        return sub
    return _receive(sub["applicationId"])


def _text(root, path: str) -> str:
    el = root.find(path)
    return (el.text or "").strip() if el is not None and el.text else ""


def _initiator() -> str:
    """Пользователь «Меркурия», от имени которого выполняется операция.

    Это логин пользователя «Меркурия», а не логин базовой аутентификации шлюза.
    """
    return f"<merc:initiator><vd:login>{_cfg().get('login','')}</vd:login></merc:initiator>"


def sites() -> list:
    """Площадки производства: [{name, guid}]; одиночный enterpriseGuid тоже учитывается."""
    rows = [x for x in (_cfg().get("sites") or []) if isinstance(x, dict) and x.get("guid")]
    if rows:
        return rows
    g = (_cfg().get("enterpriseGuid") or "").strip()
    return [{"name": g, "guid": g}] if g else []


def _enterprise_guid(guid: str = "") -> str:
    if guid.strip():
        return guid.strip()
    rows = sites()
    return rows[0]["guid"] if rows else ""


def get_vet_documents(enterprise_guid: str = "", doc_type: str = "PRODUCTIVE",
                      status: str = "CONFIRMED", count: int = 1000, offset: int = 0,
                      date_from: str = "", date_to: str = "") -> dict:
    """Список ВСД предприятия — GetVetDocumentListOperation v2.

    Порядок элементов запроса задан схемой и менять его нельзя.
    doc_type: INCOMING, OUTGOING, PRODUCTIVE (нужен для ввода в оборот),
    TRANSPORT, RETURNABLE. status: CONFIRMED, UTILIZED, WITHDRAWN.
    Интервал дат оформления — не больше 31 дня.
    """
    # GUID площадки обязателен: схема требует consignor, referencedDocument
    # или enterpriseGuid (иначе APLM0007). issuerId не подходит — MERC31180.
    # Период по умолчанию — последняя неделя.
    today = datetime.now().date()
    if date_from and not date_to:
        # Только начало — по сегодня, но не дальше 31 суток.
        try:
            d1 = datetime.strptime(date_from[:10], "%Y-%m-%d").date()
            date_to = min(today, d1 + timedelta(days=31)).isoformat()
        except ValueError:
            date_to = today.isoformat()
    elif date_to and not date_from:
        try:
            d2 = datetime.strptime(date_to[:10], "%Y-%m-%d").date()
            date_from = (d2 - timedelta(days=7)).isoformat()
        except ValueError:
            date_from = (today - timedelta(days=7)).isoformat()
    elif not date_from and not date_to:
        date_to = today.isoformat()
        date_from = (today - timedelta(days=7)).isoformat()

    guid = _enterprise_guid(enterprise_guid)
    if not guid:
        return {"ok": False, "error":
                "Укажите GUID площадки в настройках «Меркурия»: схема запроса требует его "
                "обязательно. Это идентификатор поднадзорного объекта (не issuerId) — его можно "
                "взять в 1С в справочнике площадок ХС, в личном кабинете «Цербера» или в карточке "
                "предприятия в «Меркурии»."}

    # count: максимум 1000 — ограничение схемы.
    count = max(1, min(int(count or 100), 1000))

    interval = ""
    if date_from and date_to:
        try:
            d1 = datetime.strptime(date_from[:10], "%Y-%m-%d")
            d2 = datetime.strptime(date_to[:10], "%Y-%m-%d")
        except ValueError:
            return {"ok": False, "error": "Неверный формат дат"}
        if d2 < d1:
            return {"ok": False, "error": "Конец интервала раньше начала"}
        if (d2 - d1).days > 31:
            return {"ok": False, "error": "Интервал дат оформления не может превышать 31 день"}
        interval = (
            "<vd:issueDateInterval>"
            f"<bs:beginDate>{d1.strftime('%Y-%m-%dT00:00:00')}</bs:beginDate>"
            f"<bs:endDate>{d2.strftime('%Y-%m-%dT23:59:59')}</bs:endDate>"
            "</vd:issueDateInterval>"
        )

    op = (
        "<merc:getVetDocumentListRequest>"
        f"<merc:localTransactionId>a{uuid.uuid4().hex[:12]}</merc:localTransactionId>"
        f"{_initiator()}"
        f"<bs:listOptions><bs:count>{count}</bs:count><bs:offset>{max(int(offset), 0)}</bs:offset></bs:listOptions>"
        f"<vd:vetDocumentType>{doc_type}</vd:vetDocumentType>"
        f"<vd:vetDocumentStatus>{status}</vd:vetDocumentStatus>"
        f"{interval}"
        + (f"<dt:enterpriseGuid>{guid}</dt:enterpriseGuid>" if guid else "")
        + "</merc:getVetDocumentListRequest>"
    )
    # Выборка постраничная: идём по страницам до атрибута total.
    rows, total, page = [], 0, 0
    while page < 20:
        r = _call(_page_op(op, page * count))
        if not r["ok"]:
            return r if not rows else {"ok": True, "rows": rows, "total": total}
        total = _list_total(r["root"]) or total
        chunk = _parse_documents(r["root"])
        rows.extend(chunk)
        if len(chunk) < count or len(rows) >= total:
            break
        page += 1
    rows.sort(key=lambda x: (x.get("productionDate", ""), x.get("issueDate", "")), reverse=True)
    return {"ok": True, "rows": rows, "total": total or len(rows)}


def _page_op(op: str, offset: int) -> str:
    """Подставляет в готовый запрос смещение нужной страницы."""
    return op.replace("<bs:offset>0</bs:offset>", f"<bs:offset>{offset}</bs:offset>", 1)


def _list_total(root) -> int:
    """Всего ВСД в выборке — атрибут total у vetDocumentList."""
    el = root.find(".//{%s}vetDocumentList" % _NS["vd"])
    if el is None:
        return 0
    try:
        return int(el.get("total") or 0)
    except ValueError:
        return 0


def _first(el, tag: str, *namespaces) -> str:
    """Первое непустое значение элемента из перечисленных пространств имён
    (в разных версиях профиля они разные)."""
    if el is None:
        return ""
    for ns in namespaces:
        v = _text(el, "{%s}%s" % (_NS[ns], tag))
        if v:
            return v
    return ""


def _complex_date(el) -> str:
    """Дата ВетИС (ComplexDate: year/month/day) в ISO; месяц и день необязательны.

    Элементы ищутся в bs (v3.0) и dt (v2.1).
    """
    if el is None:
        return ""
    y = _first(el, "year", "bs", "dt")
    if not y:
        return ""
    m = _first(el, "month", "bs", "dt") or "1"
    d = _first(el, "day", "bs", "dt") or "1"
    try:
        return "%04d-%02d-%02d" % (int(y), int(m), int(d))
    except ValueError:
        return ""


def _valid_gtin(value: str) -> bool:
    """GTIN — это 8, 12, 13 или 14 цифр и ничего больше.

    В globalID «Меркурия» попадаются и коды упаковки/производителя («VP», «ZZ»).
    """
    v = (value or "").strip()
    return v.isdigit() and len(v) in (8, 12, 13, 14)


def _parse_documents(root) -> list:
    """Разбор списка ВСД в плоские строки для интерфейса.

    batch ищется без привязки к родителю: у производственных ВСД он в
    certifiedBatch, у транспортных — в certifiedConsignment.
    """
    rows = []
    for doc in root.iter("{%s}vetDocument" % _NS["vd"]):
        batch = doc.find(".//{%s}batch" % _NS["vd"])
        product, volume, unit, gtin = "", "", "", ""
        prod_date, exp_date, batch_id = "", "", ""
        if batch is not None:
            item = batch.find("{%s}productItem" % _NS["vd"])
            if item is not None:
                product = _text(item, "{%s}name" % _NS["dt"])
                gtin = _text(item, "{%s}globalID" % _NS["dt"])
            # globalID может лежать глубже — ищем только внутри productItem
            # (на уровне партии там коды упаковки вроде «VP»).
            if not gtin and item is not None:
                for el in item.iter("{%s}globalID" % _NS["dt"]):
                    if _valid_gtin((el.text or "").strip()):
                        gtin = el.text.strip()
                        break
            if not _valid_gtin(gtin):
                gtin = ""
            # Объём партии в v3.0 объявлен как dt:volume, в v2.1 — vd:volume.
            volume = _first(batch, "volume", "dt", "vd")
            unit = _text(batch, "{%s}unit/{%s}name" % (_NS["vd"], _NS["dt"]))
            prod_date = _complex_date(
                batch.find("{%s}dateOfProduction/{%s}firstDate" % (_NS["vd"], _NS["vd"])))
            exp_date = _complex_date(
                batch.find("{%s}expiryDate/{%s}firstDate" % (_NS["vd"], _NS["vd"])))
            batch_id = _text(batch, "{%s}batchID" % _NS["vd"])
        rows.append({
            # bs:uuid (не vd:uuid) — уходит в vsd_number ввода в оборот.
            "uuid": _text(doc, "{%s}uuid" % _NS["bs"]),
            "number": _text(doc, "{%s}issueNumber" % _NS["vd"]),
            "series": _text(doc, "{%s}issueSeries" % _NS["vd"]),
            "issueDate": _text(doc, "{%s}issueDate" % _NS["vd"]),
            "form": _text(doc, "{%s}vetDForm" % _NS["vd"]),
            "type": _text(doc, "{%s}vetDType" % _NS["vd"]),
            "status": _text(doc, "{%s}vetDStatus" % _NS["vd"]),
            # Завершено ли производство (иначе объём ещё меняется).
            "finalized": _text(doc, "{%s}finalized" % _NS["vd"]),
            "product": product,
            "gtin": gtin,
            "volume": volume,
            "unit": unit,
            "productionDate": prod_date,
            "expiryDate": exp_date,
            "batchId": batch_id,
        })
    rows.sort(key=lambda x: (x.get("productionDate", ""), x.get("issueDate", "")), reverse=True)
    return rows


def ping() -> dict:
    """Проверка подключения.

    Пинга нет — запрашиваем одну строку списка ВСД (проверяет все уровни доступа).
    """
    r = get_vet_documents(count=1)
    if not r["ok"]:
        return r
    return {"ok": True, "message": f"Связь есть. Производственных ВСД на предприятии: {r.get('total', 0)}"}
