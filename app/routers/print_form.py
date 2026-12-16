"""Печатные формы по выгрузкам с весов и отчётам валидации.

HTML, а не PDF: «Сохранить как PDF» есть в диалоге печати браузера, а генератор
PDF со шрифтами под кириллицу не нужен. Страница самодостаточная — стили внутри.
"""
from __future__ import annotations
import html
from datetime import datetime

from fastapi import APIRouter
from fastapi.responses import HTMLResponse

from app.core.fastjson import FastRoute
from app.core.config import TZ
from app.core import unit_mass
from app.stores import state

router = APIRouter(route_class=FastRoute, prefix="/api/print-form", tags=["print-form"])

_CSS = """
/* Под чёрно-белую печать: без цветных заливок, различия — линиями и
   начертанием; серый только светлый (зебра), чтобы не тратить тонер. */
* { box-sizing: border-box }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact }
body { font: 12px/1.35 "Segoe UI", Arial, sans-serif; color: #000; margin: 0; padding: 28px 32px }
.hd { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px;
      padding-bottom: 8px; margin-bottom: 10px; border-bottom: 4px double #000 }
.hd .k { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: .14em; color: #555 }
h1 { font-size: 19px; margin: 1px 0 0; letter-spacing: -.01em; line-height: 1.15 }
.hd .sub { color: #444; font-size: 10.5px; text-align: right; white-space: nowrap; line-height: 1.4 }
.hd .sub b { color: #000 }
.empty { color: #555; font-style: italic }
/* Документы — таблицей: шапка повторяется на каждом листе */
table { width: 100%; border-collapse: collapse }
.docs th { font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .07em;
           color: #000; text-align: left; padding: 4px 6px;
           border-top: 1.5px solid #000; border-bottom: 1.5px solid #000 }
.docs td { padding: 3px 6px; border-bottom: .5px solid #9a9a9a; vertical-align: middle }
.docs tbody tr:last-child td { border-bottom: 1.5px solid #000 }
.docs tr { page-break-inside: avoid }
.docs tbody tr:nth-child(even) td { background: #f3f3f3 }
.docs .n { color: #555; width: 24px; font-variant-numeric: tabular-nums }
.docs .nm { font-weight: 700 }
.docs .g { font-family: Consolas, "Courier New", monospace; font-size: 11.5px; white-space: nowrap }
.docs .d { white-space: nowrap }
.num { text-align: right !important; white-space: nowrap; font-variant-numeric: tabular-nums }
.docs td.num { font-weight: 700; font-size: 12.5px }
/* Тип товара — мелким текстом без рамки: колонка узкая, место — наименованию */
.docs td.t { white-space: nowrap; width: 1%; font-size: 10px; color: #333 }
.docs th.t { width: 1% }
/* Итого — по типу товара и всего */
.total { margin-top: 10px; border: 1.5px solid #000; page-break-inside: avoid }
.total .t { padding: 4px 8px; font-weight: 800; font-size: 11px; text-transform: uppercase;
            letter-spacing: .1em; border-bottom: 1.5px solid #000 }
.total th { font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .07em;
            color: #333; text-align: left; padding: 3px 8px; border-bottom: .5px solid #9a9a9a }
.total td { padding: 3px 8px; border-bottom: .5px solid #9a9a9a }
.total td.num { font-weight: 700 }
.total tr.all td { border-top: 3px double #000; border-bottom: 0; font-weight: 800; font-size: 13px }
@media print {
  @page { margin: 10mm }
  body { padding: 0 1px }
  .noprint { display: none }
  thead { display: table-header-group }
  /* Документы идут подряд, а не по одному на страницу: их печатают
     пачкой за смену, и лист на каждую выгрузку — лишняя бумага. */
}
.noprint { margin-bottom: 18px }
.noprint button { font: inherit; font-weight: 600; padding: 8px 18px; cursor: pointer; border: 1.5px solid #000;
                  border-radius: 6px; background: #fff; color: #000 }
"""


def _e(v) -> str:
    return html.escape(str(v if v is not None else ""))


def _dmy(iso: str) -> str:
    """ISO-дата → ДД.ММ.ГГГГ; всё непонятное отдаём как есть."""
    s = str(iso or "")[:10]
    parts = s.split("-")
    return f"{parts[2]}.{parts[1]}.{parts[0]}" if len(parts) == 3 else s


# Формы нигде не сохраняются и собираются на лету; кэш запрещён, чтобы копия
# не оседала у браузера или прокси.
_NO_STORE = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
}


def _cols(items: list) -> tuple[bool, bool]:
    """Какие колонки нужны: масса (кг) и/или объём (л). Одна единица у всех
    документов — только её колонка."""
    vol = any(it["l"] for it in items)
    mass = any(it["kg"] or not it["l"] for it in items)
    return mass, vol


def _heads(mass: bool, vol: bool) -> str:
    return ('<th class="num">Масса, кг</th>' if mass else "") + ('<th class="num">Объём, л</th>' if vol else "")


def _page(title: str, rows: list[str], total: str = "", what: str = "Документ",
          cols: tuple = (True, False)) -> str:
    now = datetime.now(TZ).strftime("%d.%m.%Y %H:%M")
    if rows:
        body = f"""<table class="docs"><thead><tr><th>№</th><th>{_e(what)}</th><th class="t">Тип</th><th>GTIN</th>
<th>Дата пр-ва</th><th class="num">КМ</th>{_heads(*cols)}</tr></thead>
<tbody>{''.join(rows)}</tbody></table>
{total}"""
    else:
        body = '<p class="empty">Нет данных для печати</p>'
    return f"""<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<title>{_e(title)}</title><style>{_CSS}</style></head><body>
<div class="noprint"><button onclick="window.print()">🖨 Печать / сохранить в PDF</button></div>
<div class="hd"><div><div class="k">SglMark · печатная форма</div><h1>{_e(title)}</h1></div>
<div class="sub">Сформировано<br><b>{now}</b></div></div>
{body}
</body></html>"""


def _n(v: int) -> str:
    """Целое с пробелами по разрядам: 12 345."""
    return f"{v:,}".replace(",", "\u00a0")


def _kg(v: float) -> str:
    """Масса в кг: 1 234,567."""
    return f"{v:,.3f}".replace(",", "\u00a0").replace(".", ",")


_GT_LABEL = {"weight": "Переменный вес", "unit": "Фиксированный вес"}
_GT_SHORT = {"weight": "Перем. вес", "unit": "Фикс. вес"}


def _card_name(gtin: str) -> str:
    c = next((x for x in state.catalog_db if x.get("gtin") == gtin), None) if gtin else None
    return str((c or {}).get("name") or "")


def _row_gtin(r: dict) -> str:
    return str(r.get("gtin") or "") or unit_mass.gtin_of(r.get("code") or r.get("scanned") or "")


def _item(name: str, gtin: str, prod: str, count: int, grams: float, gtype: str) -> dict:
    """Строка формы. У штучного товара массы в коде нет — масса по карточке
    (вес нетто × количество), как в отчётах."""
    gtype = gtype or unit_mass.goods_type(gtin)
    if not grams and gtype != "weight":
        grams = unit_mass.unit_g(gtin) * count
    # Товар в объёме (мл, л в карточке): масса неизвестна — объём отдельно
    ml = unit_mass.unit_ml(gtin) * count if gtype != "weight" else 0.0
    return {"name": name or _card_name(gtin), "gtin": gtin, "prod": str(prod or "")[:10],
            "count": count, "kg": grams / 1000, "l": ml / 1000, "gt": gtype}


def _row(i: int, it: dict, cols: tuple = (True, False)) -> str:
    """Строка документа: наименование и тип товара, GTIN, дата производства,
    число кодов и масса. Таблицы кодов нет — их бывает больше сотни."""
    label = "Фикс. объём" if it["l"] else _GT_SHORT.get(it["gt"], "—")
    mc = f'<td class="num">{_kg(it["kg"]) if it["kg"] or not it["l"] else "—"}</td>' if cols[0] else ""
    vc = f'<td class="num">{_kg(it["l"]) if it["l"] else "—"}</td>' if cols[1] else ""
    return f"""<tr><td class="n">{i}</td>
<td><span class="nm">{_e(it['name'] or '— без наименования —')}</span></td>
<td class="t">{label}</td>
<td class="g">{_e(it['gtin'] or '—')}</td><td class="d">{_dmy(it['prod']) or '—'}</td>
<td class="num">{_n(it['count'])}</td>{mc}{vc}</tr>"""


def _sorted(items: list) -> list:
    """По умолчанию — по алфавиту (наименование), затем по дате производства."""
    return sorted(items, key=lambda it: ((it["name"] or "\uffff").lower(), it["prod"] or "9999", it["gtin"]))


def _total(items: list, what: str, cols: tuple = (True, False)) -> str:
    """Итого: отдельно товар с фиксированным и с переменным весом, затем всего;
    есть товар в объёме (мл, л) — ещё колонка «Объём, л»."""
    def q(v: float) -> str:
        return _kg(v) if v else "—"

    def line(label: str, part: list, cls: str = "") -> str:
        mc = f'<td class="num">{q(sum(x["kg"] for x in part))}</td>' if cols[0] else ""
        vc = f'<td class="num">{q(sum(x["l"] for x in part))}</td>' if cols[1] else ""
        return (f'<tr class="{cls}"><td>{label}</td><td class="num">{_n(len(part))}</td>'
                f'<td class="num">{_n(sum(x["count"] for x in part))}</td>{mc}{vc}</tr>')
    def kind(x: dict) -> str:
        return "vol" if x["l"] else x["gt"]
    names = {"unit": "Фиксированный вес", "vol": "Фиксированный объём", "weight": "Переменный вес"}
    rows = [line(names[k], [x for x in items if kind(x) == k]) for k in ("unit", "vol", "weight")
            if any(kind(x) == k for x in items)]
    other = [x for x in items if x["gt"] not in _GT_LABEL]
    if other:
        rows.append(line("Тип не указан", other))
    rows.append(line("Всего", items, "all"))
    return f"""<div class="total"><div class="t">Итого</div><table>
<thead><tr><th>Товар</th><th class="num">{_e(what)}</th><th class="num">КМ</th>{_heads(*cols)}</tr></thead>
<tbody>{''.join(rows)}</tbody></table></div>"""


def _download_item(d: dict) -> dict:
    # Наименование и GTIN лежат в записях выгрузки, а не в её шапке.
    recs = d.get("records") or []
    first = recs[0] if recs else {}
    gtin = str(d.get("gtin") or first.get("gtin") or "")
    return _item(str(d.get("name") or first.get("name") or ""), gtin, d.get("productionDate"),
                 int(d.get("count") or len(recs)), float(d.get("totalWeight") or 0), "")


def _session_item(s: dict, dl_dates: dict) -> dict:
    """Отчёт валидации: считаются отсканированные коды. Дата производства — из
    выгрузки (её могли поменять), иначе из отчёта."""
    rep = s.get("report") or []
    rows = [r for r in rep if r.get("scanned")]
    name = next((str(r.get("name")) for r in rep if r.get("name")), "") or str(s.get("dlName") or "")
    gtin = next((g for g in (_row_gtin(r) for r in rep) if g), "")
    gtype = next((r.get("goodsType") for r in rep if r.get("goodsType")), "") \
        or ("unit" if s.get("method") == "unit" else "")
    prod = dl_dates.get(str(s.get("dlId") or "")) or s.get("productionDate")
    return _item(name, gtin, prod, len(rows),
                 float(sum(r.get("weight") or 0 for r in rows)), gtype)


@router.get("/downloads", response_class=HTMLResponse)
def print_downloads(ids: str = ""):
    """Печатная форма по выгрузкам с весов. ids — список через запятую."""
    wanted = {i for i in ids.split(",") if i}
    items = _sorted([_download_item(d) for d in state.downloads_db if str(d.get("id")) in wanted])
    cols = _cols(items)
    return HTMLResponse(_page("Выгрузки с весов", [_row(i, it, cols) for i, it in enumerate(items, 1)],
                              _total(items, "Выгрузок", cols), "Товар", cols),
                        headers=_NO_STORE)


@router.get("/validation", response_class=HTMLResponse)
def print_validation(ids: str = ""):
    """Печатная форма по отчётам валидации."""
    wanted = {i for i in ids.split(",") if i}
    with state.downloads_lock:
        dl_dates = {str(d.get("id")): str(d.get("productionDate") or "")[:10]
                    for d in state.downloads_db if d.get("productionDate")}
    items = _sorted([_session_item(s, dl_dates) for s in state.val_sessions if str(s.get("id")) in wanted])
    cols = _cols(items)
    return HTMLResponse(_page("Отчёты валидации", [_row(i, it, cols) for i, it in enumerate(items, 1)],
                              _total(items, "Отчётов", cols), "Товар", cols),
                        headers=_NO_STORE)
