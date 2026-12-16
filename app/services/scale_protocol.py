"""Низкоуровневый TCP-протокол весов МАССА-К (CRC16, кадрирование пакетов,
сессии) + вспомогательные функции для CSV-отчётов.

TCP — поток байтов: кадр выделяется из буфера сессии по заголовку и полю длины.
CRC проверяется мягко: crc16() и листинг руководства (п. 4.2) расходятся, и
какой вариант использует терминал, неизвестно — кадр принимается, если сошёлся
любой; иначе только предупреждение и счётчик crc_errors (строго — STRICT_CRC).
"""
from __future__ import annotations
import re
import socket
import struct

from app.core.config import (
    HEADER, CMD_SET_MODE, ACK_WORK_MODE,
)
from app.core.logging_setup import get_logger

log = get_logger("sglmark.scale")

# Максимальная длина тела (данные порциями ≤1024 б + служебные поля, с запасом).
# Больше — значит «заголовок» был случайным совпадением байт в данных.
_MAX_BODY = 2048

# Заголовок кадра байтовым литералом; сверка не даёт разойтись с конфигом.
_HEADER = b"\xF8\x55\xCE"
if _HEADER != HEADER:
    raise RuntimeError("Заголовок кадра в scale_protocol разошёлся с app/core/config.py")

# Отбрасывать ли кадр с несошедшейся CRC (см. описание модуля).
STRICT_CRC = False


class ScaleError(OSError):
    """Ошибка обмена с весами. Наследует OSError — ловится обычными обработчиками сбоя связи."""


class ScaleTimeout(ScaleError):
    """Весы не ответили за отведённое время."""


class ScaleClosed(ScaleError):
    """Весы закрыли соединение."""


def _build_crc16_table():
    t = []
    for i in range(256):
        crc, tmp = 0, i << 8
        for _ in range(8):
            if (tmp ^ crc) & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
            tmp = (tmp << 1) & 0xFFFF
        t.append(crc)
    return t


_CRC16 = _build_crc16_table()


def crc16(data: bytes) -> int:
    """CRC-CCITT в обычной форме — ею подписываются отправляемые команды."""
    crc = 0
    for b in data:
        crc = (_CRC16[((crc >> 8) ^ b) & 0xFF] ^ ((crc << 8) & 0xFF00)) & 0xFFFF
    return crc


def crc16_manual(data: bytes) -> int:
    """CRC по листингу руководства (п. 4.2): не совпадает с crc16().
    Нужен только для проверки принятых кадров."""
    crc = 0
    for b in data:
        acc, tmp = 0, ((crc >> 8) << 8) & 0xFFFF
        for _ in range(8):
            acc = ((acc << 1) ^ 0x1021) & 0xFFFF if (tmp ^ acc) & 0x8000 else (acc << 1) & 0xFFFF
            tmp = (tmp << 1) & 0xFFFF
        crc = (acc ^ ((crc << 8) & 0xFFFF) ^ (b & 0xFF)) & 0xFFFF
    return crc


def build_packet(cmd, payload=b''):
    body = bytearray([cmd]) + payload
    # noinspection PyTypeChecker
    return HEADER + struct.pack('<H', len(body)) + bytes(body) + struct.pack('<H', crc16(bytes(body)))


class ScaleSession:
    """Соединение с терминалом: отправка команд и приём ЦЕЛЫХ кадров.

    recv_packet() возвращает тело сообщения: код команды + параметры.
    """

    def __init__(self, sock: socket.socket):
        self._sock = sock
        self._buf = bytearray()
        self.crc_errors = 0

    @property
    def sock(self) -> socket.socket:
        """Сам сокет (диагностика, смена таймаута)."""
        return self._sock

    def send(self, cmd: int, payload: bytes = b"") -> None:
        # noinspection PyTypeChecker
        self._sock.sendall(build_packet(cmd, payload))

    def _take_frame(self) -> bytes | None:
        """Достаёт из буфера один целый кадр. None — нужно дочитать из сокета."""
        while True:
            i = self._buf.find(_HEADER)
            if i < 0:
                # Хвост оставляем: это может быть начало разорванного заголовка.
                keep = len(_HEADER) - 1
                if len(self._buf) > keep:
                    del self._buf[:len(self._buf) - keep]
                return None
            if i:
                del self._buf[:i]
            if len(self._buf) < 5:
                return None
            body_len = struct.unpack_from("<H", self._buf, 3)[0]
            if body_len == 0 or body_len > _MAX_BODY:
                del self._buf[:1]  # это не заголовок, ищем дальше
                continue
            total = 5 + body_len + 2
            if len(self._buf) < total:
                return None
            body = bytes(self._buf[5:5 + body_len])
            crc_got = struct.unpack_from("<H", self._buf, 5 + body_len)[0]
            if crc_got not in (crc16(body), crc16_manual(body)):
                # Не сошёлся ни один вариант; без STRICT_CRC кадр всё равно принимаем.
                self.crc_errors += 1
                log.warning("CRC не сошлась (команда 0x%02X, тело %d б)%s",
                            body[0], body_len, " — кадр отброшен" if STRICT_CRC else "")
                if STRICT_CRC:
                    del self._buf[:1]  # ресинхронизация со следующего байта
                    continue
            del self._buf[:total]
            return body

    def recv_packet(self, timeout: float | None = None) -> bytes:
        """Ждёт и возвращает тело следующего целого кадра."""
        if timeout is not None:
            self._sock.settimeout(timeout)
        while True:
            frame = self._take_frame()
            if frame is not None:
                return frame
            try:
                chunk = self._sock.recv(4096)
            except socket.timeout as e:
                raise ScaleTimeout("весы не ответили") from e
            if not chunk:
                raise ScaleClosed("весы закрыли соединение")
            self._buf.extend(chunk)

    def close(self) -> None:
        try:
            self._sock.close()
        except OSError:
            pass

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.close()
        return False


def open_session(ip, port, timeout=30.0) -> "ScaleSession | None":
    """Открывает TCP-соединение и переводит терминал в режим обмена.
    Возвращает ScaleSession либо None, если связь/рукопожатие не удались."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect((ip, port))
        sess = ScaleSession(sock)
        sess.send(CMD_SET_MODE, b'\x04')
        # Рукопожатие ждём недолго; общий таймаут нужен для передачи файлов.
        body = sess.recv_packet(timeout=min(timeout, 5.0))
        sock.settimeout(timeout)
        if body and body[0] == ACK_WORK_MODE:
            return sess
        log.warning("Рукопожатие с %s:%s — неожиданный ответ 0x%02X", ip, port, body[0] if body else 0)
    except (OSError, socket.timeout):
        pass
    try:
        sock.close()
    except OSError:
        pass
    return None


def parse_out_text(text: str):
    """Файл результатов весов (уже в памяти) → строки «КМ3103ВЕС;».

    На диск ничего не пишется: записи выгрузки хранятся в базе."""
    lines, errors = [], 0
    # Не splitlines(): он режет и по GS (\x1d) внутри кода маркировки.
    for raw in re.split(r"\r\n|\r|\n", str(text or "").lstrip("\ufeff")):
        line = raw.strip()
        if not line:
            continue
        parts = line.split(";")
        if len(parts) < 7:
            errors += 1
            continue
        offset = 6 if parts[-1] == "" else 5
        w_str = parts[-offset]
        km = ";".join(parts[:-offset])
        digits = "".join(c for c in w_str if c.isdigit() or c in ".,").replace(",", ".")
        w_fmt = f"{int(round(float(digits) * 1000)):06d}" if digits else "000000"
        lines.append(f"{km}3103{w_fmt};")
    return lines, errors
