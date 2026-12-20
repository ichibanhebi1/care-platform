# backend/app/api/v1/residents.py
# Symphony (care-platform) - Resident management endpoints

from typing import Optional, List
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from backend.app.core.rbac import require_any_role, require_clinical_role
from backend.app.api.v1.hierarchy import (
    assert_pharmacy_resident_access,
    get_pharmacy_assigned_resident_ids,
    get_pharmacy_linked_facility_ids,
    is_pharmacy_context,
)
from backend.app.db.session import get_db
from backend.app.models import User
from backend.app.models.mod_org_census import Resident, Unit, RoomBed
from backend.app.models.core_org import Organization, Facility
from backend.app.schemas.residents import ResidentRead, UnitRead, RoomBedRead


router = APIRouter(prefix="/api/v1/residents", tags=["residents"])


@router.get("", response_model=List[ResidentRead])
async def list_residents(
    facility_id: Optional[UUID] = None,
    unit_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """
    List residents with optional facility/unit filtering.
    RBAC-enforced: only clinical/admin staff see residents.
    Pharmacy users (rph / pharm_tech / org_type='pharmacy') are strictly scoped
    to residents actively linked to their pharmacy_org_id in resident_pharmacy_links.
    """
    org_id = ctx.get("org_id", "")

    if is_pharmacy_context(ctx):
        pharmacy_org_id = UUID(str(org_id))
        linked_facs = await get_pharmacy_linked_facility_ids(db, pharmacy_org_id)
        if facility_id and facility_id not in linked_facs:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Pharmacy is not linked to this facility (FAC ID)",
            )
        assigned_ids = await get_pharmacy_assigned_resident_ids(
            db, pharmacy_org_id, facility_id=facility_id
        )
        if not assigned_ids:
            return []
        query = select(Resident).where(
            Resident.id.in_(assigned_ids),
            Resident.is_active == True,  # noqa: E712
        )
        if facility_id:
            query = query.where(Resident.facility_id == facility_id)
        if unit_id:
            query = query.where(Resident.unit_id == unit_id)
        result = await db.execute(query)
        residents = [r for r in result.scalars().all() if r.id in assigned_ids]
    else:
        query = select(Resident).where(Resident.org_id == org_id, Resident.is_active == True)

        if facility_id:
            query = query.where(Resident.facility_id == facility_id)
        if unit_id:
            query = query.where(Resident.unit_id == unit_id)

        result = await db.execute(query)
        residents = result.scalars().all()
    
    return [
        ResidentRead(
            id=r.id,
            mrn=r.mrn,
            first_name=r.first_name,
            last_name=r.last_name,
            preferred_name=r.preferred_name,
            date_of_birth=r.date_of_birth,
            sex=r.sex,
            primary_language=r.primary_language,
            facility_id=str(r.facility_id),
            unit_id=str(r.unit_id) if r.unit_id else None,
            room_bed_id=str(r.room_bed_id) if r.room_bed_id else None,
            is_active=r.is_active,
            admission_date=r.admission_date,
        )
        for r in residents
    ]


@router.get("/{resident_id}", response_model=ResidentRead)
async def get_resident(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """
    Get a specific resident by ID.
    RBAC-enforced access control (including strict pharmacy resident-level scoping).
    """
    org_id = ctx.get("org_id", "")

    if is_pharmacy_context(ctx):
        pharmacy_org_id = UUID(str(org_id))
        await assert_pharmacy_resident_access(db, pharmacy_org_id, resident_id)
        result = await db.execute(
            select(Resident).where(
                Resident.id == resident_id,
                Resident.is_active == True,  # noqa: E712
            )
        )
    else:
        result = await db.execute(
            select(Resident).where(
                Resident.id == resident_id,
                Resident.org_id == org_id,
                Resident.is_active == True,
            )
        )
    resident = result.scalar_one_or_none()
    
    if not resident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Resident not found",
        )
    
    return ResidentRead(
        id=resident.id,
        mrn=resident.mrn,
        first_name=resident.first_name,
        last_name=resident.last_name,
        preferred_name=resident.preferred_name,
        date_of_birth=resident.date_of_birth,
        sex=resident.sex,
        primary_language=resident.primary_language,
        facility_id=str(resident.facility_id),
        unit_id=str(resident.unit_id) if resident.unit_id else None,
        room_bed_id=str(resident.room_bed_id) if resident.room_bed_id else None,
        is_active=resident.is_active,
        admission_date=resident.admission_date,
    )


@router.get("/units", response_model=List[UnitRead])
async def list_units(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """List units within the current org/facility."""
    org_id = ctx.get("org_id", "")
    facility_id = ctx.get("facility_id", "")
    
    query = select(Unit).where(Unit.org_id == org_id, Unit.is_active == True)
    if facility_id:
        query = query.where(Unit.facility_id == facility_id)
    
    result = await db.execute(query)
    units = result.scalars().all()
    
    return [
        UnitRead(
            id=u.id,
            name=u.name,
            code=u.code,
            unit_type=u.unit_type,
            floor=u.floor,
            capacity=u.capacity,
        )
        for u in units
    ]


@router.get("/units/{unit_id}", response_model=UnitRead)
async def get_unit(
    unit_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """Get a specific unit by ID."""
    org_id = ctx.get("org_id", "")
    
    result = await db.execute(
        select(Unit).where(Unit.id == unit_id, Unit.org_id == org_id, Unit.is_active == True)
    )
    unit = result.scalar_one_or_none()
    
    if not unit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Unit not found",
        )
    
    return UnitRead(
        id=unit.id,
        name=unit.name,
        code=unit.code,
        unit_type=unit.unit_type,
        floor=unit.floor,
        capacity=unit.capacity,
    )


@router.get("/rooms-beds", response_model=List[RoomBedRead])
async def list_rooms_beds(
    unit_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """List rooms/beds with occupancy status."""
    org_id = ctx.get("org_id", "")
    
    query = select(RoomBed).where(RoomBed.org_id == org_id, RoomBed.is_active == True)
    if unit_id:
        query = query.where(RoomBed.unit_id == unit_id)
    
    result = await db.execute(query)
    rooms = result.scalars().all()
    
    return [
        RoomBedRead(
            id=r.id,
            room_number=r.room_number,
            bed_label=r.bed_label,
            bed_type=r.bed_type,
            is_occupied=r.is_occupied,
            features=r.features,
        )
        for r in rooms
    ]