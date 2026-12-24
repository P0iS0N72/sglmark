from __future__ import annotations
import re
from datetime import datetime, timedelta
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.exc import SQLAlchemyError

from app.core.fastjson import FastRoute
from app.core.config import VAL_SESS_F, TZ, DATA_RETENTION_DAYS
from app.core.authz import require_role
from app.core.db import save as _db_save, load as _db_load, save_rows as _db_save_rows
from app.core.oplog import log_op
from app.core.retention import prune_by_age, parse_ts
from app.core import km_events, unit_mass, val_codes
from app.services import doc_link, prior_codes
from app.stores import state

from app.core.logging_setup import get_logger


def _save_sess(ids) -> None:
    """Сохранить отчёты валидации, зная, какие поменялись (ids): пишутся только
    они (и добавленные/удалённые) — остальные тысячи отчётов не сериализуются.
    Вызывать под state.val_sessions_lock."""
    _db_save_rows(VAL_SESS_F, state.val_sessions, [str(x) for x in ids if x not in (None, "")])

log = get_logger("sglmark.val_sessions")

router = APIRouter(route_class=FastRoute, prefix="/api/val-sessions", tags=["val-sessions"])


# Снимок отправки {id, status, createdAt, matchedBy} хранится в самом отчёте
# и переживает чистку истории документов.
_SNAP_FIELDS = {"reportDoc": "reportSnap", "circDoc": "circSnap"}


def _pick_shown(live: dict | None, snap: dict | None) -> dict | None:
    """Что показать в отчёте: живой документ из истории или снимок.

    Берётся более свежий по времени документа: после отказа ГИС МТ партию
    подают повторно, а удалённая из истории запись остаётся видна по снимку.
    """
    if live and snap:
        return live if str(live.get("createdAt") or "") >= str(snap.get("createdAt") or "") else snap
    return live or snap or None


def _with_docs(s: dict) -> tuple[dict, bool]:
    """Отчёт + документы «Нанесение» и «Ввод в оборот» для показа.

    Побочно освежает снимки по найденным в истории документам.
    Возвращает (отчёт, нужно_ли_сохранить); сохраняет вызывающий.
    """
    out, snaps = _with_docs_ro(s)
    for k, v in snaps.items():
        s[k] = v
    return out, bool(snaps)


def _with_docs_ro(s: dict) -> tuple[dict, dict]:
    """То же без изменения отчёта: (отчёт для показа, {поле снимка: свежий снимок})."""
    out = dict(s)
    live = doc_link.docs_for_session(out)
    snaps: dict = {}
    for doc_key, snap_key in _SNAP_FIELDS.items():
        found = live.get(doc_key)
        snap = out.get(snap_key) or None
        if snap and snap.get("matchedBy") == "codes" and doc_link.predates(snap.get("createdAt"), out):
            # Снимок ошибочной связи «по составу» с более ранним документом
            # (те же коды отправлялись из другого отчёта) — убрать.
            snaps[snap_key] = None
            out[snap_key] = None
            snap = None
        if found and found.get("id"):
            fresh = {k: found.get(k) for k in ("id", "status", "createdAt", "matchedBy")}
            if snap != fresh:
                snaps[snap_key] = fresh
                out[snap_key] = fresh
                snap = fresh
        shown = _pick_shown(found, snap)
        if shown is not None:
            shown = dict(shown)
            # Показан снимок, а не живая запись истории.
            shown["fromSnapshot"] = not (found and found.get("id") == shown.get("id"))
        out[doc_key] = shown
    return out, snaps


# Тяжёлые поля (каждый код партии) — в списке не отдаются; полный отчёт — по id.
_HEAVY_SESSION_FIELDS = ("report", "scanned", "okMap", "fails")


def _session_gtin_name(s: dict) -> tuple:
    """GTIN и наименование партии по составу отчёта.

    Ищутся независимо: в строке может быть заполнено только одно из двух.
    """
    gtin = ""
    name = ""
    for r in (s.get("report") or []):
        if not gtin:
            gtin = _row_gtin(r)
        if not name and r.get("name"):
            name = str(r["name"]).strip()
        if gtin and name:
            break
    return gtin, name


# Документ с такими статусами не принят — отчёт можно править и отправлять снова.
_DOC_FAILED = {"FAILED", "REJECTED", "CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "CANCELLED"}
_DOC_LABELS = (("reportDoc", "Нанесение"), ("circDoc", "Ввод в оборот"))


def _lock_info(item: dict) -> dict:
    """Отчёт передан в ГИС МТ (есть документ «Нанесение» или «Ввод в оборот»,
    не отклонённый) — оператору он только для просмотра. item — из _with_docs()."""
    by = [label for key, label in _DOC_LABELS
          if (item.get(key) or {}).get("id") and str((item.get(key) or {}).get("status") or "PENDING") not in _DOC_FAILED]
    return {"locked": bool(by), "lockedBy": by}


def _actor_role(login: str) -> str:
    u = next((x for x in state.users_db if x.get("login") == login), None)
    return str((u or {}).get("role") or "")


# Товар, название и тип товара отчёта — по составу (тысячи строк); на каждый
# запрос списка не пересчитываются: {id отчёта: (отпечаток состава, значения)}.
_meta_cache: dict = {}


def _report_meta(s: dict) -> tuple:
    rep = s.get("report") or []
    first = rep[0] if rep else {}
    last = rep[-1] if rep else {}
    sig = (id(rep), len(rep), str(first.get("scanned") or first.get("code") or ""),
           str(last.get("scanned") or last.get("code") or ""))
    sid = str(s.get("id") or "")
    hit = _meta_cache.get(sid)
    if hit and hit[0] == sig:
        return hit[1]
    gtin, name = _session_gtin_name(s)
    gt_rep = next((r.get("goodsType") for r in rep if r.get("goodsType")), "")
    val = (gtin, name, gt_rep)
    if sid:
        if len(_meta_cache) > 20000:
            _meta_cache.clear()
        _meta_cache[sid] = (sig, val)
    return val


def _light_session(s: dict) -> dict:
    gtin, name, gt_rep = _report_meta(s)
    out = {k: v for k, v in s.items() if k not in _HEAVY_SESSION_FIELDS}
    out["gtin"] = gtin
    out["name"] = name
    out["hasDetails"] = bool(s.get("report"))
    gt = gt_rep or ("unit" if s.get("method") == "unit" else "") or unit_mass.goods_type(gtin)
    out["goodsType"] = gt
    try:
        kg = float(s.get("totalWgtKg") or 0)
    except (TypeError, ValueError):
        kg = 0.0
    # Старые отчёты штучного товара сохранены без массы — досчитываем по карточке.
    if not kg and gt == "unit":
        g = unit_mass.unit_g(gtin)
        if g:
            out["totalWgtKg"] = f"{int(s.get('okCount') or 0) * g / 1000:.3f}"
    return out


@router.get("")
def list_val_sessions(user_id: str = ""):
    return _list_items(user_id)


# ── Список порциями: фильтры, поиск и счётчики — на сервере ──
# «ok» — только конечные положительные статусы; SENT/ACCEPTED — ещё в обработке.
_ST_OK = {"SUCCESS", "CHECKED_OK"}
_ST_BAD = {"FAILED", "REJECTED", "CHECKED_NOT_OK", "PARSE_ERROR", "PROCESSING_ERROR", "CANCELLED"}


def _st_state(status: str) -> str:
    """Как _stCls + hcState в интерфейсе: ok / bad / wait."""
    return "ok" if status in _ST_OK else "bad" if status in _ST_BAD else "wait"


def _sess_state(it: dict, is_admin: bool) -> str:
    """Цвет карточки (как _valSessState в valsessions.js)."""
    if not is_admin:
        return "locked" if it.get("locked") else "open"
    rd, cd = it.get("reportDoc"), it.get("circDoc")
    rs = _st_state(str(rd.get("status") or "PENDING")) if rd else "none"
    cs = _st_state(str(cd.get("status") or "PENDING")) if cd else "none"
    if rs == "ok" and cs == "ok":
        return "done"
    if "wait" in (rs, cs):
        return "wait"
    if "bad" in (rs, cs):
        return "bad"
    return "new"


@router.get("/vsd-diag")
def vsd_diag(limit: int = 5):
    """Почему у отчётов нет ВСД — для проверки на сервере (без паролей и ключей):
    что заполнено в «Меркурии», сколько ВСД загружено, что назначено отчётам."""
    from app.core import vsd_store
    from app.routers import vetis
    from app.services import vetis_client
    cfg = state.vetis_config or {}
    fields = ("apiKey", "issuerId", "login", "vetisLogin", "vetisPassword")
    items = _list_all_light()
    _prod = _prod_fn()
    amap = _vsd_assign(items, _prod)
    sample = []
    for it in items[:max(1, min(int(limit or 5), 50))]:
        v = (amap or {}).get(str(it.get("id")))
        sample.append({"id": it.get("id"), "gtin": it.get("gtin"), "prod": _prod(it), "kg": _sess_kg(it),
                       "needed": _vsd_needed(it),
                       "vsd": None if v is None else {k: v.get(k) for k in ("found", "uuid", "total", "choose",
                                                                             "removed", "busy", "date")}})
    # ВСД в базе по товарам из выборки — любые даты и статусы: видно, почему
    # не совпало (другая дата выработки, статус, площадка, нет GTIN).
    from sqlalchemy import text as _sql
    from app.core.db import db_read
    by_gtin: dict = {}
    with db_read() as conn:
        for g in {str(x["gtin"] or "") for x in sample if x.get("gtin")}:
            g13 = g.lstrip("0")
            rows = conn.execute(_sql(
                "SELECT production_date, issue_date, doc_type, doc_status, site_guid, gtin FROM vsd_docs "
                "WHERE gtin IN (:a, :b) ORDER BY production_date DESC LIMIT 8"), {"a": g, "b": g13}).fetchall()
            by_gtin[g] = [{"prod": r[0], "issue": r[1], "type": r[2], "status": r[3], "site": r[4][-6:], "gtin": r[5]}
                          for r in rows]
        stat = conn.execute(_sql(
            "SELECT doc_type, doc_status, COUNT(*), MIN(production_date), MAX(production_date), "
            "SUM(CASE WHEN production_date = '' THEN 1 ELSE 0 END), SUM(CASE WHEN gtin = '' THEN 1 ELSE 0 END) "
            "FROM vsd_docs GROUP BY doc_type, doc_status ORDER BY 3 DESC")).fetchall()
        sites_db = [r[0][-6:] for r in conn.execute(_sql("SELECT DISTINCT site_guid FROM vsd_docs")).fetchall()]
    return {"configured": vetis_client.configured(), "pwdLost": state.vetis_pwd_lost,
            "sitesCfg": [str(x.get("guid") or "")[-6:] for x in vetis_client.sites()], "sitesDb": sites_db,
            "docs": [{"type": r[0], "status": r[1], "n": r[2], "prodFrom": r[3], "prodTo": r[4],
                      "noProd": r[5], "noGtin": r[6]} for r in stat],
            "byGtin": by_gtin,
            "filled": {k: bool(cfg.get(k)) for k in fields}, "sites": len(vetis_client.sites()),
            "lastSync": vetis.sync_stamp(), "vsdDocs": vsd_store.count(), "off": vsd_off(),
            "warn": vsd_warning(), "reports": len(items), "assigned": None if amap is None else len(amap),
            "sample": sample}


@router.get("/page")
def page_val_sessions(user_id: str = "", role: str = "", page: int = 1, limit: int = 25,
                      q: str = "", prod: str = "", seg: str = "", method: str = "", category: str = "",
                      rep: str = "", circ: str = "", vsd: str = ""):
    """Страница списка отчётов валидации с фильтрами (как в интерфейсе) и
    счётчиками полосы фильтров. limit=0 — все. ids — все отчёты под фильтром
    (для «печати» и выбора), items — только текущая страница."""
    is_admin = role == "admin"
    items = _list_items(user_id)
    cards = {c.get("gtin"): c for c in state.catalog_db if c.get("gtin")}
    _prod = _prod_fn()

    def _method(it):
        return it.get("method") or ("download" if it.get("dlId") else "standalone")

    def _cat(it):
        return str((cards.get(it.get("gtin") or "") or {}).get("category") or "")

    cats = sorted({c for c in (_cat(it) for it in items) if c})
    rows = items
    if method:
        rows = [it for it in rows if _method(it) == method]
    if category:
        rows = [it for it in rows if _cat(it) == category]
    if is_admin and (rep or circ):
        def _ok(doc):
            return bool(doc and _st_state(str(doc.get("status") or "PENDING")) == "ok")
        rows = [it for it in rows
                if not (rep == "ok" and not _ok(it.get("reportDoc"))) and not (rep == "no" and _ok(it.get("reportDoc")))
                and not (circ == "ok" and not _ok(it.get("circDoc"))) and not (circ == "no" and _ok(it.get("circDoc")))]
    if prod:
        rows = [it for it in rows if _prod(it) == prod[:10]]
    qq = q.strip().lower()
    if qq:
        rows = [it for it in rows if qq in " ".join(str(it.get(k) or "") for k in
                                                     ("dlName", "dlId", "user_login", "gtin", "name")).lower()]
    vsd_ready = 0
    if is_admin:
        # ВСД и очередь ввода в оборот — всем карточкам под фильтром: по ним
        # считается фильтр «С ВСД, не отправлены».
        rows = _with_queue(_with_vsd(rows, _prod, only_needed=True, pool=items))
        vsd_ready = sum(1 for it in rows if _vsd_ready(it))
    counts: dict = {"": len(rows), "vsd": vsd_ready}
    states = [_sess_state(it, is_admin) for it in rows]
    for st in states:
        counts[st] = counts.get(st, 0) + 1
    if seg == "vsd" or vsd == "ready":
        # «Ждут отправки с ВСД»: ВСД найден, ввода в оборот ещё не было.
        rows = [it for it in rows if _vsd_ready(it)]
    elif seg:
        rows = [it for it, st in zip(rows, states) if st == seg]
    total = len(rows)
    limit = max(0, int(limit or 0))
    pages = max(1, -(-total // limit)) if limit else 1
    page = min(max(1, int(page or 1)), pages)
    part = rows[(page - 1) * limit: page * limit] if limit else rows
    if is_admin:
        # Уже введённым в оборот ВСД показываем тоже — только для страницы
        miss = [it for it in part if "vsd" not in it]
        if miss:      # одним расчётом на всю страницу, а не по отчёту
            got = {str(x.get("id")): x for x in _with_vsd(miss, _prod, pool=items)}
            part = [it if "vsd" in it else got.get(str(it.get("id")), it) for it in part]
    # Коды уже отправлялись раньше (пересканировали) — предупреждение в карточке.
    pri = prior_codes.for_sessions(part)
    if pri:
        part = [dict(it, prior=pri[str(it.get("id"))]) if str(it.get("id")) in pri else it for it in part]
    return {"items": part, "total": total, "all": len(items), "counts": counts, "categories": cats,
            "vsdReady": vsd_ready, "vsdWarn": vsd_warning() if is_admin else "",
            "ids": [str(it.get("id")) for it in rows], "page": page, "pages": pages}


def _prod_fn():
    """Дата производства отчёта: из выгрузки (её могли поменять), иначе из отчёта."""
    with state.downloads_lock:
        dl_dates = {str(d.get("id")): str(d.get("productionDate") or "")[:10]
                    for d in state.downloads_db if d.get("productionDate")}

    def _prod(it):
        return dl_dates.get(str(it.get("dlId") or "")) or str(it.get("productionDate") or "")[:10]
    return _prod


# «-» в vsdUuid — ВСД из отчёта убран вручную: ввод в оборот уйдёт без ВСД
# (или с номером, вписанным при отправке).
NO_VSD = "-"


def _vsd_brief(r: dict) -> dict:
    return {"uuid": r.get("uuid", ""), "number": r.get("number", ""), "series": r.get("series", ""),
            "volume": r.get("volume", ""), "unit": r.get("unit", ""), "product": r.get("product", ""),
            "diff": r.get("diff"), "byName": bool(r.get("byName"))}


def _sess_kg(it: dict) -> float:
    try:
        return float(it.get("totalWgtKg") or 0)
    except (TypeError, ValueError):
        return 0.0


def _vsd_needed(it: dict) -> bool:
    """ВСД нужен карточке, пока ввод в оборот не отправлен (или отклонён)."""
    cd = it.get("circDoc")
    return not cd or _st_state(str(cd.get("status") or "PENDING")) == "bad"


# ВСД партии по (товар, дата, масса, КМ) — между запросами, пока не
# обновлялись ветеринарные документы.
_match_cache: dict = {}


def _match(gtin: str, prod: str, kg: float, count: int, stamp) -> list:
    from app.routers import vetis
    key = (gtin, prod, kg, count, stamp)
    if key not in _match_cache:
        try:
            rows = [_vsd_brief(r) for r in vetis.match_rows(gtin, prod, weight_kg=kg, count=count)]
        except (SQLAlchemyError, ValueError, TypeError, OSError) as e:
            log.warning("ВСД для отчёта не подобран: %s", e)
            rows = []
        if len(_match_cache) > 5000:
            _match_cache.clear()
        _match_cache[key] = rows
    return _match_cache[key]


# Назначение ВСД отчётам — одно на все отчёты, пересчёт только когда что-то
# поменялось (отчёты, выбор вручную, загрузка ВСД).
_assign_cache: dict = {"sig": None, "map": {}}


def _vsd_assign(pool: list, prod_of) -> dict | None:
    """{id отчёта: ВСД}: сама программа не ставит один ВСД двум отчётам.

    Один товар и дата производства: выбранный вручную стоит всегда (вручную
    один ВСД можно дать нескольким отчётам). Остальным программа раздаёт
    свободные ВСД без повторов — каждому ближайший по весу. Не хватило ВСД —
    отчёт подсвечен (choose) со всеми ВСД на дату, занятые помечены busy.
    Убранный вручную ВСД («-») не назначается. None — «Меркурий» не подключён."""
    from app.routers import vetis
    stamp = vetis.sync_stamp()
    if vsd_off():
        return None
    rows = []
    for it in pool:
        sid = str(it.get("id"))
        rows.append((sid, str(it.get("gtin") or ""), prod_of(it), round(_sess_kg(it), 3),
                     int(it.get("okCount") or 0), str(it.get("vsdUuid") or ""), _vsd_needed(it),
                     str(it.get("date") or "")))
    sig = (stamp, tuple(rows))
    if _assign_cache["sig"] == sig:
        return _assign_cache["map"]
    groups: dict = {}
    for r in rows:
        groups.setdefault((r[1], r[2]), []).append(r)
    # ВСД для всех пар (товар, дата), которых ещё нет в кэше, — одним запросом
    vetis.prefetch_candidates([k for k in groups
                               if k[0] and k[1] and not any((k[0], k[1], r[3], r[4], stamp) in _match_cache
                                                            for r in groups[k])])
    out: dict = {}
    for (gtin, prod), grp in groups.items():
        if not gtin or not prod:
            for r in grp:
                out[r[0]] = {"found": False, "alts": 0, "removed": r[5] == NO_VSD}
            continue
        cand = {r[0]: _match(gtin, prod, r[3], r[4], stamp) for r in grp}
        holders: dict = {}        # uuid → отчёты, где он стоит
        pick: dict = {}
        # 1) выбранный вручную стоит всегда — вручную один ВСД можно дать и
        #    нескольким отчётам
        for r in grp:
            sid, chosen = r[0], r[5]
            if chosen and chosen != NO_VSD:
                p = next((o for o in cand[sid] if o["uuid"] == chosen), None)
                if p is not None:
                    pick[sid] = (p, True)
                    holders.setdefault(chosen, []).append(sid)
        # 2) сама программа ВСД не повторяет — только свободные. Ждущим ввода в
        #    оборот — пары «отчёт — ВСД» по возрастанию разницы веса, чтобы
        #    каждому досталась ближайшая по весу партия (ориентир; поменять
        #    можно вручную). Уже введённые в оборот ВСД не занимают: какой ВСД
        #    ушёл в их документе, неизвестно, а отнимать его у ждущих нельзя —
        #    иначе ввод в оборот (и пакетный) встаёт на «Выберите ВСД».
        def _d(opt):
            return opt["diff"] if opt.get("diff") is not None else 1e12
        rest = [x for x in grp if x[0] not in pick and x[5] != NO_VSD]
        pairs = sorted(((_d(o), x[7], x[0], o) for x in rest if x[6] for o in cand[x[0]]),
                       key=lambda t: (t[0], t[1], t[2]))
        for _diff, _when, sid, o in pairs:
            if sid in pick or o["uuid"] in holders:
                continue
            pick[sid] = (o, False)
            holders.setdefault(o["uuid"], []).append(sid)
        for r in grp:
            sid = r[0]
            opts = cand[sid]
            busy = [o["uuid"] for o in opts if any(h != sid for h in holders.get(o["uuid"], []))]
            # все ВСД на дату — для выбора вручную; занятые другими отчётами помечены
            ann = [dict(o, busy=o["uuid"] in busy) for o in opts]
            base = {"date": prod, "total": len(opts), "alts": len(opts), "taken": busy}
            if r[5] == NO_VSD:
                out[sid] = dict(base, found=False, removed=True)
                continue
            if sid not in pick:
                if r[6] and opts:
                    out[sid] = dict(base, found=False, choose=True, options=ann)
                elif opts:
                    # Ввод в оборот уже отправлен: ВСД не занимает, но показать
                    # ближайший по весу — как раньше, а не «не найден».
                    out[sid] = dict(opts[0], **base, found=True, manual=False, sent=True)
                else:
                    out[sid] = dict(base, found=False, alts=0, busy=len(busy))
                continue
            p, manual = pick[sid]
            v = dict(p, **base, found=True, manual=manual, dup=p["uuid"] in busy)
            if len(opts) > 1:
                v["options"] = ann
            out[sid] = v
    _assign_cache["sig"] = sig
    _assign_cache["map"] = out
    return out


def vsd_off() -> bool:
    """ВСД не подбираются: «Меркурий» не настроен и ВСД ни разу не загружались.
    Уже загруженные ВСД подбираются и без реквизитов (подбор — по своей базе)."""
    from app.routers import vetis
    from app.services import vetis_client
    return not vetis_client.configured() and not vetis.sync_stamp()


def vsd_warning() -> str:
    """Почему ВСД не подбираются или не обновляются — для полосы над списком."""
    from app.core import vsd_store
    from app.routers import vetis
    from app.services import vetis_client
    stamp = vetis.sync_stamp()
    when = ""
    if stamp:
        try:
            when = datetime.fromisoformat(stamp).astimezone(TZ).strftime("%d.%m.%Y %H:%M")
        except ValueError:
            when = stamp[:16]
    last = f" Последняя загрузка ВСД — {when}." if when else ""
    if state.vetis_pwd_lost:
        return ("Пароль ВетИС не расшифровался — база перенесена с другого сервера (другой ключ шифрования). "
                "Введите пароль заново в «Ветеринарных документах» → настройки «Меркурий»." + last)
    if not vetis_client.configured():
        return (("«Меркурий» не настроен — новые ВСД не загружаются, подбор идёт по уже загруженным." + last)
                if stamp else "«Меркурий» не настроен — ВСД не подбираются. Заполните настройки «Меркурий».")
    err = vsd_store.sync_error()
    if err:
        return f"ВСД не обновляются: «Меркурий» ответил ошибкой — {err}." + last
    if vsd_store.sync_age_minutes() > 180:
        return "ВСД давно не обновлялись." + (last or " Загрузки ещё не было.")
    return ""


def vsd_of(sess_id: str) -> dict | None:
    """ВСД, назначенный отчёту (с учётом остальных отчётов) — для отправки."""
    amap = _vsd_assign(_list_all_light(), _prod_fn())
    if amap is None:
        return None
    return amap.get(str(sess_id)) or {"found": False, "alts": 0}


def _list_all_light() -> list:
    with state.val_sessions_lock:
        src = list(state.val_sessions)
    out = []
    for s in src:
        item, _snaps = _with_docs_ro(s)
        out.append(_light_session(item))
    return out


def _with_vsd(items: list, prod_of, only_needed: bool = False, pool: list | None = None) -> list:
    """Карточкам — назначенный ВСД (поле vsd). only_needed — только тем, где
    ввод в оборот ещё впереди (для счётчика «Ждут отправки с ВСД»). pool —
    все отчёты: по ним ВСД раздаются без повторов."""
    amap = _vsd_assign(pool if pool is not None else items, prod_of)
    if amap is None:
        return list(items)
    out = []
    for it in items:
        if only_needed and not _vsd_needed(it):
            out.append(it)
            continue
        val = amap.get(str(it.get("id")))
        if val is not None:
            it = dict(it)
            it["vsd"] = val
        out.append(it)
    return out


def _with_queue(items: list) -> list:
    """Ввод в оборот, ждущий подтверждения нанесения (пакетная отправка)."""
    try:
        from app.services import circ_queue
        # Последняя запись по отчёту: ждёт нанесения или не отправилась (ошибка).
        latest: dict = {}
        for q in circ_queue.list_items():
            if q.get("state") in ("wait", "error"):
                latest[q.get("valSessionId")] = q
    except SQLAlchemyError as e:
        log.warning("Очередь ввода в оборот не прочитана: %s", e)
        return items
    if not latest:
        return items
    out = []
    for it in items:
        q = latest.get(str(it.get("id")))
        if q:
            it = dict(it)
            it["circQueue"] = {"id": q.get("id"), "state": q.get("state"), "utilId": q.get("utilId"),
                               "utilStatus": q.get("utilStatus", ""), "checkedAt": q.get("checkedAt", ""),
                               "checkError": q.get("checkError", ""), "error": q.get("error", ""),
                               "createdAt": q.get("createdAt", "")}
        out.append(it)
    return out


def _vsd_ready(it: dict) -> bool:
    """Есть ВСД, а ввод в оборот ещё не отправлен (нет документа или он отклонён)."""
    if (not (it.get("vsd") or {}).get("found") or (it.get("circQueue") or {}).get("state") == "wait"
            or not int(it.get("okCount") or 0)):
        return False
    cd = it.get("circDoc")
    return not cd or _st_state(str(cd.get("status") or "PENDING")) == "bad"


def _list_items(user_id: str = "") -> list:
    # В фоне (не чаще раза в полторы минуты) подтягиваем статусы
    # незавершённых документов из ГИС МТ.
    doc_link.refresh_async()
    # Под замком — только снимок списка: расчёт идёт без замка, и сохранение
    # отчётов (в том числе из другого процесса) не ждёт сборки ответа.
    with state.val_sessions_lock:
        src = list([s for s in state.val_sessions if s.get("user_id") == user_id]
                   if user_id else state.val_sessions)
    doc_link.prefetch(src)   # документы для всего списка — пачкой
    out = []
    fresh: dict = {}
    for s in src:
        item, snaps = _with_docs_ro(s)
        if snaps:
            fresh[str(s.get("id"))] = snaps
        out.append({**_light_session(item), **_lock_info(item)})
    # Освежённые снимки — одной записью на весь список.
    if fresh:
        with state.val_sessions_lock:
            changed = set()
            for s in state.val_sessions:
                for k, v in (fresh.get(str(s.get("id"))) or {}).items():
                    if s.get(k) != v:
                        s[k] = v
                        changed.add(str(s.get("id")))
            if changed:
                _save_sess(changed)
    return out


@router.get("/{sess_id}")
def get_val_session(sess_id: str):
    """Один отчёт целиком — со всеми кодами (в списке их нет, см. _HEAVY_SESSION_FIELDS)."""
    with state.val_sessions_lock:
        s = next((x for x in state.val_sessions if str(x.get("id", "")) == str(sess_id)), None)
        if not s:
            return {"ok": False, "error": "Отчёт не найден"}
        out, dirty = _with_docs(s)
        if dirty:
            _save_sess([sess_id])
    out.update(_lock_info(out))
    return out


# Поля, вычисляемые при отдаче: клиент может прислать их обратно, в хранилище
# они не пишутся. reportSnap/circSnap сюда не входят — это сохранённый результат.
_COMPUTED_FIELDS = ("reportDoc", "circDoc", "locked", "lockedBy")


def _strip_computed(s: dict) -> dict:
    for f in _COMPUTED_FIELDS:
        s.pop(f, None)
    return s


def _keep_heavy(new_sess: dict, old_sess: dict) -> dict:
    """Переносит состав партии и снимки отправки из существующей записи в присланную.

    Клиент может прислать отчёт из облегчённого списка — без тяжёлых полей;
    пустое или отсутствующее поле не затирает сохранённое.
    """
    for f in tuple(_HEAVY_SESSION_FIELDS) + tuple(_SNAP_FIELDS.values()):
        if not new_sess.get(f) and old_sess.get(f):
            new_sess[f] = old_sess[f]
    return new_sess


# ═══════════════ Корзина отчётов валидации ══
# Удалённые, перезаписанные с потерей кодов и обрезанные по лимиту отчёты
# хранятся TRASH_KEEP_DAYS дней и восстанавливаются из интерфейса.
VAL_TRASH_F = "val_sessions_trash"
VAL_SESS_MAX = 1000          # потолок списка
_TRASH_MAX = 300
TRASH_KEEP_DAYS = 10        # сколько дней отчёт лежит в корзине


def _now_iso() -> str:
    return datetime.now(TZ).isoformat()


def _ok_codes(s: dict) -> set:
    out = set()
    for r in s.get("report") or []:
        c = r.get("scanned")
        if c:
            out.add(doc_link.km_key(c if isinstance(c, str) else r.get("code", "")) or str(c))
    return out


def _trash_put(items: list, reason: str, actor: str = "") -> None:
    """Кладёт отчёты в корзину. Никогда не бросает исключение."""
    items = [x for x in items if isinstance(x, dict)]
    if not items:
        return
    try:
        t = _db_load(VAL_TRASH_F, [])
        cutoff = datetime.now(TZ) - timedelta(days=TRASH_KEEP_DAYS)
        for it in items:
            e = dict(it)
            e["_trash"] = {"reason": reason, "at": _now_iso(), "by": actor or ""}
            t.insert(0, e)
        t = [x for x in t if (parse_ts((x.get("_trash") or {}).get("at")) or datetime.now(TZ)) >= cutoff][:_TRASH_MAX]
        _db_save(VAL_TRASH_F, t)
    except (SQLAlchemyError, TypeError, ValueError) as e:
        import logging
        logging.getLogger("sglmark.val_sessions").warning("Корзина отчётов валидации: не записано: %s", e)


def _sess_goods(s: dict) -> list:
    """Номенклатура отчёта: названия товаров (по каталогу через GTIN), без повторов."""
    cards = {str(c.get("gtin", "")).zfill(14): c.get("name", "") for c in (state.catalog_db or [])}
    rows = s.get("report") or []
    scanned = [r for r in rows if r.get("scanned")] or rows
    out, seen = [], set()
    for r in scanned:
        g = _row_gtin(r)
        name = (cards.get(str(g).zfill(14)) if g else "") or str(r.get("name") or "").strip() or g
        if name and name not in seen:
            seen.add(name)
            out.append(name)
    return out


def _sess_title(s: dict) -> str:
    """Название отчёта для журнала: номенклатура, а для отчёта по выгрузке — и выгрузка."""
    goods = ", ".join(_sess_goods(s)[:3])
    dl = str(s.get("dlName") or "") if s.get("dlId") else ""
    if goods and dl:
        return f"{goods} (выгрузка {dl})"
    return goods or dl or str(s.get("dlName") or s.get("id") or "")


def _prune_logged(actor: str = "") -> None:
    """Обрезка по сроку хранения и по потолку — с записью в журнал."""
    before = list(state.val_sessions)
    state.val_sessions[:] = prune_by_age(state.val_sessions, "date")
    left = {id(x) for x in state.val_sessions}
    aged = [s for s in before if id(s) not in left]
    if aged:
        log_op(actor or "система", "Автоочистка: удалены отчёты валидации старше "
               f"{DATA_RETENTION_DAYS} дней", f"{len(aged)} шт.: " + ", ".join(_sess_title(x) for x in aged[:10]))
    if len(state.val_sessions) > VAL_SESS_MAX:
        cut = state.val_sessions[VAL_SESS_MAX:]
        state.val_sessions[:] = state.val_sessions[:VAL_SESS_MAX]
        _trash_put(cut, f"превышен лимит {VAL_SESS_MAX} отчётов", actor)
        log_op(actor or "система", "Отчёты валидации перенесены в корзину (лимит списка)",
               f"{len(cut)} шт.: " + ", ".join(_sess_title(x) for x in cut[:10]))


def _guard_new(body: dict):
    """Новый отчёт — только по товарам из «Каталога товаров» (app/core/guards.py,
    то же правило у ТСД и магазина)."""
    from app.core.guards import unknown_error
    err = ""
    if not any(x.get("id") == body.get("id") for x in state.val_sessions):
        gt = [str(r.get("gtin") or "") or str(r.get("code") or "")[2:16] for r in (body.get("report") or []) if isinstance(r, dict)]
        err = unknown_error([g for g in gt if g])
    return JSONResponse({"ok": False, "error": err}, status_code=400) if err else None


@router.post("")
async def add_val_session(request: Request):
    body = await request.json()
    bad = _guard_new(body if isinstance(body, dict) else {})
    if bad:
        return bad
    # Тело — в рабочем потоке: замки и запись в базу не держат цикл событий.
    return await run_in_threadpool(_add_val_session, body)


def add_session(body: dict):
    """Сохранить отчёт валидации (для других модулей, например ТСД — app/routers/tsd.py)."""
    return _add_val_session(body)


def _add_val_session(_body: dict):
    sess = _strip_computed(_body)
    # Черновик отчёта (val_drafts.py) закрываем в том же запросе; в отчёте поле не храним.
    draft_id = sess.pop("draftId", None)
    sess_id = sess.get("id")
    task_key = sess.get("task_id") or None
    dl_key = sess.get("dlId") or None
    replaced = False
    # Под замком: сохраняют и браузер, и поток валидации, а запись — всего списка.
    with state.val_sessions_lock:
        # пересохранение из браузера не знает, откуда отчёт (печать) и с какого
        # устройства, — сохраняем это из прежней версии
        prev = next((x for x in state.val_sessions if sess_id is not None and x.get("id") == sess_id), None)
        # Переданный в ГИС МТ отчёт оператор изменить не может (администратор — может).
        if prev and _actor_role(sess.get("user_login", "")) != "admin":
            lock = _lock_info(_with_docs(prev)[0])
            if lock["locked"]:
                return JSONResponse({"ok": False, "locked": True, "lockedBy": lock["lockedBy"],
                                     "error": "Отчёт уже передан в ГИС МТ (" + ", ".join(lock["lockedBy"]).lower()
                                              + ") — изменить его нельзя"}, status_code=409)
        if prev:
            if prev.get("source") and not sess.get("source"):
                sess["source"] = prev["source"]
            if prev.get("device") and not sess.get("device"):
                sess["device"] = prev["device"]
            for k in ("tsdId", "tsdDevice"):     # отчёт с ТСД (tsd.py)
                if prev.get(k) and not sess.get(k):
                    sess[k] = prev[k]
            # Отчёт остаётся у того, кто его создал: правка администратором не
            # уводит его из списка оператора (оператор видит только свои отчёты).
            if prev.get("user_id") and str(prev.get("user_id")) != str(sess.get("user_id") or ""):
                sess["editedBy"] = sess.get("user_login", "")
                sess["user_id"] = prev["user_id"]
                sess["user_login"] = prev.get("user_login", "")
        replaced = _upsert(sess, sess_id, task_key, dl_key)
    # Журнал событий КМ — для графика массы и итогов дня.
    km_events.record_val_session(sess)
    doc_link.forget(sess.get("id"))
    if draft_id:
        from app.routers.val_drafts import close_draft
        try:
            close_draft(draft_id)
        except Exception as e:  # noqa: BLE001 — отчёт уже сохранён, черновик не критичен
            log.warning(f"[DRAFT] черновик {draft_id} не удалён: {e}")
    log_op(sess.get("editedBy") or sess.get("user_login", ""), "Сохранён отчёт валидации",
           f"{_sess_title(sess)} — проверено {sess.get('okCount', 0)} КМ"
           + (f", ошибок {sess.get('failCount')}" if sess.get("failCount") else "")
           + (f", {sess.get('totalWgtKg')} кг" if float(sess.get("totalWgtKg") or 0) else ""))
    try:
        prior = prior_codes.for_session(sess)
    except Exception as e:  # noqa: BLE001 — подсказка, отчёт уже сохранён
        log.warning(f"[PRIOR] {sess.get('id')}: {e}")
        prior = None
    return {"ok": True, "replaced": replaced, "prior": prior, "priorText": prior_codes.text(prior)}


def _upsert(sess: dict, sess_id, task_key, dl_key) -> bool:
    replaced = False
    actor = sess.get("user_login", "")
    for i, s in enumerate(state.val_sessions):
        same_id = sess_id is not None and s.get("id") == sess_id
        same_task = task_key and s.get("task_id") == task_key
        same_dl = dl_key and s.get("dlId") == dl_key and not s.get("task_id") and not task_key
        if same_id or same_task or same_dl:
            lost = _ok_codes(s) - _ok_codes(sess)
            if lost and not same_id and not same_task:
                # Другой отчёт по той же выгрузке без части кодов — сохраняем оба.
                continue
            if lost:
                # Тот же отчёт с меньшим числом кодов — прежняя версия в корзину.
                _trash_put([s], f"перезаписан при сохранении: не стало {len(lost)} КМ", actor)
                log_op(actor, "Отчёт валидации перезаписан — прежняя версия в корзине",
                       f"{_sess_title(s)}: было {s.get('okCount', 0)} ok, стало {sess.get('okCount', 0)}")
            # Дополняем, а не затираем: см. _keep_heavy.
            state.val_sessions[i] = _keep_heavy(sess, s)
            replaced = True
            break
    if not replaced:
        state.val_sessions.insert(0, sess)
    _prune_logged(actor)
    _save_sess([sess.get("id")])
    return replaced


def create_from_print(records: list, actor: str = "", user_id: str = "", device: str = "",
                      production_date: str = "", party_number: str = "") -> dict:
    """Отчёт валидации из напечатанной партии (галочка в окне печати, labels.py).

    Формат — как у отчёта сканирования, все коды сразу «проверены».
    Возвращает {ok, id, count}."""
    seen, rep = set(), []
    gtin0 = ""
    for rec in records or []:
        if not isinstance(rec, dict):
            continue
        code = str(rec.get("code") or "").strip()
        if not code or code in seen:
            continue
        seen.add(code)
        k = doc_link.km_key(code) or ""
        gtin = str(rec.get("gtin") or "") or (k[2:16] if k else "")
        gtin0 = gtin0 or gtin
        # Вес в коде (AI 3103, граммы) — у этикеток с весового терминала
        mw = re.search(r"3103(\d{6})$", code.replace("\x1d", ""))
        rep.append({"code": code, "name": str(rec.get("name") or ""), "weight": int(mw.group(1)) if mw else 0,
                    "gtin": gtin, "scanned": code})
    if not rep:
        return {"ok": False, "error": "нет кодов"}
    card = next((c for c in state.catalog_db if c.get("gtin") == gtin0), None) or {}
    is_w = card.get("variableWeight") in (True, "true")
    for r in rep:
        r["goodsType"] = "weight" if is_w else "unit"
        r["name"] = r["name"] or card.get("name", "")
    sess = {
        "id": int(datetime.now(TZ).timestamp() * 1000), "date": _now_iso(),
        "dlId": "", "dlName": "Взвешивание и печать" if device.startswith("Тензо-М") else "Печать этикеток", "task_id": None,
        "method": "standalone" if is_w else "unit", "source": "print",
        "total": len(rep), "okCount": len(rep), "failCount": 0, "dupCount": 0, "pendingCount": 0,
        "totalWgtKg": f"{sum(r['weight'] for r in rep) / 1000:.3f}", "productGroup": card.get("productGroup", ""),
        "productionDate": (production_date or "")[:10],
        # номер партии из окна печати — отчёт о нанесении подставит его сам
        "partyNumber": (party_number or "").strip(),
        "user_id": user_id or "", "user_login": actor or "", "device": device or "",
        "scanned": [r["code"] for r in rep], "okMap": {str(i): r["code"] for i, r in enumerate(rep)},
        "fails": [], "report": rep,
    }
    with state.val_sessions_lock:
        _upsert(sess, sess["id"], None, None)
    km_events.record_val_session(sess)
    doc_link.forget(sess.get("id"))
    log_op(actor, "Сформирован отчёт валидации по печати",
           f"{card.get('name') or rep[0]['name'] or gtin0}: {len(rep)} КМ"
           + (f", дата производства {sess['productionDate']}" if sess["productionDate"] else ""))
    return {"ok": True, "id": sess["id"], "count": len(rep)}


@router.post("/from-print")
def val_session_from_print(body: dict, actor: str = ""):
    """Отчёт валидации по этикеткам, напечатанным по одной — экран «Взвешивание
    и печать» (static/js/weigh.js): records — напечатанные записи с кодами."""
    return create_from_print(body.get("records") or [], actor, str(body.get("userId") or ""),
                             str(body.get("device") or ""), str(body.get("productionDate") or ""),
                             str(body.get("partyNumber") or ""))


@router.delete("")
def clear_val_sessions(actor: str = ""):
    # Только администратор: ручка доступна напрямую, мимо интерфейса.
    require_role(actor, "admin")
    log_op(actor, "Удалены все отчёты валидации (в корзине)", f"{len(state.val_sessions)} шт.")
    with state.val_sessions_lock:
        _trash_put(list(state.val_sessions), "удалены все отчёты", actor)
        state.val_sessions[:] = []
        _save_sess([])
    prior_codes.invalidate()
    return {"ok": True}


@router.delete("/{sess_id}")
def delete_val_session(sess_id: str, actor: str = ""):
    require_role(actor, "admin")   # см. clear_val_sessions
    gone = next((s for s in state.val_sessions if str(s.get("id", "")) == sess_id), None)
    if gone:
        log_op(actor, "Удалён отчёт валидации (в корзине)", _sess_title(gone))
        _trash_put([gone], "удалён пользователем", actor)
    with state.val_sessions_lock:
        state.val_sessions[:] = [s for s in state.val_sessions if str(s.get("id", "")) != sess_id]
        _save_sess([])
    km_events.delete_detail("val", sess_id)
    doc_link.forget(sess_id)
    prior_codes.invalidate()
    return {"ok": True}


@router.get("/{sess_id}/prior")
def get_val_session_prior(sess_id: str):
    """Где коды отчёта уже были: ранние документы ГИС МТ и отчёты валидации."""
    with state.val_sessions_lock:
        s = next((x for x in state.val_sessions if str(x.get("id", "")) == str(sess_id)), None)
    if not s:
        return {"ok": False, "error": "Отчёт не найден"}
    out = prior_codes.detail(_with_docs_ro(s)[0])
    out["ok"] = True
    return out


def _row_km_key(row: dict) -> str:
    """Ключ КМ строки отчёта (как в val_codes.keys_of и doc_link._session_keys_calc)."""
    for field in ("scanned", "code"):
        k = doc_link.km_key(row.get(field))
        if k:
            return k
    return ""


def _recalc_weight_kg(ok_rows: list) -> str:
    """Пересчитать массу проверенных строк, кг (как _valMassG в validation-check.js)."""
    total_g = 0.0
    unit_cache: dict = {}
    for r in ok_rows:
        try:
            w = float(r.get("weight") or 0)
        except (TypeError, ValueError):
            w = 0.0
        if w <= 0 and r.get("goodsType") != "weight":
            gt = _row_gtin(r)
            if gt not in unit_cache:
                unit_cache[gt] = unit_mass.unit_g(gt)
            w = unit_cache[gt]
        total_g += w
    return f"{total_g / 1000:.3f}"


@router.post("/{sess_id}/remove-prior")
async def remove_val_session_prior(sess_id: str, request: Request):
    """Удалить все повторяющиеся КМ (уже отправлявшиеся/бывшие в ранних отчётах)."""
    body = await request.json()
    return await run_in_threadpool(_remove_prior, sess_id, body if isinstance(body, dict) else {})


def _remove_prior(sess_id: str, body: dict):
    actor = str(body.get("actor") or "").strip()
    delete_if_empty = bool(body.get("delete_if_empty"))
    with state.val_sessions_lock:
        s0 = next((x for x in state.val_sessions if str(x.get("id", "")) == str(sess_id)), None)
        if not s0:
            return {"ok": False, "error": "Отчёт не найден"}
        user = next((x for x in state.users_db if x.get("login") == actor), None)
        role = str((user or {}).get("role") or "")
        if role == "operator":
            same_owner = (str(s0.get("user_id") or "") == str((user or {}).get("id") or "")
                          or str(s0.get("user_login") or "") == actor)
            if not same_owner:
                return JSONResponse({"ok": False, "error": "Можно изменять только свои отчёты"}, status_code=403)
        elif role != "admin":
            require_role(actor, "admin")
        shown = _with_docs_ro(s0)[0]
        lock = _lock_info(shown)
        if lock["locked"]:
            return JSONResponse({"ok": False, "locked": True,
                                 "error": "Отчёт уже передан в ГИС МТ (" + ", ".join(lock["lockedBy"]).lower()
                                          + ") — удалять коды нельзя"}, status_code=409)
    try:
        from app.services import circ_queue
        if any(q.get("state") == "wait" and str(q.get("valSessionId") or "") == str(sess_id)
               for q in circ_queue.list_items()):
            return JSONResponse({"ok": False, "locked": True,
                                 "error": "Ввод в оборот по этому отчёту уже в очереди на отправку — удалять коды нельзя"},
                                status_code=409)
    except SQLAlchemyError as e:
        log.warning("Очередь ввода в оборот не проверена перед удалением повторов: %s", e)

    bad_keys = prior_codes.keys(shown)
    if not bad_keys:
        return {"ok": True, "removed": 0, "remaining": int(s0.get("okCount") or 0),
                "totalWgtKg": str(s0.get("totalWgtKg") or "0.000")}

    deleted_session = False
    gone = None
    updated = None
    removed_count = 0
    with state.val_sessions_lock:
        s = next((x for x in state.val_sessions if str(x.get("id", "")) == str(sess_id)), None)
        if not s:
            return {"ok": False, "error": "Отчёт не найден"}
        lock = _lock_info(_with_docs_ro(s)[0])
        if lock["locked"]:
            return JSONResponse({"ok": False, "locked": True,
                                 "error": "Отчёт уже передан в ГИС МТ (" + ", ".join(lock["lockedBy"]).lower()
                                          + ") — удалять коды нельзя"}, status_code=409)
        new_report = []
        seen_keep = set()
        removed_ok = 0
        removed_rows = 0
        for r in (s.get("report") or []):
            k = _row_km_key(r)
            if k and (k in bad_keys or k in seen_keep):
                removed_rows += 1
                if r.get("scanned"):
                    removed_ok += 1
                continue
            if k:
                seen_keep.add(k)
            new_report.append(r)
        removed_count = removed_ok or removed_rows
        ok_rows = [r for r in new_report if r.get("scanned")]
        if not ok_rows:
            if not delete_if_empty:
                if role != "admin":
                    return {"ok": False, "allPrior": True, "canDelete": False,
                            "removed": removed_rows, "remaining": 0,
                            "error": "Все коды в этом отчёте уже использовались ранее. Попросите администратора удалить отчёт целиком."}
                return {"ok": False, "allPrior": True, "canDelete": True,
                        "removed": removed_rows, "remaining": 0,
                        "error": "Все коды в этом отчёте уже использовались ранее. Удалить отчёт целиком?"}
            require_role(actor, "admin")
            gone = dict(s)
            _trash_put([gone], f"все {removed_rows} КМ были повторными — удалён целиком", actor)
            state.val_sessions[:] = [x for x in state.val_sessions if str(x.get("id", "")) != str(sess_id)]
            _save_sess([])
            deleted_session = True
        else:
            prev_copy = dict(s)
            _trash_put([prev_copy], f"удалено повторяющихся КМ: {removed_count}", actor)
            old_scanned = s.get("scanned") or []
            if old_scanned:
                new_scanned = [c for c in old_scanned if doc_link.km_key(c) not in bad_keys]
            else:
                new_scanned = [r["scanned"] for r in ok_rows]
            s["report"] = new_report
            s["okMap"] = {str(i): r["scanned"] for i, r in enumerate(new_report) if r.get("scanned")}
            s["scanned"] = new_scanned
            s["total"] = len(new_report)
            s["okCount"] = len(ok_rows)
            s["failCount"] = len(s.get("fails") or [])
            s["pendingCount"] = max(0, len(new_report) - len(ok_rows) - s["failCount"])
            s["totalWgtKg"] = _recalc_weight_kg(ok_rows)
            if actor and str(s.get("user_login") or "") != actor:
                s["editedBy"] = actor
            _save_sess([sess_id])
            updated = dict(s)

    _meta_cache.pop(str(sess_id), None)
    _assign_cache["sig"] = None
    doc_link.forget(sess_id)
    prior_codes.invalidate()
    if deleted_session:
        km_events.delete_detail("val", sess_id)
        log_op(actor, "Удалён отчёт валидации (все КМ повторные)", _sess_title(gone or {}))
        return {"ok": True, "deletedSession": True, "removed": removed_count, "remaining": 0}
    km_events.record_val_session(updated)
    log_op(actor, "Удалены повторяющиеся КМ из отчёта валидации",
           f"{_sess_title(updated)}: удалено {removed_count} КМ, осталось {updated['okCount']} КМ ({updated['totalWgtKg']} кг)")
    return {"ok": True, "removed": removed_count, "remaining": updated["okCount"], "totalWgtKg": updated["totalWgtKg"]}


@router.put("/{sess_id}/sent")
def mark_val_session_sent(sess_id: str, body: dict):
    """Отметка «документ по этому отчёту отправлен» — точечно, без пересылки отчёта."""
    field = str(body.get("field") or "").strip()
    id_field = str(body.get("idField") or "").strip()
    # Белый список: только отметки об отправке и дата производства.
    flags = {"sentToReport", "sentToCirc"}
    values = {"valReportId", "valCircId", "productionDate"}
    if (field and field not in flags) or (id_field and id_field not in values):
        return {"ok": False, "error": "Недопустимое поле"}
    with state.val_sessions_lock:
        s = next((x for x in state.val_sessions if str(x.get("id", "")) == str(sess_id)), None)
        if not s:
            return {"ok": False, "error": "Отчёт не найден"}
        if field:
            s[field] = True
        if id_field:
            s[id_field] = str(body.get("idValue") or "")
        _save_sess([sess_id])
    return {"ok": True}


@router.put("/{sess_id}/vsd")
def set_val_session_vsd(sess_id: str, body: dict):
    """ВСД, выбранный для отчёта вручную (если на товар и дату их несколько).
    Пустое значение — снять выбор (ВСД подберётся сам — ближайший по весу из
    свободных); «-» — убрать ВСД из отчёта. Вручную один ВСД можно выбрать и
    для нескольких отчётов — программа сама его не повторяет."""
    uuid_ = str(body.get("uuid") or "").strip()
    with state.val_sessions_lock:
        s = next((x for x in state.val_sessions if str(x.get("id", "")) == str(sess_id)), None)
        if not s:
            return {"ok": False, "error": "Отчёт не найден"}
        if uuid_:
            s["vsdUuid"] = uuid_
        else:
            s.pop("vsdUuid", None)
        _save_sess([sess_id])
    if uuid_ == NO_VSD:
        log_op(str(body.get("actor") or ""), "ВСД убран из отчёта валидации", str(sess_id))
    elif uuid_:
        log_op(str(body.get("actor") or ""), "Выбран ВСД для отчёта валидации", f"{sess_id}: {uuid_}")
    return {"ok": True}


@router.get("/{sess_id}/vsd")
def get_val_session_vsd(sess_id: str):
    """ВСД, назначенный отчёту, — для ввода в оборот (одиночного и пакетного):
    свободные ВСД партии без занятых другими отчётами."""
    return {"ok": True, "vsd": vsd_of(sess_id)}


@router.put("/{sess_id}/processed")
def set_val_session_processed(sess_id: str, body: dict):
    """Пометка отчёта как обработанного — как set_download_processed в downloads.py."""
    with state.val_sessions_lock:
        s = next((x for x in state.val_sessions if str(x.get("id", "")) == sess_id), None)
        if not s:
            return {"ok": False, "error": "Отчёт не найден"}
        processed = bool(body.get("processed", False))
        s["processed"] = processed
        if processed:
            s["processedBy"] = str(body.get("processedBy", "")).strip()
            s["processedAt"] = datetime.now(TZ).isoformat()
        else:
            s["processedBy"] = ""
            s["processedAt"] = ""
        _save_sess([sess_id])
        return {"ok": True, "processed": s["processed"], "processedBy": s["processedBy"], "processedAt": s["processedAt"]}


def _row_gtin(row: dict) -> str:
    """GTIN строки отчёта: поле gtin, иначе 14 цифр после AI '01' в code/scanned.

    В отчётах сканирования без выгрузки заполнено только scanned.
    """
    g = str(row.get("gtin") or "").strip()
    if g:
        return g
    for field in ("code", "scanned"):
        m = re.match(r"^01(\d{14})", str(row.get(field) or ""))
        if m:
            return m.group(1)
    return ""


def _sess_prod_date(s: dict) -> str:
    """Дата производства отчёта, приведённая к YYYY-MM-DD.

    Для отчёта из выгрузки источник правды — сама выгрузка: дату там могли
    поменять после сохранения отчёта."""
    dl_id = s.get("dlId")
    if dl_id:
        d = next((x for x in state.downloads_db if x.get("id") == dl_id), None)
        if d and str(d.get("productionDate") or "").strip():
            return str(d["productionDate"]).strip()[:10]
    return str(s.get("productionDate") or "").strip()[:10]


def _sess_gtins(s: dict) -> set:
    return {g for g in (_row_gtin(r) for r in (s.get("report") or [])) if g}


@router.post("/merge")
async def merge_val_sessions(request: Request):
    # Тело — в рабочем потоке: замки и запись в базу не держат цикл событий.
    return await run_in_threadpool(_merge_val_sessions, await request.json())


def _merge_val_sessions(_body: dict):
    """Объединить несколько отчётов валидации в один.

    Условия: один GTIN, одна дата производства, ни один не отправлен в ГИС МТ.
    Повторы КМ между отчётами — needConfirm, пока не придёт confirm_duplicates;
    код остаётся один раз (дубль ломает документ ГИС МТ). Исходные отчёты
    удаляются, ссылки на них — в mergedFrom.
    """
    body = _body
    ids = [str(i) for i in (body.get("ids") or [])]
    actor = str(body.get("actor") or "")
    confirm_duplicates = bool(body.get("confirm_duplicates"))
    # Только администратор: объединение необратимо.
    require_role(actor, "admin")
    if len(ids) < 2:
        return {"ok": False, "error": "Выберите минимум два отчёта"}

    sessions = [s for s in state.val_sessions if str(s.get("id", "")) in ids]
    if len(sessions) != len(set(ids)):
        return {"ok": False, "error": "Часть выбранных отчётов не найдена — обновите список"}

    sent = [s for s in sessions if s.get("valReportId") or s.get("valCircId")]
    if sent:
        return {"ok": False, "error": "Отчёт уже отправлен в Нанесение/Оборот — объединять нельзя: "
                                      + ", ".join(str(s.get("dlName") or s.get("id")) for s in sent)}

    # ── Одна номенклатура ──
    gtins = set()
    for s in sessions:
        gtins |= _sess_gtins(s)
    if len(gtins) > 1:
        return {"ok": False, "error": "Разная номенклатура (GTIN): " + ", ".join(sorted(gtins))}

    # ── Одна дата производства ──
    dates = {}
    for s in sessions:
        dates.setdefault(_sess_prod_date(s), []).append(str(s.get("dlName") or s.get("id")))
    if "" in dates:
        return {"ok": False, "error": "У отчёта не указана дата производства: " + ", ".join(dates[""])}
    if len(dates) > 1:
        return {"ok": False, "error": "Дата производства не совпадает: "
                                      + "; ".join(f"{d} — {', '.join(names)}" for d, names in sorted(dates.items()))}
    prod_date = next(iter(dates))

    # ── Сборка ──
    # От старых к новым — коды идут в порядке сканирования.
    sessions.sort(key=lambda it: str(it.get("date") or ""))
    report: list = []
    seen_codes: dict = {}          # код -> имя отчёта, где он встретился первым
    cross_dups: list = []          # повторы МЕЖДУ отчётами — о них спрашиваем
    dups = 0
    fails: list = []
    scanned: list = []
    for s in sessions:
        s_name = str(s.get("dlName") or s.get("id"))
        for r in (s.get("report") or []):
            key = str(r.get("scanned") or r.get("code") or "")
            if key and key in seen_codes:
                dups += 1
                cross_dups.append({"code": key, "first": seen_codes[key], "second": s_name})
                continue
            if key:
                seen_codes[key] = s_name
            report.append(r)
        fails += list(s.get("fails") or [])
        scanned += list(s.get("scanned") or [])
        dups += int(s.get("dupCount") or 0)

    # Повторы между отчётами — только с явного подтверждения клиента.
    if cross_dups and not confirm_duplicates:
        return {
            "ok": False,
            "needConfirm": "duplicates",
            "duplicateCount": len(cross_dups),
            "duplicates": cross_dups[:20],   # для показа списком, без простыни
            "totalAfterMerge": len(report),
        }

    ok_rows = [r for r in report if r.get("scanned")]
    weight_g = sum(float(r.get("weight") or 0) for r in ok_rows)
    methods = {s.get("method") or ("download" if s.get("dlId") else "standalone") for s in sessions}
    method = methods.pop() if len(methods) == 1 else "standalone"
    first = sessions[0]
    name = next((r.get("name") for r in report if r.get("name")), "")

    merged = {
        "id": int(datetime.now(TZ).timestamp() * 1000),
        "date": datetime.now(TZ).isoformat(),
        # dlId пустой: отчёт не принадлежит одной выгрузке, дата производства — своя.
        "dlId": "",
        "dlName": (f"Объединено {len(sessions)} отч. — {name}" if name
                   else f"Объединено {len(sessions)} отчётов"),
        "task_id": None,
        "method": method,
        "total": len(report),
        "okCount": len(ok_rows),
        "failCount": len(fails),
        "dupCount": dups,
        "pendingCount": max(0, len(report) - len(ok_rows) - len(fails)),
        "totalWgtKg": f"{weight_g / 1000:.3f}",
        "productGroup": next((s.get("productGroup") for s in sessions if s.get("productGroup")), ""),
        "productionDate": prod_date,
        "user_id": first.get("user_id", ""),
        "user_login": first.get("user_login", ""),
        "device": next((s.get("device") for s in sessions if s.get("device")), ""),
        "scanned": scanned,
        "okMap": {str(i): r.get("scanned") for i, r in enumerate(report) if r.get("scanned")},
        "fails": fails,
        "report": report,
        "merged": True,
        "mergedFrom": [{"id": s.get("id"), "dlName": s.get("dlName", ""), "okCount": s.get("okCount", 0)}
                       for s in sessions],
    }

    keep_out = {str(s.get("id", "")) for s in sessions}
    with state.val_sessions_lock:
        # Исходные отчёты не в корзину: их коды целиком в новом отчёте.
        state.val_sessions[:] = [s for s in state.val_sessions if str(s.get("id", "")) not in keep_out]
        state.val_sessions.insert(0, merged)
        _save_sess([merged.get("id")])
    prior_codes.invalidate()
    log_op(actor, "Объединены отчёты валидации",
           f"{_sess_title(merged)}: {len(sessions)} шт. → {merged['okCount']} КМ, дата производства {prod_date}"
           + (f", повторных КМ отброшено: {len(cross_dups)}" if cross_dups else ""))
    return {"ok": True, "session": merged, "duplicateCount": len(cross_dups)}


# ═══════════════ Восстановление отчётов ══
def _trash_pruned() -> list:
    """Корзина без записей старше TRASH_KEEP_DAYS (чистится при каждом чтении)."""
    t = _db_load(VAL_TRASH_F, [])
    cutoff = datetime.now(TZ) - timedelta(days=TRASH_KEEP_DAYS)
    kept = [x for x in t if (parse_ts((x.get("_trash") or {}).get("at")) or datetime.now(TZ)) >= cutoff
            # объединённые отчёты из корзины убираем — их коды в новом отчёте
            and (x.get("_trash") or {}).get("reason") != "объединён в новый отчёт"]
    if len(kept) != len(t):
        _db_save(VAL_TRASH_F, kept)
    return kept


def _light_trash(e: dict) -> dict:
    out = _light_session(e)
    out["trash"] = e.get("_trash") or {}
    return out


@router.get("/recovery/list")
def recovery_list(actor: str = ""):
    """Корзина отчётов валидации: удалённые и перезаписанные отчёты."""
    require_role(actor, "admin")
    trash = _trash_pruned()
    names = {str(c.get("gtin", "")).zfill(14): c.get("name", "") for c in (state.catalog_db or [])}
    out_trash = []
    for e in trash:
        lt = _light_trash(e)
        # номенклатура отчёта: названия по GTIN из каталога, иначе из строк
        seen, nm = set(), []
        for r in (e.get("report") or []):
            g = _row_gtin(r)
            key = g or str(r.get("name") or "").strip()
            if not key or key in seen:
                continue
            seen.add(key)
            nm.append(names.get(str(g).zfill(14)) if g and names.get(str(g).zfill(14)) else (str(r.get("name") or "").strip() or g))
        lt["names"] = nm
        out_trash.append(lt)
    return {"trash": out_trash, "trashDays": TRASH_KEEP_DAYS}


def _restore_into_list(sess: dict, actor: str, how: str) -> dict:
    with state.val_sessions_lock:
        if any(str(s.get("id", "")) == str(sess.get("id", "")) for s in state.val_sessions):
            sess["id"] = f"{sess.get('id')}-r{int(datetime.now(TZ).timestamp())}"
        state.val_sessions.insert(0, sess)
        _save_sess([sess.get("id")])
    km_events.record_val_session(sess)
    doc_link.forget(sess.get("id"))
    log_op(actor, "Восстановлен отчёт валидации", f"{_sess_title(sess)} — {how}")
    return {"ok": True, "id": sess.get("id")}


@router.delete("/recovery/trash")
def recovery_trash_clear(actor: str = ""):
    """Очистить корзину отчётов валидации целиком."""
    require_role(actor, "admin")
    n = len(_db_load(VAL_TRASH_F, []))
    _db_save(VAL_TRASH_F, [])
    log_op(actor, "Очищена корзина отчётов валидации", f"удалено: {n}")
    return {"ok": True, "deleted": n}


@router.delete("/recovery/trash/{sess_id}")
def recovery_trash_delete(sess_id: str, actor: str = ""):
    """Удалить один отчёт из корзины окончательно."""
    require_role(actor, "admin")
    t = _db_load(VAL_TRASH_F, [])
    keep = [x for x in t if str(x.get("id", "")) != sess_id]
    _db_save(VAL_TRASH_F, keep)
    gone = next((x for x in t if str(x.get("id", "")) == sess_id), None)
    log_op(actor, "Удалён отчёт из корзины валидации", _sess_title(gone) if gone else sess_id)
    return {"ok": True, "deleted": len(t) - len(keep)}


@router.post("/recovery/trash/{sess_id}")
def recovery_from_trash(sess_id: str, actor: str = ""):
    require_role(actor, "admin")
    t = _db_load(VAL_TRASH_F, [])
    idx = next((i for i, e in enumerate(t) if str(e.get("id", "")) == str(sess_id)), None)
    if idx is None:
        return {"ok": False, "error": "В корзине такого отчёта нет"}
    e = t.pop(idx)
    reason = (e.pop("_trash", None) or {}).get("reason", "")
    _db_save(VAL_TRASH_F, t)
    return _restore_into_list(e, actor, "из корзины (" + reason + ")")




# ── Для администратора на ТСД (app/routers/tsd_admin.py) ──

def _doc_brief(d: dict | None) -> dict | None:
    if not d:
        return None
    st = str(d.get("status") or "PENDING")
    return {"id": d.get("id") or "", "status": st, "state": _st_state(st)}


def _vsd_tsd(v: dict | None) -> dict | None:
    """ВСД карточки — без лишних полей (ТСД: экран маленький, сеть медленная)."""
    if not v:
        return None
    keep = ("found", "choose", "removed", "manual", "dup", "uuid", "number", "series", "volume", "unit",
            "total", "alts", "date", "busy")
    out = {k: v[k] for k in keep if k in v}
    if v.get("options"):
        out["options"] = [{"uuid": o.get("uuid", ""), "volume": o.get("volume", ""), "unit": o.get("unit", ""),
                           "busy": bool(o.get("busy"))} for o in v["options"]]
    return out


def tsd_item(it: dict) -> dict:
    """Отчёт валидации для списка на ТСД: товар, КМ и кг, статусы, ВСД, запрос."""
    q = it.get("circQueue") or {}
    gtin = it.get("gtin") or ""
    name = it.get("name") or it.get("dlName") or ""
    if not name and gtin:
        name = next((c.get("name") or "" for c in state.catalog_db if c.get("gtin") == gtin), "")
    return {
        "id": str(it.get("id")), "name": name, "gtin": gtin,
        "prod": str(_prod_fn()(it) or "")[:10], "date": it.get("date") or "",
        "km": int(it.get("okCount") or it.get("total") or 0), "kg": _sess_kg(it),
        "user": it.get("user_login") or "", "source": it.get("source") or it.get("method") or "",
        "state": _sess_state(it, True), "util": _doc_brief(it.get("reportDoc")),
        "circ": _doc_brief(it.get("circDoc")), "queue": q.get("state") or "",
        "queueError": q.get("error") or q.get("checkError") or "",
        "vsd": _vsd_tsd(it.get("vsd")), "sendReq": it.get("sendReq") or None,
    }


def tsd_page(seg: str = "", q: str = "", page: int = 1, limit: int = 20) -> dict:
    """Страница отчётов валидации для ТСД — те же фильтры и счётчики, что в программе."""
    r = page_val_sessions(role="admin", page=page, limit=limit, q=q, seg=seg)
    return {"ok": True, "counts": r["counts"], "total": r["total"], "page": r["page"], "pages": r["pages"],
            "items": [tsd_item(it) for it in r["items"]]}


def set_vsd(sess_id: str, uuid_: str, actor: str) -> dict:
    """Выбор ВСД (с ТСД) — тем же путём, что в программе."""
    return set_val_session_vsd(sess_id, {"uuid": uuid_, "actor": actor})


def set_send_request(ids: list, req: dict | None) -> int:
    """Запрос с ТСД «отправить в ГИС МТ» (req=None — отменить). Подписывает
    и отправляет администратор на ПК: программа покажет запрос в уведомлениях."""
    want = {str(x) for x in ids}
    n = 0
    with state.val_sessions_lock:
        for s in state.val_sessions:
            if str(s.get("id")) not in want:
                continue
            if req:
                s["sendReq"] = dict(req)
            else:
                s.pop("sendReq", None)
            n += 1
        if n:
            _save_sess(want)
    return n


def _req_pending(it: dict) -> bool:
    """Есть что отправлять: нанесения нет или отклонено; ввода в оборот нет
    (и он не ждёт в очереди сервера) или отклонён."""
    rd, cd = it.get("reportDoc"), it.get("circDoc")
    util_left = not rd or _st_state(str(rd.get("status") or "PENDING")) == "bad"
    circ_left = (not cd or _st_state(str(cd.get("status") or "PENDING")) == "bad") \
        and (it.get("circQueue") or {}).get("state") not in ("wait", "sent")
    return util_left or circ_left


def send_requests() -> list:
    """Запросы с ТСД, по которым ещё есть что отправить. Выполненные — снимаются."""
    items = _with_queue(_list_all_light())
    pending, done = [], []
    for it in items:
        if not it.get("sendReq"):
            continue
        (pending if _req_pending(it) else done).append(it)
    if done:
        set_send_request([it.get("id") for it in done], None)
    return pending


def find_code(code: str) -> list:
    """Отчёты валидации, где есть этот код (по первым 24 символам без GS), —
    с документами, ВСД и тем, кто и когда сканировал."""
    key = str(code or "").replace("\x1d", "")[:24]
    if len(key) < 24:
        return []
    if val_codes.ready():      # индекс кодов — без перебора всех отчётов
        want = set(val_codes.sessions_by_code(code))
        with state.val_sessions_lock:
            src = [s for s in state.val_sessions if str(s.get("id")) in want]
    else:
        with state.val_sessions_lock:
            src = [s for s in state.val_sessions
                   if any(str(r.get("scanned") or r.get("code") or "").replace("\x1d", "")[:24] == key
                          for r in (s.get("report") or []))]
    if not src:
        return []
    ids = {str(s.get("id")) for s in src}
    light = [it for it in _with_queue(_list_all_light()) if str(it.get("id")) in ids]
    light = _with_vsd(light, _prod_fn(), pool=_list_all_light())
    return [tsd_item(it) for it in light]
