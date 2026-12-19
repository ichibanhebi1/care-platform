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


class OrgAISettingsRead(BaseModel):
    """Public read view. Raw API key is NEVER returned."""

    id: UUID
    org_id: UUID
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
    compliance_trust_tier: str
    reasoning_effort: str
    hitl_confidence_threshold: float
    intent_routing: dict[str, Any]
    updated_by: Optional[UUID] = None
    updated_at: Optional[str] = None
    created_at: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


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
