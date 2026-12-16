"""Обмен с весами в фоновых потоках: загрузка КМ (файл/коды), выгрузка
результатов, выгрузка перед загрузкой. Эндпоинты — app/routers/downloads.py."""
from __future__ import annotations
import asyncio
import base64
import io
import re
import socket
import struct
import time
import uuid
from datetime import datetime

import openpyxl

from app.core.config import (
    DOWNLOADS_F, FILE_TYPES, MASK_ALL_OUT,
    CMD_RESET_FILES, CMD_DATA_FILE, CMD_REQ_UFILES, ACK_DATA_FILE,
    UFILE, ERR_UFILE, DATA_FILE_ERRORS, TZ,
)
from app.core import km_events
from app.core.db import save as _db_save
from app.core.logging_setup import get_logger
from app.core.oplog import log_op
from app.core.retention import prune_by_age
from app.services.scale_protocol import (
    ScaleTimeout, open_session, parse_out_text,
)
from app.core.tmpfiles import tmp_path, remove_quietly
from app.services.ws_manager import ws_mgr
from app.stores import state
from app.routers.pool import commit_reservation as pool_commit_reservation, release_reservation as pool_release_reservation

# Не "log": так называется колбэк вывода в интерфейс у фоновых задач ниже.
logger = get_logger("sglmark.downloads")


def _goods_is_weight(gtin: str) -> bool:
    """Весовой ли товар — по полю variableWeight карточки (весовой => есть AI 3103).

    Нет карточки — считаем штучным, чтобы не предупреждать попусту."""
    card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None)
    if not card:
        return False
    return str(card.get("variableWeight", "")).lower() == "true"

def goods_name_for_codes(codes) -> str:
    """Наименование товара по списку кодов маркировки.

    GTIN — 14 цифр после AI 01 в первом коде, имя — из каталога.
    Для журнала операций и уведомлений.
    """
    gtin = next((m.group(1) for m in (re.match(r"01(\d{14})", str(c)) for c in (codes or [])) if m), "")
    if not gtin:
        return "—"
    card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None)
    return (card or {}).get("name") or gtin


# ── Фоновые задачи обмена с весами ──
def _await_dfile_ack(sess, part_no, log):
    """Ответ именно на текущую часть файла.

    После повтора по таймауту весы могут прислать запоздавший ответ на прежнюю
    часть — пропускаем по номеру части в ответе (CMD_TCP_ACK_DFILE, п. 3.6).
    """
    for _ in range(4):
        body = sess.recv_packet()
        if body[0] == ACK_DATA_FILE and len(body) >= 6:
            _ft, _nums, cur = struct.unpack_from("<BHH", body, 1)
            if cur != part_no:
                log(f"   ↩️ Запоздавший ответ по части {cur}, пропускаю")
                continue
        return body
    return b"\xff"


def _send_lines_to_scale(dev, ft, fi, lines, log, prog, done):
    """Записывает файл для весов во временный каталог, передаёт и сразу удаляет —
    коды маркировки на диске сервера не остаются."""
    dat = tmp_path(f"{uuid.uuid4().hex[:12]}_{fi.dat_name}")
    try:
        with open(dat, "w", encoding="utf-8", newline="") as f:
            f.writelines(lines)
        _send_file_to_scale(dev, ft, dat, log, prog, done, len(lines))
    finally:
        remove_quietly(dat)


def _send_file_to_scale(dev, file_type, dat_path, log, prog, done, count):
    ft = FILE_TYPES[file_type]
    dm = ft.del_mask | MASK_ALL_OUT
    log("🗑 Очистка на весах...")
    sess = open_session(dev["ip"], dev["port"])
    if not sess:
        log("❌ Нет соединения")
        done(False, "Нет соединения")
        return
    try:
        sess.send(CMD_RESET_FILES, struct.pack("<I", dm))
        sess.recv_packet()
    except (OSError, socket.timeout):
        # Сброс файлов необязателен — сбой здесь не критичен.
        pass
    finally:
        sess.close()
    time.sleep(0.8)
    with open(dat_path, "rb") as f:
        fd = f.read()
    chunk = 1024
    total = (len(fd) + chunk - 1) // chunk
    log(f"📤 {len(fd)} байт ({total} частей)...")
    sess = open_session(dev["ip"], dev["port"])
    if not sess:
        log("❌ Нет соединения")
        done(False, "Нет соединения")
        return
    try:
        with sess:
            for i in range(total):
                piece = fd[i * chunk:(i + 1) * chunk]
                for attempt in range(3):
                    try:
                        sess.send(CMD_DATA_FILE,
                                  struct.pack("<BHHH", file_type, total, i + 1, len(piece)) + piece)
                        resp = _await_dfile_ack(sess, i + 1, log)
                        break
                    except ScaleTimeout:
                        if attempt < 2:
                            log(f"   ⏳ Таймаут, повтор {attempt + 2}/3...")
                            time.sleep(1)
                        else:
                            raise
                if resp[0] == ACK_DATA_FILE:
                    log(f"   ✅ {i + 1}/{total}")
                    prog((i + 1) / total, f"📤 {i + 1}/{total}")
                else:
                    c = resp[0]
                    log(f"   ❌ {DATA_FILE_ERRORS.get(c, hex(c))}")
                    done(False, DATA_FILE_ERRORS.get(c, hex(c)))
                    return
    except Exception as e:
        log(f"❌ {e}")
        done(False, str(e))
        return
    if sess.crc_errors:
        log(f"   ⚠️ Отброшено кадров с ошибкой CRC: {sess.crc_errors}")
    log("✅ Загрузка завершена!")
    prog(1.0, "✅ Загружено")
    done(True, f"Загружено {count} записей")


def upload_task(dev, ft, xlsx, sid, loop, user_login="", filename=""):
    lock = state.get_device_lock(dev["id"])
    if not lock.acquire(timeout=0.1):
        asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "done", "ok": False, "msg": "Весы заняты другим пользователем, попробуйте позже"}), loop)
        return
    try:
        _predownload(dev, sid, loop, user_login)
        _upload_task_body(dev, ft, xlsx, sid, loop, user_login, filename)
    finally:
        lock.release()


def _upload_task_body(dev, ft, xlsx, sid, loop, user_login="", filename=""):
    log_fn = lambda msg: asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "log", "msg": f"[{time.strftime('%H:%M:%S')}] {msg}"}), loop)
    prog_fn = lambda val, txt="": asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "progress", "val": val, "text": txt}), loop)
    done_fn = lambda ok, msg="": asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "done", "ok": ok, "msg": msg}), loop)
    fi = FILE_TYPES[ft]
    # openpyxl, а не pandas — без numpy в docker-образе.
    try:
        wb = openpyxl.load_workbook(io.BytesIO(xlsx), read_only=True, data_only=True)
        rows = [r[0] for r in wb.active.iter_rows(values_only=True)]
        wb.close()
    except Exception as e:
        log_fn(f"❌ {e}")
        done_fn(False, str(e))
        return
    lines = []
    errs = 0
    log_fn(f"📄 Тип {ft}: {fi.label}")
    for v in rows:
        if v is None or not str(v).strip():
            continue
        c = str(v).strip()
        pad = (4 - len(c) % 4) % 4
        try:
            lines.append(f"{base64.b64decode(c + '=' * pad).decode('utf-8', errors='ignore')};\r\n")
        except ValueError:
            # Некорректный base64 (binascii.Error — подкласс ValueError).
            errs += 1
    if not lines:
        log_fn("❌ Нет записей")
        done_fn(False, "Нет записей")
        return
    # Файл для весов — временный: удаляется сразу после передачи (_send_lines_to_scale)
    log_fn(f"✅ {fi.dat_name} — {len(lines)} зап.")
    # В журнал пишем здесь, а не в эндпоинте: товар известен только после разбора кодов.
    _goods = goods_name_for_codes([ln.rstrip(";\r\n") for ln in lines])
    km_events.add_many([ln.rstrip(";\r\n") for ln in lines], "scale_up", user_login,
                       f"{dev.get('name', '')} (из файла)")
    log_op(user_login, "Загрузка КМ в весы (файл)",
           f"{_goods}: {len(lines)} КМ → {dev.get('name', '')}"
           + (f" (файл {filename})" if filename else ""))
    _send_lines_to_scale(dev, ft, fi, lines, log_fn, prog_fn, done_fn)


def _predownload(dev, sid, loop, user_login="", ft=15):
    """Перед загрузкой КМ: если на весах остался файл результатов (прошлую партию
    не выгрузили), весы новую загрузку не примут — сначала выгружаем его.
    Вызывается под замком весов. Ошибка выгрузки загрузку не останавливает."""
    try:
        if not km_events.device_has_results(dev.get("name", "")):
            return
    except Exception as e:  # noqa: BLE001 — проверка вспомогательная
        logger.warning("Проверка файла результатов на весах не выполнена: %s", e)
        return
    log = lambda msg: asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "log", "msg": f"[{time.strftime('%H:%M:%S')}] {msg}"}), loop)
    log("📥 Прошлая партия с весов не выгружена — выгружаю перед загрузкой…")
    res = {}
    # Свой session_id: сообщения выгрузки не должны попасть в окно загрузки как её итог.
    try:
        _download_task_body(dev, ft, "pre-" + uuid.uuid4().hex, loop, "", user_login, "", "",
                            lambda ok, msg, dl_id: res.update(ok=ok, msg=msg, dl=dl_id))
    except Exception as e:  # noqa: BLE001
        res = {"ok": False, "msg": str(e)}
    if res.get("ok"):
        log(f"✅ Выгружено с весов: {res.get('msg', '')} — сохранено в «Последние выгрузки»")
        log_op(user_login, "Выгрузка с весов (авто перед загрузкой) — выполнена",
               f"Весы «{dev.get('name', '')}»: {res.get('msg', '')}")
    else:
        log(f"ℹ️ Выгрузка перед загрузкой: {res.get('msg') or 'нет данных'}")
        log_op(user_login, "Выгрузка с весов (авто перед загрузкой) — не выполнена",
               f"Весы «{dev.get('name', '')}»: {res.get('msg') or 'нет данных'}")


def upload_codes_task(dev, ft, codes, sid, loop, _task_id="", reservation_id="", actor=""):
    """Загрузка КМ в весы. _task_id не используется (задание закрывает фронтенд).

    reservation_id — бронь остатка: коды списываются перед отправкой на весы
    и не возвращаются, даже если загрузка оборвалась."""
    lock = state.get_device_lock(dev["id"])
    if not lock.acquire(timeout=0.1):
        # На весы ничего не ушло — бронь можно спокойно вернуть.
        if reservation_id:
            pool_release_reservation(reservation_id, actor, "весы заняты")
        asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "done", "ok": False, "msg": "Весы заняты другим пользователем, попробуйте позже"}), loop)
        return
    try:
        _predownload(dev, sid, loop, actor)
        # Списываем до отправки: весы могут принять часть файла и при сбое связи,
        # возврат в остаток дал бы повторную выдачу. Брони нет — ничего не шлём.
        if reservation_id:
            n = pool_commit_reservation(reservation_id, actor, "загрузка в весы")
            if n < len(codes):
                asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {
                    "type": "done", "ok": False,
                    "msg": "Коды больше не закреплены за этой загрузкой (бронь истекла). "
                           "На весы ничего не отправлено — начните загрузку заново."}), loop)
                return

        def _finish(ok, msg=""):
            if not ok and reservation_id:
                log_op(actor, "Загрузка в весы не завершена — коды списаны",
                       f"{len(codes)} КМ → {dev.get('name', '')}: {msg or 'ошибка загрузки'}")
                return (msg or "Ошибка загрузки") + ". Коды списаны из остатка — для повтора возьмите новые."
            return msg

        km_events.add_many(codes, "scale_up", actor, dev.get("name", ""))
        _upload_codes_task_body(dev, ft, codes, sid, loop, on_finish=_finish)
    finally:
        lock.release()


def _upload_codes_task_body(dev, ft, codes, sid, loop, on_finish=None):
    log_fn = lambda msg: asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "log", "msg": f"[{time.strftime('%H:%M:%S')}] {msg}"}), loop)
    prog_fn = lambda val, txt="": asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "progress", "val": val, "text": txt}), loop)
    def done_fn(ok, msg=""):
        # Сначала итог брони, потом done — фронтенд перечитает уже согласованный остаток.
        if on_finish:
            msg = on_finish(ok, msg) or msg
        asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "done", "ok": ok, "msg": msg}), loop)
    fi = FILE_TYPES[ft]
    log_fn(f"📄 {len(codes)} КМ ({fi.label})")
    lines = [f"{c};\r\n" for c in codes]
    if not lines:
        log_fn("❌ Нет кодов")
        done_fn(False, "Нет")
        return
    log_fn(f"✅ {fi.dat_name} — {len(lines)} КМ")
    _send_lines_to_scale(dev, ft, fi, lines, log_fn, prog_fn, done_fn)


def download_task(dev, ft, sid, loop, user_id="", user_login="", task_id="", production_date="", on_done=None):
    lock = state.get_device_lock(dev["id"])
    if not lock.acquire(timeout=0.1):
        if on_done:
            on_done(False, "Весы заняты другим пользователем, попробуйте позже", "")
        asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "done", "ok": False, "msg": "Весы заняты другим пользователем, попробуйте позже"}), loop)
        return
    try:
        _download_task_body(dev, ft, sid, loop, user_id, user_login, task_id, production_date, on_done)
    except Exception as e:  # noqa: BLE001 — итог автовыгрузки должен дойти до клиента
        if on_done:
            on_done(False, str(e), "")
        raise
    finally:
        lock.release()


def _download_task_body(dev, ft, sid, loop, user_id="", user_login="", task_id="", production_date="", on_done=None):
    log_fn = lambda msg: asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "log", "msg": f"[{time.strftime('%H:%M:%S')}] {msg}"}), loop)
    prog_fn = lambda val, txt="": asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "progress", "val": val, "text": txt}), loop)

    def done_fn(ok, msg="", download_id=""):
        if on_done:
            on_done(ok, msg, download_id)
        asyncio.run_coroutine_threadsafe(ws_mgr.send(sid, {"type": "done", "ok": ok, "msg": msg, "download_id": download_id}), loop)
    fi = FILE_TYPES[ft]
    log_fn(f"📥 Запрос {fi.out_name}")
    sess = open_session(dev["ip"], dev["port"])
    if not sess:
        log_fn("❌ Нет соединения")
        done_fn(False, "Нет соединения")
        return
    rcv = bytearray()
    try:
        with sess:
            for cn in range(1, 0xFFFF):
                sess.send(CMD_REQ_UFILES, struct.pack("<BHH", ft, 0, cn))
                body = sess.recv_packet()
                code = body[0]
                if code == UFILE and len(body) >= 8:
                    total_parts, cur_part, chunk_len = struct.unpack_from("<HHH", body, 2)
                    if cur_part != cn:
                        # Ответ по чужой части — переспрашиваем ту же.
                        log_fn(f"   ↩️ Ожидалась часть {cn}, пришла {cur_part} — повтор")
                        continue
                    rcv.extend(body[8:8 + chunk_len])
                    log_fn(f"   ✅ {cur_part}/{total_parts}")
                    prog_fn(cur_part / total_parts, f"📥 {cur_part}/{total_parts}")
                    if cur_part >= total_parts:
                        break
                elif code == ERR_UFILE:
                    log_fn("❌ Нет файла")
                    done_fn(False, "Нет файла")
                    return
                else:
                    log_fn(f"❌ Неожиданный ответ 0x{code:02X}")
                    break
    except Exception as e:
        log_fn(f"❌ {e}")
        done_fn(False, str(e))
        return
    if sess.crc_errors:
        log_fn(f"   ⚠️ Отброшено кадров с ошибкой CRC: {sess.crc_errors}")
    if not rcv:
        log_fn("❌ Пусто")
        done_fn(False, "Нет данных")
        return
    # Файл результатов разбирается в памяти: на диск сервера он не пишется,
    # записи выгрузки сохраняются в базе (downloads).
    log_fn(f"✅ {fi.out_name} ({len(rcv)} б)")
    try:
        lines, errs = parse_out_text(bytes(rcv).decode("utf-8-sig", errors="replace"))
    except Exception as e:
        log_fn(f"❌ {e}")
        done_fn(False, str(e))
        return
    if not lines:
        done_fn(False, "Нет данных")
        return
    dl_id = str(uuid.uuid4())
    records = []
    for line in lines:
        line = line.strip().rstrip(";")
        m = re.search(r'3103(\d{6})$', line)
        if m:
            w = int(m.group(1))
            code_short = line[:m.start()]
            code_full = code_short + "\x1d3103" + m.group(1)
            code_csv = line
        else:
            w = 0
            code_short = line
            code_full = line
            code_csv = line
        gm = re.match(r'01(\d{14})', code_short)
        gtin = gm.group(1) if gm else ""
        card = next((c for c in state.catalog_db if c.get("gtin") == gtin), None)
        records.append({
            "code": code_short, "codeFull": code_full, "codeCSV": code_csv, "weight": w, "gtin": gtin,
            "name": card.get("name", "") if card else "", "tnved": card.get("tnved", "") if card else "",
            "declaration": card.get("declaration", "") if card else "",
            "declarationDate": card.get("declarationDate", "") if card else "",
        })
    km_events.add_many([r["code"] for r in records], "scale_down", user_login, dev.get("name", ""),
                       weights={r["code"]: r["weight"] for r in records})
    entry = {
        "id": dl_id, "device": dev.get("name", ""), "fileType": ft, "count": len(records),
        "totalWeight": sum(r["weight"] for r in records), "records": records,
        "createdAt": datetime.now(TZ).isoformat(), "reportStatus": None, "circStatus": None,
        "user_id": user_id, "user_login": user_login, "task_id": task_id,
        "productionDate": production_date or "",
        "processed": False,
        "processedBy": "",
        "processedAt": "",
    }
    # Под замком: выгрузки идут из потоков разных весов параллельно.
    with state.downloads_lock:
        state.downloads_db.insert(0, entry)
        state.downloads_db[:] = state.downloads_db[:50]  # Keep last 50
        state.downloads_db[:] = prune_by_age(state.downloads_db, "createdAt")
        _db_save(DOWNLOADS_F, state.downloads_db)
    # Масса берётся из файла весов позиционно — при смене формата прошивки она
    # станет нулевой. Предупреждаем только по весовому товару.
    no_weight = sum(1 for r in records if not r["weight"] and _goods_is_weight(r.get("gtin", "")))
    if no_weight:
        log_fn(f"⚠️ Без массы: {no_weight} из {len(records)} — проверьте формат файла весов")
        logger.warning("Выгрузка %s: %d записей из %d без массы (файл %s)",
                       dl_id, no_weight, len(records), fi.out_name)
    log_fn(f"✅ {len(lines)} зап., ош: {errs}")
    prog_fn(1.0, f"✅ {len(lines)}")
    done_fn(True, f"{len(lines)} записей", dl_id)
