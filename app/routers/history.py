"""История документов ГИС МТ: нанесение, ввод в оборот, вывод из оборота.

Хранение — app/core/hist_store.py. Операции точечные (одна запись, один
статус), чтобы параллельные запросы не затирали чужие изменения.
"""
from __future__ import annotations

import re

from sqlalchemy.exc import SQLAlchemyError
from fastapi import APIRouter, HTTPException, Query

from app.core.fastjson import FastRoute
from app.core import hist_list, hist_store, km_events, unit_mass
from app.stores import state
from app.core.oplog import log_op
from app.core.logging_setup import get_logger

log = get_logger("sglmark.history")
router = APIRouter(route_class=FastRoute, tags=["history"])

_KINDS = ("util", "circ", "withdraw")
_TITLES = {"util": "отчётов о нанесении", "circ": "ввода в оборот",
           "withdraw": "вывода из оборота"}


def _kind_or_404(kind: str) -> str:
    if kind not in _KINDS:
        raise HTTPException(status_code=404, detail=f"Неизвестный вид истории: {kind}")
    return kind


# Финальные статусы: у отчёта о нанесении — свои (reportStatus СУЗ).
_FINAL = {"util": ("SUCCESS", "REJECTED", "FAILED", "PARTIALLY"),
          "circ": ("CHECKED_OK", "CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "REJECTED", "CANCELLED")}
_FINAL["withdraw"] = _FINAL["circ"]


@router.get("/api/{kind}-history/page")
def history_page(kind: str, page: int = 1, limit: int = 25, q: str = "",
                 st: str = Query("", alias="state"), user_id: str = ""):
    """Страница истории: поиск, отбор по состоянию (ok / wait / bad), счётчики.
    Весь список в браузер больше не уходит — тысячи документов открываются сразу."""
    k = _kind_or_404(kind)
    out = hist_list.page(k, user_id=user_id, q=q, state=st, page_no=page, limit=limit)
    _enrich(k, out["items"])
    return out


@router.get("/api/{kind}-history/pending")
def history_pending(kind: str, limit: int = 5, user_id: str = ""):
    """Свежие документы, статус которых ещё не финальный, — для фоновой проверки."""
    k = _kind_or_404(kind)
    return hist_list.pending(k, _FINAL[k], limit=max(1, min(int(limit or 5), 50)), user_id=user_id)


@router.get("/api/{kind}-history")
def list_history(kind: str, user_id: str = "", full: bool = False):
    """Список документов. По умолчанию БЕЗ тяжёлых полей (тело, коды, ответ ГИС МТ).

    Документ целиком — ручка ниже по идентификатору; full=true — для служебных задач.
    """
    k = _kind_or_404(kind)
    docs = hist_store.list_docs(k, user_id=user_id, light=not full)
    _enrich(k, docs)
    return docs


def _enrich(k: str, docs: list) -> None:
    """Масса документа — по отчётам валидации, а не по выгрузке с весов."""
    try:
        by_doc = km_events.val_weight_by_doc(k)
        by_sess = {str(s.get("id")): s for s in state.val_sessions}
        by_dl = {}
        for s in state.val_sessions:
            if s.get("dlId"):
                by_dl.setdefault(str(s.get("dlId")), s)
        idf = hist_store.KINDS[k]["id_field"]
        for d in docs:
            g = by_doc.get(str(d.get(idf) or ""), 0)
            kg = g / 1000 if g else 0.0
            if not kg:
                s = by_sess.get(str(d.get("val_session_id") or "")) or by_dl.get(str(d.get("dl_id") or ""))
                try:
                    kg = float((s or {}).get("totalWgtKg") or 0)
                except (TypeError, ValueError):
                    kg = 0.0
            gt = d.get("goodsType") or unit_mass.goods_type(str(d.get("gtin") or ""))
            if gt:
                d["goodsType"] = gt
            # Штучный: масса = количество × вес штуки из карточки.
            if not kg and gt == "unit":
                kg = int(d.get("count") or 0) * unit_mass.unit_g(str(d.get("gtin") or "")) / 1000
            if kg:
                d["valWeightKg"] = round(kg, 3)
    except (SQLAlchemyError, KeyError, TypeError, ValueError, AttributeError):
        pass  # масса вспомогательная, список важнее


@router.get("/api/{kind}-history/{row_id}")
def get_history_item(kind: str, row_id: str):
    """Один документ целиком — вместе с кодами и телом.

    Нужен при открытии карточки документа: в списке этого нет намеренно.
    """
    k = _kind_or_404(kind)
    rec = hist_store.get(k, row_id)
    if rec is None:
        return {"ok": False, "error": "Запись не найдена"}
    if k in ("util", "circ"):
        _restore_codes(k, rec)
    return rec


_GS = "\x1d"
_RE_93 = re.compile(r"^(01\d{14}(?:3103\d{6})?21.+?)(93.{4})((?:3103\d{6})?)$")
_RE_9192 = re.compile(r"^(01\d{14}(?:3103\d{6})?21.+?)(91.{4}92.{44})((?:3103\d{6})?)$")
_RE_GS_TEXT = re.compile(r"<GS>|\{GS}|\[GS]|\^]|\u241D|\\x1d|\\u001d", re.I)


def _norm_code(raw: str) -> str:
    """Код в том виде, как его отправляет браузер (validation.js, _valNormalizeScan):
    01+GTIN+21+серия GS 93+крипто [GS 3103+вес]."""
    clean = _RE_GS_TEXT.sub("", str(raw or "").replace("\r", "").replace("\n", "").replace(_GS, ""))
    clean = re.sub(r"^(01\d{14}(?:3103\d{6})?21.{6})GS(?=93.{4}(?:3103\d{6})?$|91.{4}92)", r"\1", clean).strip()
    for rx in (_RE_93, _RE_9192):
        m = rx.match(clean)
        if m:
            return m.group(1) + _GS + m.group(2) + (_GS + m.group(3) if m.group(3) else "")
    return clean


def _val_codes(vs_id: str) -> list:
    """Коды отчёта валидации так, как они уходят в отчёт о нанесении (report.js)."""
    if not vs_id:
        return []
    with state.val_sessions_lock:
        sess = next((x for x in state.val_sessions if str(x.get("id")) == vs_id), None)
        rows = list((sess or {}).get("report") or [])
    out = []
    for r in rows:
        if not isinstance(r, dict) or not r.get("scanned"):
            continue
        c = _norm_code(r.get("scanned"))
        w = r.get("weight")
        if not re.search(r"3103\d{6}", c) and w:
            try:
                c += _GS + "3103" + str(int(w)).zfill(6)
            except (TypeError, ValueError):
                pass
        if len(c) > 10:
            out.append(c)
    return out


def _dl_codes(dl_id: str) -> list:
    """Коды выгрузки с весов так, как они уходят в отчёт о нанесении (report.js)."""
    if not dl_id:
        return []
    with state.downloads_lock:
        d = next((x for x in state.downloads_db if str(x.get("id")) == dl_id), None)
        recs = list((d or {}).get("records") or [])
    out = []
    for r in recs:
        if not isinstance(r, dict):
            continue
        c = _norm_code(r.get("codeFull") or r.get("code") or "")
        if not r.get("weight"):
            c = re.sub(r"\x1d?3103\d{6}$", "", c)
        if c:
            out.append(c)
    return out


def _restore_codes(kind: str, rec: dict) -> None:
    """Документы, сохранённые до исправления, хранили только первые 100 кодов.

    Остальные ищутся по порядку: журнал кодов (по номеру документа, 10 дней),
    связанный отчёт валидации, связанная выгрузка с весов (оба — 20 дней, как
    и сам документ). Берётся источник, в котором есть все сохранённые коды;
    полный вид кода с криптохвостом — из отчёта валидации или выгрузки.
    Восстановленный полностью документ сохраняется — дальше без поиска."""
    from app.services.doc_link import km_key
    codes = list(rec.get("codes") or [])
    try:
        total = int(rec.get("count") or 0)
    except (TypeError, ValueError):
        total = 0
    if total <= len(codes):
        return
    have = set(k for k in (km_key(c) for c in codes) if k)
    gtins = {k[2:16] for k in have} | ({str(rec.get("gtin"))} if rec.get("gtin") else set())
    doc_id = str(rec.get(hist_store.KINDS[kind]["id_field"]) or "")

    full: dict = {}
    for c in codes:
        full.setdefault(km_key(c), c)
    val = _val_codes(str(rec.get("val_session_id") or ""))
    dl = _dl_codes(str(rec.get("dl_id") or ""))
    for c in val + dl:
        full.setdefault(km_key(c), c)

    def _keys(lst: list) -> list:
        out, s = [], set()
        for c in lst:
            k = km_key(c)
            if k and k not in s and (not gtins or k[2:16] in gtins):
                s.add(k)
                out.append(k)
        return out

    sources = [_keys(km_events.keys_of_detail(kind, doc_id)), _keys(val), _keys(dl)]
    best: list = []
    for keys in sources:
        if len(keys) <= len(have) or not have.issubset(keys):
            continue
        if len(set(keys) | have) == total:
            best = keys
            break
        if len(keys) > len(best):
            best = keys
    if not best:
        return
    for key in best:
        if len(codes) >= total:
            break
        if key not in have:
            have.add(key)
            codes.append(full.get(key) or key)
    rec["codes"] = codes
    if len(codes) == total:
        try:
            hist_store.add(kind, rec)
            log.info("История %s %s: коды восстановлены полностью (%d)", kind, doc_id, total)
        except SQLAlchemyError as e:
            log.warning("История %s %s: восстановленные коды не сохранены: %s", kind, doc_id, e)


@router.delete("/api/{kind}-history/{row_id}")
def delete_history_item(kind: str, row_id: str, actor: str = ""):
    """Удалить ОДНУ запись."""
    k = _kind_or_404(kind)
    ok = hist_store.delete(k, row_id)
    if ok:
        log_op(actor, f"Удалена запись истории {_TITLES[k]}", str(row_id))
    return {"ok": ok}


@router.put("/api/{kind}-history/{row_id}/status")
def set_history_status(kind: str, row_id: str, body: dict):
    """Обновить статус ОДНОГО документа — одна ячейка в таблице."""
    k = _kind_or_404(kind)
    status = str(body.get("status") or "").strip()
    if not status:
        return {"ok": False, "error": "status обязателен"}
    ok = hist_store.set_status(k, row_id, status)
    if ok and k == "withdraw":
        # Отказ ГИС МТ по документу вывода снимает отметку «выбыл» в отчётах магазинов.
        from app.routers import shop_reports
        rec = hist_store.get(k, row_id) or {}
        shop_reports.apply_doc_status(str(rec.get("docId") or ""), status)
    return {"ok": ok}


@router.delete("/api/{kind}-history")
def clear_history(kind: str, actor: str = ""):
    k = _kind_or_404(kind)
    n = hist_store.clear(k)
    log_op(actor, f"Очищена история {_TITLES[k]}", f"{n} записей")
    return {"ok": True}
