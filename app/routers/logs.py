from __future__ import annotations
from datetime import datetime

from fastapi import APIRouter

from app.core.fastjson import FastRoute
from app.core.config import OPS_LOG_F, OPS_LOG_MAX, TZ
from app.core.db import load as _db_load, save as _db_save
from app.core.oplog import log_op, prune_old_logs
from app.core.tmpfiles import temp_file_response, tmp_path

router = APIRouter(route_class=FastRoute, prefix="/api/logs", tags=["logs"])


@router.get("")
def get_logs(limit: int = 200, q: str = ""):
    """Журнал операций, новые сверху. q — поиск по словам: запись подходит,
    если в ней (время, пользователь, действие, детали) есть ВСЕ слова,
    без учёта регистра. Ищется по всему журналу, а не по последним N."""
    log = prune_old_logs(_db_load(OPS_LOG_F, []))
    words = [w for w in (q or "").lower().replace("ё", "е").split() if w]
    if words:
        def hay(e):
            return " ".join(str(e.get(k, "") or "") for k in ("ts", "user", "action", "details")).lower().replace("ё", "е")
        log = [e for e in log if all(w in hay(e) for w in words)]
    return log[:max(1, min(limit, OPS_LOG_MAX))]


@router.get("/export")
def export_logs():
    """Выгрузка журнала операций в CSV (Excel-совместимый, с BOM для кириллицы)."""
    log = prune_old_logs(_db_load(OPS_LOG_F, []))
    lines = ["\ufeffДата и время;Пользователь;Действие;Детали"]  # noinspection SpellCheckingInspection
    for entry in log:
        ts = (entry.get("ts", "") or "").replace("T", " ")[:19]
        user = (entry.get("user", "") or "").replace(";", ",")
        action = (entry.get("action", "") or "").replace(";", ",")
        details = (entry.get("details", "") or "").replace(";", ",").replace("\n", " ")
        lines.append(f"{ts};{user};{action};{details}")
    csv_text = "\n".join(lines)

    # noinspection SpellCheckingInspection
    fname = f"sglmark_log_{datetime.now(TZ).strftime('%Y%m%d_%H%M%S')}.csv"
    # Временный файл: удаляется сразу после отдачи (см. app/core/tmpfiles.py).
    path = tmp_path(fname)
    with open(path, "w", encoding="utf-8") as f:
        f.write(csv_text)
    return temp_file_response(path, fname, "text/csv")


@router.delete("")
def clear_logs(actor: str = ""):
    _db_save(OPS_LOG_F, [])
    log_op(actor, "Очищен журнал операций", "")
    return {"ok": True}
