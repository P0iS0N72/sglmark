"""Отправка задания печати на принтер по сети: raw-сокет (порт 9100, JetDirect),
напрямую по IP:порту, без драйвера и спулера Windows.

Для поточной одиночной печати («Взвешивание и печать» — keep_alive=True) сокет
удерживается открытым до 20 секунд простоя, убирая задержку TCP-рукопожатия на
каждой упаковке, а после паузы или при старте пакетной печати закрывается сам.
"""
from __future__ import annotations
import socket
import threading
import time


_KEEPALIVE_IDLE_S = 20.0
_ka_guard = threading.Lock()
# (ip, port) -> {"lock": Lock, "sock": socket|None, "timer": Timer|None}
_ka_pool: dict[tuple[str, int], dict] = {}


def _ka_entry(key: tuple[str, int]) -> dict:
    with _ka_guard:
        ent = _ka_pool.get(key)
        if ent is None:
            ent = {"lock": threading.Lock(), "sock": None, "timer": None}
            _ka_pool[key] = ent
        return ent


def _ka_close_locked(ent: dict) -> None:
    t = ent.get("timer")
    if t is not None:
        t.cancel()
        ent["timer"] = None
    s = ent.get("sock")
    if s is not None:
        try:
            s.close()
        except OSError:
            pass
        ent["sock"] = None


def _ka_schedule_close(ent: dict) -> None:
    def _expire() -> None:
        with ent["lock"]:
            _ka_close_locked(ent)

    t = ent.get("timer")
    if t is not None:
        t.cancel()
    timer = threading.Timer(_KEEPALIVE_IDLE_S, _expire)
    timer.daemon = True
    timer.start()
    ent["timer"] = timer


def _ka_drop(ip: str, port: int) -> None:
    """Освобождает keep-alive сокет перед обычным пакетным заданием на тот же принтер."""
    key = (ip, int(port))
    with _ka_guard:
        ent = _ka_pool.get(key)
    if ent is None:
        return
    with ent["lock"]:
        _ka_close_locked(ent)


def _open_tcp(ip: str, port: int, timeout: float) -> socket.socket:
    sock = socket.create_connection((ip, int(port)), timeout=timeout)
    try:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    except OSError:
        pass
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    except OSError:
        pass
    return sock


def _send_keepalive_payload(ip: str, port: int, payload: bytes, timeout: float) -> dict:
    """Отправляет одиночную этикетку по переиспользуемому TCP-сокету с 1 авторетраем."""
    key = (ip, int(port))
    ent = _ka_entry(key)
    with ent["lock"]:
        reused = ent["sock"] is not None
        for attempt in range(2):
            sock = ent["sock"]
            try:
                if sock is None:
                    sock = _open_tcp(ip, port, timeout)
                    ent["sock"] = sock
                else:
                    sock.settimeout(timeout)
                sock.sendall(payload)
                _ka_schedule_close(ent)
                return {"ok": True, "bytes": len(payload)}
            except (OSError, socket.timeout) as e:
                _ka_close_locked(ent)
                # Если упало на переиспользованном сокете — один раз прозрачно переподключаемся.
                if attempt == 0 and reused:
                    reused = False
                    continue
                return {"ok": False, "error": f"Нет соединения с принтером {ip}:{port} — {e}"}
    return {"ok": False, "error": f"Нет соединения с принтером {ip}:{port}"}


def send_raw_parts(ip: str, port: int, parts: list, timeout: float = 8.0, delay_s: float = 0.0,
                   keep_alive: bool = False) -> dict:
    """Отправляет задание, заданное списком частей (bytes или str).

    delay_s — пауза между частями (по умолчанию 0: на больших партиях паузы
    стоят минут). Без пауз всё уходит одним sendall."""
    chunks = [p if isinstance(p, (bytes, bytearray)) else str(p).encode("ascii", errors="replace") for p in parts]
    if keep_alive and not delay_s:
        return _send_keepalive_payload(ip, port, b"".join(chunks), timeout)
    _ka_drop(ip, port)
    try:
        with _open_tcp(ip, port, timeout) as sock:
            if not delay_s:
                sock.sendall(b"".join(chunks))
            else:
                for chunk in chunks:
                    sock.sendall(chunk)
                    time.sleep(delay_s)
        return {"ok": True}
    except (OSError, socket.timeout) as e:
        return {"ok": False, "error": f"Нет соединения с принтером {ip}:{port} — {e}"}


def send_raw_stream(ip: str, port: int, parts_iter, timeout: float = 60.0,
                    buffer_bytes: int = 64 * 1024, first_flush_s: float = 0.015,
                    keep_alive: bool = False) -> dict:
    """Потоково отправляет задание, генерируемое на ходу (tspl.iter_tspl_parts):
    печать начинается сразу, не дожидаясь построения всей партии.

    При keep_alive=True (одиночная этикетка при взвешивании) задание собирается
    и уходит по уже открытому сокету без паузы на TCP-рукопожатие.
    """
    if keep_alive:
        buf = bytearray()
        for p in parts_iter:
            buf += p if isinstance(p, (bytes, bytearray)) else str(p).encode("ascii", errors="replace")
        return _send_keepalive_payload(ip, port, bytes(buf), min(timeout, 12.0))

    _ka_drop(ip, port)
    sent = 0
    try:
        with _open_tcp(ip, port, timeout) as sock:
            buf = bytearray()
            last_flush = time.monotonic()
            for p in parts_iter:
                is_first_end = (sent == 0 and isinstance(p, str) and p.startswith("PRINT"))
                buf += p if isinstance(p, (bytes, bytearray)) else str(p).encode("ascii", errors="replace")
                if is_first_end or len(buf) >= buffer_bytes or (buf and time.monotonic() - last_flush >= first_flush_s):
                    sock.sendall(buf)
                    sent += len(buf)
                    buf = bytearray()
                    last_flush = time.monotonic()
            if buf:
                sock.sendall(buf)
                sent += len(buf)
        return {"ok": True, "bytes": sent}
    except (OSError, socket.timeout) as e:
        return {"ok": False, "error": f"Нет соединения с принтером {ip}:{port} — {e}"}


def test_connection(ip: str, port: int, timeout: float = 4.0) -> bool:
    try:
        with socket.create_connection((ip, int(port)), timeout=timeout):
            return True
    except (OSError, socket.timeout):
        return False
