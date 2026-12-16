"""
Генерация TSPL (принтеры TSC и совместимые, в т.ч. Xprinter) по шаблону
этикетки из редактора (static/js/labels.js). ZPL — конвертер в zpl.py.

Все поля, кроме линий (BAR), печатаются растром BITMAP. Части задания —
строки TSPL-команд вперемешку с bytes растра.
Настройки печати берутся из принтера: GAP, DIRECTION, REFERENCE, SPEED и
DENSITY не шлются. Из программы — только ручное смещение (offsetX/YMm).
"""
from __future__ import annotations

import base64
import re
import struct
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageOps

# Размер порции потоковой печати: крупнее — меньше запусков Ghostscript,
# но дольше пауза до первой этикетки.
_STREAM_CHUNK = 48

from app.services.dm_bitmap import (
    _NEAREST,
    image_to_tspl_bitmap,
    prewarm_datamatrix_batch,
    prewarm_barcode_batch,
    render_image_bitmap,
    render_qr_bitmap,
    render_barcode_bitmap,
    render_datamatrix_bitmap,
    datamatrix_plan,
    render_text_bitmap,
)


def mm_to_dots(mm: float, dpi: int) -> int:
    return max(0, round(float(mm or 0) / 25.4 * dpi))


def _rotate_bilevel(img, rotation: int):
    """Поворот 1-битного изображения на угол, кратный 90°, без инверсии цвета.

    rotate() в режиме "1" в некоторых версиях Pillow инвертирует цвета, поэтому
    поворот идёт через "L" с NEAREST и белой заливкой, затем порог обратно в "1"."""
    if not rotation:
        return img
    return (
        img.convert("L")
        .rotate(-rotation, expand=True, fillcolor=255, resample=_NEAREST)
        .point(lambda p: 255 if p >= 128 else 0)
        .convert("1")
    )


# Подписи источников данных для необязательного showLabel (см. _field_text).
# Держать в синхроне с LBL_BINDING_LABELS в static/js/labels-editor-support.js.
_BINDING_LABELS = {
    "name": "Наименование товара", "gtin": "GTIN", "price": "Цена", "weight": "Вес", "date": "Дата",
    "internalEan13": "Внутренний GTIN (EAN-13)",
    "code": "Код маркировки (DataMatrix)", "composition": "Состав", "gostTu": "ГОСТ, ТУ",
    "storageConditions": "Эксплуатация и условия хранения", "energyValue": "Энергетическая ценность",
    "calories": "Калорийность", "additionalInfo": "Дополнительная информация",
    "productionDate": "Дата производства", "productionTime": "Время производства", "expiryDate": "Годен до",
    # Производные значения уже готовы в записи (_lblParseBatch в labels.js).
    "productionDateShort": "Дата производства", "gtinDate": "GTIN + дата",
    "partyNumber": "Номер партии",
    # Этикетка коробки (агрегация).
    "kitu": "КИТУ", "boxCount": "Количество", "boxWeight": "Вес коробки",
}


def _field_text(field: dict, record: dict, strip_gtin_zero: bool = True) -> str:
    """Печатаемое значение поля для записи.

    strip_gtin_zero — снимать ведущий 0 у 14-значного GTIN (хранится с нулём,
    снимается только при печати; DataMatrix вызывает с False)."""
    binding = field.get("binding", "static")
    if binding == "static":
        return field.get("text", "")
    value = str(record.get(binding, "") or "")
    if strip_gtin_zero and binding == "gtin" and len(value) == 14 and value[0] == "0":
        value = value[1:]
    # Подпись перед значением (showLabel) — только для непустого значения.
    if field.get("showLabel") and value:
        value = f"{_BINDING_LABELS.get(binding, binding)}: {value}"
    return value


# Поле вокруг текста в растре render_text_bitmap (точек с каждой стороны).
TEXT_PAD = 2


def _render_text_bytes(field: dict, record: dict, dpi: int, avail_width_dots: int = 0) -> bytes:
    x = mm_to_dots(field.get("xMm", 0), dpi)
    y = mm_to_dots(field.get("yMm", 0), dpi)
    rotation = int(field.get("rotation", 0)) % 360
    value = _field_text(field, record)
    if not value:
        return b""
    font_px = mm_to_dots(field.get("fontMm", 4), dpi)
    # Ширина переноса: явная widthMm, иначе место до края печати (avail).
    wrap_width_mm = field.get("widthMm")
    if wrap_width_mm:
        avail = mm_to_dots(wrap_width_mm, dpi)
    elif avail_width_dots:
        avail = max(1, avail_width_dots)
    else:
        avail = 0
    max_width_px = avail or None
    line_spacing = field.get("lineSpacing")
    line_spacing = float(line_spacing) if line_spacing not in (None, "") else 0.1
    align = field.get("align") or "left"
    bold = bool(field.get("bold"))
    italic = bool(field.get("italic"))
    underline = bool(field.get("underline"))
    # Растр, а не TEXT: кириллица и поворот не зависят от прошивки.
    # align здесь — только раскладка строк; положение блока — ниже, после поворота.
    img = render_text_bitmap(value, font_px, field.get("fontFamily") or "", max_width_px, line_spacing, align,
                              bold, italic, underline)
    # Заданная высота области обрезает текст, как в редакторе.
    height_mm = field.get("heightMm")
    if height_mm:
        max_height_px = mm_to_dots(height_mm, dpi)
        if img.height > max_height_px > 0:
            img = img.crop((0, 0, img.width, max_height_px))
    img = _rotate_bilevel(img, rotation)
    # Положение повёрнутого блока внутри avail (вдоль X для 0/180°, Y для 90/270°).
    # Для 180°/270° left/right меняются местами: у точки вставки конец строки.
    block_align = align
    if rotation in (180, 270):
        block_align = {"left": "right", "right": "left"}.get(align, align)
    # Растр текста — с полем TEXT_PAD точек со всех сторон. Точка вставки и
    # выравнивание — по самому тексту, без поля (как рамка поля в редакторе:
    # /field-preview отдаёт размер без него). Раньше поле учитывалось с одной
    # стороны и не учитывалось с другой — поля «по началу» и «по концу»
    # расходились до 4 точек (0,5 мм), а у текста почти во всю ширину
    # выравнивание отключалось совсем.
    pad = TEXT_PAD
    extra_x = extra_y = 0
    if avail and block_align in ("center", "right"):
        text_len = (img.height if rotation in (90, 270) else img.width) - 2 * pad
        extra = max(0, avail - text_len)
        shift = extra // 2 if block_align == "center" else extra
        if rotation in (90, 270):
            extra_y = shift
        else:
            extra_x = shift
    # Белые поля вокруг букв не отправляем: BITMAP печатает и белые точки —
    # стирал бы соседние поля, на которые блок текста заходит полями.
    ink = ImageOps.invert(img.convert("L")).getbbox()
    if ink is None:
        return b""
    if ink != (0, 0, img.width, img.height):
        img = img.crop(ink)
    bx = x + extra_x + ink[0] - pad
    by = y + extra_y + ink[1] - pad
    if bx < 0 or by < 0:
        # Краска левее/выше края этикетки — отрезаем, координата не бывает < 0.
        img = img.crop((max(0, -bx), max(0, -by), img.width, img.height))
        bx, by = max(0, bx), max(0, by)
    return image_to_tspl_bitmap(img, bx, by)


def _image_to_trimmed_tspl_bitmap(img: "Image.Image", x: int, y: int) -> bytes:
    """Обрезает белые поля сразу на объекте PIL Image до кодирования в TSPL BITMAP
    (убирает повторную распаковку и перекодировку растра в _trim_bitmap_part)."""
    if img is None:
        return b""
    ink = ImageOps.invert(img.convert("L")).getbbox()
    if ink is None:
        return b""
    if ink != (0, 0, img.width, img.height):
        img = img.crop(ink)
        x += ink[0]
        y += ink[1]
    return image_to_tspl_bitmap(img, x, y)


def _render_qr_bytes(field: dict, record: dict, dpi: int) -> bytes:
    x = mm_to_dots(field.get("xMm", 0), dpi)
    y = mm_to_dots(field.get("yMm", 0), dpi)
    rotation = int(field.get("rotation", 0)) % 360
    value = _field_text(field, record)
    if not value:
        return b""
    module_dots = max(1, mm_to_dots(field.get("moduleMm", 0.25), dpi))
    # Модуль меньше 2 точек термопечать не воспроизводит — QR не сканируется.
    module_dots = max(module_dots, 2)
    img = render_qr_bitmap(value, module_dots)
    if img is None:
        return b""
    img = _rotate_bilevel(img, rotation)
    return _image_to_trimmed_tspl_bitmap(img, x, y)


def _render_image_bytes(field: dict, dpi: int) -> bytes:
    x = mm_to_dots(field.get("xMm", 0), dpi)
    y = mm_to_dots(field.get("yMm", 0), dpi)
    rotation = int(field.get("rotation", 0)) % 360
    data_url = field.get("imageData") or ""
    if not data_url:
        return b""
    try:
        # Картинка хранится в шаблоне как data:URL.
        raw = base64.b64decode(data_url.split(",", 1)[-1])
    except ValueError:
        # Искажённый data:URL — пропускаем картинку, а не всю этикетку.
        return b""
    img = render_image_bitmap(raw, mm_to_dots(field.get("widthMm", 20), dpi),
                              mm_to_dots(field.get("heightMm", 20), dpi),
                              int(field.get("threshold", 128)))
    if img is None:
        return b""
    img = _rotate_bilevel(img, rotation)
    return image_to_tspl_bitmap(img, x, y)


def _render_line(field: dict, dpi: int) -> str:
    x = mm_to_dots(field.get("xMm", 0), dpi)
    y = mm_to_dots(field.get("yMm", 0), dpi)
    w = max(1, mm_to_dots(field.get("widthMm", 10), dpi))
    h = max(1, mm_to_dots(field.get("heightMm", 0.3), dpi))
    # У BAR нет поворота: 90°/270° — обмен ширины и высоты.
    rotation = int(field.get("rotation", 0)) % 360
    if rotation in (90, 270):
        w, h = h, w
    return f"BAR {x},{y},{w},{h}\n"


def _render_barcode_bytes(field: dict, record: dict, dpi: int) -> bytes:
    x = mm_to_dots(field.get("xMm", 0), dpi)
    y = mm_to_dots(field.get("yMm", 0), dpi)
    h_dots = max(1, mm_to_dots(field.get("heightMm", 10), dpi))
    module_dots = max(1, mm_to_dots(field.get("moduleMm", 0.25), dpi))
    rotation = int(field.get("rotation", 0)) % 360
    value = _field_text(field, record)
    if not value:
        return b""
    symbology = (field.get("symbology") or "code128").lower()
    # Растр, а не BARCODE: поворот считает PIL, а не прошивка.
    # showCaption — подпись вкл/выкл; captionMm — её высота (пусто — от штрихов).
    show_caption = field.get("showCaption")
    show_caption = True if show_caption is None else bool(show_caption)
    caption_dots = mm_to_dots(field.get("captionMm") or 0, dpi)
    img = render_barcode_bitmap(value, symbology, module_dots, h_dots, caption_dots, show_caption)
    if img is None:
        return b""
    img = _rotate_bilevel(img, rotation)
    return _image_to_trimmed_tspl_bitmap(img, x, y)


def _render_datamatrix_bytes(field: dict, record: dict, dpi: int, width_dots: int = 0, height_dots: int = 0) -> bytes:
    x = mm_to_dots(field.get("xMm", 0), dpi)
    y = mm_to_dots(field.get("yMm", 0), dpi)
    module_dots = max(1, mm_to_dots(field.get("moduleMm", 0.3), dpi))
    rotation = int(field.get("rotation", 0)) % 360
    value = _field_text(field, record, strip_gtin_zero=False)
    if not value:
        return b""
    # Нехватка места уменьшает модуль заранее, а не обрезает готовый символ.
    avail_w = max(0, width_dots - x) if width_dots else 0
    avail_h = max(0, height_dots - y) if height_dots else 0
    # Минимальный модуль «Честного знака» — 0,255 мм; только для автоуменьшения,
    # явно заданный меньший размер уважается.
    auto_floor = min(module_dots, mm_to_dots(0.255, dpi))
    img = render_datamatrix_bitmap(value, module_dots, avail_w, avail_h, auto_floor)
    img = _rotate_bilevel(img, rotation)
    return _image_to_trimmed_tspl_bitmap(img, x, y)


def datamatrix_info(template: dict, record: dict) -> list[dict]:
    """Размеры DataMatrix этикетки, как на печати (для подсказки в предпросмотре):
    размер символа, заданный шаблоном, фактический и место до края этикетки, мм."""
    dpi = int(template.get("dpi") or 203)
    width_dots = mm_to_dots(float(template.get("widthMm") or 58), dpi)
    height_dots = mm_to_dots(float(template.get("heightMm") or 40), dpi)
    margin_left = mm_to_dots(float(template.get("marginLeftMm") or 0), dpi)
    shift_x = margin_left + round(float(template.get("offsetXMm") or 0) / 25.4 * dpi)
    off_y = float(template.get("offsetYMm") or 0)
    shift_y = mm_to_dots(off_y, dpi) if off_y > 0 else 0
    right = max(0, width_dots - mm_to_dots(float(template.get("marginRightMm") or 0), dpi))
    mm = lambda d: round(d * 25.4 / dpi, 1)  # noqa: E731
    out = []
    for f in template.get("fields") or []:
        if f.get("type") != "datamatrix":
            continue
        value = _field_text(f, record, strip_gtin_zero=False)
        if not value:
            continue
        x = max(0, mm_to_dots(f.get("xMm", 0), dpi) + shift_x)
        y = max(0, mm_to_dots(f.get("yMm", 0), dpi) + shift_y)
        md = max(1, mm_to_dots(f.get("moduleMm", 0.3), dpi))
        avail_w, avail_h = max(0, right - x), max(0, height_dots - y)
        nw, size, _ppm = datamatrix_plan(value, md, avail_w, avail_h, min(md, mm_to_dots(0.255, dpi)))
        _nw, want, _ppm = datamatrix_plan(value, md)
        out.append({"modules": nw, "wantMm": mm(want), "sizeMm": mm(size), "moduleMm": round(size / nw * 25.4 / dpi, 2),
                    "availWMm": mm(avail_w), "availHMm": mm(avail_h), "shrunk": size < want})
    return out


def _prewarm_datamatrix_cache(template: dict, records: list[dict]) -> None:
    """Заранее строит растры всех DataMatrix порции одним запуском Ghostscript.

    Кэш хранит символ в масштабе 1 пиксель = 1 модуль; размер подгоняет
    render_datamatrix_bitmap."""
    values = []
    for f in template.get("fields") or []:
        if f.get("type") != "datamatrix":
            continue
        for record in records:
            value = _field_text(f, record)
            if value:
                values.append(value)
    if values:
        prewarm_datamatrix_batch(values)


def _prewarm_barcode_cache(template: dict, records: list[dict]) -> None:
    """Заранее строит растры всех штрихкодов порции одним запуском Ghostscript
    (в EAN-13 зашит вес — значения почти всегда уникальны).

    Кэш хранит штрихи в родном масштабе; размер и подпись — в render_barcode_bitmap.
    """
    items = []
    for f in template.get("fields") or []:
        if f.get("type") != "barcode":
            continue
        symbology = (f.get("symbology") or "code128").lower()
        for record in records:
            value = _field_text(f, record)
            if value:
                items.append((value, symbology))
    if items:
        prewarm_barcode_batch(items)


def _prewarm_chunk(template: dict, records: list[dict]) -> None:
    """Прогрев тяжёлой графики порции: DataMatrix и штрихкоды."""
    _prewarm_datamatrix_cache(template, records)
    _prewarm_barcode_cache(template, records)


def iter_tspl_parts(template: dict, records: list[dict], copies_per_record: int = 1):
    """Задание печати партии — генератор частей (строки TSPL и bytes растра).

    Генерация совмещается с потоковой отправкой (printer_io.send_raw_stream):
    печать начинается сразу, а не после построения всей партии."""
    dpi = int(template.get("dpi") or 203)
    width_mm = float(template.get("widthMm") or 58)
    height_mm = float(template.get("heightMm") or 40)
    width_dots = mm_to_dots(width_mm, dpi)
    height_dots = mm_to_dots(height_mm, dpi)
    fields = template.get("fields") or []
    copies = max(1, int(copies_per_record or 1))
    # marginLeftMm сдвигает координаты полей, marginRightMm уменьшает ширину печати.
    margin_left_mm = float(template.get("marginLeftMm") or 0)
    # Сдвиги — целыми точками, одинаковыми для всех полей: если сдвигать
    # в мм и округлять каждое поле отдельно, соседние поля «гуляют» на точку.
    margin_left_dots = mm_to_dots(margin_left_mm, dpi)
    # Смещение по X — координатами полей (REFERENCE не принимает минус).
    shift_x_dots = margin_left_dots + round(float(template.get("offsetXMm") or 0) / 25.4 * dpi)
    # Смещение по Y: вниз — координатами полей (SHIFT часть прошивок игнорирует),
    # вверх — SHIFT с минусом (отрицательную координату принтеру не отдать).
    _off_y = float(template.get("offsetYMm") or 0)
    shift_ydown_dots = mm_to_dots(_off_y, dpi) if _off_y > 0 else 0
    shift_y_dots = -mm_to_dots(abs(_off_y), dpi) if _off_y < 0 else 0
    margin_right_mm = float(template.get("marginRightMm") or 0)
    # Правая граница печатной области в абсолютных координатах.
    right_boundary_dots = max(0, width_dots - mm_to_dots(margin_right_mm, dpi))

    # Предвычисляем смещённые координаты полей, линии и картинки один раз на всю партию,
    # а неизменные текстовые поля и повторяющиеся штрихкоды кэшируем по (поле, значение).
    head_parts: list[str] = [f"SIZE {width_mm} mm,{height_mm} mm\n"]
    if shift_y_dots:
        # SHIFT ±точки: «+» опускает отпечаток, «−» поднимает.
        head_parts.append(f"SHIFT {shift_y_dots}\n")
    head_parts.append("CLS\n")
    print_cmd = f"PRINT 1,{copies}\n"

    prepared_fields: list[tuple[int, str, dict, int]] = []
    static_bars: list[str] = []
    static_images: dict[int, bytes] = {}
    for idx_f, orig_f in enumerate(fields):
        ftype = orig_f.get("type") or ""
        x0 = mm_to_dots(orig_f.get("xMm", 0), dpi)
        y0 = mm_to_dots(orig_f.get("yMm", 0), dpi)
        pf = orig_f
        if shift_x_dots or shift_ydown_dots:
            # Отрицательные координаты прижимаются к краю.
            pf = dict(orig_f, xMm=max(0, x0 + shift_x_dots) * 25.4 / dpi,
                      yMm=max(0, y0 + shift_ydown_dots) * 25.4 / dpi)
        if ftype == "line":
            static_bars.append(_render_line(pf, dpi))
            continue
        if ftype == "image":
            static_images[idx_f] = _render_image_bytes(pf, dpi)
            prepared_fields.append((idx_f, ftype, pf, 0))
            continue
        avail = 0
        if ftype == "text":
            rot = int(orig_f.get("rotation", 0)) % 360
            if rot in (90, 270):
                avail = max(0, height_dots - y0)
            else:
                avail = max(0, right_boundary_dots - (x0 + margin_left_dots))
        prepared_fields.append((idx_f, ftype, pf, avail))

    text_cache: dict[tuple[int, str], bytes] = {}
    code_cache: dict[tuple[int, str], tuple[str, bytes]] = {}

    def _render_record(rec: dict) -> list[str | bytes]:
        out: list[str | bytes] = list(head_parts)
        # Порядок слоёв: текст и рисунки → линии → коды. BITMAP печатает и свои
        # белые точки: текст под линией стирал рамку, а линия поверх QR /
        # DataMatrix / штрихкода портила код — сканер его не читал.
        codes: list[tuple[str, bytes]] = []
        for f_idx, f_type, f_cfg, f_avail in prepared_fields:
            if f_type == "text":
                val = _field_text(f_cfg, rec)
                ck = (f_idx, val)
                rendered = text_cache.get(ck)
                if rendered is None:
                    rendered = _render_text_bytes(f_cfg, rec, dpi, f_avail)
                    if len(text_cache) < 2048:
                        text_cache[ck] = rendered
                out.append(rendered)
            elif f_type == "image":
                out.append(static_images[f_idx])
            elif f_type == "barcode":
                val = _field_text(f_cfg, rec)
                ck = (f_idx, val)
                hit = code_cache.get(ck)
                if hit is None:
                    c = _render_barcode_bytes(f_cfg, rec, dpi)
                    hit = (_erase_for_bitmap(c), c)
                    if len(code_cache) < 1024:
                        code_cache[ck] = hit
                codes.append(hit)
            elif f_type == "qr":
                val = _field_text(f_cfg, rec)
                ck = (f_idx, val)
                hit = code_cache.get(ck)
                if hit is None:
                    c = _render_qr_bytes(f_cfg, rec, dpi)
                    hit = (_erase_for_bitmap(c), c)
                    if len(code_cache) < 1024:
                        code_cache[ck] = hit
                codes.append(hit)
            elif f_type == "datamatrix":
                c = _render_datamatrix_bytes(f_cfg, rec, dpi, right_boundary_dots, height_dots)
                codes.append((_erase_for_bitmap(c), c))
        out.extend(static_bars)
        for erase, c in codes:
            if erase:
                out.append(erase)
            out.append(c)
        out.append(print_cmd)
        return out

    flip = bool(template.get("rotate180"))

    # Порции нарастают (1, 4, затем _STREAM_CHUNK) для быстрого старта;
    # следующая прогревается фоном, пока текущая печатается.
    chunks = []
    pos = 0
    for size in (1, 4):
        if pos < len(records):
            chunks.append(records[pos:pos + size])
            pos += size
    while pos < len(records):
        chunks.append(records[pos:pos + _STREAM_CHUNK])
        pos += _STREAM_CHUNK

    with ThreadPoolExecutor(max_workers=1) as prefetch:
        pending = None
        for i, chunk in enumerate(chunks):
            if pending is not None:
                pending.result()
                pending = None
            elif i == 0:
                # Первая порция прогревается синхронно (пакетно быстрее, чем по символу).
                _prewarm_chunk(template, chunk)
            if i + 1 < len(chunks):
                nxt = chunks[i + 1]
                pending = prefetch.submit(_prewarm_chunk, template, nxt)
            for record in chunk:
                parts = _render_record(record)
                if flip:
                    parts = _flip180(parts, width_dots, height_dots, shift_x_dots, shift_ydown_dots)
                for part in parts:
                    yield part


def _flip180(parts: list, width_dots: int, height_dots: int, shift_x: int, shift_y: int) -> list:
    """Этикетка, повёрнутая на 180°: все поля собираются в один растр и
    переворачиваются. Ручное смещение принтера (уже в координатах полей)
    после поворота возвращается в прежнюю сторону — сдвиг на 2× смещения."""
    canvas, _clipped = render_tspl_preview_image(parts, width_dots, height_dots, scale=1)
    rot = canvas.rotate(180)
    if shift_x or shift_y:
        moved = Image.new("1", rot.size, 1)
        moved.paste(rot, (2 * shift_x, 2 * shift_y))
        rot = moved
    head = [p for p in parts if isinstance(p, str) and not p.startswith(("BAR ", "ERASE ", "PRINT"))]
    tail = [p for p in parts if isinstance(p, str) and p.startswith("PRINT")]
    return head + [image_to_tspl_bitmap(rot, 0, 0)] + tail


# ── Неизменная графика в памяти принтера (TSPL DOWNLOAD / PUTBMP) ──
# Состав, реквизиты, картинки на всех этикетках партии одинаковы, а это до 90%
# объёма задания. Со второй этикетки такие растры один раз загружаются в
# оперативную память принтера (DOWNLOAD … .BMP) и дальше печатаются по имени
# (PUTBMP): на большой этикетке принтер получает и разбирает в 10 раз меньше
# данных и не «задумывается» между этикетками. Включается настройкой принтера
# cacheGraphics (так же, как ZPL ~DG/^XG в zpl.py).
_BITMAP_HEAD_RE = re.compile(rb"BITMAP (\d+),(\d+),(\d+),(\d+),(\d+),")
_CACHE_MIN_BYTES = 512          # мелкие растры дешевле отправить как есть
_CACHE_MAX_BYTES = 768 * 1024   # предел занятой памяти принтера на партию
_CACHE_MIN_LABELS = 5           # на коротких партиях загрузка не окупается


def _bitmap_to_bmp(part: bytes):
    """TSPL BITMAP → (x, y, 1-битный файл BMP). None — не разобран.

    Биты те же (1 — белая точка): палитра BMP — 0 чёрный, 1 белый; строки
    BMP идут снизу вверх и добиваются до 4 байт белым."""
    m = _BITMAP_HEAD_RE.match(part)
    if not m:
        return None
    x, y, wb, h, _mode = (int(g) for g in m.groups())
    data = part[m.end():m.end() + wb * h]
    if wb <= 0 or h <= 0 or len(data) != wb * h:
        return None
    stride = (wb + 3) // 4 * 4
    pad = b"\xff" * (stride - wb)
    pixels = b"".join(data[r * wb:(r + 1) * wb] + pad for r in range(h - 1, -1, -1))
    off = 14 + 40 + 8
    bmp = (b"BM" + struct.pack("<IHHI", off + len(pixels), 0, 0, off)
           + struct.pack("<IiiHHIIiiII", 40, wb * 8, h, 1, 1, 0, len(pixels), 0, 0, 2, 2)
           + b"\x00\x00\x00\x00" + b"\xff\xff\xff\x00" + pixels)
    return x, y, bmp


def iter_tspl_print_parts(template: dict, records: list[dict], copies_per_record: int = 1):
    """Задание печати TSPL; при template["cacheGraphics"] неизменные растры
    уходят в память принтера один раз (см. выше). Без настройки — как есть."""
    parts = iter_tspl_parts(template, records, copies_per_record)
    total = len(records) * max(1, int(copies_per_record or 1))
    if not template.get("cacheGraphics") or total < _CACHE_MIN_LABELS:
        yield from parts
        return
    prev: list | None = None
    cached: dict[bytes, str] = {}   # растр → имя файла в памяти принтера
    checked = False
    cur: list = []
    for part in parts:
        cur.append(part)
        if not (isinstance(part, str) and part.startswith("PRINT")):
            continue
        if prev is not None and not checked:
            # Вторая этикетка: растры, совпавшие с первой, загружаем в принтер.
            checked = True
            same = {a for a in prev if isinstance(a, bytes) and len(a) >= _CACHE_MIN_BYTES} & \
                   {b for b in cur if isinstance(b, bytes)}
            used = 0
            for k, raster in enumerate(sorted(same, key=len, reverse=True)):
                conv = _bitmap_to_bmp(raster)
                if conv is None or used + len(conv[2]) > _CACHE_MAX_BYTES:
                    continue
                name = f"SGL{k:03d}.BMP"
                used += len(conv[2])
                cached[raster] = name
                yield f'DOWNLOAD "{name}",{len(conv[2])},'.encode("ascii") + conv[2] + b"\r\n"
        for p in cur:
            name = cached.get(p) if isinstance(p, bytes) and p else None
            if name:
                m = _BITMAP_HEAD_RE.match(p)
                yield f'PUTBMP {int(m.group(1))},{int(m.group(2))},"{name}"\n'
            else:
                yield p
        prev, cur = cur, []
    yield from cur
    # Освобождаем память принтера после партии.
    for name in cached.values():
        yield f'KILL "{name}"\n'


def build_tspl_parts(template: dict, records: list[dict], copies_per_record: int = 1) -> list:
    """iter_tspl_parts() списком — для предпросмотра и маленьких партий."""
    return list(iter_tspl_parts(template, records, copies_per_record))


def render_tspl_preview_image(parts: list, width_dots: int, height_dots: int, scale: int = 2) -> "tuple[Image.Image, bool]":
    """Растровый предпросмотр из тех же частей задания, что уходят на принтер
    (BITMAP и BAR), — чтобы не расходиться с печатью.

    Бит 0 — чёрный, 1 — белый. scale — увеличение для экрана.
    Возвращает (картинка, вышло_ли_поле_за_край)."""
    canvas = Image.new("1", (max(1, width_dots), max(1, height_dots)), 1)
    clipped = False
    for part in parts:
        if isinstance(part, (bytes, bytearray)):
            if _paste_bitmap_part(canvas, bytes(part)):
                clipped = True
        elif isinstance(part, str) and part.startswith("ERASE "):
            _erase_part(canvas, part)
        elif isinstance(part, str) and part.startswith("BAR "):
            if _draw_bar_part(canvas, part):
                clipped = True
    if scale > 1:
        canvas = canvas.resize((canvas.width * scale, canvas.height * scale), _NEAREST)
    return canvas, clipped


def _paste_bitmap_part(canvas: "Image.Image", part: bytes) -> bool:
    """Накладывает растр команды BITMAP на холст. True — поле вышло за границы."""
    if not part.startswith(b"BITMAP "):
        return False
    # Пять значений заголовка — до пятой запятой (в данных тоже бывают запятые).
    idx = len(b"BITMAP ")
    fields = []
    for _ in range(5):
        nxt = part.find(b",", idx)
        if nxt < 0:
            return False
        fields.append(part[idx:nxt])
        idx = nxt + 1
    try:
        x, y, width_bytes, height, _mode = (int(v) for v in fields)
    except ValueError:
        return False
    data = part[idx:idx + width_bytes * height]
    if len(data) < width_bytes * height or width_bytes <= 0 or height <= 0:
        return False
    img = Image.frombytes("1", (width_bytes * 8, height), bytes(data))
    # Через маску, чтобы белый фон не затирал соседние поля.
    mask = img.point(lambda p: 255 if p == 0 else 0).convert("1")
    canvas.paste(0, (x, y), mask)
    # За край считаем только чёрные точки: белые поля растра (дополнение ширины до
    # байта, тихая зона кода) за краем ничего не обрезают.
    bbox = mask.getbbox()
    if not bbox:
        return False
    return (x + bbox[0] < 0 or y + bbox[1] < 0 or x + bbox[2] > canvas.width
            or y + bbox[3] > canvas.height)


def _trim_bitmap_part(part):
    """BITMAP, обрезанный по чёрным точкам (координаты поправлены)."""
    if not isinstance(part, (bytes, bytearray)) or not part.startswith(b"BITMAP "):
        return part
    idx = len(b"BITMAP ")
    vals = []
    for _ in range(5):
        nxt = part.find(b",", idx)
        if nxt < 0:
            return part
        vals.append(part[idx:nxt])
        idx = nxt + 1
    try:
        x, y, width_bytes, h, mode = (int(v) for v in vals)
    except ValueError:
        return part
    data = bytes(part[idx:idx + width_bytes * h])
    if len(data) < width_bytes * h or width_bytes <= 0 or h <= 0:
        return part
    img = Image.frombytes("1", (width_bytes * 8, h), data)
    ink = ImageOps.invert(img.convert("L")).getbbox()
    if ink is None:
        return b""
    if ink == (0, 0, img.width, img.height):
        return part
    return image_to_tspl_bitmap(img.crop(ink), x + ink[0], y + ink[1], mode)


def _erase_for_bitmap(part) -> str:
    """Команда ERASE на прямоугольник растра BITMAP ("" — не растр)."""
    if not isinstance(part, (bytes, bytearray)) or not part.startswith(b"BITMAP "):
        return ""
    head = bytes(part[len(b"BITMAP "):len(b"BITMAP ") + 40]).split(b",")
    try:
        x, y, width_bytes, h = (int(v) for v in head[:4])
    except ValueError:
        return ""
    return f"ERASE {x},{y},{width_bytes * 8},{h}\n"


def _erase_part(canvas: "Image.Image", part: str) -> None:
    """Предпросмотр ERASE: белый прямоугольник."""
    try:
        x, y, w, h = (int(v) for v in part[len("ERASE "):].strip().split(","))
    except ValueError:
        return
    if w > 0 and h > 0:
        canvas.paste(1, (x, y, x + w, y + h))


def _draw_bar_part(canvas: "Image.Image", part: str) -> bool:
    """Закрашивает прямоугольник команды BAR. True — вышел за границы холста."""
    try:
        x, y, w, h = (int(v) for v in part[len("BAR "):].strip().split(","))
    except ValueError:
        return False
    if w <= 0 or h <= 0:
        return False
    canvas.paste(0, (x, y, x + w, y + h))
    return x < 0 or y < 0 or x + w > canvas.width or y + h > canvas.height


def assemble_preview(parts: list) -> str:
    """Текстовое представление задания для отладки; растр заменён плейсхолдером."""
    out = []
    for p in parts:
        if isinstance(p, (bytes, bytearray)):
            out.append(f"<BITMAP, {len(p)} байт>\n")
        else:
            out.append(str(p))
    return "".join(out)


