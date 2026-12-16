-- backend/app/db/migrations/012_sox_gate_org_type_and_identifiers.sql
-- Step 8F-A: org_type, Auto-Generated Org & Resident Account Numbers,
-- Auto-Generated Resident/Tenant IDs, Opt-In SOX Access Gate,
-- and Flexible Up-to-6-Month Support Access Windows — Migration 012
-- PostgreSQL 16 | Requires: migrations 001-011 applied first

-- =============================================================================
-- Organization Type, Account Numbers & Opt-In SOX Gate on core_org.organizations
-- =============================================================================

-- Sequence for org account numbers (SYM-10001, SYM-10002, ...)
CREATE SEQUENCE IF NOT EXISTS core_org.org_account_number_seq START WITH 10001;

ALTER TABLE core_org.organizations
    ADD COLUMN IF NOT EXISTS org_type VARCHAR(32) NOT NULL DEFAULT 'senior_living'
        CHECK (org_type IN ('senior_living', 'property_management', 'ltc_pharmacy'));

ALTER TABLE core_org.organizations
    ADD COLUMN IF NOT EXISTS account_number VARCHAR(32) UNIQUE
        DEFAULT ('SYM-' || nextval('core_org.org_account_number_seq')::text);

ALTER TABLE core_org.organizations
    ADD COLUMN IF NOT EXISTS sox_access_gate_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE core_org.organizations
    ADD COLUMN IF NOT EXISTS sox_max_grant_days INT NOT NULL DEFAULT 180
        CHECK (sox_max_grant_days BETWEEN 1 AND 180);

-- Backfill existing organizations
DO $$
DECLARE
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_riverstone_org UUID := 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::UUID;
BEGIN
    -- Willowbrook Senior Living Corp: senior_living, SOX gate off
    UPDATE core_org.organizations
    SET org_type = 'senior_living',
        sox_access_gate_enabled = FALSE,
        account_number = COALESCE(account_number, 'SYM-' || nextval('core_org.org_account_number_seq')::text)
    WHERE id = v_willow_org;

    -- Riverstone Residential Group: property_management, SOX gate off
    UPDATE core_org.organizations
    SET org_type = 'property_management',
        sox_access_gate_enabled = FALSE,
        account_number = COALESCE(account_number, 'SYM-' || nextval('core_org.org_account_number_seq')::text)
    WHERE id = v_riverstone_org;

    -- Backfill any remaining organizations missing account_number
    UPDATE core_org.organizations
    SET account_number = 'SYM-' || nextval('core_org.org_account_number_seq')::text
    WHERE account_number IS NULL;
END $$;

-- Enforce NOT NULL on account_number once backfilled
ALTER TABLE core_org.organizations ALTER COLUMN account_number SET NOT NULL;

-- =============================================================================
-- Auto-Generated Resident/Tenant IDs & Billing Account Numbers on core_census.residents
-- =============================================================================

-- Sequences for resident MRN and account numbers
CREATE SEQUENCE IF NOT EXISTS core_census.resident_mrn_seq START WITH 10001;
CREATE SEQUENCE IF NOT EXISTS core_census.resident_account_seq START WITH 100001;

-- Add account_number column
ALTER TABLE core_census.residents
    ADD COLUMN IF NOT EXISTS account_number VARCHAR(32);

-- Backfill account_number for existing residents
UPDATE core_census.residents
SET account_number = 'ACCT-' || nextval('core_census.resident_account_seq')::text
WHERE account_number IS NULL;

-- Add unique index on (org_id, account_number)
CREATE UNIQUE INDEX IF NOT EXISTS uq_residents_org_account_number
    ON core_census.residents (org_id, account_number);

-- Set default for account_number
ALTER TABLE core_org.organizations ALTER COLUMN account_number SET DEFAULT ('SYM-' || nextval('core_org.org_account_number_seq')::text);
ALTER TABLE core_census.residents ALTER COLUMN account_number SET DEFAULT ('ACCT-' || nextval('core_census.resident_account_seq')::text);

-- Backfill any resident missing mrn with 'RES-' or 'TEN-' prefix
-- First allow NULL on mrn column for the backfill
ALTER TABLE core_census.residents ALTER COLUMN mrn DROP NOT NULL;

DO $$
DECLARE
    rec RECORD;
BEGIN
    FOR rec IN
        SELECT r.id AS resident_id, r.mrn, f.clinical_enabled
        FROM core_census.residents r
        JOIN core_org.facilities f ON r.facility_id = f.id
        WHERE r.mrn IS NULL
    LOOP
        IF rec.clinical_enabled THEN
            UPDATE core_census.residents
            SET mrn = 'RES-' || nextval('core_census.resident_mrn_seq')::text
            WHERE id = rec.resident_id;
        ELSE
            UPDATE core_census.residents
            SET mrn = 'TEN-' || nextval('core_census.resident_mrn_seq')::text
            WHERE id = rec.resident_id;
        END IF;
    END LOOP;
END $$;

-- =============================================================================
-- AUDIT TRIGGERS on updated tables
-- =============================================================================

DROP TRIGGER IF EXISTS trg_audit_organizations_org_type ON core_org.organizations;
CREATE TRIGGER trg_audit_organizations_org_type
AFTER INSERT OR UPDATE OF org_type, account_number, sox_access_gate_enabled, sox_max_grant_days
ON core_org.organizations
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_residents_account_number ON core_census.residents;
CREATE TRIGGER trg_audit_residents_account_number
AFTER INSERT OR UPDATE OF mrn, account_number
ON core_census.residents
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE
-- =============================================================================

GRANT USAGE, SELECT ON SEQUENCE core_org.org_account_number_seq TO symphony;
GRANT USAGE, SELECT ON SEQUENCE core_census.resident_mrn_seq TO symphony;
GRANT USAGE, SELECT ON SEQUENCE core_census.resident_account_seq TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_org GRANT USAGE, SELECT ON SEQUENCES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_census GRANT USAGE, SELECT ON SEQUENCES TO symphony;
