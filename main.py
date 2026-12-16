"""
SglMark — интеграция весов МАССА-К с СУЗ «Честный знак» (ЭЦП через CryptoPro CSP).

Точка входа; бизнес-логика — в модулях app/.
"""
from __future__ import annotations
import json
import logging
import os
import threading
import time
import uuid

# ── Только IPv4 и кэш DNS для urllib3 2.x в Docker ──
import socket
import urllib3.util.connection as _uc

_uc.HAS_IPV6 = False

# Кэш адресов с TTL: ГИС МТ/СУЗ за балансировщиком меняют IP.
_DNS_TTL_SEC = 300
_dns_cache: dict = {}


def _resolve(host):
    now = time.monotonic()
    cached = _dns_cache.get(host)
    if cached and now - cached[1] < _DNS_TTL_SEC:
        return cached[0]
    try:
        ip = socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
        _dns_cache[host] = (ip, now)
        return ip
    except (socket.gaierror, OSError, IndexError):
        # Сбой DNS — отдаём последний известный адрес.
        return cached[0] if cached else None


_orig_create = _uc.create_connection


def _patched_create(address, *args, **kwargs):
    host, port = address
    ip = _resolve(host)
    if ip:
        return _orig_create((ip, port), *args, **kwargs)
    return _orig_create(address, *args, **kwargs)


_uc.create_connection = _patched_create

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.concurrency import run_in_threadpool

from app.routers import (
    devices, suz_auth, suz_orders, suz_reports, catalog, downloads,
    history, val_sessions, users, pool, db_admin, logs, printers, labels,
    notifications, print_form, party_numbers, vetis, insights, val_drafts, shop_reports, withdraw_seq, tsd, tsd_admin, tsd_agg, system, terminals,
    aggregation, upd,
)
from app import websocket as ws_router_module

from app.services import circ_queue, gs_server
from app.core import cluster as _cluster, db as _db, tmpfiles
from app.core.logging_setup import setup_logging, get_logger
setup_logging()
log = get_logger("sglmark.main")

app = FastAPI(title="SglMark")


@app.exception_handler(Exception)
async def _json_error_handler(request: Request, exc: Exception):
    """Необработанное исключение — валидным JSON (фронтенд всегда вызывает .json()).

    Безопасность: клиенту — только код инцидента; текст ошибки со стеком — в журнал,
    чтобы наружу не уходили пути, SQL и ответы ГИС МТ."""
    incident = uuid.uuid4().hex[:8]
    log.error("Необработанная ошибка [%s] %s %s", incident, request.method, request.url.path,
              exc_info=exc)
    return JSONResponse(status_code=500, content={
        "ok": False,
        "incident": incident,
        "error": f"Внутренняя ошибка сервера. Код инцидента: {incident} — "
                 f"сообщите его администратору, подробности в журнале приложения.",
    })


# CORS нужен только при отдельном фронтенде: CORS_ORIGINS через запятую.
_cors_origins = [o.strip() for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip()]
if _cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=_cors_origins, allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def cluster_catch_up_middleware(request: Request, call_next):
    """Несколько процессов: перед запросом к API — изменения других процессов.
    При живом LISTEN sgl_sync частые GET без чужих уведомлений пропускают
    поход в БД и threadpool (см. cluster.needs_catch_up)."""
    if _db.CLUSTER and request.url.path.startswith("/api/"):
        is_write = request.method not in ("GET", "HEAD", "OPTIONS")
        if _cluster.needs_catch_up(is_write):
            await run_in_threadpool(_cluster.catch_up, is_write)
    return await call_next(request)


@app.middleware("http")
async def tsd_cors_middleware(request: Request, call_next):
    """Приложение ТСД открывает страницу из своего пакета (file://) и ходит
    к /api/tsd/* напрямую — для этих адресов разрешаем запросы с любого
    источника (вход — по ключу в заголовке, без cookie)."""
    if not request.url.path.startswith("/api/tsd/"):
        return await call_next(request)
    hdr = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
           "Access-Control-Allow-Headers": "Content-Type, X-TSD-Key, X-TSD-Id, X-TSD-Device, X-TSD-Ver, "
                                           "X-TSD-Model, X-TSD-Pending, X-TSD-Open",
           "Access-Control-Max-Age": "86400"}
    if request.method == "OPTIONS":
        return Response(status_code=204, headers=hdr)
    response = await call_next(request)
    response.headers.update(hdr)
    return response


# Кэш предсжатых .gz бандлов в памяти (0% CPU на повторное gzip-сжатие статики).
_GZ_ALLOWED = {
    "/css/app.min.css": "text/css; charset=utf-8",
    "/css/icons.min.css": "text/css; charset=utf-8",
    "/js/app-core.min.js": "application/javascript; charset=utf-8",
    "/js/app-ui.min.js": "application/javascript; charset=utf-8",
    "/tsd/tsd.css": "text/css; charset=utf-8",
    "/tsd/tsd.js": "application/javascript; charset=utf-8",
}
_gz_mem_cache: dict[str, tuple[float, bytes]] = {}
_STATIC_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")


@app.middleware("http")
async def no_cache_middleware(request: Request, call_next):
    path = request.url.path
    if request.method == "GET" and path in _GZ_ALLOWED and "gzip" in (request.headers.get("accept-encoding") or "").lower():
        gz_path = os.path.join(_STATIC_ROOT, path.lstrip("/").replace("/", os.sep) + ".gz")
        try:
            mt = os.path.getmtime(gz_path)
            hit = _gz_mem_cache.get(path)
            if not hit or hit[0] != mt:
                with open(gz_path, "rb") as f:
                    data = f.read()
                _gz_mem_cache[path] = (mt, data)
            else:
                data = hit[1]
            hdrs = {"Content-Encoding": "gzip", "Vary": "Accept-Encoding"}
            if request.query_params.get("v"):
                hdrs["Cache-Control"] = "public, max-age=31536000, immutable"
            return Response(content=data, media_type=_GZ_ALLOWED[path], headers=hdrs)
        except OSError:
            pass
    response = await call_next(request)
    if path.endswith((".html", "/")) or path == "/index.html":
        # Страница — всегда свежая: в ней ссылки на текущие версии файлов.
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    elif response.status_code == 200 and (
            (path.endswith((".min.js", ".min.css", "/tsd.js", "/tsd.css")) and request.query_params.get("v"))
            or path.startswith("/fonts/")):
        # Сборки с ?v=<хэш> и шрифты под тем же адресом не меняются — кэш навсегда.
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return response


# Сжатие ответов gzip; мельче 1 КБ не сжимаем.
# Уровень 4: сжатие втрое быстрее 6-го при почти том же размере — больше
# одновременных пользователей на тот же процессор.
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=4)


for _router in (
    devices.router,
    suz_auth.router,
    suz_orders.router,
    suz_orders.orders_router,
    suz_reports.router,
    catalog.router,
    downloads.router,
    history.router,
    val_sessions.router,
    users.router,
    pool.router,
    db_admin.router,
    logs.router,
    printers.router,
    labels.router,
    ws_router_module.router,
    print_form.router,
    notifications.router,
    party_numbers.router,
    vetis.router,
    insights.router,
    val_drafts.router,
    shop_reports.router,
    withdraw_seq.router,
    tsd.router,
    tsd.admin_router,
    tsd_admin.router,
    tsd_admin.req_router,
    tsd_agg.router,
    system.router,
    terminals.router,
    aggregation.router,
    upd.router,
):
    app.include_router(_router)


def _find_in_path(name: str) -> "str | None":
    """Путь к исполняемому файлу по имени, поиском в PATH (с PATHEXT в Windows).

    Не shutil.which: в Windows до Python 3.12 он ошибается с путеподобным аргументом.
    """
    if not name:
        return None
    exts = [""]
    if os.name == "nt":
        exts = [e for e in os.environ.get("PATHEXT", ".EXE;.BAT;.CMD").split(os.pathsep) if e] + [""]
    for directory in os.environ.get("PATH", "").split(os.pathsep):
        if not directory:
            continue
        for ext in exts:
            candidate = os.path.join(directory, name + ext)
            if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
                return candidate
    return None


@app.get("/api/health")
async def health():
    """Проверка работоспособности: живо ли приложение и на месте ли то, без
    чего молча ломается печать этикеток.

    Появилось после реального случая: в контейнере не оказалось ни одного
    шрифта, и весь текст на этикетках печатался пустым — графика при этом
    выходила нормально, так что выяснилось это только по напечатанной
    этикетке. Здесь обе внешние зависимости печати проверяются явно:
      * ghostscript — рисует DataMatrix, QR и штрихкоды;
      * шрифт с кириллицей — весь текст этикетки.
    Годится и для HEALTHCHECK в Dockerfile (см. там же): Portainer тогда
    показывает контейнер нездоровым, если приложение поднялось, но
    печатать по-настоящему не может.
    """
    checks = {}
    try:
        from app.services.dm_bitmap import resolve_font_path, gs_binary_path
        font = resolve_font_path("")
        checks["font"] = {"ok": bool(font), "path": font or "не найден"}
        # gs_binary_path может вернуть путеподобный объект — приводим к
        # строке сразу и с явным типом.
        gs_cmd: str = str(gs_binary_path() or "")
        # Значением может оказаться просто имя ("gs") — тогда искать его
        # надо в PATH, а не как файл по относительному пути.
        gs_found = gs_cmd if os.path.sep in gs_cmd else _find_in_path(gs_cmd)
        checks["ghostscript"] = {"ok": bool(gs_found and os.path.exists(gs_found)),
                                 "path": gs_found or (gs_cmd or "не найден")}
    except Exception as e:  # noqa: BLE001 — health не должен падать сам
        checks["print"] = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    try:
        from app.stores import state
        checks["db"] = {"ok": True, "users": len(state.users_db)}
    except Exception as e:  # noqa: BLE001
        checks["db"] = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    ok = all(c.get("ok") for c in checks.values())
    # Процесс и число процессов — для диагностики при нескольких рабочих процессах.
    # Сборка интерфейса — по ней видно, что на сервере именно новая версия.
    build = ""
    css_build = ""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "build-stamp.json"),
                  encoding="utf-8") as f:
            stamp = json.load(f)
            build = str(stamp.get("js/app-core.min.js") or "")[:10]
            css_build = str(stamp.get("css/app.min.css") or "")[:10]
    except (OSError, ValueError):
        pass
    return JSONResponse(status_code=200 if ok else 503,
                        content={"ok": ok, "build": build, "css": css_build, "checks": checks, "worker": os.getpid(),
                                 "workers": _db.WORKERS, "leader": _cluster.is_leader()})

# Прогрев Ghostscript: постоянный процесс рендера символики поднимается и
# разбирает библиотеку BWIPP (804 КБ PostScript, ~0,3 с) заранее, фоновым
# потоком, чтобы это время не пришлось на первую же напечатанную этикетку.
# Фоном, а не синхронно: приложение должно подниматься так же быстро, как
# и раньше, а печать всё равно доступна не в первую секунду после старта.
threading.Thread(target=gs_server.warmup, daemon=True).start()

# Временные файлы выгрузок (экспорт CSV, резервные копии, журнал) живут
# в data/tmp и удаляются сразу после отправки браузеру. Здесь подбираем
# то, что осталось от прерванных загрузок.
tmpfiles.startup_cleanup()

# Автообслуживание БД (ANALYZE + VACUUM) — фоновый поток: после чисток по
# срокам хранения PostgreSQL копит «мёртвые» строки. Отметка о последнем
# прогоне хранится в БД — перезапуски график не сбрасывают.
db_admin.start_db_maintenance()

# Ветеринарные документы «Меркурия» обновляются по расписанию, раз в час,
# а не при открытии раздела: см. start_vsd_sync().
vetis.start_vsd_sync()
# Резерв номеров партий — в базу раз в сутки (см. start_party_sync).
party_numbers.start_party_sync()
# Ввод в оборот, ждущий подтверждения нанесения (пакетная отправка).
circ_queue.start()


APP_DIR = os.path.dirname(os.path.abspath(__file__))
static_dir = os.path.join(APP_DIR, "static")
# Собранные стили/скрипты (*.min.css, *.min.js) — пересобрать, если
# исходники в static/css, static/js правили после сборки.
# tools/ — пакет (tools/__init__.py), импорт обычный, без правки sys.path.
try:
    from tools.build_static import ensure_built as _ensure_static
except ImportError as _e:  # нет tools/ (старый образ) — работает готовая сборка
    logging.getLogger("sglmark.static").warning("Проверка сборки статики пропущена: %s", _e)
    _ensure_static = None
if _ensure_static is not None:
    _ensure_static(logging.getLogger("sglmark.static"))
if os.path.exists(static_dir):
    app.mount("/", StaticFiles(directory=static_dir, html=True), name="static")

# Несколько рабочих процессов (serve.py, SGL_WORKERS): слушатель изменений
# других процессов и выбор ведущего для фоновых задач (app/core/cluster.py).
# Затем — разрешить запуск следующему процессу (запуск идёт по очереди).
_cluster.start()
_db.startup_done()
