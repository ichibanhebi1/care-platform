# backend/app/schemas/ai_settings.py
# Symphony (care-platform) - Organization-scoped AI/Lyric settings schemas.
# Never exposes the raw API key; only has_api_key boolean and masked suffix.

from __future__ import annotations

from typing import Any, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class OrgAISettingsBase(BaseModel):
    provider: str = Field(
        "local",
        description="'local', 'anthropic', 'google', 'openai', or 'nvidia-nim'",
    )
    model: Optional[str] = Field(
        None, description="Provider-specific model name (e.g., 'gemini-2.5-flash')"
    )
    base_url: Optional[str] = Field(
        None, description="Optional custom base URL (OpenAI-compatible endpoints)"
    )
    api_key: Optional[str] = Field(
        None,
        description="Provider API key (write-only on PUT; never returned)",
    )
    is_enabled: bool = Field(
        False, description="Whether this org's Lyric provider is enabled"
    )
    compliance_trust_tier: str = Field(
        "tier_c_standard",
        description="'tier_a_local', 'tier_b_baa', or 'tier_c_standard'",
    )
    reasoning_effort: str = Field(
        "medium", description="'low', 'medium', or 'high'"
    )
    hitl_confidence_threshold: float = Field(
        0.85, description="Minimum confidence (0.50-0.99) before mandatory HITL review"
    )
    intent_routing: dict[str, Any] = Field(
        {}, description="Intent -> { provider, model } routing overrides"
    )
    system1_provider: Optional[str] = Field(
        None, description="Neuro-architected System 1 provider (fast, low-cost)"
    )
    system1_model: Optional[str] = Field(
        None, description="Neuro-architected System 1 model name"
    )
    system2_provider: Optional[str] = Field(
        None, description="Neuro-architected System 2 provider (frontier reasoning)"
    )
    system2_model: Optional[str] = Field(
        None, description="Neuro-architected System 2 model name"
    )
    routing_escalation_threshold: float = Field(
        0.65, description="Complexity score (0.000-1.000) above which to escalate System 1 -> System 2"
    )
    # Two-Layer HIPAA Privacy Shield (Migration 047).
    ai_deployment_mode: str = Field(
        "managed_baa",
        description="'managed_baa' (Symphony BAA-covered gateway) or 'enterprise_byo_ai' (customer BYO-AI)",
    )
    hipaa_strict_mode: bool = Field(
        True,
        description="When TRUE, enforces BAA + ZDR route lock and PHI minimization for outbound LLM calls",
    )
    phi_minimization_enabled: bool = Field(
        True,
        description="When TRUE, strips/tokenizes Safe Harbor identifiers before outbound LLM calls",
    )
    zdr_attestation_confirmed: bool = Field(
        False,
        description="Org-level confirmation that Zero Data Retention is attested for BYO-AI providers",
    )
    baa_provider_attestations: dict[str, Any] = Field(
        {},
        description="JSONB map of provider key -> {baa_signed, zdr_enabled, region, attested_at, attested_by_user_id}",
    )
    allow_synthetic_sandbox_keys: bool = Field(
        False,
        description="When TRUE, permits synthetic/dev sandbox keys in non-strict mode (never in hipaa_strict_mode)",
    )
    # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
    advanced_governance_enabled: bool = Field(
        False,
        description="FALSE = Symphony Essentials Mode; TRUE = Enterprise Cockpit (BYO-AI, System 1/2 routing, kill-switches, MCP console, skill certifications)",
    )
    enable_mcp_console: bool = Field(
        False,
        description="Dormant sleep-mode flag for the MCP 2026-07-28 Console (Enterprise Module Flag)",
    )
    enable_skill_certifications: bool = Field(
        False,
        description="Dormant sleep-mode flag for SHA-256 Skill Certifications (Enterprise Module Flag)",
    )


class OrgAISettingsCreate(OrgAISettingsBase):
    org_id: UUID


class OrgAISettingsUpdate(BaseModel):
    provider: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = Field(
        None,
        description="Provider API key (write-only; set to null to leave unchanged)",
    )
    is_enabled: Optional[bool] = None
    compliance_trust_tier: Optional[str] = None
    reasoning_effort: Optional[str] = None
    hitl_confidence_threshold: Optional[float] = None
    intent_routing: Optional[dict[str, Any]] = None
    allow_facility_ai_override: Optional[bool] = None
    override_facility_ids: Optional[list[UUID]] = None
    baa_verified: Optional[bool] = None
    allowed_region: Optional[str] = None
    feature_toggles: Optional[dict[str, bool]] = None
    # Two-Layer HIPAA Privacy Shield (Migration 047).
    ai_deployment_mode: Optional[str] = None
    hipaa_strict_mode: Optional[bool] = None
    phi_minimization_enabled: Optional[bool] = None
    zdr_attestation_confirmed: Optional[bool] = None
    baa_provider_attestations: Optional[dict[str, Any]] = None
    allow_synthetic_sandbox_keys: Optional[bool] = None
    # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
    advanced_governance_enabled: Optional[bool] = None
    enable_mcp_console: Optional[bool] = None
    enable_skill_certifications: Optional[bool] = None


class OrgAISettingsRead(BaseModel):
    """Public read view. Raw API key is NEVER returned."""

    id: Optional[UUID] = None
    org_id: UUID
    facility_id: Optional[UUID] = None
    source: str = "org_default"  # 'org_default' | 'facility_override' | 'platform_default'
    effective_scope: str = Field(
        "org_default",
        description="Authoritative credential scope: org_default | facility_override | platform_default",
    )
    platform_default_inherited: bool = False
    is_corporation: bool = True
    org_type: str = "senior_living"
    clinical_enabled: bool = True
    resident_scoped_only: bool = False
    provider: str
    model: str
    base_url: Optional[str] = None
    has_api_key: bool = Field(
        False, description="Whether an API key is configured (write-only key hidden)"
    )
    api_key_masked: Optional[str] = Field(
        None,
        description="UI hint: last 4 characters of configured key, else None",
    )
    is_enabled: bool
    allow_facility_ai_override: bool = False
    override_facility_ids: list[UUID] = Field(default_factory=list)
    facility_override_allowed: bool = Field(
        False,
        description="True when the viewed child community is permitted to override Corporate AI defaults",
    )
    is_child_community: bool = Field(
        False,
        description="True when the resolved scope is a community (FAC ID) inside a corporation",
    )
    parent_corp_name: Optional[str] = None
    baa_verified: bool = False
    baa_confirmed: bool = Field(
        False,
        description="Effective BAA posture: local model, baa_verified, or signed provider attestation",
    )
    zdr_confirmed: bool = Field(
        False,
        description="Effective ZDR posture: local model, org ZDR attestation, or provider ZDR attestation",
    )
    allowed_region: Optional[str] = None
    feature_toggles: dict[str, bool] = Field(default_factory=dict)
    compliance_trust_tier: str
    reasoning_effort: str
    hitl_confidence_threshold: float
    intent_routing: dict[str, Any]
    system1_provider: Optional[str] = None
    system1_model: Optional[str] = None
    system2_provider: Optional[str] = None
    system2_model: Optional[str] = None
    routing_escalation_threshold: float = 0.65
    # Two-Layer HIPAA Privacy Shield (Migration 047).
    ai_deployment_mode: str = "managed_baa"
    hipaa_strict_mode: bool = True
    phi_minimization_enabled: bool = True
    zdr_attestation_confirmed: bool = False
    baa_provider_attestations: dict[str, Any] = Field(default_factory=dict)
    allow_synthetic_sandbox_keys: bool = False
    # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
    advanced_governance_enabled: bool = False
    enable_mcp_console: bool = False
    enable_skill_certifications: bool = False
    # Computed read-only: honest AI degradation signal. Never exposes key material.
    has_live_llm_key: bool = Field(
        False,
        description="True when a decrypted non-local org/facility API key exists or a platform env LLM key is configured",
    )
    can_edit_credentials: bool = False
    can_edit_corp_defaults: bool = False
    updated_by: Optional[UUID] = None
    updated_at: Optional[str] = None
    created_at: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class AIUsageRowRead(BaseModel):
    facility_id: Optional[UUID] = None
    fac_code: Optional[str] = None
    facility_name: Optional[str] = None
    model: str
    feature_key: str
    call_count: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    estimated_cost_usd: float = 0.0


class AIUsageSummaryRead(BaseModel):
    org_id: UUID
    scoped_facility_id: Optional[UUID] = None
    days: int = 30
    total_calls: int = 0
    total_tokens: int = 0
    total_estimated_cost_usd: float = 0.0
    rows: list[AIUsageRowRead] = Field(default_factory=list)


class AITestRequest(BaseModel):
    provider: str
    model: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None


class AITestResponse(BaseModel):
    success: bool
    latency_ms: Optional[int] = None
    error: Optional[str] = None
    provider: str
