"""Растеризация текста для этикеток: подбор шрифта, перенос строк,
отрисовка в чёрно-белый растр. DataMatrix и штрихкоды — в dm_bitmap.py,
кэши — в raster_cache.py.
"""
from __future__ import annotations
import math
import os
from collections.abc import Callable
from functools import lru_cache

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

from app.core.logging_setup import get_logger

log = get_logger("sglmark.text_render")

_NEAREST = getattr(Image, "Resampling", Image).NEAREST
_LANCZOS = getattr(Image, "Resampling", Image).LANCZOS
_RENDER_CACHE_SIZE = 512

# Во сколько раз крупнее рисовать текст перед уменьшением (1 = выключить);
# выше 4 на 203 dpi не улучшает, только замедляет.
_TEXT_SUPERSAMPLE = 4
# Порог ч/б после уменьшения: 128 — «половина пикселя закрыта». Больше — жирнее буквы.
_TEXT_THRESHOLD = 128
# Мелкий текст (до этого кегля, точек) — рисуем сразу в 1 бит с хинтингом
# FreeType: штрихи встают по сетке точек принтера и получаются одинаковой
# толщины. Суперсэмплинг с порогом на мелком кегле даёт «то жирные, то тонкие»
# буквы. Крупный текст — по-прежнему суперсэмплинг (ровнее контуры).
# Раскладка для хинтинга — BASIC: позиции букв по хинтованным ширинам, иначе
# (RAQM) расстояния между буквами пляшут — «Мол око», «Г ОСТ».
_TEXT_HINT_MAX_PX = 26
# Весь хинтованный текст ставится по одной букве, и между соседними
# гарантируется хотя бы одна белая точка — иначе на термопечати соседние буквы
# сливаются (точка принтера чуть больше шага сетки).
# Самый мелкий (до 4,3 пт на 203 dpi) — штрих в 1 точку и свой шрифт (ниже).
_TEXT_GAP_MAX_PX = 12
# С 15 точек (~5,3 пт) хинтинг даёт одним буквам штрих в 1 точку, другим в 2
# («то жирные, то тонкие»). Вертикальные штрихи в 1 точку доводятся до 2, если
# рядом остаётся просвет: все буквы одной толщины. 4,5–5 пт (13–14 точек) —
# ровный штрих в 1 точку и так, их не утолщаем: закрылись бы просветы.
_TEXT_EVEN_MIN_PX = 15
# Для такого мелкого текста рубленые гарнитуры (Arial, Verdana, Tahoma, Calibri)
# заменяются на DejaVu Sans Condensed: у неё ручной хинтинг под мелкий кегль,
# а ширина строки почти как у Arial (переносы те же). Liberation на 8–11 точках
# превращает «в» в «z», «н» в «и».
_TINY_FONT_DIR = "/usr/share/fonts/truetype/dejavu/"
_TINY_FONT_FILES = {
    "regular": "DejaVuSansCondensed.ttf", "bold": "DejaVuSansCondensed-Bold.ttf",
    "italic": "DejaVuSansCondensed-Oblique.ttf", "bolditalic": "DejaVuSansCondensed-BoldOblique.ttf",
}


@lru_cache(maxsize=64)
def _resolve_font_path(font_family: str = "", bold: bool = False, italic: bool = False) -> str:
    """Путь к файлу шрифта для гарнитуры/начертания; кэшируется отдельно от размера.

    Неудачный truetype() на Linux обходит всё дерево шрифтов — дорого, поэтому
    перебор кандидатов делается один раз. "" — не найден, берётся встроенный шрифт PIL.
    """
    key = (font_family or "").strip().lower()
    variant = "bolditalic" if (bold and italic) else "bold" if bold else "italic" if italic else "regular"
    family_files = {
        "times new roman": {
            "regular": ["times.ttf", "Times New Roman.ttf", "Times_New_Roman.ttf"],
            "bold": ["timesbd.ttf", "Times_New_Roman_Bold.ttf"],
            "italic": ["timesi.ttf", "Times_New_Roman_Italic.ttf"],
            "bolditalic": ["timesbi.ttf", "Times_New_Roman_Bold_Italic.ttf"],
        },
        "courier new": {
            "regular": ["cour.ttf", "Courier New.ttf", "Courier_New.ttf"],
            "bold": ["courbd.ttf", "Courier_New_Bold.ttf"],
            "italic": ["couri.ttf", "Courier_New_Italic.ttf"],
            "bolditalic": ["courbi.ttf", "Courier_New_Bold_Italic.ttf"],
        },
        "verdana": {
            "regular": ["verdana.ttf", "Verdana.ttf"], "bold": ["verdanab.ttf", "Verdana_Bold.ttf"],
            "italic": ["verdanai.ttf", "Verdana_Italic.ttf"],
            "bolditalic": ["verdanaz.ttf", "Verdana_Bold_Italic.ttf"],
        },
        "tahoma": {
            # У Tahoma в Windows нет курсива — откат на bold/regular.
            "regular": ["tahoma.ttf", "Tahoma.ttf"], "bold": ["tahomabd.ttf"],
        },
        "calibri": {
            "regular": ["calibri.ttf", "Calibri.ttf"], "bold": ["calibrib.ttf"],
            "italic": ["calibrii.ttf"], "bolditalic": ["calibriz.ttf"],
        },
        "arial": {
            # Имена файлов Windows и пакета ttf-mscorefonts-installer (Docker).
            "regular": ["arial.ttf", "Arial.ttf"], "bold": ["arialbd.ttf", "Arial_Bold.ttf"],
            "italic": ["ariali.ttf", "Arial_Italic.ttf"], "bolditalic": ["arialbi.ttf", "Arial_Bold_Italic.ttf"],
        },
    }
    files = family_files.get(key) or {}
    candidates: list[str] = []
    serif_or_mono = key in ("times new roman", "courier new")
    arial_files = family_files["arial"]
    linux_family = {
        "times new roman": "LiberationSerif",
        "courier new": "LiberationMono",
    }.get(key, "LiberationSans")  # verdana/tahoma/calibri/arial → LiberationSans
    linux_suffix = {"bold": "-Bold", "italic": "-Italic", "bolditalic": "-BoldItalic"}.get(variant, "-Regular")
    liberation = "/usr/share/fonts/truetype/liberation/" + linux_family
    # Точное начертание важнее гарнитуры: своя гарнитура → Arial (для рубленых) →
    # Liberation того же начертания (метрически как Arial/Times/Courier, те же
    # переносы) и только потом упрощённое начертание (bold+italic → bold → regular).
    candidates.extend(files.get(variant, []))
    if not serif_or_mono:
        candidates.extend(arial_files.get(variant, []))
    candidates.append(liberation + linux_suffix + ".ttf")
    for v in ("bold" if "bold" in variant else None, "regular"):
        if v and v != variant:
            candidates.extend(files.get(v, []))
            if not serif_or_mono:
                candidates.extend(arial_files.get(v, []))
            candidates.append(liberation + ("-Bold" if v == "bold" else "-Regular") + ".ttf")
    candidates.extend(files.get("regular", []))
    # Последний рубеж, если Liberation не установлен.
    candidates.append("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold
                      else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    candidates.append("DejaVuSans.ttf")

    for name in candidates:
        try:
            ImageFont.truetype(name, 10)
            return name
        except OSError:
            continue
    return ""


@lru_cache(maxsize=256)
def _load_text_font(size_px: int, font_family: str = "", bold: bool = False, italic: bool = False,
                    basic_layout: bool = False) -> "ImageFont.FreeTypeFont | ImageFont.ImageFont":
    """Шрифт нужного кегля с поддержкой кириллицы.

    Кэшируется: truetype() каждый раз разбирает файл заново. Последний
    запасной вариант — встроенный шрифт PIL без кириллицы."""
    path = _resolve_font_path(font_family, bold, italic)
    if path:
        try:
            if basic_layout:
                return ImageFont.truetype(path, size_px, layout_engine=ImageFont.Layout.BASIC)
            return ImageFont.truetype(path, size_px)
        except OSError:
            pass
    return ImageFont.load_default()


@lru_cache(maxsize=64)
def _load_tiny_font(size_px: int, font_family: str = "", bold: bool = False, italic: bool = False):
    """Шрифт для самого мелкого текста; None — гарнитура с засечками/моноширинная
    или DejaVu Condensed не установлен (тогда обычный шрифт)."""
    if (font_family or "").strip().lower() in ("times new roman", "courier new"):
        return None
    # Настоящий шрифт Microsoft (Windows или ttf-mscorefonts-installer в Docker)
    # размечен вручную под мелкий кегль — печатаем им, без подмены.
    real = os.path.basename(_resolve_font_path(font_family, bold, italic)).lower()
    if real and not real.startswith(("liberation", "dejavu")):
        return None
    variant = "bolditalic" if (bold and italic) else "bold" if bold else "italic" if italic else "regular"
    for v in (variant, "bold" if bold else "regular", "regular"):
        try:
            return ImageFont.truetype(_TINY_FONT_DIR + _TINY_FONT_FILES[v], size_px,
                                      layout_engine=ImageFont.Layout.BASIC)
        except OSError:
            continue
    return None


def _text_width_px(draw: "ImageDraw.ImageDraw", s: str, font) -> int:
    """Ширина строки в пикселях для выбранного шрифта."""
    _left, _top, right, _bottom = draw.textbbox((0, 0), s, font=font)
    return int(math.ceil(right))


def _even_stems(im: Image.Image) -> None:
    """Горизонтальные отрезки краски в 1 точку удлиняет до 2 вправо, если за ними
    ещё 2 белые точки (просвет внутри буквы не закрывается)."""
    px = im.load()
    w, h = im.size
    for y in range(h):
        x = 0
        while x < w:
            if px[x, y] < 128:
                start = x
                while x < w and px[x, y] < 128:
                    x += 1
                if x - start == 1 and x + 1 < w and px[x, y] >= 128 and px[x + 1, y] >= 128:
                    px[x, y] = 0
                    x += 1
            else:
                x += 1


@lru_cache(maxsize=8192)
def _glyph_mono(font, ch: str, even: bool = False) -> tuple:
    """Одна буква в 1 бит: (картинка, сдвиг картинки, ширина шага, левый и правый
    столбец с краской относительно начала буквы или None).
    even — выровнять толщину штрихов (_even_stems)."""
    adv = font.getlength(ch)
    left, top, right, bottom = font.getbbox(ch, anchor="la")
    pad = 2
    w = max(1, right - min(0, left) + pad * 2 + (1 if even else 0))
    asc, desc = font.getmetrics()
    h = asc + desc + pad * 2
    im = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(im)
    d.fontmode = "1"
    ox = pad - min(0, left)
    d.text((ox, pad), ch, fill=0, font=font, anchor="la")
    if even:
        _even_stems(im)
    bbox = Image.eval(im, lambda p: 255 - p).getbbox()
    ink = (bbox[0] - ox, bbox[2] - 1 - ox) if bbox else None
    return im, ox, pad, adv, ink


def _gap_layout(line: str, font, even: bool = False) -> tuple[list[tuple[str, int]], int]:
    """Позиции букв строки с гарантированным зазором ≥1 точки; (позиции, ширина)."""
    pos: list[tuple[str, int]] = []
    x = 0.0
    prev_right = None
    right_edge = 0
    for ch in line:
        _im, _ox, _pad, adv, ink = _glyph_mono(font, ch, even)
        xi = round(x)
        if ink is not None:
            if prev_right is not None and xi + ink[0] < prev_right + 2:
                shift = prev_right + 2 - (xi + ink[0])
                x += shift
                xi += shift
            prev_right = xi + ink[1]
            right_edge = max(right_edge, prev_right + 1)
        pos.append((ch, xi))
        x += adv
    return pos, max(right_edge, round(x))


def _wrap_text_lines(text: str, font, max_width_px: int, draw: "ImageDraw.ImageDraw",
                     measure: Callable[[str], int] | None = None) -> list[str]:
    """Жадный перенос по словам под ширину в пикселях.

    Слово шире области режется по символам; \\n — граница абзаца.
    measure(s) — своя ширина строки (по умолчанию — по шрифту)."""
    if measure is None:
        def measure(s: str) -> int:
            return _text_width_px(draw, s, font)
    lines: list[str] = []
    for paragraph in text.split("\n"):
        words = paragraph.split(" ")
        current = ""
        for word in words:
            candidate = word if not current else current + " " + word
            w = measure(candidate)
            if w <= max_width_px or not current:
                current = candidate
            else:
                lines.append(current)
                current = word
            # Слово шире области — бинарный поиск наибольшего умещающегося префикса.
            while measure(current) > max_width_px and len(current) > 1:
                lo, hi, fit = 1, len(current), 1
                while lo <= hi:
                    mid = (lo + hi) // 2
                    if measure(current[:mid]) <= max_width_px:
                        fit, lo = mid, mid + 1
                    else:
                        hi = mid - 1
                lines.append(current[:fit])
                current = current[fit:]
        lines.append(current)
    return lines


@lru_cache(maxsize=_RENDER_CACHE_SIZE)
def render_text_bitmap(text: str, font_px: int, font_family: str = "", max_width_px: int | None = None,
                        line_spacing: float = 0.1, align: str = "left", bold: bool = False,
                        italic: bool = False, underline: bool = False) -> Image.Image:
    """Рендер текстового поля в растр.

    Текст рисуется картинкой, а не TSPL TEXT: кириллице нужен CODEPAGE,
    а он на прошивке принтера даёт рамки вокруг элементов.
    max_width_px — перенос по словам; line_spacing — в долях высоты шрифта.
    align — выравнивание строк друг относительно друга; холст плотно облегает
    текст, положение блока (с учётом поворота) считает tspl._render_text_bytes.
    bold/italic — настоящий файл начертания; ч/б — порогом, без дизеринга."""
    hinted = font_px <= _TEXT_HINT_MAX_PX
    font = None
    if font_px <= _TEXT_GAP_MAX_PX:
        font = _load_tiny_font(max(6, font_px), font_family, bold, italic)
    # Высота строки — по основному шрифту (как в редакторе), даже если мелкий
    # текст рисуется DejaVu: у неё строка выше.
    metrics_font = _load_text_font(max(6, font_px), font_family, bold, italic, hinted)
    if font is None:
        font = metrics_font
    probe = Image.new("L", (10, 10), 255)
    draw = ImageDraw.Draw(probe)
    gap = hinted and hasattr(font, "getbbox") and hasattr(font, "getmetrics")
    even = gap and font_px >= _TEXT_EVEN_MIN_PX
    measure = (lambda s: _gap_layout(s, font, even)[1]) if gap else None
    if max_width_px and max_width_px > 0:
        lines = _wrap_text_lines(text, font, max_width_px, draw, measure)
    else:
        lines = [text]
    # Высота строки — из метрик шрифта, не по bbox (иначе интервал неровный).
    try:
        ascent, descent = metrics_font.getmetrics()
        line_h = ascent + descent
    except AttributeError:
        # Встроенный битмап-шрифт PIL метрик не отдаёт.
        ascent, line_h = font_px, round(font_px * 1.2)
    # Интервал может быть отрицательным (плотнее обычного), но не меньше 0,5 строки.
    line_step = max(1, round(line_h * 0.5), line_h + round(font_px * line_spacing))
    if gap:
        layouts = [_gap_layout(ln, font, even) if ln else ([], 0) for ln in lines]
        widths = [lw for _p, lw in layouts]
        line_w = max(widths, default=1) or 1
        return _compose_gap_lines(lines, layouts, widths, line_w, line_h, line_step, align,
                                  font, even, underline, ascent, font_px)
    widths = [_text_width_px(draw, ln, font) if ln else 0 for ln in lines]
    line_w = max(widths, default=1) or 1
    total_h = max(1, line_step * (len(lines) - 1) + line_h)
    # Суперсэмплинг; разметка считается в целевом размере, чтобы переносы
    # совпадали с редактором.
    ss = 1 if hinted else _TEXT_SUPERSAMPLE
    canvas_w, canvas_h = max(1, line_w) + 4, total_h + 4
    big_font = _load_text_font(max(6, font_px) * ss, font_family, bold, italic) if ss > 1 else font
    canvas = Image.new("L", (canvas_w * ss, canvas_h * ss), 255)
    draw = ImageDraw.Draw(canvas)
    if ss == 1:
        draw.fontmode = "1"   # без сглаживания: хинтинг FreeType, чёткий 1 бит
    for i, ln in enumerate(lines):
        if ln:
            line_w_i = widths[i]
            if align == "center":
                x_off = 2 + (line_w - line_w_i) // 2
            elif align == "right":
                x_off = 2 + (line_w - line_w_i)
            else:
                x_off = 2
            # anchor="la" — от верхнего левого угла метрик, не от bbox букв.
            draw.text((x_off * ss, (2 + i * line_step) * ss), ln, fill=0, font=big_font, anchor="la")
            if underline:
                underline_y = 2 + i * line_step + ascent + max(1, round(font_px * 0.08))
                thickness = max(1, round(font_px * 0.06))
                draw.rectangle(
                    [x_off * ss, underline_y * ss,
                     (x_off + line_w_i) * ss, (underline_y + thickness) * ss - 1], fill=0,
                )
    if ss > 1:
        # BOX, а не LANCZOS: нужна доля покрытия; LANCZOS утолщает штрихи.
        canvas = canvas.resize((canvas_w, canvas_h), Image.Resampling.BOX)
        return canvas.point(lambda p: 255 if p > _TEXT_THRESHOLD else 0).convert("1")
    return canvas.point(lambda p: 255 if p > 128 else 0).convert("1")


def _lines_touch(upper: Image.Image, lower: Image.Image, step: int) -> bool:
    """Краска нижней строки ближе 1 точки к краске верхней при сдвиге step."""
    h = upper.height
    if step >= h:
        return False
    grown = upper.crop((0, step, upper.width, h)).filter(ImageFilter.MaxFilter(3))
    part = lower.crop((0, 0, lower.width, h - step))
    return ImageChops.multiply(grown, part).getbbox() is not None


def _compose_gap_lines(lines, layouts, widths, line_w, line_h, line_step, align,
                       font, even, underline, ascent, font_px) -> Image.Image:
    """Хинтованный текст: строки по буквам; при плотном интервале строки
    раздвигаются ровно настолько, чтобы между ними осталась белая точка
    (хвосты «у», «д» не слипаются с верхом следующей строки). Шаг один на весь
    блок — расстояние между строками одинаковое."""
    canvas_w = max(1, line_w) + 4
    img_h = line_h + 4
    imgs = []
    for i, ln in enumerate(lines):
        im = Image.new("L", (canvas_w, img_h), 0)   # 255 — краска
        if ln:
            if align == "center":
                x_off = 2 + (line_w - widths[i]) // 2
            elif align == "right":
                x_off = 2 + (line_w - widths[i])
            else:
                x_off = 2
            for ch, gx in layouts[i][0]:
                g_im, g_ox, g_pad, _adv, ink = _glyph_mono(font, ch, even)
                if ink is not None:
                    im.paste(255, (x_off + gx - g_ox, 2 - g_pad), ImageOps.invert(g_im))
            if underline:
                uy = 2 + ascent + max(1, round(font_px * 0.08))
                th = max(1, round(font_px * 0.06))
                ImageDraw.Draw(im).rectangle([x_off, uy, x_off + widths[i], uy + th - 1], fill=255)
        imgs.append(im)
    step = line_step
    while step < img_h and any(_lines_touch(imgs[i - 1], imgs[i], step) for i in range(1, len(imgs))):
        step += 1
    canvas = Image.new("L", (canvas_w, step * (len(lines) - 1) + img_h), 0)
    for i, im in enumerate(imgs):
        canvas.paste(255, (0, i * step), im)
    return canvas.point(lambda p: 0 if p > 127 else 255).convert("1")


class DataMatrixRenderError(RuntimeError):
    """Ошибка рендера DataMatrix с понятным советом вместо исключений treepoem/Ghostscript."""
