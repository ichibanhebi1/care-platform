# backend/app/api/v1/hierarchy.py
# Symphony (care-platform) — Enterprise Multi-Tenant Hierarchy (CORP ID -> FAC ID)
# & FAC-Scoped + Resident-Scoped Many-to-Many Pharmacy Access

import re
from datetime import datetime, timedelta, timezone
from typing import Any, List, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import AuthContext, get_current_context
from backend.app.core.security import verify_password
from backend.app.db.session import apply_audit_context, get_db
from backend.app.models import Facility, Organization, User
from backend.app.models.core_org import MedCart, NursingStation
from backend.app.models.core_audit import LedgerEntry

router = APIRouter(prefix="/api/v1", tags=["hierarchy"])

SYMPHONY_ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")

# Roles permitted to create new facilities/communities under a CORP ID
CORP_FACILITY_CREATE_ROLES = {"corp_admin", "org_admin", "super_admin", "platform_super_admin", "platform_impl"}
# Roles explicitly restricted to a single Community (FAC ID) — NEVER allowed to create facilities
COMMUNITY_ONLY_ROLES = {
    "facility_admin",
    "executive_director",
    "director_nursing",
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "cna",
    "med_aide",
    "caregiver",
    "maintenance",
}
PHARMACY_ROLES = {"rph", "pharm_tech", "pharmacy_tech"}
PHARMACY_ORG_TYPES = {"pharmacy", "ltc_pharmacy"}


# ---------------------------------------------------------------------------
# Shared Pharmacy Scope Helpers (used by residents.py, census.py, search.py, emar.py)
# ---------------------------------------------------------------------------

def is_pharmacy_context(ctx: Any) -> bool:
    """Return True when the authenticated caller operates as a pharmacy user/org."""
    if ctx is None:
        return False
    if isinstance(ctx, dict):
        role = str(ctx.get("role") or "").strip().lower()
        org_type = str(ctx.get("org_type") or "").strip().lower()
        if ctx.get("is_pharmacy_org") or org_type in PHARMACY_ORG_TYPES:
            return True
        return role in PHARMACY_ROLES
    role = str(getattr(ctx, "role", "") or "").strip().lower()
    org_type = str(getattr(ctx, "org_type", "") or "").strip().lower()
    if getattr(ctx, "is_pharmacy_org", False) or org_type in PHARMACY_ORG_TYPES:
        return True
    return role in PHARMACY_ROLES


async def get_pharmacy_linked_facility_ids(
    db: AsyncSession,
    pharmacy_org_id: UUID,
) -> set[UUID]:
    """Return all FAC IDs actively bound to pharmacy_org_id (never CORP-wide)."""
    res = await db.execute(
        text(
            """
            SELECT facility_id
            FROM core_org.pharmacy_facility_links
            WHERE pharmacy_org_id = :pid
              AND is_active = TRUE
            """
        ),
        {"pid": pharmacy_org_id},
    )
    return {UUID(str(r[0])) for r in res.all() if r[0] is not None}


async def get_pharmacy_assigned_resident_ids(
    db: AsyncSession,
    pharmacy_org_id: UUID,
    facility_id: Optional[UUID] = None,
) -> set[UUID]:
    """Return resident IDs actively assigned to pharmacy_org_id (optionally filtered by FAC ID)."""
    if facility_id is not None:
        res = await db.execute(
            text(
                """
                SELECT resident_id
                FROM core_census.resident_pharmacy_links
                WHERE pharmacy_org_id = :pid
                  AND facility_id = :fid
                  AND is_active = TRUE
                """
            ),
            {"pid": pharmacy_org_id, "fid": facility_id},
        )
    else:
        res = await db.execute(
            text(
                """
                SELECT resident_id
                FROM core_census.resident_pharmacy_links
                WHERE pharmacy_org_id = :pid
                  AND is_active = TRUE
                """
            ),
            {"pid": pharmacy_org_id},
        )
    return {UUID(str(r[0])) for r in res.all() if r[0] is not None}


async def assert_pharmacy_resident_access(
    db: AsyncSession,
    pharmacy_org_id: UUID,
    resident_id: UUID,
    facility_id: Optional[UUID] = None,
) -> None:
    """Enforce strict resident-level pharmacy visibility. Raises HTTP 403 if unassigned."""
    assigned = await get_pharmacy_assigned_resident_ids(db, pharmacy_org_id, facility_id=facility_id)
    if resident_id not in assigned:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Pharmacy is not assigned to this resident",
        )


async def auto_link_resident_pharmacy(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    resident_id: UUID,
    pharmacy_org_id: Optional[UUID] = None,
    pharmacy_source_code: Optional[str] = None,
    assigned_by: Optional[UUID] = None,
) -> Optional[UUID]:
    """Automatically bind (resident_id, pharmacy_org_id) on inbound order match/approval.

    If pharmacy_org_id is not directly provided, resolves it from
    core_org.pharmacy_facility_links via (facility_id, pharmacy_source_code).
    Uses ON CONFLICT (resident_id, pharmacy_org_id) DO NOTHING so existing
    manual or primary assignments are preserved.
    """
    resolved_pharmacy_org_id = pharmacy_org_id
    if resolved_pharmacy_org_id is None and pharmacy_source_code:
        lookup = await db.execute(
            text(
                """
                SELECT pharmacy_org_id
                FROM core_org.pharmacy_facility_links
                WHERE facility_id = :fid
                  AND is_active = TRUE
                  AND LOWER(COALESCE(pharmacy_source_code, '')) = LOWER(:src)
                LIMIT 1
                """
            ),
            {"fid": facility_id, "src": pharmacy_source_code.strip()},
        )
        row = lookup.first()
        if row and row[0]:
            resolved_pharmacy_org_id = UUID(str(row[0]))

    if resolved_pharmacy_org_id is None:
        return None

    await db.execute(
        text(
            """
            INSERT INTO core_census.resident_pharmacy_links (
                id, org_id, facility_id, resident_id, pharmacy_org_id,
                is_primary, assignment_source, assigned_by, is_active,
                created_at, updated_at
            )
            VALUES (
                :id, :org_id, :facility_id, :resident_id, :pharmacy_org_id,
                FALSE, 'auto_order_match', :assigned_by, TRUE,
                now(), now()
            )
            ON CONFLICT (resident_id, pharmacy_org_id) DO NOTHING
            """
        ),
        {
            "id": uuid4(),
            "org_id": org_id,
            "facility_id": facility_id,
            "resident_id": resident_id,
            "pharmacy_org_id": resolved_pharmacy_org_id,
            "assigned_by": assigned_by,
        },
    )
    return resolved_pharmacy_org_id


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class OrgFacilityCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    property_type: str = Field(default="assisted_living")
    clinical_enabled: bool = True
    address_line1: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    zip_code: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    timezone: str = "America/Denver"


class OrgFacilityRead(BaseModel):
    id: UUID
    org_id: UUID
    name: str
    fac_code: Optional[str] = None
    property_type: str = "assisted_living"
    clinical_enabled: bool = True
    enable_controlled_inventory_count: bool = True
    enable_ekits: bool = False
    address_line1: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    zip_code: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    timezone: str = "America/Denver"
    is_active: bool = True
    created_at: Optional[datetime] = None

    @field_validator("enable_controlled_inventory_count", mode="before")
    @classmethod
    def _default_enable_vault(cls, v: Any) -> bool:
        return True if v is None else bool(v)

    @field_validator("enable_ekits", mode="before")
    @classmethod
    def _default_enable_ekits(cls, v: Any) -> bool:
        return False if v is None else bool(v)

    model_config = ConfigDict(from_attributes=True)


class AssignFacilityCorpRequest(BaseModel):
    corp_id: Optional[UUID] = None
    corp_code: Optional[str] = None
    reason_note: Optional[str] = None


class AssignFacilityCorpResponse(BaseModel):
    facility_id: UUID
    fac_code: Optional[str] = None
    name: str
    from_org_id: UUID
    org_id: UUID
    corp_code: Optional[str] = None
    target_corp_name: str
    old_org_deactivated: bool = False
    reparented_tables: dict[str, int] = Field(default_factory=dict)


class CommunityAffiliationRequestCreate(BaseModel):
    corp_code: str = Field(..., min_length=3, max_length=64)
    request_note: Optional[str] = Field(default=None, max_length=1000)
    shift_pin: str = Field(..., min_length=1, max_length=32)
    facility_id: Optional[UUID] = None


class CorpAffiliationInviteCreate(BaseModel):
    fac_code: str = Field(..., min_length=3, max_length=64)
    request_note: Optional[str] = Field(default=None, max_length=1000)
    shift_pin: str = Field(..., min_length=1, max_length=32)


class AffiliationApproveRequest(BaseModel):
    shift_pin: str = Field(..., min_length=1, max_length=32)
    review_note: Optional[str] = Field(default=None, max_length=1000)


class AffiliationDeclineRequest(BaseModel):
    review_note: Optional[str] = Field(default=None, max_length=1000)


class AffiliationRequestRead(BaseModel):
    id: UUID
    facility_id: UUID
    fac_code: Optional[str] = None
    facility_name: str
    source_org_id: UUID
    target_corp_id: UUID
    target_corp_code: Optional[str] = None
    target_corp_name: str
    direction: str  # 'community_request' | 'corp_invite'
    status: str  # 'pending' | 'approved' | 'declined' | 'cancelled' | 'expired'
    requested_by_user_id: UUID
    requested_by_name: Optional[str] = None
    reviewed_by_user_id: Optional[UUID] = None
    request_note: Optional[str] = None
    review_note: Optional[str] = None
    expires_at: datetime
    reviewed_at: Optional[datetime] = None
    created_at: datetime
    # Pre-approval impact preview
    resident_count: int = 0
    active_order_count: int = 0
    facility_staff_count: int = 0
    policy_handoff_summary: str = (
        "Inherits Corporate AI/BAA policy & Corporate shift defaults upon approval"
    )


class AffiliationRequestListRead(BaseModel):
    incoming_approvals: list[AffiliationRequestRead] = Field(default_factory=list)
    outgoing_requests: list[AffiliationRequestRead] = Field(default_factory=list)
    history: list[AffiliationRequestRead] = Field(default_factory=list)


class FacilityPharmacyLinkCreate(BaseModel):
    pharmacy_org_id: UUID
    pharmacy_source_code: Optional[str] = None


class FacilityPharmacyLinkRead(BaseModel):
    id: UUID
    pharmacy_org_id: UUID
    pharmacy_name: str
    corp_code: Optional[str] = None
    facility_id: UUID
    fac_code: Optional[str] = None
    pharmacy_source_code: Optional[str] = None
    is_active: bool = True
    created_at: Optional[datetime] = None


class ResidentPharmacyLinkCreate(BaseModel):
    pharmacy_org_id: UUID
    is_primary: bool = False


class ResidentPharmacyLinkRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    resident_id: UUID
    pharmacy_org_id: UUID
    pharmacy_name: str
    corp_code: Optional[str] = None
    is_primary: bool = False
    assignment_source: str = "manual"
    is_active: bool = True
    created_at: Optional[datetime] = None


# ---------------------------------------------------------------------------
# Helpers for Role Authorization
# ---------------------------------------------------------------------------

def _is_platform_staff(ctx: AuthContext) -> bool:
    return bool(getattr(ctx.user, "is_platform_staff", False)) or str(ctx.role or "").lower() in (
        "platform_super_admin",
        "platform_impl",
        "platform_support",
        "super_admin",
    )


def _can_create_facility_in_org(ctx: AuthContext, org_id: UUID) -> bool:
    role = str(ctx.role or "").strip().lower()
    platform_role = str(getattr(ctx.user, "platform_role", "") or "").strip().lower()
    if getattr(ctx.user, "is_platform_staff", False) and platform_role in ("platform_super_admin", "platform_impl", "super_admin"):
        return True
    if role in ("platform_super_admin", "super_admin"):
        return True
    if role in COMMUNITY_ONLY_ROLES:
        return False
    if role in ("corp_admin", "org_admin") and str(ctx.org_id) == str(org_id):
        return True
    return False


def _can_manage_facility_pharmacies(ctx: AuthContext, facility_org_id: UUID, facility_id: UUID) -> bool:
    if _is_platform_staff(ctx):
        return True
    role = str(ctx.role or "").strip().lower()
    if role in ("corp_admin", "org_admin", "super_admin") and str(ctx.org_id) == str(facility_org_id):
        return True
    if role in ("facility_admin", "executive_director", "director_nursing") and str(ctx.facility_id) == str(facility_id):
        return True
    return False


# ---------------------------------------------------------------------------
# Multi-Property Endpoints (CORP ID -> FAC ID)
# ---------------------------------------------------------------------------

@router.get("/orgs/{org_id}/facilities", response_model=List[OrgFacilityRead])
async def list_org_facilities(
    org_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List Communities/Properties (FAC IDs) under a Corporation (CORP ID).

    - Symphony Platform Staff: can list facilities for any customer CORP ID.
    - Corporate Admins (corp_admin / org_admin): can list all FAC IDs in their own CORP ID.
    - Community Admins / facility staff: scoped strictly to their own FAC ID.
    """
    is_platform = _is_platform_staff(ctx)
    role = str(ctx.role or "").strip().lower()

    if not is_platform and str(ctx.org_id) != str(org_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to view facilities for this organization",
        )

    stmt = select(Facility).where(Facility.org_id == org_id, Facility.is_active == True)  # noqa: E712
    if not is_platform and role not in ("corp_admin", "org_admin", "super_admin"):
        if not ctx.facility_id:
            return []
        stmt = stmt.where(Facility.id == ctx.facility_id)

    result = await db.execute(stmt.order_by(Facility.name))
    facs = result.scalars().all()
    return [OrgFacilityRead.model_validate(f) for f in facs]


@router.post("/orgs/{org_id}/facilities", response_model=OrgFacilityRead, status_code=status.HTTP_201_CREATED)
async def create_org_facility(
    org_id: UUID,
    payload: OrgFacilityCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a new Community/Property (FAC ID) under a Corporation (CORP ID).

    Strictly enforces Corp vs. Community role boundaries:
    - Allowed: Symphony Platform Staff (any customer org) & Corporate Admins (own org).
    - Denied (HTTP 403): Community-level roles (facility_admin, executive_director, director_nursing, etc.).
    """
    if org_id == SYMPHONY_ROOT_ORG_ID:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Symphony Sanctuary (SYM-00000) is a permanent platform org and cannot contain facilities.",
        )

    if not _can_create_facility_in_org(ctx, org_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Community-level roles cannot create new facilities; contact your Corporate Admin or Symphony Platform support.",
        )

    org_res = await db.execute(select(Organization).where(Organization.id == org_id))
    org = org_res.scalar_one_or_none()
    if not org or getattr(org, "org_type", None) == "platform":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Customer organization not found",
        )

    if not bool(getattr(org, "is_corporation", True)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Standalone communities cannot spawn child properties. Assign this community to a Corporation (CORP ID) first.",
        )

    clinical_enabled = payload.clinical_enabled
    if getattr(org, "org_type", None) == "property_management":
        clinical_enabled = False

    new_fac_id = uuid4()
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(new_fac_id),
        source_channel=ctx.source_channel,
    ):
        # Generate deterministic FAC ID via sequence if DB doesn't populate server_default in mocks
        fac_code: Optional[str] = None
        try:
            seq_res = await db.execute(text("SELECT 'FAC-' || nextval('core_org.fac_code_seq')"))
            seq_val = seq_res.scalar()
            if seq_val:
                fac_code = str(seq_val)
        except Exception:
            fac_code = f"FAC-{str(new_fac_id.int)[:5]}"

        new_fac = Facility(
            id=new_fac_id,
            org_id=org_id,
            name=payload.name.strip(),
            fac_code=fac_code,
            property_type=payload.property_type,
            clinical_enabled=clinical_enabled,
            enable_controlled_inventory_count=True,
            enable_ekits=False,
            address_line1=payload.address_line1,
            city=payload.city,
            state=payload.state,
            zip_code=payload.zip_code,
            phone=payload.phone,
            email=payload.email,
            timezone=payload.timezone,
            is_active=True,
        )
        db.add(new_fac)
        db.add(
            LedgerEntry(
                event_type="facility_created",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=org_id,
                facility_id=new_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_org.facilities",
                record_id=new_fac_id,
                operation="INSERT",
                new_values={
                    "name": new_fac.name,
                    "fac_code": fac_code,
                    "property_type": new_fac.property_type,
                    "clinical_enabled": new_fac.clinical_enabled,
                },
            )
        )
        await db.commit()
        try:
            await db.refresh(new_fac)
        except Exception:
            pass

    return OrgFacilityRead.model_validate(new_fac)


_SAFE_SQL_IDENT = re.compile(r"^[a-z_][a-z0-9_]*$")
_FALLBACK_FACILITY_ORG_TABLES = (
    ("core_org", "nursing_stations"),
    ("core_org", "med_carts"),
    ("core_census", "wings"),
    ("core_census", "beds"),
    ("core_census", "residents"),
    ("core_census", "occupancy_events"),
    ("core_census", "resident_pharmacy_links"),
    ("core_emar", "medications"),
    ("core_emar", "medication_orders"),
    ("core_emar", "administrations"),
    ("core_emar", "inbound_interface_messages"),
    ("core_emar", "inbound_pharmacy_orders"),
    ("core_emar", "vital_signs"),
    ("core_emar", "controlled_overrides"),
    ("core_emar", "facility_inventory"),
    ("core_emar", "cycle_fill_batches"),
    ("core_emar", "narcotic_shift_counts"),
    ("core_emar", "narcotic_waste_events"),
    ("core_emar", "diversion_alerts"),
    ("core_emar", "controlled_inventory_cards"),
    ("core_emar", "controlled_count_ledger"),
    ("core_emar", "controlled_shift_counts"),
    ("core_emar", "controlled_discrepancies"),
    ("core_emar", "facility_ekits"),
    ("core_emar", "clinical_order_templates"),
    ("core_emar", "custom_dropdown_options"),
    ("core_emar", "clinical_pass_policies"),
    ("core_compliance", "regulatory_attestations"),
    ("core_iam", "user_custom_roles"),
)


async def execute_facility_corp_transfer(
    db: AsyncSession,
    facility_id: UUID,
    target_corp_id: UUID,
    ctx: AuthContext,
    *,
    reason_note: Optional[str] = None,
    requested_by_user_id: Optional[UUID] = None,
    approval_request_id: Optional[UUID] = None,
    commit: bool = True,
) -> AssignFacilityCorpResponse:
    """Atomically re-parent a Community (FAC ID) into a Customer Corporation (CORP ID).

    Used by both Symphony Platform Staff (`assign-corp`) and the two-sided
    Corporate Affiliation Handshake (`approve`). Uses TIMESTAMPTZ-safe SQL `now()`
    and never mutates immutable `core_audit.ledger`.
    """
    fac_res = await db.execute(select(Facility).where(Facility.id == facility_id))
    fac = fac_res.scalar_one_or_none()
    if not fac or not getattr(fac, "is_active", True):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    target_res = await db.execute(select(Organization).where(Organization.id == target_corp_id))
    target_corp = target_res.scalar_one_or_none()
    if (
        not target_corp
        or getattr(target_corp, "org_type", None) == "platform"
        or getattr(target_corp, "id", None) == SYMPHONY_ROOT_ORG_ID
        or not bool(getattr(target_corp, "is_corporation", False))
        or not bool(getattr(target_corp, "is_active", True))
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Target must be an active customer corporation (is_corporation = TRUE)",
        )

    old_org_id = fac.org_id
    if str(old_org_id) == str(target_corp.id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Facility is already assigned to this corporation",
        )

    old_org_res = await db.execute(select(Organization).where(Organization.id == old_org_id))
    old_org = old_org_res.scalar_one_or_none()

    reparented_tables: dict[str, int] = {}
    old_org_deactivated = False

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(target_corp.id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        # 1. Update core_org.facilities.org_id = target_corp.id (avoid naive/aware mismatch via SQL func.now())
        fac.org_id = target_corp.id
        fac.updated_at = func.now()
        await db.flush()

        # 2. Discover and re-parent all mutable tables with (facility_id, org_id),
        #    strictly excluding immutable core_audit.*, core_org.facilities, and affiliation requests.
        tables_to_update: list[tuple[str, str]] = []
        try:
            col_res = await db.execute(
                text(
                    """
                    SELECT table_schema, table_name
                    FROM information_schema.columns
                    WHERE table_schema NOT IN ('core_audit', 'pg_catalog', 'information_schema')
                    GROUP BY table_schema, table_name
                    HAVING bool_or(column_name = 'facility_id')
                       AND bool_or(column_name = 'org_id')
                    ORDER BY table_schema, table_name
                    """
                )
            )
            for row in col_res.all():
                if row and len(row) >= 2:
                    schema_name, table_name = str(row[0]), str(row[1])
                    if (
                        schema_name != "core_audit"
                        and not (schema_name == "core_org" and table_name in ("facilities", "corp_affiliation_requests"))
                        and not (schema_name == "core_settings" and table_name == "org_ai_settings")
                        and _SAFE_SQL_IDENT.match(schema_name)
                        and _SAFE_SQL_IDENT.match(table_name)
                    ):
                        tables_to_update.append((schema_name, table_name))
        except Exception:
            tables_to_update = []

        if not tables_to_update:
            tables_to_update = list(_FALLBACK_FACILITY_ORG_TABLES)

        for schema_name, table_name in tables_to_update:
            fq = f"{schema_name}.{table_name}"
            res = await db.execute(
                text(
                    f"UPDATE {fq} SET org_id = :to_org_id "
                    f"WHERE facility_id = :fid AND org_id = :from_org_id"
                ),
                {"to_org_id": target_corp.id, "fid": fac.id, "from_org_id": old_org_id},
            )
            rc = int(getattr(res, "rowcount", 0) or 0)
            if rc > 0:
                reparented_tables[fq] = rc

        # Re-parent non-platform users whose org_id = old_org_id and who are assigned to this facility
        user_res = await db.execute(
            text(
                """
                UPDATE core_auth.users
                SET org_id = :to_org_id, updated_at = now()
                WHERE org_id = :from_org_id
                  AND is_platform_staff = FALSE
                  AND id IN (
                      SELECT user_id
                      FROM core_auth.user_facility_roles
                      WHERE facility_id = :fid
                  )
                """
            ),
            {"to_org_id": target_corp.id, "from_org_id": old_org_id, "fid": fac.id},
        )
        u_rc = int(getattr(user_res, "rowcount", 0) or 0)
        if u_rc > 0:
            reparented_tables["core_auth.users"] = u_rc

        # Hand off AI settings cleanly to Corporate AI/BAA inheritance (036):
        # Clear any facility-specific AI override row for the transferring facility_id,
        # and NEVER re-parent old_org's facility_id IS NULL row into target_corp.id
        # (avoiding ux_org_ai_settings_org_default collisions and BAA leaks).
        await db.execute(
            text(
                """
                DELETE FROM core_settings.org_ai_settings
                WHERE facility_id = :fid
                """
            ),
            {"fid": fac.id},
        )
        db.add(
            LedgerEntry(
                event_type="facility_ai_adopted_corp_defaults",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=target_corp.id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_settings.org_ai_settings",
                record_id=fac.id,
                operation="DELETE",
                new_values={
                    "facility_id": str(fac.id),
                    "from_org_id": str(old_org_id),
                    "to_org_id": str(target_corp.id),
                    "source": "org_default",
                },
            )
        )

        # 3. NEVER mutate core_audit.ledger; append an immutable facility_assigned_to_corp entry
        db.add(
            LedgerEntry(
                event_type="facility_assigned_to_corp",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=target_corp.id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_org.facilities",
                record_id=fac.id,
                operation="UPDATE",
                new_values={
                    "facility_id": str(fac.id),
                    "fac_code": getattr(fac, "fac_code", None),
                    "from_org_id": str(old_org_id),
                    "to_org_id": str(target_corp.id),
                    "to_corp_code": getattr(target_corp, "corp_code", None),
                    "requested_by_user_id": str(requested_by_user_id) if requested_by_user_id else None,
                    "approved_by_user_id": str(ctx.user_id),
                    "approval_request_id": str(approval_request_id) if approval_request_id else None,
                    "reason_note": (reason_note or "").strip() or None,
                },
            )
        )

        # 4. Deactivate vacated standalone wrapper org (is_corporation = FALSE)
        #    and merge any platform_staff_scopes onto target_corp.id
        if old_org is not None and not bool(getattr(old_org, "is_corporation", True)):
            rem_res = await db.execute(
                text(
                    """
                    SELECT COUNT(*)
                    FROM core_org.facilities
                    WHERE org_id = :old_org_id
                      AND is_active = TRUE
                      AND id <> :fid
                    """
                ),
                {"old_org_id": old_org_id, "fid": fac.id},
            )
            remaining = int(rem_res.scalar() or 0)
            if remaining == 0:
                old_org.is_active = False
                old_org.updated_at = func.now()
                old_org_deactivated = True

                await db.execute(
                    text(
                        """
                        INSERT INTO core_platform.platform_staff_scopes (platform_user_id, target_org_id, granted_by)
                        SELECT platform_user_id, :to_org_id, granted_by
                        FROM core_platform.platform_staff_scopes
                        WHERE target_org_id = :from_org_id
                        ON CONFLICT (platform_user_id, target_org_id) DO NOTHING
                        """
                    ),
                    {"to_org_id": target_corp.id, "from_org_id": old_org_id},
                )

        # 5. Auto-supersede any other stale pending affiliation requests for this facility
        #    (uses status='cancelled' + review_note='superseded_by_manual_transfer' to stay
        #    compatible with migration 037's CHECK constraint without schema mutation)
        try:
            if approval_request_id is not None:
                sup_res = await db.execute(
                    text(
                        """
                        UPDATE core_org.corp_affiliation_requests
                        SET status = 'cancelled',
                            review_note = COALESCE(review_note, 'superseded_by_approval'),
                            updated_at = NOW()
                        WHERE facility_id = :fid
                          AND status = 'pending'
                          AND id <> :req_id
                        """
                    ),
                    {"fid": fac.id, "req_id": approval_request_id},
                )
            else:
                sup_res = await db.execute(
                    text(
                        """
                        UPDATE core_org.corp_affiliation_requests
                        SET status = 'cancelled',
                            review_note = COALESCE(review_note, 'superseded_by_manual_transfer'),
                            updated_at = NOW()
                        WHERE facility_id = :fid
                          AND status = 'pending'
                        """
                    ),
                    {"fid": fac.id},
                )
            sup_count = int(getattr(sup_res, "rowcount", 0) or 0)
            if sup_count > 0:
                db.add(
                    LedgerEntry(
                        event_type="corp_affiliation_superseded",
                        actor_id=ctx.user_id,
                        actor_role=ctx.role,
                        session_id=ctx.session_id,
                        org_id=target_corp.id,
                        facility_id=fac.id,
                        source_channel=ctx.source_channel,
                        table_name="core_org.corp_affiliation_requests",
                        record_id=fac.id,
                        operation="UPDATE",
                        new_values={
                            "facility_id": str(fac.id),
                            "superseded_count": sup_count,
                            "to_org_id": str(target_corp.id),
                        },
                    )
                )
        except Exception:
            pass

        if commit:
            await db.commit()

    return AssignFacilityCorpResponse(
        facility_id=fac.id,
        fac_code=getattr(fac, "fac_code", None),
        name=fac.name,
        from_org_id=old_org_id,
        org_id=target_corp.id,
        corp_code=getattr(target_corp, "corp_code", None) or getattr(target_corp, "account_number", None),
        target_corp_name=target_corp.name,
        old_org_deactivated=old_org_deactivated,
        reparented_tables=reparented_tables,
    )


@router.post("/facilities/{facility_id}/assign-corp", response_model=AssignFacilityCorpResponse)
async def assign_facility_to_corp(
    facility_id: UUID,
    payload: AssignFacilityCorpRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Assign / re-parent a Community (FAC ID) into a Customer Corporation (CORP ID).

    Restricted to Symphony Platform Staff (platform_super_admin, platform_impl).
    Delegates to `execute_facility_corp_transfer`.
    """
    platform_role = str(getattr(ctx.user, "platform_role", "") or "").strip().lower()
    if not getattr(ctx.user, "is_platform_staff", False) or platform_role not in (
        "platform_super_admin",
        "platform_impl",
        "super_admin",
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Symphony platform_super_admin or platform_impl required",
        )

    if payload.corp_id is None and not (payload.corp_code or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide either corp_id or corp_code",
        )

    target_corp_id = payload.corp_id
    if target_corp_id is None:
        lookup_res = await db.execute(
            select(Organization.id).where(Organization.corp_code == payload.corp_code.strip().upper())
        )
        found_id = lookup_res.scalar_one_or_none()
        if found_id is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Target must be an active customer corporation (is_corporation = TRUE)",
            )
        target_corp_id = found_id

    return await execute_facility_corp_transfer(
        db=db,
        facility_id=facility_id,
        target_corp_id=target_corp_id,
        ctx=ctx,
        reason_note=payload.reason_note,
        commit=True,
    )


class DetachFacilityRequest(BaseModel):
    reason_note: Optional[str] = None


class DetachFacilityResponse(BaseModel):
    facility_id: UUID
    fac_code: Optional[str] = None
    name: str
    from_org_id: UUID
    new_org_id: UUID
    is_corporation: bool = False
    reparented_tables: dict[str, int] = Field(default_factory=dict)


@router.post("/facilities/{facility_id}/detach-to-standalone", response_model=DetachFacilityResponse)
async def detach_facility_to_standalone(
    facility_id: UUID,
    payload: Optional[DetachFacilityRequest] = None,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Detach an affiliated Community (FAC ID) from its Corporation into a fresh
    Standalone Independent Community tenant container (is_corporation = FALSE).

    Callable by Symphony platform_super_admin/platform_impl or authorized Corporate
    Admins (corp_admin, org_admin, super_admin) of the owning corporation.
    """
    fac_res = await db.execute(select(Facility).where(Facility.id == facility_id))
    fac = fac_res.scalar_one_or_none()
    if not fac or not getattr(fac, "is_active", True):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    old_org_id = fac.org_id
    old_org_res = await db.execute(select(Organization).where(Organization.id == old_org_id))
    old_org = old_org_res.scalar_one_or_none()
    if not old_org:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Owning organization not found")
    if not bool(getattr(old_org, "is_corporation", False)):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Facility is already a standalone independent community",
        )

    platform_role = str(getattr(ctx.user, "platform_role", "") or "").strip().lower()
    is_plat = bool(getattr(ctx.user, "is_platform_staff", False)) and platform_role in (
        "platform_super_admin",
        "platform_impl",
        "super_admin",
    )
    caller_role = str(getattr(ctx, "role", "") or "").strip().lower()
    is_corp_owner_admin = (
        str(getattr(ctx, "org_id", "")) == str(old_org_id)
        and caller_role in ("corp_admin", "org_admin", "super_admin")
    )
    if not (is_plat or is_corp_owner_admin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Symphony Platform Staff or owning Corporate Admin required to detach a community",
        )

    new_org_id = uuid4()
    new_org_type = getattr(old_org, "org_type", None) or "senior_living"
    reason_note = ((payload.reason_note if payload else None) or "").strip() or None
    reparented_tables: dict[str, int] = {}

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(new_org_id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        new_org = Organization(
            id=new_org_id,
            name=fac.name,
            org_type=new_org_type,
            is_corporation=False,
            corp_code=None,
            is_active=True,
        )
        db.add(new_org)
        await db.flush()

        fac.org_id = new_org_id
        fac.updated_at = func.now()
        await db.flush()

        tables_to_update: list[tuple[str, str]] = []
        try:
            col_res = await db.execute(
                text(
                    """
                    SELECT table_schema, table_name
                    FROM information_schema.columns
                    WHERE table_schema NOT IN ('core_audit', 'pg_catalog', 'information_schema')
                    GROUP BY table_schema, table_name
                    HAVING bool_or(column_name = 'facility_id')
                       AND bool_or(column_name = 'org_id')
                    ORDER BY table_schema, table_name
                    """
                )
            )
            for row in col_res.all():
                if row and len(row) >= 2:
                    schema_name, table_name = str(row[0]), str(row[1])
                    if (
                        schema_name != "core_audit"
                        and not (schema_name == "core_org" and table_name in ("facilities", "corp_affiliation_requests"))
                        and not (schema_name == "core_settings" and table_name == "org_ai_settings")
                        and _SAFE_SQL_IDENT.match(schema_name)
                        and _SAFE_SQL_IDENT.match(table_name)
                    ):
                        tables_to_update.append((schema_name, table_name))
        except Exception:
            tables_to_update = []

        if not tables_to_update:
            tables_to_update = list(_FALLBACK_FACILITY_ORG_TABLES)

        for schema_name, table_name in tables_to_update:
            fq = f"{schema_name}.{table_name}"
            res = await db.execute(
                text(
                    f"UPDATE {fq} SET org_id = :to_org_id "
                    f"WHERE facility_id = :fid AND org_id = :from_org_id"
                ),
                {"to_org_id": new_org_id, "fid": fac.id, "from_org_id": old_org_id},
            )
            rc = int(getattr(res, "rowcount", 0) or 0)
            if rc > 0:
                reparented_tables[fq] = rc

        user_res = await db.execute(
            text(
                """
                UPDATE core_auth.users
                SET org_id = :to_org_id, updated_at = now()
                WHERE org_id = :from_org_id
                  AND is_platform_staff = FALSE
                  AND id IN (
                      SELECT user_id
                      FROM core_auth.user_facility_roles
                      WHERE facility_id = :fid
                  )
                """
            ),
            {"to_org_id": new_org_id, "from_org_id": old_org_id, "fid": fac.id},
        )
        u_rc = int(getattr(user_res, "rowcount", 0) or 0)
        if u_rc > 0:
            reparented_tables["core_auth.users"] = u_rc

        # Clear any facility-specific AI overrides so no stale corp override leaks
        await db.execute(
            text("DELETE FROM core_settings.org_ai_settings WHERE facility_id = :fid"),
            {"fid": fac.id},
        )

        # Preserve platform_staff_scopes on the newly detached standalone org
        try:
            await db.execute(
                text(
                    """
                    INSERT INTO core_platform.platform_staff_scopes (platform_user_id, target_org_id, granted_by)
                    SELECT platform_user_id, :to_org_id, granted_by
                    FROM core_platform.platform_staff_scopes
                    WHERE target_org_id = :from_org_id
                    ON CONFLICT (platform_user_id, target_org_id) DO NOTHING
                    """
                ),
                {"to_org_id": new_org_id, "from_org_id": old_org_id},
            )
        except Exception:
            pass

        # Auto-supersede any open pending affiliation requests for this facility
        try:
            await db.execute(
                text(
                    """
                    UPDATE core_org.corp_affiliation_requests
                    SET status = 'cancelled',
                        review_note = COALESCE(review_note, 'superseded_by_detach'),
                        updated_at = NOW()
                    WHERE facility_id = :fid
                      AND status = 'pending'
                    """
                ),
                {"fid": fac.id},
            )
        except Exception:
            pass

        db.add(
            LedgerEntry(
                event_type="facility_detached_to_standalone",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=new_org_id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_org.facilities",
                record_id=fac.id,
                operation="UPDATE",
                new_values={
                    "facility_id": str(fac.id),
                    "fac_code": getattr(fac, "fac_code", None),
                    "from_org_id": str(old_org_id),
                    "from_corp_code": getattr(old_org, "corp_code", None),
                    "new_org_id": str(new_org_id),
                    "reason_note": reason_note,
                },
            )
        )
        await db.commit()

    return DetachFacilityResponse(
        facility_id=fac.id,
        fac_code=getattr(fac, "fac_code", None),
        name=fac.name,
        from_org_id=old_org_id,
        new_org_id=new_org_id,
        is_corporation=False,
        reparented_tables=reparented_tables,
    )


# ---------------------------------------------------------------------------
# Migration 037: Two-Sided Corporate Affiliation Handshake Endpoints
# ---------------------------------------------------------------------------

COMMUNITY_HANDSHAKE_ROLES = {"facility_admin", "executive_director", "org_admin", "super_admin"}
CORP_HANDSHAKE_ROLES = {"corp_admin", "org_admin", "super_admin", "platform_super_admin", "platform_impl"}


async def _verify_caller_shift_pin(db: AsyncSession, ctx: AuthContext, shift_pin: str) -> None:
    """Verify the caller's Shift PIN against core_auth.users.pin_hash (HTTP 403 on failure)."""
    pin_clean = (shift_pin or "").strip()
    if not pin_clean:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Valid Shift PIN is required")

    pin_hash = getattr(getattr(ctx, "user", None), "pin_hash", None)
    if not pin_hash:
        res = await db.execute(select(User.pin_hash).where(User.id == ctx.user_id))
        pin_hash = res.scalar_one_or_none()

    if not pin_hash:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No Shift PIN registered on your account. Configure a Shift PIN in User Settings first.",
        )
    try:
        valid = verify_password(pin_clean, pin_hash)
    except Exception:
        valid = False
    if not valid:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid Shift PIN")


async def _load_affiliation_impact_counts(db: AsyncSession, facility_id: UUID) -> tuple[int, int, int]:
    """Compute (resident_count, active_order_count, facility_staff_count) for pre-approval impact preview."""
    res_cnt = 0
    ord_cnt = 0
    staff_cnt = 0
    try:
        r1 = await db.execute(
            text(
                "SELECT COUNT(*) FROM core_census.residents "
                "WHERE facility_id = :fid AND COALESCE(status, 'active') NOT IN ('discharged', 'archived')"
            ),
            {"fid": facility_id},
        )
        res_cnt = int(r1.scalar() or 0)
    except Exception:
        res_cnt = 0
    try:
        r2 = await db.execute(
            text(
                "SELECT COUNT(*) FROM core_emar.medication_orders "
                "WHERE facility_id = :fid AND status IN ('active', 'held')"
            ),
            {"fid": facility_id},
        )
        ord_cnt = int(r2.scalar() or 0)
    except Exception:
        ord_cnt = 0
    try:
        r3 = await db.execute(
            text(
                """
                SELECT COUNT(DISTINCT ufr.user_id)
                FROM core_auth.user_facility_roles ufr
                JOIN core_auth.users u ON u.id = ufr.user_id
                WHERE ufr.facility_id = :fid
                  AND ufr.is_active = TRUE
                  AND u.is_active = TRUE
                  AND u.is_platform_staff = FALSE
                """
            ),
            {"fid": facility_id},
        )
        staff_cnt = int(r3.scalar() or 0)
    except Exception:
        staff_cnt = 0
    return res_cnt, ord_cnt, staff_cnt


@router.post(
    "/affiliation-requests/community-request",
    response_model=AffiliationRequestRead,
    status_code=status.HTTP_201_CREATED,
)
async def create_community_affiliation_request(
    payload: CommunityAffiliationRequestCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Standalone Community Admin requests to join a Corporation via blind CORP ID + Shift PIN."""
    role = str(ctx.role or "").strip().lower()
    is_platform = _is_platform_staff(ctx)
    if not is_platform and role not in COMMUNITY_HANDSHAKE_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Community Admin role required to request corporate affiliation",
        )

    await _verify_caller_shift_pin(db, ctx, payload.shift_pin)

    # Resolve caller's standalone facility
    source_fac_id = payload.facility_id or ctx.facility_id
    if not source_fac_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Active facility_id required")

    fac_res = await db.execute(select(Facility).where(Facility.id == source_fac_id, Facility.is_active == True))  # noqa: E712
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active community not found")

    if not is_platform and str(fac.org_id) != str(ctx.org_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized for this community")

    src_org_res = await db.execute(select(Organization).where(Organization.id == fac.org_id))
    src_org = src_org_res.scalar_one_or_none()
    if not src_org or bool(getattr(src_org, "is_corporation", True)):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only standalone communities can request to join a corporation",
        )

    # Blind CORP ID lookup (generic 404 to prevent enumeration)
    code_norm = payload.corp_code.strip().upper()
    target_res = await db.execute(select(Organization).where(Organization.corp_code == code_norm))
    target_corp = target_res.scalar_one_or_none()
    if (
        not target_corp
        or getattr(target_corp, "org_type", None) == "platform"
        or getattr(target_corp, "id", None) == SYMPHONY_ROOT_ORG_ID
        or not bool(getattr(target_corp, "is_corporation", False))
        or not bool(getattr(target_corp, "is_active", True))
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No eligible corporation found for that CORP ID",
        )

    req_id = uuid4()
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(days=7)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(fac.org_id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_org.corp_affiliation_requests (
                    id, facility_id, source_org_id, target_corp_id, direction,
                    status, requested_by_user_id, request_note, expires_at,
                    created_at, updated_at
                )
                VALUES (
                    :id, :fid, :src_oid, :tgt_cid, 'community_request',
                    'pending', :uid, :note, :exp, NOW(), NOW()
                )
                """
            ),
            {
                "id": req_id,
                "fid": fac.id,
                "src_oid": fac.org_id,
                "tgt_cid": target_corp.id,
                "uid": ctx.user_id,
                "note": (payload.request_note or "").strip() or None,
                "exp": expires_at,
            },
        )
        db.add(
            LedgerEntry(
                event_type="corp_affiliation_requested",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=fac.org_id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_org.corp_affiliation_requests",
                record_id=req_id,
                operation="INSERT",
                new_values={
                    "request_id": str(req_id),
                    "direction": "community_request",
                    "facility_id": str(fac.id),
                    "fac_code": getattr(fac, "fac_code", None),
                    "target_corp_id": str(target_corp.id),
                    "target_corp_code": getattr(target_corp, "corp_code", None),
                },
            )
        )
        await db.commit()

    res_cnt, ord_cnt, staff_cnt = await _load_affiliation_impact_counts(db, fac.id)
    return AffiliationRequestRead(
        id=req_id,
        facility_id=fac.id,
        fac_code=getattr(fac, "fac_code", None),
        facility_name=fac.name,
        source_org_id=fac.org_id,
        target_corp_id=target_corp.id,
        target_corp_code=getattr(target_corp, "corp_code", None),
        target_corp_name=target_corp.name,
        direction="community_request",
        status="pending",
        requested_by_user_id=ctx.user_id,
        requested_by_name=getattr(getattr(ctx, "user", None), "full_name", None),
        request_note=(payload.request_note or "").strip() or None,
        expires_at=expires_at,
        created_at=now,
        resident_count=res_cnt,
        active_order_count=ord_cnt,
        facility_staff_count=staff_cnt,
    )


@router.post(
    "/affiliation-requests/corp-invite",
    response_model=AffiliationRequestRead,
    status_code=status.HTTP_201_CREATED,
)
async def create_corp_affiliation_invite(
    payload: CorpAffiliationInviteCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Corporate Admin invites an existing standalone community via blind FAC ID + Shift PIN."""
    role = str(ctx.role or "").strip().lower()
    is_platform = _is_platform_staff(ctx)
    if not is_platform and role not in CORP_HANDSHAKE_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Corporate Admin role required to invite communities",
        )

    await _verify_caller_shift_pin(db, ctx, payload.shift_pin)

    corp_res = await db.execute(select(Organization).where(Organization.id == ctx.org_id))
    target_corp = corp_res.scalar_one_or_none()
    if (
        not target_corp
        or getattr(target_corp, "org_type", None) == "platform"
        or not bool(getattr(target_corp, "is_corporation", False))
        or not bool(getattr(target_corp, "is_active", True))
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Active customer corporation context required to send affiliation invites",
        )

    # Blind FAC ID lookup (generic 404 to prevent enumeration)
    fac_code_norm = payload.fac_code.strip().upper()
    fac_res = await db.execute(
        select(Facility).where(Facility.fac_code == fac_code_norm, Facility.is_active == True)  # noqa: E712
    )
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No eligible standalone community found for that FAC ID",
        )

    src_org_res = await db.execute(select(Organization).where(Organization.id == fac.org_id))
    src_org = src_org_res.scalar_one_or_none()
    if not src_org or bool(getattr(src_org, "is_corporation", True)) or not bool(getattr(src_org, "is_active", True)):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No eligible standalone community found for that FAC ID",
        )

    req_id = uuid4()
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(days=7)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(target_corp.id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_org.corp_affiliation_requests (
                    id, facility_id, source_org_id, target_corp_id, direction,
                    status, requested_by_user_id, request_note, expires_at,
                    created_at, updated_at
                )
                VALUES (
                    :id, :fid, :src_oid, :tgt_cid, 'corp_invite',
                    'pending', :uid, :note, :exp, NOW(), NOW()
                )
                """
            ),
            {
                "id": req_id,
                "fid": fac.id,
                "src_oid": fac.org_id,
                "tgt_cid": target_corp.id,
                "uid": ctx.user_id,
                "note": (payload.request_note or "").strip() or None,
                "exp": expires_at,
            },
        )
        db.add(
            LedgerEntry(
                event_type="corp_affiliation_invited",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=target_corp.id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_org.corp_affiliation_requests",
                record_id=req_id,
                operation="INSERT",
                new_values={
                    "request_id": str(req_id),
                    "direction": "corp_invite",
                    "facility_id": str(fac.id),
                    "fac_code": getattr(fac, "fac_code", None),
                    "target_corp_id": str(target_corp.id),
                    "target_corp_code": getattr(target_corp, "corp_code", None),
                },
            )
        )
        await db.commit()

    res_cnt, ord_cnt, staff_cnt = await _load_affiliation_impact_counts(db, fac.id)
    return AffiliationRequestRead(
        id=req_id,
        facility_id=fac.id,
        fac_code=getattr(fac, "fac_code", None),
        facility_name=fac.name,
        source_org_id=fac.org_id,
        target_corp_id=target_corp.id,
        target_corp_code=getattr(target_corp, "corp_code", None),
        target_corp_name=target_corp.name,
        direction="corp_invite",
        status="pending",
        requested_by_user_id=ctx.user_id,
        requested_by_name=getattr(getattr(ctx, "user", None), "full_name", None),
        request_note=(payload.request_note or "").strip() or None,
        expires_at=expires_at,
        created_at=now,
        resident_count=res_cnt,
        active_order_count=ord_cnt,
        facility_staff_count=staff_cnt,
    )


@router.get("/affiliation-requests", response_model=AffiliationRequestListRead)
async def list_affiliation_requests(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List incoming approvals, outgoing requests, and history for the active org (with lazy 7-day expiry)."""
    # Lazily expire stale pending requests
    try:
        await db.execute(
            text(
                """
                UPDATE core_org.corp_affiliation_requests
                SET status = 'expired', updated_at = NOW()
                WHERE status = 'pending'
                  AND expires_at < NOW()
                """
            )
        )
        await db.commit()
    except Exception:
        pass

    res = await db.execute(
        text(
            """
            SELECT r.id, r.facility_id, f.fac_code, f.name,
                   r.source_org_id, r.target_corp_id, c.corp_code, c.name,
                   r.direction, r.status, r.requested_by_user_id, u.full_name,
                   r.reviewed_by_user_id, r.request_note, r.review_note,
                   r.expires_at, r.reviewed_at, r.created_at
            FROM core_org.corp_affiliation_requests r
            JOIN core_org.facilities f ON f.id = r.facility_id
            JOIN core_org.organizations c ON c.id = r.target_corp_id
            LEFT JOIN core_auth.users u ON u.id = r.requested_by_user_id
            WHERE r.source_org_id = :oid
               OR r.target_corp_id = :oid
            ORDER BY r.created_at DESC
            """
        ),
        {"oid": ctx.org_id},
    )

    incoming: list[AffiliationRequestRead] = []
    outgoing: list[AffiliationRequestRead] = []
    history: list[AffiliationRequestRead] = []

    for row in res.all():
        fid = UUID(str(row[1]))
        status_val = str(row[9])
        direction = str(row[8])
        src_oid = UUID(str(row[4]))
        tgt_cid = UUID(str(row[5]))

        res_cnt, ord_cnt, staff_cnt = (0, 0, 0)
        if status_val == "pending":
            res_cnt, ord_cnt, staff_cnt = await _load_affiliation_impact_counts(db, fid)

        item = AffiliationRequestRead(
            id=UUID(str(row[0])),
            facility_id=fid,
            fac_code=row[2],
            facility_name=row[3],
            source_org_id=src_oid,
            target_corp_id=tgt_cid,
            target_corp_code=row[6],
            target_corp_name=row[7],
            direction=direction,
            status=status_val,
            requested_by_user_id=UUID(str(row[10])),
            requested_by_name=row[11],
            reviewed_by_user_id=UUID(str(row[12])) if row[12] else None,
            request_note=row[13],
            review_note=row[14],
            expires_at=row[15],
            reviewed_at=row[16],
            created_at=row[17],
            resident_count=res_cnt,
            active_order_count=ord_cnt,
            facility_staff_count=staff_cnt,
        )

        if status_val != "pending":
            history.append(item)
        else:
            is_incoming = (
                (direction == "community_request" and str(tgt_cid) == str(ctx.org_id))
                or (direction == "corp_invite" and str(src_oid) == str(ctx.org_id))
            )
            if is_incoming:
                incoming.append(item)
            else:
                outgoing.append(item)

    return AffiliationRequestListRead(
        incoming_approvals=incoming,
        outgoing_requests=outgoing,
        history=history,
    )


async def _fetch_affiliation_row(db: AsyncSession, request_id: UUID):
    res = await db.execute(
        text(
            """
            SELECT id, facility_id, source_org_id, target_corp_id, direction,
                   status, requested_by_user_id, request_note, expires_at
            FROM core_org.corp_affiliation_requests
            WHERE id = :rid
            """
        ),
        {"rid": request_id},
    )
    row = res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Affiliation request not found")
    return {
        "id": UUID(str(row[0])),
        "facility_id": UUID(str(row[1])),
        "source_org_id": UUID(str(row[2])),
        "target_corp_id": UUID(str(row[3])),
        "direction": str(row[4]),
        "status": str(row[5]),
        "requested_by_user_id": UUID(str(row[6])),
        "request_note": row[7],
        "expires_at": row[8],
    }


def _assert_opposite_party(req: dict, ctx: AuthContext) -> None:
    """Enforce strict opposite-party approval/decline (blocks self-approval with HTTP 403)."""
    if str(req["requested_by_user_id"]) == str(ctx.user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Segregation of duties: the initiating user cannot approve or decline their own affiliation request.",
        )

    if _is_platform_staff(ctx):
        return

    role = str(ctx.role or "").strip().lower()
    if req["direction"] == "community_request":
        if str(ctx.org_id) != str(req["target_corp_id"]) or role not in CORP_HANDSHAKE_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only a Corporate Admin of the target corporation may review this community request.",
            )
    else:  # corp_invite
        if str(ctx.org_id) != str(req["source_org_id"]) or role not in COMMUNITY_HANDSHAKE_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only a Community Admin of the invited community may review this corporate invite.",
            )


@router.post("/affiliation-requests/{request_id}/approve", response_model=AssignFacilityCorpResponse)
async def approve_affiliation_request(
    request_id: UUID,
    payload: AffiliationApproveRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Opposite party approves a pending affiliation request with Shift PIN and executes atomic transfer."""
    req = await _fetch_affiliation_row(db, request_id)
    _assert_opposite_party(req, ctx)
    await _verify_caller_shift_pin(db, ctx, payload.shift_pin)

    if req["status"] != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Affiliation request is already {req['status']}",
        )

    exp = req["expires_at"]
    now = datetime.now(timezone.utc)
    if exp is not None:
        exp_utc = exp if exp.tzinfo else exp.replace(tzinfo=timezone.utc)
        if exp_utc <= now:
            await db.execute(
                text(
                    "UPDATE core_org.corp_affiliation_requests SET status = 'expired', updated_at = NOW() WHERE id = :rid"
                ),
                {"rid": request_id},
            )
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Affiliation request has expired",
            )

    transfer_res = await execute_facility_corp_transfer(
        db=db,
        facility_id=req["facility_id"],
        target_corp_id=req["target_corp_id"],
        ctx=ctx,
        reason_note=payload.review_note or req["request_note"],
        requested_by_user_id=req["requested_by_user_id"],
        approval_request_id=request_id,
        commit=False,
    )

    await db.execute(
        text(
            """
            UPDATE core_org.corp_affiliation_requests
            SET status = 'approved',
                reviewed_by_user_id = :uid,
                review_note = :note,
                reviewed_at = NOW(),
                updated_at = NOW()
            WHERE id = :rid
            """
        ),
        {"uid": ctx.user_id, "note": (payload.review_note or "").strip() or None, "rid": request_id},
    )
    db.add(
        LedgerEntry(
            event_type="corp_affiliation_approved",
            actor_id=ctx.user_id,
            actor_role=ctx.role,
            session_id=ctx.session_id,
            org_id=req["target_corp_id"],
            facility_id=req["facility_id"],
            source_channel=ctx.source_channel,
            table_name="core_org.corp_affiliation_requests",
            record_id=request_id,
            operation="UPDATE",
            approver_id=ctx.user_id,
            new_values={
                "request_id": str(request_id),
                "direction": req["direction"],
                "requested_by_user_id": str(req["requested_by_user_id"]),
                "approved_by_user_id": str(ctx.user_id),
                "facility_id": str(req["facility_id"]),
                "from_org_id": str(req["source_org_id"]),
                "to_org_id": str(req["target_corp_id"]),
                "review_note": (payload.review_note or "").strip() or None,
            },
        )
    )
    await db.commit()
    return transfer_res


@router.post("/affiliation-requests/{request_id}/decline")
async def decline_affiliation_request(
    request_id: UUID,
    payload: AffiliationDeclineRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Opposite party declines a pending affiliation request (zero data moved)."""
    req = await _fetch_affiliation_row(db, request_id)
    _assert_opposite_party(req, ctx)
    if req["status"] != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Affiliation request is already {req['status']}",
        )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(req["facility_id"]),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_org.corp_affiliation_requests
                SET status = 'declined',
                    reviewed_by_user_id = :uid,
                    review_note = :note,
                    reviewed_at = NOW(),
                    updated_at = NOW()
                WHERE id = :rid
                """
            ),
            {"uid": ctx.user_id, "note": (payload.review_note or "").strip() or None, "rid": request_id},
        )
        db.add(
            LedgerEntry(
                event_type="corp_affiliation_declined",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=req["facility_id"],
                source_channel=ctx.source_channel,
                table_name="core_org.corp_affiliation_requests",
                record_id=request_id,
                operation="UPDATE",
                new_values={
                    "request_id": str(request_id),
                    "review_note": (payload.review_note or "").strip() or None,
                },
            )
        )
        await db.commit()

    return {"id": str(request_id), "status": "declined"}


@router.post("/affiliation-requests/{request_id}/cancel")
@router.post("/affiliations/{request_id}/cancel")
async def cancel_affiliation_request(
    request_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Initiating party withdraws/cancels their own pending affiliation request (zero data moved)."""
    req = await _fetch_affiliation_row(db, request_id)
    if not _is_platform_staff(ctx):
        initiating_org_id = (
            req["source_org_id"] if req["direction"] == "community_request" else req["target_corp_id"]
        )
        if str(ctx.org_id) != str(initiating_org_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the initiating organization may cancel this affiliation request",
            )
    if req["status"] != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Affiliation request is already {req['status']}",
        )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(req["facility_id"]),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_org.corp_affiliation_requests
                SET status = 'cancelled',
                    review_note = COALESCE(review_note, 'withdrawn_by_initiator'),
                    updated_at = NOW()
                WHERE id = :rid
                """
            ),
            {"rid": request_id},
        )
        db.add(
            LedgerEntry(
                event_type="corp_affiliation_withdrawn",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=req["facility_id"],
                source_channel=ctx.source_channel,
                table_name="core_org.corp_affiliation_requests",
                record_id=request_id,
                operation="UPDATE",
                new_values={
                    "request_id": str(request_id),
                    "reason": "withdrawn_by_initiator",
                },
            )
        )
        await db.commit()

    return {"id": str(request_id), "status": "cancelled"}


# ---------------------------------------------------------------------------
# Pharmacy <-> Facility (FAC ID) Binding Endpoints
# ---------------------------------------------------------------------------

@router.get("/pharmacies/my-facilities", response_model=List[OrgFacilityRead])
async def list_pharmacy_linked_facilities(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return all FAC IDs actively linked to the caller's pharmacy org (never CORP-wide)."""
    if not is_pharmacy_context(ctx) and not _is_platform_staff(ctx):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Pharmacy context required",
        )
    linked_ids = await get_pharmacy_linked_facility_ids(db, ctx.org_id)
    if not linked_ids:
        return []
    res = await db.execute(
        select(Facility).where(Facility.id.in_(linked_ids), Facility.is_active == True).order_by(Facility.name)  # noqa: E712
    )
    return [OrgFacilityRead.model_validate(f) for f in res.scalars().all()]


@router.get("/facilities/{facility_id}/pharmacies", response_model=List[FacilityPharmacyLinkRead])
async def list_facility_pharmacies(
    facility_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List pharmacy accounts linked to a specific FAC ID."""
    fac_res = await db.execute(select(Facility).where(Facility.id == facility_id))
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    if not _is_platform_staff(ctx) and str(ctx.org_id) != str(fac.org_id):
        # Allow a linked pharmacy to inspect its own link
        if not is_pharmacy_context(ctx):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized for this facility")

    res = await db.execute(
        text(
            """
            SELECT l.id, l.pharmacy_org_id, o.name, o.corp_code, l.facility_id,
                   f.fac_code, l.pharmacy_source_code, l.is_active, l.created_at
            FROM core_org.pharmacy_facility_links l
            JOIN core_org.organizations o ON o.id = l.pharmacy_org_id
            JOIN core_org.facilities f ON f.id = l.facility_id
            WHERE l.facility_id = :fid
              AND l.is_active = TRUE
            ORDER BY o.name
            """
        ),
        {"fid": facility_id},
    )
    return [
        FacilityPharmacyLinkRead(
            id=UUID(str(r[0])),
            pharmacy_org_id=UUID(str(r[1])),
            pharmacy_name=r[2],
            corp_code=r[3],
            facility_id=UUID(str(r[4])),
            fac_code=r[5],
            pharmacy_source_code=r[6],
            is_active=bool(r[7]),
            created_at=r[8],
        )
        for r in res.all()
    ]


@router.post("/facilities/{facility_id}/pharmacies", response_model=FacilityPharmacyLinkRead, status_code=status.HTTP_201_CREATED)
async def link_pharmacy_to_facility(
    facility_id: UUID,
    payload: FacilityPharmacyLinkCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Bind a Pharmacy Account (org_type in ('pharmacy', 'ltc_pharmacy')) to a specific FAC ID."""
    fac_res = await db.execute(select(Facility).where(Facility.id == facility_id))
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    if not _can_manage_facility_pharmacies(ctx, fac.org_id, fac.id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to link pharmacies to this facility")

    pharm_res = await db.execute(select(Organization).where(Organization.id == payload.pharmacy_org_id))
    pharm_org = pharm_res.scalar_one_or_none()
    if not pharm_org or getattr(pharm_org, "org_type", None) not in PHARMACY_ORG_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Target organization must be a pharmacy account (org_type = 'pharmacy' or 'ltc_pharmacy')",
        )

    link_id = uuid4()
    now = datetime.now(timezone.utc)
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(fac.org_id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_org.pharmacy_facility_links (
                    id, pharmacy_org_id, facility_id, pharmacy_source_code,
                    is_active, linked_by, created_at, updated_at
                )
                VALUES (
                    :id, :pid, :fid, :src, TRUE, :uid, now(), now()
                )
                ON CONFLICT (pharmacy_org_id, facility_id) DO UPDATE SET
                    is_active = TRUE,
                    pharmacy_source_code = COALESCE(EXCLUDED.pharmacy_source_code, core_org.pharmacy_facility_links.pharmacy_source_code),
                    linked_by = EXCLUDED.linked_by,
                    updated_at = now()
                """
            ),
            {
                "id": link_id,
                "pid": pharm_org.id,
                "fid": fac.id,
                "src": payload.pharmacy_source_code,
                "uid": ctx.user_id,
            },
        )
        await db.commit()

    return FacilityPharmacyLinkRead(
        id=link_id,
        pharmacy_org_id=pharm_org.id,
        pharmacy_name=pharm_org.name,
        corp_code=getattr(pharm_org, "corp_code", None) or getattr(pharm_org, "account_number", None),
        facility_id=fac.id,
        fac_code=getattr(fac, "fac_code", None),
        pharmacy_source_code=payload.pharmacy_source_code,
        is_active=True,
        created_at=now,
    )


@router.delete("/facilities/{facility_id}/pharmacies/{pharmacy_org_id}", status_code=status.HTTP_200_OK)
async def unlink_pharmacy_from_facility(
    facility_id: UUID,
    pharmacy_org_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Unlink a Pharmacy Account from a specific FAC ID."""
    fac_res = await db.execute(select(Facility).where(Facility.id == facility_id))
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    if not _can_manage_facility_pharmacies(ctx, fac.org_id, fac.id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to unlink pharmacies from this facility")

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(fac.org_id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_org.pharmacy_facility_links
                SET is_active = FALSE, updated_at = now()
                WHERE facility_id = :fid AND pharmacy_org_id = :pid
                """
            ),
            {"fid": facility_id, "pid": pharmacy_org_id},
        )
        await db.commit()

    return {"facility_id": str(facility_id), "pharmacy_org_id": str(pharmacy_org_id), "is_active": False}


# ---------------------------------------------------------------------------
# Many-to-Many Resident <-> Pharmacy Assignment Endpoints
# ---------------------------------------------------------------------------

@router.get("/residents/{resident_id}/pharmacies", response_model=List[ResidentPharmacyLinkRead])
async def list_resident_pharmacies(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List all active pharmacies assigned to a resident."""
    if is_pharmacy_context(ctx):
        await assert_pharmacy_resident_access(db, ctx.org_id, resident_id)

    res = await db.execute(
        text(
            """
            SELECT rpl.id, rpl.org_id, rpl.facility_id, rpl.resident_id,
                   rpl.pharmacy_org_id, o.name, o.corp_code,
                   rpl.is_primary, rpl.assignment_source, rpl.is_active, rpl.created_at
            FROM core_census.resident_pharmacy_links rpl
            JOIN core_org.organizations o ON o.id = rpl.pharmacy_org_id
            WHERE rpl.resident_id = :rid
              AND rpl.is_active = TRUE
            ORDER BY rpl.is_primary DESC, o.name ASC
            """
        ),
        {"rid": resident_id},
    )
    return [
        ResidentPharmacyLinkRead(
            id=UUID(str(r[0])),
            org_id=UUID(str(r[1])),
            facility_id=UUID(str(r[2])),
            resident_id=UUID(str(r[3])),
            pharmacy_org_id=UUID(str(r[4])),
            pharmacy_name=r[5],
            corp_code=r[6],
            is_primary=bool(r[7]),
            assignment_source=r[8],
            is_active=bool(r[9]),
            created_at=r[10],
        )
        for r in res.all()
    ]


@router.post("/residents/{resident_id}/pharmacies", response_model=ResidentPharmacyLinkRead, status_code=status.HTTP_201_CREATED)
async def assign_pharmacy_to_resident(
    resident_id: UUID,
    payload: ResidentPharmacyLinkCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Manually assign a facility-linked pharmacy to a resident (supports multiple pharmacies per resident)."""
    res_row = await db.execute(
        text("SELECT id, org_id, facility_id FROM core_census.residents WHERE id = :rid"),
        {"rid": resident_id},
    )
    resident = res_row.first()
    if not resident:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resident not found")

    res_org_id = UUID(str(resident[1]))
    res_fac_id = UUID(str(resident[2]))

    if not _can_manage_facility_pharmacies(ctx, res_org_id, res_fac_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to manage resident pharmacy assignments",
        )

    # Verify pharmacy is actively linked to this resident's FAC ID
    fac_link = await db.execute(
        text(
            """
            SELECT o.name, o.corp_code
            FROM core_org.pharmacy_facility_links pfl
            JOIN core_org.organizations o ON o.id = pfl.pharmacy_org_id
            WHERE pfl.facility_id = :fid
              AND pfl.pharmacy_org_id = :pid
              AND pfl.is_active = TRUE
            """
        ),
        {"fid": res_fac_id, "pid": payload.pharmacy_org_id},
    )
    pharm_row = fac_link.first()
    if not pharm_row:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Pharmacy must be actively linked to this resident's facility (FAC ID) before assignment",
        )

    link_id = uuid4()
    now = datetime.now(timezone.utc)
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(res_org_id),
        facility_id=str(res_fac_id),
        source_channel=ctx.source_channel,
    ):
        if payload.is_primary:
            await db.execute(
                text(
                    """
                    UPDATE core_census.resident_pharmacy_links
                    SET is_primary = FALSE, updated_at = now()
                    WHERE resident_id = :rid AND pharmacy_org_id <> :pid
                    """
                ),
                {"rid": resident_id, "pid": payload.pharmacy_org_id},
            )

        await db.execute(
            text(
                """
                INSERT INTO core_census.resident_pharmacy_links (
                    id, org_id, facility_id, resident_id, pharmacy_org_id,
                    is_primary, assignment_source, assigned_by, is_active,
                    created_at, updated_at
                )
                VALUES (
                    :id, :org_id, :fid, :rid, :pid,
                    :is_primary, 'manual', :uid, TRUE,
                    now(), now()
                )
                ON CONFLICT (resident_id, pharmacy_org_id) DO UPDATE SET
                    is_active = TRUE,
                    is_primary = EXCLUDED.is_primary,
                    assignment_source = 'manual',
                    assigned_by = EXCLUDED.assigned_by,
                    updated_at = now()
                """
            ),
            {
                "id": link_id,
                "org_id": res_org_id,
                "fid": res_fac_id,
                "rid": resident_id,
                "pid": payload.pharmacy_org_id,
                "is_primary": payload.is_primary,
                "uid": ctx.user_id,
            },
        )
        await db.commit()

    return ResidentPharmacyLinkRead(
        id=link_id,
        org_id=res_org_id,
        facility_id=res_fac_id,
        resident_id=resident_id,
        pharmacy_org_id=payload.pharmacy_org_id,
        pharmacy_name=pharm_row[0],
        corp_code=pharm_row[1],
        is_primary=payload.is_primary,
        assignment_source="manual",
        is_active=True,
        created_at=now,
    )


@router.delete("/residents/{resident_id}/pharmacies/{pharmacy_org_id}", status_code=status.HTTP_200_OK)
async def remove_pharmacy_from_resident(
    resident_id: UUID,
    pharmacy_org_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Remove a pharmacy assignment from a resident."""
    res_row = await db.execute(
        text("SELECT id, org_id, facility_id FROM core_census.residents WHERE id = :rid"),
        {"rid": resident_id},
    )
    resident = res_row.first()
    if not resident:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resident not found")

    res_org_id = UUID(str(resident[1]))
    res_fac_id = UUID(str(resident[2]))
    if not _can_manage_facility_pharmacies(ctx, res_org_id, res_fac_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to manage resident pharmacy assignments",
        )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(res_org_id),
        facility_id=str(res_fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_census.resident_pharmacy_links
                SET is_active = FALSE, is_primary = FALSE, updated_at = now()
                WHERE resident_id = :rid AND pharmacy_org_id = :pid
                """
            ),
            {"rid": resident_id, "pid": pharmacy_org_id},
        )
        await db.commit()

    return {"resident_id": str(resident_id), "pharmacy_org_id": str(pharmacy_org_id), "is_active": False}


# =============================================================================
# Priority 3 — Nursing Stations & Med Carts (Cart-Scoped Med Pass & Reporting)
# =============================================================================

STATION_CART_ADMIN_ROLES = {
    "facility_admin",
    "executive_director",
    "director_nursing",
    "don",
    "corp_admin",
    "org_admin",
    "super_admin",
    "platform_super_admin",
    "platform_impl",
}

CART_CHECKOUT_CLINICAL_ROLES = {
    "rn",
    "lpn",
    "med_aide",
    "qma",
    "director_nursing",
    "don",
    "np",
    "pa",
    "md",
    "do",
    "rph",
    "facility_admin",
    "executive_director",
    "corp_admin",
    "org_admin",
    "super_admin",
    "platform_super_admin",
    "platform_impl",
}

VALID_CARE_LEVELS = {"IL", "AL", "MC", "SNF", "GENERAL"}
VALID_CART_TYPES = {"standard", "narcotics_box", "emergency_kit", "mobile_rover"}


class MedCartRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    station_id: Optional[UUID] = None
    station_name: Optional[str] = None
    name: str
    code: str
    cart_type: str = "standard"
    lock_serial: Optional[str] = None
    is_controlled_equipped: bool = True
    assigned_nurse_user_id: Optional[UUID] = None
    assigned_nurse_name: Optional[str] = None
    assigned_shift_at: Optional[datetime] = None
    resident_count: int = 0
    is_active: bool = True
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class NursingStationRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    name: str
    code: str
    floor_label: Optional[str] = None
    wing_label: Optional[str] = None
    care_level: str = "GENERAL"
    room_range: Optional[str] = None
    location_notes: Optional[str] = None
    is_active: bool = True
    resident_count: int = 0
    carts: List[MedCartRead] = []
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class FacilityStationsCartsResponse(BaseModel):
    facility_id: UUID
    stations: List[NursingStationRead] = []
    unassigned_carts: List[MedCartRead] = []
    unassigned_resident_count: int = 0


class NursingStationCreate(BaseModel):
    facility_id: Optional[UUID] = None
    name: str = Field(..., min_length=1, max_length=120)
    code: Optional[str] = Field(None, max_length=32)
    floor_label: Optional[str] = Field(None, max_length=64)
    wing_label: Optional[str] = Field(None, max_length=64)
    care_level: str = Field("GENERAL", max_length=16)
    room_range: Optional[str] = Field(None, max_length=120)
    location_notes: Optional[str] = Field(None, max_length=500)


class NursingStationUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    code: Optional[str] = Field(None, max_length=32)
    floor_label: Optional[str] = Field(None, max_length=64)
    wing_label: Optional[str] = Field(None, max_length=64)
    care_level: Optional[str] = Field(None, max_length=16)
    room_range: Optional[str] = Field(None, max_length=120)
    location_notes: Optional[str] = Field(None, max_length=500)
    is_active: Optional[bool] = None


class MedCartCreate(BaseModel):
    facility_id: Optional[UUID] = None
    station_id: Optional[UUID] = None
    name: str = Field(..., min_length=1, max_length=120)
    code: Optional[str] = Field(None, max_length=32)
    cart_type: str = Field("standard", max_length=24)
    lock_serial: Optional[str] = Field(None, max_length=64)
    is_controlled_equipped: bool = True


class MedCartUpdate(BaseModel):
    station_id: Optional[UUID] = None
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    code: Optional[str] = Field(None, max_length=32)
    cart_type: Optional[str] = Field(None, max_length=24)
    lock_serial: Optional[str] = Field(None, max_length=64)
    is_controlled_equipped: Optional[bool] = None
    is_active: Optional[bool] = None


class ResidentMedCartAssignRequest(BaseModel):
    med_cart_id: Optional[UUID] = None


def _resolve_target_facility_id(ctx: AuthContext, requested_facility_id: Optional[UUID]) -> UUID:
    target = requested_facility_id or ctx.facility_id
    if not target:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An active facility_id is required for nursing stations and med carts.",
        )
    if (
        requested_facility_id
        and ctx.facility_id
        and str(requested_facility_id) != str(ctx.facility_id)
        and str(ctx.role or "").lower() not in CORP_FACILITY_CREATE_ROLES
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are restricted to your assigned facility.",
        )
    return target


def _require_station_cart_admin(ctx: AuthContext) -> None:
    if str(ctx.role or "").strip().lower() not in STATION_CART_ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Community Admins, DONs, Corporate Admins, or Symphony Staff may manage stations and med carts.",
        )


def _auto_code(prefix: str, name: str) -> str:
    slug = re.sub(r"[^A-Z0-9]+", "-", name.upper()).strip("-")[:14] or "ITEM"
    return f"{prefix}-{slug}-{uuid4().hex[:4].upper()}"[:32]


@router.get("/facilities/stations-carts", response_model=FacilityStationsCartsResponse)
async def list_facility_stations_and_carts(
    facility_id: Optional[UUID] = Query(None),
    include_inactive: bool = Query(False),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return active nursing stations (with nested med carts, resident counts, and checked-out nurse)
    plus unassigned carts and unassigned resident count for the active FAC ID."""
    target_fac_id = _resolve_target_facility_id(ctx, facility_id)

    st_q = select(NursingStation).where(NursingStation.facility_id == target_fac_id)
    cart_q = select(MedCart).where(MedCart.facility_id == target_fac_id)
    if not include_inactive:
        st_q = st_q.where(NursingStation.is_active == True)  # noqa: E712
        cart_q = cart_q.where(MedCart.is_active == True)  # noqa: E712

    st_res = await db.execute(st_q.order_by(NursingStation.name.asc()))
    stations = list(st_res.scalars().all())

    cart_res = await db.execute(cart_q.order_by(MedCart.name.asc()))
    carts = list(cart_res.scalars().all())

    # Resident counts grouped by med_cart_id (active residents)
    res_counts_result = await db.execute(
        text(
            """
            SELECT med_cart_id, COUNT(*)::INT
            FROM core_census.residents
            WHERE facility_id = :fid AND status = 'active'
            GROUP BY med_cart_id
            """
        ),
        {"fid": target_fac_id},
    )
    count_by_cart: dict[UUID, int] = {}
    unassigned_resident_count = 0
    for cid, cnt in res_counts_result.all():
        if cid is None:
            unassigned_resident_count = int(cnt or 0)
        else:
            count_by_cart[UUID(str(cid))] = int(cnt or 0)

    # Resolve assigned nurse names
    nurse_ids = {c.assigned_nurse_user_id for c in carts if c.assigned_nurse_user_id}
    nurse_names: dict[UUID, str] = {}
    if nurse_ids:
        u_res = await db.execute(
            select(User.id, User.full_name, User.email).where(User.id.in_(list(nurse_ids)))
        )
        for uid, full_name, email in u_res.all():
            nurse_names[uid] = full_name or email or str(uid)

    station_name_by_id = {s.id: s.name for s in stations}
    carts_by_station: dict[Optional[UUID], List[MedCartRead]] = {}
    for c in carts:
        cread = MedCartRead(
            id=c.id,
            org_id=c.org_id,
            facility_id=c.facility_id,
            station_id=c.station_id,
            station_name=station_name_by_id.get(c.station_id) if c.station_id else None,
            name=c.name,
            code=c.code,
            cart_type=c.cart_type,
            lock_serial=c.lock_serial,
            is_controlled_equipped=bool(c.is_controlled_equipped),
            assigned_nurse_user_id=c.assigned_nurse_user_id,
            assigned_nurse_name=nurse_names.get(c.assigned_nurse_user_id) if c.assigned_nurse_user_id else None,
            assigned_shift_at=c.assigned_shift_at,
            resident_count=count_by_cart.get(c.id, 0),
            is_active=bool(c.is_active),
            created_at=c.created_at,
            updated_at=c.updated_at,
        )
        carts_by_station.setdefault(c.station_id, []).append(cread)

    station_reads: List[NursingStationRead] = []
    for s in stations:
        s_carts = carts_by_station.get(s.id, [])
        station_reads.append(
            NursingStationRead(
                id=s.id,
                org_id=s.org_id,
                facility_id=s.facility_id,
                name=s.name,
                code=s.code,
                floor_label=s.floor_label,
                wing_label=s.wing_label,
                care_level=s.care_level,
                room_range=getattr(s, "room_range", None),
                location_notes=s.location_notes,
                is_active=bool(s.is_active),
                resident_count=sum(c.resident_count for c in s_carts),
                carts=s_carts,
                created_at=s.created_at,
                updated_at=s.updated_at,
            )
        )

    return FacilityStationsCartsResponse(
        facility_id=target_fac_id,
        stations=station_reads,
        unassigned_carts=carts_by_station.get(None, []),
        unassigned_resident_count=unassigned_resident_count,
    )


@router.post("/facilities/stations", response_model=NursingStationRead, status_code=status.HTTP_201_CREATED)
async def create_nursing_station(
    payload: NursingStationCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a nursing station for the active facility (Community Admin / DON / Corp Admin / Platform Staff)."""
    _require_station_cart_admin(ctx)
    target_fac_id = _resolve_target_facility_id(ctx, payload.facility_id)

    care_level = (payload.care_level or "GENERAL").strip().upper()
    if care_level not in VALID_CARE_LEVELS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid care_level '{care_level}'. Must be one of {sorted(VALID_CARE_LEVELS)}.",
        )

    fac_res = await db.execute(select(Facility).where(Facility.id == target_fac_id))
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    station_id = uuid4()
    now = datetime.now(timezone.utc)
    code = (payload.code or "").strip().upper() or _auto_code("ST", payload.name)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(fac.org_id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        station = NursingStation(
            id=station_id,
            org_id=fac.org_id,
            facility_id=fac.id,
            name=payload.name.strip(),
            code=code,
            floor_label=(payload.floor_label or "").strip() or None,
            wing_label=(payload.wing_label or "").strip() or None,
            care_level=care_level,
            room_range=(payload.room_range or "").strip() or None,
            location_notes=(payload.location_notes or "").strip() or None,
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        db.add(station)
        db.add(
            LedgerEntry(
                event_type="nursing_station_created",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=fac.org_id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_org.nursing_stations",
                record_id=station_id,
                operation="INSERT",
                new_values={"name": station.name, "code": station.code, "care_level": station.care_level},
            )
        )
        await db.commit()

    return NursingStationRead(
        id=station.id,
        org_id=station.org_id,
        facility_id=station.facility_id,
        name=station.name,
        code=station.code,
        floor_label=station.floor_label,
        wing_label=station.wing_label,
        care_level=station.care_level,
        room_range=getattr(station, "room_range", None),
        location_notes=station.location_notes,
        is_active=station.is_active,
        resident_count=0,
        carts=[],
        created_at=station.created_at,
        updated_at=station.updated_at,
    )


@router.patch("/facilities/stations/{station_id}", response_model=NursingStationRead)
@router.patch("/facilities/{facility_id}/stations/{station_id}", response_model=NursingStationRead)
async def update_nursing_station(
    station_id: UUID,
    payload: NursingStationUpdate,
    facility_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update or rename a nursing station by immutable UUID (Community Admin / DON / Corp Admin / Platform Staff)."""
    _require_station_cart_admin(ctx)
    st_res = await db.execute(select(NursingStation).where(NursingStation.id == station_id))
    station = st_res.scalar_one_or_none()
    if not station:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nursing station not found")
    if facility_id is not None and str(station.facility_id) != str(facility_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nursing station not found in this facility")
    _resolve_target_facility_id(ctx, station.facility_id)

    old_name = station.name
    if payload.care_level is not None:
        cl = payload.care_level.strip().upper()
        if cl not in VALID_CARE_LEVELS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Invalid care_level '{cl}'.",
            )
        station.care_level = cl
    if payload.name is not None:
        cleaned_name = payload.name.strip()
        if not cleaned_name:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Station name cannot be empty.",
            )
        station.name = cleaned_name
    if payload.code is not None:
        station.code = payload.code.strip().upper()
    if payload.floor_label is not None:
        station.floor_label = payload.floor_label.strip() or None
    if payload.wing_label is not None:
        station.wing_label = payload.wing_label.strip() or None
    if payload.room_range is not None:
        station.room_range = payload.room_range.strip() or None
    if payload.location_notes is not None:
        station.location_notes = payload.location_notes.strip() or None
    if payload.is_active is not None:
        station.is_active = payload.is_active
    station.updated_at = datetime.now(timezone.utc)

    was_renamed = payload.name is not None and station.name != old_name

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(station.org_id),
        facility_id=str(station.facility_id),
        source_channel=ctx.source_channel,
    ):
        db.add(
            LedgerEntry(
                event_type="station_renamed" if was_renamed else "nursing_station_updated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=station.org_id,
                facility_id=station.facility_id,
                source_channel=ctx.source_channel,
                table_name="core_org.nursing_stations",
                record_id=station.id,
                operation="UPDATE",
                new_values={
                    "old_name": old_name,
                    "new_name": station.name,
                    "name": station.name,
                    "code": station.code,
                    "is_active": station.is_active,
                },
            )
        )
        await db.commit()

    return NursingStationRead(
        id=station.id,
        org_id=station.org_id,
        facility_id=station.facility_id,
        name=station.name,
        code=station.code,
        floor_label=station.floor_label,
        wing_label=station.wing_label,
        care_level=station.care_level,
        room_range=getattr(station, "room_range", None),
        location_notes=station.location_notes,
        is_active=station.is_active,
        resident_count=0,
        carts=[],
        created_at=station.created_at,
        updated_at=station.updated_at,
    )


@router.delete("/facilities/stations/{station_id}", status_code=status.HTTP_200_OK)
async def deactivate_nursing_station(
    station_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Soft-deactivate a nursing station."""
    _require_station_cart_admin(ctx)
    st_res = await db.execute(select(NursingStation).where(NursingStation.id == station_id))
    station = st_res.scalar_one_or_none()
    if not station:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nursing station not found")
    _resolve_target_facility_id(ctx, station.facility_id)

    station.is_active = False
    station.updated_at = datetime.now(timezone.utc)
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(station.org_id),
        facility_id=str(station.facility_id),
        source_channel=ctx.source_channel,
    ):
        db.add(
            LedgerEntry(
                event_type="nursing_station_deactivated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=station.org_id,
                facility_id=station.facility_id,
                source_channel=ctx.source_channel,
                table_name="core_org.nursing_stations",
                record_id=station.id,
                operation="UPDATE",
                new_values={"is_active": False},
            )
        )
        await db.commit()

    return {"id": str(station.id), "is_active": False}


@router.post("/facilities/med-carts", response_model=MedCartRead, status_code=status.HTTP_201_CREATED)
async def create_med_cart(
    payload: MedCartCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a medication cart for the active facility."""
    _require_station_cart_admin(ctx)
    target_fac_id = _resolve_target_facility_id(ctx, payload.facility_id)

    cart_type = (payload.cart_type or "standard").strip().lower()
    if cart_type not in VALID_CART_TYPES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid cart_type '{cart_type}'. Must be one of {sorted(VALID_CART_TYPES)}.",
        )

    fac_res = await db.execute(select(Facility).where(Facility.id == target_fac_id))
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    station_name: Optional[str] = None
    if payload.station_id:
        st_res = await db.execute(
            select(NursingStation).where(
                NursingStation.id == payload.station_id,
                NursingStation.facility_id == fac.id,
            )
        )
        st = st_res.scalar_one_or_none()
        if not st:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Selected nursing station does not belong to this facility.",
            )
        station_name = st.name

    cart_id = uuid4()
    now = datetime.now(timezone.utc)
    code = (payload.code or "").strip().upper() or _auto_code("CART", payload.name)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(fac.org_id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        cart = MedCart(
            id=cart_id,
            org_id=fac.org_id,
            facility_id=fac.id,
            station_id=payload.station_id,
            name=payload.name.strip(),
            code=code,
            cart_type=cart_type,
            lock_serial=(payload.lock_serial or "").strip() or None,
            is_controlled_equipped=payload.is_controlled_equipped,
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        db.add(cart)
        db.add(
            LedgerEntry(
                event_type="med_cart_created",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=fac.org_id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_org.med_carts",
                record_id=cart_id,
                operation="INSERT",
                new_values={
                    "name": cart.name,
                    "code": cart.code,
                    "cart_type": cart.cart_type,
                    "station_id": str(cart.station_id) if cart.station_id else None,
                },
            )
        )
        await db.commit()

    return MedCartRead(
        id=cart.id,
        org_id=cart.org_id,
        facility_id=cart.facility_id,
        station_id=cart.station_id,
        station_name=station_name,
        name=cart.name,
        code=cart.code,
        cart_type=cart.cart_type,
        lock_serial=cart.lock_serial,
        is_controlled_equipped=cart.is_controlled_equipped,
        assigned_nurse_user_id=None,
        assigned_nurse_name=None,
        assigned_shift_at=None,
        resident_count=0,
        is_active=cart.is_active,
        created_at=cart.created_at,
        updated_at=cart.updated_at,
    )


@router.patch("/facilities/med-carts/{cart_id}", response_model=MedCartRead)
@router.patch("/facilities/{facility_id}/carts/{cart_id}", response_model=MedCartRead)
async def update_med_cart(
    cart_id: UUID,
    payload: MedCartUpdate,
    facility_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update or rename a medication cart by immutable UUID."""
    _require_station_cart_admin(ctx)
    cart_res = await db.execute(select(MedCart).where(MedCart.id == cart_id))
    cart = cart_res.scalar_one_or_none()
    if not cart:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Med cart not found")
    if facility_id is not None and str(cart.facility_id) != str(facility_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Med cart not found in this facility")
    _resolve_target_facility_id(ctx, cart.facility_id)

    old_name = cart.name
    if payload.cart_type is not None:
        ct = payload.cart_type.strip().lower()
        if ct not in VALID_CART_TYPES:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Invalid cart_type '{ct}'.",
            )
        cart.cart_type = ct
    if payload.station_id is not None:
        st_res = await db.execute(
            select(NursingStation).where(
                NursingStation.id == payload.station_id,
                NursingStation.facility_id == cart.facility_id,
            )
        )
        if not st_res.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Selected nursing station does not belong to this facility.",
            )
        cart.station_id = payload.station_id
    if payload.name is not None:
        cleaned_name = payload.name.strip()
        if not cleaned_name:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Med cart name cannot be empty.",
            )
        cart.name = cleaned_name
    if payload.code is not None:
        cart.code = payload.code.strip().upper()
    if payload.lock_serial is not None:
        cart.lock_serial = payload.lock_serial.strip() or None
    if payload.is_controlled_equipped is not None:
        cart.is_controlled_equipped = payload.is_controlled_equipped
    if payload.is_active is not None:
        cart.is_active = payload.is_active
    cart.updated_at = datetime.now(timezone.utc)

    was_renamed = payload.name is not None and cart.name != old_name

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(cart.org_id),
        facility_id=str(cart.facility_id),
        source_channel=ctx.source_channel,
    ):
        db.add(
            LedgerEntry(
                event_type="cart_renamed" if was_renamed else "med_cart_updated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=cart.org_id,
                facility_id=cart.facility_id,
                source_channel=ctx.source_channel,
                table_name="core_org.med_carts",
                record_id=cart.id,
                operation="UPDATE",
                new_values={
                    "old_name": old_name,
                    "new_name": cart.name,
                    "name": cart.name,
                    "code": cart.code,
                    "is_active": cart.is_active,
                },
            )
        )
        await db.commit()

    return MedCartRead(
        id=cart.id,
        org_id=cart.org_id,
        facility_id=cart.facility_id,
        station_id=cart.station_id,
        name=cart.name,
        code=cart.code,
        cart_type=cart.cart_type,
        lock_serial=cart.lock_serial,
        is_controlled_equipped=cart.is_controlled_equipped,
        assigned_nurse_user_id=cart.assigned_nurse_user_id,
        assigned_shift_at=cart.assigned_shift_at,
        resident_count=0,
        is_active=cart.is_active,
        created_at=cart.created_at,
        updated_at=cart.updated_at,
    )


@router.delete("/facilities/med-carts/{cart_id}", status_code=status.HTTP_200_OK)
async def deactivate_med_cart(
    cart_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Soft-deactivate a medication cart."""
    _require_station_cart_admin(ctx)
    cart_res = await db.execute(select(MedCart).where(MedCart.id == cart_id))
    cart = cart_res.scalar_one_or_none()
    if not cart:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Med cart not found")
    _resolve_target_facility_id(ctx, cart.facility_id)

    cart.is_active = False
    cart.assigned_nurse_user_id = None
    cart.assigned_shift_at = None
    cart.updated_at = datetime.now(timezone.utc)
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(cart.org_id),
        facility_id=str(cart.facility_id),
        source_channel=ctx.source_channel,
    ):
        db.add(
            LedgerEntry(
                event_type="med_cart_deactivated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=cart.org_id,
                facility_id=cart.facility_id,
                source_channel=ctx.source_channel,
                table_name="core_org.med_carts",
                record_id=cart.id,
                operation="UPDATE",
                new_values={"is_active": False},
            )
        )
        await db.commit()

    return {"id": str(cart.id), "is_active": False}


@router.post("/facilities/med-carts/{cart_id}/checkout", response_model=MedCartRead)
async def checkout_med_cart(
    cart_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Claim a medication cart for the authenticated clinician's active shift."""
    if str(ctx.role or "").strip().lower() not in CART_CHECKOUT_CLINICAL_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only clinical staff may check out a medication cart.",
        )

    cart_res = await db.execute(select(MedCart).where(MedCart.id == cart_id))
    cart = cart_res.scalar_one_or_none()
    if not cart or not cart.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active med cart not found")
    _resolve_target_facility_id(ctx, cart.facility_id)

    now = datetime.now(timezone.utc)
    prev_nurse_id = cart.assigned_nurse_user_id
    cart.assigned_nurse_user_id = ctx.user_id
    cart.assigned_shift_at = now
    cart.updated_at = now

    nurse_name = None
    u_res = await db.execute(select(User.full_name, User.email).where(User.id == ctx.user_id))
    u_row = u_res.first()
    if u_row:
        nurse_name = u_row[0] or u_row[1]

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(cart.org_id),
        facility_id=str(cart.facility_id),
        source_channel=ctx.source_channel,
    ):
        db.add(
            LedgerEntry(
                event_type="med_cart_checked_out",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=cart.org_id,
                facility_id=cart.facility_id,
                source_channel=ctx.source_channel,
                table_name="core_org.med_carts",
                record_id=cart.id,
                operation="UPDATE",
                old_values={"assigned_nurse_user_id": str(prev_nurse_id) if prev_nurse_id else None},
                new_values={
                    "assigned_nurse_user_id": str(ctx.user_id),
                    "assigned_nurse_name": nurse_name,
                    "cart_name": cart.name,
                    "assigned_shift_at": now.isoformat(),
                },
            )
        )
        await db.commit()

    return MedCartRead(
        id=cart.id,
        org_id=cart.org_id,
        facility_id=cart.facility_id,
        station_id=cart.station_id,
        name=cart.name,
        code=cart.code,
        cart_type=cart.cart_type,
        lock_serial=cart.lock_serial,
        is_controlled_equipped=cart.is_controlled_equipped,
        assigned_nurse_user_id=cart.assigned_nurse_user_id,
        assigned_nurse_name=nurse_name,
        assigned_shift_at=cart.assigned_shift_at,
        resident_count=0,
        is_active=cart.is_active,
        created_at=cart.created_at,
        updated_at=cart.updated_at,
    )


class ReleaseMedCartRequest(BaseModel):
    bypass_reason: Optional[str] = None


@router.post("/facilities/med-carts/{cart_id}/release", response_model=MedCartRead)
async def release_med_cart(
    cart_id: UUID,
    payload: Optional[ReleaseMedCartRequest] = None,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Release a medication cart at end of shift or handoff."""
    if str(ctx.role or "").strip().lower() not in CART_CHECKOUT_CLINICAL_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only clinical staff may release a medication cart.",
        )

    cart_res = await db.execute(select(MedCart).where(MedCart.id == cart_id))
    cart = cart_res.scalar_one_or_none()
    if not cart or not cart.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active med cart not found")
    _resolve_target_facility_id(ctx, cart.facility_id)

    now = datetime.now(timezone.utc)
    prev_nurse_id = cart.assigned_nurse_user_id
    cart.assigned_nurse_user_id = None
    cart.assigned_shift_at = None
    cart.updated_at = now
    bypass_reason = ((payload.bypass_reason if payload else None) or "").strip() or None

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(cart.org_id),
        facility_id=str(cart.facility_id),
        source_channel=ctx.source_channel,
    ):
        db.add(
            LedgerEntry(
                event_type="med_cart_released_without_count" if bypass_reason else "med_cart_released",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=cart.org_id,
                facility_id=cart.facility_id,
                source_channel=ctx.source_channel,
                table_name="core_org.med_carts",
                record_id=cart.id,
                operation="UPDATE",
                old_values={"assigned_nurse_user_id": str(prev_nurse_id) if prev_nurse_id else None},
                new_values={
                    "assigned_nurse_user_id": None,
                    "cart_name": cart.name,
                    "bypass_reason": bypass_reason,
                },
            )
        )
        await db.commit()

    return MedCartRead(
        id=cart.id,
        org_id=cart.org_id,
        facility_id=cart.facility_id,
        station_id=cart.station_id,
        name=cart.name,
        code=cart.code,
        cart_type=cart.cart_type,
        lock_serial=cart.lock_serial,
        is_controlled_equipped=cart.is_controlled_equipped,
        assigned_nurse_user_id=None,
        assigned_nurse_name=None,
        assigned_shift_at=None,
        resident_count=0,
        is_active=cart.is_active,
        created_at=cart.created_at,
        updated_at=cart.updated_at,
    )


@router.patch("/residents/{resident_id}/med-cart", status_code=status.HTTP_200_OK)
async def assign_resident_med_cart(
    resident_id: UUID,
    payload: ResidentMedCartAssignRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Assign or reassign a resident to a med cart within the same FAC ID.
    Rejects cross-facility cart IDs with HTTP 400."""
    if str(ctx.role or "").strip().lower() not in CART_CHECKOUT_CLINICAL_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to update resident med cart assignment.",
        )

    res_row = await db.execute(
        text("SELECT id, org_id, facility_id, med_cart_id FROM core_census.residents WHERE id = :rid"),
        {"rid": resident_id},
    )
    resident = res_row.first()
    if not resident:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resident not found")

    res_org_id = UUID(str(resident[1]))
    res_fac_id = UUID(str(resident[2]))
    prev_cart_id = resident[3]

    _resolve_target_facility_id(ctx, res_fac_id)

    cart_name: Optional[str] = None
    if payload.med_cart_id is not None:
        cart_res = await db.execute(select(MedCart).where(MedCart.id == payload.med_cart_id))
        cart = cart_res.scalar_one_or_none()
        if not cart or not cart.is_active:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Med cart not found")
        if cart.facility_id != res_fac_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot assign a resident to a med cart belonging to a different facility.",
            )
        cart_name = cart.name

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(res_org_id),
        facility_id=str(res_fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_census.residents
                SET med_cart_id = :cid, updated_at = now()
                WHERE id = :rid
                """
            ),
            {"cid": payload.med_cart_id, "rid": resident_id},
        )
        db.add(
            LedgerEntry(
                event_type="resident_med_cart_assigned",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=res_org_id,
                facility_id=res_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_census.residents",
                record_id=resident_id,
                operation="UPDATE",
                old_values={"med_cart_id": str(prev_cart_id) if prev_cart_id else None},
                new_values={
                    "med_cart_id": str(payload.med_cart_id) if payload.med_cart_id else None,
                    "med_cart_name": cart_name,
                },
            )
        )
        await db.commit()

    return {
        "resident_id": str(resident_id),
        "med_cart_id": str(payload.med_cart_id) if payload.med_cart_id else None,
        "med_cart_name": cart_name,
    }


class FacilityModuleUpdateRequest(BaseModel):
    clinical_enabled: Optional[bool] = None
    enable_controlled_inventory_count: Optional[bool] = None
    enable_ekits: Optional[bool] = None
    timezone: Optional[str] = None
    modules: Optional[dict[str, bool]] = None


MODULE_WRITE_ALLOWED_ROLES = {
    "corp_admin",
    "org_admin",
    "super_admin",
    "facility_admin",
    "executive_director",
    "platform_super_admin",
    "platform_impl",
}


@router.patch("/facilities/{facility_id}/modules", status_code=status.HTTP_200_OK)
async def update_facility_modules(
    facility_id: UUID,
    payload: FacilityModuleUpdateRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update per-community module licensing (RBAC-gated; corp_billing and non-admin roles receive HTTP 403)."""
    role = str(ctx.role or "").strip().lower()
    if role == "corp_billing" or role not in MODULE_WRITE_ALLOWED_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Your role has read-only access to facility module settings.",
        )

    fac_res = await db.execute(select(Facility).where(Facility.id == facility_id))
    fac = fac_res.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")

    if role not in ("platform_super_admin", "platform_impl", "super_admin") and str(fac.org_id) != str(ctx.org_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-organization access denied")

    if payload.clinical_enabled is not None:
        fac.clinical_enabled = payload.clinical_enabled
    elif payload.modules and "ehrEmar" in payload.modules:
        fac.clinical_enabled = bool(payload.modules["ehrEmar"])
    vault_toggled = False
    if payload.enable_controlled_inventory_count is not None:
        fac.enable_controlled_inventory_count = bool(payload.enable_controlled_inventory_count)
        vault_toggled = True
    if payload.enable_ekits is not None:
        fac.enable_ekits = bool(payload.enable_ekits)
        vault_toggled = True
    if payload.timezone is not None and payload.timezone.strip():
        tz_clean = payload.timezone.strip()
        try:
            from zoneinfo import ZoneInfo

            ZoneInfo(tz_clean)
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Invalid IANA timezone '{tz_clean}'.",
            )
        fac.timezone = tz_clean
    fac.updated_at = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(fac.org_id),
        facility_id=str(fac.id),
        source_channel=ctx.source_channel,
    ):
        db.add(
            LedgerEntry(
                event_type="facility_vault_settings_updated" if vault_toggled else "facility_modules_updated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=fac.org_id,
                facility_id=fac.id,
                source_channel=ctx.source_channel,
                table_name="core_org.facilities",
                record_id=fac.id,
                operation="UPDATE",
                new_values={
                    "clinical_enabled": fac.clinical_enabled,
                    "enable_controlled_inventory_count": getattr(fac, "enable_controlled_inventory_count", True),
                    "enable_ekits": getattr(fac, "enable_ekits", False),
                    "modules": payload.modules or {},
                },
            )
        )
        await db.commit()

    return {
        "facility_id": str(fac.id),
        "clinical_enabled": fac.clinical_enabled,
        "enable_controlled_inventory_count": getattr(fac, "enable_controlled_inventory_count", True),
        "enable_ekits": getattr(fac, "enable_ekits", False),
        "timezone": getattr(fac, "timezone", "America/Denver"),
        "modules": payload.modules or {},
    }
