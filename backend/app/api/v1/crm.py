# backend/app/api/v1/crm.py
# Symphony (care-platform) - /api/v1/crm (Track 3: CRM & Move-In Pipeline)
#
# Mounted under /api/v1/crm in backend/app/main.py. All endpoints are
# facility-scoped and require admin roles (rbac.require_admin_role).

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Body, Depends, HTTPException, Path, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import (
    AuthContext,
    get_current_context,
    require_admin_role,
)
from backend.app.db.session import get_db
from backend.app.schemas.crm import (
    ActivityIn,
    ActivityOut,
    ChecklistItemOut,
    ChecklistItemUpdate,
    ConvertIn,
    ConvertOut,
    HoldOut,
    HoldPlaceIn,
    HoldReleaseOut,
    PairingSessionStartOut,
    PipelineSummaryOut,
    ProspectCreate,
    ProspectDetailOut,
    ProspectOut,
    ProspectUpdate,
    ReferralSourceCreate,
    ReferralSourceOut,
    ReferralSourceUpdate,
    TourScheduleIn,
)
from backend.app.services.crm import (
    convert_prospect_to_resident,
    create_prospect,
    create_referral_source,
    get_pipeline_summary,
    get_prospect_detail,
    list_prospects,
    list_referral_sources,
    log_activity,
    place_unit_hold,
    release_unit_hold,
    schedule_tour,
    start_or_get_crm_pairing_session,
    update_checklist_item,
    update_prospect,
    update_referral_source,
)

router = APIRouter(prefix="/api/v1/crm", tags=["crm"])


def _org_facility(ctx: AuthContext) -> tuple[UUID, UUID, UUID]:
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    if facility_id is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="Active facility_id required"
        )
    return org_id, user_id, facility_id


# ---------------------------------------------------------------------------
# Pipeline summary
# ---------------------------------------------------------------------------

@router.get(
    "/pipeline/summary", response_model=PipelineSummaryOut,
)
async def pipeline_summary(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    return await get_pipeline_summary(db, org_id=org_id, facility_id=facility_id)


# ---------------------------------------------------------------------------
# Referral sources
# ---------------------------------------------------------------------------

@router.get("/referral-sources", response_model=list[ReferralSourceOut])
async def list_referral_sources_endpoint(
    facility_id: Optional[UUID] = None,
    is_active: Optional[bool] = True,
    source_type: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> list[dict[str, Any]]:
    org_id, user_id, eff_facility = _org_facility(ctx)
    fac = facility_id if facility_id is not None else eff_facility
    return await list_referral_sources(
        db,
        org_id=org_id,
        facility_id=fac,
        is_active=is_active,
        source_type=source_type,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/referral-sources", response_model=ReferralSourceOut, status_code=status.HTTP_201_CREATED
)
async def create_referral_source_endpoint(
    body: ReferralSourceCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    return await create_referral_source(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        data=body.model_dump(),
    )


@router.patch("/referral-sources/{source_id}", response_model=ReferralSourceOut)
async def update_referral_source_endpoint(
    source_id: UUID = Path(...),
    body: ReferralSourceUpdate = Body(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, _facility_id = _org_facility(ctx)
    return await update_referral_source(
        db,
        org_id=org_id,
        source_id=source_id,
        data=body.model_dump(exclude_unset=True),
        user_id=user_id,
    )


# ---------------------------------------------------------------------------
# Prospects
# ---------------------------------------------------------------------------

@router.get("/prospects", response_model=list[ProspectOut])
async def list_prospects_endpoint(
    stage: Optional[str] = None,
    priority: Optional[str] = None,
    assigned_user_id: Optional[UUID] = None,
    search: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> list[dict[str, Any]]:
    org_id, user_id, facility_id = _org_facility(ctx)
    return await list_prospects(
        db,
        org_id=org_id,
        facility_id=facility_id,
        stage=stage,
        priority=priority,
        assigned_user_id=assigned_user_id,
        search=search,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/prospects", response_model=ProspectDetailOut, status_code=status.HTTP_201_CREATED
)
async def create_prospect_endpoint(
    body: ProspectCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    return await create_prospect(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        data=body.model_dump(),
    )


@router.get("/prospects/{prospect_id}", response_model=ProspectDetailOut)
async def get_prospect_endpoint(
    prospect_id: UUID = Path(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, _user_id, _facility_id = _org_facility(ctx)
    return await get_prospect_detail(db, org_id=org_id, prospect_id=prospect_id)


@router.patch("/prospects/{prospect_id}", response_model=ProspectDetailOut)
async def update_prospect_endpoint(
    prospect_id: UUID = Path(...),
    body: ProspectUpdate = Body(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, _facility_id = _org_facility(ctx)
    return await update_prospect(
        db,
        org_id=org_id,
        prospect_id=prospect_id,
        data=body.model_dump(exclude_unset=True),
        user_id=user_id,
    )


# ---------------------------------------------------------------------------
# Activities & tours
# ---------------------------------------------------------------------------

@router.post(
    "/prospects/{prospect_id}/activities",
    response_model=ActivityOut,
    status_code=status.HTTP_201_CREATED,
)
async def log_activity_endpoint(
    prospect_id: UUID = Path(...),
    body: ActivityIn = Body(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    return await log_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type=body.activity_type,
        title=body.title,
        notes=body.notes,
        scheduled_at=body.scheduled_at,
        completed_at=body.completed_at,
        outcome=body.outcome,
    )


@router.post(
    "/prospects/{prospect_id}/tours",
    response_model=ActivityOut,
    status_code=status.HTTP_201_CREATED,
)
async def schedule_tour_endpoint(
    prospect_id: UUID = Path(...),
    body: TourScheduleIn = Body(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    return await schedule_tour(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        scheduled_at=body.scheduled_at,
        notes=body.notes,
    )


# ---------------------------------------------------------------------------
# Unit holds
# ---------------------------------------------------------------------------

@router.post(
    "/prospects/{prospect_id}/holds",
    response_model=HoldOut,
    status_code=status.HTTP_201_CREATED,
)
async def place_unit_hold_endpoint(
    prospect_id: UUID = Path(...),
    body: HoldPlaceIn = Body(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    return await place_unit_hold(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        bed_id=body.bed_id,
        hold_type=body.hold_type,
        deposit_amount_cents=body.deposit_amount_cents,
        expires_at=body.expires_at,
    )


@router.post("/holds/{hold_id}/release", response_model=HoldReleaseOut)
async def release_unit_hold_endpoint(
    hold_id: UUID = Path(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, _facility_id = _org_facility(ctx)
    result = await release_unit_hold(db, org_id=org_id, hold_id=hold_id, user_id=user_id)
    return {
        "hold_id": result["id"],
        "status": result["status"],
        "released_at": result["released_at"],
    }


# ---------------------------------------------------------------------------
# Move-in checklist
# ---------------------------------------------------------------------------

@router.patch(
    "/prospects/{prospect_id}/checklist/{item_id}",
    response_model=ChecklistItemOut,
)
async def update_checklist_item_endpoint(
    prospect_id: UUID = Path(...),
    item_id: UUID = Path(...),
    body: ChecklistItemUpdate = Body(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, _facility_id = _org_facility(ctx)
    return await update_checklist_item(
        db,
        org_id=org_id,
        item_id=item_id,
        user_id=user_id,
        status=body.status,
        notes=body.notes,
        document_ref=body.document_ref,
    )


# ---------------------------------------------------------------------------
# Shared-canvas AI pairing (crm_move_in)
# ---------------------------------------------------------------------------

@router.post(
    "/prospects/{prospect_id}/pairing-session",
    response_model=PairingSessionStartOut,
    status_code=status.HTTP_201_CREATED,
)
async def start_crm_pairing_session_endpoint(
    prospect_id: UUID = Path(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    session = await start_or_get_crm_pairing_session(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        prospect_id=prospect_id,
    )
    return {
        "session_id": session["id"],
        "org_id": session["org_id"],
        "facility_id": session["facility_id"],
        "entity_type": "crm_move_in",
        "entity_id": prospect_id,
        "status": session["status"],
        "active_turn": session["active_turn"],
        "version": session["version"],
    }


# ---------------------------------------------------------------------------
# One-click atomic conversion
# ---------------------------------------------------------------------------

@router.post("/prospects/{prospect_id}/convert", response_model=ConvertOut)
async def convert_prospect_endpoint(
    prospect_id: UUID = Path(...),
    body: ConvertIn = Body(...),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_admin_role(),
) -> dict[str, Any]:
    org_id, user_id, facility_id = _org_facility(ctx)
    result = await convert_prospect_to_resident(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        actor_role=ctx.role,
        prospect_id=prospect_id,
        bed_id=body.bed_id,
        override_incomplete_checklist=body.override_incomplete_checklist,
        resident_overrides=body.resident_overrides,
    )
    return {
        "resident_id": result["resident_id"],
        "bed_id": result["bed_id"],
        "hold_id": result["hold_id"],
        "prospect_id": result["prospect_id"],
        "mrn": result["mrn"],
        "stage": result["stage"],
    }
