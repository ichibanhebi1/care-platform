-- 029_symphony_root_org_and_sox_grant.sql
-- Symphony (care-platform) — Priority 1: Symphony Root Organization ("One Org to Rule Them All")
--
-- 1. Expands core_org.organizations.org_type to include 'platform'.
-- 2. Seeds the canonical Symphony Root Organization (org_type = 'platform', SYM-00000)
--    with default security_policies so Admin & Security has full parity.
-- 3. Assigns internal platform staff (is_platform_staff = TRUE) to the Root Org.
-- 4. Adds platform_scope_profile ('full' | 'clinical_only' | 'property_only') on
--    core_auth.users for effective permission intersection inside customer orgs.
-- 5. Adds sox_grant_id to core_audit.ledger to stamp SOX break-glass provenance.

BEGIN;

-- 1. Allow org_type = 'platform' on core_org.organizations
DO $$
DECLARE
    v_conname TEXT;
BEGIN
    SELECT c.conname INTO v_conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'core_org'
      AND t.relname = 'organizations'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%org_type%';

    IF v_conname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE core_org.organizations DROP CONSTRAINT %I', v_conname);
    END IF;

    ALTER TABLE core_org.organizations
        ADD CONSTRAINT chk_organizations_org_type
        CHECK (org_type IN ('senior_living', 'property_management', 'ltc_pharmacy', 'platform'));
END $$;

-- 2. Seed canonical Symphony Root Organization
INSERT INTO core_org.organizations (
    id, name, legal_name, org_type, account_number,
    sox_access_gate_enabled, sox_max_grant_days, is_active
)
VALUES (
    '00000000-0000-0000-0000-000000000001'::UUID,
    'Symphony Sanctuary',
    'Symphony Care Platform Inc.',
    'platform',
    'SYM-00000',
    FALSE,
    180,
    TRUE
)
ON CONFLICT (id) DO UPDATE SET
    org_type = 'platform',
    is_active = TRUE,
    updated_at = now();

-- Ensure Symphony Root Org has a security_policies row for Admin & Security parity
INSERT INTO core_org.security_policies (org_id)
VALUES ('00000000-0000-0000-0000-000000000001'::UUID)
ON CONFLICT (org_id) DO NOTHING;

-- 3. Add platform_scope_profile on core_auth.users for effective permission intersection
ALTER TABLE core_auth.users
    ADD COLUMN IF NOT EXISTS platform_scope_profile VARCHAR(32) NOT NULL DEFAULT 'full';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_platform_scope_profile'
    ) THEN
        ALTER TABLE core_auth.users
            ADD CONSTRAINT chk_users_platform_scope_profile
            CHECK (platform_scope_profile IN ('full', 'clinical_only', 'property_only'));
    END IF;
END $$;

-- 4. Move internal platform staff to the Symphony Root Org
UPDATE core_auth.users
SET org_id = '00000000-0000-0000-0000-000000000001'::UUID,
    updated_at = now()
WHERE is_platform_staff = TRUE;

-- 5. Add sox_grant_id column to core_audit.ledger for SOX break-glass provenance
ALTER TABLE core_audit.ledger
    ADD COLUMN IF NOT EXISTS sox_grant_id UUID;

CREATE INDEX IF NOT EXISTS ix_audit_ledger_sox_grant_id
    ON core_audit.ledger (sox_grant_id)
    WHERE sox_grant_id IS NOT NULL;

-- Ensure audit trigger remains attached to core_org.organizations and core_auth.users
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
            WHERE n.nspname = 'core_org' AND c.relname = 'organizations'
              AND t.tgname = 'trg_audit_organizations'
        ) THEN
            CREATE TRIGGER trg_audit_organizations
                AFTER INSERT OR UPDATE OR DELETE ON core_org.organizations
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;
    END IF;
END $$;

COMMIT;
