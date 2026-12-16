"""
ZPL (Zebra и совместимые) — конвертер из частей TSPL-задания (iter_tspl_parts):
вёрстка остаётся в одном месте, переводятся только BITMAP и BAR.

Полярность бит: TSPL — 0 чёрный, ZPL ^GFA — 1 чёрный; байты инвертируются.
"""
from __future__ import annotations
import re

from app.services.tspl import iter_tspl_parts, mm_to_dots

# BITMAP x,y,ширина_в_байтах,высота,mode,<двоичные данные>
_BITMAP_RE = re.compile(rb"^BITMAP (\d+),(\d+),(\d+),(\d+),(\d+),")
# BAR x,y,ширина,высота
_BAR_RE = re.compile(r"^BAR (\d+),(\d+),(\d+),(\d+)")
# PRINT количество_наборов,копий
_PRINT_RE = re.compile(r"^PRINT (\d+),(\d+)")

# Таблица инверсии байта (быстрее, чем «255 - b» на каждый байт).
_INVERT = bytes(255 - b for b in range(256))




# ── Сжатие растра для ^GFA ──
# Hex вдвое тяжелее растра; штатное ASCII-сжатие ZPL:
#   * повторы символа — префикс-буква: G..Y = 1..19, g..z = 20..400;
#   * «,» — добить строку нулями (белое), «!» — единицами (чёрное);
#   * «:» — строка совпадает с предыдущей.
ZPL_COMPRESS_RASTER = True

_REP_LOW = "GHIJKLMNOPQRSTUVWXY"          # 1..19
_REP_HIGH = "ghijklmnopqrstuvwxyz"        # 20,40,…,400


def _rep_prefix(n: int) -> str:
    """Префикс повтора для n одинаковых символов подряд."""
    out = ""
    while n >= 20:
        k = min(n // 20, 20)
        out += _REP_HIGH[k - 1]
        n -= k * 20
    if n:
        out += _REP_LOW[n - 1]
    return out


def _compress_row(hex_row: str) -> str:
    """Сжимает одну строку растра по правилам ^GFA."""
    # Хвост из одинаковых символов заменяем на «,» (нули) или «!» (F).
    tail = ""
    if hex_row.endswith("00"):
        hex_row = hex_row.rstrip("0")
        tail = ","
    elif hex_row.endswith("FF"):
        hex_row = hex_row.rstrip("F")
        tail = "!"
    out, i, n = [], 0, len(hex_row)
    while i < n:
        j = i
        while j < n and hex_row[j] == hex_row[i]:
            j += 1
        run = j - i
        out.append(_rep_prefix(run) + hex_row[i] if run > 1 else hex_row[i])
        i = j
    return "".join(out) + tail


def _compress_gfa(data: bytes, width_bytes: int) -> str:
    rows, prev = [], None
    for off in range(0, len(data), width_bytes):
        row = data[off:off + width_bytes].hex().upper()
        rows.append(":" if row == prev else _compress_row(row))
        prev = row
    return "".join(rows)


# ── Кэш неизменной графики в памяти принтера ──
# Большая часть этикетки неизменна: она один раз грузится в память (~DG)
# и вызывается по имени (^XG). Неизменным считается растр, совпавший байт
# в байт у первых двух этикеток.
_MIN_CACHED_BYTES = 512


def _dg_download(name: str, raster: bytes, width_bytes: int) -> str:
    """Команда ~DG — положить картинку в память принтера.

    Без ASCII-сжатия: в ~DG его понимает не всякая совместимая прошивка."""
    return f"~DGR:{name},{len(raster)},{width_bytes},{raster.hex().upper()}\n"


def _xg_recall(name: str, x: int, y: int) -> str:
    """Команда ^XG — нарисовать картинку из памяти принтера."""
    return f"^FO{x},{y}^XGR:{name},1,1^FS\n"


def _clear_cached_graphics() -> str:
    """Удаляет наши картинки из памяти принтера (до и после партии)."""
    return "^XA^IDR:SGL*.GRF^FS^XZ\n"


def _parse_bitmap(part: bytes, y_shift: int = 0):
    """Разбирает TSPL BITMAP и приводит растр к виду, готовому для ZPL:
    (x, y, ширина_в_байтах, инвертированные данные). None — не разобран
    или целиком ушёл за край.

    При подъёме ушедшее выше края обрезается построчно, а не прижимается
    к нулю — иначе поля разъедутся относительно друг друга.
    """
    m = _BITMAP_RE.match(part)
    if not m:
        return None
    x, y, width_bytes, height, _mode = (int(g) for g in m.groups())
    data = part[m.end():]
    if data.endswith(b"\n"):
        data = data[:-1]
    expected = width_bytes * height
    if len(data) < expected:
        # Дополняем белым, иначе ZPL съест следующие команды как растр.
        data = data + b"\xff" * (expected - len(data))
    elif len(data) > expected:
        data = data[:expected]

    y += y_shift
    if y < 0:
        cut = min(height, -y)
        data = data[cut * width_bytes:]
        height -= cut
        y = 0
        if height <= 0:
            return None
    return x, y, width_bytes, data.translate(_INVERT)


def _bitmap_to_zpl(part: bytes, y_shift: int = 0) -> str:
    """TSPL BITMAP -> ZPL ^GFA. '' для неразобранного куска."""
    parsed = _parse_bitmap(part, y_shift)
    if parsed is None:
        return ""
    x, y, width_bytes, raster = parsed
    total = len(raster)
    payload = (_compress_gfa(raster, width_bytes) if ZPL_COMPRESS_RASTER
               else raster.hex().upper())
    return (
        f"^FO{x},{y}^GFA,{total},{total},{width_bytes},"
        + payload
        + "^FS\n"
    )


def _bar_to_zpl(part: str, y_shift: int = 0) -> str:
    """TSPL BAR -> ZPL ^GB.

    Толщина — меньшая из сторон: толщина больше стороны раздувает область ^GB.
    Минимум 1 — нулевая толщина не рисует ничего."""
    m = _BAR_RE.match(part)
    if not m:
        return ""
    x, y, w, h = (int(g) for g in m.groups())
    # Ушедшее за верхний край обрезаем, как в _parse_bitmap.
    y += y_shift
    if y < 0:
        h += y
        y = 0
        if h <= 0:
            return ""
    thickness = max(1, min(w, h))
    return f"^FO{x},{y}^GB{w},{h},{thickness}^FS\n"


_ERASE_RE = re.compile(r"^ERASE (\d+),(\d+),(\d+),(\d+)")


def _erase_to_zpl(part: str, y_shift: int = 0) -> str:
    """TSPL ERASE -> белый залитый ^GB: под кодом (QR, DataMatrix, штрихкод)
    не остаётся линий и текста — иначе код не читается."""
    m = _ERASE_RE.match(part)
    if not m:
        return ""
    x, y, w, h = (int(g) for g in m.groups())
    y += y_shift
    if y < 0:
        h += y
        y = 0
    if w <= 0 or h <= 0:
        return ""
    return f"^FO{x},{y}^GB{w},{h},{max(1, min(w, h))},W^FS\n"


def iter_zpl_parts(template: dict, records: list[dict], copies_per_record: int = 1):
    """Задание печати партии на языке ZPL — генератор строк.

    Генератор — чтобы печать начиналась, не дожидаясь построения всей партии.
    """
    dpi = int(template.get("dpi") or 203)
    width_dots = mm_to_dots(float(template.get("widthMm") or 58), dpi)
    height_dots = mm_to_dots(float(template.get("heightMm") or 40), dpi)
    # Настройки печати берутся из принтера: ^PR, ^MD, ^LS, ^LT, ^MN не шлём.
    # Ручное смещение по X уже в координатах полей (генератор TSPL).
    # По Y — только координатами: вниз — генератором TSPL, вверх — вычитанием
    # с построчной обрезкой (^LT часть прошивок игнорирует).
    off_y = float(template.get("offsetYMm") or 0)
    if off_y > 0:
        shift_dots = 0
        tspl_template = template
    else:
        shift_dots = -mm_to_dots(abs(off_y), dpi)
        tspl_template = dict(template, offsetYMm=0)

    def _head() -> str:
        # ^PW/^LL — размер этикетки; ^LH0,0 — нулевая точка шаблона.
        return f"^XA\n^PW{width_dots}\n^LL{height_dots}\n^LH0,0\n"

    # На коротких партиях загрузка в память не окупается.
    total_labels = len(records) * max(1, copies_per_record)
    cache_on = bool(template.get("cacheGraphics")) and total_labels >= 5

    # Части текущей этикетки копятся до PRINT — для сравнения с предыдущей.
    prev_parts: list | None = None
    cached: dict[int, str] = {}         # номер части -> имя картинки в принтере
    started = False
    parts: list = []

    def _emit_label(cur: list):
        """Одна этикетка целиком: заголовок, поля, завершение."""
        nonlocal prev_parts
        head = _head()
        downloads = ""
        if cache_on and prev_parts is not None and not cached and len(cur) == len(prev_parts):
            # Вторая этикетка: совпавшее с первой грузим в память принтера.
            for i, (a, b) in enumerate(zip(prev_parts, cur)):
                if not isinstance(a, bytes) or a != b or len(a) < _MIN_CACHED_BYTES:
                    continue
                parsed = _parse_bitmap(a, shift_dots)
                if parsed is None:
                    continue
                _x, _y, width_bytes, raster = parsed
                name = f"SGL{i:03d}.GRF"
                downloads += _dg_download(name, raster, width_bytes)
                cached[i] = name
        if downloads:
            yield downloads
        yield head
        for i, p in enumerate(cur):
            if isinstance(p, (bytes, bytearray)):
                name = cached.get(i)
                if name:
                    parsed = _parse_bitmap(bytes(p), shift_dots)
                    chunk = _xg_recall(name, parsed[0], parsed[1]) if parsed else ""
                else:
                    chunk = _bitmap_to_zpl(bytes(p), shift_dots)
            elif str(p).startswith("ERASE"):
                chunk = _erase_to_zpl(str(p), shift_dots)
            else:
                chunk = _bar_to_zpl(str(p), shift_dots)
            if chunk:
                yield chunk
        prev_parts = cur

    if cache_on:
        # Старая картинка под тем же именем напечаталась бы вместо новой.
        yield _clear_cached_graphics()

    for part in iter_tspl_parts(tspl_template, records, copies_per_record):
        if isinstance(part, bytes):
            if started:
                parts.append(part)
            continue

        text = str(part)
        # CLS — начало новой этикетки (SIZE/GAP/DIRECTION идут до неё).
        if text.startswith("CLS"):
            started = True
            parts = []
            continue
        if text.startswith(("BAR", "ERASE")):
            if started:
                parts.append(text)
            continue
        if text.startswith("PRINT"):
            if not started:
                continue
            yield from _emit_label(parts)
            m = _PRINT_RE.match(text)
            copies = int(m.group(2)) if m else 1
            # ^PQ1 не шлём: некоторые прошивки на нём лишний раз дёргают подачу.
            if copies > 1:
                yield f"^PQ{copies}\n"
            yield "^XZ\n"
            started = False
            parts = []
            continue
        # Прочие команды (SIZE/GAP/DIRECTION…) учтены в заголовке ^XA.

    if cache_on and cached:
        yield _clear_cached_graphics()


def build_zpl(template: dict, records: list[dict], copies_per_record: int = 1) -> bytes:
    """Готовое ZPL-задание целиком (для больших партий — iter_zpl_parts)."""
    return "".join(iter_zpl_parts(template, records, copies_per_record)).encode("ascii", "ignore")
