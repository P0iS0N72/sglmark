"""Очередь ввода в оборот: документ ждёт, пока ГИС МТ примет отчёт о нанесении.

Ввести в оборот можно только нанесённые коды, а отчёт о нанесении ГИС МТ
обрабатывает от секунд до десятков минут. При пакетной отправке браузер
подписывает документ ввода в оборот сразу (подпись — только в браузере,
КриптоПро) и ставит его сюда вместе с номером отчёта о нанесении. Сервер
(процесс-ведущий, cluster.is_leader) раз в CHECK_EVERY_SEC секунд спрашивает
статус отчёта и, как только он SUCCESS, отправляет документ сам — окно
браузера можно закрыть.

Своя таблица circ_queue (а не kv): записи правят разные процессы, и читать
их нужно из базы, а не из кэша процесса.
"""
from __future__ import annotations

import threading
import time
import uuid
from datetime import datetime, timedelta

from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import TZ
from app.core.db import cluster_lock, db_read, pg_engine, write_lock
from app.core.fastjson import dumps as _dumps, loads as _loads
from app.core.logging_setup import get_logger

log = get_logger("sglmark.circ_queue")

CHECK_EVERY_SEC = 20          # как часто спрашивать статус отчёта о нанесении
WAIT_HOURS = 24               # дольше не ждём — отправлять вручную
KEEP_DAYS = 3                 # завершённые записи (для окна отправки)
_UTIL_BAD = {"REJECTED", "FAILED", "PARTIALLY"}

_schema_ready = False
# Отправка — одна на все процессы: документ не уйдёт дважды. Не write_lock:
# отправка ждёт ответа ГИС МТ и не должна держать замок записи.
_send_lock = cluster_lock("circ_queue_send")


def _now() -> datetime:
    return datetime.now(TZ)


def _ensure() -> None:
    global _schema_ready
    if _schema_ready:
        return
    # noinspection PyTypeChecker
    with write_lock("circq"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS circ_queue (
                id         TEXT PRIMARY KEY,
                util_id    TEXT NOT NULL DEFAULT '',
                state      TEXT NOT NULL DEFAULT 'wait',
                created_at TEXT NOT NULL DEFAULT '',
                data       TEXT NOT NULL DEFAULT '{}'
            )
        """))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_circq_state ON circ_queue (state)"))
    _schema_ready = True


def _put(rec: dict) -> None:
    # noinspection PyTypeChecker
    with write_lock("circq"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            INSERT INTO circ_queue (id, util_id, state, created_at, data)
            VALUES (:id, :u, :s, :c, :d)
            ON CONFLICT (id) DO UPDATE SET util_id = :u, state = :s, data = :d
        """), {"id": rec["id"], "u": rec.get("utilId", ""), "s": rec.get("state", "wait"),
               "c": rec.get("createdAt", ""), "d": _dumps(rec)})


def _rows(where: str = "", params: dict | None = None) -> list:
    _ensure()
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql("SELECT data FROM circ_queue" + (" WHERE " + where if where else "")
                                 + " ORDER BY created_at"), params or {}).fetchall()
    out = []
    for (d,) in rows:
        try:
            out.append(_loads(d))
        except (TypeError, ValueError):
            continue
    return out


def _light(rec: dict) -> dict:
    return {k: v for k, v in rec.items() if k != "body"}


def enqueue(util_id: str, body: dict, meta: dict) -> dict:
    """Поставить подписанный документ ввода в оборот в ожидание нанесения."""
    _ensure()
    rec = {
        "id": str(uuid.uuid4()), "utilId": str(util_id or ""), "state": "wait",
        "createdAt": _now().isoformat(), "body": body,
        "valSessionId": str(meta.get("valSessionId") or body.get("val_session_id") or ""),
        "name": str(meta.get("name") or ""), "user_login": str(body.get("user_login") or ""),
        "error": "", "docId": "", "utilStatus": "", "checkedAt": "",
    }
    _put(rec)
    log.info("[CIRCQ] в очереди: %s (нанесение %s)", rec["name"] or rec["valSessionId"], util_id)
    return _light(rec)


def list_items(val_ids: list | None = None) -> list:
    rows = _rows()
    if val_ids:
        want = {str(x) for x in val_ids}
        rows = [r for r in rows if r.get("valSessionId") in want]
    return [_light(r) for r in rows]


def cancel(qid: str) -> bool:
    """Снять документ из очереди (только ещё не отправленный)."""
    for rec in _rows("id = :i", {"i": str(qid)}):
        if rec.get("state") == "wait":
            rec["state"], rec["error"] = "cancelled", "Отменено"
            _put(rec)
            return True
    return False


def _finish(rec: dict, state: str, error: str = "", doc_id: str = "") -> None:
    rec["state"], rec["error"], rec["docId"] = state, error, doc_id
    rec["doneAt"] = _now().isoformat()
    _put(rec)


def _send(rec: dict) -> None:
    from app.routers import suz_reports as sr
    res = sr.suz_circ_report(dict(rec.get("body") or {}))
    if res.get("ok"):
        doc_id = str(res.get("docId") or "")
        _finish(rec, "sent", doc_id=doc_id)
        log.info("[CIRCQ] ввод в оборот отправлен: %s → %s", rec.get("name") or rec.get("valSessionId"), doc_id)
        sid = rec.get("valSessionId")
        if sid:
            try:
                from app.routers import val_sessions
                val_sessions.mark_val_session_sent(sid, {"field": "sentToCirc", "idField": "valCircId",
                                                         "idValue": doc_id})
            except (SQLAlchemyError, KeyError, TypeError, ValueError) as e:
                log.warning("[CIRCQ] отметка в отчёте валидации не сохранена: %s", e)
        return
    _finish(rec, "error", error=str(res.get("error") or "Документ не принят"))
    log.warning("[CIRCQ] ввод в оборот не отправлен (%s): %s", rec.get("name"), rec["error"])


def _hist_util_status(uid: str) -> str:
    """Статус отчёта о нанесении из истории (его обновляют и опросы из браузера) —
    запасной путь, если СУЗ сейчас не ответил этому процессу."""
    try:
        from app.core import hist_store
        rows = hist_store.find_candidates("util", saved_doc_id=uid)
    except (SQLAlchemyError, TypeError, ValueError):
        return ""
    return str((rows[0] if rows else {}).get("status") or "")


def process_once(val_ids: list | None = None) -> int:
    """Один проход по очереди (val_ids — только эти отчёты валидации).
    Возвращает, сколько документов отправлено."""
    from app.routers import suz_reports as sr
    sent = 0
    now = _now()
    want = {str(x) for x in val_ids} if val_ids else None
    for rec in _rows("state = 'wait'"):
        if want is not None and rec.get("valSessionId") not in want:
            continue
        try:
            created = datetime.fromisoformat(rec.get("createdAt") or now.isoformat())
        except ValueError:
            created = now
        st = ""
        uid = rec.get("utilId") or ""
        rec["checkError"] = ""
        if uid:
            try:
                r = sr.suz_report_status(uid)
                if isinstance(r, dict):
                    st = str(r.get("status") or "")
                else:
                    # JSONResponse с ошибкой СУЗ (часто — истёк токен)
                    try:
                        body = _loads(bytes(r.body))
                    except (TypeError, ValueError, AttributeError):
                        body = {}
                    rec["checkError"] = str(body.get("error") or "СУЗ не ответил")[:300]
            except Exception as e:  # noqa: BLE001 — сеть/СУЗ: попробуем в следующий проход
                rec["checkError"] = str(e)[:300]
                log.warning("[CIRCQ] статус нанесения %s не получен: %s", uid, e)
            if not st:
                # СУЗ не ответил (часто — токен этого процесса устарел): статус из истории
                st = _hist_util_status(uid)
                if st == "SUCCESS":
                    rec["checkError"] = ""
        else:
            st = "SUCCESS"
        rec["utilStatus"], rec["checkedAt"] = st, now.isoformat()
        if st == "SUCCESS":
            with _send_lock:
                # Другой процесс мог успеть раньше — перечитать состояние.
                cur = _rows("id = :i", {"i": rec["id"]})
                if not cur or cur[0].get("state") != "wait":
                    continue
                _send(rec)
            sent += rec.get("state") == "sent"
        elif st in _UTIL_BAD:
            _finish(rec, "error", error=f"Отчёт о нанесении не принят ГИС МТ ({st}) — ввод в оборот не отправлен")
        elif now - created > timedelta(hours=WAIT_HOURS):
            _finish(rec, "error", error="ГИС МТ не подтвердила нанесение за сутки — отправьте ввод в оборот вручную")
        else:
            _put(rec)
    return sent


def prune() -> None:
    edge = (_now() - timedelta(days=KEEP_DAYS)).isoformat()
    # noinspection PyTypeChecker
    with write_lock("circq"), pg_engine.begin() as conn:
        conn.execute(_sql("DELETE FROM circ_queue WHERE state <> 'wait' AND created_at < :e"), {"e": edge})


def start() -> None:
    """Фоновый проход по очереди — только в процессе-ведущем."""
    def loop() -> None:
        from app.core.cluster import is_leader
        time.sleep(15)
        n = 0
        while True:
            try:
                if is_leader():
                    _ensure()
                    if _rows("state = 'wait'"):
                        process_once()
                    n += 1
                    if n % 180 == 0:
                        prune()
            except Exception as e:  # noqa: BLE001 — поток не должен падать
                log.warning("[CIRCQ] проход очереди не удался: %s", e)
            time.sleep(CHECK_EVERY_SEC)

    threading.Thread(target=loop, daemon=True, name="circ-queue").start()
