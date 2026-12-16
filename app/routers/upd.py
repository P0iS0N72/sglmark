"""Сборка кодов идентификации на ТСД для последующей подготовки УПД."""
import csv
import io
import json
import re
from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.authz import require_role
from app.core.config import TZ
from app.core.db import db_read, pg_engine, write_lock
from app.core.oplog import log_op
from app.routers.tsd import auth
from app.services.cis_info import cis_of
from app.stores import state

router = APIRouter(tags=["upd"])


class Assembly(BaseModel):
    tsdId: UUID
    codes: list[str] = Field(min_length=1, max_length=50000)
    device: str = Field(default="", max_length=256)


class ReportSelection(BaseModel):
    ids: list[UUID] = Field(min_length=1)


class CodeRemoval(BaseModel):
    codes: list[str] = Field(min_length=1, max_length=50000)


with write_lock("upd-schema"), pg_engine.begin() as schema_conn:
    schema_conn.execute(text("""CREATE TABLE IF NOT EXISTS upd_reports (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, operator TEXT NOT NULL,
        device TEXT NOT NULL, received TEXT NOT NULL, count INTEGER NOT NULL, codes TEXT NOT NULL
    )"""))
    schema_conn.execute(text("ALTER TABLE upd_reports ADD COLUMN IF NOT EXISTS products TEXT"))
    schema_conn.execute(text("""CREATE TABLE IF NOT EXISTS upd_deleted_reports (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL
    )"""))


def catalog_names() -> dict[str, str]:
    return {str(card["gtin"]).zfill(14): card.get("name") or ""
            for card in state.catalog_db if card.get("gtin")}


def summarize_products(codes: list[str], names: dict[str, str]) -> list[dict]:
    products = {}
    for code in codes:
        gtin = code[2:16]
        if gtin not in products:
            products[gtin] = {"gtin": gtin, "name": names.get(gtin, ""), "count": 0}
        products[gtin]["count"] += 1
    return list(products.values())


def display_products(stored: str | None, codes: str | None, names: dict[str, str]) -> list[dict]:
    if stored is None:
        return summarize_products(json.loads(codes), names)
    products = json.loads(stored)
    for product in products:
        if not product["name"]:
            product["name"] = names.get(product["gtin"], "")
    return products


@router.post("/api/tsd/upd-sync")
def receive(report: Assembly, request: Request):
    user = auth(request, "operator", "admin")
    # Клиент передаёт только AI 01 (GTIN) и AI 21 (серийный номер).
    codes = list(dict.fromkeys(cis_of(code) for code in report.codes))
    if not all(re.fullmatch(r"01[0-9]{14}21[!-~]{1,20}", code) for code in codes):
        raise HTTPException(422, "Ожидается КИ в формате 01 + GTIN + 21 + серия")
    values = dict(id=str(report.tsdId), uid=str(user["id"]), operator=user["login"],
                  device=report.device, received=datetime.now(TZ).isoformat(),
                  count=len(codes), codes=json.dumps(codes, separators=(",", ":")),
                  products=json.dumps(summarize_products(codes, catalog_names()), ensure_ascii=False))
    with write_lock("upd-reports"), pg_engine.begin() as conn:
        deleted_owner = conn.execute(text("SELECT user_id FROM upd_deleted_reports WHERE id=:id"),
                                     {"id": values["id"]}).scalar_one_or_none()
        # Повтор после потерянного ответа ТСД подтверждаем без восстановления удалённого отчёта.
        if deleted_owner == values["uid"]:
            return {"ok": True, "id": values["id"], "tsdId": values["id"]}
        if deleted_owner is not None:
            raise HTTPException(409, "Сборка с этим идентификатором уже передана другим пользователем")
        inserted = conn.execute(text("""INSERT INTO upd_reports
            (id,user_id,operator,device,received,count,codes,products)
            VALUES (:id,:uid,:operator,:device,:received,:count,:codes,:products)
            ON CONFLICT (id) DO NOTHING RETURNING id"""), values).scalar()
        if inserted is None:
            old = conn.execute(text("SELECT user_id,codes FROM upd_reports WHERE id=:id"),
                               {"id": values["id"]}).one()
            if old.user_id != values["uid"] or old.codes != values["codes"]:
                raise HTTPException(409, "Сборка с этим идентификатором уже передана с другими данными")
    return {"ok": True, "id": values["id"], "tsdId": values["id"]}


@router.get("/api/upd-reports")
def list_reports(actor: str = ""):
    require_role(actor, "admin")
    names = catalog_names()
    with db_read() as conn:
        rows = conn.execute(text("""SELECT id,operator,device,received,count,products,
                                    CASE WHEN products IS NULL THEN codes END AS legacy_codes
                                    FROM upd_reports ORDER BY received DESC, id""")).mappings().all()
    reports = []
    for row in rows:
        report = dict(row)
        report["products"] = display_products(report["products"], report.pop("legacy_codes"), names)
        reports.append(report)
    return reports


@router.delete("/api/upd-reports")
def delete_reports(selection: ReportSelection, actor: str = ""):
    require_role(actor, "admin")
    with write_lock("upd-reports"), pg_engine.begin() as conn:
        deleted = conn.execute(text("""WITH removed AS (
            DELETE FROM upd_reports WHERE id = ANY(:ids) RETURNING id, user_id
        )
        INSERT INTO upd_deleted_reports (id, user_id) SELECT id, user_id FROM removed
        """), {"ids": [str(report_id) for report_id in selection.ids]}).rowcount
    if deleted:
        log_op(actor, "Удалены сборки для УПД", f"{deleted} шт.")
    return {"ok": True, "deleted": deleted}


def get_report(report_id: UUID, actor: str):
    require_role(actor, "admin")
    with db_read() as conn:
        report = conn.execute(text("SELECT codes,products FROM upd_reports WHERE id=:id"),
                              {"id": str(report_id)}).one_or_none()
    if report is None:
        raise HTTPException(404, "Сборка не найдена")
    return report


@router.get("/api/upd-reports/{report_id}")
def detail(report_id: UUID, actor: str = ""):
    report = get_report(report_id, actor)
    return {"codes": json.loads(report.codes),
            "products": display_products(report.products, report.codes, catalog_names())}


@router.delete("/api/upd-reports/{report_id}/codes")
def delete_codes(report_id: UUID, body: CodeRemoval, actor: str = ""):
    require_role(actor, "admin")
    targets = set()
    for raw in body.codes:
        s = str(raw or "").strip()
        if not s:
            continue
        targets.add(s)
        targets.add(cis_of(s))
    if not targets:
        raise HTTPException(422, "Не указаны коды для удаления")
    names = catalog_names()
    with write_lock("upd-reports"), pg_engine.begin() as conn:
        row = conn.execute(
            text("SELECT user_id, codes FROM upd_reports WHERE id=:id"),
            {"id": str(report_id)},
        ).one_or_none()
        if row is None:
            raise HTTPException(404, "Сборка не найдена")
        existing = json.loads(row.codes)
        remaining = [c for c in existing if c not in targets and cis_of(c) not in targets]
        removed = len(existing) - len(remaining)
        if not remaining:
            conn.execute(text("DELETE FROM upd_reports WHERE id=:id"), {"id": str(report_id)})
            conn.execute(
                text("INSERT INTO upd_deleted_reports (id, user_id) VALUES (:id, :uid) ON CONFLICT (id) DO NOTHING"),
                {"id": str(report_id), "uid": row.user_id},
            )
            log_op(actor, "Сборка для УПД удалена (удалены все КМ)", f"{removed} шт.")
            return {"ok": True, "removed": removed, "deletedReport": True, "count": 0, "codes": [], "products": []}
        products = summarize_products(remaining, names)
        conn.execute(
            text("UPDATE upd_reports SET count=:count, codes=:codes, products=:products WHERE id=:id"),
            {
                "id": str(report_id),
                "count": len(remaining),
                "codes": json.dumps(remaining, separators=(",", ":")),
                "products": json.dumps(products, ensure_ascii=False),
            },
        )
    if removed:
        log_op(actor, "Сборка для УПД: удалены КМ", f"{removed} шт.")
    return {"ok": True, "removed": removed, "deletedReport": False, "count": len(remaining), "codes": remaining, "products": products}


@router.get("/api/upd-reports/{report_id}/csv")
def export_csv(report_id: UUID, actor: str = ""):
    out = io.StringIO(newline="")
    writer = csv.writer(out, delimiter=";")
    writer.writerows((code,) for code in json.loads(get_report(report_id, actor).codes))
    return Response(out.getvalue().encode("utf-8"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="upd-{report_id}.csv"'})
