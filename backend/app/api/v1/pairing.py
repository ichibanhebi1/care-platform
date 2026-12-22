# backend/app/api/v1/pairing.py
# Symphony (care-platform) - /api/v1/pairing (Shared-Canvas AI Pairing, Pillar 8)
#
# Humans and the Lyric `chart-pairing` agent co-edit inside the exact same live
# record. Mounted under /api/v1/pairing in backend/app/main.py.

from __future__ import annotations

from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import AuthContext, get_current_context
from backend.app.db.session import get_db
from backend.app.services.ai_pairing import (
    commit_session,
    create_pairing_session,
    get_pairing_session,
    handoff_to_agent,
    human_edit,
    list_pairing_sessions,
    review_fields,
    resolve_pairing_agent,
)

router = APIRouter(prefix="/api/v1/pairing", tags=["pairing"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class PairingSessionCreate(BaseModel):
    entity_type: str = Field(
        ...,
        examples=["manual_order"],
        description="manual_order | resident_chart | assessment | care_plan | crm_move_in",
    )
    entity_id: Optional[UUID] = None
    resident_id: Optional[UUID] = None
    canvas_state: dict[str, Any] = Field(default_factory=dict)
    field_attributions: dict[str, str] = Field(default_factory=dict)


class PairingSessionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    org_id: UUID
    facility_id: Optional[UUID]
    resident_id: Optional[UUID]
    entity_type: str
    entity_id: Optional[UUID]
    human_user_id: UUID
    agent_identity_id: UUID
    status: str
    active_turn: str
    canvas_state: dict[str, Any]
    field_attributions: dict[str, str]
    pending_agent_diff: dict[str, Any]
    staging_queue_id: Optional[UUID]
    version: int
    created_at: Any
    updated_at: Any
    committed_at: Optional[Any]


class HumanEditIn(BaseModel):
    expected_version: int = Field(..., ge=1)
    updates: dict[str, Any] = Field(..., min_length=1)


class HandoffIn(BaseModel):
    prompt: Optional[str] = None


class FieldDecision(BaseModel):
    field: str
    decision: str = Field(..., examples=["accept", "edit", "reject"])
    value: Optional[Any] = None


class ReviewFieldsIn(BaseModel):
    decisions: list[FieldDecision] = Field(..., min_length=1)


class CommitIn(BaseModel):
    discard_pending: bool = False


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post(
    "/sessions", response_model=dict, status_code=status.HTTP_201_CREATED
)
async def create_session(
    body: PairingSessionCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict[str, Any]:
    """Create a shared-canvas session binding a human + the org's chart-pairing agent."""
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None

    agent_identity_id = await resolve_pairing_agent(db, org_id)

    return await create_pairing_session(
        db,
        org_id=org_id,
        facility_id=facility_id,
        entity_type=body.entity_type,
        entity_id=body.entity_id,
        resident_id=body.resident_id,
        human_user_id=user_id,
        agent_identity_id=agent_identity_id,
        canvas_state=body.canvas_state,
        field_attributions=body.field_attributions,
    )


@router.get("/sessions", response_model=list[dict])
async def list_sessions(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> list[dict[str, Any]]:
    org_id = UUID(str(ctx.org_id))
    return await list_pairing_sessions(db, org_id)


@router.get("/sessions/{session_id}", response_model=dict)
async def get_session(
    session_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict[str, Any]:
    org_id = UUID(str(ctx.org_id))
    return await get_pairing_session(db, org_id, session_id)


@router.patch("/sessions/{session_id}/human-edit", response_model=dict)
async def apply_human_edit(
    session_id: UUID,
    body: HumanEditIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict[str, Any]:
    """Apply human field updates with optimistic concurrency (HTTP 409 on stale version)."""
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()

    # Provenance GUCs for the audit triggers are set inside the service layer
    # using the human actor id.
    return await human_edit(
        db,
        org_id=org_id,
        session_id=session_id,
        expected_version=body.expected_version,
        updates=body.updates,
    )


@router.post("/sessions/{session_id}/handoff", response_model=dict)
async def handoff(
    session_id: UUID,
    body: HandoffIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict[str, Any]:
    """Human hands off to the chart-pairing agent: real agent_run + agent_trace."""
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    if not facility_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="Active facility_id required"
        )
    return await handoff_to_agent(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        session_id=session_id,
        prompt=body.prompt,
    )


@router.post("/sessions/{session_id}/review-fields", response_model=dict)
async def review_fields_endpoint(
    session_id: UUID,
    body: ReviewFieldsIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict[str, Any]:
    """Human accepts / edits / rejects fields; writes agent_trace_grades (Continual Learning)."""
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    return await review_fields(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        session_id=session_id,
        decisions=[d.model_dump() for d in body.decisions],
    )


@router.post("/sessions/{session_id}/commit", response_model=dict)
async def commit(
    session_id: UUID,
    body: CommitIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict[str, Any]:
    """Finalize the session: staging_queue record with dual provenance, never live tables."""
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    return await commit_session(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        session_id=session_id,
        discard_pending=body.discard_pending,
    )


# Local import (used by create_session).
from uuid import uuid4  # noqa: E402
