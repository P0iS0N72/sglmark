"""Коды отчёта валидации уже отправлялись раньше.

Отчёт пересканировали (те же коды сняли второй раз) — его коды уже есть
в более ранних документах «Нанесение» / «Ввод в оборот» или в более раннем
отчёте валидации. Статусы тех документов к отчёту не приписываются
(doc_link.predates), а здесь о них предупреждают: в карточке отчёта,
при сохранении на ПК и при передаче с ТСД.

Ранний документ — созданный больше чем за 10 минут до отчёта (как в
doc_link.predates) и не отклонённый ГИС МТ; свои документы отчёта (по метке
отчёта и сохранённым номерам) не считаются. Ранний отчёт — сохранённый раньше.
"""
from __future__ import annotations

import threading

from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core import hist_store
from app.core.config import TZ
from app.core.db import db_read
from app.core.logging_setup import get_logger
from app.services import doc_link
from app.stores import state

log = get_logger("sglmark.prior_codes")

# Отклонённый документ коды не «занимал» — повторная отправка законна.
_BAD = ["FAILED", "REJECTED", "CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "CANCELLED"]
_KINDS = ("circ", "util")
_DETAIL_CODES = 500


def _iso(v) -> str:
    d = doc_link.when(v)
    return d.astimezone(TZ).isoformat() if d else ""


def _cut(sess: dict) -> str:
    """Документы раньше этой метки — «ранние» (как doc_link.predates)."""
    d = doc_link.when(sess.get("date") or sess.get("createdAt"))
    return (d - doc_link.EARLY).astimezone(TZ).isoformat() if d else ""


def _own(sess: dict) -> str:
    """Свои документы и отчёты: «,id,id,» — для отбора в базе."""
    ids = {str(sess.get("id") or "")}
    ids.update(str(x.get("id") or "") for x in (sess.get("mergedFrom") or []) if isinstance(x, dict))
    for f in ("valReportId", "valCircId"):
        ids.add(str(sess.get(f) or ""))
    for f in ("reportDoc", "circDoc", "reportSnap", "circSnap"):
        d = sess.get(f)
        if isinstance(d, dict) and d.get("matchedBy") != "codes":
            ids.add(str(d.get("id") or ""))
    ids.discard("")
    return "," + ",".join(sorted(ids)) + ","


_DOCS_SQL = """
    SELECT c.sid, d.kind, COUNT(DISTINCT v.km_key),
           MAX(d.created_at), COUNT(DISTINCT d.row_id)
    FROM unnest(CAST(:s AS text[]), CAST(:c AS text[]), CAST(:o AS text[])) AS c(sid, cut, own)
    JOIN val_codes v ON v.session_id = c.sid
    JOIN doc_history_codes h ON h.km_key = v.km_key AND h.kind IN ('util', 'circ')
    JOIN doc_history d ON d.kind = h.kind AND d.row_id = h.row_id
    WHERE d.created_at < c.cut AND d.status <> ALL(CAST(:bad AS text[]))
      AND position(',' || d.val_session_id || ',' IN c.own) = 0
      AND position(',' || d.doc_id || ',' IN c.own) = 0
    GROUP BY c.sid, d.kind
"""
_SESS_SQL = """
    SELECT v1.session_id, v2.session_id, COUNT(*)
    FROM val_codes v1
    JOIN val_codes v2 ON v2.km_key = v1.km_key AND v2.session_id <> v1.session_id
    WHERE v1.session_id = ANY(CAST(:s AS text[]))
    GROUP BY 1, 2
"""


def _dates() -> dict:
    with state.val_sessions_lock:
        return {str(s.get("id") or ""): (s.get("date") or s.get("createdAt") or "",
                                         s.get("user_login") or "") for s in state.val_sessions}


def _earlier(own_date, other_date) -> bool:
    a, b = doc_link.when(own_date), doc_link.when(other_date)
    return bool(a and b and b < a)


def _compute(sessions: list) -> dict:
    todo = [s for s in sessions if str(s.get("id") or "") and _cut(s)]
    if not todo:
        return {}
    sids = [str(s.get("id")) for s in todo]
    own_date = {str(s.get("id")): s.get("date") or s.get("createdAt") for s in todo}
    out: dict = {}
    with db_read() as conn:
        for sid, kind, n, at, docs in conn.execute(_sql(_DOCS_SQL), {
                "s": sids, "c": [_cut(s) for s in todo], "o": [_own(s) for s in todo], "bad": _BAD}).fetchall():
            out.setdefault(sid, {})[kind] = {"n": int(n), "at": at, "docs": int(docs)}
        pairs = conn.execute(_sql(_SESS_SQL), {"s": sids}).fetchall()
    dates = _dates() if pairs else {}
    for sid, other, n in pairs:
        od, login = dates.get(str(other), ("", ""))
        if not _earlier(own_date.get(sid), od):
            continue
        cur = out.setdefault(sid, {}).get("sess")
        if not cur or int(n) > cur["n"] or (int(n) == cur["n"] and _iso(od) > cur["at"]):
            out[sid]["sess"] = {"n": int(n), "at": _iso(od), "id": str(other), "user": login}
    return {sid: _brief(v) for sid, v in out.items() if v}


def _brief(v: dict) -> dict:
    """Самое весомое: ввод в оборот, нанесение, отчёт валидации."""
    kind = next(k for k in ("circ", "util", "sess") if k in v)
    top = v[kind]
    return {"kind": kind, "n": top["n"], "at": top["at"],
            "circ": (v.get("circ") or {}).get("n", 0), "util": (v.get("util") or {}).get("n", 0),
            "sess": (v.get("sess") or {}).get("n", 0), "sessId": (v.get("sess") or {}).get("id", "")}


# {id отчёта: (версия истории, число отчётов, отпечаток, ответ)}
_cache: dict = {}
_cache_lock = threading.Lock()


def _sig(s: dict) -> tuple:
    rep = s.get("report")
    return s.get("date"), s.get("okCount"), len(rep) if isinstance(rep, list) else -1, _own(s)


def _sessions_stamp() -> tuple[int, int, set[str]]:
    """Отпечаток текущего списка отчётов (кол-во, хэш, живые id) для кэша."""
    with state.val_sessions_lock:
        snap = tuple((str(s.get("id") or ""), int(s.get("okCount") or 0),
                      str(s.get("date") or s.get("createdAt") or ""))
                     for s in state.val_sessions)
    return len(snap), hash(snap), {x[0] for x in snap if x[0]}


def for_sessions(sessions: list) -> dict:
    """{id отчёта: кратко} — только у отчётов, чьи коды уже отправлялись."""
    ver = hist_store.version()
    n_all, snap_hash, live_ids = _sessions_stamp()
    stamp = (n_all, snap_hash)
    res: dict = {}
    todo = []
    with _cache_lock:
        for s in sessions:
            sid = str(s.get("id") or "")
            hit = _cache.get(sid)
            stale_ref = bool(hit and hit[3] and hit[3].get("sessId") and hit[3]["sessId"] not in live_ids)
            if hit and not stale_ref and hit[0] == ver and hit[1] == stamp and hit[2] == _sig(s):
                if hit[3]:
                    res[sid] = hit[3]
            elif sid:
                todo.append(s)
    if todo:
        try:
            got = _compute(todo)
        except SQLAlchemyError as e:     # подсказка — не причина ронять список
            log.warning("prior_codes: не посчитано: %s", e)
            return res
        with _cache_lock:
            if len(_cache) > 20000:
                _cache.clear()
            for s in todo:
                sid = str(s.get("id"))
                _cache[sid] = (ver, stamp, _sig(s), got.get(sid))
        res.update({k: v for k, v in got.items() if v})
    return res


def for_session(sess: dict) -> dict | None:
    return for_sessions([sess]).get(str(sess.get("id") or ""))


def text(p: dict | None) -> str:
    """Одна строка для ТСД и всплывающего сообщения."""
    if not p:
        return ""
    what = {"circ": "уже вводились в оборот", "util": "уже наносились",
            "sess": "уже были в другом отчёте"}[p["kind"]]
    d = doc_link.when(p.get("at"))
    return f"{p['n']} КМ {what}" + (f" ({d.astimezone(TZ):%d.%m %H:%M})" if d else "")


def _query(sess: dict) -> tuple[dict, dict, dict]:
    """Общая выборка повторов: (by_doc, by_sess, {km_key: set(kinds)})."""
    sid = str(sess.get("id") or "")
    cut, own = _cut(sess), _own(sess)
    codes: dict = {}
    if not sid or not cut:
        return {}, {}, {}
    with db_read() as conn:
        rows = conn.execute(_sql("""
            SELECT d.kind, d.row_id, d.doc_id, d.created_at, d.status, d.val_session_id, v.km_key
            FROM val_codes v
            JOIN doc_history_codes h ON h.km_key = v.km_key AND h.kind IN ('util', 'circ')
            JOIN doc_history d ON d.kind = h.kind AND d.row_id = h.row_id
            WHERE v.session_id = :s AND d.created_at < :c AND d.status <> ALL(CAST(:bad AS text[]))
              AND position(',' || d.val_session_id || ',' IN :o) = 0
              AND position(',' || d.doc_id || ',' IN :o) = 0
        """), {"s": sid, "c": cut, "o": own, "bad": _BAD}).fetchall()
        srows = conn.execute(_sql("""
            SELECT v2.session_id, v1.km_key FROM val_codes v1
            JOIN val_codes v2 ON v2.km_key = v1.km_key AND v2.session_id <> v1.session_id
            WHERE v1.session_id = :s
        """), {"s": sid}).fetchall()
    by_doc: dict = {}
    for kind, rid, doc_id, at, st, vs, key in rows:
        d = by_doc.setdefault((kind, rid), {"kind": kind, "id": doc_id, "at": at, "status": st,
                                            "sessId": vs, "n": 0})
        d["n"] += 1
        codes.setdefault(key, set()).add(kind)
    dates = _dates()
    by_sess: dict = {}
    me = sess.get("date") or sess.get("createdAt")
    for other, key in srows:
        od, login = dates.get(str(other), ("", ""))
        if not _earlier(me, od):
            continue
        e = by_sess.setdefault(other, {"id": str(other), "at": _iso(od), "user": login, "n": 0})
        e["n"] += 1
        codes.setdefault(key, set()).add("sess")
    return by_doc, by_sess, codes


def keys(sess: dict) -> set[str]:
    """Полное множество km_key всех повторяющихся кодов отчёта (без обрезки)."""
    return set(_query(sess)[2].keys())


def invalidate() -> None:
    """Сбросить кэш повторов для всех отчётов (после удаления/слияния/правки)."""
    with _cache_lock:
        _cache.clear()


def detail(sess: dict) -> dict:
    """Подробно для окна: ранние документы и отчёты, общие коды."""
    by_doc, by_sess, codes = _query(sess)
    sid = str(sess.get("id") or "")
    if sid and not codes:
        with _cache_lock:
            _cache.pop(sid, None)
    docs = sorted(by_doc.values(), key=lambda x: str(x["at"]), reverse=True)
    docs.sort(key=lambda x: _KINDS.index(x["kind"]))
    sessions = sorted(by_sess.values(), key=lambda x: x["at"], reverse=True)
    return {"docs": docs, "sessions": sessions, "total": len(codes),
            "codes": [{"k": k, "w": sorted(v)} for k, v in sorted(codes.items())[:_DETAIL_CODES]]}
