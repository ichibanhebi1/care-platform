-- backend/app/db/migrations/047_hipaa_privacy_shield.sql
-- Symphony (care-platform) — Track 2.5: Two-Layer HIPAA Privacy Shield (Migration 047 of 045–048)
--
-- Idempotent: safe to re-run. Purely additive — zero changes to 001–046 tables,
-- columns, RLS policies, or triggers; existing writes stay 100% backward-compatible.
--
-- 1. Extends core_settings.org_ai_settings with Two-Layer Privacy Shield controls
--    (ai_deployment_mode, hipaa_strict_mode, phi_minimization_enabled,
--     zdr_attestation_confirmed, baa_provider_attestations,
--     allow_synthetic_sandbox_keys).
-- 2. Creates core_ai.phi_shield_events — immutable audit/telemetry ledger for
--    HIPAA route decisions and PHI minimization counts (counts only, NEVER raw PHI),
--    with strict org_id / facility_id scoping, RLS policy, and
--    core_audit.fn_audit_row_change() trigger.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. core_settings.org_ai_settings — Two-Layer Privacy Shield columns
-- ---------------------------------------------------------------------------
ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS ai_deployment_mode TEXT NOT NULL DEFAULT 'managed_baa'
        CHECK (ai_deployment_mode IN ('managed_baa', 'enterprise_byo_ai'));

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS hipaa_strict_mode BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS phi_minimization_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS zdr_attestation_confirmed BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS baa_provider_attestations JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS allow_synthetic_sandbox_keys BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN core_settings.org_ai_settings.ai_deployment_mode IS
    'Two-Layer Privacy Shield deployment mode: managed_baa (Symphony BAA-covered gateway) or enterprise_byo_ai (customer BYO-AI with attestation).';
COMMENT ON COLUMN core_settings.org_ai_settings.hipaa_strict_mode IS
    'When TRUE, enforces BAA + ZDR route lock and PHI minimization for all outbound LLM calls.';
COMMENT ON COLUMN core_settings.org_ai_settings.phi_minimization_enabled IS
    'When TRUE, strips/tokenizes Safe Harbor identifiers before outbound LLM calls.';
COMMENT ON COLUMN core_settings.org_ai_settings.zdr_attestation_confirmed IS
    'Org-level confirmation that Zero Data Retention is attested for BYO-AI providers.';
COMMENT ON COLUMN core_settings.org_ai_settings.baa_provider_attestations IS
    'JSONB map of provider key -> {baa_signed, zdr_enabled, region, attested_at, attested_by_user_id}.';
COMMENT ON COLUMN core_settings.org_ai_settings.allow_synthetic_sandbox_keys IS
    'When TRUE, permits synthetic/dev sandbox keys in non-strict mode (never in hipaa_strict_mode).';

-- ---------------------------------------------------------------------------
-- 2. core_ai.phi_shield_events — HIPAA Privacy Shield audit/telemetry ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.phi_shield_events (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    run_id              UUID NULL REFERENCES core_ai.agent_runs(id) ON DELETE SET NULL,
    provider            TEXT NOT NULL,
    model_id            TEXT NULL,
    route_decision      TEXT NOT NULL
        CHECK (route_decision IN (
            'allowed_baa_zdr', 'allowed_sandbox', 'blocked_non_baa', 'blocked_missing_zdr'
        )),
    redacted_entity_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_phi_shield_events_org_fac
    ON core_ai.phi_shield_events (org_id, facility_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_phi_shield_events_run
    ON core_ai.phi_shield_events (run_id)
    WHERE run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_phi_shield_events_decision
    ON core_ai.phi_shield_events (org_id, route_decision)
    WHERE route_decision LIKE 'blocked%';

ALTER TABLE core_ai.phi_shield_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'phi_shield_events'
          AND policyname = 'pol_phi_shield_events_tenant'
    ) THEN
        CREATE POLICY pol_phi_shield_events_tenant ON core_ai.phi_shield_events
            USING (
                org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            )
            WITH CHECK (
                org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            );
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_ai' AND c.relname = 'phi_shield_events'
          AND t.tgname = 'trg_audit_phi_shield_events'
    ) THEN
        CREATE TRIGGER trg_audit_phi_shield_events
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.phi_shield_events
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ai.phi_shield_events IS
    'Immutable HIPAA Privacy Shield audit/telemetry ledger: route decisions and redacted-entity counts only. Never stores raw PHI values.';
COMMENT ON COLUMN core_ai.phi_shield_events.redacted_entity_counts IS
    'Counts of redacted/tokenized entity types only (names, phones, SSNs, etc.). Never raw PHI values.';

COMMIT;
