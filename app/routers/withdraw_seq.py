"""Нумерация первичного документа «Акт» при выводе из оборота.

Номер подставляется в форму «Вывод из оборота» по порядку: GET отдаёт
следующий номер (последний отправленный + 1), после успешной отправки
документа браузер фиксирует использованный номер (POST). Номер, введённый
вручную больше текущего, продолжает нумерацию с него.
"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Request

from app.core.fastjson import FastRoute
from app.core.authz import require_role
from app.core.config import WITHDRAW_SEQ_F
from app.core.db import load as _db_load, save as _db_save, write_lock

router = APIRouter(route_class=FastRoute, prefix="/api/withdraw-doc-seq", tags=["withdraw-doc-seq"])


def _last() -> int:
    data = _db_load(WITHDRAW_SEQ_F, {}) or {}
    try:
        return int(data.get("last") or 0)
    except (TypeError, ValueError):
        return 0


@router.get("")
def next_number(actor: str = ""):
    require_role(actor, "admin")
    return {"ok": True, "next": _last() + 1}


@router.post("")
async def commit_number(request: Request, actor: str = ""):
    """Номер использован в отправленном документе — следующий будет больше."""
    require_role(actor, "admin")
    body = await request.json()
    try:
        used = int(str(body.get("number") or "").strip())
    except ValueError:
        return {"ok": True, "next": _last() + 1}   # нечисловой номер нумерацию не двигает
    last = await asyncio.to_thread(_commit, used)
    return {"ok": True, "next": last + 1}


def _commit(used: int) -> int:
    # Прочитать-сравнить-сохранить под замком ключа: два одновременных акта
    # (в том числе из разных процессов) не откатят нумерацию назад.
    with write_lock("kv:" + WITHDRAW_SEQ_F):
        last = max(_last(), used)
        _db_save(WITHDRAW_SEQ_F, {"last": last})
    return last
