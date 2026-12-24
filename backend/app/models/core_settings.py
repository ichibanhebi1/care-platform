# backend/app/models/core_settings.py
# Symphony (care-platform) - Organization-scoped AI/Lyric settings models

from datetime import datetime
from uuid import UUID

from sqlalchemy.dialects.postgresql import UUID as PG_UUID, BYTEA, JSONB
from sqlalchemy import Index, Text, Boolean, DateTime, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class OrgAISettings(Base):
    """Organization-scoped Lyric BYO-model provider configuration.

    API key is stored Fernet-encrypted at rest (api_key_encrypted) and is
    never returned by any API endpoint. Only api_key_masked (last-4 suffix)
    is exposed as a UI hint.
    """
    __tablename__ = "org_ai_settings"
    __table_args__ = (
        Index("ix_org_ai_settings_org", "org_id"),
        {"schema": "core_settings"},
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid()
    )
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False, index=True)
    facility_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True, index=True)
    provider: Mapped[str] = mapped_column(
        Text, nullable=False, default="local"
    )  # 'local' | 'anthropic' | 'google' | 'openai' | 'nvidia-nim'
    model: Mapped[str] = mapped_column(Text, nullable=False, default="")
    base_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    api_key_encrypted: Mapped[bytes | None] = mapped_column(BYTEA, nullable=True)
    api_key_masked: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    allow_facility_ai_override: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Per-community override allowlist (Migration 055). Empty = all communities
    # allowed when allow_facility_ai_override is TRUE.
    ai_override_facility_ids: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    baa_verified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    allowed_region: Mapped[str | None] = mapped_column(Text, nullable=True)
    feature_toggles: Mapped[dict] = mapped_column(JSONB, nullable=False, default={})
    compliance_trust_tier: Mapped[str] = mapped_column(
        Text, nullable=False, default="tier_c_standard"
    )  # 'tier_a_local' | 'tier_b_baa' | 'tier_c_standard'
    reasoning_effort: Mapped[str] = mapped_column(
        Text, nullable=False, default="medium"
    )  # 'low' | 'medium' | 'high'
    hitl_confidence_threshold: Mapped[float] = mapped_column(
        nullable=False, default=0.85
    )  # 0.50 - 0.99
    intent_routing: Mapped[dict] = mapped_column(
        JSONB, nullable=False, default={}
    )  # intent -> { provider, model } overrides
    updated_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now()
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    # Neuro-architected System 1 <-> System 2 dual-tier routing (Migration 045).
    # Falls back to the org's primary BYO-AI provider/model when unset.
    system1_provider: Mapped[str | None] = mapped_column(Text, nullable=True)
    system1_model: Mapped[str | None] = mapped_column(Text, nullable=True)
    system2_provider: Mapped[str | None] = mapped_column(Text, nullable=True)
    system2_model: Mapped[str | None] = mapped_column(Text, nullable=True)
    routing_escalation_threshold: Mapped[float] = mapped_column(
        nullable=False, default=0.65
    )  # 0.000-1.000; escalate to System 2 above this complexity score

    # Two-Layer HIPAA Privacy Shield (Migration 047).
    ai_deployment_mode: Mapped[str] = mapped_column(
        Text, nullable=False, default="managed_baa"
    )  # 'managed_baa' | 'enterprise_byo_ai'
    hipaa_strict_mode: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    phi_minimization_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    zdr_attestation_confirmed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    baa_provider_attestations: Mapped[dict] = mapped_column(
        JSONB, nullable=False, default={}
    )  # provider -> {baa_signed, zdr_enabled, region, attested_at, attested_by_user_id}
    allow_synthetic_sandbox_keys: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
    # FALSE = Symphony Essentials Mode; TRUE = Enterprise Cockpit.
    advanced_governance_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    # Dormant sleep mode for the MCP 2026-07-28 Console (Enterprise Module Flag).
    enable_mcp_console: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    # Dormant sleep mode for SHA-256 Skill Certifications (Enterprise Module Flag).
    enable_skill_certifications: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
