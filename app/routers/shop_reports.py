"""Отчёты магазина о выводе из оборота.

Пользователь с ролью «Магазин» сканирует коды и сохраняет отчёт — без подписи
и без устройств. Отчёт хранит КПП и ФИАС ID места деятельности магазина (из
его учётной записи). Администратор открывает отчёт в «Выводе из оборота»:
коды, причина, дата, КПП и ФИАС подставляются, он подписывает и отправляет
документ в ГИС МТ, после чего отчёт помечается отправленным.
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, Request

from app.core import cluster
from app.core.fastjson import FastRoute
from app.core import withdraw_rules as wr
from app.core.authz import require_role
from app.core.config import SHOP_REPORTS_F, TZ, SHOP_REPORTS_KEEP_DAYS
from app.core.db import load as _db_load, save as _db_save, save_rows as _db_save_rows
from app.core.oplog import log_op
from app.core.retention import parse_ts, prune_by_age
from app.core.logging_setup import get_logger
from app.stores import state

log = get_logger("sglmark.shop_reports")

router = APIRouter(route_class=FastRoute, prefix="/api/shop-reports", tags=["shop-reports"])

# Причины, доступность по группам, цена и место деятельности — общие правила
# документа «Вывод из оборота» (app/core/withdraw_rules.py, их же видит интерфейс).
ACTIONS = wr.ACTIONS

# Код маркировки: 01 + GTIN14 + [3103 вес] + 21 + серия (+ крипто-хвост по желанию).
_CODE_RE = re.compile(r"^01\d{14}(?:3103\d{6})?21.+")

_reports: list = _db_load(SHOP_REPORTS_F, []) or []


def _prune() -> int:
    """Отчёты хранятся SHOP_REPORTS_KEEP_DAYS дней с создания (и отправленные,
    и неотправленные), затем удаляются. Возвращает число удалённых."""
    kept = prune_by_age(_reports, "createdAt", SHOP_REPORTS_KEEP_DAYS)
    removed = len(_reports) - len(kept)
    if removed:
        _reports[:] = kept
        _db_save(SHOP_REPORTS_F, _reports)
        log.info("Отчёты магазинов: удалено %d старше %d дней", removed, SHOP_REPORTS_KEEP_DAYS)
    return removed


def reload() -> None:
    """Перечитать отчёты из базы (восстановление копии, изменения из другого процесса)."""
    _reports[:] = _db_load(SHOP_REPORTS_F, []) or []


cluster.bind_list(SHOP_REPORTS_F, lambda: _reports)
cluster.on_full_reload(reload)


def _save(ids: list[str] | None = None) -> None:
    kept = prune_by_age(_reports, "createdAt", SHOP_REPORTS_KEEP_DAYS)
    dropped = len(kept) != len(_reports)
    _reports[:] = kept
    if ids is not None and not dropped:
        _db_save_rows(SHOP_REPORTS_F, _reports, ids)
    else:
        _db_save(SHOP_REPORTS_F, _reports)


_prune()


def _user(actor: str) -> dict:
    u = next((x for x in state.users_db if x.get("login") == actor), None)
    if not u:
        raise HTTPException(status_code=403, detail="Пользователь не найден")
    return u


def _key24(code: str) -> str:
    """Первые 24 символа без GS — как сравнивает валидация (01+GTIN+21+серия)."""
    return str(code or "").replace("\x1d", "")[:24]


def find_by_tsd(tsd_id: str) -> dict | None:
    """Отчёт, уже переданный с ТСД (повторная передача его не дублирует)."""
    return next((r for r in _reports if tsd_id and r.get("tsdId") == tsd_id), None)


def list_for(u: dict) -> list:
    """Отчёты пользователя — для статусов на ТСД."""
    _sync_from_history()
    return [_light(r) for r in _reports if _can_see(u, r)]


def all_light() -> list:
    """Все отчёты магазинов без кодов (с итогами) — для панели администратора на ТСД."""
    return [_light(r) for r in _reports]


def _light(r: dict) -> dict:
    """Отчёт для списка — без кодов, но с итогами: вес, товары, сколько штучных."""
    codes = r.get("codes") or []
    out = {k: v for k, v in r.items() if k != "codes"}
    out["weightG"] = sum(int(c.get("weightG") or 0) for c in codes)
    out["gtinCount"] = len({c.get("gtin") for c in codes})
    out["unitCount"] = sum(1 for c in codes if not c.get("weightG"))
    out["outCount"] = sum(1 for c in codes if c.get("out"))
    # Названия товаров (разные товары одной группы) — для карточки списка
    names = []
    for c in codes:
        nm = c.get("name") or ("GTIN " + str(c.get("gtin") or ""))
        if nm not in names:
            names.append(nm)
    out["productNames"] = names[:5]
    if not out.get("sumKop"):
        out["sumKop"] = sum(int(c.get("costKop") or 0) for c in codes)
    return out


def _can_see(u: dict, r: dict) -> bool:
    return u.get("role") == "admin" or str(r.get("userId")) == str(u.get("id"))


_last_sync = [0.0]


def _sync_from_history() -> None:
    """Подтянуть уже известные статусы документов вывода из истории — для
    отчётов, отправленных до появления статуса «Выбыл» или пока сервер был
    выключен. Не чаще раза в минуту; отсутствие документа ничего не меняет."""
    import time
    if time.time() - _last_sync[0] < 60:
        return
    _last_sync[0] = time.time()
    wait = {str(c.get("outDoc") or r.get("docId") or "") for r in _reports if r.get("status") != "out"
            for c in (r.get("codes") or []) if c.get("out") and not c.get("outOk")}
    wait |= {str(r.get("docId") or "") for r in _reports if r.get("status") == "sent"}
    wait.discard("")
    if not wait:
        return
    try:
        from app.core import hist_store
        for rec in hist_store.list_docs("withdraw"):
            d = str(rec.get("docId") or "")
            if d in wait and str(rec.get("status") or "") in _DOC_OK_STATUSES:
                apply_doc_status(d, str(rec.get("status")))
    except Exception as e:  # noqa: BLE001 — подтверждение подтянется при следующем опросе статусов
        log.warning("Отчёты магазинов: статусы из истории не прочитаны: %s", e)


@router.get("")
def list_reports(actor: str = "", status: str = ""):
    u = _user(actor)
    if u.get("role") not in ("admin", "shop"):
        raise HTTPException(status_code=403, detail="Нет доступа")
    _prune()
    _sync_from_history()
    items = [r for r in _reports if _can_see(u, r) and (not status or r.get("status") == status)]
    items.sort(key=lambda r: str(r.get("createdAt") or ""), reverse=True)
    return [_light(r) for r in items]


@router.get("/{rid}")
def get_report(rid: str, actor: str = ""):
    u = _user(actor)
    r = next((x for x in _reports if x.get("id") == rid), None)
    if not r or not _can_see(u, r):
        raise HTTPException(404)
    return r


@router.post("")
async def create_report(request: Request, actor: str = ""):
    body = await request.json()
    actor = actor or str(body.get("actor") or "")
    require_role(actor, "shop")
    return create_for(_user(actor), body)


def create_for(u: dict, body: dict, extra: dict | None = None) -> dict:
    """Проверить и сохранить отчёт магазина. Общий путь для браузера и ТСД
    (app/routers/tsd.py: extra — tsdId, имя ТСД; по tsdId повтор не создаётся)."""
    actor = str(u.get("login") or "")
    kpp, fias = str(u.get("kpp") or ""), str(u.get("fiasId") or "")
    if not kpp or not fias:
        return {"ok": False, "error": "В учётной записи магазина не заполнены КПП и ФИАС ID — обратитесь к администратору"}
    action = str(body.get("action") or "")
    if action not in ACTIONS:
        return {"ok": False, "error": "Выберите причину вывода из оборота"}
    other = str(body.get("other") or "").strip()[:1024]
    if action == "OTHER" and not other:
        return {"ok": False, "error": "Укажите описание причины «Другое»"}
    action_date = str(body.get("actionDate") or "")
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", action_date):
        return {"ok": False, "error": "Укажите дату вывода из оборота"}
    from app.core.guards import unknown_error

    need_price = action in wr.PRICE_ACTIONS
    codes, seen = [], set()
    for c in body.get("codes") or []:
        code = str((c or {}).get("code") or "").strip()
        if not _CODE_RE.match(code.replace("\x1d", "")):
            return {"ok": False, "error": f"Не код маркировки: {code[:31]}"}
        k = _key24(code)
        if k in seen:
            continue
        seen.add(k)
        item = {"code": code, "gtin": code.replace("\x1d", "")[2:16],
                "name": str((c or {}).get("name") or "")[:300],
                "weightG": int((c or {}).get("weightG") or 0)}
        if need_price:
            # Цена в копейках: из карточки товара или вписанная магазином.
            try:
                cost = int(round(float((c or {}).get("costKop") or 0)))
            except (TypeError, ValueError):
                cost = 0
            if cost > 0:
                item["costKop"] = cost
        codes.append(item)
    if not codes:
        return {"ok": False, "error": "Отсканируйте хотя бы один код маркировки"}
    err = unknown_error([c["gtin"] for c in codes])
    if err:
        return {"ok": False, "error": err}
    if need_price:
        miss = sum(1 for c in codes if not c.get("costKop"))
        if miss:
            return {"ok": False, "error": f"Для причины «{ACTIONS[action]}» нужна цена каждого кода — не указана у {miss}"}

    # Один отчёт — одна товарная группа: администратор отправляет его одним
    # документом ГИС МТ. Разные товары (GTIN) внутри группы — можно.
    pg_by_gtin = {str(c.get("gtin")): str(c.get("productGroup") or "") for c in state.catalog_db}
    groups = {pg_by_gtin.get(c["gtin"]) for c in codes} - {"", None}
    if len(groups) > 1:
        return {"ok": False, "error": "В одном отчёте — товары одной товарной группы. Разделите коды на отдельные отчёты"}
    product_group = next(iter(groups), "")
    if not wr.action_allowed(action, product_group):
        alt = wr.alternatives(action, product_group)
        hint = (" Для этой группы выберите " + " или ".join(f"«{x}»" for x in alt) + ".") if alt else " Выберите другую причину."
        return {"ok": False, "error": f"Причина «{ACTIONS[action]}» недоступна для этой товарной группы по справочнику ГИС МТ.{hint}"}

    # Код уже есть в другом отчёте магазина — второй раз выводить нельзя.
    taken = {}
    for r in _reports:
        for c in r.get("codes") or []:
            taken.setdefault(_key24(c.get("code")), r)
    dups = [c for c in codes if _key24(c["code"]) in taken]
    if dups:
        first = taken[_key24(dups[0]["code"])]
        when = str(first.get("createdAt") or "")[:16].replace("T", " ")
        return {"ok": False, "dups": [d["code"] for d in dups],
                "error": f"{len(dups)} код(ов) уже есть в сохранённом отчёте от {when} — уберите их из списка"}

    now = datetime.now(TZ).isoformat(timespec="seconds")
    rep = {
        "id": uuid.uuid4().hex, "userId": str(u.get("id")), "login": u.get("login"),
        "shopName": u.get("shopName") or "", "kpp": kpp, "fiasId": fias,
        "productGroup": product_group,
        "action": action, "actionName": ACTIONS[action], "other": other, "actionDate": action_date,
        "codes": codes, "count": len(codes),
        "sumKop": sum(c.get("costKop", 0) for c in codes),
        "modRequired": action in wr.MOD_SALES_ACTIONS,
        "gtins": sorted({c["gtin"] for c in codes}),
        "createdAt": now, "status": "new",
    }
    if extra:
        rep.update(extra)
    _reports.append(rep)
    _save([rep["id"]])
    log_op(actor, "Отчёт магазина о выводе из оборота сохранён",
           f"{len(codes)} КМ, причина: {ACTIONS[action]}, КПП {kpp}")
    return {"ok": True, "id": rep["id"], "count": len(codes)}


@router.delete("/{rid}")
def delete_report(rid: str, actor: str = ""):
    """Удаляет отчёт только администратор: магазин сохранённый отчёт удалить не может."""
    require_role(actor, "admin")
    r = next((x for x in _reports if x.get("id") == rid), None)
    if not r:
        raise HTTPException(404)
    _reports.remove(r)
    _save([])
    log_op(actor, "Отчёт магазина о выводе из оборота удалён",
           f"{r.get('login')} от {str(r.get('createdAt') or '')[:16]}, {r.get('count')} КМ")
    return {"ok": True}


# ── Выбытие кодов по документам «Вывод из оборота» ──
# Статусы отчёта: new — ждёт отправки; sent — все коды ушли документами
# «Вывод из оборота», ответа ГИС МТ ещё нет; out — ГИС МТ подтвердила все
# документы: отчёт зелёный, статус «Выбыл».
# Отправленный документ отмечает коды выбывающими (out у кода) — откуда бы ни
# отправляли: кнопкой «Вывести из оборота» или сканированием вручную.
# Подтверждение ГИС МТ (outOk у кода) фиксируется в самом отчёте, как у
# отчётов валидации: удаление документа из истории его не снимает, а отказ
# ГИС МТ снимает отметку только с неподтверждённых кодов.
_DOC_ERR_STATUSES = {"CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "REJECTED", "CANCELLED"}
_DOC_OK_STATUSES = {"CHECKED_OK", "SUCCESS", "ACCEPTED"}


def _wkey(code) -> str:
    """Ключ кода для сопоставления с документом вывода: без GS-хвоста и без
    весового блока 3103 (в документе код может быть с весом, в отчёте — без)."""
    c = str(code or "").split("\x1d")[0].strip()
    if c[16:20] == "3103":
        c = c[:16] + c[26:]
    return c[:24]


def _recount(r: dict, doc_id: str, actor: str, now: str) -> None:
    codes = r.get("codes") or []
    n = sum(1 for c in codes if c.get("out"))
    r["outCount"] = n
    r["outOkCount"] = sum(1 for c in codes if c.get("outOk"))
    if codes and n >= len(codes):
        if r.get("status") not in ("sent", "out"):
            r["status"] = "sent"
            r["sentAt"] = now
            r["sentBy"] = actor
            r["autoSent"] = True
        if not r.get("docId"):
            r["docId"] = doc_id
        r.pop("docError", None)
    _confirm(r, now)


def _confirm(r: dict, now: str) -> bool:
    """Все коды подтверждены ГИС МТ — отчёт «Выбыл» (зелёный), навсегда."""
    codes = r.get("codes") or []
    r["outOkCount"] = sum(1 for c in codes if c.get("outOk"))
    if codes and r["outOkCount"] >= len(codes) and r.get("status") != "out":
        r["status"] = "out"
        r["outAt"] = now
        r.setdefault("sentAt", now)
        r.pop("docError", None)
        return True
    return False


def apply_withdraw(codes: list, doc_id: str, actor: str = "") -> int:
    """Документ вывода из оборота отправлен: отметить его коды в отчётах магазинов.

    Возвращает число затронутых отчётов. Вызывается из suz_reports после
    сохранения документа в историю; ошибки не пробрасываются.
    """
    try:
        keys = {_wkey(c) for c in codes or [] if c}
        keys.discard("")
        if not keys:
            return 0
        now = datetime.now(TZ).isoformat(timespec="seconds")
        touched_ids = []
        for r in _reports:
            hit = False
            for c in r.get("codes") or []:
                if _wkey(c.get("code")) in keys:
                    c["out"] = True
                    c["outDoc"] = str(doc_id or "")
                    c["outAt"] = now
                    c.pop("outErr", None)
                    hit = True
            if hit:
                _recount(r, str(doc_id or ""), actor, now)
                touched_ids.append(str(r.get("id")))
        if touched_ids:
            _save(touched_ids)
            log_op(actor or "system", "Отчёты магазинов: коды выбыли из оборота",
                   f"документ {doc_id or '—'}, отчётов: {len(touched_ids)}")
        return len(touched_ids)
    except Exception as e:  # noqa: BLE001 — отметка вспомогательная
        log.error("Отчёты магазинов: не удалось отметить выбытие: %s", e)
        return 0


def apply_doc_status(doc_id: str, status: str) -> int:
    """Статус документа вывода из ГИС МТ. Отказ — коды документа снова не выбывшие."""
    try:
        doc_id, status = str(doc_id or ""), str(status or "")
        if not doc_id or not status:
            return 0
        touched_ids = []
        for r in _reports:
            codes = [c for c in r.get("codes") or [] if c.get("outDoc") == doc_id]
            if not codes and r.get("docId") != doc_id:
                continue
            r["docStatus"] = status
            if status in _DOC_OK_STATUSES:
                now = datetime.now(TZ).isoformat(timespec="seconds")
                for c in codes:
                    if not c.get("outOk"):
                        c["out"] = True
                        c["outOk"] = True
                        c["outOkAt"] = now
                        c.pop("outErr", None)
                if r.get("docId") == doc_id and not codes:
                    # старый отчёт без пометок у кодов — подтверждаем по документу отчёта
                    for c in r.get("codes") or []:
                        c["out"] = c["outOk"] = True
                        c["outOkAt"] = now
                _confirm(r, now)
            elif status in _DOC_ERR_STATUSES:
                codes = [c for c in codes if not c.get("outOk")]   # подтверждённое не снимаем
                for c in codes:
                    c["out"] = False
                    c["outErr"] = status
                r["outCount"] = sum(1 for c in r.get("codes") or [] if c.get("out"))
                if r.get("status") == "sent" and r.get("docId") == doc_id and codes:
                    r["status"] = "new"
                    r["docError"] = status
                    for k in ("sentAt", "sentBy", "autoSent", "docId"):
                        r.pop(k, None)
            touched_ids.append(str(r.get("id")))
        if touched_ids:
            _save(touched_ids)
        return len(touched_ids)
    except Exception as e:  # noqa: BLE001
        log.error("Отчёты магазинов: не удалось обновить статус документа: %s", e)
        return 0


@router.put("/{rid}/sent")
async def mark_sent(rid: str, request: Request, actor: str = ""):
    """Отчёт отправлен администратором в ГИС МТ (из «Вывода из оборота»)."""
    require_role(actor, "admin")
    body = await request.json()
    r = next((x for x in _reports if x.get("id") == rid), None)
    if not r:
        raise HTTPException(404)
    if r.get("status") != "out":   # подтверждённый «Выбыл» не откатываем
        r["status"] = "sent"
    r["sentAt"] = datetime.now(TZ).isoformat(timespec="seconds")
    r["sentBy"] = actor
    r["docId"] = str(body.get("docId") or "")[:200]
    r.pop("docError", None)
    for c in r.get("codes") or []:
        if not c.get("out"):
            c["out"] = True
            c["outDoc"] = r["docId"]
            c["outAt"] = r["sentAt"]
    r["outCount"] = len(r.get("codes") or [])
    _save([rid])
    log_op(actor, "Отчёт магазина отправлен в ГИС МТ",
           f"{r.get('login')}, {r.get('count')} КМ, документ {r['docId'] or '—'}")
    return {"ok": True}


def _dmy(iso: str) -> str:
    p = str(iso or "")[:10].split("-")
    return f"{p[2]}.{p[1]}.{p[0]}" if len(p) == 3 else str(iso or "")


def notify_items(user: dict) -> list:
    """Уведомления (колокольчик) об отчётах магазинов — вместо счётчиков в меню.

    Администратору: отчёты, ждущие отправки (за 2 дня до удаления — красным),
    и отправленные за 3 дня. Магазину — только его отчёты: отправленные
    за 7 дней, ждущие отправки и те, что скоро удалятся неотправленными.
    """
    _prune()
    now = datetime.now(TZ)
    is_admin = user.get("role") == "admin"
    section = "shop-admin" if is_admin else "shop-reps"
    out = []
    for r in _reports:
        if not is_admin and str(r.get("userId")) != str(user.get("id")):
            continue
        who = r.get("shopName") or r.get("login") or ""
        what = f"{r.get('actionName') or r.get('action')}, {r.get('count')} КМ · дата вывода {_dmy(r.get('actionDate'))}"
        created = parse_ts(r.get("createdAt"))
        if r.get("status") in ("sent", "out"):
            done = r.get("status") == "out"
            sent = parse_ts(r.get("outAt") if done else r.get("sentAt")) or parse_ts(r.get("sentAt"))
            if not sent or now - sent > timedelta(days=3 if is_admin else 7):
                continue
            doc = f" · документ {r.get('docId')}" if r.get("docId") else ""
            title = ("Отчёт магазина: коды выбыли из оборота" if is_admin else "Отчёт: коды выбыли из оборота") if done \
                else ("Отчёт магазина отправлен в ГИС МТ — ждёт подтверждения" if is_admin else "Отчёт отправлен в ГИС МТ — ждёт подтверждения")
            out.append({"id": f"shop-{'out' if done else 'sent'}-{r['id']}", "level": "success" if done else "info",
                        "title": title, "text": (f"{who}: " if is_admin else "") + what + doc,
                        "section": section, "at": sent.isoformat()})
            continue
        left = None
        if created:
            left = (created + timedelta(days=SHOP_REPORTS_KEEP_DAYS) - now).days
        soon = left is not None and left <= 2
        if is_admin:
            title = (f"Отчёт магазина удалится через {max(left, 0)} дн. — не отправлен" if soon
                     else "Отчёт магазина ждёт отправки")
        else:
            title = (f"Отчёт удалится через {max(left, 0)} дн. — администратор ещё не отправил" if soon
                     else "Отчёт ждёт отправки администратором")
        out.append({"id": f"shop-new-{r['id']}" + ("-soon" if soon else ""),
                    "level": "error" if soon else ("warn" if is_admin else "info"),
                    "title": title, "text": (f"{who}: " if is_admin else "") + what,
                    "section": section, "at": created.isoformat() if created else ""})
    return out


# ── Для администратора на ТСД (app/routers/tsd_admin.py) ──

def get_full(rid: str) -> dict | None:
    """Отчёт с кодами — для просмотра состава на ТСД администратора."""
    return next((x for x in _reports if x.get("id") == rid), None)


def set_send_req(ids: list, req: dict | None) -> int:
    """Запрос с ТСД «отправить в ГИС МТ» (req=None — отменить)."""
    want = {str(x) for x in ids}
    touched_ids = []
    for r in _reports:
        if str(r.get("id")) in want:
            if req:
                r["sendReq"] = dict(req)
            else:
                r.pop("sendReq", None)
            touched_ids.append(str(r.get("id")))
    if touched_ids:
        _save(touched_ids)
    return len(touched_ids)


def send_requests() -> list:
    """Запросы с ТСД по отчётам, которые ещё не отправлены. Отправленные — снимаются."""
    _sync_from_history()
    done = [r.get("id") for r in _reports if r.get("sendReq") and r.get("status") != "new"]
    if done:
        set_send_req(done, None)
    return [_light(r) for r in _reports if r.get("sendReq") and r.get("status") == "new"]


def find_code(code: str) -> list:
    """Отчёты магазинов, где есть этот код."""
    key = _key24(code)
    if len(key) < 24:
        return []
    return [_light(r) for r in _reports if any(_key24(c.get("code")) == key for c in (r.get("codes") or []))]
