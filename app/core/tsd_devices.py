"""Устройства (ТСД и смартфоны с приложением SglMark): кто, на какой версии,
когда последний раз выходил на связь и сколько отчётов ещё не передал.

Приложение шлёт о себе заголовки в каждом запросе к /api/tsd/*:
  X-TSD-Id      — постоянный идентификатор установки;
  X-TSD-Device  — имя устройства (encodeURIComponent);
  X-TSD-Ver     — версия приложения;
  X-TSD-Model   — модель (производитель, модель, Android);
  X-TSD-Pending — отчётов ждут передачи; X-TSD-Open — не завершены.
Версии до 1.5.9 заголовков не шлют: такое устройство узнаётся по ключу и
адресу и помечается «старая версия».

Запись в таблицу — не чаще раза в 30 с на устройство (если ничего не
поменялось), чтобы опрос раз в минуту с каждого ТСД не нагружал базу.

Имя, заданное администратором в программе, лежит отдельно (tsd_device_names)
и главнее имени с устройства: приложение получает его в /api/tsd/bootstrap
(deviceName) и переименовывается само.
"""
from __future__ import annotations

import hashlib
import threading
import time
from datetime import datetime
from urllib.parse import unquote

from fastapi import Request
from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import TZ
from app.core.db import db_read, pg_engine, write_lock
from app.core.logging_setup import get_logger

log = get_logger("sglmark.tsd_devices")

_THROTTLE = 30.0
_seen: dict = {}              # id → (время записи, отпечаток полей)
_seen_lock = threading.Lock()

_COLS = ("id", "name", "login", "user_name", "role", "version", "model", "ip",
         "pending", "open", "last_seen", "first_seen", "last_sync")


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("tsd_devices"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS tsd_devices (
                id          TEXT PRIMARY KEY,
                name        TEXT NOT NULL DEFAULT '',
                login       TEXT NOT NULL DEFAULT '',
                user_name   TEXT NOT NULL DEFAULT '',
                role        TEXT NOT NULL DEFAULT '',
                version     TEXT NOT NULL DEFAULT '',
                model       TEXT NOT NULL DEFAULT '',
                ip          TEXT NOT NULL DEFAULT '',
                pending     INTEGER NOT NULL DEFAULT 0,
                open        INTEGER NOT NULL DEFAULT 0,
                last_seen   TEXT NOT NULL,
                first_seen  TEXT NOT NULL,
                last_sync   TEXT NOT NULL DEFAULT ''
            )
        """))
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS tsd_device_names (
                id    TEXT PRIMARY KEY,
                name  TEXT NOT NULL,
                at    TEXT NOT NULL
            )
        """))


_ensure_schema()


def _hdr(request: Request, name: str, limit: int = 120) -> str:
    v = request.headers.get(name) or ""
    try:
        v = unquote(v)
    except (TypeError, ValueError):
        pass
    return " ".join(v.split())[:limit]


def _int(v: str) -> int:
    try:
        return max(0, min(100000, int(v)))
    except (TypeError, ValueError):
        return 0


def client_ip(request: Request) -> str:
    fwd = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    return fwd or (request.client.host if request.client else "")


def touch(request: Request, user: dict, synced: bool = False, name: str = "") -> None:
    """Отметить выход устройства на связь (вызывается из /api/tsd/*); synced —
    устройство передало отчёты; name — имя из тела запроса (старые версии)."""
    try:
        ip = client_ip(request)
        dev_id = _hdr(request, "x-tsd-id", 64)
        if not dev_id:
            # старая версия приложения: своего идентификатора нет
            key = (request.headers.get("x-tsd-key") or "").strip()
            dev_id = "old-" + hashlib.sha1(f"{key}|{ip}".encode()).hexdigest()[:12]
        row = {
            "id": dev_id,
            "name": _hdr(request, "x-tsd-device") or " ".join(str(name or "").split())[:120],
            "login": user.get("login", ""), "user_name": user.get("name", "") or "",
            "role": user.get("role", ""),
            "version": _hdr(request, "x-tsd-ver", 20),
            "model": _hdr(request, "x-tsd-model", 120),
            "ip": ip,
            "pending": _int(request.headers.get("x-tsd-pending")),
            "open": _int(request.headers.get("x-tsd-open")),
        }
        sig = tuple(row[k] for k in ("name", "login", "version", "model", "ip", "pending", "open"))
        now = time.time()
        with _seen_lock:
            prev = _seen.get(dev_id)
            if not synced and prev and prev[1] == sig and now - prev[0] < _THROTTLE:
                return
            _seen[dev_id] = (now, sig)
        ts = datetime.now(TZ).isoformat(timespec="seconds")
        row.update(last_seen=ts, first_seen=ts, last_sync=ts if synced else "")
        # имя/модель пустые (старая версия) — прежние значения не затираем
        sql = f"""
            INSERT INTO tsd_devices ({", ".join(_COLS)})
            VALUES ({", ".join(":" + c for c in _COLS)})
            ON CONFLICT (id) DO UPDATE SET
                name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE tsd_devices.name END,
                login = EXCLUDED.login, user_name = EXCLUDED.user_name, role = EXCLUDED.role,
                version = EXCLUDED.version,
                model = CASE WHEN EXCLUDED.model <> '' THEN EXCLUDED.model ELSE tsd_devices.model END,
                ip = EXCLUDED.ip, pending = EXCLUDED.pending, open = EXCLUDED.open,
                last_seen = EXCLUDED.last_seen,
                last_sync = CASE WHEN EXCLUDED.last_sync <> '' THEN EXCLUDED.last_sync ELSE tsd_devices.last_sync END
        """
        # noinspection PyTypeChecker
        with write_lock("tsd_devices"), pg_engine.begin() as conn:
            conn.execute(_sql(sql), row)
    except (SQLAlchemyError, RuntimeError, ValueError) as e:
        log.warning("Устройство: отметка связи не записана: %s", e)


def all_rows() -> list:
    """Устройства, новые выходы на связь — первыми. name — имя от
    администратора, если задано; ownName — имя, с которым работает устройство."""
    cols = ", ".join("d." + c for c in _COLS)
    with db_read() as conn:
        rows = conn.execute(_sql(
            f"SELECT {cols}, n.name FROM tsd_devices d LEFT JOIN tsd_device_names n ON n.id = d.id "
            "ORDER BY d.last_seen DESC")).fetchall()
    out = []
    for r in rows:
        d = dict(zip(_COLS, r[:len(_COLS)]))
        d["ownName"] = d["name"]
        if r[-1]:
            d["name"] = r[-1]
        d["renamed"] = bool(r[-1])
        out.append(d)
    return out


def name_for(dev_id: str) -> str:
    """Имя от администратора для устройства (пусто — не задано)."""
    if not dev_id:
        return ""
    with db_read() as conn:
        v = conn.execute(_sql("SELECT name FROM tsd_device_names WHERE id = :i"), {"i": dev_id}).scalar()
    return v or ""


def applied(dev_id: str, name: str) -> None:
    """Устройство получило имя от администратора (ответ /bootstrap) — считаем
    его уже своим, не дожидаясь следующего запроса с новым заголовком."""
    # noinspection PyTypeChecker
    with write_lock("tsd_devices"), pg_engine.begin() as conn:
        conn.execute(_sql("UPDATE tsd_devices SET name = :n WHERE id = :i AND name <> :n"), {"i": dev_id, "n": name})


def rename(dev_id: str, name: str) -> str:
    """Задать имя устройству; пустое — вернуть имя, заданное на устройстве."""
    name = " ".join(str(name or "").split())[:60]
    # noinspection PyTypeChecker
    with write_lock("tsd_devices"), pg_engine.begin() as conn:
        if name:
            conn.execute(_sql(
                "INSERT INTO tsd_device_names (id, name, at) VALUES (:i, :n, :a) "
                "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, at = EXCLUDED.at"),
                {"i": dev_id, "n": name, "a": datetime.now(TZ).isoformat(timespec="seconds")})
        else:
            conn.execute(_sql("DELETE FROM tsd_device_names WHERE id = :i"), {"i": dev_id})
    return name


def delete(dev_id: str) -> bool:
    with _seen_lock:
        _seen.pop(dev_id, None)
    # noinspection PyTypeChecker
    with write_lock("tsd_devices"), pg_engine.begin() as conn:
        conn.execute(_sql("DELETE FROM tsd_device_names WHERE id = :i"), {"i": dev_id})
        return bool(conn.execute(_sql("DELETE FROM tsd_devices WHERE id = :i"), {"i": dev_id}).rowcount)
