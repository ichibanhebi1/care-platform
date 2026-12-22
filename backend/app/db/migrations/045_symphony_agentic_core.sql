-- backend/app/db/migrations/045_symphony_agentic_core.sql
-- Symphony (care-platform) — Track 2.5: Symphony Agentic Core (Migration 045 of 045–046)
-- Idempotent: safe to re-run. Purely additive — zero changes to 001–044 tables,
-- columns, RLS policies, or triggers; existing writes stay 100% backward-compatible.
--
-- 1. Creates core_ai agent governance tables (agent_identities, agent_task_grants,
--    agent_skill_certifications, agent_runs, agent_traces, agent_trace_grades,
--    agent_skills, workflow_checkpoints, context_compactions, clinical_hypotheses)
--    with strict org_id / facility_id scoping, indexes, RLS policies, and
--    core_audit.fn_audit_row_change() triggers on every table.
-- 2. Extends core_settings.org_ai_settings with System 1 / System 2 columns
--    preserving all existing BYO-AI encryption and corporate-first inheritance.
-- 3. Adds nullable dual-provenance columns to core_audit.ledger
--    (acting_agent_id, delegating_user_id, agent_trace_id) populated automatically
--    inside core_audit.fn_audit_row_change() from session GUCs.
-- 4. Seeds the 4 default built-in agents idempotently for every org.

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. core_audit.ledger — non-breaking dual-provenance columns
-- ---------------------------------------------------------------------------
ALTER TABLE core_audit.ledger
    ADD COLUMN IF NOT EXISTS acting_agent_id UUID NULL;

ALTER TABLE core_audit.ledger
    ADD COLUMN IF NOT EXISTS delegating_user_id UUID NULL;

ALTER TABLE core_audit.ledger
    ADD COLUMN IF NOT EXISTS agent_trace_id UUID NULL;

CREATE INDEX IF NOT EXISTS ix_audit_ledger_acting_agent_id
    ON core_audit.ledger (acting_agent_id)
    WHERE acting_agent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_audit_ledger_delegating_user_id
    ON core_audit.ledger (delegating_user_id)
    WHERE delegating_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_audit_ledger_agent_trace_id
    ON core_audit.ledger (agent_trace_id)
    WHERE agent_trace_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 0b. core_audit.fn_audit_row_change() — populate dual provenance from GUCs
--     (signature unchanged; all existing callers unaffected)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION core_audit.fn_audit_row_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_event_type TEXT;
    v_old_json JSONB;
    v_new_json JSONB;
    v_pk_name TEXT;
    v_pk_value UUID;
    v_actor_id UUID;
    v_actor_role TEXT;
    v_session_id UUID;
    v_org_id UUID;
    v_facility_id UUID;
    v_channel TEXT;
    v_acting_agent_id UUID;
    v_delegating_user_id UUID;
    v_agent_trace_id UUID;
BEGIN
    -- Map TG_OP to event_type
    v_event_type := CASE TG_OP
        WHEN 'INSERT' THEN 'phi_write'
        WHEN 'UPDATE' THEN 'phi_write'
        WHEN 'DELETE' THEN 'phi_write'
        ELSE 'phi_write'
    END;

    -- Extract PK (assumes single-column UUID PK named 'id')
    v_pk_name := 'id';
    IF TG_OP = 'DELETE' THEN
        v_pk_value := OLD.id;
        v_old_json := to_jsonb(OLD);
        v_new_json := NULL;
    ELSIF TG_OP = 'INSERT' THEN
        v_pk_value := NEW.id;
        v_old_json := NULL;
        v_new_json := to_jsonb(NEW);
    ELSE -- UPDATE
        v_pk_value := NEW.id;
        v_old_json := to_jsonb(OLD);
        v_new_json := to_jsonb(NEW);
    END IF;

    -- Read session GUCs (set by middleware on authenticated requests)
    v_actor_id := NULLIF(current_setting('app.actor_id', TRUE), '')::UUID;
    v_actor_role := NULLIF(current_setting('app.actor_role', TRUE), '');
    v_session_id := NULLIF(current_setting('app.session_id', TRUE), '')::UUID;
    v_org_id := NULLIF(current_setting('app.org_id', TRUE), '')::UUID;
    v_facility_id := NULLIF(current_setting('app.facility_id', TRUE), '')::UUID;
    v_channel := NULLIF(current_setting('app.source_channel', TRUE), '');

    -- Dual agent/human provenance GUCs (empty outside agentic runs)
    v_acting_agent_id := NULLIF(current_setting('app.acting_agent_id', TRUE), '')::UUID;
    v_delegating_user_id := NULLIF(current_setting('app.delegating_user_id', TRUE), '')::UUID;
    v_agent_trace_id := NULLIF(current_setting('app.agent_trace_id', TRUE), '')::UUID;

    -- Insert audit row (trigger fn_set_ledger_hash computes the SHA-256 chain hash)
    INSERT INTO core_audit.ledger (
        event_type, actor_id, actor_role, session_id, org_id, facility_id,
        source_channel, table_name, record_id, operation, old_values, new_values,
        acting_agent_id, delegating_user_id, agent_trace_id
    ) VALUES (
        v_event_type, v_actor_id, v_actor_role, v_session_id, v_org_id, v_facility_id,
        v_channel, TG_TABLE_NAME, v_pk_value, TG_OP,        v_old_json, v_new_json,
        v_acting_agent_id, v_delegating_user_id, v_agent_trace_id
    );

    RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. core_ai.agent_identities
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.agent_identities (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id           UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    agent_key             TEXT NOT NULL,
    display_name          TEXT NOT NULL,
    role_domain           TEXT NOT NULL
        CHECK (role_domain IN ('radar_surveillance', 'med_safety_order', 'acuity_loc', 'chart_pairing', 'crm_move_in', 'custom')),
    owner_user_id         UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    allowed_tools         JSONB NOT NULL DEFAULT '[]'::jsonb,
    hard_denied_actions   JSONB NOT NULL DEFAULT '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]'::jsonb,
    certification_tier    SMALLINT NOT NULL DEFAULT 0 CHECK (certification_tier IN (0, 1, 2)),
    is_active             BOOLEAN NOT NULL DEFAULT TRUE,
    kill_switch_reason    TEXT NULL,
    killed_at             TIMESTAMPTZ NULL,
    killed_by_user_id     UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_agent_identities_org_agent_key
    ON core_ai.agent_identities (org_id, agent_key);

CREATE INDEX IF NOT EXISTS ix_agent_identities_org_fac
    ON core_ai.agent_identities (org_id, facility_id);

CREATE INDEX IF NOT EXISTS ix_agent_identities_active
    ON core_ai.agent_identities (org_id, is_active)
    WHERE is_active = TRUE;

ALTER TABLE core_ai.agent_identities ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'agent_identities' AND policyname = 'pol_agent_identities_tenant'
    ) THEN
        CREATE POLICY pol_agent_identities_tenant ON core_ai.agent_identities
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'agent_identities' AND t.tgname = 'trg_audit_agent_identities'
    ) THEN
        CREATE TRIGGER trg_audit_agent_identities
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.agent_identities
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ai.agent_identities IS 'First-class agent identities with org/facility scoping, tool allow-lists, hard-denied actions, autonomy tiers, and kill-switches.';
COMMENT ON COLUMN core_ai.agent_identities.hard_denied_actions IS 'JSONB list of actions always rejected for this agent, defaults to sign_mar/administer_med/finalize_narcotic_count/delete_audit.';
COMMENT ON COLUMN core_ai.agent_identities.certification_tier IS 'Autonomy tier: 0 Observe, 1 Stage Drafts, 2 Auto-Route Low-Risk Ops.';

-- ---------------------------------------------------------------------------
-- 2. core_ai.agent_task_grants
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.agent_task_grants (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id           UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    agent_identity_id     UUID NOT NULL REFERENCES core_ai.agent_identities(id) ON DELETE CASCADE,
    delegating_user_id    UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    task_scope            TEXT NOT NULL,
    allowed_actions       JSONB NOT NULL DEFAULT '[]'::jsonb,
    denied_actions        JSONB NOT NULL DEFAULT '[]'::jsonb,
    max_tier_allowed      SMALLINT NULL,
    expires_at            TIMESTAMPTZ NOT NULL,
    revoked_at            TIMESTAMPTZ NULL,
    revoked_by_user_id    UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_agent_task_grants_org_fac
    ON core_ai.agent_task_grants (org_id, facility_id);

CREATE INDEX IF NOT EXISTS ix_agent_task_grants_agent
    ON core_ai.agent_task_grants (agent_identity_id, revoked_at)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS ix_agent_task_grants_expiry
    ON core_ai.agent_task_grants (expires_at)
    WHERE revoked_at IS NULL;

ALTER TABLE core_ai.agent_task_grants ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'agent_task_grants' AND policyname = 'pol_agent_task_grants_tenant'
    ) THEN
        CREATE POLICY pol_agent_task_grants_tenant ON core_ai.agent_task_grants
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'agent_task_grants' AND t.tgname = 'trg_audit_agent_task_grants'
    ) THEN
        CREATE TRIGGER trg_audit_agent_task_grants
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.agent_task_grants
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. core_ai.agent_skill_certifications
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.agent_skill_certifications (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id               UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    agent_identity_id    UUID NOT NULL REFERENCES core_ai.agent_identities(id) ON DELETE CASCADE,
    skill_key            TEXT NOT NULL,
    certified_tier       SMALLINT NOT NULL CHECK (certified_tier IN (0, 1, 2)),
    graded_runs_count    INTEGER NOT NULL DEFAULT 0,
    pass_rate            NUMERIC(5,4) NULL,
    regression_check_passed BOOLEAN NOT NULL DEFAULT FALSE,
    credential_hash      TEXT NULL,
    issued_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at           TIMESTAMPTZ NULL,
    revoked_at           TIMESTAMPTZ NULL,
    issued_by_user_id    UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE core_ai.agent_skill_certifications
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS ux_agent_skill_certifications_key
    ON core_ai.agent_skill_certifications (org_id, agent_identity_id, skill_key);

CREATE INDEX IF NOT EXISTS ix_agent_skill_certifications_org
    ON core_ai.agent_skill_certifications (org_id, certified_tier);

ALTER TABLE core_ai.agent_skill_certifications ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'agent_skill_certifications' AND policyname = 'pol_agent_skill_certifications_tenant'
    ) THEN
        CREATE POLICY pol_agent_skill_certifications_tenant ON core_ai.agent_skill_certifications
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'agent_skill_certifications' AND t.tgname = 'trg_audit_agent_skill_certifications'
    ) THEN
        CREATE TRIGGER trg_audit_agent_skill_certifications
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.agent_skill_certifications
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. core_ai.agent_runs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.agent_runs (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id             UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id        UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    parent_run_id      UUID NULL REFERENCES core_ai.agent_runs(id) ON DELETE SET NULL,
    agent_identity_id  UUID NOT NULL REFERENCES core_ai.agent_identities(id) ON DELETE CASCADE,
    task_grant_id      UUID NULL REFERENCES core_ai.agent_task_grants(id) ON DELETE SET NULL,
    delegating_user_id UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    workflow_type      TEXT NOT NULL,
    routing_tier       TEXT NOT NULL
        CHECK (routing_tier IN ('deterministic', 'system1', 'system2')),
    complexity_score   NUMERIC(4,3) NULL,
    status             TEXT NOT NULL
        CHECK (status IN ('queued', 'running', 'checkpointed', 'awaiting_human', 'completed', 'failed', 'blocked')),
    input_summary      JSONB NOT NULL DEFAULT '{}'::jsonb,
    output_summary     JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_detail       TEXT NULL,
    started_at         TIMESTAMPTZ NULL,
    completed_at       TIMESTAMPTZ NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_agent_runs_org_fac_status
    ON core_ai.agent_runs (org_id, facility_id, status);

CREATE INDEX IF NOT EXISTS ix_agent_runs_agent
    ON core_ai.agent_runs (agent_identity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_agent_runs_parent
    ON core_ai.agent_runs (parent_run_id)
    WHERE parent_run_id IS NOT NULL;

ALTER TABLE core_ai.agent_runs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'agent_runs' AND policyname = 'pol_agent_runs_tenant'
    ) THEN
        CREATE POLICY pol_agent_runs_tenant ON core_ai.agent_runs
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'agent_runs' AND t.tgname = 'trg_audit_agent_runs'
    ) THEN
        CREATE TRIGGER trg_audit_agent_runs
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.agent_runs
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. core_ai.agent_traces & core_ai.agent_trace_grades
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.agent_traces (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id         UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id    UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    run_id         UUID NOT NULL REFERENCES core_ai.agent_runs(id) ON DELETE CASCADE,
    step_index     INTEGER NOT NULL,
    step_type      TEXT NOT NULL
        CHECK (step_type IN ('observe', 'reason', 'tool_call', 'policy_check', 'stage_draft', 'checkpoint', 'compact')),
    tool_name      TEXT NULL,
    routing_tier   TEXT NULL,
    model_id       TEXT NULL,
    latency_ms     INTEGER NULL,
    input_hash     TEXT NULL,
    output_hash    TEXT NULL,
    step_payload   JSONB NOT NULL DEFAULT '{}'::jsonb,
    validation_passed BOOLEAN NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_agent_traces_run_step
    ON core_ai.agent_traces (run_id, step_index);

CREATE INDEX IF NOT EXISTS ix_agent_traces_org_fac
    ON core_ai.agent_traces (org_id, facility_id);

ALTER TABLE core_ai.agent_traces ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'agent_traces' AND policyname = 'pol_agent_traces_tenant'
    ) THEN
        CREATE POLICY pol_agent_traces_tenant ON core_ai.agent_traces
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'agent_traces' AND t.tgname = 'trg_audit_agent_traces'
    ) THEN
        CREATE TRIGGER trg_audit_agent_traces
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.agent_traces
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS core_ai.agent_trace_grades (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id             UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    run_id             UUID NOT NULL REFERENCES core_ai.agent_runs(id) ON DELETE CASCADE,
    trace_id           UUID NULL REFERENCES core_ai.agent_traces(id) ON DELETE SET NULL,
    grader_type        TEXT NOT NULL
        CHECK (grader_type IN ('automated_validator', 'clinician_staging', 'admin_review')),
    grader_user_id     UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    outcome            TEXT NOT NULL
        CHECK (outcome IN ('approved_as_is', 'approved_with_edits', 'rejected', 'validator_pass', 'validator_fail')),
    score              NUMERIC(4,3) NULL,
    edit_diff_summary  JSONB NOT NULL DEFAULT '{}'::jsonb,
    feedback_note      TEXT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_agent_trace_grades_run
    ON core_ai.agent_trace_grades (run_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_agent_trace_grades_trace
    ON core_ai.agent_trace_grades (trace_id)
    WHERE trace_id IS NOT NULL;

ALTER TABLE core_ai.agent_trace_grades ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'agent_trace_grades' AND policyname = 'pol_agent_trace_grades_tenant'
    ) THEN
        CREATE POLICY pol_agent_trace_grades_tenant ON core_ai.agent_trace_grades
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'agent_trace_grades' AND t.tgname = 'trg_audit_agent_trace_grades'
    ) THEN
        CREATE TRIGGER trg_audit_agent_trace_grades
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.agent_trace_grades
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. core_ai.agent_skills
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.agent_skills (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    agent_key           TEXT NOT NULL,
    skill_key           TEXT NOT NULL,
    version             INTEGER NOT NULL DEFAULT 1,
    status              TEXT NOT NULL
        CHECK (status IN ('draft', 'eval_passed', 'active', 'rolled_back')),
    instructions_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    eval_baseline_score NUMERIC(4,3) NULL,
    eval_candidate_score NUMERIC(4,3) NULL,
    promoted_from_trace_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by_user_id  UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_agent_skills_agent_skill_version
    ON core_ai.agent_skills (org_id, agent_key, skill_key, version);

CREATE INDEX IF NOT EXISTS ix_agent_skills_org_status
    ON core_ai.agent_skills (org_id, status);

ALTER TABLE core_ai.agent_skills ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'agent_skills' AND policyname = 'pol_agent_skills_tenant'
    ) THEN
        CREATE POLICY pol_agent_skills_tenant ON core_ai.agent_skills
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'agent_skills' AND t.tgname = 'trg_audit_agent_skills'
    ) THEN
        CREATE TRIGGER trg_audit_agent_skills
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.agent_skills
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 7. core_ai.workflow_checkpoints & core_ai.context_compactions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.workflow_checkpoints (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id           UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id      UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    run_id           UUID NOT NULL REFERENCES core_ai.agent_runs(id) ON DELETE CASCADE,
    checkpoint_seq   INTEGER NOT NULL,
    step_name        TEXT NOT NULL,
    state_snapshot   JSONB NOT NULL DEFAULT '{}'::jsonb,
    checksum_sha256  TEXT NOT NULL DEFAULT '',
    resume_after_at  TIMESTAMPTZ NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_workflow_checkpoints_run_seq
    ON core_ai.workflow_checkpoints (run_id, checkpoint_seq);

CREATE INDEX IF NOT EXISTS ix_workflow_checkpoints_org_fac
    ON core_ai.workflow_checkpoints (org_id, facility_id);

ALTER TABLE core_ai.workflow_checkpoints ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'workflow_checkpoints' AND policyname = 'pol_workflow_checkpoints_tenant'
    ) THEN
        CREATE POLICY pol_workflow_checkpoints_tenant ON core_ai.workflow_checkpoints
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'workflow_checkpoints' AND t.tgname = 'trg_audit_workflow_checkpoints'
    ) THEN
        CREATE TRIGGER trg_audit_workflow_checkpoints
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.workflow_checkpoints
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS core_ai.context_compactions (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                 UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    run_id                 UUID NOT NULL REFERENCES core_ai.agent_runs(id) ON DELETE CASCADE,
    from_step_index        INTEGER NOT NULL,
    to_step_index          INTEGER NOT NULL,
    original_token_estimate INTEGER NOT NULL DEFAULT 0,
    compacted_token_estimate INTEGER NOT NULL DEFAULT 0,
    compacted_summary      TEXT NOT NULL DEFAULT '',
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_context_compactions_run
    ON core_ai.context_compactions (run_id, from_step_index, to_step_index);

ALTER TABLE core_ai.context_compactions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'context_compactions' AND policyname = 'pol_context_compactions_tenant'
    ) THEN
        CREATE POLICY pol_context_compactions_tenant ON core_ai.context_compactions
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'context_compactions' AND t.tgname = 'trg_audit_context_compactions'
    ) THEN
        CREATE TRIGGER trg_audit_context_compactions
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.context_compactions
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 8. core_ai.clinical_hypotheses (Resident Radar Scientific Discovery Loop)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.clinical_hypotheses (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id             UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id        UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    resident_id        UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE CASCADE,
    run_id             UUID NULL REFERENCES core_ai.agent_runs(id) ON DELETE SET NULL,
    hypothesis_type    TEXT NOT NULL
        CHECK (hypothesis_type IN ('prn_spike', 'refusal_cluster', 'vitals_drift', 'fall_incident_pattern', 'acuity_loc_drift', 'med_safety_conflict')),
    loop_stage         TEXT NOT NULL
        CHECK (loop_stage IN ('framed', 'observed', 'designed', 'experimented', 'analyzed', 'evolved')),
    title              TEXT NOT NULL,
    summary            TEXT NOT NULL,
    confidence_score   NUMERIC(4,3) NULL,
    severity           TEXT NOT NULL
        CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    evidence_refs      JSONB NOT NULL DEFAULT '[]'::jsonb,
    recommended_action TEXT NULL,
    clinician_verdict  TEXT NOT NULL DEFAULT 'pending'
        CHECK (clinician_verdict IN ('pending', 'confirmed', 'dismissed', 'reassessment_staged')),
    verdict_by_user_id UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    verdict_note       TEXT NULL,
    verdict_at         TIMESTAMPTZ NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_clinical_hypotheses_org_fac_resident
    ON core_ai.clinical_hypotheses (org_id, facility_id, resident_id);

CREATE INDEX IF NOT EXISTS ix_clinical_hypotheses_stage_verdict
    ON core_ai.clinical_hypotheses (org_id, loop_stage, clinician_verdict);

CREATE INDEX IF NOT EXISTS ix_clinical_hypotheses_run
    ON core_ai.clinical_hypotheses (run_id)
    WHERE run_id IS NOT NULL;

ALTER TABLE core_ai.clinical_hypotheses ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'clinical_hypotheses' AND policyname = 'pol_clinical_hypotheses_tenant'
    ) THEN
        CREATE POLICY pol_clinical_hypotheses_tenant ON core_ai.clinical_hypotheses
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'clinical_hypotheses' AND t.tgname = 'trg_audit_clinical_hypotheses'
    ) THEN
        CREATE TRIGGER trg_audit_clinical_hypotheses
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.clinical_hypotheses
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 9. core_settings.org_ai_settings — System 1 / System 2 neuro-architected columns
-- ---------------------------------------------------------------------------
ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS system1_provider TEXT NULL;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS system1_model TEXT NULL;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS system2_provider TEXT NULL;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS system2_model TEXT NULL;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS routing_escalation_threshold NUMERIC(4,3) NOT NULL DEFAULT 0.65;

UPDATE core_settings.org_ai_settings
SET routing_escalation_threshold = 0.65
WHERE routing_escalation_threshold IS NULL;

COMMENT ON COLUMN core_settings.org_ai_settings.system1_provider IS 'Neuro-architected System 1 provider (fast deterministic/low-cost single-pass scoring).';
COMMENT ON COLUMN core_settings.org_ai_settings.system1_model IS 'Neuro-architected System 1 model name.';
COMMENT ON COLUMN core_settings.org_ai_settings.system2_provider IS 'Neuro-architected System 2 provider (frontier multi-step reasoning).';
COMMENT ON COLUMN core_settings.org_ai_settings.system2_model IS 'Neuro-architected System 2 model name.';
COMMENT ON COLUMN core_settings.org_ai_settings.routing_escalation_threshold IS 'Complexity score (0.000-1.000) above which the router escalates from System 1 to System 2. Default 0.65.';

-- ---------------------------------------------------------------------------
-- 10. Idempotent seed: 4 built-in agents per org
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_org UUID;
    v_fac UUID;
BEGIN
    FOR v_org IN SELECT id FROM core_org.organizations LOOP
        SELECT id INTO v_fac
        FROM core_org.facilities
        WHERE org_id = v_org
        ORDER BY created_at
        LIMIT 1;

        INSERT INTO core_ai.agent_identities (
            id, org_id, facility_id, agent_key, display_name, role_domain,
            owner_user_id, allowed_tools, hard_denied_actions,
            certification_tier, is_active
        ) VALUES
            (gen_random_uuid(), v_org, v_fac, 'radar-surveillance',
             'Resident Radar Surveillance Agent', 'radar_surveillance', NULL,
             '["vitals.read", "residents.read", "mar.read", "incidents.read", "clinical_hypotheses.write"]'::jsonb,
             '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]'::jsonb,
             0, TRUE),
            (gen_random_uuid(), v_org, v_fac, 'med-safety-order',
             'Medication Safety Order Agent', 'med_safety_order', NULL,
             '["medications.read", "orders.read", "mar.read", "stage_order_draft"]'::jsonb,
             '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]'::jsonb,
             1, TRUE),
            (gen_random_uuid(), v_org, v_fac, 'acuity-loc',
             'Acuity & Location Agent', 'acuity_loc', NULL,
             '["residents.read", "vitals.read", "assessments.read", "stage_acuity_draft"]'::jsonb,
             '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]'::jsonb,
             1, TRUE),
            (gen_random_uuid(), v_org, v_fac, 'chart-pairing',
             'Chart Pairing Agent', 'chart_pairing', NULL,
             '["residents.read", "charts.read", "stage_chart_draft"]'::jsonb,
             '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]'::jsonb,
             1, TRUE)
        ON CONFLICT (org_id, agent_key) DO NOTHING;
    END LOOP;
END $$;

COMMIT;
