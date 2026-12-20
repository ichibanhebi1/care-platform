-- 036_corp_ai_inheritance_and_facility_attribution.sql
-- Symphony (care-platform) — Corporate-First AI Inheritance,
-- allow_facility_ai_override, and Per-FAC ID AI Usage Attribution
--
-- 1. Extends core_settings.org_ai_settings with nullable facility_id (NULL = Corporate
--    Default, non-NULL = optional FAC ID override), partial unique indexes,
--    allow_facility_ai_override (DEFAULT FALSE), baa_verified, allowed_region,
--    and feature_toggles JSONB.
-- 2. Creates core_ai.usage_ledger for per-FAC ID AI token/cost attribution and
--    HIPAA § 164.312(b) inference auditability.
-- 3. Attaches core_audit.fn_audit_row_change() triggers per AGENTS.md §4.

BEGIN;

CREATE SCHEMA IF NOT EXISTS core_ai;

-- =============================================================================
-- 1. Extend core_settings.org_ai_settings for Corporate Defaults + FAC Overrides
-- =============================================================================
ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS facility_id UUID NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS allow_facility_ai_override BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS baa_verified BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS allowed_region VARCHAR(64) NULL,
    ADD COLUMN IF NOT EXISTS feature_toggles JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Replace single-column UNIQUE (org_id) constraint with partial unique indexes
DO $$
DECLARE
    v_conname TEXT;
BEGIN
    SELECT c.conname INTO v_conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'core_settings'
      AND t.relname = 'org_ai_settings'
      AND c.contype = 'u'
      AND pg_get_constraintdef(c.oid) ILIKE 'UNIQUE (org_id)%';

    IF v_conname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE core_settings.org_ai_settings DROP CONSTRAINT %I', v_conname);
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS ux_org_ai_settings_org_default
    ON core_settings.org_ai_settings (org_id)
    WHERE facility_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_org_ai_settings_facility
    ON core_settings.org_ai_settings (org_id, facility_id)
    WHERE facility_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_org_ai_settings_facility
    ON core_settings.org_ai_settings (facility_id)
    WHERE facility_id IS NOT NULL;

-- =============================================================================
-- 2. core_ai.usage_ledger — Per-FAC ID AI Usage & Cost Attribution
-- =============================================================================
CREATE TABLE IF NOT EXISTS core_ai.usage_ledger (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    user_id             UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    provider            TEXT NOT NULL,
    model               TEXT NOT NULL DEFAULT '',
    feature_key         VARCHAR(64) NOT NULL DEFAULT 'lyric_chat',
    resource_type       VARCHAR(64) NULL,
    resource_id         UUID NULL,
    prompt_tokens       INTEGER NOT NULL DEFAULT 0,
    completion_tokens   INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd  NUMERIC(10, 6) NOT NULL DEFAULT 0,
    baa_verified        BOOLEAN NOT NULL DEFAULT FALSE,
    region              VARCHAR(64) NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_ai_usage_ledger_org_fac_created
    ON core_ai.usage_ledger (org_id, facility_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_ai_usage_ledger_org_created
    ON core_ai.usage_ledger (org_id, created_at DESC);

-- =============================================================================
-- 3. MANDATORY Audit Triggers (AGENTS.md §4)
-- =============================================================================
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_settings' AND c.relname = 'org_ai_settings'
              AND t.tgname = 'trg_audit_org_ai_settings'
        ) THEN
            CREATE TRIGGER trg_audit_org_ai_settings
                AFTER INSERT OR UPDATE OR DELETE ON core_settings.org_ai_settings
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_ai' AND c.relname = 'usage_ledger'
              AND t.tgname = 'trg_audit_ai_usage_ledger'
        ) THEN
            CREATE TRIGGER trg_audit_ai_usage_ledger
                AFTER INSERT OR UPDATE OR DELETE ON core_ai.usage_ledger
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;
    END IF;
END $$;

COMMIT;
