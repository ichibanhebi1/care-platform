# backend/app/api/v1/search.py
# Symphony (care-platform) - RBAC-scoped global search backend for the
# Command Palette (Cmd/Ctrl + K).
#
# All scope (org/facility/roles) is derived from the authenticated JWT
# context. Client-supplied role filters are never trusted.

import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import text
from uuid import UUID
from pydantic import BaseModel

from backend.app.core.rbac import require_any_role
from backend.app.api.v1.hierarchy import is_pharmacy_context
from backend.app.db.session import get_db

# Roles allowed to search medications (eMAR read rights).
EMAR_READ_ROLES = [
    "director_nursing",
    "rph",
    "rn",
    "lpn",
    "med_aide",
    "org_admin",
    "platform_super_admin",
    "super_admin",
]

# Roles permitted to view/review inbound pharmacy orders (matches EMAR_BOARD_ROLES in emar.py).
INBOUND_ORDER_VIEW_ROLES = [
    "director_nursing",
    "rn",
    "lpn",
    "rph",
    "med_aide",
    "org_admin",
    "platform_super_admin",
    "super_admin",
]

# Roles permitted to view controlled-substance / DEA-restricted orders.
CONTROLLED_SUBSTANCE_ROLES = [
    "director_nursing",
    "rph",
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "org_admin",
    "platform_super_admin",
    "super_admin",
]

router = APIRouter(prefix="/api/v1", tags=["search"])

_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def normalize_schedule_times(times: Optional[list[str]]) -> list[str]:
    """Validate HH:MM slots, dedupe preserving first-seen order, sort chronologically."""
    if not times:
        return []
    seen: set[str] = set()
    valid: list[str] = []
    for t in times:
        if not isinstance(t, str):
            continue
        t = t.strip()
        if not t or not _TIME_RE.match(t):
            continue
        h, m = t.split(":")
        normalized = f"{int(h):02d}:{int(m):02d}"
        if normalized in seen:
            continue
        seen.add(normalized)
        valid.append(normalized)
    valid.sort()
    return valid

# ---------------------------------------------------------------------------
# Schemas (mirroring the frontend search result shapes)
# ---------------------------------------------------------------------------


class SearchResident(BaseModel):
    id: str
    mrn: Optional[str] = None
    name: str
    preferred_name: Optional[str] = None
    status: Optional[str] = None
    room: Optional[str] = None
    wing: Optional[str] = None
    facility: Optional[str] = None
    facility_id: Optional[str] = None


class SearchMedication(BaseModel):
    order_id: str
    medication_name: str
    generic_name: Optional[str] = None  # not stored on medication_orders; reserved
    rx_number: Optional[str] = None
    dea_schedule: Optional[str] = None
    is_controlled: bool = False
    status: Optional[str] = None
    frequency: Optional[str] = None
    order_type: Optional[str] = None
    schedules: list[str] = []  # normalized/deduped HH:MM slots
    weekly_weekdays: Optional[list[str]] = None
    vitals_hold_rule: Optional[dict] = None
    instructions: Optional[str] = None
    prescriber_name: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    resident_id: Optional[str] = None
    resident_name: Optional[str] = None
    resident_mrn: Optional[str] = None
    facility_name: Optional[str] = None


class SearchPendingOrder(BaseModel):
    id: str
    rx_number: Optional[str] = None
    medication_name: str
    strength: Optional[str] = None
    route: Optional[str] = None
    resident_name: Optional[str] = None
    mrn: Optional[str] = None
    source_pharmacy: Optional[str] = None
    received_at: Optional[str] = None
    status: str  # "Unmatched" | "Pending Review"
    raw_status: str  # "unmatched" | "pending_review"
    instructions: Optional[str] = None
    is_controlled: bool = False
    dea_schedule: Optional[str] = None
    facility_name: Optional[str] = None


class SearchModule(BaseModel):
    id: str
    label: str
    description: str
    workspace_id: str


class SearchRead(BaseModel):
    query: str
    residents: list[SearchResident]
    medications: list[SearchMedication]
    pending_orders: list[SearchPendingOrder] = []
    modules: list[SearchModule]


# ---------------------------------------------------------------------------
# Static module/workspace catalog with the minimum permission needed to open it.
# ---------------------------------------------------------------------------
MODULE_CATALOG = [
    {
        "id": "emar",
        "label": "eMAR — Medication Pass",
        "description": "Receive Meds, Active Orders & MAR History Grid",
        "workspace_id": "emar",
        "required": ["medications.read"],
    },
    {
        "id": "census",
        "label": "Census — Resident Roster",
        "description": "Unit board, roster, admissions & turns",
        "workspace_id": "census",
        "required": ["residents.read"],
    },
    {
        "id": "vitals",
        "label": "Vitals Reports",
        "description": "Vital sign trends & capture",
        "workspace_id": "vitals-reports",
        "required": ["vitals.read"],
    },
    {
        "id": "pharmacy",
        "label": "Pharmacy Vault",
        "description": "Stock, cycle-fill, narcotics counts & HL7/NCPDP feeds",
        "workspace_id": "pharmacy",
        "required": ["formulary.*"],
    },
    {
        "id": "admin",
        "label": "Admin Console",
        "description": "Staff, RBAC Matrix, AI Theme Studio & BYOAI",
        "workspace_id": "admin",
        "required": ["users.*", "roles.*"],
    },
]


def _normalized_role(ctx: dict) -> str:
    return str(ctx.get("role") or "").strip().lower()


def _can_view_controlled(ctx: dict) -> bool:
    """Allow clinical controlled roles + org_admin/super_admin/platform_super_admin.

    Strictly excludes med_aide and non-clinical/unauthorized roles.
    """
    role = _normalized_role(ctx)
    platform_role = str(ctx.get("platform_role") or "").strip().lower()
    if role in CONTROLLED_SUBSTANCE_ROLES:
        return True
    if platform_role in ("platform_super_admin", "super_admin"):
        return True
    return False


def _pharmacy_resident_scope(ctx: dict, resident_alias: str = "r") -> tuple[str, dict]:
    """Enforce strict resident-level pharmacy visibility in search queries."""
    if not is_pharmacy_context(ctx):
        return "TRUE", {}
    pharmacy_org_id = ctx.get("org_id")
    if not pharmacy_org_id:
        return "FALSE", {}
    return (
        f"{resident_alias}.id IN ("
        "SELECT resident_id FROM core_census.resident_pharmacy_links "
        "WHERE pharmacy_org_id = :pharmacy_org_id AND is_active = TRUE"
        ")",
        {"pharmacy_org_id": pharmacy_org_id},
    )


def _facility_scope(ctx: dict) -> tuple[str, dict]:
    """Return (SQL fragment, params) restricting to the caller's facilities.

    Non-admins see only their JWT facility. org_admin / super_admin /
    platform_super_admin see their whole org. Pharmacy users see only FAC IDs
    actively bound via core_org.pharmacy_facility_links (never CORP-wide).
    """
    role = _normalized_role(ctx)
    platform_role = str(ctx.get("platform_role") or "").strip().lower()
    org_id = ctx.get("org_id")
    facility_id = ctx.get("facility_id")
    if is_pharmacy_context(ctx) and org_id:
        if facility_id:
            return (
                "f.id = :facility_id AND f.id IN ("
                "SELECT facility_id FROM core_org.pharmacy_facility_links "
                "WHERE pharmacy_org_id = :pharmacy_org_id AND is_active = TRUE"
                ")",
                {"facility_id": facility_id, "pharmacy_org_id": org_id},
            )
        return (
            "f.id IN ("
            "SELECT facility_id FROM core_org.pharmacy_facility_links "
            "WHERE pharmacy_org_id = :pharmacy_org_id AND is_active = TRUE"
            ")",
            {"pharmacy_org_id": org_id},
        )
    if (
        role in ("org_admin", "platform_super_admin", "super_admin")
        or platform_role in ("platform_super_admin", "super_admin")
    ) and org_id:
        return "f.org_id = :org_id", {"org_id": org_id}
    return "f.id = :facility_id", {"facility_id": facility_id}


async def _search_residents(
    db: AsyncSession, ctx: dict, q: str, limit: int
) -> list[SearchResident]:
    like = f"%{q}%"
    facility_sql, facility_params = _facility_scope(ctx)
    pharm_sql, pharm_params = _pharmacy_resident_scope(ctx, "r")
    if "facility_id" in facility_params and not facility_params["facility_id"]:
        return []
    # Use r.current_bed_id joined to occupied beds — the exact same source of truth
    # as the Unit Board — so discharged/unassigned residents never show a stale room.
    sql = f"""
        SELECT
            r.id AS id,
            r.mrn AS mrn,
            r.first_name || ' ' || r.last_name AS name,
            r.preferred_name AS preferred_name,
            r.status AS status,
            b.room_number AS room_number,
            b.bed_label AS bed_label,
            w.name AS wing_name,
            f.name AS facility_name,
            f.id AS facility_id
        FROM core_census.residents r
        JOIN core_org.facilities f ON f.id = r.facility_id
        LEFT JOIN core_census.beds b
               ON b.id = r.current_bed_id AND b.status = 'occupied'
        LEFT JOIN core_census.wings w ON w.id = b.wing_id
        WHERE r.status NOT IN ('discharged', 'archived')
          AND {facility_sql}
          AND {pharm_sql}
          AND (
              r.mrn ILIKE :like
              OR r.first_name ILIKE :like
              OR r.last_name ILIKE :like
              OR (r.first_name || ' ' || r.last_name) ILIKE :like
              OR r.preferred_name ILIKE :like
              OR b.room_number ILIKE :like
              OR b.bed_label ILIKE :like
              OR w.name ILIKE :like
          )
        ORDER BY r.last_name, r.first_name
        LIMIT :limit
    """
    params = {"like": like, "limit": limit, **facility_params, **pharm_params}
    result = await db.execute(text(sql), params)
    rows = result.mappings().all()
    out: list[SearchResident] = []
    for row in rows:
        room_parts = [p for p in [row["room_number"], row["bed_label"]] if p]
        out.append(
            SearchResident(
                id=str(row["id"]),
                mrn=row["mrn"],
                name=row["name"] or row["mrn"] or "Resident",
                preferred_name=row["preferred_name"],
                status=row.get("status"),
                room=" · ".join(room_parts) if room_parts else None,
                wing=row["wing_name"],
                facility=row["facility_name"],
                facility_id=str(row["facility_id"]) if row["facility_id"] else None,
            )
        )
    return out


_RX_PREFIX_RE = re.compile(r"^rx[-#\s]*", re.IGNORECASE)


def _rx_search_like(q: str) -> str:
    stripped = _RX_PREFIX_RE.sub("", q.strip()).strip()
    return f"%{stripped or q.strip()}%"


async def _search_medications(
    db: AsyncSession, ctx: dict, q: str, limit: int
) -> list[SearchMedication]:
    like = f"%{q}%"
    rx_like = _rx_search_like(q)
    facility_sql, facility_params = _facility_scope(ctx)
    pharm_sql, pharm_params = _pharmacy_resident_scope(ctx, "r")
    if "facility_id" in facility_params and not facility_params["facility_id"]:
        return []
    controlled_ok = _can_view_controlled(ctx)
    sql = f"""
        SELECT DISTINCT ON (mo.medication_name, mo.rx_number)
            mo.id AS order_id,
            mo.medication_name AS medication_name,
            NULL::text AS generic_name,
            mo.rx_number AS rx_number,
            mo.dea_schedule AS dea_schedule,
            mo.is_controlled AS is_controlled,
            mo.status AS status,
            mo.order_type AS order_type,
            mo.frequency AS frequency,
            mo.schedules AS schedules,
            mo.weekly_weekdays AS weekly_weekdays,
            mo.vitals_hold_rule AS vitals_hold_rule,
            mo.instructions AS instructions,
            mo.prescriber_name AS prescriber_name,
            mo.strength AS strength,
            mo.dosage AS dosage,
            mo.route AS route,
            mo.resident_id AS resident_id,
            r.first_name || ' ' || r.last_name AS resident_name,
            r.mrn AS resident_mrn,
            f.name AS facility_name
        FROM core_emar.medication_orders mo
        JOIN core_census.residents r ON r.id = mo.resident_id
        JOIN core_org.facilities f ON f.id = mo.facility_id
        WHERE mo.status IN ('active', 'held')
          AND f.clinical_enabled = TRUE
          AND {facility_sql}
          AND {pharm_sql}
          AND (
              mo.medication_name ILIKE :like
              OR mo.rx_number ILIKE :like
              OR REGEXP_REPLACE(COALESCE(mo.rx_number, ''), '^rx[-#\\s]*', '', 'i') ILIKE :rx_like
              OR mo.ndc ILIKE :like
              OR mo.instructions ILIKE :like
              OR r.first_name ILIKE :like
              OR r.last_name ILIKE :like
              OR (r.first_name || ' ' || r.last_name) ILIKE :like
              OR r.preferred_name ILIKE :like
              OR r.mrn ILIKE :like
          )
          AND (NOT mo.is_controlled OR :controlled_ok)
        ORDER BY mo.medication_name, mo.rx_number, mo.created_at DESC
        LIMIT :limit
    """
    params = {
        "like": like,
        "rx_like": rx_like,
        "limit": limit,
        "controlled_ok": controlled_ok,
        **facility_params,
        **pharm_params,
    }
    result = await db.execute(text(sql), params)
    rows = result.mappings().all()
    out: list[SearchMedication] = []
    for row in rows:
        out.append(
            SearchMedication(
                order_id=str(row["order_id"]),
                medication_name=row["medication_name"],
                generic_name=row["generic_name"],
                rx_number=row["rx_number"],
                dea_schedule=row["dea_schedule"],
                is_controlled=bool(row["is_controlled"]),
                status=row["status"],
                frequency=row["frequency"],
                order_type=row["order_type"],
                schedules=normalize_schedule_times(row["schedules"] or []),
                weekly_weekdays=row["weekly_weekdays"],
                vitals_hold_rule=row["vitals_hold_rule"],
                instructions=row["instructions"],
                prescriber_name=row["prescriber_name"],
                strength=row["strength"],
                dosage=row["dosage"],
                route=row["route"],
                resident_id=str(row["resident_id"]) if row["resident_id"] else None,
                resident_name=row["resident_name"],
                resident_mrn=row["resident_mrn"],
                facility_name=row["facility_name"],
            )
        )
    return out


async def _search_pending_orders(
    db: AsyncSession, ctx: dict, q: str, limit: int
) -> list[SearchPendingOrder]:
    """Search unreviewed / pending inbound pharmacy orders scoped to caller RBAC & facility."""
    role = _normalized_role(ctx)
    platform_role = str(ctx.get("platform_role") or "").strip().lower()
    if role not in INBOUND_ORDER_VIEW_ROLES and platform_role not in ("platform_super_admin", "super_admin"):
        return []
    like = f"%{q}%"
    rx_like = _rx_search_like(q)
    facility_sql, facility_params = _facility_scope(ctx)
    pharm_sql, pharm_params = _pharmacy_resident_scope(ctx, "r")
    if "facility_id" in facility_params and not facility_params["facility_id"]:
        return []
    controlled_ok = _can_view_controlled(ctx)
    sql = f"""
        SELECT
            ipo.id AS id,
            ipo.rx_number AS rx_number,
            ipo.medication_name AS medication_name,
            ipo.strength AS strength,
            ipo.route AS route,
            ipo.resident_id AS resident_id,
            ipo.patient_name_raw AS patient_name_raw,
            ipo.external_patient_id AS external_patient_id,
            ipo.pharmacy_source AS source_pharmacy,
            ipo.created_at AS received_at,
            ipo.status AS raw_status,
            ipo.raw_sig AS instructions,
            ipo.is_controlled AS is_controlled,
            ipo.dea_schedule AS dea_schedule,
            r.first_name || ' ' || r.last_name AS matched_resident_name,
            r.mrn AS matched_mrn,
            f.name AS facility_name
        FROM core_emar.inbound_pharmacy_orders ipo
        JOIN core_org.facilities f ON f.id = ipo.facility_id
        LEFT JOIN core_census.residents r ON r.id = ipo.resident_id
        WHERE ipo.status IN ('unmatched', 'pending_review')
          AND f.clinical_enabled = TRUE
          AND {facility_sql}
          AND ({pharm_sql})
          AND (NOT COALESCE(ipo.is_controlled, FALSE) OR :controlled_ok)
          AND (
              ipo.rx_number ILIKE :like
              OR REGEXP_REPLACE(COALESCE(ipo.rx_number, ''), '^rx[-#\\s]*', '', 'i') ILIKE :rx_like
              OR ipo.ndc ILIKE :like
              OR ipo.raw_sig ILIKE :like
              OR ipo.medication_name ILIKE :like
              OR ipo.patient_name_raw ILIKE :like
              OR ipo.pharmacy_source ILIKE :like
              OR ipo.external_order_id ILIKE :like
              OR ipo.external_patient_id ILIKE :like
              OR r.first_name ILIKE :like
              OR r.last_name ILIKE :like
              OR (r.first_name || ' ' || r.last_name) ILIKE :like
              OR r.preferred_name ILIKE :like
              OR r.mrn ILIKE :like
          )
        ORDER BY ipo.created_at DESC
        LIMIT :limit
    """
    params = {
        "like": like,
        "rx_like": rx_like,
        "limit": limit,
        "controlled_ok": controlled_ok,
        **facility_params,
        **pharm_params,
    }
    result = await db.execute(text(sql), params)
    rows = result.mappings().all()
    out: list[SearchPendingOrder] = []
    for row in rows:
        raw_st = row["raw_status"] or "unmatched"
        is_unmatched = row["resident_id"] is None or raw_st == "unmatched"
        display_status = "Unmatched" if is_unmatched else "Pending Review"
        received_at = row["received_at"]
        out.append(
            SearchPendingOrder(
                id=str(row["id"]),
                rx_number=row["rx_number"],
                medication_name=row["medication_name"],
                strength=row["strength"],
                route=row["route"],
                resident_name=row["matched_resident_name"] or row["patient_name_raw"],
                mrn=row["matched_mrn"] or row["external_patient_id"],
                source_pharmacy=row["source_pharmacy"],
                received_at=received_at.isoformat() if hasattr(received_at, "isoformat") else (str(received_at) if received_at else None),
                status=display_status,
                raw_status="unmatched" if is_unmatched else "pending_review",
                instructions=row["instructions"],
                is_controlled=bool(row["is_controlled"]),
                dea_schedule=row["dea_schedule"],
                facility_name=row["facility_name"],
            )
        )
    return out


def _search_modules(ctx: dict) -> list[SearchModule]:
    permissions = ctx.get("permissions") or []

    def has(perms: str | list[str]) -> bool:
        required = [perms] if isinstance(perms, str) else perms
        return any(p in permissions for p in required) or "*" in permissions

    out: list[SearchModule] = []
    for m in MODULE_CATALOG:
        if has(m["required"]):
            out.append(
                SearchModule(
                    id=m["id"],
                    label=m["label"],
                    description=m["description"],
                    workspace_id=m["workspace_id"],
                )
            )
    return out


@router.get(
    "/search",
    response_model=SearchRead,
    status_code=status.HTTP_200_OK,
)
async def global_search(
    q: str = Query(..., min_length=1, description="Search query (resident, medication, module)."),
    limit: int = Query(8, ge=1, le=50, description="Max results per section."),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_READ_ROLES),
):
    """
    RBAC-scoped global search for the Command Palette.

    Residents and medications are limited to facilities the caller's JWT
    context authorizes (own facility, or org-wide for org admin / super admin).
    Medications are only returned when the caller holds eMAR read rights, and
    controlled-substance / DEA-restricted orders are hidden unless the caller's
    role permits controlled substances. All scope is derived from the session —
    never from client-supplied filters.
    """
    query = q.strip()
    if not query:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Query is required."
        )

    residents = await _search_residents(db, ctx, query, limit)
    medications = await _search_medications(db, ctx, query, limit)
    pending_orders = await _search_pending_orders(db, ctx, query, limit)
    modules = _search_modules(ctx)

    return SearchRead(
        query=query,
        residents=residents,
        medications=medications,
        pending_orders=pending_orders,
        modules=modules,
    )
