from __future__ import annotations
import asyncio
import re
import threading
import time
import uuid
from datetime import datetime

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool

from app.core.fastjson import FastRoute
from app.core.config import (
    DOWNLOADS_F, TZ,
)
from app.core import pool_store, val_codes
from app.core import km_events
from app.core.authz import require_role
from app.core.db import eph_get, eph_set, save_rows as _db_save_rows
from app.core.logging_setup import get_logger
from app.core.oplog import log_op
from app.core.retention import prune_by_age
from app.core.tmpfiles import temp_file_response, tmp_path
from app.services.scale_tasks import goods_name_for_codes, upload_task, upload_codes_task, download_task
from app.stores import state

logger = get_logger("sglmark.downloads")


router = APIRouter(route_class=FastRoute, tags=["downloads"])


# ── Эндпоинты ──
@router.post("/api/devices/{did}/upload")
async def upload(did: str, file: UploadFile = File(...), file_type: int = Form(15), session_id: str = Form(...), user_login: str = Form("")):
    dev = next((d for d in state.devices_db if d["id"] == did), None)
    if not dev:
        raise HTTPException(404)
    data = await file.read()
    loop = asyncio.get_event_loop()
    threading.Thread(target=upload_task,
                     args=(dev, file_type, data, session_id, loop, user_login, file.filename),
                     daemon=True).start()
    # Журнал пишет сама задача (_upload_task_body).
    return {"ok": True}


@router.post("/api/devices/{did}/upload_codes")
async def upload_codes(did: str, body: dict):
    dev = next((d for d in state.devices_db if d["id"] == did), None)
    if not dev:
        raise HTTPException(404)
    loop = asyncio.get_event_loop()
    codes = body.get("codes", [])
    reservation_id = (body.get("reservation_id") or "").strip()
    threading.Thread(target=upload_codes_task, args=(dev, body.get("file_type", 15), codes, body.get("session_id", ""), loop, body.get("task_id", ""), reservation_id, body.get("user_login", "")), daemon=True).start()
    log_op(body.get("user_login", ""), "Загрузка КМ в весы",
           f"{goods_name_for_codes(codes)}: {len(codes)} КМ → {dev.get('name', '')}")
    # Без брони (Excel и т.п.) убираем совпадения из остатка от двойной выдачи;
    # с бронью судьбу кодов решает upload_codes_task.
    if codes and not reservation_id:
        pool_store.remove_codes(codes)
    return {"ok": True}


@router.post("/api/devices/{did}/download")
async def download(did: str, body: dict):
    dev = next((d for d in state.devices_db if d["id"] == did), None)
    if not dev:
        raise HTTPException(404)
    loop = asyncio.get_event_loop()
    threading.Thread(target=download_task, args=(dev, body.get("file_type", 15), body.get("session_id", ""), loop, body.get("user_id", ""), body.get("user_login", ""), body.get("task_id", "")), daemon=True).start()
    log_op(body.get("user_login", ""), "Выгрузка с весов", f"Весы «{dev.get('name', '')}»")
    return {"ok": True}


# ── Автовыгрузка после валидации товара с переменным весом ──
# Оператор загрузил КМ в весы, взвесил и провалидировал — выгрузка с тех же
# весов запускается сама. Итог хранится в памяти, клиент его опрашивает.
# Итог хранится под ключом auto_dl:<token> (eph_get/eph_set): при нескольких
# процессах опрос клиента может прийти не туда, где идёт выгрузка.


def _auto_dl_set(token: str, value: dict) -> None:
    eph_set("auto_dl:" + token, value)


@router.post("/api/val-auto-download")
async def val_auto_download(body: dict):
    codes = [str(c) for c in (body.get("codes") or []) if c]
    login = str(body.get("user_login") or "")
    # Выгружать нужно, только если коды грузили в весы и их ещё не выгрузили.
    # Коды не из весов (напечатаны заранее и т.п.) или уже выгруженные — тихо пропускаем.
    st = km_events.scale_state(codes)
    if not st["uploaded"] or st["uploaded"] * 2 < st["total"]:
        return {"ok": False, "skip": True, "reason": "коды не загружались в весы"}
    if st["downloaded"] >= st["uploaded"]:
        return {"ok": False, "skip": True, "reason": "уже выгружено"}
    dev = next((d for d in state.devices_db if d.get("name") == st["device"]), None)
    if not dev:
        return {"ok": False, "error": f"Весы «{st['device']}» не найдены в настройках"}
    if state.get_device_lock(dev["id"]).locked():
        return {"ok": False, "error": f"Весы «{dev.get('name', '')}» заняты — выгрузите вручную позже"}
    token = uuid.uuid4().hex
    _auto_dl_set(token, {"status": "running", "device": dev.get("name", ""), "at": time.time()})

    dev_name = dev.get("name", "")
    goods = goods_name_for_codes(codes)

    def on_done(ok, msg, download_id):
        _auto_dl_set(token, {"status": "done", "success": bool(ok), "msg": msg, "downloadId": download_id,
                             "device": dev_name, "at": time.time()})
        log_op(login, "Выгрузка с весов (авто после валидации) — " + ("выполнена" if ok else "не выполнена"),
               f"Весы «{dev_name}»: {goods} — {msg}")

    loop = asyncio.get_event_loop()
    threading.Thread(target=download_task,
                     args=(dev, int(body.get("file_type") or 15), "auto-" + token, loop,
                           str(body.get("user_id") or ""), login, "", str(body.get("production_date") or ""), on_done),
                     daemon=True).start()
    log_op(login, "Выгрузка с весов (авто после валидации)",
           f"Весы «{dev_name}»: {goods}, провалидировано {len(codes)} КМ — запуск выгрузки")
    return {"ok": True, "token": token, "device": dev.get("name", "")}


@router.get("/api/val-auto-download/{token}")
def val_auto_download_status(token: str):
    st = eph_get("auto_dl:" + str(token))
    return {"ok": True, **st} if st else {"ok": False, "error": "Нет такой выгрузки"}


@router.get("/api/report/{dl_id}")
def get_report(dl_id: str):
    """Отчёт выгрузки CSV — собирается из базы (файлов выгрузок на диске нет)."""
    return download_raw_csv(dl_id)


@router.get("/api/downloads")
def list_downloads(user_id: str = ""):
    """Список выгрузок (без records для экономии). Параметр user_id — фильтр для оператора (только свои)."""
    items = state.downloads_db
    if user_id:
        items = [d for d in items if d.get("user_id") == user_id]
    return [{
        "id": d["id"], "device": d.get("device", ""), "fileType": d.get("fileType", 0), "count": d.get("count", 0),
        "totalWeight": d.get("totalWeight", 0), "createdAt": d.get("createdAt", ""),
        "reportStatus": d.get("reportStatus"), "circStatus": d.get("circStatus"),
        "user_id": d.get("user_id", ""), "user_login": d.get("user_login", ""), "task_id": d.get("task_id", ""),
        "gtin": d["records"][0].get("gtin", "") if d.get("records") else "",
        "name": d["records"][0].get("name", "") if d.get("records") else "",
        "productionDate": d.get("productionDate", ""),
        "processed": d.get("processed", False),
        "processedBy": d.get("processedBy", ""),
        "processedAt": d.get("processedAt", ""),
        "mergedCount": len(d.get("mergedFrom") or []),
    } for d in items]


@router.post("/api/downloads")
async def create_download(request: Request):
    # Тело — в рабочем потоке: замки и запись в базу не держат цикл событий.
    return await run_in_threadpool(_create_download, await request.json())


def _create_download(_body: dict):
    """Создать запись выгрузки вручную (из валидации)"""
    body = _body
    records = body.get("records", [])
    if not records:
        return {"ok": False, "error": "records обязателен"}
    dl_id = str(uuid.uuid4())
    entry = {
        "id": dl_id,
        "device": body.get("device", "Валидация"),
        "fileType": body.get("fileType", 0),
        "count": len(records),
        "totalWeight": sum(int(r.get("weight", 0)) for r in records),
        "records": records,
        "createdAt": datetime.now(TZ).isoformat(),
        "reportStatus": None, "circStatus": None,
    }
    with state.downloads_lock:
        state.downloads_db.insert(0, entry)
        state.downloads_db[:] = state.downloads_db[:50]
        state.downloads_db[:] = prune_by_age(state.downloads_db, "createdAt")
        _db_save_rows(DOWNLOADS_F, state.downloads_db, [dl_id])
    return {"ok": True, "id": dl_id}


def _code_key(r: dict) -> str:
    """Код КМ без GS — код с разделителем и без считается одним."""
    return str(r.get("code") or r.get("codeFull") or "").replace("\x1d", "").strip()


@router.post("/api/downloads/merge")
async def merge_downloads(request: Request):
    # Тело — в рабочем потоке: замки и запись в базу не держат цикл событий.
    return await run_in_threadpool(_merge_downloads, await request.json())


def _merge_downloads(_body: dict):
    """Объединить несколько выгрузок с весов в одну (правила как у /api/val-sessions/merge).

    Условия: один GTIN, одна дата производства, ни одна не обработана и не
    отправлена. Повторы КМ — needConfirm до confirm_duplicates, код остаётся
    один раз. Исходные выгрузки удаляются, их список — в mergedFrom."""
    body = _body
    ids = [str(i) for i in (body.get("ids") or [])]
    actor = str(body.get("actor") or "")
    confirm_duplicates = bool(body.get("confirm_duplicates"))
    require_role(actor, "admin")
    if len(set(ids)) < 2:
        return {"ok": False, "error": "Выберите минимум две выгрузки"}

    with state.downloads_lock:
        items = [d for d in state.downloads_db if str(d.get("id")) in ids]
        if len(items) != len(set(ids)):
            return {"ok": False, "error": "Часть выбранных выгрузок не найдена — обновите список"}

        busy = [d for d in items if d.get("processed") or d.get("reportStatus") or d.get("circStatus")]
        if busy:
            return {"ok": False, "error": "Уже обработаны или отправлены — объединять нельзя: "
                                          + ", ".join(_dl_title(d) for d in busy)}

        gtins = {r.get("gtin") or "" for d in items for r in (d.get("records") or [])}
        gtins.discard("")
        if len(gtins) != 1:
            return {"ok": False, "error": ("Разная номенклатура (GTIN): " + ", ".join(sorted(gtins)))
                    if gtins else "Не удалось определить номенклатуру"}

        dates: dict = {}
        for d in items:
            dates.setdefault(str(d.get("productionDate") or "")[:10], []).append(_dl_title(d))
        if "" in dates:
            return {"ok": False, "error": "Не указана дата производства: " + ", ".join(dates[""])}
        if len(dates) > 1:
            return {"ok": False, "error": "Дата производства не совпадает: "
                                          + "; ".join(f"{k} — {', '.join(v)}" for k, v in sorted(dates.items()))}
        prod_date = next(iter(dates))

        # От старой к новой — коды идут в том порядке, в каком снимались.
        items.sort(key=lambda d: str(d.get("createdAt") or ""))
        records: list = []
        seen: dict = {}
        cross_dups: list = []
        for d in items:
            title = _dl_title(d)
            for r in (d.get("records") or []):
                k = _code_key(r)
                if k and k in seen:
                    cross_dups.append({"code": k, "first": seen[k], "second": title})
                    continue
                if k:
                    seen[k] = title
                records.append(r)

        if cross_dups and not confirm_duplicates:
            return {"ok": False, "needConfirm": "duplicates", "duplicateCount": len(cross_dups),
                    "duplicates": cross_dups[:20], "totalAfterMerge": len(records)}

        devices = list(dict.fromkeys(str(d.get("device") or "") for d in items if d.get("device")))
        users = list(dict.fromkeys(str(d.get("user_login") or "") for d in items if d.get("user_login")))
        last = items[-1]
        merged = {
            "id": str(uuid.uuid4()),
            "device": ", ".join(devices),
            "fileType": next((d.get("fileType") for d in items if d.get("fileType")), 0),
            "count": len(records),
            "totalWeight": sum(int(r.get("weight") or 0) for r in records),
            "records": records,
            # Время последней из объединённых — место в списке не меняется.
            "createdAt": last.get("createdAt") or datetime.now(TZ).isoformat(),
            "reportStatus": None, "circStatus": None,
            "user_id": last.get("user_id", ""), "user_login": ", ".join(users),
            "task_id": "",
            "productionDate": prod_date,
            "processed": False, "processedBy": "", "processedAt": "",
            "merged": True,
            "mergedFrom": [{"id": d.get("id"), "device": d.get("device", ""), "count": d.get("count", 0),
                            "createdAt": d.get("createdAt", "")} for d in items],
        }
        drop = {str(d.get("id")) for d in items}
        state.downloads_db[:] = [d for d in state.downloads_db if str(d.get("id")) not in drop]
        state.downloads_db.append(merged)
        state.downloads_db.sort(key=lambda d: str(d.get("createdAt") or ""), reverse=True)
        _db_save_rows(DOWNLOADS_F, state.downloads_db, [merged["id"]])
    log_op(actor, "Объединены выгрузки с весов",
           f"{len(items)} шт. → {len(records)} КМ, дата производства {prod_date}"
           + (f", повторных КМ отброшено: {len(cross_dups)}" if cross_dups else ""))
    return {"ok": True, "id": merged["id"], "count": len(records), "duplicateCount": len(cross_dups)}


def _dl_title(d: dict) -> str:
    """Короткое имя выгрузки для сообщений: весы и время."""
    t = str(d.get("createdAt") or "")
    return f"{d.get('device') or 'выгрузка'} {t[:10]} {t[11:16]}".strip()


def _km_key24(code: str) -> str:
    """01+GTIN+21+серия (24 символа) без GS и без веса 3103 после GTIN —
    чтобы код без весового префикса совпал с тем же кодом с весом."""
    c = str(code or "").replace("\x1d", "").replace("\x1D", "").strip()
    m = re.match(r"^(01\d{14})3103\d{6}(21.*)$", c)
    if m:
        c = m.group(1) + m.group(2)
    return c[:24] if c.startswith("01") else ""


def _weight_from_code(code: str) -> int:
    m = re.search(r"3103(\d{6})", str(code or ""))
    return int(m.group(1)) if m else 0


# Короткий кэш найденных весов по 24-символьному ключу (ускоряет повторные и пакетные запросы).
_WEIGHT_CACHE_TTL = 60.0
_weight_cache: dict[str, tuple[float, int, str]] = {}
_weight_cache_lock = threading.Lock()


def _find_weights_batch(codes: list[str]) -> dict[str, dict]:
    """Пакетный поиск веса по списку кодов КМ за один проход по источникам."""
    now = time.monotonic()
    key_to_codes: dict[str, list[str]] = {}
    found: dict[str, dict] = {}
    missing: set[str] = set()

    for raw in codes:
        c = str(raw or "")
        key = _km_key24(c)
        if not key:
            continue
        key_to_codes.setdefault(key, []).append(c)

    if not key_to_codes:
        return {}

    with _weight_cache_lock:
        for key in key_to_codes:
            hit = _weight_cache.get(key)
            if hit and now - hit[0] < _WEIGHT_CACHE_TTL:
                found[key] = {"weight": hit[1], "source": hit[2]}
            else:
                missing.add(key)

    def _mark(km_key: str, weight_val: int, src: str) -> None:
        if km_key in missing and weight_val > 0:
            found[km_key] = {"weight": weight_val, "source": src}
            missing.discard(km_key)

    # 1. Выгрузки с весов (в памяти — быстрее всего)
    if missing:
        for d in state.downloads_db:
            for r in d.get("records", []):
                for fld in ("codeFull", "codeCSV", "code"):
                    rc = r.get(fld) or ""
                    if not rc:
                        continue
                    k = _km_key24(rc)
                    if k in missing:
                        w = int(r.get("weight") or 0) or _weight_from_code(rc)
                        if w:
                            _mark(k, w, "download")
                            break
                if not missing:
                    break
            if not missing:
                break

    # 2. Отчёты о нанесении: один проход по БД на всю пачку кодов
    if missing:
        try:
            from app.core import hist_store
            for rec in hist_store.list_docs("util", light=False):
                for c in (rec.get("codes") or rec.get("sntins") or []):
                    cs = c if isinstance(c, str) else str((c or {}).get("code") or "")
                    k = _km_key24(cs)
                    if k in missing:
                        w = _weight_from_code(cs)
                        if w:
                            _mark(k, w, "util")
                            if not missing:
                                break
                if not missing:
                    break
        except Exception as e:   # история недоступна — ищем дальше
            logger.warning("find-codes: история нанесения недоступна: %s", e)

    # 3. Отчёты валидации (по индексу кодов — только нужные сессии)
    if missing:
        src_sessions = state.val_sessions
        if val_codes.ready():
            want: set[str] = set()
            for k in missing:
                sample = key_to_codes[k][0]
                want.update(val_codes.sessions_by_code(sample))
            src_sessions = [s for s in state.val_sessions if str(s.get("id")) in want]
        for sess in src_sessions:
            for r in sess.get("report") or []:
                rc = str(r.get("code") or r.get("scanned") or "")
                if not rc:
                    continue
                k = _km_key24(rc)
                if k in missing:
                    w = int(float(r.get("weight") or 0)) or _weight_from_code(rc)
                    if w:
                        _mark(k, w, "validation")
                        if not missing:
                            break
            if not missing:
                break

    if found:
        ts = time.monotonic()
        with _weight_cache_lock:
            if len(_weight_cache) > 5000:
                _weight_cache.clear()
            for k, val in found.items():
                _weight_cache[k] = (ts, val["weight"], val["source"])

    out: dict[str, dict] = {}
    for k, orig_codes in key_to_codes.items():
        if k in found:
            for c in orig_codes:
                out[c] = found[k]
    return out


@router.get("/api/downloads/find-code")
def find_code_weight(code: str):
    """Вес кода КМ без AI 3103 — для «Вывода из оборота» товара с переменным весом."""
    res = _find_weights_batch([code]).get(str(code or ""))
    if res:
        return {"ok": True, "found": True, "weight": res["weight"], "source": res["source"]}
    return {"ok": True, "found": False}


@router.post("/api/downloads/find-codes")
async def find_codes_weight(request: Request):
    """Пакетный поиск веса сразу для списка кодов КМ (убирает N+1 при открытии отчёта магазина)."""
    body = await request.json()
    codes = body.get("codes") if isinstance(body, dict) else None
    if not isinstance(codes, list) or not codes:
        return {"ok": True, "items": {}}
    # Ограничение на один пакет для защиты памяти
    batch = [str(c) for c in codes[:2000] if c]
    items = await run_in_threadpool(_find_weights_batch, batch)
    return {"ok": True, "items": items}


@router.get("/api/downloads/{did}")
def get_download(did: str):
    d = next((x for x in state.downloads_db if x["id"] == did), None)
    if not d:
        raise HTTPException(404)
    return d


@router.delete("/api/downloads/{did}")
def del_download(did: str):
    with state.downloads_lock:
        state.downloads_db[:] = [x for x in state.downloads_db if x["id"] != did]
        _db_save_rows(DOWNLOADS_F, state.downloads_db, [])
    return {"ok": True}


@router.put("/api/downloads/{did}/records")
def update_download_records(did: str, body: dict):
    """Обновить записи выгрузки (после редактирования, добавления, удаления)"""
    with state.downloads_lock:
        d = next((x for x in state.downloads_db if x["id"] == did), None)
        if not d:
            raise HTTPException(404)
        records = body.get("records", [])
        d["records"] = records
        d["count"] = len(records)
        d["totalWeight"] = sum(int(r.get("weight", 0)) for r in records)
        if records:
            d["gtin"] = records[0].get("gtin", "")
            d["name"] = records[0].get("name", "")
        _db_save_rows(DOWNLOADS_F, state.downloads_db, [did])
    return {"ok": True}


@router.put("/api/downloads/{did}/production-date")
def set_download_production_date(did: str, body: dict):
    """Дата производства партии (может отличаться от даты выгрузки).

    Подставляется в «Отчёт о нанесении» и «Ввод в оборот» по этой выгрузке."""
    with state.downloads_lock:
        d = next((x for x in state.downloads_db if x["id"] == did), None)
        if not d:
            raise HTTPException(404)
        d["productionDate"] = str(body.get("productionDate", "")).strip()
        _db_save_rows(DOWNLOADS_F, state.downloads_db, [did])
        return {"ok": True, "productionDate": d["productionDate"]}


@router.put("/api/downloads/{did}/processed")
def set_download_processed(did: str, body: dict):
    """Пометка «обработана» (вручную или при сохранении отчёта валидации).

    Информационная: кто и когда; на статусы документов не влияет."""
    with state.downloads_lock:
        d = next((x for x in state.downloads_db if x["id"] == did), None)
        if not d:
            raise HTTPException(404)
        processed = bool(body.get("processed", False))
        d["processed"] = processed
        if processed:
            d["processedBy"] = str(body.get("processedBy", "")).strip()
            d["processedAt"] = datetime.now(TZ).isoformat()
        else:
            d["processedBy"] = ""
            d["processedAt"] = ""
        _db_save_rows(DOWNLOADS_F, state.downloads_db, [did])
        return {"ok": True, "processed": d["processed"], "processedBy": d["processedBy"], "processedAt": d["processedAt"]}


@router.get("/api/report/{dl_id}/data")
def get_report_data(dl_id: str):
    """Записи выгрузки из базы (downloads)."""
    d = next((x for x in state.downloads_db if x["id"] == dl_id), None)
    if not d:
        raise HTTPException(404)
    return {"ok": True, "records": d.get("records", [])}


@router.get("/api/report/{dl_id}/csv")
def download_raw_csv(dl_id: str):
    """Экспорт CSV в формате весов: КОД_ПОЛНЫЙ;

    Нужен codeFull с GS (\\x1d): у весового товара их два — после AI 21 и перед
    AI 3103. codeCSV (без GS) — устаревшее поле, только как запасной вариант."""
    d = next((x for x in state.downloads_db if x["id"] == dl_id), None)
    if not d:
        raise HTTPException(404)
    content = ""
    for rec in d.get("records", []):
        full = rec.get("codeFull") or rec.get("codeCSV") or rec.get("code", "")
        content += full + ";\r\n"
    # Временный файл удаляется сразу после отдачи (app/core/tmpfiles.py).
    path = tmp_path(f"export_{dl_id[:8]}.csv")
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(content)
    gtin = d["records"][0]["gtin"] if d.get("records") else "export"
    return temp_file_response(path, f"Отчёт_ЧЗ_{gtin}.csv", "text/csv; charset=utf-8")
