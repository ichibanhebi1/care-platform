-- backend/app/db/migrations/009_shift_roster_and_audit_console.sql
-- Live Auth, Lock-Screen Active Shift Roster & Audit Ledger Verification Console
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp (001), core_audit (001), core_org (001),
--                 core_tenancy (002), core_auth (002)
-- Run after: 008_diversion_analytics.sql

-- =============================================================================
-- SCHEMA: core_auth (Active Shift Sessions)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_auth;

-- -----------------------------------------------------------------------------
-- active_shift_sessions: Live roster of staff currently checked into a facility
-- Used by the lock-screen console to show who is on shift, by staff category.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_auth.active_shift_sessions (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id           UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    user_id               UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    active_role           TEXT NOT NULL,
    staff_category        TEXT NOT NULL,
    shift_label           TEXT NOT NULL DEFAULT 'Day Shift',
    station_zone          TEXT,
    checked_in_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_activity_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_at             TIMESTAMPTZ,
    expires_at            TIMESTAMPTZ NOT NULL,
    is_active             BOOLEAN NOT NULL DEFAULT TRUE,

    CONSTRAINT chk_active_shift_sessions_staff_category
        CHECK (staff_category IN ('clinical', 'maintenance', 'administrative')),
    CONSTRAINT chk_active_shift_sessions_expires_after_checkin
        CHECK (expires_at > checked_in_at)
);

-- Composite indexes for fast lock-screen roster lookups
CREATE INDEX IF NOT EXISTS ix_active_shift_sessions_facility_active_category
    ON core_auth.active_shift_sessions (facility_id, is_active, staff_category);
CREATE INDEX IF NOT EXISTS ix_active_shift_sessions_user_active
    ON core_auth.active_shift_sessions (user_id, is_active);
CREATE INDEX IF NOT EXISTS ix_active_shift_sessions_facility_active
    ON core_auth.active_shift_sessions (facility_id, is_active);

-- =============================================================================
-- FORCE ROW LEVEL SECURITY on core_auth.active_shift_sessions
-- =============================================================================
ALTER TABLE core_auth.active_shift_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_auth.active_shift_sessions FORCE ROW LEVEL SECURITY;

-- =============================================================================
-- RLS POLICIES: core_auth.active_shift_sessions
-- =============================================================================
-- Facility-scoped read: active staff can see who is on shift at their facility (excluding family)
DROP POLICY IF EXISTS pol_active_shift_sessions_tenant_read ON core_auth.active_shift_sessions;
CREATE POLICY pol_active_shift_sessions_tenant_read ON core_auth.active_shift_sessions
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
            OR core_tenancy.has_any_role('rn', 'lpn', 'np', 'pa')
            OR core_tenancy.has_any_role('md', 'do', 'rph', 'cna')
            OR core_tenancy.has_any_role('med_aide', 'caregiver', 'pharmacy_tech', 'maintenance')
        )
    );

-- Staff can check themselves in (INSERT) at their own facility (active staff role check excluding family + self or admin)
DROP POLICY IF EXISTS pol_active_shift_sessions_tenant_insert ON core_auth.active_shift_sessions;
CREATE POLICY pol_active_shift_sessions_tenant_insert ON core_auth.active_shift_sessions
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
            OR core_tenancy.has_any_role('rn', 'lpn', 'np', 'pa')
            OR core_tenancy.has_any_role('md', 'do', 'rph', 'cna')
            OR core_tenancy.has_any_role('med_aide', 'caregiver', 'pharmacy_tech', 'maintenance')
        )
        AND (
            user_id = core_tenancy.current_user_id()
            OR core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
        )
    );

-- Staff can update their own active session (check-out, lock, activity)
DROP POLICY IF EXISTS pol_active_shift_sessions_tenant_update ON core_auth.active_shift_sessions;
CREATE POLICY pol_active_shift_sessions_tenant_update ON core_auth.active_shift_sessions
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
            OR core_tenancy.has_any_role('rn', 'lpn', 'np', 'pa')
            OR core_tenancy.has_any_role('md', 'do', 'rph', 'cna')
            OR core_tenancy.has_any_role('med_aide', 'caregiver', 'pharmacy_tech', 'maintenance')
        )
        AND (
            user_id = core_tenancy.current_user_id()
            OR core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
        )
        AND is_active = TRUE
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
            OR core_tenancy.has_any_role('rn', 'lpn', 'np', 'pa')
            OR core_tenancy.has_any_role('md', 'do', 'rph', 'cna')
            OR core_tenancy.has_any_role('med_aide', 'caregiver', 'pharmacy_tech', 'maintenance')
        )
        AND (
            user_id = core_tenancy.current_user_id()
            OR core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
        )
    );

-- =============================================================================
-- RLS POLICIES: core_audit.ledger (read-only, append-only preserved)
-- =============================================================================
-- Enable RLS on the ledger (append-only enforced by trg_prevent_ledger_mutation from 001)
ALTER TABLE core_audit.ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_audit.ledger FORCE ROW LEVEL SECURITY;

-- Audit console readers can view ledger entries for their tenant.
DROP POLICY IF EXISTS pol_ledger_tenant_isolation ON core_audit.ledger;
DROP POLICY IF EXISTS pol_core_audit_ledger_tenant_read ON core_audit.ledger;
CREATE POLICY pol_core_audit_ledger_tenant_read ON core_audit.ledger
    FOR SELECT
    USING (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role(
            'director_nursing', 'rph', 'facility_admin', 'org_admin', 'super_admin'
        )
    );

-- Ledger INSERT policy for tenant writing
DROP POLICY IF EXISTS pol_core_audit_ledger_tenant_insert ON core_audit.ledger;
CREATE POLICY pol_core_audit_ledger_tenant_insert ON core_audit.ledger
    FOR INSERT
    WITH CHECK (org_id = core_tenancy.current_tenant_id());

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE (SELECT, INSERT, UPDATE only - NO DELETE)
-- =============================================================================
GRANT USAGE ON SCHEMA core_auth TO symphony;

GRANT SELECT, INSERT, UPDATE ON core_auth.active_shift_sessions TO symphony;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_auth TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_auth GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_auth GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- ============================================================================
-- Persist live DDL fixes applied to symphony-dev-db so a fresh build matches.
-- Idempotent: safe to re-run on databases where these already exist.
-- ============================================================================
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS pin_hash TEXT;
ALTER TABLE core_auth.user_facility_roles ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE core_auth.user_facility_roles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE core_auth.sessions ALTER COLUMN token_hash TYPE text USING token_hash::text;
ALTER TABLE core_auth.sessions ALTER COLUMN token_hash DROP NOT NULL;

-- ============================================================================
-- AUDIT TRIGGER on core_auth.active_shift_sessions
-- ============================================================================
DROP TRIGGER IF EXISTS trg_audit_active_shift_sessions ON core_auth.active_shift_sessions;
CREATE TRIGGER trg_audit_active_shift_sessions
AFTER INSERT OR UPDATE OR DELETE ON core_auth.active_shift_sessions
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

