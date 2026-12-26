# backend/app/api/v1/census.py
# Symphony (care-platform) - Multi-Mode Property, Wing, Bed & Resident Census API (Step 8A)

from datetime import datetime, timezone
from typing import List, Optional
from uuid import UUID, uuid4
import os
import pathlib

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, status, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select, func, and_, or_, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import require_any_role
from backend.app.config import settings
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import Facility
from backend.app.models.census import Wing, Bed, CensusResident, OccupancyEvent
from backend.app.models.core_auth import UserFacilityRole
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.census import (
    PropertyBase,
    PropertyCreate,
    PropertyRead,
    PropertyUpdate,
    WingBase,
    WingCreate,
    WingRead,
    WingWithBeds,
    BedBase,
    BedCreate,
    BedRead,
    BedUpdate,
    BedTurnStatusUpdate,
    ResidentBase,
    ResidentCreate,
    ResidentRead,
    ResidentUpdate,
    ResidentSummary,
    ResidentPhotoRead,
    OccupancyEventCreate,
    OccupancyEventRead,
    CensusSummary,
    BedTurnChecklistUpdate,
    BedMarkReady,
    BedTurnReadyRead,
)

router = APIRouter(prefix="/api/v1/census", tags=["census"])

# Roles permitted to manage census (properties, wings, beds, residents)
CENSUS_ADMIN_ROLES = ["super_admin", "org_admin", "facility_admin", "director_nursing", "platform_super_admin"]
# Roles permitted to read census (all clinical + maintenance + admin)
CENSUS_READ_ROLES = CENSUS_ADMIN_ROLES + [
    "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide",
    "caregiver", "pharmacy_tech", "maintenance",
    "corp_admin", "executive_director", "platform_impl",
]

# Roles that can manage/archive properties
PROPERTY_CREATE_ROLES = ["super_admin", "org_admin", "platform_super_admin"]
PROPERTY_ARCHIVE_ROLES = ["super_admin", "org_admin", "facility_admin"]

# Roles that are facility-scoped (not org-wide)
FACILITY_SCOPED_ROLES = ["facility_admin", "director_nursing", "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver", "pharmacy_tech", "maintenance"]


def _require_ctx_fields(ctx: dict) -> tuple[str, str, str]:
    user_id = ctx.get("user_id")
    org_id = ctx.get("org_id")
    facility_id = ctx.get("facility_id")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user_id missing from request context")
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="org_id missing from request context")
    if not facility_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="facility_id missing from request context")
    return user_id, org_id, facility_id


def _require_org_ctx(ctx: dict) -> tuple[str, str]:
    """Require user_id + org_id only (no pre-existing facility_id).

    Org-level operations such as creating the first property/facility in a
    brand-new organization authorize at the org/platform level; no facility_id
    exists in the request context until the first property is created.
    """
    user_id = ctx.get("user_id")
    org_id = ctx.get("org_id")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user_id missing from request context")
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="org_id missing from request context")
    return user_id, org_id


async def _get_accessible_facility_ids(
    db: AsyncSession,
    user_id: UUID,
    org_id: UUID,
    role: str,
) -> set[UUID]:
    """Return the set of facility IDs the user can access."""
    # Org-wide roles can see all facilities in their org
    if role in ("super_admin", "org_admin", "platform_super_admin"):
        result = await db.execute(
            select(Facility.id).where(Facility.org_id == org_id, Facility.is_active == True)  # noqa: E712
        )
        return {row[0] for row in result.all()}

    # Pharmacy users see all FAC IDs actively bound via core_org.pharmacy_facility_links
    # (strictly FAC-scoped — never CORP-wide)
    if role in ("rph", "pharm_tech", "pharmacy_tech"):
        pharm_res = await db.execute(
            text(
                """
                SELECT facility_id
                FROM core_org.pharmacy_facility_links
                WHERE pharmacy_org_id = :pid
                  AND is_active = TRUE
                """
            ),
            {"pid": org_id},
        )
        linked = {UUID(str(row[0])) for row in pharm_res.all() if row and row[0] is not None}
        if linked:
            return linked

    # Facility-scoped roles: only facilities they're assigned to via user_facility_roles
    result = await db.execute(
        select(UserFacilityRole.facility_id).where(
            UserFacilityRole.user_id == user_id,
            UserFacilityRole.is_active == True,  # noqa: E712
        )
    )
    return {row[0] for row in result.all()}


async def _check_facility_access(
    db: AsyncSession,
    user_id: UUID,
    org_id: UUID,
    role: str,
    facility_id: UUID,
) -> None:
    """Raise 403 if the user cannot access the given facility."""
    accessible = await _get_accessible_facility_ids(db, user_id, org_id, role)
    if facility_id not in accessible:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied to facility {facility_id}",
        )


async def _get_facility_or_404(db: AsyncSession, facility_id: UUID, org_id: UUID) -> Facility:
    result = await db.execute(
        select(Facility).where(Facility.id == facility_id, Facility.org_id == org_id)
    )
    fac = result.scalar_one_or_none()
    if not fac:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found")
    return fac


async def _get_bed_or_404(db: AsyncSession, bed_id: UUID, facility_id: UUID) -> Bed:
    result = await db.execute(
        select(Bed).where(Bed.id == bed_id, Bed.facility_id == facility_id)
    )
    bed = result.scalar_one_or_none()
    if not bed:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bed not found")
    return bed


async def _get_resident_or_404(db: AsyncSession, resident_id: UUID, facility_id: UUID) -> CensusResident:
    result = await db.execute(
        select(CensusResident).where(CensusResident.id == resident_id, CensusResident.facility_id == facility_id)
    )
    res = result.scalar_one_or_none()
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resident not found")
    return res


# ---------------------------------------------------------------------------
# Properties
# ---------------------------------------------------------------------------
@router.get("/properties", response_model=List[PropertyRead], status_code=status.HTTP_200_OK)
async def list_properties(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_READ_ROLES),
):
    """List org properties including property_type and clinical_enabled."""
    user_id_raw, org_id_raw = _require_org_ctx(ctx)
    facility_id_raw = ctx.get("facility_id") or ""
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    role = ctx.get("role", "")

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        accessible = await _get_accessible_facility_ids(db, user_id, org_id, role)
        if not accessible:
            return []
        stmt = select(Facility).where(
            Facility.id.in_(accessible),
            Facility.is_active == True,  # noqa: E712
        )
        if role not in ("rph", "pharm_tech", "pharmacy_tech"):
            stmt = stmt.where(Facility.org_id == org_id)
        result = await db.execute(stmt.order_by(Facility.name))
        return result.scalars().all()


@router.post("/properties", response_model=PropertyRead, status_code=status.HTTP_201_CREATED)
async def create_property(
    prop: PropertyCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(PROPERTY_CREATE_ROLES),
):
    """Create a new property (clinical or residential-only) with optional initial wing/beds."""
    # Authorize at the org/platform level: a brand-new org (or zero-facility
    # corp) has no facility_id in its session context yet, so do not require one.
    user_id_raw, org_id_raw = _require_org_ctx(ctx)
    new_facility_id = uuid4()

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(new_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        new_prop = Facility(
            id=new_facility_id,
            org_id=UUID(org_id_raw),
            name=prop.name,
            license_number=prop.license_number,
            cms_certification_number=prop.cms_certification_number,
            address_line1=prop.address_line1,
            address_line2=prop.address_line2,
            city=prop.city,
            state=prop.state,
            zip_code=prop.postal_code,
            phone=prop.phone,
            email=prop.email,
            timezone=prop.timezone,
            is_active=prop.is_active,
            property_type=prop.property_type,
            clinical_enabled=prop.clinical_enabled,
        )
        db.add(new_prop)
        await db.flush()
        await db.refresh(new_prop)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=new_prop.id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_org.facilities",
            record_id=new_prop.id,
            operation="INSERT",
            new_values={"action": "create_property", "property_type": prop.property_type, "clinical_enabled": prop.clinical_enabled},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(new_prop)
        return new_prop


# ---------------------------------------------------------------------------
# Wings
# ---------------------------------------------------------------------------
@router.get("/wings", response_model=List[WingWithBeds], status_code=status.HTTP_200_OK)
async def list_wings_with_beds(
    facility_id: Optional[UUID] = Query(None, description="Filter by facility"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_READ_ROLES),
):
    """Nested buildings/wings -> units/beds with occupying resident summary."""
    user_id_raw, org_id_raw = _require_org_ctx(ctx)
    facility_id_raw = ctx.get("facility_id")
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    role = ctx.get("role", "")
    target_facility = facility_id or (UUID(str(facility_id_raw)) if facility_id_raw else None)
    if target_facility is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="facility_id is required",
        )

    # Enforce facility-scoped access
    await _check_facility_access(db, user_id, org_id, role, target_facility)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(target_facility),
        source_channel=ctx.get("source_channel", "api"),
    ):
        result = await db.execute(
            select(Wing).where(
                Wing.facility_id == target_facility,
                Wing.is_active == True,  # noqa: E712
            ).order_by(Wing.name)
        )
        wings = result.scalars().all()

        wing_results = []
        for wing in wings:
            bed_result = await db.execute(
                select(Bed).where(Bed.wing_id == wing.id).order_by(Bed.room_number)
            )
            beds = bed_result.scalars().all()
            bed_reads = [BedRead.model_validate(bed) for bed in beds]
            wing_read = WingRead.model_validate(wing)
            wing_results.append(WingWithBeds(**wing_read.model_dump(), beds=bed_reads))

        return wing_results


@router.post("/wings", response_model=WingRead, status_code=status.HTTP_201_CREATED)
async def create_wing(
    wing: WingCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES),
):
    """Add a building/wing to a property."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(wing.facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        await _get_facility_or_404(db, wing.facility_id, UUID(org_id_raw))
        await _check_facility_access(
            db, UUID(user_id_raw), UUID(org_id_raw), ctx.get("role", ""), wing.facility_id
        )

        new_wing = Wing(
            org_id=UUID(org_id_raw),
            facility_id=wing.facility_id,
            name=wing.name,
            care_level=wing.care_level,
            floor_label=wing.floor_label,
            is_active=wing.is_active,
        )
        db.add(new_wing)
        await db.flush()
        await db.refresh(new_wing)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=wing.facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.wings",
            record_id=new_wing.id,
            operation="INSERT",
            new_values={"action": "create_wing", "name": wing.name},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(new_wing)
        return new_wing


# ---------------------------------------------------------------------------
# Beds
# ---------------------------------------------------------------------------
@router.post("/beds", response_model=BedRead, status_code=status.HTTP_201_CREATED)
async def create_bed(
    bed: BedCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES),
):
    """Add a unit/bed to a property."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(bed.facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        await _get_facility_or_404(db, bed.facility_id, UUID(org_id_raw))
        await _check_facility_access(
            db, UUID(user_id_raw), UUID(org_id_raw), ctx.get("role", ""), bed.facility_id
        )
        if bed.wing_id is not None:
            wing_result = await db.execute(
                select(Wing).where(
                    Wing.id == bed.wing_id,
                    Wing.facility_id == bed.facility_id,
                    Wing.org_id == UUID(org_id_raw),
                )
            )
            if wing_result.scalar_one_or_none() is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Wing not found in this facility",
                )

        new_bed = Bed(
            org_id=UUID(org_id_raw),
            facility_id=bed.facility_id,
            wing_id=bed.wing_id,
            room_number=bed.room_number,
            bed_label=bed.bed_label,
            unit_type=bed.unit_type,
            monthly_base_rate_cents=bed.monthly_base_rate_cents,
            status=bed.status,
            turn_status=bed.turn_status,
            precautions=bed.precautions,
        )
        db.add(new_bed)
        await db.flush()
        await db.refresh(new_bed)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=bed.facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.beds",
            record_id=new_bed.id,
            operation="INSERT",
            new_values={"action": "create_bed", "room_number": bed.room_number, "bed_label": bed.bed_label},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(new_bed)
        return new_bed


@router.patch("/beds/{bed_id}/turn-status", response_model=BedRead, status_code=status.HTTP_200_OK)
async def update_bed_turn_status(
    bed_id: UUID,
    turn_update: BedTurnStatusUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES + ["maintenance"]),
):
    """Mark maintenance_turn -> ready (available). facility_admin, org_admin, super_admin, director_nursing, maintenance."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        bed = await _get_bed_or_404(db, bed_id, UUID(facility_id_raw))

        bed.turn_status = turn_update.turn_status
        if turn_update.turn_status == "ready":
            bed.status = "available"
        bed.updated_at = datetime.now(timezone.utc)

        await db.flush()
        await db.refresh(bed)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.beds",
            record_id=bed.id,
            operation="UPDATE",
            new_values={"action": "update_turn_status", "turn_status": turn_update.turn_status, "status": bed.status},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(bed)
        return bed


# ---------------------------------------------------------------------------
# Residents (CensusResident model)
# ---------------------------------------------------------------------------
@router.get("/residents", response_model=List[ResidentRead], status_code=status.HTTP_200_OK)
async def list_residents(
    facility_id: Optional[UUID] = Query(None),
    wing_id: Optional[UUID] = Query(None),
    status: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_READ_ROLES),
):
    """List residents, filterable by facility_id, wing_id, status, search.
    When facility_id is omitted, returns all active residents in the user's org
    for org_admin / platform_super_admin / assigned staff so the Link & Review
    resident picker is never empty.
    """
    user_id_raw, org_id_raw = _require_org_ctx(ctx)
    facility_id_raw = ctx.get("facility_id")
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    role = ctx.get("role", "")

    # When facility_id omitted, scope to the user's org for org-wide roles
    if facility_id is None:
        if role in ("org_admin", "platform_super_admin", "super_admin"):
            target_facility = None  # org-wide query
        elif facility_id_raw:
            # Facility-scoped roles: default to the user's active facility
            target_facility = UUID(str(facility_id_raw))
        else:
            # Zero-facility session with no explicit facility target: nothing to list.
            return []
    else:
        target_facility = facility_id

    # Enforce facility-scoped access when a specific facility is targeted
    if target_facility is not None:
        await _check_facility_access(db, user_id, org_id, role, target_facility)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(target_facility) if target_facility else org_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        query = select(CensusResident).where(CensusResident.org_id == org_id)
        if target_facility is not None:
            query = query.where(CensusResident.facility_id == target_facility)
        if wing_id:
            query = query.where(CensusResident.current_bed_id.in_(
                select(Bed.id).where(Bed.wing_id == wing_id)
            ))
        if status:
            query = query.where(CensusResident.status == status)
        if search:
            like = f"%{search}%"
            query = query.where(
                or_(
                    CensusResident.first_name.ilike(like),
                    CensusResident.last_name.ilike(like),
                    CensusResident.preferred_name.ilike(like),
                    CensusResident.mrn.ilike(like),
                )
            )
        query = query.order_by(CensusResident.last_name, CensusResident.first_name)
        result = await db.execute(query)
        return result.scalars().all()


@router.get("/residents/{resident_id}", response_model=ResidentRead, status_code=status.HTTP_200_OK)
async def get_resident(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_READ_ROLES),
):
    """Full resident profile + chronological occupancy_events."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        resident = await _get_resident_or_404(db, resident_id, UUID(facility_id_raw))
        return resident


@router.post("/residents", response_model=ResidentRead, status_code=status.HTTP_201_CREATED)
async def create_resident(
    create: ResidentCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES + ["rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver", "pharmacy_tech", "maintenance"]),
):
    """Quick Admit: create a new resident record inline from the Link Resident flow.
    Logs an A01 admit occupancy event when clinical_enabled, plus audit ledger entry.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    facility_id = UUID(facility_id_raw)
    role = ctx.get("role", "")

    await _check_facility_access(db, user_id, org_id, role, facility_id)

    if create.facility_id != facility_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="facility_id does not match the active facility context",
        )

    # Enforce MRN uniqueness within the facility
    existing = await db.execute(
        select(CensusResident).where(
            CensusResident.mrn == create.mrn,
            CensusResident.facility_id == facility_id,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A resident with MRN {create.mrn} already exists in this facility",
        )

    # Determine clinical_enabled for conditional HL7 ADT trigger
    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == facility_id)
    )
    clinical_enabled = fac_result.scalar_one() or False

    # Validate an optional assigned bed before creating the resident record.
    assigned_bed = None
    if create.current_bed_id:
        bed_result = await db.execute(
            select(Bed).where(Bed.id == create.current_bed_id, Bed.facility_id == facility_id)
        )
        assigned_bed = bed_result.scalar_one_or_none()
        if assigned_bed is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Bed not found in this facility",
            )
        if assigned_bed.status == "occupied":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Target bed is already occupied",
            )

    resident = CensusResident(
        org_id=org_id,
        facility_id=facility_id,
        mrn=create.mrn,
        first_name=create.first_name,
        last_name=create.last_name,
        preferred_name=create.preferred_name,
        date_of_birth=create.date_of_birth,
        gender=create.gender,
        code_status=create.code_status,
        care_level_tier=create.care_level_tier,
        payer_type=create.payer_type,
        lease_or_residency_type=create.lease_or_residency_type,
        monthly_rate_cents=create.monthly_rate_cents,
        responsible_party=create.responsible_party or {},
        primary_physician=create.primary_physician,
        pharmacy_name=create.pharmacy_name,
        allergies=create.allergies or {},
        diagnoses=create.diagnoses or {},
        diet_consistency=create.diet_consistency,
        fall_risk=create.fall_risk,
        isolation_precaution=create.isolation_precaution,
        status=create.status,
        current_bed_id=create.current_bed_id,
        admitted_at=datetime.now(timezone.utc) if create.status == "active" else None,
        external_pharmacy_id=create.external_pharmacy_id,
        account_number=create.account_number,
    )
    db.add(resident)
    await db.flush()  # Get resident.id before creating occupancy event

    # If a bed was assigned, mark it occupied
    if assigned_bed is not None:
        assigned_bed.status = "occupied"
        assigned_bed.updated_at = datetime.now(timezone.utc)

    # Log A01 admit occupancy event when clinical_enabled
    hl7_trigger = "A01" if clinical_enabled else None
    occupancy_event = OccupancyEvent(
        org_id=org_id,
        facility_id=facility_id,
        resident_id=resident.id,
        event_category="move_in",
        hl7_adt_trigger=hl7_trigger,
        to_bed_id=create.current_bed_id,
        reason=create.reason or "New admission",
        notes=create.notes,
        performed_by=user_id,
        effective_at=datetime.now(timezone.utc),
    )
    db.add(occupancy_event)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=role,
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=user_id,
            actor_role=role,
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=org_id,
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.residents",
            record_id=resident.id,
            operation="INSERT",
            new_values={
                "action": "quick_admit",
                "mrn": create.mrn,
                "hl7_adt_trigger": hl7_trigger,
                "bed_id": str(create.current_bed_id) if create.current_bed_id else None,
            },
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(resident)
        return resident


@router.patch("/residents/{resident_id}", response_model=ResidentRead, status_code=status.HTTP_200_OK)
async def update_resident(
    resident_id: UUID,
    update: ResidentUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES + ["rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver", "pharmacy_tech", "maintenance"]),
):
    """Update resident profile; logs profile_update with hl7_adt_trigger='A08' only if clinical_enabled=TRUE."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        resident = await _get_resident_or_404(db, resident_id, UUID(facility_id_raw))

        # Determine clinical_enabled for the facility
        fac_result = await db.execute(
            select(Facility.clinical_enabled).where(Facility.id == UUID(facility_id_raw))
        )
        clinical_enabled = fac_result.scalar_one() or False

        # Apply updates
        update_data = update.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(resident, field, value)
        resident.updated_at = datetime.now(timezone.utc)

        await db.flush()
        await db.refresh(resident)

        # Log profile_update occupancy event with conditional hl7_adt_trigger
        hl7_trigger = "A08" if clinical_enabled else None
        occupancy_event = OccupancyEvent(
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            resident_id=resident.id,
            event_category="profile_update",
            hl7_adt_trigger=hl7_trigger,
            reason="Resident profile updated via API",
            performed_by=UUID(user_id_raw),
            effective_at=datetime.now(timezone.utc),
        )
        db.add(occupancy_event)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.residents",
            record_id=resident.id,
            operation="UPDATE",
            new_values={"action": "profile_update", "hl7_adt_trigger": hl7_trigger, "fields_updated": list(update_data.keys())},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(resident)
        return resident


@router.get("/summary", response_model=CensusSummary, status_code=status.HTTP_200_OK)
async def census_summary(
    facility_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_READ_ROLES),
):
    """Returns clinical_enabled, total/occupied/available beds, occupancy %, isolation/fall-risk counts, LOA count."""
    user_id_raw, org_id_raw = _require_org_ctx(ctx)
    facility_id_raw = ctx.get("facility_id")
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    role = ctx.get("role", "")
    target_facility = facility_id or (UUID(str(facility_id_raw)) if facility_id_raw else None)
    if target_facility is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="facility_id is required",
        )

    # Enforce facility-scoped access
    await _check_facility_access(db, user_id, org_id, role, target_facility)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(target_facility),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Facility clinical_enabled
        fac_result = await db.execute(
            select(Facility.clinical_enabled).where(Facility.id == target_facility)
        )
        clinical_enabled = fac_result.scalar_one() or False

        # Bed counts
        bed_stats = await db.execute(
            select(
                func.count(Bed.id).label("total"),
                func.count(Bed.id).filter(Bed.status == "occupied").label("occupied"),
                func.count(Bed.id).filter(Bed.status == "available").label("available"),
                func.count(Bed.id).filter(Bed.status == "maintenance").label("maintenance"),
                func.count(Bed.id).filter(Bed.status == "isolation").label("isolation"),
            ).where(Bed.facility_id == target_facility)
        )
        b = bed_stats.one()
        total_units = b.total or 0
        occupied_units = b.occupied or 0
        available_units = b.available or 0
        maintenance_units = b.maintenance or 0
        isolation_units = b.isolation or 0

        # Resident counts
        resident_stats = await db.execute(
            select(
                func.count(CensusResident.id).filter(CensusResident.status == "active").label("active"),
                func.count(CensusResident.id).filter(CensusResident.status == "loa").label("loa"),
                func.count(CensusResident.id).filter(CensusResident.fall_risk == True).label("fall_risk"),  # noqa: E712
                func.count(CensusResident.id).filter(CensusResident.isolation_precaution == True).label("iso"),  # noqa: E712
            ).where(CensusResident.facility_id == target_facility)
        )
        r = resident_stats.one()
        occupied_residents = r.active or 0
        loa_residents = r.loa or 0
        fall_risk_count = r.fall_risk or 0
        isolation_precaution_count = r.iso or 0

        occupancy_pct = (occupied_units / total_units * 100) if total_units > 0 else 0.0

        return CensusSummary(
            facility_id=target_facility,
            clinical_enabled=clinical_enabled,
            total_units=total_units,
            occupied_units=occupied_units,
            available_units=available_units,
            maintenance_units=maintenance_units,
            isolation_units=isolation_units,
            occupied_residents=occupied_residents,
            loa_residents=loa_residents,
            fall_risk_count=fall_risk_count,
            isolation_precaution_count=isolation_precaution_count,
            occupancy_pct=round(occupancy_pct, 2),
        )


# ---------------------------------------------------------------------------
# Property archive (soft-delete)
# ---------------------------------------------------------------------------
@router.delete("/properties/{facility_id}", status_code=status.HTTP_200_OK)
async def archive_property(
    facility_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(PROPERTY_ARCHIVE_ROLES),
):
    """Soft-archive a property (is_active = FALSE) if it has no active/LOA residents."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    role = ctx.get("role", "")

    # Enforce facility-scoped access
    await _check_facility_access(db, user_id, org_id, role, facility_id)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Check for active/LOA residents
        resident_count = await db.execute(
            select(func.count(CensusResident.id)).where(
                CensusResident.facility_id == facility_id,
                CensusResident.status.in_(["active", "loa"]),
            )
        )
        active_count = resident_count.scalar_one() or 0
        if active_count > 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Cannot archive facility {facility_id}: {active_count} active/LOA residents remain",
            )

        # Soft-archive
        await db.execute(
            text(
                """
                UPDATE core_org.facilities
                SET is_active = FALSE, updated_at = now()
                WHERE id = :facility_id
                """
            ),
            {"facility_id": facility_id},
        )

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=user_id,
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=org_id,
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_org.facilities",
            record_id=facility_id,
            operation="UPDATE",
            new_values={"action": "archive_property", "is_active": False},
        )
        db.add(ledger_entry)
        await db.commit()

        return {"message": f"Property {facility_id} archived", "is_active": False}


# ---------------------------------------------------------------------------
# Address autocomplete
# ---------------------------------------------------------------------------
@router.get("/address-autocomplete", status_code=status.HTTP_200_OK)
async def address_autocomplete(
    q: str = Query(..., min_length=3),
    ctx: dict = require_any_role(CENSUS_READ_ROLES),
):
    """Query OpenStreetMap Nominatim for address suggestions."""
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.get(
                "https://nominatim.openstreetmap.org/search",
                params={
                    "format": "jsonv2",
                    "addressdetails": 1,
                    "countrycodes": "us",
                    "limit": 5,
                    "q": q,
                },
                headers={"User-Agent": "SymphonyCarePlatform/1.0"},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        return []

    results = []
    for item in data:
        addr = item.get("address", {})
        results.append(
            {
                "label": item.get("display_name", ""),
                "address_line1": addr.get("house_number", "")
                + (" " + addr.get("road", "") if addr.get("road") else ""),
                "city": addr.get("city", addr.get("town", addr.get("village", ""))),
                "state": addr.get("state", ""),
                "postal_code": addr.get("postcode", ""),
                "timezone": "America/Denver",  # Nominatim doesn't provide timezone
            }
        )
    return results


# ---------------------------------------------------------------------------
# Resident Photo (face-sheet) — private, tenant-scoped storage
# ---------------------------------------------------------------------------
_PHOTO_DIR = pathlib.Path(os.environ.get("RESIDENT_PHOTO_DIR", "/app/data/uploads/residents"))
_PHOTO_MAX_BYTES = 5 * 1024 * 1024  # 5 MB

# Magic-byte signatures -> (content_type, extension)
_PHOTO_SIGNATURES = [
    (b"\xff\xd8\xff", "image/jpeg", ".jpg"),
    (b"\x89PNG\r\n\x1a\n", "image/png", ".png"),
    (b"RIFF", "image/webp", ".webp"),  # WEBP: RIFF + .... + WEBP at offset 8
]


def _validate_photo(content_type: str, data: bytes) -> str:
    """Validate MIME + magic bytes. Returns the file extension."""
    allowed = {"image/jpeg", "image/png", "image/webp"}
    if content_type not in allowed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported content type '{content_type}'. Allowed: image/jpeg, image/png, image/webp.",
        )
    if len(data) > _PHOTO_MAX_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds {_PHOTO_MAX_BYTES // (1024 * 1024)} MB limit.",
        )
    if len(data) < 12:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="File too small to be a valid image.",
        )
    # JPEG / PNG / WEBP magic check
    if content_type == "image/webp":
        if data[0:4] != b"RIFF" or data[8:12] != b"WEBP":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="WebP magic bytes mismatch.",
            )
        return ".webp"
    if content_type == "image/png":
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="PNG magic bytes mismatch.")
        return ".png"
    if content_type == "image/jpeg":
        if not data.startswith(b"\xff\xd8\xff"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="JPEG magic bytes mismatch.")
        return ".jpg"
    return ".jpg"


def _photo_url(resident_id: UUID, storage_key: str) -> str:
    return f"/api/v1/census/residents/{resident_id}/photo"


@router.post(
    "/residents/{resident_id}/photo",
    response_model=ResidentPhotoRead,
    status_code=status.HTTP_200_OK,
)
async def upload_resident_photo(
    resident_id: UUID,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES),
):
    """Upload a face-sheet photo for a resident (JPEG/PNG/WEBP, max 5 MB).

    Stored under the private RESIDENT_PHOTO_DIR volume; never served publicly.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    resident = await _get_resident_or_404(db, resident_id, UUID(facility_id_raw))

    data = await file.read()
    content_type = file.content_type or "application/octet-stream"
    ext = _validate_photo(content_type, data)

    _PHOTO_DIR.mkdir(parents=True, exist_ok=True)
    storage_key = f"residents/{resident_id}{ext}"
    dest = _PHOTO_DIR / storage_key
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        resident.photo_storage_key = storage_key
        resident.photo_content_type = content_type
        resident.photo_updated_at = datetime.now(timezone.utc)
        resident.updated_at = resident.photo_updated_at

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.residents",
            record_id=resident.id,
            operation="UPDATE",
            new_values={
                "action": "upload_resident_photo",
                "photo_storage_key": storage_key,
                "photo_content_type": content_type,
                "size_bytes": len(data),
            },
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(resident)

    return ResidentPhotoRead(
        resident_id=resident.id,
        has_photo=bool(resident.photo_storage_key),
        photo_url=_photo_url(resident.id, resident.photo_storage_key),
        photo_content_type=resident.photo_content_type,
        photo_updated_at=resident.photo_updated_at,
    )


@router.get(
    "/residents/{resident_id}/photo",
    status_code=status.HTTP_200_OK,
)
async def get_resident_photo(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_READ_ROLES),
):
    """Stream a resident's face-sheet photo (private, tenant-scoped, no public URL)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    resident = await _get_resident_or_404(db, resident_id, UUID(facility_id_raw))

    if not resident.photo_storage_key:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No photo on file for this resident.",
        )

    dest = _PHOTO_DIR / resident.photo_storage_key
    if not dest.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Photo file not found on disk.",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        ledger_entry = LedgerEntry(
            event_type="phi_read",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.residents",
            record_id=resident.id,
            operation="SELECT",
            new_values={"action": "get_resident_photo", "photo_storage_key": resident.photo_storage_key},
        )
        db.add(ledger_entry)
        await db.commit()

    def iter_file():
        with open(dest, "rb") as f:
            while chunk := f.read(64 * 1024):
                yield chunk

    return StreamingResponse(
        iter_file(),
        media_type=resident.photo_content_type or "application/octet-stream",
        headers={"Cache-Control": "private, max-age=300"},
    )


@router.delete(
    "/residents/{resident_id}/photo",
    status_code=status.HTTP_200_OK,
    response_model=ResidentPhotoRead,
)
async def delete_resident_photo(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES),
):
    """Remove a resident's face-sheet photo file and clear the columns."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    resident = await _get_resident_or_404(db, resident_id, UUID(facility_id_raw))

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        had_photo = bool(resident.photo_storage_key)
        if had_photo:
            dest = _PHOTO_DIR / resident.photo_storage_key
            try:
                dest.unlink(missing_ok=True)
            except OSError:
                pass

        resident.photo_storage_key = None
        resident.photo_content_type = None
        resident.photo_updated_at = None
        resident.updated_at = datetime.now(timezone.utc)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.residents",
            record_id=resident.id,
            operation="UPDATE",
            new_values={"action": "delete_resident_photo", "had_photo": had_photo},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(resident)

    return ResidentPhotoRead(
        resident_id=resident.id,
        has_photo=False,
        photo_url=None,
        photo_content_type=None,
        photo_updated_at=None,
    )


# ---------------------------------------------------------------------------
# Bed Turn Checklist & Mark-Ready
# ---------------------------------------------------------------------------
@router.patch(
    "/beds/{bed_id}/turn-checklist",
    response_model=BedTurnReadyRead,
    status_code=status.HTTP_200_OK,
)
async def update_bed_turn_checklist(
    bed_id: UUID,
    update: BedTurnChecklistUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES + ["rn", "lpn", "med_aide", "caregiver", "maintenance"]),
):
    """Update the make-ready turnover checklist items on a bed."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    bed = await _get_bed_or_404(db, bed_id, UUID(facility_id_raw))

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        bed.turn_checklist = update.turn_checklist
        bed.updated_at = datetime.now(timezone.utc)
        if bed.turn_status == "ready":
            bed.turn_status = "cleaning"
            bed.turn_started_at = datetime.now(timezone.utc)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.beds",
            record_id=bed.id,
            operation="UPDATE",
            new_values={
                "action": "update_turn_checklist",
                "turn_status": bed.turn_status,
                "turn_checklist": bed.turn_checklist,
            },
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(bed)

    return BedTurnReadyRead(
        bed_id=bed.id,
        status=bed.status,
        turn_status=bed.turn_status,
        turn_started_at=bed.turn_started_at,
        turn_checklist=bed.turn_checklist or [],
        marked_ready_at=None,
    )


@router.post(
    "/beds/{bed_id}/mark-ready",
    response_model=BedTurnReadyRead,
    status_code=status.HTTP_200_OK,
)
async def mark_bed_ready(
    bed_id: UUID,
    mark: BedMarkReady,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CENSUS_ADMIN_ROLES + ["maintenance", "director_nursing"]),
):
    """Complete make-ready turnover and transition the bed to `available`."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    bed = await _get_bed_or_404(db, bed_id, UUID(facility_id_raw))

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        bed.status = "available"
        bed.turn_status = "ready"
        bed.turn_started_at = None
        bed.updated_at = datetime.now(timezone.utc)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.beds",
            record_id=bed.id,
            operation="UPDATE",
            new_values={
                "action": "mark_bed_ready",
                "status": bed.status,
                "turn_status": bed.turn_status,
                "note": mark.note,
            },
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(bed)

    return BedTurnReadyRead(
        bed_id=bed.id,
        status=bed.status,
        turn_status=bed.turn_status,
        turn_started_at=bed.turn_started_at,
        turn_checklist=bed.turn_checklist or [],
        marked_ready_at=bed.updated_at,
    )
