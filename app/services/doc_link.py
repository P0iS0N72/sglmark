"""Связь отчёта валидации с документами «Нанесение» и «Ввод в оборот».

Связь ищется на сервере (метка отчёта, сохранённый id, выгрузка/задание,
состав кодов), берётся самый свежий подходящий документ — повторные отправки
учитываются. Статусы незавершённых документов подтягиваются из ГИС МТ фоном.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta

from app.core.db import CLUSTER, eph_get, eph_set
from app.core import hist_store, val_codes
from app.core.logging_setup import get_logger
from app.stores import state

log = get_logger("sglmark.doc_link")

# Конечные статусы; держать согласованными с _FINAL_*_STATUSES в history-tables.js.
# Документы ГИС МТ — справочник «Статусы документов» True API (Приложение 1);
# REJECTED приходит от СУЗ, лишним не мешает.
FINAL_DOC_STATUSES = ("CHECKED_OK", "CHECKED_NOT_OK", "PARSE_ERROR",
                      "PROCESSING_ERROR", "REJECTED", "CANCELLED")
# Отчёты СУЗ — reportStatus (API СУЗ 3.0, Таблица 268).
FINAL_UTIL_STATUSES = ("SUCCESS", "REJECTED", "FAILED", "PARTIALLY")

_GS = "\x1d"


def km_key(code) -> str:
    """Ключ кода маркировки для сравнения документов между собой.

    КМ записан по-разному (с криптохвостом, обрезанный, как вернул сканер),
    общая часть — «01» + GTIN + «21» + серийник: 31 символ или до GS.
    """
    c = str(code or "").strip()
    if not c.startswith("01"):
        return ""
    head = c[:31]
    gs = head.find(_GS)
    if gs >= 0:
        head = head[:gs]
    return head if len(head) > 16 else ""


class _NKeys:
    """Вместо множества кодов отчёта, когда общие коды уже посчитаны в базе:
    нужны только их число и «есть ли коды»."""
    __slots__ = ("n",)

    def __init__(self, n: int):
        self.n = int(n)

    def __len__(self) -> int:
        return self.n

    def __bool__(self) -> bool:
        return self.n > 0


# Ключи КМ отчёта — по отпечатку отчёта (_sess_sig): пересчёт связей после
# новой отправки не разбирает заново сотни тысяч кодов.
_keys_cache: dict = {}


def _session_keys(sess: dict) -> set:
    """Ключи КМ отчёта валидации — по строкам отчёта."""
    sid = str(sess.get("id") or "")
    sig = _sess_sig(sess) if sid else None
    hit = _keys_cache.get(sid) if sid else None
    if hit and hit[0] == sig:
        return hit[1]
    keys = _session_keys_calc(sess)
    if sid:
        if len(_keys_cache) > 20000:
            _keys_cache.clear()
        _keys_cache[sid] = (sig, keys)
    return keys


def _session_keys_calc(sess: dict) -> set:
    keys = set()
    for r in (sess.get("report") or []):
        for field in ("scanned", "code"):
            k = km_key(r.get(field))
            if k:
                keys.add(k)
                break
    return keys


# Связь «по составу»: документ, поданный раньше, чем создан отчёт, к нему не
# относится — это прежняя отправка тех же кодов из другого отчёта (например,
# коды пересканировали на ТСД). Запас — на расхождение часов ТСД и сервера.
EARLY = timedelta(minutes=10)


def when(iso) -> datetime | None:
    """Время из ISO-строки (Z и без пояса — как у ТСД и старых записей)."""
    try:
        d = datetime.fromisoformat(str(iso or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        from app.core.config import TZ
        d = d.replace(tzinfo=TZ)
    return d


def predates(doc_created, sess: dict) -> bool:
    """Документ подан раньше, чем создан отчёт (с запасом EARLY)."""
    d, s = when(doc_created), when(sess.get("date") or sess.get("createdAt"))
    return bool(d and s and d < s - EARLY)


def _doc_keys(doc: dict) -> set:
    return {k for k in (km_key(c) for c in (doc.get("codes") or [])) if k}


def _match(sess: dict, doc: dict, doc_id_field: str, sess_id_field: str, sess_keys: set | _NKeys,
           common: dict | None = None) -> str:
    """Относится ли документ к этому отчёту. Возвращает способ связи или "".

    Способы — по убыванию надёжности; возвращается первый сработавший.
    """
    # 1. Документ помечен отчётом, из которого отправлялся.
    if doc.get("val_session_id") and str(doc["val_session_id"]) == str(sess.get("id", "")):
        return "session"
    # 2. Идентификатор, записанный в отчёте при отправке.
    saved = str(sess.get(sess_id_field) or "")
    if saved and str(doc.get(doc_id_field) or "") == saved:
        return "id"
    # 3. Та же выгрузка/задание — документ отправлен напрямую, минуя отчёт.
    if sess.get("dlId") and doc.get("dl_id") and str(doc["dl_id"]) == str(sess["dlId"]):
        return "download"
    if sess.get("task_id") and doc.get("task_id") and str(doc["task_id"]) == str(sess["task_id"]):
        return "task"
    # 4. Состав: пересечение по КМ (не по GTIN). Требуем совпадения большинства
    #    кодов отчёта — единичные случайные пересечения не дают ложной связи.
    if sess_keys:
        n = _common(doc, sess_keys, common)
        if n and n * 2 >= len(sess_keys) and not predates(doc.get("createdAt"), sess):
            return "codes"
    return ""


def _common(doc: dict, sess_keys: set | _NKeys, common: dict | None) -> int:
    """Общих кодов отчёта и документа: готовое число из индекса кодов
    (val_codes.common_with_docs) или пересечение по составу документа."""
    if common is not None or not isinstance(sess_keys, set):
        return int((common or {}).get(doc.get("_rid"), 0))
    return len(sess_keys & _doc_keys(doc))


def _pick(sess: dict, kind: str, doc_id_field: str, sess_id_field: str, sess_keys: set | None = None) -> dict | None:
    """Самый свежий документ, относящийся к отчёту, или None.

    Свежий — чтобы после повторной отправки показывался её результат.
    Кандидаты выбираются по индексам (hist_store.find_candidates), без перебора истории.
    """
    if sess_keys is None:
        sess_keys = _session_keys(sess)
    candidates = hist_store.find_candidates(kind, **_req(sess, sess_id_field, sess_keys))
    return _pick_from(sess, candidates, doc_id_field, sess_id_field, sess_keys)


def _req(sess: dict, sess_id_field: str, sess_keys: set) -> dict:
    """Связи отчёта, по которым ищутся документы (hist_store.find_candidates)."""
    return {"session_id": str(sess.get("id") or ""),
            "saved_doc_id": str(sess.get(sess_id_field) or ""),
            "dl_id": str(sess.get("dlId") or ""),
            "task_id": str(sess.get("task_id") or ""),
            "km_keys": sorted(sess_keys)}


def _pick_from(sess: dict, candidates: list, doc_id_field: str, sess_id_field: str,
               sess_keys: set | _NKeys, common: dict | None = None) -> dict | None:
    best = None
    best_at = ""
    best_how = ""
    for doc in candidates:
        how = _match(sess, doc, doc_id_field, sess_id_field, sess_keys, common)
        if not how:
            continue
        at = str(doc.get("createdAt") or "")
        if best is None or at > best_at:
            best, best_at, best_how = doc, at, how
    if best is None:
        return None
    return {
        "id": best.get(doc_id_field) or "",
        "status": best.get("status") or "",
        "createdAt": best.get("createdAt") or "",
        "count": best.get("count") or 0,
        "matchedBy": best_how,
        # Сколько кодов отчёта нашлось в документе — для проверки связи по составу.
        "matchedCodes": _common(best, sess_keys, common) if sess_keys else 0,
        "totalCodes": len(sess_keys),
        # Число связанных документов: >1 обычно означает повторную отправку.
        "attempts": sum(1 for d in candidates
                        if _match(sess, d, doc_id_field, sess_id_field, sess_keys, common)),
    }


# Кэш найденных документов: {id отчёта: (версия истории, отпечаток отчёта, ответ)}.
# Пересчёт — только если изменилась история документов (hist_store.version)
# или сам отчёт (состав, сохранённые id, выгрузка). Иначе список отчётов
# валидации на тысячах записей собирался бы заново на каждый запрос.
_cache: dict = {}
_cache_lock = threading.Lock()


_NO_REPORT: list = []   # один объект: у отчёта без состава отпечаток не меняется


def _sess_sig(sess: dict) -> tuple:
    rep = sess.get("report") or _NO_REPORT
    first = rep[0] if rep else {}
    last = rep[-1] if rep else {}
    return (id(rep), len(rep),
            str(first.get("scanned") or first.get("code") or ""),
            str(last.get("scanned") or last.get("code") or ""),
            str(sess.get("valReportId") or ""), str(sess.get("valCircId") or ""),
            str(sess.get("dlId") or ""), str(sess.get("task_id") or ""))


def _compute(sess: dict) -> dict:
    keys = _session_keys(sess)
    return {
        "reportDoc": _pick(sess, "util", "reportId", "valReportId", keys),
        "circDoc": _pick(sess, "circ", "docId", "valCircId", keys),
    }


# Версия истории, на которой проверен весь кэш: записи с этой версией верны.
# Новый документ касается единиц отчётов (свой id, выгрузка, задание, коды) —
# остальным записям версия просто сдвигается, без пересчёта.
_valid_ver = [0]
_advance_lock = threading.Lock()
_ID_FIELDS = {"util": ("reportId", "valReportId", "reportDoc"), "circ": ("docId", "valCircId", "circDoc")}


def _affected(changes: list) -> set | None:
    """id отчётов, связи которых могли измениться из-за этих документов;
    None — не определить (тогда пересчитать всех)."""
    if not val_codes.ready():
        return None
    out: set = set()
    for kind, rid in changes:
        meta = _ID_FIELDS.get(kind)
        if not meta:
            return None
        row = hist_store.light_rows(kind, [rid]).get(rid)
        if row is None:
            return None
        doc_id = str(row.get(meta[0]) or "")
        out |= val_codes.sessions_by_keys(hist_store.keys_of_row(kind, rid))
        for s in list(state.val_sessions):
            sid = str(s.get("id") or "")
            if ((row["val_session_id"] and row["val_session_id"] == sid)
                    or (row["dl_id"] and str(s.get("dlId") or "") == row["dl_id"])
                    or (row["task_id"] and str(s.get("task_id") or "") == row["task_id"])
                    or (doc_id and str(s.get(meta[1]) or "") == doc_id)):
                out.add(sid)
        if doc_id:     # отчёты, уже связанные с этим документом (повторная запись)
            with _cache_lock:
                for sid, (_v, _sig, res) in _cache.items():
                    d = res.get(meta[2])
                    if d and str(d.get("id") or "") == doc_id:
                        out.add(sid)
    return out


def _advance() -> None:
    """Сдвинуть кэш на текущую версию истории: пересчёт — только задетым."""
    ver = hist_store.version()
    if _valid_ver[0] == ver:
        return
    with _advance_lock:
        base = _valid_ver[0]
        if base == ver:
            return
        changes = hist_store.changes_since(base) if base else None
        hit = _affected(changes) if changes else None
        if hit is not None:
            with _cache_lock:
                for sid, (v, sig, res) in list(_cache.items()):
                    if v == base and sid not in hit:
                        _cache[sid] = (ver, sig, res)
        _valid_ver[0] = ver


def docs_for_session(sess: dict) -> dict:
    """{'reportDoc': …, 'circDoc': …} — актуальные документы отчёта."""
    sid = str(sess.get("id") or "")
    if not sid:
        return _compute(sess)
    _advance()
    ver, sig = hist_store.version(), _sess_sig(sess)
    with _cache_lock:
        hit = _cache.get(sid)
    if hit and hit[0] == ver and hit[1] == sig:
        return {k: (dict(v) if v else v) for k, v in hit[2].items()}
    res = _compute(sess)
    with _cache_lock:
        _cache[sid] = (ver, sig, res)
        if len(_cache) > 20000:          # отчёты удаляются — не копим лишнее
            for k in list(_cache)[:5000]:
                _cache.pop(k, None)
    return {k: (dict(v) if v else v) for k, v in res.items()}


_prefetch_lock = threading.Lock()


def prefetch(sessions: list) -> None:
    """Заполнить кэш для отчётов, у которых он устарел, — пачкой
    (hist_store.find_candidates_bulk). Список отчётов валидации после смены
    истории документов пересчитывается за несколько запросов, а не за тысячи.

    По одному расчёту за раз: одновременные запросы списка ждут первый и
    берут готовое из кэша, а не считают то же самое каждый."""
    with _prefetch_lock:
        _prefetch(sessions)


def _prefetch(sessions: list) -> None:
    _advance()
    ver = hist_store.version()
    todo = []
    with _cache_lock:
        for s in sessions:
            sid = str(s.get("id") or "")
            if not sid:
                continue
            hit = _cache.get(sid)
            if not (hit and hit[0] == ver and hit[1] == _sess_sig(s)):
                todo.append(s)
    if len(todo) < 5:          # единицы — обычным путём
        return
    if val_codes.ready():
        _prefetch_indexed(todo, ver, len(todo) * 2 > len(sessions))
        return
    keys = [_session_keys(s) for s in todo]
    util = hist_store.find_candidates_bulk("util", [_req(s, "valReportId", k) for s, k in zip(todo, keys)])
    circ = hist_store.find_candidates_bulk("circ", [_req(s, "valCircId", k) for s, k in zip(todo, keys)])
    done = {}
    for s, k, u, c in zip(todo, keys, util, circ):
        done[str(s.get("id"))] = (ver, _sess_sig(s), {
            "reportDoc": _pick_from(s, u, "reportId", "valReportId", k),
            "circDoc": _pick_from(s, c, "docId", "valCircId", k),
        })
    with _cache_lock:
        _cache.update(done)


def _prefetch_indexed(todo: list, ver: int, most: bool) -> None:
    """Связи пачкой по индексу кодов: состав — одним соединением val_codes ×
    doc_history_codes в базе (сразу число общих кодов), поля — по колонкам
    doc_history; сами документы с кодами не загружаются. most — пересчитываются
    почти все отчёты: соединение по всем без списка id."""
    ids = [str(s.get("id")) for s in todo]
    n_keys = val_codes.counts(ids)      # число кодов отчёта — из индекса, без разбора отчётов
    done = {}
    res: dict = {str(s.get("id")): {} for s in todo}
    for kind, idf, sf, out_key in (("util", "reportId", "valReportId", "reportDoc"),
                                   ("circ", "docId", "valCircId", "circDoc")):
        reqs = [_req(s, sf, set()) for s in todo]
        links = hist_store.link_rows_bulk(kind, reqs)
        common = val_codes.common_with_docs(kind, None if most else ids)
        need = set()
        for sid, ln in zip(ids, links):
            need.update(ln)
            need.update(common.get(sid, {}))
        rows = hist_store.light_rows(kind, need)
        for s, sid, ln in zip(todo, ids, links):
            cm = common.get(sid, {})
            cands = [rows[r] for r in (ln | set(cm)) if r in rows]
            res[sid][out_key] = _pick_from(s, cands, idf, sf, _NKeys(n_keys.get(sid, 0)), cm) if cands else None
    for s, sid in zip(todo, ids):
        done[sid] = (ver, _sess_sig(s), res[sid])
    with _cache_lock:
        _cache.update(done)


_KIND_KEY = {"util": "reportDoc", "circ": "circDoc"}


def _patch_status(kind: str, doc_id: str, status: str) -> None:
    """Статус документа сменился — поправить его в кэше, связи те же."""
    key = _KIND_KEY.get(kind)
    if not key or not doc_id:
        return
    with _cache_lock:
        for ver, sig, res in _cache.values():
            d = res.get(key)
            if d and str(d.get("id") or "") == doc_id:
                d["status"] = status


hist_store.on_status(_patch_status)


def forget(sess_id) -> None:
    """Сбросить кэш отчёта (пересохранён или удалён)."""
    with _cache_lock:
        _cache.pop(str(sess_id or ""), None)


# ── Фоновое обновление статусов ──
_REFRESH_EVERY_SEC = 90
_MAX_PER_PASS = 5             # документов за один проход
_MAX_AGE_DAYS = 7             # документы старше уже не «висят», а потеряны
_last_refresh = 0.0
_lock = threading.Lock()


def _refresh_pass() -> None:
    """Один проход: подтянуть статусы у незавершённых документов.

    Статус в историю сохраняют сами проверки (suz_report_status/check_circ_status).
    """
    # Локальный импорт: suz_reports импортирует этот модуль (цикл).
    from app.routers import suz_reports as sr

    try:
        for d in hist_store.pending("util", FINAL_UTIL_STATUSES, _MAX_AGE_DAYS, _MAX_PER_PASS):
            sr.suz_report_status(d["reportId"])
    except Exception as e:  # noqa: BLE001
        # Вспомогательная работа: сбой не должен ломать запрос.
        log.warning("Не удалось обновить статусы нанесения: %s", e)
    try:
        for d in hist_store.pending("circ", FINAL_DOC_STATUSES, _MAX_AGE_DAYS, _MAX_PER_PASS):
            sr.check_circ_status(d["docId"], d.get("productGroup") or "meat")
    except Exception as e:  # noqa: BLE001
        log.warning("Не удалось обновить статусы ввода в оборот: %s", e)


def refresh_async() -> None:
    """Запустить обновление в фоне, не чаще _REFRESH_EVERY_SEC.

    Отдельный поток: ответ на запрос не должен ждать ГИС МТ.
    """
    global _last_refresh
    if not state.suz_config.get("clientToken") and not state.suz_config.get("trueApiToken"):
        return                       # интеграция не настроена
    with _lock:
        now = time.monotonic()
        if now - _last_refresh < _REFRESH_EVERY_SEC:
            return
        _last_refresh = now
    if CLUSTER:
        # Несколько процессов: проход общий — не чаще раза в _REFRESH_EVERY_SEC на всех.
        if time.time() - float(eph_get("doc_refresh_at", 0) or 0) < _REFRESH_EVERY_SEC:
            return
        eph_set("doc_refresh_at", time.time())
    threading.Thread(target=_refresh_pass, daemon=True).start()
