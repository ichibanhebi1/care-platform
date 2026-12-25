-- 057_ops_tickets.sql
-- Symphony (care-platform) — Persistent unified operations tickets/cases.
--
-- Replaces the frontend-only universal + Ticket flow with one backend-backed
-- table shared by Property (work orders), Pharmacy, and Platform Support cases.
--
-- Idempotent and additive: no existing tables/columns/policies are modified.
-- Tenant isolation is enforced by RLS (org_id = core_tenancy.current_tenant_id()
-- with the standard super_admin/platform_super_admin bypass), and every row
-- change is audited by core_audit.fn_audit_row_change().

BEGIN;

CREATE SCHEMA IF NOT EXISTS core_ops;

CREATE TABLE IF NOT EXISTS core_ops.tickets (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_code          TEXT NOT NULL UNIQUE,
    org_id               UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id          UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    target_module        TEXT NOT NULL
        CHECK (target_module IN ('property', 'pharmacy', 'platform_support')),
    title                TEXT NOT NULL,
    description          TEXT NOT NULL DEFAULT '',
    priority             TEXT NOT NULL DEFAULT 'Priority'
        CHECK (priority IN ('Routine', 'Priority', 'Urgent')),
    status               TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'in_progress', 'resolved')),
    linked_entity_type   TEXT NULL,
    linked_entity_id     TEXT NULL,
    created_by           UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_by_name      TEXT NOT NULL DEFAULT '',
    assigned_to          UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_ops_tickets_org_module_status
    ON core_ops.tickets (org_id, target_module, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_ops_tickets_org_facility
    ON core_ops.tickets (org_id, facility_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_ops_tickets_assigned
    ON core_ops.tickets (assigned_to, updated_at DESC)
    WHERE assigned_to IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_ops_tickets_code
    ON core_ops.tickets (ticket_code);

ALTER TABLE core_ops.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_ops.tickets FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ops' AND tablename = 'tickets'
          AND policyname = 'pol_tickets_tenant'
    ) THEN
        CREATE POLICY pol_tickets_tenant ON core_ops.tickets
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
        WHERE n.nspname = 'core_ops' AND c.relname = 'tickets'
          AND t.tgname = 'trg_audit_core_ops_tickets'
    ) THEN
        CREATE TRIGGER trg_audit_core_ops_tickets
            AFTER INSERT OR UPDATE OR DELETE ON core_ops.tickets
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_ops.tickets IS 'Unified persistent operations tickets/cases for Property work orders, Pharmacy requests, and Platform Support cases.';
COMMENT ON COLUMN core_ops.tickets.ticket_code IS 'Human-readable ticket code (TKT-XXXXXXXX).';
COMMENT ON COLUMN core_ops.tickets.facility_id IS 'NULL for platform/org-level cases; set for facility-scoped work orders and pharmacy tickets.';
COMMENT ON COLUMN core_ops.tickets.target_module IS 'property | pharmacy | platform_support';
COMMENT ON COLUMN core_ops.tickets.status IS 'open | in_progress | resolved';
COMMENT ON COLUMN core_ops.tickets.linked_entity_type IS 'Optional linked entity kind (resident, medication, room, organization, facility, etc.).';
COMMENT ON COLUMN core_ops.tickets.linked_entity_id IS 'Optional opaque linked entity identifier.';

GRANT USAGE ON SCHEMA core_ops TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_ops.tickets TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_ops GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;

SELECT 'Migration 057 applied: persistent core_ops.tickets' AS status;

COMMIT;
