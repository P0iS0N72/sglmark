"""Списки истории документов (нанесение, ввод, вывод) — постранично.

Раньше браузер забирал весь список разом, а сервер для этого разбирал каждый
документ целиком (с кодами) и отбрасывал тяжёлое. Здесь — облегчённые записи
в памяти процесса: строятся один раз (лёгкую часть собирает сама база) и дальше
поправляются точечно — новый документ (журнал hist_store.changes_since),
смена статуса (hist_store.on_status). Поиск, отбор по состоянию и страницы —
по этим записям, без чтения документов.
"""
from __future__ import annotations

import re
import threading

from sqlalchemy import text as _sql

from app.core import hist_store
from app.core.db import db_read
from app.core.fastjson import loads as _jloads
from app.core.logging_setup import get_logger
from app.core.marking_rules import PG_NAMES

log = get_logger("sglmark.hist_list")

# Состояние карточки — как в браузере (_stCls → hcState): зелёный / красный / жёлтый.
_OK = {"SUCCESS", "CHECKED_OK"}
_BAD = {"FAILED", "REJECTED", "CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "CANCELLED"}
_HEAVY = ("productDoc", "codes", "sntins", "reportBody", "createRaw", "data")

_lock = threading.Lock()
_cache: dict = {}        # kind → {"ver": int, "rows": {row_id: light}, "order": [row_id…]}


def state_of(status) -> str:
    s = str(status or "")
    return "ok" if s in _OK else "bad" if s in _BAD else "wait"


_CODE_RE = re.compile(r"01\d{14}21\S{1,40}")
_ERR_SHAPES = 20


def _squeeze_errors(rec: dict) -> None:
    """В списке карточкам не нужны все ошибки (их бывает по одной на код):
    по одной строке на вид ошибки (текст без кода) и сколько таких —
    errorsCnt; всего — errorsTotal. Полный список — в самом документе."""
    errs = rec.get("errors")
    if not isinstance(errs, list) or len(errs) <= _ERR_SHAPES:
        return
    shapes: dict = {}
    for e in errs:
        k = _CODE_RE.sub("#", str(e))
        if k in shapes:
            shapes[k][1] += 1
        elif len(shapes) < _ERR_SHAPES:
            shapes[k] = [str(e), 1]
    rec["errors"] = [v[0] for v in shapes.values()]
    rec["errorsCnt"] = [v[1] for v in shapes.values()]
    rec["errorsTotal"] = len(errs)


def _load_rows(kind: str, row_ids: list | None = None) -> dict:
    """{row_id: облегчённая запись}; лёгкую часть JSON собирает база."""
    minus = " ".join(f"- '{f}'" for f in _HEAVY)
    has = ", ".join(f"'{f}'" for f in _HEAVY)
    sql = (f"SELECT row_id, created_at, ((data::jsonb) {minus})::text, "
           f"(data::jsonb) ?| array[{has}] FROM doc_history WHERE kind = :k")
    params: dict = {"k": kind}
    if row_ids is not None:
        sql += " AND row_id = ANY(CAST(:r AS text[]))"
        params["r"] = list(row_ids)
    out: dict = {}
    # noinspection PyTypeChecker
    with db_read() as conn:
        for rid, created, light, has_heavy in conn.execute(_sql(sql), params).fetchall():
            try:
                rec = _jloads(light)
            except (TypeError, ValueError):
                continue
            _squeeze_errors(rec)
            rec["gtinCount"] = int(rec.get("gtinCount") or 0)
            rec["hasDetails"] = bool(has_heavy)
            rec["_at"] = str(created or rec.get("createdAt") or "")
            out[rid] = rec
    return out


def _order(rows: dict) -> list:
    return sorted(rows, key=lambda rid: rows[rid]["_at"], reverse=True)


def _fresh(kind: str) -> dict:
    """Записи вида kind на текущую версию истории."""
    ver = hist_store.version()
    with _lock:
        c = _cache.get(kind)
        if c and c["ver"] == ver:
            return c
        changes = hist_store.changes_since(c["ver"]) if c else None
        if c and changes is not None:
            mine = [rid for k, rid in changes if k == kind]
            if mine:
                got = _load_rows(kind, mine)
                for rid in mine:
                    if rid in got:
                        c["rows"][rid] = got[rid]
                    else:
                        c["rows"].pop(rid, None)
                c["order"] = _order(c["rows"])
            c["ver"] = ver
            return c
        rows = _load_rows(kind)
        c = {"ver": ver, "rows": rows, "order": _order(rows)}
        _cache[kind] = c
        return c


def _on_status(kind: str, doc_id: str, status: str) -> None:
    """Статус поменялся (здесь или в другом процессе) — поправить запись."""
    c = _cache.get(kind)
    if not c or not doc_id:
        return
    idf = hist_store.KINDS.get(kind, {}).get("id_field", "docId")
    with _lock:
        for rec in c["rows"].values():
            if str(rec.get(idf) or "") == doc_id:
                rec["status"] = status


hist_store.on_status(_on_status)


def _text(rec: dict, idf: str) -> str:
    pg = str(rec.get("productGroup") or "")
    return " ".join((str(rec.get("name") or ""), str(rec.get("gtin") or ""), PG_NAMES.get(pg, pg),
                     str(rec.get(idf) or ""), str(rec.get("user_login") or ""))).lower()


def page(kind: str, *, user_id: str = "", q: str = "", state: str = "",
         page_no: int = 1, limit: int = 25) -> dict:
    """Страница списка: поиск (наименование, GTIN, группа, ID документа, кто
    отправил), отбор по состоянию (ok / wait / bad), счётчики по состояниям —
    по найденному до отбора, как на панели фильтра."""
    c = _fresh(kind)
    idf = hist_store.KINDS[kind]["id_field"]
    rows = [c["rows"][rid] for rid in c["order"]]
    if user_id:
        rows = [r for r in rows if str(r.get("user_id") or "") == user_id]
    total_all = len(rows)
    words = [w for w in str(q or "").lower().split() if w]
    if words:
        rows = [r for r in rows if all(w in _text(r, idf) for w in words)]
    counts = {"": len(rows), "ok": 0, "wait": 0, "bad": 0}
    for r in rows:
        counts[state_of(r.get("status"))] += 1
    if state in ("ok", "wait", "bad"):
        rows = [r for r in rows if state_of(r.get("status")) == state]
    total = len(rows)
    limit = max(0, int(limit or 0))
    pages = max(1, -(-total // limit)) if limit else 1
    page_no = min(max(1, int(page_no or 1)), pages)
    part = rows[(page_no - 1) * limit: page_no * limit] if limit else rows
    items = [{k: v for k, v in r.items() if k != "_at"} for r in part]
    return {"items": items, "total": total, "all": total_all, "counts": counts,
            "page": page_no, "pages": pages}


def pending(kind: str, final: tuple, limit: int = 5, user_id: str = "") -> list:
    """Самые свежие документы с нефинальным статусом — для фоновой проверки."""
    c = _fresh(kind)
    out = []
    for rid in c["order"]:
        r = c["rows"][rid]
        if user_id and str(r.get("user_id") or "") != user_id:
            continue
        if str(r.get("status") or "") not in final:
            out.append({k: v for k, v in r.items() if k != "_at"})
            if len(out) >= limit:
                break
    return out
