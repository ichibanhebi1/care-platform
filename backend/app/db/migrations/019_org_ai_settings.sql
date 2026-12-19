-- backend/app/db/migrations/019_org_ai_settings.sql
-- Organization-scoped AI/Lyric provider configuration (BYO-Model settings)
-- Encrypted API key at rest via Fernet/AES-256 using APP_SECRET_KEY-derived key.
-- Run after: 018_emar_stat_order.sql

CREATE SCHEMA IF NOT EXISTS core_settings;

CREATE TABLE IF NOT EXISTS core_settings.org_ai_settings (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    provider              TEXT NOT NULL DEFAULT 'local' CHECK (provider IN ('local','anthropic','google','openai','nvidia-nim')),
    model                 TEXT NOT NULL DEFAULT '',
    base_url              TEXT NULL,
    api_key_encrypted     BYTEA NULL,
    api_key_masked        TEXT NULL,
    is_enabled            BOOLEAN NOT NULL DEFAULT FALSE,
    compliance_trust_tier TEXT NOT NULL DEFAULT 'tier_c_standard'
        CHECK (compliance_trust_tier IN ('tier_a_local','tier_b_baa','tier_c_standard')),
    reasoning_effort      TEXT NOT NULL DEFAULT 'medium'
        CHECK (reasoning_effort IN ('low','medium','high')),
    hitl_confidence_threshold REAL NOT NULL DEFAULT 0.85
        CHECK (hitl_confidence_threshold >= 0.50 AND hitl_confidence_threshold <= 0.99),
    intent_routing        JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by            UUID NULL REFERENCES core_auth.users(id),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(org_id)
);

COMMENT ON TABLE core_settings.org_ai_settings IS 'Org-scoped Lyric BYO-model provider configuration (encrypted API key at rest)';
COMMENT ON COLUMN core_settings.org_ai_settings.api_key_encrypted IS 'Fernet-encrypted provider API key. Never exposed via API.';
COMMENT ON COLUMN core_settings.org_ai_settings.api_key_masked IS 'UI-only hint: last 4 characters of the configured API key.';
COMMENT ON COLUMN core_settings.org_ai_settings.compliance_trust_tier IS 'Data governance tier: tier_a_local (air-gapped), tier_b_baa (BAA + zero data retention), tier_c_standard (standard API with pre-flight de-identification).';
COMMENT ON COLUMN core_settings.org_ai_settings.reasoning_effort IS 'Reasoning effort passed to the LLM provider: low, medium, or high.';
COMMENT ON COLUMN core_settings.org_ai_settings.hitl_confidence_threshold IS 'Minimum confidence (0.50-0.99) below which parsed orders require mandatory human-in-the-loop review.';
COMMENT ON COLUMN core_settings.org_ai_settings.intent_routing IS 'Optional JSONB map of core_ai intent -> { provider, model } overrides for intent-based routing.';

CREATE INDEX IF NOT EXISTS ix_org_ai_settings_org ON core_settings.org_ai_settings (org_id);
