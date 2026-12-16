"""Несколько рабочих процессов на одной базе PostgreSQL.

Каждый процесс держит в памяти часть данных (пользователи, каталог, отчёты
валидации, выгрузки, заказы…). Чтобы процессы видели изменения друг друга:

* каждая запись отмечается в sync_log (app/core/db.py, log_change) в той же
  транзакции и будит остальных через NOTIFY sgl_sync;
* фоновый поток-слушатель перечитывает изменённые строки и правит данные в
  памяти под теми же замками, под которыми их меняют обработчики запросов;
* замки областей и состояния (ClusterLock) при входе сверяют свои ключи с
  базой — внутри замка данные всегда свежие.

Фоновые задачи (обслуживание БД, резервные копии, синхронизации с ГИС МТ и
«Меркурием») выполняет только ведущий процесс — тот, что держит замок
лидера. Сообщения WebSocket процессу, у которого нет нужного сокета,
пересылаются через NOTIFY sgl_ws.

Без CLUSTER (один процесс) модуль ничего не делает.
"""
from __future__ import annotations

import asyncio
import threading
import time

from typing import Callable

from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core import db
from app.core.fastjson import dumps as _dumps, loads as _loads
from app.core.logging_setup import get_logger

log = get_logger("sglmark.cluster")

_binds: dict[str, tuple[str, Callable, tuple]] = {}   # key -> (вид, getter/setter, замки)
_callbacks: dict[str, list[Callable]] = {}            # key -> [fn(ids|None)]
_full_reload = []          # функции полной перезагрузки (восстановление копии)
_applied: dict = {}        # key -> последний применённый seq
_seen = [db.START_SEQ]     # общий порог для опроса sync_log
_known_top = [db.START_SEQ]  # наибольший чужой seq, полученный по NOTIFY или из БД
_listener_alive = [False]
_last_sync_check = [0.0]
_CATCHUP_TTL = 0.35        # страховочный интервал для GET при живом LISTEN sgl_sync
_IDLE_POLL_SEC = 15.0      # редкий страховочный опрос при тишине в канале NOTIFY
_poll_lock = threading.Lock()
_catchup_lock = threading.Lock()
_leader = [not db.CLUSTER]
_started = [False]


def is_leader() -> bool:
    """Этот процесс выполняет фоновые задачи (один на все процессы)."""
    return _leader[0]


def bind_list(key: str, getter, locks: tuple = ()) -> None:
    """Список в памяти (state.val_sessions…) правится на месте при изменениях из
    других процессов; locks — замки, под которыми его меняют обработчики."""
    _binds[key] = ("list", getter, tuple(locks))


def bind_value(key: str, setter, locks: tuple = ()) -> None:
    """Значение в памяти (state.users_db…) заменяется новым: setter(значение)."""
    _binds[key] = ("value", setter, tuple(locks))


def on_change(key: str, fn) -> None:
    """fn(ids|None) — после изменения key в другом процессе."""
    _callbacks.setdefault(key, []).append(fn)


def on_full_reload(fn) -> None:
    _full_reload.append(fn)


def _locks_of(key: str) -> list:
    bound = _binds.get(key)
    out = [lk.local for lk in (bound[2] if bound else ())]
    wl = db.write_lock("kv:" + key)
    out.append(wl.local)
    return out


def _take(locks: list, blocking: bool, timeout: float = 5.0) -> list:
    got = []
    for lk in locks:
        ok = lk.acquire(timeout=timeout) if blocking else lk.acquire(blocking=False)
        if not ok:
            for g in reversed(got):
                g.release()
            return []
        got.append(lk)
    return got


def _entries(key: str, after: int) -> list:
    with db.db_read() as conn:
        return conn.execute(_sql("SELECT seq, ids, src FROM sync_log WHERE key = :k AND seq > :s ORDER BY seq"),
                            {"k": key, "s": after}).fetchall()


def _patch_list(key: str, getter, res) -> None:
    lst = getter()
    if lst is None:
        return
    if res[0] == "full":
        lst[:] = res[1]
        return
    _kind, changed, order = res
    ids = db.row_ids(lst)
    by = dict(zip(ids, lst))
    known = set(order)
    for rid, it in changed.items():
        if it is None:
            by.pop(rid, None)
        else:
            by[rid] = it
    new = []
    for rid in order:
        it = by.get(rid)
        if it is None:
            it = db.row_from_state(key, rid)
        if it is not None:
            new.append(it)
    # Элементы, которых ещё нет в базе (добавлены, но не сохранены), — в начало.
    fresh = [it for rid, it in zip(ids, lst) if rid not in known and rid not in changed]
    lst[:] = fresh + new


def _apply(key: str, blocking: bool, preloaded: list | None = None) -> bool:
    """Применить изменения key из других процессов. False — замки заняты."""
    after = _applied.get(key, db.START_SEQ)
    rows = [r for r in preloaded if r[0] > after] if preloaded is not None else _entries(key, after)
    if not rows:
        return True
    last = rows[-1][0]
    foreign = [r for r in rows if r[2] != db.WORKER_ID]
    if not foreign:
        _applied[key] = last
        return True
    if key == "*":
        for fn in _full_reload:
            fn()
        _applied[key] = last
        return True
    full = any(r[1] is None for r in foreign)
    ids = None if full else sorted({i for r in foreign for i in (r[1] or "").split("\n") if i})
    if key in db.ROW_KEYS and key not in _binds:
        # Список в памяти не держится (журнал операций…) — достаточно сбросить кэш.
        db.drop_rows_cache(key)
        for fn in _callbacks.get(key, ()):
            fn(ids)
        _applied[key] = last
        return True
    got = _take(_locks_of(key), blocking)
    if not got:
        return False
    try:
        # Повторно: пока ждали замки, могли прийти ещё изменения.
        rows = _entries(key, after)
        last = rows[-1][0] if rows else last
        foreign = [r for r in rows if r[2] != db.WORKER_ID]
        if foreign:
            full = any(r[1] is None for r in foreign)
            ids = None if full else sorted({i for r in foreign for i in (r[1] or "").split("\n") if i})
            res = db.refresh_key(key, ids)
            kind = _binds.get(key, (None,))[0]
            if res is not None and kind == "list" and res[0] in ("rows", "full"):
                _patch_list(key, _binds[key][1], res)
            elif res is not None and kind == "value" and res[0] == "value":
                _binds[key][1](res[1])
            for fn in _callbacks.get(key, ()):
                try:
                    fn(ids)
                except Exception as e:  # noqa: BLE001 — сбой подписчика не останавливает синхронизацию
                    log.warning("cluster: обработчик изменения %s: %s", key, e)
        _applied[key] = last
    finally:
        for g in reversed(got):
            g.release()
    return True


def sync_keys(keys) -> None:
    """Вызывается ClusterLock при входе: свежие данные по своим ключам.
    Чужие замки не ждём — не получилось сразу, применит слушатель."""
    for k in keys:
        try:
            _apply(k, blocking=False)
        except Exception as e:  # noqa: BLE001
            log.warning("cluster: сверка %s не выполнена: %s", k, e)


def poll() -> None:
    """Применить все изменения других процессов (поток-слушатель)."""
    if not _poll_lock.acquire(blocking=False):
        return
    try:
        with db.db_read() as conn:
            rows = conn.execute(_sql("SELECT seq, key, ids, src FROM sync_log WHERE seq > :s ORDER BY seq"),
                                {"s": _seen[0]}).fetchall()
        if not rows:
            _last_sync_check[0] = time.monotonic()
            return
        top = int(rows[-1][0])
        by_key: dict[str, list] = {}
        foreign_keys: set[str] = set()
        for seq_val, row_key, row_ids, row_src in rows:
            by_key.setdefault(row_key, []).append((int(seq_val), row_ids, row_src))
            if row_src != db.WORKER_ID:
                foreign_keys.add(row_key)
        if not foreign_keys:
            _seen[0] = max(_seen[0], top)
            _last_sync_check[0] = time.monotonic()
            return
        done = True
        keys = sorted(foreign_keys, key=lambda name: 0 if name == "*" else 1)
        for k in keys:
            try:
                done = _apply(k, blocking=True, preloaded=by_key[k]) and done
            except Exception as e:  # noqa: BLE001
                done = False
                log.warning("cluster: применение %s не выполнено: %s", k, e)
        if done:
            _seen[0] = max(_seen[0], top)
        _last_sync_check[0] = time.monotonic()
    finally:
        _poll_lock.release()


def needs_catch_up(force: bool = False) -> bool:
    """Быстрая проверка в памяти, нужно ли перед запросом сверять sync_log."""
    if not db.CLUSTER:
        return False
    if force or not _listener_alive[0] or _known_top[0] > _seen[0]:
        return True
    return (time.monotonic() - _last_sync_check[0]) >= _CATCHUP_TTL


def catch_up(force: bool = False) -> None:
    """Перед запросом: при наличии чужих изменений или по истечении TTL применить их
    (с коалесцингом параллельных вызовов через _catchup_lock)."""
    if not needs_catch_up(force):
        return
    try:
        with _catchup_lock:
            if not needs_catch_up(force):
                return
            if _known_top[0] > _seen[0]:
                if _poll_lock.acquire(timeout=3):
                    _poll_lock.release()
                if _known_top[0] > _seen[0]:
                    poll()
                return
            with db.db_read() as conn:
                top = int(conn.execute(
                    _sql("SELECT COALESCE(MAX(seq), 0) FROM sync_log WHERE seq > :s AND src <> :w"),
                    {"s": _seen[0], "w": db.WORKER_ID},
                ).scalar() or 0)
            if top > _seen[0]:
                _known_top[0] = max(_known_top[0], top)
                if _poll_lock.acquire(timeout=3):
                    _poll_lock.release()
                if top > _seen[0]:
                    poll()
            _last_sync_check[0] = time.monotonic()
    except Exception as e:  # noqa: BLE001 — запрос важнее: отдадим что есть
        log.warning("cluster: догоняющая синхронизация не выполнена: %s", e)


# ── WebSocket между процессами ──
_ws_deliver: list[Callable | None] = [None]   # fn(sid, msg): доставить локально


def set_ws_delivery(fn) -> None:
    _ws_deliver[0] = fn


_ws_exec = []


def ws_executor():
    if not _ws_exec:
        from concurrent.futures import ThreadPoolExecutor
        _ws_exec.append(ThreadPoolExecutor(max_workers=1, thread_name_prefix="ws-publish"))
    return _ws_exec[0]


def publish_ws(sid: str, msg: dict) -> None:
    """Сообщение сокету, открытому в другом процессе."""
    if not db.CLUSTER:
        return
    payload = _dumps({"sid": sid, "msg": msg})
    if len(payload.encode("utf-8")) > 7800:      # предел NOTIFY — 8000 байт
        msg = dict(msg)
        msg["msg"] = str(msg.get("msg", ""))[:2000]
        payload = _dumps({"sid": sid, "msg": msg})
    with db.lock_connection() as conn:
        conn.execute(_sql("SELECT pg_notify('sgl_ws', :p)"), {"p": payload})


# ── Слушатель и ведущий процесс ──

def _handle_ws(payload: str) -> None:
    try:
        d = _loads(payload)
        deliver = _ws_deliver[0]
        if deliver is not None:
            deliver(d.get("sid", ""), d.get("msg") or {})
    except (ValueError, TypeError, AttributeError):
        pass


def _handle_sync_notify(payload: str) -> bool:
    """Разбирает NOTIFY sgl_sync ('<seq>:<src>'). Свои уведомления пропускаются."""
    if payload and ":" in payload:
        seq_s, src = payload.split(":", 1)
        if seq_s.isdigit():
            if src == db.WORKER_ID:
                return False
            seq_val = int(seq_s)
            if seq_val > _known_top[0]:
                _known_top[0] = seq_val
            return True
    return True


def _listener() -> None:
    import psycopg
    url = db.pg_engine.url.set(drivername="postgresql").render_as_string(hide_password=False)
    while True:
        try:
            with psycopg.connect(url, autocommit=True) as conn:
                conn.execute("LISTEN sgl_sync")
                conn.execute("LISTEN sgl_ws")
                poll()
                _listener_alive[0] = True
                while True:
                    sync_due = False
                    timed_out = True
                    for n in conn.notifies(timeout=_IDLE_POLL_SEC, stop_after=1):
                        timed_out = False
                        if n.channel == "sgl_ws":
                            _handle_ws(n.payload)
                        elif _handle_sync_notify(n.payload):
                            sync_due = True
                    if sync_due:
                        # Пачка записей идёт подряд — собрать её и применить разом.
                        for n in conn.notifies(timeout=0.02):
                            if n.channel == "sgl_ws":
                                _handle_ws(n.payload)
                            else:
                                _handle_sync_notify(n.payload)
                    if sync_due or timed_out:
                        poll()   # и по редкому таймеру: уведомление могло потеряться при переподключении
        except Exception as e:  # noqa: BLE001 — переподключиться и продолжить
            _listener_alive[0] = False
            log.warning("cluster: слушатель изменений переподключается: %s", e)
            time.sleep(2)


def _leader_loop() -> None:
    conn = None
    key = db.adv_key("sglmark:leader")
    last_prune = 0.0
    while True:
        try:
            if conn is None:
                conn = db.lock_connection()
            if not _leader[0]:
                if conn.execute(_sql("SELECT pg_try_advisory_lock(:k)"), {"k": key}).scalar():
                    _leader[0] = True
                    log.info("cluster: этот процесс ведущий (фоновые задачи)")
            else:
                conn.execute(_sql("SELECT 1"))     # соединение живо — замок держится
                if time.time() - last_prune > 600:
                    last_prune = time.time()
                    with db.pg_engine.begin() as c:
                        c.execute(_sql("DELETE FROM sync_log WHERE at < now() - interval '1 day'"))
                    db.eph_prune()
        except Exception as e:  # noqa: BLE001 — соединение потеряно: лидерство снято сервером
            log.warning("cluster: замок ведущего потерян: %s", e)
            _leader[0] = False
            try:
                if conn is not None:
                    conn.invalidate()
            except SQLAlchemyError:
                pass
            conn = None
        time.sleep(5)


def start() -> None:
    """Запуск слушателя и выборов ведущего (из main.py, после загрузки данных)."""
    db.set_sync_hook(sync_keys)
    if not db.CLUSTER or _started[0]:
        return
    _started[0] = True
    threading.Thread(target=_listener, daemon=True, name="cluster-sync").start()
    threading.Thread(target=_leader_loop, daemon=True, name="cluster-leader").start()


def full_reload_everywhere() -> None:
    """После восстановления копии: остальные процессы перечитывают всё."""
    db.changed("*")


def ws_loop_runner(loop):
    """fn(sid, msg) для set_ws_delivery: отправить в цикле событий процесса."""
    def _deliver(sid, msg):
        from app.services.ws_manager import ws_mgr
        if ws_mgr.has(sid):
            asyncio.run_coroutine_threadsafe(ws_mgr.send_local(sid, msg), loop)
    return _deliver
