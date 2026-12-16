"""Шаблоны этикеток и печать партии по шаблону на термопринтер (TSPL/ZPL).

Шаблон хранится как JSON без валидации: генератор пропускает незнакомые поля
(формат — в app/services/tspl.py)."""
from __future__ import annotations
import base64
import itertools
import uuid
from io import BytesIO

from PIL import ImageOps

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.fastjson import FastRoute
from app.core.config import LABELS_F
from app.core.db import save as _db_save
from app.core.authz import require_role
from app.core.oplog import log_op
from app.core import km_events
from app.core.unit_mass import gtin_of
from app.routers.pool import commit_reservation
from app.services.dm_bitmap import render_barcode_bitmap, render_datamatrix_bitmap, render_qr_bitmap, render_text_bitmap
from app.services.printer_io import send_raw_stream
from app.services import printer_autocal
from app.services.tspl import (TEXT_PAD, assemble_preview, build_tspl_parts, datamatrix_info,
                               iter_tspl_print_parts, mm_to_dots, render_tspl_preview_image)
from app.services.zpl import iter_zpl_parts
from app.stores import state

router = APIRouter(route_class=FastRoute, prefix="/api/labels", tags=["labels"])


class TemplateIn(BaseModel):
    name: str
    widthMm: float = 58
    heightMm: float = 40
    dpi: int = 203
    fields: list = []
    # Перевернуть этикетку на 180° при печати (рулон выходит «вверх ногами»
    # относительно макета). Делается растром, настройки принтера не трогаем.
    rotate180: bool = False
    # id операторов с доступом; пусто — никому (админ видит всё).
    # None — не прислано: список доступа при сохранении не меняется.
    operators: list | None = None


@router.get("")
def get_templates(user_id: str = ""):
    """Список шаблонов этикеток: с user_id — только где он в operators[], без — все."""
    if user_id:
        return [t for t in state.labels_db if user_id in (t.get("operators") or [])]
    return state.labels_db


@router.get("/{tid}")
def get_template(tid: str):
    t = next((x for x in state.labels_db if x["id"] == tid), None)
    if not t:
        raise HTTPException(404)
    return t


@router.post("")
def add_template(t: TemplateIn, actor: str = ""):
    require_role(actor, "admin")
    tpl = {"id": str(uuid.uuid4()), "name": t.name, "widthMm": t.widthMm,
           "heightMm": t.heightMm, "dpi": t.dpi, "fields": t.fields, "rotate180": t.rotate180,
           "operators": t.operators or []}
    state.labels_db.append(tpl)
    _db_save(LABELS_F, state.labels_db)
    log_op(actor, "Создан шаблон этикетки", t.name)
    return tpl


@router.put("/{tid}")
def upd_template(tid: str, t: TemplateIn, actor: str = ""):
    require_role(actor, "admin")
    for tpl in state.labels_db:
        if tpl["id"] == tid:
            tpl.update(name=t.name, widthMm=t.widthMm, heightMm=t.heightMm, dpi=t.dpi, fields=t.fields,
                       rotate180=t.rotate180)
            if t.operators is not None:
                tpl["operators"] = t.operators
            _db_save(LABELS_F, state.labels_db)
            log_op(actor, "Изменён шаблон этикетки", t.name)
            return tpl
    raise HTTPException(404)


@router.delete("/{tid}")
def del_template(tid: str, actor: str = ""):
    require_role(actor, "admin")
    removed = next((t for t in state.labels_db if t["id"] == tid), None)
    state.labels_db[:] = [t for t in state.labels_db if t["id"] != tid]
    _db_save(LABELS_F, state.labels_db)
    if removed:
        log_op(actor, "Удалён шаблон этикетки", removed.get("name", tid))
    return {"ok": True}


@router.post("/{tid}/zpl")
def preview_zpl(tid: str, body: dict):
    """Текст команд принтера для одной записи (отладка), без печати.

    Путь /zpl исторический (на него завязан фронтенд); язык — по принтеру.
    printerId — размер/DPI берутся из настроек принтера, как при печати."""
    t = next((x for x in state.labels_db if x["id"] == tid), None)
    if not t:
        raise HTTPException(404)
    record, = _with_internal_ean13(t, [body.get("record") or {}])
    eff = _effective_template(t, body.get("printerId", ""), body.get("mediaName", ""))
    printer = next((d for d in state.printers_db if d["id"] == body.get("printerId", "")), None)
    lang = str((printer or {}).get("language") or "tspl").lower()
    if lang == "zpl":
        preview = "".join(iter_zpl_parts(eff, [record], 1))
        return {"ok": True, "zpl": preview, "language": "zpl"}
    parts = build_tspl_parts(eff, [record], 1)
    preview = assemble_preview(parts)
    return {"ok": True, "zpl": preview, "language": "tspl"}


MEDIA_FROM_TEMPLATE = "__template__"


def _effective_template(t: dict, printer_id: str, media_name: str = "") -> dict:
    """Шаблон с размером/DPI/полями из карточки принтера.

    Скорость и плотность не задаются: берутся из самого принтера.
    Смещение — ручная поправка из карточки принтера (не в предпросмотре).

    Значения шаблона — запасные, если принтер не выбран. media_name — сохранённый
    рулон принтера (PrinterIn.media), перекрывает его значения по умолчанию;
    MEDIA_FROM_TEMPLATE — размер этикетки из самого шаблона."""
    printer = next((p for p in state.printers_db if p["id"] == printer_id), None) if printer_id else None
    eff = dict(t)
    if printer:
        eff["widthMm"] = printer.get("widthMm") or t.get("widthMm") or 58
        eff["heightMm"] = printer.get("heightMm") or t.get("heightMm") or 40
        eff["dpi"] = printer.get("dpi") or t.get("dpi") or 203
        eff["marginLeftMm"] = printer.get("marginLeftMm") or 0
        eff["marginRightMm"] = printer.get("marginRightMm") or 0
        eff["offsetXMm"] = printer.get("offsetXMm") or 0
        eff["offsetYMm"] = printer.get("offsetYMm") or 0
        eff["cacheGraphics"] = bool(printer.get("cacheGraphics"))
        if media_name == MEDIA_FROM_TEMPLATE:
            # Размер этикетки — как в шаблоне (рулона такого размера в карточке принтера нет).
            eff["widthMm"] = t.get("widthMm") or eff["widthMm"]
            eff["heightMm"] = t.get("heightMm") or eff["heightMm"]
            eff["marginLeftMm"] = eff["marginRightMm"] = 0
        media = _find_media(printer, media_name)
        if media:
            eff["widthMm"] = media.get("widthMm") or eff["widthMm"]
            eff["heightMm"] = media.get("heightMm") or eff["heightMm"]
            # 0 — законное значение поля, поэтому не `or`.
            if media.get("marginLeftMm") is not None:
                eff["marginLeftMm"] = media["marginLeftMm"]
            if media.get("marginRightMm") is not None:
                eff["marginRightMm"] = media["marginRightMm"]
    else:
        eff["marginLeftMm"] = 0
        eff["marginRightMm"] = 0
        eff["offsetXMm"] = 0
        eff["offsetYMm"] = 0
        eff["cacheGraphics"] = False
    return eff


def _find_media(printer: dict, media_name: str) -> dict | None:
    if not media_name:
        return None
    return next((m for m in (printer.get("media") or []) if m.get("name") == media_name), None)


@router.post("/datamatrix-preview")
def datamatrix_preview(body: dict):
    """Предпросмотр DataMatrix (PNG и размер в мм) тем же кодом, что и печать.

    bwip-js в браузере не повторяет серверную расстановку FNC1/GS. Не требует
    сохранённого шаблона."""
    text = body.get("text", "")
    module_mm = float(body.get("moduleMm") or 0.3)
    dpi = int(body.get("dpi") or 203)
    if not text:
        return {"ok": False, "error": "Нет данных для отображения"}
    module_dots = max(1, round(module_mm / 25.4 * dpi))
    # Место до края этикетки: символ уменьшается так же, как при печати.
    to_dots = lambda mm: max(0, round(float(mm or 0) / 25.4 * dpi))
    try:
        # 0,255 мм — нижняя граница автоуменьшения, как на печати.
        auto_floor = min(module_dots, max(1, round(0.255 / 25.4 * dpi)))
        img = render_datamatrix_bitmap(
            text, module_dots, to_dots(body.get("maxWidthMm")), to_dots(body.get("maxHeightMm")),
            auto_floor,
        )
    except Exception as e:
        return {"ok": False, "error": str(e)}
    buf = BytesIO()
    img.save(buf, format="PNG")
    image_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {
        "ok": True,
        "imagePng": image_b64,
        "widthMm": round(img.width / dpi * 25.4, 2),
        "heightMm": round(img.height / dpi * 25.4, 2),
    }


@router.post("/field-preview")
def field_preview(body: dict):
    """Предпросмотр штрихкода, текста и QR тем же кодом, что и печать.

    Размер зависит от данных, модуля, подписи и шрифта — в браузере его не угадать."""
    ftype = body.get("type", "")
    dpi = int(body.get("dpi") or 203)
    text = body.get("text", "")
    if not text:
        return {"ok": False, "error": "Нет данных для отображения"}
    try:
        if ftype == "barcode":
            module_dots = max(1, round(float(body.get("moduleMm") or 0.25) / 25.4 * dpi))
            height_dots = max(1, round(float(body.get("heightMm") or 8) / 25.4 * dpi))
            # Параметры подписи — те же, что на печати.
            caption_dots = max(0, round(float(body.get("captionMm") or 0) / 25.4 * dpi))
            show_caption = body.get("showCaption")
            show_caption = True if show_caption is None else bool(show_caption)
            img = render_barcode_bitmap(text, body.get("symbology") or "code128", module_dots, height_dots,
                                        caption_dots, show_caption)
            if img is None:
                return {"ok": False, "error": "Не удалось построить штрихкод из этих данных"}
        elif ftype == "text":
            font_px = max(1, round(float(body.get("fontMm") or 4) / 25.4 * dpi))
            wrap_width_mm = body.get("wrapWidthMm")
            max_width_px = max(1, round(float(wrap_width_mm) / 25.4 * dpi)) if wrap_width_mm else None
            line_spacing = float(body.get("lineSpacing")) if body.get("lineSpacing") not in (None, "") else 0.1
            align = body.get("align") or "left"
            img = render_text_bitmap(text, font_px, body.get("fontFamily") or "", max_width_px, line_spacing, align,
                                      bool(body.get("bold")), bool(body.get("italic")), bool(body.get("underline")))
            # Рамка поля в редакторе — по самому тексту, без поля растра:
            # печать ставит текст в точку вставки так же (tspl.TEXT_PAD).
            if img.width > 2 * TEXT_PAD and img.height > 2 * TEXT_PAD:
                img = img.crop((TEXT_PAD, TEXT_PAD, img.width - TEXT_PAD, img.height - TEXT_PAD))
        elif ftype == "qr":
            module_dots = max(1, round(float(body.get("moduleMm") or 0.4) / 25.4 * dpi))
            img = render_qr_bitmap(text, module_dots)
            if img is None:
                return {"ok": False, "error": "Не удалось построить QR-код из этих данных"}
        else:
            return {"ok": False, "error": f"Неподдерживаемый тип поля: {ftype}"}
    except Exception as e:
        return {"ok": False, "error": str(e)}
    buf = BytesIO()
    img.save(buf, format="PNG")
    return {
        "ok": True,
        "imagePng": base64.b64encode(buf.getvalue()).decode("ascii"),
        "widthMm": round(img.width / dpi * 25.4, 2),
        "heightMm": round(img.height / dpi * 25.4, 2),
        # Границы краски внутри поля (без тихих зон и полей вокруг букв).
        **_ink_box_mm(img, dpi),
    }


def _ink_box_mm(img, dpi: int) -> dict:
    """Прямоугольник чёрных точек поля, мм от левого верхнего угла картинки.

    Редактор показывает фактическую область печати: у штрихкода в картинку
    входят белые тихие зоны."""
    bbox = ImageOps.invert(img.convert("L")).getbbox()
    if not bbox:
        return {"inkXMm": 0, "inkYMm": 0, "inkWidthMm": 0, "inkHeightMm": 0}
    return {
        "inkXMm": round(bbox[0] / dpi * 25.4, 2),
        "inkYMm": round(bbox[1] / dpi * 25.4, 2),
        "inkWidthMm": round((bbox[2] - bbox[0]) / dpi * 25.4, 2),
        "inkHeightMm": round((bbox[3] - bbox[1]) / dpi * 25.4, 2),
    }


@router.post("/{tid}/preview-image")
def preview_label_image(tid: str, body: dict):
    """PNG готовой этикетки для одной записи, из тех же частей задания, что идут на принтер.

    Параметры как у /zpl. Печать не запускается."""
    t = next((x for x in state.labels_db if x["id"] == tid), None)
    if not t:
        raise HTTPException(404)
    record, = _with_internal_ean13(t, [body.get("record") or {}])
    eff = _effective_template(t, body.get("printerId", ""), body.get("mediaName", ""))
    # Ручное смещение принтера и переворот в предпросмотре не показываем —
    # предпросмотр сверяют с макетом.
    eff = dict(eff, offsetXMm=0, offsetYMm=0, rotate180=False)
    dpi = int(eff.get("dpi") or 203)
    width_mm = float(eff.get("widthMm") or 58)
    height_mm = float(eff.get("heightMm") or 40)
    try:
        parts = build_tspl_parts(eff, [record], 1)
        img, clipped = render_tspl_preview_image(
            parts, mm_to_dots(width_mm, dpi), mm_to_dots(height_mm, dpi),
            scale=max(1, min(6, int(body.get("scale") or 2))),
        )
    except Exception as e:
        return {"ok": False, "error": str(e)}
    buf = BytesIO()
    img.save(buf, format="PNG")
    return {
        "ok": True,
        "imagePng": base64.b64encode(buf.getvalue()).decode("ascii"),
        "widthMm": round(width_mm, 2),
        "heightMm": round(height_mm, 2),
        "dpi": dpi,
        # Поле вышло за пределы этикетки (так же будет и на печати).
        "clipped": clipped,
        # DataMatrix: размер по шаблону, фактический и место до края (мм).
        "dm": _dm_info_safe(eff, record),
    }


def _dm_info_safe(eff: dict, record: dict) -> list:
    try:
        return datamatrix_info(eff, record)
    except (RuntimeError, OSError, ValueError):
        return []


# Этикетка коробки: поля, которые заполняет только раздел «Агрегация».
_BOX_BINDINGS = ("kitu", "boxCount", "boxWeight")


def _with_internal_ean13(t: dict, records: list) -> list:
    if not any(f.get("binding") == "internalEan13" for f in t.get("fields") or []):
        return records
    by_gtin = {}
    for card in state.catalog_db:
        gtin = str(card.get("gtin") or "").strip()
        if gtin:
            by_gtin.setdefault(gtin.zfill(14), card.get("internalEan13") or "")
    resolved = []
    for record in records:
        gtin = str(record.get("gtin") or "").strip() or gtin_of(record.get("code"))
        value = by_gtin.get(gtin.zfill(14)) if gtin else ""
        if value and not record.get("internalEan13"):
            record = dict(record, internalEan13=value)
        resolved.append(record)
    return resolved


def _empty_label_error(t: dict, records: list) -> str:
    """Текст ошибки, если этикетка выйдет пустой; '' — печатать можно.

    Пустая — нет ни постоянного содержимого (текст, линия, рисунок), ни данных
    для полей. Шаблон коробки без КИТУ в записи — отдельная подсказка."""
    fields = t.get("fields") or []
    if any(f.get("type") in ("line", "image") or (f.get("binding", "static") == "static" and f.get("text"))
           for f in fields):
        return ""
    bound = [f.get("binding") for f in fields if f.get("binding", "static") != "static"]
    if not bound:
        return "В шаблоне нет полей — этикетка будет пустой"
    for rec in records:
        if not any(str((rec or {}).get(b) or "").strip() for b in bound):
            if any(b in _BOX_BINDINGS for b in bound):
                return ("Это шаблон этикетки коробки (поле «Код коробки (КИТУ)») — печатайте его из раздела "
                        "«Агрегация» или включив «Коробки» на экране «Взвешивание»")
            return "Этикетка вышла бы пустой: для полей шаблона нет данных"
    return ""


@router.post("/{tid}/print")
def print_labels(tid: str, body: dict, actor: str = ""):
    """Печать партии: records — по записи на этикетку, printerId, copies — копий каждой.

    reservationId — бронь из «Остатка КМ»: коды списываются до отправки и не
    возвращаются даже при ошибке (принтер мог напечатать часть партии)."""
    t = next((x for x in state.labels_db if x["id"] == tid), None)
    if not t:
        raise HTTPException(404)
    printer_id = body.get("printerId", "")
    printer = next((p for p in state.printers_db if p["id"] == printer_id), None)
    if not printer:
        return {"ok": False, "error": "Принтер не выбран или не найден"}
    records = body.get("records") or []
    if not records:
        return {"ok": False, "error": "Нет записей для печати"}
    records = _with_internal_ean13(t, records)
    copies = int(body.get("copies") or 1)
    reservation_id = body.get("reservationId", "")
    empty_err = _empty_label_error(t, records)
    if empty_err:
        return {"ok": False, "error": empty_err}
    eff = _effective_template(t, printer_id, body.get("mediaName", ""))
    # Язык команд — из настроек принтера; ZPL строится из тех же частей, что TSPL.
    lang = str(printer.get("language") or "tspl").lower()
    # Списываем до отправки, чтобы коды не напечатались дважды.
    # Брони уже нет (истекла, коды могли уйти другому) — не печатаем.
    if reservation_id:
        n = commit_reservation(reservation_id, actor, "печать этикеток")
        if n < len(records):
            return {"ok": False, "error": "Коды для печати больше не закреплены за этим заданием "
                                          "(бронь истекла). Ничего не напечатано — нажмите «Печать» ещё раз."}
    parts = iter_zpl_parts(eff, records, copies) if lang == "zpl" else iter_tspl_print_parts(eff, records, copies)
    # Первое задание после включения принтера/простоя — сначала калибровка датчика.
    auto_cal = printer_autocal.needed(printer)
    if auto_cal:
        parts = itertools.chain([printer_autocal.calibrate_cmd(printer)], parts)
    # Для одиночной этикетки без автокалибровки (в т.ч. «Взвешивание и печать»)
    # удерживаем TCP-соединение с принтером до 20 с — убирает паузу на рукопожатие.
    use_keepalive = (len(records) == 1 and copies == 1 and not auto_cal)
    r = send_raw_stream(printer["ip"], printer["port"], parts, keep_alive=use_keepalive)
    printer_autocal.mark(printer, bool(r.get("ok")))
    if auto_cal and r.get("ok"):
        log_op(actor, "Автокалибровка датчика принтера", printer.get("name", "") or printer.get("ip", ""))
    if r["ok"]:
        # Коды из партии — в журнал событий КМ (история кода, расход по товару).
        _codes = []
        for x in records:
            for v in (x.values() if isinstance(x, dict) else []):
                if isinstance(v, str) and v.startswith("01") and len(v) >= 18:
                    _codes.append(v)
                    break
        km_events.add_many(_codes, "print", actor, printer.get("name", "") or printer.get("ip", ""))
        # В журнал — название товара (из партии или каталога по GTIN), не шаблона.
        goods = next((str(x.get("name")).strip() for x in records if x.get("name")), "")
        if not goods:
            gtin = next((str(x.get("gtin")).strip() for x in records if x.get("gtin")), "")
            card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None)
            goods = (card or {}).get("name") or gtin or "—"
        log_op(actor, "Печать этикеток",
               f"{goods}: {len(records)} шт. × {copies} "
               f"({t.get('name', tid)} → {printer.get('name', printer_id)})")
        out: dict = {"ok": True, "count": len(records) * copies}
        # Отчёт валидации — только после успешной печати, иначе в нанесение
        # ушли бы коды, которых нет на продукции.
        if body.get("makeValReport"):
            from app.routers.val_sessions import create_from_print
            try:
                out["valReport"] = create_from_print(
                    records, actor, str(body.get("userId") or ""),
                    printer.get("name", "") or printer.get("ip", ""), str(body.get("productionDate") or ""),
                    str(body.get("partyNumber") or ""))
            except Exception as e:  # noqa: BLE001 — печать уже прошла, отчёт не должен её «ронять»
                out["valReport"] = {"ok": False, "error": str(e)}
        return out
    if reservation_id:
        # Коды уже списаны и не возвращаются; фиксируем неудачное задание в журнале.
        log_op(actor, "Печать этикеток не завершена — коды списаны",
               f"{len(records)} КМ, первый {str(records[0].get('code') or '')[:31]}: {r.get('error') or 'ошибка печати'}")
        r = dict(r, error=(r.get("error") or "Ошибка печати")
                 + ". Коды этой партии списаны из остатка — для повтора возьмите новые.")
    return r
