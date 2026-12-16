"""
Сведения о кодах маркировки из ГИС МТ — «Метод получения общедоступной
информации о КИ по списку» (True API v746, POST /api/v3/true-api/cises/info).

Отдаёт по каждому коду: статус в обороте, производителя, текущего владельца,
товар, даты эмиссии / нанесения / ввода в оборот / производства, срок
годности и причину выбытия. Код ищется как КИ — «01» + GTIN + «21» + серийный
номер, без крипто-хвоста и без весового блока 3103.
"""
from __future__ import annotations

import re
import time

from app.core import withdraw_rules as wr
from app.services.suz_client import true_api_call

CIS_INFO_PATH = "/api/v3/true-api/cises/info"
CIS_INFO_CHUNK = 1000     # не более 1000 КИ в одном запросе
CIS_INFO_PAUSE = 0.5      # пауза между частями большого списка, с
CIS_INFO_MAX = 10000

# Справочник «Статусы КИ»
STATUS_RU = {
    "EMITTED": "Эмитирован", "APPLIED": "Нанесён", "INTRODUCED": "В обороте",
    "WRITTEN_OFF": "Списан", "RETIRED": "Выбыл", "WITHDRAWN": "Выбыл",
    "DISAGGREGATION": "Расформирован", "DISAGGREGATED": "Расформирован",
    "APPLIED_NOT_PAID": "Не оплачен",
}
# Справочник «Статусы КИ» → «Актуальные особые состояния» (True API v767.0)
STATUS_EX_RU = {
    "IN_GRAY_ZONE": "В серой зоне", "RESERVED_NOT_USED": "Зарезервировано. Не использовать",
    "INDIVIDUAL": "КиЗ индивидуализирован", "NON_INDIVIDUAL": "Не индивидуализирован",
    "WAIT_SHIPMENT": "Ожидает приёмку товара", "EXPORTED": "Экспорт",
    "LOAN_RETIRED": "Выведен по договору рассрочки", "LOST_INVENTORY": "Не найден при инвентаризации",
    "REMARK_RETIRED": "Перемаркирован", "WAIT_TRANSFER_TO_OWNER": "Ожидает передачу собственнику",
    "WAIT_REMARK": "Ожидает перемаркировку", "RETIRED_CANCELLATION": "Списан / аннулирован",
    "FTS_RESPOND_NOT_OK": "Отрицательное решение ФТС", "FTS_RESPOND_WAITING": "Ожидает подтверждение ФТС",
    "FTS_CONTROL": "На контроле ФТС",
    "EAS_RESPOND_NOT_OK": "Отрицательное решение ЕАЭС", "EAS_RESPOND_WAITING": "Ожидает подтверждение ЕАЭС",
    "CONNECT_TAP": "Подключён к оборудованию для розлива", "PRIM_RESPONSE_WAITING": "Обрабатывается",
    "MOVING_BY_UD": "Отгружен", "TECH_FEE_RESPONSE_WAITING": "Обработка технологического сбора",
}
# Тон для интерфейса: ok — можно работать, wait — ещё не в обороте, out — выбыл, bad — списан
STATUS_TONE = {
    "EMITTED": "wait", "APPLIED": "ok", "INTRODUCED": "ok", "APPLIED_NOT_PAID": "wait",
    "RETIRED": "out", "WITHDRAWN": "out", "WRITTEN_OFF": "bad",
    "DISAGGREGATION": "out", "DISAGGREGATED": "out",
}
_FIELDS = ("gtin", "productName", "productGroup", "brand", "producerName", "producerInn",
           "ownerName", "ownerInn", "emissionDate", "applicationDate", "introducedDate",
           "producedDate", "expirationDate", "withdrawReasonOther", "packageType",
           "productWeightGr", "country", "parent")

_KI_RE = re.compile(r"^01(\d{14})(?:3103\d{6})?21(.+)$")


def cis_of(code) -> str:
    """КИ для запроса: без крипто-хвоста (всё после GS) и без веса 3103 перед «21»."""
    c = str(code or "").strip().split("\x1d")[0]
    m = _KI_RE.match(c)
    return f"01{m.group(1)}21{m.group(2)}" if m else c


# Вывести из оборота можно только код в обороте у своей организации.
_WITHDRAW_BLOCK = {
    "EMITTED": "Код не нанесён", "APPLIED": "Не введён в оборот", "APPLIED_NOT_PAID": "Не оплачен",
    "RETIRED": "Уже выбыл из оборота", "WITHDRAWN": "Уже выбыл из оборота", "WRITTEN_OFF": "Списан",
    "DISAGGREGATION": "Упаковка расформирована", "DISAGGREGATED": "Упаковка расформирована",
}


def _row(code: str, item: dict | None, org_inn: str = "") -> dict:
    info = (item or {}).get("cisInfo") or {}
    err = (item or {}).get("errorMessage") or ""
    out = {"code": code, "cis": info.get("cis") or cis_of(code), "ok": bool(item) and not err,
           "error": err or ("" if item else "Нет ответа по коду"), "errorCode": str((item or {}).get("errorCode") or "")}
    if not out["ok"]:
        return out
    st = str(info.get("status") or "")
    sx = str(info.get("statusEx") or "")
    reason = str(info.get("withdrawReason") or "")
    out.update({k: info.get(k) for k in _FIELDS if info.get(k) not in (None, "")})
    out.update({
        "status": st, "statusRu": STATUS_RU.get(st, st), "tone": STATUS_TONE.get(st, "info"),
        "statusEx": "" if sx == "EMPTY" else sx, "statusExRu": "" if sx == "EMPTY" else STATUS_EX_RU.get(sx, sx),
        "withdrawReason": reason, "withdrawReasonRu": wr.ACTIONS.get(reason, reason),
        "markWithdraw": bool(info.get("markWithdraw")),
    })
    owner = str(info.get("ownerInn") or "")
    out["foreign"] = bool(org_inn and owner and owner != org_inn)
    block = _WITHDRAW_BLOCK.get(st) or ("" if st == "INTRODUCED" else "Статус: " + out["statusRu"])
    if not block and out["foreign"]:
        block = "Владелец — другая организация" + (f" ({info.get('ownerName')})" if info.get("ownerName") else "")
    if not block and out["markWithdraw"]:
        block = "Код заблокирован"
    out["canWithdraw"] = not block
    out["withdrawBlock"] = block
    return out


def fetch(codes: list, org_inn: str = "") -> dict:
    """{ok, items: [...по порядку кодов...]} или {ok: False, error}.

    org_inn — ИНН своей организации: код другого владельца вывести нельзя."""
    codes = [str(c) for c in (codes or []) if str(c or "").strip()]
    if not codes:
        return {"ok": False, "error": "Список кодов пуст"}
    if len(codes) > CIS_INFO_MAX:
        return {"ok": False, "error": f"Слишком много кодов (максимум {CIS_INFO_MAX}, передано {len(codes)})"}
    by_cis: dict = {}
    for n, i in enumerate(range(0, len(codes), CIS_INFO_CHUNK)):
        part = codes[i:i + CIS_INFO_CHUNK]
        if n:
            time.sleep(CIS_INFO_PAUSE)
        r = true_api_call("POST", CIS_INFO_PATH, body=[cis_of(c) for c in part])
        data = r.get("data")
        # Ответ — список по кодам; 404 / 504 тоже приходят списком с ошибкой по каждому коду.
        if isinstance(data, dict):
            data = [data]
        if not isinstance(data, list):
            done = f" (получено {i} из {len(codes)})" if i else ""
            return {"ok": False, "error": (r.get("error") or "Неожиданный ответ ГИС МТ") + done}
        for it in data:
            ci = (it or {}).get("cisInfo") or {}
            for k in (ci.get("requestedCis"), ci.get("cis")):
                if k:
                    by_cis[str(k)] = it
    return {"ok": True, "items": [_row(c, by_cis.get(cis_of(c)), str(org_inn or "")) for c in codes]}


# Почему ГИС МТ мог отклонить документ — по текущему статусу его кодов.
# need: APPLIED — ввод в оборот (код нанесён, ещё не в обороте), INTRODUCED — вывод.
_DIAG_TEXT = {
    "EMITTED": "Код не нанесён (нет принятого отчёта о нанесении)",
    "APPLIED_NOT_PAID": "Код не оплачен (не хватает денег на балансе)",
    "INTRODUCED": "Код уже введён в оборот",
    "RETIRED": "Код выбыл из оборота", "WITHDRAWN": "Код выбыл из оборота", "WRITTEN_OFF": "Код списан",
    "DISAGGREGATION": "Упаковка кода расформирована", "DISAGGREGATED": "Упаковка кода расформирована",
}
DIAG_PREFIX = "Проверка кодов: "


def diagnose(codes: list, need: str, org_inn: str = "", limit: int = CIS_INFO_CHUNK) -> list:
    """Строки-причины отказа по статусам кодов (одна строка на причину,
    с числом кодов и примером). ГИС МТ часто не присылает текст отказа —
    тогда причину видно по самим кодам. Пустой список — проверить не удалось."""
    codes = [str(c) for c in (codes or []) if str(c or "").strip()][:limit]
    if not codes:
        return []
    r = fetch(codes, org_inn)
    if not r.get("ok"):
        return []
    groups: dict = {}
    for it in r["items"]:
        if not it.get("ok"):
            why = "Код не найден в ГИС МТ" if "не найден" in (it.get("error") or "").lower() or not it.get("error") \
                else "Код не найден в ГИС МТ: " + str(it.get("error"))[:120]
        else:
            st = it.get("status") or ""
            if it.get("foreign"):
                why = "Код не принадлежит организации (владелец " + str(it.get("ownerName") or it.get("ownerInn") or "другой ИНН") + ")"
            elif st == need:
                continue
            elif need == "INTRODUCED" and st == "APPLIED":
                why = "Код не введён в оборот"
            elif st in _DIAG_TEXT:
                why = _DIAG_TEXT[st]
            else:
                why = "Код в статусе «" + str(it.get("statusRu") or st) + "»"
        g = groups.setdefault(why, [])
        g.append(it.get("cis") or it.get("code"))
    total = len(codes)
    if not groups:
        return [DIAG_PREFIX + f"коды в порядке — все {total} в нужном статусе, причина в данных документа"]
    return [f"{DIAG_PREFIX}{why} — {len(g)} из {total} (например, код {g[0]})"
            for why, g in sorted(groups.items(), key=lambda kv: -len(kv[1]))]
