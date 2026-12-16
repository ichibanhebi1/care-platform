-- backend/app/db/migrations/011_platform_hierarchy_and_geo_security.sql
-- Step 8D-A: Enterprise Multi-Org Hierarchy, Peter Admin, SOX Support Access Requests,
-- Configurable Password Expiration/Complexity Policies, Per-User Geo-Security,
-- and Shift/Occupancy Fixes — Migration 011
-- PostgreSQL 16 | Requires: migrations 001-010 applied first

-- =============================================================================
-- SCHEMA: core_platform (Platform staff, SOX support access, org hierarchy)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_platform;

-- -----------------------------------------------------------------------------
-- core_platform.user_facility_assignments — Many-to-many property assignments
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_platform.user_facility_assignments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    org_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    role_override   VARCHAR(64) NULL,
    is_primary      BOOLEAN NOT NULL DEFAULT FALSE,
    assigned_by     UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_user_facility_assignment UNIQUE (user_id, facility_id)
);

CREATE INDEX IF NOT EXISTS ix_user_facility_assignments_user
    ON core_platform.user_facility_assignments (user_id);
CREATE INDEX IF NOT EXISTS ix_user_facility_assignments_facility
    ON core_platform.user_facility_assignments (facility_id);

-- -----------------------------------------------------------------------------
-- core_platform.platform_staff_scopes — Which customer corps a Symphony employee can support
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_platform.platform_staff_scopes (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_user_id UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    target_org_id UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    granted_by    UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_platform_staff_scope UNIQUE (platform_user_id, target_org_id)
);

CREATE INDEX IF NOT EXISTS ix_platform_staff_scopes_user
    ON core_platform.platform_staff_scopes (platform_user_id);
CREATE INDEX IF NOT EXISTS ix_platform_staff_scopes_org
    ON core_platform.platform_staff_scopes (target_org_id);

-- -----------------------------------------------------------------------------
-- core_platform.support_access_requests — SOX/HIPAA time-bound access approvals
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_platform.support_access_requests (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_user_id UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    target_org_id   UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    reason          TEXT NOT NULL,
    duration_hours  INTEGER NOT NULL DEFAULT 8 CHECK (duration_hours > 0 AND duration_hours <= 4320),
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'revoked')),
    reviewed_by     UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    reviewed_at     TIMESTAMPTZ NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_support_access_requests_platform_user
    ON core_platform.support_access_requests (platform_user_id, status);
CREATE INDEX IF NOT EXISTS ix_support_access_requests_target_org
    ON core_platform.support_access_requests (target_org_id, status);
CREATE INDEX IF NOT EXISTS ix_support_access_requests_expires
    ON core_platform.support_access_requests (expires_at);

-- -----------------------------------------------------------------------------
-- core_org.security_policies — Configurable org-level security policies
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_org.security_policies (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                      UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    min_password_length         INTEGER NOT NULL DEFAULT 10,
    require_uppercase           BOOLEAN NOT NULL DEFAULT TRUE,
    require_lowercase           BOOLEAN NOT NULL DEFAULT TRUE,
    require_number              BOOLEAN NOT NULL DEFAULT TRUE,
    require_special             BOOLEAN NOT NULL DEFAULT TRUE,
    password_max_age_days       INTEGER NOT NULL DEFAULT 90,
    password_history_count      INTEGER NOT NULL DEFAULT 5,
    session_idle_timeout_minutes INTEGER NOT NULL DEFAULT 15,
    mfa_required                BOOLEAN NOT NULL DEFAULT FALSE,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_security_policies_org UNIQUE (org_id)
);

CREATE INDEX IF NOT EXISTS ix_security_policies_org
    ON core_org.security_policies (org_id);

-- -----------------------------------------------------------------------------
-- ROW LEVEL SECURITY on new tables (FORCE RLS, tenant-scoped)
-- -----------------------------------------------------------------------------
ALTER TABLE core_platform.user_facility_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.user_facility_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE core_platform.platform_staff_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.platform_staff_scopes FORCE ROW LEVEL SECURITY;
ALTER TABLE core_platform.support_access_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_platform.support_access_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE core_org.security_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_org.security_policies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_user_facility_assignments_tenant ON core_platform.user_facility_assignments;
CREATE POLICY pol_user_facility_assignments_tenant ON core_platform.user_facility_assignments
    FOR ALL
    USING (
        org_id = core_tenancy.current_tenant_id()
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'platform_super_admin')
            OR user_id = core_tenancy.current_user_id()
        )
    )
    WITH CHECK (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'platform_super_admin')
    );

DROP POLICY IF EXISTS pol_platform_staff_scopes_tenant ON core_platform.platform_staff_scopes;
CREATE POLICY pol_platform_staff_scopes_tenant ON core_platform.platform_staff_scopes
    FOR ALL
    USING (
        core_tenancy.has_role('super_admin')
        OR core_tenancy.has_role('platform_super_admin')
        OR platform_user_id = core_tenancy.current_user_id()
    )
    WITH CHECK (
        core_tenancy.has_role('super_admin')
        OR core_tenancy.has_role('platform_super_admin')
    );

DROP POLICY IF EXISTS pol_support_access_requests_tenant ON core_platform.support_access_requests;
CREATE POLICY pol_support_access_requests_tenant ON core_platform.support_access_requests
    FOR ALL
    USING (
        core_tenancy.has_role('super_admin')
        OR core_tenancy.has_role('platform_super_admin')
        OR target_org_id = core_tenancy.current_tenant_id()
    )
    WITH CHECK (
        core_tenancy.has_role('super_admin')
        OR core_tenancy.has_role('platform_super_admin')
        OR target_org_id = core_tenancy.current_tenant_id()
    );

DROP POLICY IF EXISTS pol_security_policies_tenant ON core_org.security_policies;
CREATE POLICY pol_security_policies_tenant ON core_org.security_policies
    FOR ALL
    USING (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'platform_super_admin')
    )
    WITH CHECK (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'platform_super_admin')
    );

-- -----------------------------------------------------------------------------
-- GRANT PERMISSIONS TO SYMPHONY ROLE
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA core_platform TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_platform.user_facility_assignments TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_platform.platform_staff_scopes TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_platform.support_access_requests TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_org.security_policies TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_platform TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_org TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_platform GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_platform GRANT USAGE, SELECT ON SEQUENCES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_org GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;

-- Add platform_super_admin to role_key enum if missing
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_enum WHERE enumlabel = 'platform_super_admin' AND enumtypid = 'core_auth.role_key'::regtype) THEN
        ALTER TYPE core_auth.role_key ADD VALUE 'platform_super_admin';
    END IF;
END $$;
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS is_platform_staff BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS platform_role VARCHAR(32) NULL
    CHECK (platform_role IN ('platform_super_admin', 'platform_impl', 'platform_support'));
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS password_expires_at TIMESTAMPTZ NULL;
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS password_history JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS force_password_change BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS geo_restriction_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS geo_enforcement_mode VARCHAR(16) NOT NULL DEFAULT 'enforce'
    CHECK (geo_enforcement_mode IN ('enforce', 'audit_only'));
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS geo_allowed_countries TEXT[] NOT NULL DEFAULT ARRAY['US']::text[];
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS geo_allowed_states TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS geo_allowed_cidrs TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS geo_allow_private_lan BOOLEAN NOT NULL DEFAULT TRUE;

-- =============================================================================
-- Step 1: Split Riverstone Flats into its own organization (Riverstone Residential Group)
-- =============================================================================
DO $$
DECLARE
    v_riverstone_new_org UUID := 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::UUID;
    v_riverstone_fac UUID := 'cccccccc-cccc-cccc-cccc-cccccccccccc'::UUID;
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_riverstone_old_org UUID := 'dddddddd-dddd-dddd-dddd-dddddddddddd'::UUID;
    v_peter_admin UUID := '77777777-7777-7777-7777-777777777777'::UUID;
    v_corp_willow UUID := '88888888-8888-8888-8888-888888888888'::UUID;
BEGIN
    -- Create Riverstone Residential Group organization
    INSERT INTO core_org.organizations (id, name, legal_name, ein, npi, address_line1, city, state, zip_code, phone, email, timezone)
    VALUES (
        v_riverstone_new_org,
        'Riverstone Residential Group',
        'Riverstone Residential Group, LLC',
        '98-7654322',
        NULL,
        '456 River View Lane',
        'Boise',
        'ID',
        '83706',
        '(208) 555-0200',
        'mgmt@riverstone-residential.example.com',
        'America/Denver'
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING id INTO v_riverstone_new_org;

    IF v_riverstone_new_org IS NULL THEN
        SELECT id INTO v_riverstone_new_org FROM core_org.organizations WHERE name = 'Riverstone Residential Group';
    END IF;

    -- Move Riverstone Flats facility to new org
    UPDATE core_org.facilities
    SET org_id = v_riverstone_new_org,
        updated_at = now()
    WHERE id = v_riverstone_fac;

    -- Update census tables (wings, beds, residents, occupancy_events) to new org_id
    UPDATE core_census.wings SET org_id = v_riverstone_new_org WHERE facility_id = v_riverstone_fac;
    UPDATE core_census.beds SET org_id = v_riverstone_new_org WHERE facility_id = v_riverstone_fac;
    UPDATE core_census.residents SET org_id = v_riverstone_new_org WHERE facility_id = v_riverstone_fac;
    UPDATE core_census.occupancy_events SET org_id = v_riverstone_new_org WHERE facility_id = v_riverstone_fac;

    -- Move pm@riverstone.test user to new org and make org_admin + facility_admin
    UPDATE core_auth.users
    SET org_id = v_riverstone_new_org,
        updated_at = now()
    WHERE email = 'pm@riverstone.test';

    -- Mark old Riverstone Flats LLC org as inactive (keep for audit reference)
    UPDATE core_org.organizations
    SET is_active = FALSE,
        updated_at = now()
    WHERE id = v_riverstone_old_org;

    -- Seed Peter Admin (platform_super_admin)
    INSERT INTO core_auth.users (id, org_id, email, password_hash, pin_hash, full_name, phone, is_active, mfa_enabled,
                                 is_platform_staff, platform_role, geo_restriction_enabled, geo_allow_private_lan)
    VALUES (
        v_peter_admin,
        v_riverstone_new_org,
        'peter@symphony.io',
        '$argon2id$v=19$m=65536,t=3,p=4$abcdefghijklmnopqrstuvwxyz$ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
        '$argon2id$v=19$m=65536,t=3,p=4$0123456789abcdefghijklmnopqrstuvwxyz$ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
        'Peter Admin',
        '(208) 555-0100',
        TRUE, FALSE,
        TRUE, 'platform_super_admin', FALSE, TRUE
    )
    ON CONFLICT (email) DO UPDATE SET
        password_hash = EXCLUDED.password_hash,
        pin_hash = EXCLUDED.pin_hash,
        full_name = EXCLUDED.full_name,
        is_active = EXCLUDED.is_active,
        is_platform_staff = EXCLUDED.is_platform_staff,
        platform_role = EXCLUDED.platform_role,
        geo_restriction_enabled = EXCLUDED.geo_restriction_enabled,
        geo_allow_private_lan = EXCLUDED.geo_allow_private_lan,
        updated_at = now();

    -- Seed corp@willowbrook.test (org_admin at Willowbrook)
    INSERT INTO core_auth.users (id, org_id, email, password_hash, pin_hash, full_name, phone, is_active, mfa_enabled)
    VALUES (
        v_corp_willow,
        v_willow_org,
        'corp@willowbrook.test',
        '$argon2id$v=19$m=65536,t=3,p=4$zzzzzzzzzzzzzzzzzzzzzzzzzz$ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ',
        '$argon2id$v=19$m=65536,t=3,p=4$00000000000000000000000000000000$00000000000000000000000000000000',
        'Willowbrook Corporate Admin',
        '(208) 555-0300',
        TRUE, FALSE
    )
    ON CONFLICT (email) DO UPDATE SET
        password_hash = EXCLUDED.password_hash,
        pin_hash = EXCLUDED.pin_hash,
        full_name = EXCLUDED.full_name,
        is_active = EXCLUDED.is_active,
        updated_at = now();

END $$;

-- =============================================================================
-- Step 2: Backfill user_facility_assignments for all existing users
-- =============================================================================
DO $$
DECLARE
    v_don UUID := 'a1111111-2222-3333-4444-555555555555'::UUID;
    v_pm UUID := '66666666-6666-6666-6666-666666666666'::UUID;
    v_rn UUID := 'c3333333-4444-5555-6666-777777777777'::UUID;
    v_rph UUID := 'b2222222-3333-4444-5555-666666666666'::UUID;
    v_admin_willow UUID := '00000000-0000-0000-0000-000000000001'::UUID;
    v_corp_willow UUID := '88888888-8888-8888-8888-888888888888'::UUID;
    v_peter UUID := '77777777-7777-7777-7777-777777777777'::UUID;
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_willow_fac UUID := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID;
    v_riverstone_org UUID := 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::UUID;
    v_riverstone_fac UUID := 'cccccccc-cccc-cccc-cccc-cccccccccccc'::UUID;
BEGIN
    -- Don at Willowbrook
    INSERT INTO core_platform.user_facility_assignments (user_id, org_id, facility_id, role_override, is_primary, assigned_by)
    VALUES (v_don, v_willow_org, v_willow_fac, 'director_nursing', TRUE, v_admin_willow)
    ON CONFLICT (user_id, facility_id) DO UPDATE SET org_id = EXCLUDED.org_id, role_override = EXCLUDED.role_override;

    -- PM at Riverstone
    INSERT INTO core_platform.user_facility_assignments (user_id, org_id, facility_id, role_override, is_primary, assigned_by)
    VALUES (v_pm, v_riverstone_org, v_riverstone_fac, 'facility_admin', TRUE, v_peter)
    ON CONFLICT (user_id, facility_id) DO UPDATE SET org_id = EXCLUDED.org_id, role_override = EXCLUDED.role_override;

    -- RN at Willowbrook
    INSERT INTO core_platform.user_facility_assignments (user_id, org_id, facility_id, role_override, is_primary, assigned_by)
    VALUES (v_rn, v_willow_org, v_willow_fac, 'rn', TRUE, v_admin_willow)
    ON CONFLICT (user_id, facility_id) DO UPDATE SET org_id = EXCLUDED.org_id, role_override = EXCLUDED.role_override;

    -- RPh at Willowbrook
    INSERT INTO core_platform.user_facility_assignments (user_id, org_id, facility_id, role_override, is_primary, assigned_by)
    VALUES (v_rph, v_willow_org, v_willow_fac, 'rph', TRUE, v_admin_willow)
    ON CONFLICT (user_id, facility_id) DO UPDATE SET org_id = EXCLUDED.org_id, role_override = EXCLUDED.role_override;

    -- Admin at Willowbrook
    INSERT INTO core_platform.user_facility_assignments (user_id, org_id, facility_id, role_override, is_primary, assigned_by)
    VALUES (v_admin_willow, v_willow_org, v_willow_fac, 'org_admin', TRUE, v_admin_willow)
    ON CONFLICT (user_id, facility_id) DO UPDATE SET org_id = EXCLUDED.org_id, role_override = EXCLUDED.role_override;

    -- Corp at Willowbrook
    INSERT INTO core_platform.user_facility_assignments (user_id, org_id, facility_id, role_override, is_primary, assigned_by)
    VALUES (v_corp_willow, v_willow_org, v_willow_fac, 'org_admin', TRUE, v_admin_willow)
    ON CONFLICT (user_id, facility_id) DO UPDATE SET org_id = EXCLUDED.org_id, role_override = EXCLUDED.role_override;

    -- Peter Admin has no facility (platform staff), scope to Riverstone Residential Group and Willowbrook
    INSERT INTO core_platform.platform_staff_scopes (platform_user_id, target_org_id, granted_by)
    VALUES (v_peter, v_riverstone_org, v_peter)
    ON CONFLICT (platform_user_id, target_org_id) DO NOTHING;

    INSERT INTO core_platform.platform_staff_scopes (platform_user_id, target_org_id, granted_by)
    VALUES (v_peter, v_willow_org, v_peter)
    ON CONFLICT (platform_user_id, target_org_id) DO NOTHING;

    -- Peter Admin facility role at Willowbrook (for login)
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by, is_active)
    VALUES (
        v_peter, v_willow_fac, 'org_admin', v_admin_willow, TRUE
    )
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    INSERT INTO core_platform.user_facility_assignments (user_id, org_id, facility_id, role_override, is_primary, assigned_by)
    VALUES (v_peter, v_willow_org, v_willow_fac, 'org_admin', TRUE, v_admin_willow)
    ON CONFLICT (user_id, facility_id) DO UPDATE SET org_id = EXCLUDED.org_id, role_override = EXCLUDED.role_override;
END $$;

-- =============================================================================
-- Step 3: Archive orphaned test properties (Hotel Transylvania, My Home, Archive Test Property x2)
-- =============================================================================
UPDATE core_org.facilities
SET is_active = FALSE,
    updated_at = now()
WHERE name IN ('Hotel Transylvania', 'My Home', 'Archive Test Property');

-- =============================================================================
-- Step 4: Seed default security policies for both orgs
-- =============================================================================
DO $$
DECLARE
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_riverstone_org UUID := 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::UUID;
BEGIN
    INSERT INTO core_org.security_policies (org_id, min_password_length, require_uppercase, require_lowercase,
                                            require_number, require_special, password_max_age_days,
                                            password_history_count, session_idle_timeout_minutes, mfa_required)
    VALUES (v_willow_org, 10, TRUE, TRUE, TRUE, TRUE, 90, 5, 15, FALSE)
    ON CONFLICT (org_id) DO UPDATE SET
        min_password_length = EXCLUDED.min_password_length,
        require_uppercase = EXCLUDED.require_uppercase,
        require_lowercase = EXCLUDED.require_lowercase,
        require_number = EXCLUDED.require_number,
        require_special = EXCLUDED.require_special,
        password_max_age_days = EXCLUDED.password_max_age_days,
        password_history_count = EXCLUDED.password_history_count,
        session_idle_timeout_minutes = EXCLUDED.session_idle_timeout_minutes,
        mfa_required = EXCLUDED.mfa_required,
        updated_at = now();

    INSERT INTO core_org.security_policies (org_id, min_password_length, require_uppercase, require_lowercase,
                                            require_number, require_special, password_max_age_days,
                                            password_history_count, session_idle_timeout_minutes, mfa_required)
    VALUES (v_riverstone_org, 10, TRUE, TRUE, TRUE, TRUE, 90, 5, 15, FALSE)
    ON CONFLICT (org_id) DO UPDATE SET
        min_password_length = EXCLUDED.min_password_length,
        require_uppercase = EXCLUDED.require_uppercase,
        require_lowercase = EXCLUDED.require_lowercase,
        require_number = EXCLUDED.require_number,
        require_special = EXCLUDED.require_special,
        password_max_age_days = EXCLUDED.password_max_age_days,
        password_history_count = EXCLUDED.password_history_count,
        session_idle_timeout_minutes = EXCLUDED.session_idle_timeout_minutes,
        mfa_required = EXCLUDED.mfa_required,
        updated_at = now();
END $$;

-- =============================================================================
-- AUDIT TRIGGERS on new core_platform tables
-- =============================================================================
DROP TRIGGER IF EXISTS trg_audit_user_facility_assignments ON core_platform.user_facility_assignments;
CREATE TRIGGER trg_audit_user_facility_assignments
AFTER INSERT OR UPDATE OR DELETE ON core_platform.user_facility_assignments
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_platform_staff_scopes ON core_platform.platform_staff_scopes;
CREATE TRIGGER trg_audit_platform_staff_scopes
AFTER INSERT OR UPDATE OR DELETE ON core_platform.platform_staff_scopes
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_support_access_requests ON core_platform.support_access_requests;
CREATE TRIGGER trg_audit_support_access_requests
AFTER INSERT OR UPDATE OR DELETE ON core_platform.support_access_requests
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_security_policies ON core_org.security_policies;
CREATE TRIGGER trg_audit_security_policies
AFTER INSERT OR UPDATE OR DELETE ON core_org.security_policies
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
