"""Общий запрет для отчётов (браузер, ТСД, сервер — одинаково): товар
должен быть в «Каталоге товаров». Даты (производства, вывода из оборота)
можно ставить любые, в том числе будущие."""
from __future__ import annotations

from app.stores import state


def catalog_gtins() -> set:
    return {str(c.get("gtin") or "").zfill(14) for c in (state.catalog_db or []) if c.get("gtin")}


def unknown_gtins(gtins) -> list:
    """GTIN, которых нет в «Каталоге товаров» (по порядку, без повторов)."""
    known = catalog_gtins()
    out = []
    for g in gtins:
        g = str(g or "").zfill(14)
        if g and g not in known and g not in out:
            out.append(g)
    return out


def unknown_error(gtins) -> str:
    miss = unknown_gtins(gtins)
    if not miss:
        return ""
    more = f" и ещё {len(miss) - 1}" if len(miss) > 1 else ""
    return f"Товара с GTIN {miss[0]}{more} нет в «Каталоге товаров» — добавьте карточку или уберите эти коды"
