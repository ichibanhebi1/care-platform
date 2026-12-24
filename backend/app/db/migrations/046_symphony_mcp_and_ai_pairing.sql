-- backend/app/db/migrations/046_symphony_mcp_and_ai_pairing.sql
-- Symphony (care-platform) — Track 2.6: Stateless Symphony MCP Server (2026-07-28)
--          + Shared-Canvas AI Pairing (Migration 046 of 045–046)
--
-- Idempotent: safe to re-run. Purely additive — zero changes to 001–045 tables,
-- columns, RLS policies, or triggers; existing writes stay 100% backward-compatible.
--
-- 1. core_ai.mcp_client_registrations   (CIMD — Client ID Metadata Documents,
--                                         replacing deprecated DCR)
-- 2. core_ai.mcp_access_tokens          (OAuth 2.1 + RFC 8707 resource-bound ledger)
-- 3. core_ai.mcp_tool_invocations       (Immutable MCP runtime provenance ledger)
-- 4. core_ai.pairing_sessions           (Pillar 8 — Shared-Canvas AI Pairing)
-- 5. core_ai.pairing_events             (Turn-by-turn handoff & diff audit trail)
--
-- Every table: strict org_id / facility_id scoping, indexes, RLS policies, and
-- core_audit.fn_audit_row_change() triggers (dual provenance via app.acting_agent_id
-- / app.delegating_user_id / app.agent_trace_id GUCs).

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. core_ai.mcp_client_registrations (CIMD)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.mcp_client_registrations (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                 UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id            UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    client_id_url          TEXT NOT NULL,                          -- HTTPS metadata document URL (CIMD)
    client_name            TEXT NULL,
    metadata_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
    bound_agent_identity_id UUID NULL REFERENCES core_ai.agent_identities(id) ON DELETE CASCADE,
    allowed_scopes         JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_active              BOOLEAN NOT NULL DEFAULT TRUE,
    verified_at            TIMESTAMPTZ NULL,
    created_by_user_id     UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_mcp_client_registrations_org_url
    ON core_ai.mcp_client_registrations (org_id, client_id_url);

CREATE INDEX IF NOT EXISTS ix_mcp_client_registrations_org_fac
    ON core_ai.mcp_client_registrations (org_id, facility_id);

CREATE INDEX IF NOT EXISTS ix_mcp_client_registrations_agent
    ON core_ai.mcp_client_registrations (bound_agent_identity_id)
    WHERE bound_agent_identity_id IS NOT NULL;

ALTER TABLE core_ai.mcp_client_registrations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'mcp_client_registrations'
          AND policyname = 'pol_mcp_client_registrations_tenant'
    ) THEN
        CREATE POLICY pol_mcp_client_registrations_tenant ON core_ai.mcp_client_registrations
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'mcp_client_registrations'
          AND t.tgname = 'trg_audit_mcp_client_registrations'
    ) THEN
        CREATE TRIGGER trg_audit_mcp_client_registrations
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.mcp_client_registrations
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ai.mcp_client_registrations IS 'CIMD (Client ID Metadata Document) registrations for MCP OAuth 2.1 clients, replacing deprecated DCR. Bound to an agent identity and scoped to org/facility.';
COMMENT ON COLUMN core_ai.mcp_client_registrations.client_id_url IS 'HTTPS URL of the OAuth 2.1 client metadata document (RFC 9728 / CIMD). localhost allowed only in dev.';
COMMENT ON COLUMN core_ai.mcp_client_registrations.facility_id IS 'NULL for corp/platform-scoped registrations.';

-- ---------------------------------------------------------------------------
-- 2. core_ai.mcp_access_tokens (OAuth 2.1 + RFC 8707 Resource-Bound Token Ledger)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.mcp_access_tokens (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                 UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id            UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    client_registration_id UUID NOT NULL REFERENCES core_ai.mcp_client_registrations(id) ON DELETE CASCADE,
    agent_identity_id      UUID NOT NULL REFERENCES core_ai.agent_identities(id) ON DELETE CASCADE,
    delegating_user_id     UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    task_grant_id          UUID NULL REFERENCES core_ai.agent_task_grants(id) ON DELETE SET NULL,
    token_jti_hash         TEXT NOT NULL UNIQUE,                   -- SHA-256(jti) only, never raw token
    issuer                 TEXT NOT NULL,                          -- RFC 9207 issuer validation
    resource_indicator     TEXT NOT NULL,                          -- RFC 8707 target resource URL (aud)
    granted_scopes         JSONB NOT NULL,                         -- Granted scope subset
    expires_at             TIMESTAMPTZ NOT NULL,
    revoked_at             TIMESTAMPTZ NULL,
    revoked_by_user_id     UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    last_used_at           TIMESTAMPTZ NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_mcp_access_tokens_org_fac
    ON core_ai.mcp_access_tokens (org_id, facility_id);

CREATE INDEX IF NOT EXISTS ix_mcp_access_tokens_agent
    ON core_ai.mcp_access_tokens (agent_identity_id, revoked_at)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS ix_mcp_access_tokens_jti
    ON core_ai.mcp_access_tokens (token_jti_hash);

CREATE INDEX IF NOT EXISTS ix_mcp_access_tokens_expiry
    ON core_ai.mcp_access_tokens (expires_at)
    WHERE revoked_at IS NULL;

ALTER TABLE core_ai.mcp_access_tokens ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'mcp_access_tokens'
          AND policyname = 'pol_mcp_access_tokens_tenant'
    ) THEN
        CREATE POLICY pol_mcp_access_tokens_tenant ON core_ai.mcp_access_tokens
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'mcp_access_tokens'
          AND t.tgname = 'trg_audit_mcp_access_tokens'
    ) THEN
        CREATE TRIGGER trg_audit_mcp_access_tokens
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.mcp_access_tokens
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ai.mcp_access_tokens IS 'Stateless MCP access-token ledger: JWTs are never stored raw — only SHA-256(jti) is persisted. Bound to iss (RFC 9207), aud/resource (RFC 8707), agent identity, delegating user, org, and facility.';
COMMENT ON COLUMN core_ai.mcp_access_tokens.token_jti_hash IS 'SHA-256 hash of the JWT jti claim. Raw access tokens are never persisted.';
COMMENT ON COLUMN core_ai.mcp_access_tokens.resource_indicator IS 'RFC 8707 resource indicator = the Symphony MCP resource URL (also the JWT aud).';

-- ---------------------------------------------------------------------------
-- 3. core_ai.mcp_tool_invocations (Immutable MCP Runtime Provenance Ledger)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.mcp_tool_invocations (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                 UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id            UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    run_id                 UUID NULL REFERENCES core_ai.agent_runs(id) ON DELETE SET NULL,
    agent_identity_id      UUID NULL REFERENCES core_ai.agent_identities(id) ON DELETE SET NULL,
    delegating_user_id     UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    client_id_url          TEXT NULL,
    protocol_version       TEXT NULL,
    rpc_method             TEXT NULL,
    tool_name              TEXT NULL,
    required_scope         TEXT NULL,
    decision               TEXT NOT NULL
        CHECK (decision IN (
            'allowed', 'denied_auth', 'denied_scope', 'denied_kill_switch',
            'denied_hard_block', 'denied_tenant', 'error'
        )),
    request_hash           TEXT NULL,
    response_hash          TEXT NULL,
    latency_ms             INTEGER NULL,
    error_detail           TEXT NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_mcp_tool_invocations_org_fac
    ON core_ai.mcp_tool_invocations (org_id, facility_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_mcp_tool_invocations_agent
    ON core_ai.mcp_tool_invocations (agent_identity_id, created_at DESC)
    WHERE agent_identity_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_mcp_tool_invocations_decision
    ON core_ai.mcp_tool_invocations (org_id, decision)
    WHERE decision <> 'allowed';

CREATE INDEX IF NOT EXISTS ix_mcp_tool_invocations_run
    ON core_ai.mcp_tool_invocations (run_id)
    WHERE run_id IS NOT NULL;

ALTER TABLE core_ai.mcp_tool_invocations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'mcp_tool_invocations'
          AND policyname = 'pol_mcp_tool_invocations_tenant'
    ) THEN
        CREATE POLICY pol_mcp_tool_invocations_tenant ON core_ai.mcp_tool_invocations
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'mcp_tool_invocations'
          AND t.tgname = 'trg_audit_mcp_tool_invocations'
    ) THEN
        CREATE TRIGGER trg_audit_mcp_tool_invocations
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.mcp_tool_invocations
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ai.mcp_tool_invocations IS 'Immutable ledger of every MCP tool invocation: decision, scope, latency, and hashes of request/response for repudiation-proof provenance.';
COMMENT ON COLUMN core_ai.mcp_tool_invocations.decision IS 'allowed | denied_auth | denied_scope | denied_kill_switch | denied_hard_block | denied_tenant | error';

-- ---------------------------------------------------------------------------
-- 4. core_ai.pairing_sessions (Pillar 8 — Shared-Canvas AI Pairing)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.pairing_sessions (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                 UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id            UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    resident_id            UUID NULL REFERENCES core_census.residents(id) ON DELETE SET NULL,
    entity_type            TEXT NOT NULL
        CHECK (entity_type IN (
            'manual_order', 'resident_chart', 'assessment', 'care_plan', 'crm_move_in'
        )),
    entity_id              UUID NULL,
    human_user_id          UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    agent_identity_id      UUID NOT NULL REFERENCES core_ai.agent_identities(id) ON DELETE CASCADE,
    status                 TEXT NOT NULL
        CHECK (status IN (
            'active', 'human_editing', 'agent_drafting', 'awaiting_human_review',
            'committed', 'abandoned'
        ))
        DEFAULT 'active',
    active_turn            TEXT NOT NULL CHECK (active_turn IN ('human', 'agent')) DEFAULT 'human',
    canvas_state           JSONB NOT NULL DEFAULT '{}'::jsonb,
    field_attributions     JSONB NOT NULL DEFAULT '{}'::jsonb,
    pending_agent_diff     JSONB NOT NULL DEFAULT '{}'::jsonb,
    staging_queue_id       UUID NULL REFERENCES core_ai.staging_queue(id) ON DELETE SET NULL,
    version                INTEGER NOT NULL DEFAULT 1,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    committed_at           TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS ix_pairing_sessions_org_fac
    ON core_ai.pairing_sessions (org_id, facility_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS ix_pairing_sessions_human
    ON core_ai.pairing_sessions (human_user_id, updated_at DESC)
    WHERE human_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_pairing_sessions_agent
    ON core_ai.pairing_sessions (agent_identity_id, updated_at DESC)
    WHERE agent_identity_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_pairing_sessions_entity
    ON core_ai.pairing_sessions (org_id, entity_type, entity_id)
    WHERE entity_id IS NOT NULL;

ALTER TABLE core_ai.pairing_sessions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'pairing_sessions'
          AND policyname = 'pol_pairing_sessions_tenant'
    ) THEN
        CREATE POLICY pol_pairing_sessions_tenant ON core_ai.pairing_sessions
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'pairing_sessions'
          AND t.tgname = 'trg_audit_pairing_sessions'
    ) THEN
        CREATE TRIGGER trg_audit_pairing_sessions
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.pairing_sessions
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ai.pairing_sessions IS 'Shared-canvas AI pairing sessions: a human and the chart-pairing agent co-edit one live record with turn-based handoff and optimistic concurrency.';
COMMENT ON COLUMN core_ai.pairing_sessions.pending_agent_diff IS 'Structured field proposals from the agent; applied to canvas_state only via explicit human accept/edit/reject.';
COMMENT ON COLUMN core_ai.pairing_sessions.field_attributions IS 'Map of canvas field -> author_type (human|agent) for conflict-free merge semantics.';

-- ---------------------------------------------------------------------------
-- 5. core_ai.pairing_events (Turn-by-Turn Handoff & Diff Audit Trail)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_ai.pairing_events (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                 UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id            UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    session_id             UUID NOT NULL REFERENCES core_ai.pairing_sessions(id) ON DELETE CASCADE,
    actor_type             TEXT NOT NULL CHECK (actor_type IN ('human', 'agent')),
    actor_id               UUID NOT NULL,
    event_type             TEXT NOT NULL
        CHECK (event_type IN (
            'session_started', 'human_edit', 'handoff_to_agent', 'agent_proposal',
            'field_accepted', 'field_rejected', 'handoff_to_human', 'committed'
        )),
    changed_fields         JSONB NOT NULL DEFAULT '[]'::jsonb,
    diff_payload           JSONB NOT NULL DEFAULT '{}'::jsonb,
    trace_id               UUID NULL REFERENCES core_ai.agent_traces(id) ON DELETE SET NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_pairing_events_session
    ON core_ai.pairing_events (session_id, created_at);

CREATE INDEX IF NOT EXISTS ix_pairing_events_org_fac
    ON core_ai.pairing_events (org_id, facility_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_pairing_events_trace
    ON core_ai.pairing_events (trace_id)
    WHERE trace_id IS NOT NULL;

ALTER TABLE core_ai.pairing_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai' AND tablename = 'pairing_events'
          AND policyname = 'pol_pairing_events_tenant'
    ) THEN
        CREATE POLICY pol_pairing_events_tenant ON core_ai.pairing_events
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
        WHERE n.nspname = 'core_ai' AND c.relname = 'pairing_events'
          AND t.tgname = 'trg_audit_pairing_events'
    ) THEN
        CREATE TRIGGER trg_audit_pairing_events
            AFTER INSERT OR UPDATE OR DELETE ON core_ai.pairing_events
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ai.pairing_events IS 'Turn-by-turn handoff and diff audit trail for shared-canvas pairing sessions.';

COMMIT;
