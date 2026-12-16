"""Общее для отправки документов в ЧЗ: масса и тип товара партии, разбор
документа, запись в историю и защита от двойной отправки (SendGuard)."""
from __future__ import annotations
import base64 as b64m
import binascii
import json
import re
import time
import uuid

from app.core import hist_store
from app.core.db import cluster_lock, eph_get, eph_set
from app.core.oplog import log_op
from app.services import doc_link
from app.stores import state
from app.core.logging_setup import get_logger

log = get_logger("sglmark.suz_reports")

# Статусы непрошедшего документа — повторная отправка партии законна.
# По справочнику «Статусы документов» True API (FINAL_DOC_STATUSES в doc_link.py).
FINAL_NOT_OK = ("CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "REJECTED", "CANCELLED")


def codes_weight_kg(codes) -> float:
    """Суммарная масса по кодам маркировки, кг.

    Вес — в группе AI 3103: шесть цифр, кг с тремя знаками (1500 г = «001500»).
    У штучного товара группы нет — получится 0.
    """
    total = 0
    for c in codes or []:
        code = c if isinstance(c, str) else str((c or {}).get("code") or "")
        m = re.search(r"3103(\d{6})", code)
        if m:
            total += int(m.group(1))
    return total / 1000


def weight_kg_for_doc(body: dict, products: list) -> float:
    """Масса партии, кг. Три источника, по убыванию надёжности.

    1. totalWeightKg от интерфейса (в документ коды уходят без AI 3103).
    2. Коды документа, если группа AI 3103 всё же на месте.
    3. Запись выгрузки по dl_id.
    """
    stated = float(body.get("totalWeightKg") or 0)
    if stated > 0:
        return stated
    from_codes = codes_weight_kg([p.get("uit_code") for p in products])
    if from_codes > 0:
        return from_codes
    dl_id = str(body.get("dl_id") or "")
    if dl_id:
        dl = next((d for d in state.downloads_db if d.get("id") == dl_id), None)
        if dl:
            # Масса строк выгрузки — в граммах.
            grams = sum(int(r.get("weight") or 0) for r in (dl.get("records") or []))
            if grams:
                return grams / 1000
    return 0.0


def doc_goods_type(gtin: str, weight_kg: float) -> str:
    """"weight" (весовой) / "unit" (штучный) / "" (не знаем).

    Отличает штучный товар без массы от потерянной массы. Решает variableWeight
    карточки; без карточки — весовой, если масса посчиталась, иначе "".
    """
    card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None) if gtin else None
    if card:
        return "weight" if str(card.get("variableWeight", "")).lower() == "true" else "unit"
    return "weight" if weight_kg > 0 else ""


def send_timeout(n_codes: int) -> int:
    """Тайм-аут ответа ГИС МТ по размеру партии (30–180 с): большие документы разбираются дольше."""
    return min(180, 30 + n_codes // 20)


def codes_count(product_document_b64: str) -> int:
    """Число кодов в документе (только для тайм-аута; ошибка разбора → 0)."""
    try:
        doc = json.loads(b64m.b64decode(product_document_b64).decode("utf-8"))
        return len(doc.get("products", []) or [])
    except (ValueError, TypeError, AttributeError, binascii.Error):
        return 0


def doc_preview(product_document_b64: str) -> dict:
    """Состав документа (название, GTIN, ИНН, число кодов) — для истории без ответа ГИС МТ."""
    out = {"name": "", "gtin": "", "inn": "", "action": "", "count": 0, "products": []}
    try:
        doc = json.loads(b64m.b64decode(product_document_b64).decode("utf-8"))
    except (ValueError, TypeError, AttributeError, binascii.Error):
        return out
    products = doc.get("products", []) or []
    out["products"] = products
    out["count"] = len(products)
    out["inn"] = doc.get("participant_inn", "") or doc.get("inn", "")
    # Причина вывода из оборота (у ввода в оборот пусто).
    out["action"] = doc.get("action", "")
    for p in products:
        code = str(p.get("uit_code") or p.get("uitu_code") or p.get("cis") or "")
        m = re.match(r"01(\d{14})", code)
        if m:
            out["gtin"] = m.group(1)
            card = next((c for c in state.catalog_db if c.get("gtin") == out["gtin"]), None)
            out["name"] = card.get("name", "") if card else ""
            break
    return out


def save_unconfirmed(kind: str, record: dict, doc_kind: str, user_login: str) -> None:
    """Отправка ушла, а ответ не получен — запись всё равно нужна.

    Документ мог быть принят ГИС МТ — без записи партию отправят повторно.
    """
    record.setdefault("status", "UNKNOWN")
    hist_save(kind, record)
    log_op(user_login, doc_kind, f"{record.get('name') or record.get('gtin') or ''} — "
                                 f"{record.get('count', 0)} КМ, ответ ГИС МТ не получен")


def hist_save(kind: str, record: dict) -> None:
    """Кладёт документ в историю (одна вставка в doc_history, см. hist_store.py).

    Документ уже отправлен в ГИС МТ, поэтому ошибка здесь не пробрасывается,
    а только пишется в лог.
    """
    try:
        hist_store.add(kind, record)
    except Exception as e:  # noqa: BLE001
        log.error(f"[HIST] не удалось сохранить документ в историю: {e}")


def json_or_none(resp):
    """resp.json(), но None вместо исключения: тело ответа ГИС МТ не всегда
    JSON, а падать после успешной отправки нельзя."""
    try:
        return resp.json()
    except (ValueError, TypeError):
        # ValueError — не JSON; TypeError — не разбирается как текст.
        return None


def find_dups(keys: list, kinds: tuple) -> list:
    """Документы из истории, в которых уже есть эти коды (кроме непрошедших)."""
    # Отчёт СУЗ не прошёл при REJECTED/FAILED (Таблица 268, reportStatus).
    # PARTIALLY не входит: часть кодов принята, повтор даст дубли.
    ignore = {"util": ("REJECTED", "FAILED"), "circ": FINAL_NOT_OK, "withdraw": FINAL_NOT_OK}
    found = hist_store.find_by_codes(keys, kinds)
    out = []
    for kind, docs in found.items():
        idf = hist_store.KINDS[kind]["id_field"]
        for d in docs:
            if str(d.get("status") or "") in ignore.get(kind, ()):
                continue
            matched = hist_store.matching_keys(kind, str(d.get("id") or ""), keys)
            if not matched:
                continue
            out.append({
                "kind": kind, "docId": d.get(idf) or "", "name": d.get("name") or d.get("gtin") or "",
                "createdAt": d.get("createdAt") or "", "status": d.get("status") or "",
                "count": d.get("count") or 0, "matched": matched,
                "user_login": d.get("user_login") or "",
            })
    return out


def _keys_of(codes) -> list:
    keys, seen = [], set()
    for c in codes or []:
        k = doc_link.km_key(c)
        if k and k not in seen:
            seen.add(k)
            keys.append(k)
    return keys


# ── Защита от двойной отправки ──
# Подпись в КриптоПро идёт секунды, и повторное нажатие (или другая вкладка)
# проходит проверку дублей до записи первой отправки в историю. Под общей
# блокировкой отказываем, если: 1) партия с общим кодом уже отправляется;
# 2) коды есть в принятом документе истории и нет allowDuplicates.
# При нескольких процессах замок и список отправляемых — общие (через базу).
_send_lock = cluster_lock("doc-send")
_INFLIGHT = "doc_send_inflight"
_INFLIGHT_TTL = 900   # отправка, оборванная падением процесса, не держит коды дольше


def _inflight_load() -> dict:
    """{token: [время, [ключи КМ]]} — без просроченных."""
    now = time.time()
    data = eph_get(_INFLIGHT, {}) or {}
    return {t: v for t, v in data.items() if now - float(v[0]) < _INFLIGHT_TTL}


class SendGuard:
    def __init__(self, codes, kinds: tuple, allow_dup: bool):
        self.keys = set(_keys_of(codes))
        self.kinds = kinds
        self.allow_dup = allow_dup
        self.token = None
        self.error = ""

    def __enter__(self):
        if not self.keys:
            return self
        with _send_lock:
            inflight = _inflight_load()
            if any(self.keys & set(v[1]) for v in inflight.values()):
                self.error = ("Эта партия уже отправляется (повторное нажатие или отправка с другого "
                              "компьютера). Дождитесь результата первой отправки.")
                return self
            if not self.allow_dup:
                try:
                    dups = find_dups(list(self.keys), self.kinds)
                except Exception as e:  # noqa: BLE001 — проверка не должна блокировать работу
                    log.error(f"[DUP] проверка дублей не выполнена: {e}")
                    dups = []
                if dups:
                    d = dups[0]
                    self.error = (f"Эти коды уже отправлены: документ {d.get('docId') or '—'} от "
                                  f"{str(d.get('createdAt') or '')[:16].replace('T', ' ')}"
                                  f"{', ' + d['user_login'] if d.get('user_login') else ''}"
                                  f" (совпадает кодов: {d.get('matched')}). Повторная отправка не выполнена.")
                    return self
            self.token = str(uuid.uuid4())
            inflight[self.token] = [time.time(), sorted(self.keys)]
            eph_set(_INFLIGHT, inflight)
        return self

    def __exit__(self, *exc) -> None:
        if self.token:
            with _send_lock:
                inflight = _inflight_load()
                inflight.pop(self.token, None)
                eph_set(_INFLIGHT, inflight)


def util_codes(report_body_str: str) -> list:
    try:
        return list(json.loads(report_body_str).get("sntins") or [])
    except (ValueError, TypeError, AttributeError):
        return []


def doc_codes(product_document: str, field: str) -> list:
    try:
        doc = json.loads(b64m.b64decode(product_document).decode("utf-8"))
        return [p.get(field, "") for p in (doc.get("products") or []) if isinstance(p, dict)]
    except (ValueError, TypeError, AttributeError):
        return []
