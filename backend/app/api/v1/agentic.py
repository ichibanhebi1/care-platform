# backend/app/api/v1/agentic.py
# Symphony (care-platform) - /api/v1/agentic (Track 2.5: Symphony Agentic Core)
#
# Agent governance & orchestration surface:
#   POST   /agentic/runs                      - run a single/multi-agent swarm
#   GET    /agentic/runs                      - list runs (org-scoped)
#   GET    /agentic/runs/{id}                 - get a run
#   POST   /agentic/runs/{id}/compact         - compact run context
#   POST   /agentic/runs/{id}/resume          - resume from latest checkpoint
#   POST   /agentic/runs/{id}/grade           - trace -> grade
#   POST   /agentic/skills/{id}/evaluate-and-promote - anti-forgetting promotion gate
#   POST   /agentic/residents/{id}/radar-scan - Resident Radar hypothesis engine
#   GET    /agentic/residents/{id}/hypotheses - active Radar hypotheses
#   POST   /agentic/hypotheses/{id}/verdict   - clinician verdict (closes the loop)
#   GET/POST/PATCH /agentic/agents            - agent identity governance
#   POST   /agentic/agents/{id}/kill-switch   - Admin/Corp/Platform kill-switch
#   POST   /agentic/grants                    - issue short-lived task grant
#   POST   /agentic/grants/{id}/revoke        - revoke a grant
#   GET    /agentic/certifications            - skill certifications
#
# All endpoints are org-scoped (RLS + ctx.org_id). Agent mutations and kill-switch
# require admin roles. Every agentic write stamps dual provenance
# (acting_agent_id + delegating_user_id (+ agent_trace_id)) into core_audit.ledger
# via session GUCs set inside the service layer.

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import AuthContext, get_current_context
from backend.app.db.session import get_db
from backend.app.schemas.agentic import (
    AgentCreate,
    AgentRead,
    AgentUpdate,
    CompactRequest,
    GradeIn,
    GradeRead,
    GrantCreate,
    GrantRead,
    GrantRevokeRead,
    HypothesisRead,
    HypothesisVerdictIn,
    HypothesisVerdictRead,
    KillSwitchRead,
    KillSwitchRequest,
    RadarScanIn,
    RunCreate,
    RunRead,
    SkillPromoteIn,
    SkillPromoteRead,
    ThemeComposeRequest,
    ThemeComposeResponse,
    TraceRead,
)
from backend.app.services.agentic_core import (
    agent_kill_switch,
    compact_context,
    create_agent,
    create_grant,
    evaluate_and_promote_skill,
    grade_run_trace,
    get_run,
    list_agents,
    list_certifications,
    list_hypotheses,
    list_runs,
    list_traces,
    record_hypothesis_verdict,
    resume_from_checkpoint,
    revoke_grant,
    run_swarm,
    update_agent,
    radar_scan,
)
from backend.app.services.theme_composer import compose_theme_detailed

from backend.app.services.phi_shield import (
    enforce_hipaa_route,
    minimize_phi_payload,
    read_privacy_shield_settings,
    rehydrate_phi_tokens,
)

router = APIRouter(prefix="/api/v1/agentic", tags=["agentic"])

ADMIN_ROLES = ["super_admin", "org_admin", "facility_admin", "platform_super_admin"]
PLATFORM_ADMIN_ROLES = ["super_admin", "org_admin", "platform_super_admin"]


def _require_admin(ctx: AuthContext) -> None:
    if ctx.role not in ADMIN_ROLES:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Organization admin role required for agent governance",
        )


def _require_platform_admin(ctx: AuthContext) -> None:
    if ctx.role not in PLATFORM_ADMIN_ROLES:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Admin / Corp / Platform role required",
        )


# ---------------------------------------------------------------------------
# Runs
# ---------------------------------------------------------------------------

@router.post(
    "/runs",
    response_model=dict,
    status_code=status.HTTP_201_CREATED,
)
async def create_run(
    body: RunCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    """Run a single- or multi-agent swarm workflow end to end."""
    try:
        result = await run_swarm(
            ctx,
            db,
            workflow_type=body.workflow_type,
            agent_keys=body.agent_keys,
            facility_id=body.facility_id,
            input_summary=body.input_summary,
        )
    except HTTPException:
        # Persist the failed run/denial audit rows written by the service.
        try:
            await db.commit()
        except Exception:
            await db.rollback()
        raise
    await db.commit()
    return result


@router.get("/runs", response_model=list[RunRead])
async def list_runs_endpoint(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> list[dict]:
    return await list_runs(db, UUID(str(ctx.org_id)))


@router.get("/runs/{run_id}", response_model=RunRead)
async def get_run_endpoint(
    run_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    return await get_run(db, UUID(str(ctx.org_id)), run_id)


@router.get("/runs/{run_id}/traces", response_model=list[TraceRead])
async def get_run_traces(
    run_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> list[dict]:
    return await list_traces(db, UUID(str(ctx.org_id)), run_id)


@router.post("/runs/{run_id}/compact", response_model=dict)
async def compact_run(
    run_id: UUID,
    body: CompactRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    result = await compact_context(
        ctx,
        db,
        run_id=run_id,
        from_step_index=body.from_step_index,
        to_step_index=body.to_step_index,
        compacted_summary=body.compacted_summary,
        original_token_estimate=body.original_token_estimate,
        compacted_token_estimate=body.compacted_token_estimate,
    )
    await db.commit()
    return result

@router.post("/runs/{run_id}/resume", response_model=dict)
async def resume_run(
    run_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    return await resume_from_checkpoint(db, run_id)


@router.post("/runs/{run_id}/grade", response_model=GradeRead)
async def grade_trace(
    run_id: UUID,
    body: GradeIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    if body.run_id != run_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="run_id mismatch in body/path"
        )
    result = await grade_run_trace(
        ctx,
        db,
        run_id=body.run_id,
        trace_id=body.trace_id,
        grader_type=body.grader_type,
        grader_user_id=UUID(str(ctx.user_id)),
        outcome=body.outcome,
        score=body.score,
        feedback_note=body.feedback_note,
        edit_diff_summary=body.edit_diff_summary,
    )
    await db.commit()
    return result


# ---------------------------------------------------------------------------
# Skills / certification
# ---------------------------------------------------------------------------

@router.post(
    "/skills/{skill_id}/evaluate-and-promote",
    response_model=SkillPromoteRead,
)
async def evaluate_promote_skill(
    skill_id: UUID,
    body: SkillPromoteIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    if body.skill_id != skill_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="skill_id mismatch in body/path"
        )
    result = await evaluate_and_promote_skill(ctx, db, skill_id=skill_id)
    await db.commit()
    return result


# ---------------------------------------------------------------------------
# Resident Radar
# ---------------------------------------------------------------------------

@router.post(
    "/residents/{resident_id}/radar-scan",
    response_model=dict,
    status_code=status.HTTP_202_ACCEPTED,
)
async def run_radar_scan(
    resident_id: UUID,
    body: RadarScanIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    if body.resident_id != resident_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="resident_id mismatch in body/path"
        )
    try:
        result = await radar_scan(ctx, db, resident_id=resident_id)
    except HTTPException:
        try:
            await db.commit()
        except Exception:
            await db.rollback()
        raise
    await db.commit()
    return result


@router.get("/residents/{resident_id}/hypotheses", response_model=list[HypothesisRead])
async def get_resident_hypotheses(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> list[dict]:
    return await list_hypotheses(db, UUID(str(ctx.org_id)), resident_id=resident_id)


@router.post(
    "/hypotheses/{hypothesis_id}/verdict",
    response_model=HypothesisVerdictRead,
)
async def verdict_hypothesis(
    hypothesis_id: UUID,
    body: HypothesisVerdictIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    result = await record_hypothesis_verdict(
        ctx, db, hypothesis_id=hypothesis_id, verdict=body.verdict,
        verdict_note=body.verdict_note,
    )
    await db.commit()
    return result


# ---------------------------------------------------------------------------
# Agent governance
# ---------------------------------------------------------------------------

@router.get("/agents", response_model=list[AgentRead])
async def list_agents_endpoint(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> list[dict]:
    _require_admin(ctx)
    return await list_agents(db, UUID(str(ctx.org_id)))


@router.post("/agents", response_model=AgentRead, status_code=status.HTTP_201_CREATED)
async def create_agent_endpoint(
    body: AgentCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    _require_admin(ctx)
    result = await create_agent(
        ctx,
        db,
        agent_key=body.agent_key,
        display_name=body.display_name,
        role_domain=body.role_domain,
        facility_id=body.facility_id,
        allowed_tools=body.allowed_tools,
        certification_tier=body.certification_tier,
        owner_user_id=body.owner_user_id,
    )
    await db.commit()
    return result


@router.patch("/agents/{agent_id}", response_model=AgentRead)
async def update_agent_endpoint(
    agent_id: UUID,
    body: AgentUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    _require_admin(ctx)
    patch = {
        k: v
        for k, v in {
            "display_name": body.display_name,
            "role_domain": body.role_domain,
            "facility_id": body.facility_id,
            "allowed_tools": body.allowed_tools,
            "certification_tier": body.certification_tier,
            "is_active": body.is_active,
            "kill_switch_reason": body.kill_switch_reason,
        }.items()
        if v is not None
    }
    result = await update_agent(ctx, db, agent_id=agent_id, patch=patch)
    await db.commit()
    return result


@router.post(
    "/agents/{agent_id}/kill-switch",
    response_model=KillSwitchRead,
)
async def kill_switch_agent(
    agent_id: UUID,
    body: KillSwitchRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    _require_platform_admin(ctx)
    result = await agent_kill_switch(
        ctx, db, agent_id=agent_id, reason=body.reason
    )
    await db.commit()
    return result


# ---------------------------------------------------------------------------
# Task grants
# ---------------------------------------------------------------------------

@router.post("/grants", response_model=GrantRead, status_code=status.HTTP_201_CREATED)
async def create_grant_endpoint(
    body: GrantCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    _require_admin(ctx)
    result = await create_grant(
        ctx,
        db,
        agent_identity_id=body.agent_identity_id,
        facility_id=body.facility_id,
        delegating_user_id=body.delegating_user_id,
        task_scope=body.task_scope,
        allowed_actions=body.allowed_actions,
        denied_actions=body.denied_actions,
        expires_at=body.expires_at,
        max_tier_allowed=body.max_tier_allowed,
    )
    await db.commit()
    return result


@router.post("/grants/{grant_id}/revoke", response_model=GrantRevokeRead)
async def revoke_grant_endpoint(
    grant_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> dict:
    _require_admin(ctx)
    result = await revoke_grant(ctx, db, grant_id=grant_id)
    await db.commit()
    return result


# ---------------------------------------------------------------------------
# Certifications
# ---------------------------------------------------------------------------

@router.get("/certifications", response_model=list[dict])
async def list_certifications_endpoint(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> list[dict]:
    _require_admin(ctx)
    return await list_certifications(db, UUID(str(ctx.org_id)))


# ---------------------------------------------------------------------------
# Privacy Shield (Migration 047 — Two-Layer HIPAA Privacy Shield)
# ---------------------------------------------------------------------------

PRIVACY_SHIELD_ROLES = ["super_admin", "org_admin", "facility_admin", "platform_super_admin", "corp_admin"]


def _require_privacy_shield_admin(ctx: AuthContext) -> None:
    if ctx.role not in PRIVACY_SHIELD_ROLES:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Admin / Corp / Platform role required for Privacy Shield",
        )


class PrivacyShieldPreviewIn(BaseModel):
    provider: str
    model_id: Optional[str] = None
    instruction: Optional[str] = None
    ai_deployment_mode: Optional[str] = None
    hipaa_strict_mode: Optional[bool] = None


class PrivacyShieldPreviewOut(BaseModel):
    route_decision: str
    reason: str
    baa_signed: bool
    zdr_enabled: bool
    sanitized_instruction: Optional[str] = None
    redacted_counts: dict[str, int]
    token_map: dict[str, str]


@router.get("/privacy-shield/events", response_model=list[dict])
async def privacy_shield_events(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> list[dict]:
    """HIPAA Privacy Shield audit/telemetry ledger (Admin / Corp / Platform)."""
    _require_privacy_shield_admin(ctx)
    org_id = UUID(str(ctx.org_id))
    res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, run_id, provider, model_id, "
            "route_decision, redacted_entity_counts, created_at "
            "FROM core_ai.phi_shield_events "
            "WHERE org_id = :org ORDER BY created_at DESC LIMIT 200"
        ),
        {"org": org_id},
    )
    return [dict(r) for r in res.mappings().all()]


@router.post("/privacy-shield/preview", response_model=PrivacyShieldPreviewOut)
async def privacy_shield_preview(
    body: PrivacyShieldPreviewIn,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> PrivacyShieldPreviewOut:
    """Preview PHI redaction counts + route validation without calling an
    external LLM. Admin / Corp / Platform only."""
    _require_privacy_shield_admin(ctx)
    org_id = UUID(str(ctx.org_id))
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None

    shield = await read_privacy_shield_settings(db, org_id, facility_id)

    # Override with preview-supplied values when present.
    deploy_mode = body.ai_deployment_mode or shield.get("ai_deployment_mode", "managed_baa")
    strict_mode = body.hipaa_strict_mode if body.hipaa_strict_mode is not None else shield.get("hipaa_strict_mode", True)

    try:
        route_result = await enforce_hipaa_route(
            db,
            org_id=org_id,
            facility_id=facility_id,
            provider=body.provider,
            model_id=body.model_id,
            ai_deployment_mode=deploy_mode,
            hipaa_strict_mode=strict_mode,
            phi_minimization_enabled=shield.get("phi_minimization_enabled", True),
            zdr_attestation_confirmed=shield.get("zdr_attestation_confirmed", False),
            baa_provider_attestations=shield.get("baa_provider_attestations", {}),
            allow_synthetic_sandbox_keys=shield.get("allow_synthetic_sandbox_keys", False),
        )
    except HTTPException:
        # Persist the blocked_non_baa / blocked_missing_zdr audit event.
        try:
            await db.commit()
        except Exception:
            await db.rollback()
        raise

    sanitized = None
    redacted_counts: dict[str, int] = {}
    token_map: dict[str, str] = {}
    if body.instruction:
        sanitized, token_map, redacted_counts = minimize_phi_payload(
            body.instruction,
            enabled=shield.get("phi_minimization_enabled", True),
        )

    await db.commit()
    return PrivacyShieldPreviewOut(
        route_decision=route_result["decision"],
        reason=route_result["reason"],
        baa_signed=route_result["baa_signed"],
        zdr_enabled=route_result["zdr_enabled"],
        sanitized_instruction=sanitized,
        redacted_counts=redacted_counts,
        token_map=token_map,
    )


# ---------------------------------------------------------------------------
# AI Adaptive Theme Composer (Baton C.5)
# ---------------------------------------------------------------------------


@router.post(
    "/themes/compose",
    response_model=ThemeComposeResponse,
    status_code=status.HTTP_200_OK,
)
async def compose_theme_endpoint(
    body: ThemeComposeRequest,
    db = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
) -> ThemeComposeResponse:
    """Compose a WCAG 2.2 compliant UI theme from a natural-language prompt.

    Zero PHI leaves the app: the prompt is a pure styling description and the
    response contains only color tokens + a contrast report. Uses the org's
    existing AI settings + shared LyricLLMClient (respecting is_enabled,
    has_live_llm_key, HIPAA/BAA route locks, bounded timeout and strict JSON
    schema), then automatically falls back to the deterministic mood/palette
    synthesizer with accurate source attribution.
    """
    _require_admin(ctx)
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None

    composed = await compose_theme_detailed(
        prompt=body.prompt,
        base_mode=body.base_mode,
        accessibility_target=body.accessibility_target,
        circadian_hint=body.circadian_hint,
        db=db,
        org_id=org_id,
        facility_id=facility_id,
    )

    return ThemeComposeResponse(
        theme_name=composed["theme_name"],
        mode=composed["mode"],
        description=composed["description"],
        tokens=composed["tokens"],
        contrast_report=composed["contrast_report"],
        source=composed["source"],
        provider_used=composed.get("provider_used") or "local",
        model_used=composed.get("model_used"),
        fallback_reason=composed.get("fallback_reason"),
    )
