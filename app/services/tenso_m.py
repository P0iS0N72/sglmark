"""Весовые терминалы «Тензо-М» серии ТВ по сети — протокол «Тензо-М».

Терминал со встроенным Ethernet (ТВ-020: служба «Tenso», порт «Прот.Tenso») или
ТВ-003/05, ТВ-006, ТВ-011… через преобразователь RS-232/422/485 ↔ Ethernet:
  * MOXA NPort «TCP Server» — порт 4001;
  * MOXA NPort «Real COM» — порт данных 950…965, служебный на 16 больше: сервер,
    как драйвер, открывает порт командой PORT_INIT (скорость — из настроек
    терминала) и отвечает на опрос MOXA «жив?». Сервер — ещё один хост рядом с драйвером на ПК,
    поэтому в MOXA «Max connection» ≥ 2, и тогда скорость и формат порта MOXA берёт
    из своих «Serial Settings» (там должны стоять параметры терминала).
Сервер сам опрашивает терминал: держит на терминал одно постоянное соединение и
раздаёт показание всем экранам из короткого кэша; после простоя соединение
закрывается, чтобы освободить место другим программам.

Кадр: FF Adr COP Data CRC FF FF.
  * FF — разделитель, конец кадра — два FF подряд;
  * FF внутри кадра передаётся как FF FE (FE выбрасывается, в CRC не входит);
  * CRC — 1 байт по полиному 169h (подпрограмма CRCMaker из описания
    протокола): считается по Adr, COP, Data и нулевому байту, который на
    передаче заменяется результатом; на приёме CRC по кадру вместе с CRC = 0.

Команды: C2 — вес нетто, C3 — брутто. Ответ: Adr COP W0 W1 W2 CON CRC,
W0…W2 — младший…старший байты веса в BCD, CON: D7 знак, D4 вес стабилен,
D3 перегрузка, D2…D0 — число знаков после запятой. Эхо запроса (двухпроводная
RS-485) и чужие кадры пропускаются.
"""
from __future__ import annotations

import errno
import select
import socket
import threading
import time

CMD_NET = 0xC2
CMD_GROSS = 0xC3
_CONNECT_TIMEOUT = 2.0
_ANSWER_TIMEOUT = 1.2
_CACHE_SEC = 0.35
_IDLE_SEC = 20.0
_BACKOFF_SEC = 5.0

_WeightResult = dict[str, bool | int | float | str]
_conns: dict[tuple[str, int], _Link] = {}
_cache: dict[tuple[str, int, int, bool], tuple[float, _WeightResult]] = {}
_guard = threading.Lock()


def _crc_step(b: int, crc: int) -> int:
    """CRCMaker: rol b / rcl crc восемь раз, при переносе из crc — xor 69h."""
    for _ in range(8):
        cin = (b >> 7) & 1
        b = ((b << 1) | cin) & 0xFF
        cout = (crc >> 7) & 1
        crc = ((crc << 1) | cin) & 0xFF
        if cout:
            crc ^= 0x69
    return crc


def crc8(data: bytes) -> int:
    crc = 0
    for b in data:
        crc = _crc_step(b, crc)
    return crc


def frame(addr: int, cop: int, data: bytes = b"") -> bytes:
    """Кадр запроса: CRC по Adr, COP, Data и нулевому байту; FF внутри — FF FE."""
    body = bytes([addr & 0xFF, cop & 0xFF]) + data
    body += bytes([crc8(body + b"\x00")])
    out = bytearray(b"\xff")
    for b in body:
        out.append(b)
        if b == 0xFF:
            out.append(0xFE)
    return bytes(out + b"\xff\xff")


def frames(raw: bytes) -> tuple[list[bytes], bytes]:
    """Все целые кадры потока (без разделителей и вставок FE) и необработанный хвост."""
    out: list[bytes] = []
    body: bytearray | None = None
    i, n, cut = 0, len(raw), 0
    while i < n:
        b = raw[i]
        if b == 0xFF:
            if i + 1 >= n:
                break  # ждём следующий байт
            nxt = raw[i + 1]
            if nxt == 0xFE and body is not None:
                body.append(0xFF)
                i += 2
                continue
            if nxt == 0xFF:
                if body:
                    out.append(bytes(body))
                body = None
                i += 2
                cut = i
                continue
            body = bytearray()  # начало кадра (оборванный предыдущий выбрасываем)
            i += 1
            continue
        if body is not None:
            body.append(b)
        i += 1
    return out, raw[cut:]


def unframe(raw: bytes) -> bytes | None:
    """Первый целый кадр из потока; None — кадра нет."""
    got, _ = frames(raw)
    return got[0] if got else None


def _bcd(b: int) -> int:
    hi, lo = b >> 4, b & 0x0F
    if hi > 9 or lo > 9:
        raise ValueError("не BCD")
    return hi * 10 + lo


def parse_weight(body: bytes, addr: int, cop: int) -> dict[str, bool | int | float]:
    """Ответ на C2/C3 → {kg, grams, stable, overload, negative}. CRC в терминале
    может быть выключен — тогда ответ на байт короче."""
    if len(body) == 6:
        b = body
    elif len(body) == 7:
        if crc8(body) != 0:
            raise ValueError("помехи в линии: не сошлась контрольная сумма ответа")
        b = body[:6]
    else:
        raise ValueError(f"ответ не по протоколу «Тензо-М» ({body.hex(' ').upper()})")
    if b[0] != addr & 0xFF or b[1] != cop:
        if len(b) >= 2 and b[1] == 0xFD:
            raise ValueError("терминал не поддерживает команду чтения веса")
        raise ValueError(f"ответил другой адрес или команда ({b[0]:02X} {b[1]:02X}) — проверьте «Адрес»")
    w = _bcd(b[2]) + _bcd(b[3]) * 100 + _bcd(b[4]) * 10000
    con = b[5]
    dp = con & 0x07
    kg = w / (10 ** dp)
    neg = bool(con & 0x80)
    if neg:
        kg = -kg
    return {"kg": round(kg, 6), "grams": int(round(kg * 1000)), "stable": bool(con & 0x10),
            "overload": bool(con & 0x08), "negative": neg, "decimals": dp}


class LinkError(Exception):
    """Ошибка связи с понятным текстом для оператора."""



def _connect(ip: str, port: int) -> socket.socket:
    try:
        s = socket.create_connection((ip, port), timeout=_CONNECT_TIMEOUT)
    except ConnectionRefusedError:
        raise LinkError(f"{ip} отвечает, но порт {port} закрыт. У MOXA NPort порт зависит от режима "
                        f"(Operating Settings → Port 1): «TCP Server Mode» — 4001, «Real COM Mode» — 950") from None
    except socket.timeout:
        raise LinkError(f"{ip}:{port} не отвечает — проверьте IP, кабель и что сервер в той же сети") from None
    except OSError as e:
        if e.errno in (errno.EHOSTUNREACH, errno.ENETUNREACH):
            raise LinkError(f"нет маршрута до {ip} — сервер не видит эту сеть") from None
        raise LinkError(f"нет связи с {ip}:{port} — {e.strerror or e}") from None
    s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    return s


def _drain(s: socket.socket) -> bytes:
    """Выбросить всё, что лежит в сокете до запроса (старые ответы, мусор)."""
    got = bytearray()
    while True:
        r, _, _ = select.select([s], [], [], 0)
        if not r:
            return bytes(got)
        chunk = s.recv(4096)
        if not chunk:
            raise ConnectionResetError("соединение закрыто")
        got += chunk


# MOXA NPort «Real COM»: порты данных 950…965, служебные — на 16 больше.
REALCOM_DATA_PORTS = range(950, 966)
_ASPP_POLLING = 0x27
_ASPP_ALIVE = 0x28
_ASPP_PORT_INIT = 0x2C
_BAUD_IDX = {1200: 2, 2400: 3, 4800: 4, 9600: 6, 19200: 7, 38400: 8, 57600: 9, 115200: 10}
BAUDS = tuple(sorted(_BAUD_IDX))


def is_realcom(port: int) -> bool:
    return int(port) in REALCOM_DATA_PORTS


def _aspp_service(cmd: socket.socket) -> None:
    """Входящее со служебного порта Real COM: на опрос «жив?» (POLLING) — ответ ALIVE."""
    while True:
        r, _, _ = select.select([cmd], [], [], 0)
        if not r:
            return
        buf = cmd.recv(256)
        if not buf:
            raise ConnectionResetError("MOXA закрыла служебный порт")
        i = buf.find(bytes([_ASPP_POLLING]))
        while 0 <= i and i + 2 < len(buf):
            cmd.sendall(bytes([_ASPP_ALIVE, 1, buf[i + 2]]))
            i = buf.find(bytes([_ASPP_POLLING]), i + 3)


def _port_init(cmd: socket.socket, baud: int) -> None:
    """Открыть порт как драйвер: PORT_INIT (8 бит, 1 стоп, без чётности, DTR/RTS вкл.).
    При «Max connection» ≥ 2 MOXA параметры игнорирует (берёт из Serial Settings),
    но порт для этого хоста открывает. Ответ (2C …) ждём недолго и не требуем."""
    cmd.sendall(bytes([_ASPP_PORT_INIT, 8, _BAUD_IDX.get(int(baud), 6), 3, 1, 1, 0, 0, 0, 0]))
    end = time.monotonic() + 1.5
    while time.monotonic() < end:
        r, _, _ = select.select([cmd], [], [], max(0.0, end - time.monotonic()))
        if not r:
            return
        buf = cmd.recv(256)
        if not buf:
            raise ConnectionResetError("MOXA закрыла служебный порт")
        i = buf.find(bytes([_ASPP_POLLING]))
        while 0 <= i and i + 2 < len(buf):
            cmd.sendall(bytes([_ASPP_ALIVE, 1, buf[i + 2]]))
            i = buf.find(bytes([_ASPP_POLLING]), i + 3)
        if buf[:1] == bytes([_ASPP_PORT_INIT]) or bytes([_ASPP_PORT_INIT]) in buf:
            return


class _Link:
    """Постоянное соединение с одним терминалом."""

    def __init__(self, ip: str, port: int, baud: int = 9600):
        self.ip, self.port, self.baud = ip, port, baud
        self.realcom = is_realcom(port)
        self.sock: socket.socket | None = None
        self.cmd: socket.socket | None = None
        self.lock = threading.Lock()
        self.used = 0.0
        self.pause_until = 0.0
        self.pause_err = ""

    def close(self) -> None:
        for x in (self.sock, self.cmd):
            if x is not None:
                try:
                    x.close()
                except OSError:
                    pass
        self.sock = self.cmd = None

    def open(self) -> socket.socket:
        if self.realcom:
            # Как драйвер: сначала служебный порт, потом порт данных, затем PORT_INIT.
            try:
                self.cmd = socket.create_connection((self.ip, self.port + 16), timeout=_CONNECT_TIMEOUT)
            except OSError:
                self.cmd = None  # занят или закрыт — работаем без него
        try:
            sock = _connect(self.ip, self.port)
        except LinkError as e:
            if self.realcom and "закрыт" in str(e):
                self.close()
                raise LinkError(f"MOXA {self.ip} не пускает: все подключения заняты (драйвер программы на ПК). "
                                f"В MOXA: Operating Settings → Max connection = 2, а в Serial Settings — скорость "
                                f"и формат как у терминала") from None
            self.close()
            raise
        self.sock = sock
        if self.cmd is not None:
            _port_init(self.cmd, self.baud)
        return sock

    def keepalive(self) -> None:
        if self.cmd is not None:
            _aspp_service(self.cmd)

    def exchange(self, req: bytes, addr: int, cop: int) -> bytes:
        """Один запрос под блокировкой соединения, без повторного подключения при ошибке."""
        s = self.sock
        if s is None:
            s = self.open()
        self.keepalive()
        _drain(s)
        s.sendall(req)
        echo = unframe(req)
        buf = b""
        end = time.monotonic() + _ANSWER_TIMEOUT
        left = end - time.monotonic()
        while left > 0:
            r, _, _ = select.select([s], [], [], min(left, 0.3))
            self.keepalive()
            if r:
                chunk = s.recv(256)
                if not chunk:
                    raise ConnectionResetError("преобразователь закрыл соединение")
                buf += chunk
                got, buf = frames(buf)
                for body in got:
                    if echo is not None and body == echo:
                        continue  # эхо запроса на двухпроводной RS-485
                    if len(body) >= 2 and body[0] == addr & 0xFF and body[1] in (cop, 0xFD):
                        return body
            left = end - time.monotonic()
        raise LinkError(f"преобразователь {self.ip}:{self.port} на связи, но терминал не ответил. "
                        f"Проверьте адрес терминала, скорость и формат порта (в MOXA Serial Settings — "
                        f"как в терминале), интерфейс RS-232/422/485 и провода")

    def ask(self, req: bytes, addr: int, cop: int) -> bytes:
        with self.lock:
            if self.sock is None and time.monotonic() < self.pause_until:
                raise LinkError(self.pause_err)
            self.used = time.monotonic()
            try:
                try:
                    return self.exchange(req, addr, cop)
                except OSError:
                    # Соединение протухло (перезагрузка MOXA, обрыв) — одна попытка заново.
                    self.close()
                    return self.exchange(req, addr, cop)
            except LinkError as e:
                self.close()
                self.pause_until = time.monotonic() + _BACKOFF_SEC
                self.pause_err = str(e)
                raise
            except OSError as e:
                self.close()
                if isinstance(e, (ConnectionResetError, BrokenPipeError)):
                    err = (f"{self.ip}:{self.port} сбрасывает подключение — скорее всего все подключения "
                           f"заняты другой программой (у MOXA «Max connection»)")
                else:
                    err = f"обрыв связи с {self.ip}:{self.port} — {e}"
                self.pause_until = time.monotonic() + _BACKOFF_SEC
                self.pause_err = err
                raise LinkError(err) from None
            finally:
                self.used = time.monotonic()


def _janitor() -> None:
    while True:
        time.sleep(2)
        now = time.monotonic()
        with _guard:
            links = list(_conns.values())
        for ln in links:
            if ln.sock is not None and ln.lock.acquire(blocking=False):
                try:
                    if now - ln.used > _IDLE_SEC:
                        ln.close()
                    else:
                        ln.keepalive()
                except OSError:
                    ln.close()
                finally:
                    ln.lock.release()


_janitor_started = False


def _link(ip: str, port: int, baud: int) -> _Link:
    global _janitor_started
    with _guard:
        ln = _conns.get((ip, port))
        if ln is not None and ln.baud != baud:
            _conns.pop((ip, port), None)
            old, ln = ln, None
            with old.lock:
                old.close()
        if ln is None:
            ln = _conns[(ip, port)] = _Link(ip, port, baud)
        if not _janitor_started:
            _janitor_started = True
            threading.Thread(target=_janitor, name="tenso-janitor", daemon=True).start()
    return ln


def read_weight(ip: str, port: int, addr: int = 1, gross: bool = False, fresh: bool = False,
                baud: int = 9600) -> _WeightResult:
    """Показание терминала: {ok, kg, grams, stable, overload, negative, at} или {ok:False, error}.

    fresh — не брать из короткого кэша (вес для печати этикетки); baud — скорость,
    с которой порт открывается в режиме Real COM."""
    key = (ip, int(port), int(addr), bool(gross))
    with _guard:
        hit = _cache.get(key)
    if not fresh and hit and time.monotonic() - hit[0] < _CACHE_SEC:
        return hit[1]
    cop = CMD_GROSS if gross else CMD_NET
    res: _WeightResult
    try:
        body = _link(ip, int(port), int(baud or 9600)).ask(frame(addr, cop), addr, cop)
        res = {**parse_weight(body, addr, cop), "ok": True}
    except (LinkError, ValueError) as e:
        res = {"ok": False, "error": str(e)}
    res["at"] = time.time()
    with _guard:
        _cache[key] = (time.monotonic(), res)
    return res


DETECT_ORDER = (9600, 19200, 4800, 2400, 38400, 57600, 115200, 1200)


def detect_baud(ip: str, port: int, addr: int = 1, gross: bool = False) -> dict:
    """Подбор скорости терминала в режиме Real COM: порт открывается командой PORT_INIT
    на каждой скорости по очереди, пока терминал не ответит на запрос веса.

    Работает, только когда сервер единственный хост на порту (Max connection = 1,
    программа на ПК закрыта): при нескольких подключениях MOXA команды драйвера
    игнорирует и скорость берёт из своих Serial Settings."""
    if not is_realcom(port):
        return {"ok": False, "error": "Подбор скорости — только для Real COM (порт 950–965). В режиме TCP Server "
                                      "скорость задаётся в MOXA → Serial Settings"}
    forget(ip, port)
    cop = CMD_GROSS if gross else CMD_NET
    ln = _Link(ip, int(port), 9600)
    with ln.lock:
        try:
            try:
                ln.open()
            except LinkError as e:
                if "не пускает" in str(e):
                    return {"ok": False, "error": f"MOXA {ip} не пускает: единственное подключение занято программой "
                                                  f"на ПК. Закройте её на время подбора и нажмите «Подобрать» ещё раз"}
                return {"ok": False, "error": str(e)}
            cmd = ln.cmd
            if cmd is None:
                return {"ok": False, "error": "служебный порт MOXA занят — закройте программу на ПК, которая работает "
                                              "с этими весами (на время подбора SglMark должен быть единственным)"}
            for baud in DETECT_ORDER:
                _port_init(cmd, baud)
                try:
                    body = ln.exchange(frame(addr, cop), addr, cop)
                    return dict(parse_weight(body, addr, cop), ok=True, baud=baud)
                except (LinkError, ValueError):
                    continue
            return {"ok": False, "error": "терминал не ответил ни на одной скорости. Проверьте адрес терминала и "
                                          "Interface в MOXA (RS-232 / RS-422 / RS-485)"}
        except OSError as e:
            return {"ok": False, "error": f"обрыв связи с {ip}:{port} — {e}"}
        finally:
            ln.close()


def forget(ip: str, port: int) -> None:
    """Закрыть соединение (терминал изменён или удалён)."""
    with _guard:
        ln = _conns.pop((ip, int(port)), None)
    if ln is not None:
        with ln.lock:
            ln.close()
