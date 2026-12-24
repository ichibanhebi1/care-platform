# backend/app/schemas/agentic.py
# Symphony (care-platform) - Pydantic schemas for /api/v1/agentic (Track 2.5).
# All schemas are read-safe: agent/runtime internals are returned, never secrets.

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Agents
# ---------------------------------------------------------------------------

class AgentBase(BaseModel):
    agent_key: str = Field(..., examples=["radar-surveillance"])
    display_name: str
    role_domain: str = Field(
        ...,
        examples=["radar_surveillance"],
        description="radar_surveillance | med_safety_order | acuity_loc | chart_pairing | crm_move_in | custom",
    )
    facility_id: Optional[UUID] = None
    allowed_tools: list[str] = Field(default_factory=list)
    certification_tier: int = Field(0, ge=0, le=2)
    owner_user_id: Optional[UUID] = None


class AgentCreate(AgentBase):
    pass


class AgentUpdate(BaseModel):
    display_name: Optional[str] = None
    role_domain: Optional[str] = None
    facility_id: Optional[UUID] = None
    allowed_tools: Optional[list[str]] = None
    certification_tier: Optional[int] = Field(None, ge=0, le=2)
    is_active: Optional[bool] = None
    kill_switch_reason: Optional[str] = None


class AgentRead(AgentBase):
    id: UUID
    org_id: UUID
    hard_denied_actions: list[str]
    is_active: bool
    kill_switch_reason: Optional[str] = None
    killed_at: Optional[datetime] = None
    killed_by_user_id: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class KillSwitchRequest(BaseModel):
    reason: str = Field(..., description="Why the agent is being kill-switched")


class KillSwitchRead(BaseModel):
    id: UUID
    agent_key: str
    is_active: bool
    killed_at: Optional[datetime]
    kill_switch_reason: Optional[str]

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Task grants
# ---------------------------------------------------------------------------

class GrantCreate(BaseModel):
    agent_identity_id: UUID
    facility_id: UUID
    delegating_user_id: UUID
    task_scope: str
    allowed_actions: list[str] = Field(default_factory=list)
    denied_actions: list[str] = Field(default_factory=list)
    max_tier_allowed: Optional[int] = Field(None, ge=0, le=2)
    expires_at: datetime


class GrantRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    agent_identity_id: UUID
    delegating_user_id: UUID
    task_scope: str
    allowed_actions: list[str]
    denied_actions: list[str]
    max_tier_allowed: Optional[int]
    expires_at: datetime
    revoked_at: Optional[datetime]
    revoked_by_user_id: Optional[UUID]
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class GrantRevokeRead(BaseModel):
    id: UUID
    agent_identity_id: UUID
    revoked_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Runs / traces
# ---------------------------------------------------------------------------

class RunCreate(BaseModel):
    workflow_type: str
    agent_keys: list[str] = Field(min_length=1)
    facility_id: Optional[UUID] = None
    input_summary: dict[str, Any] = Field(default_factory=dict)


class RunRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: Optional[UUID]
    agent_identity_id: UUID
    delegating_user_id: UUID
    workflow_type: str
    routing_tier: str
    complexity_score: Optional[float]
    status: str
    input_summary: dict[str, Any]
    output_summary: dict[str, Any]
    error_detail: Optional[str]
    started_at: Optional[datetime]
    completed_at: Optional[datetime]
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class TraceRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: Optional[UUID]
    run_id: UUID
    step_index: int
    step_type: str
    tool_name: Optional[str]
    routing_tier: Optional[str]
    model_id: Optional[str]
    latency_ms: Optional[int]
    input_hash: Optional[str]
    output_hash: Optional[str]
    step_payload: dict[str, Any]
    validation_passed: bool
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CompactRequest(BaseModel):
    from_step_index: int
    to_step_index: int
    compacted_summary: str
    original_token_estimate: Optional[int] = None
    compacted_token_estimate: Optional[int] = None


# ---------------------------------------------------------------------------
# Grading / skill certification
# ---------------------------------------------------------------------------

class GradeIn(BaseModel):
    run_id: UUID
    trace_id: Optional[UUID] = None
    grader_type: str = Field(
        ..., examples=["clinician_staging"],
        description="automated_validator | clinician_staging | admin_review",
    )
    outcome: str = Field(
        ..., examples=["approved_as_is"],
        description="approved_as_is | approved_with_edits | rejected | validator_pass | validator_fail",
    )
    score: Optional[float] = None
    feedback_note: Optional[str] = None
    edit_diff_summary: dict[str, Any] = Field(default_factory=dict)


class GradeRead(BaseModel):
    id: UUID
    org_id: UUID
    run_id: UUID
    trace_id: Optional[UUID]
    grader_type: str
    grader_user_id: Optional[UUID]
    outcome: str
    score: Optional[float]
    edit_diff_summary: dict[str, Any]
    feedback_note: Optional[str]
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class SkillPromoteIn(BaseModel):
    skill_id: UUID


class SkillPromoteRead(BaseModel):
    skill_id: UUID
    agent_key: str
    skill_key: str
    graded_runs_count: int
    pass_rate: float
    promoted: bool
    certified_tier: Optional[int]
    regression_blocked: bool

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Resident Radar
# ---------------------------------------------------------------------------

class RadarScanIn(BaseModel):
    resident_id: UUID


class HypothesisRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    resident_id: UUID
    run_id: Optional[UUID]
    hypothesis_type: str
    loop_stage: str
    title: str
    summary: str
    confidence_score: Optional[float]
    severity: str
    evidence_refs: list[Any]
    recommended_action: Optional[str]
    clinician_verdict: str
    verdict_by_user_id: Optional[UUID]
    verdict_note: Optional[str]
    verdict_at: Optional[datetime]
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class HypothesisVerdictIn(BaseModel):
    verdict: str = Field(..., examples=["confirmed"], description="confirmed | dismissed | reassessment_staged")
    verdict_note: Optional[str] = None


class HypothesisVerdictRead(BaseModel):
    id: UUID
    run_id: Optional[UUID]
    clinician_verdict: str

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# AI Adaptive Theme Composer (Baton C.5)
# ---------------------------------------------------------------------------

class ThemeComposeRequest(BaseModel):
    prompt: str = Field(
        ...,
        examples=["Warm Japanese Washi studio with deep sumi ink for bright morning med passes"],
        description="Natural-language styling description (zero PHI).",
    )
    base_mode: str = Field(
        "auto",
        examples=["auto", "light", "dark"],
        description="'auto', 'light', or 'dark'.",
    )
    accessibility_target: str = Field(
        "aa",
        examples=["aa", "aaa"],
        description="'aa' (4.5:1 text / 3:1 UI) or 'aaa' (7.0:1 text / 3:1 UI).",
    )
    circadian_hint: Optional[str] = Field(
        None,
        examples=["morning", "afternoon", "evening", "night_shift"],
        description="Optional shift / circadian preset.",
    )


class ThemeComposeResponse(BaseModel):
    theme_name: str
    mode: str
    description: str
    tokens: dict[str, str]
    contrast_report: dict[str, Any]
    source: str  # 'llm' | 'deterministic'
    provider_used: str = "local"
    model_used: Optional[str] = None
    fallback_reason: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)
