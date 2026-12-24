-- 033_corp_fac_ids_and_pharmacy_resident_links.sql
-- Symphony (care-platform) — Enterprise Multi-Tenant Hierarchy (CORP ID -> FAC ID)
-- & FAC-Scoped + Resident-Scoped Many-to-Many Pharmacy Access
--
-- 1. Adds unique human-readable corp_code (CORP-10001+, SYM-00000 for Symphony Sanctuary)
--    on core_org.organizations and allows both 'pharmacy' and 'ltc_pharmacy' org types.
-- 2. Adds unique human-readable fac_code (FAC-10001+) on core_org.facilities.
-- 3. Creates core_org.pharmacy_facility_links (Pharmacy <-> FAC ID binding, never CORP ID).
-- 4. Creates core_census.resident_pharmacy_links (Many-to-Many Resident <-> Pharmacy).
-- 5. Attaches core_audit.fn_audit_row_change() triggers to all new tables per AGENTS.md §4.

BEGIN;

-- 1. Expand org_type check constraint to allow both 'pharmacy' and 'ltc_pharmacy'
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
        CHECK (org_type IN ('senior_living', 'property_management', 'ltc_pharmacy', 'pharmacy', 'platform'));
END $$;

-- 2. CORP ID sequence & corp_code column on core_org.organizations
CREATE SEQUENCE IF NOT EXISTS core_org.corp_code_seq START WITH 10001 INCREMENT BY 1;

ALTER TABLE core_org.organizations
    ADD COLUMN IF NOT EXISTS corp_code TEXT;

-- Keep Symphony Sanctuary permanently as SYM-00000
UPDATE core_org.organizations
SET corp_code = 'SYM-00000'
WHERE (id = '00000000-0000-0000-0000-000000000001'::UUID OR org_type = 'platform')
  AND (corp_code IS NULL OR corp_code <> 'SYM-00000');

-- Deterministically backfill existing customer orgs with CORP-10001, CORP-10002, ...
DO $$
DECLARE
    rec RECORD;
BEGIN
    FOR rec IN
        SELECT id
        FROM core_org.organizations
        WHERE corp_code IS NULL
        ORDER BY created_at ASC, id ASC
    LOOP
        UPDATE core_org.organizations
        SET corp_code = 'CORP-' || nextval('core_org.corp_code_seq')
        WHERE id = rec.id;
    END LOOP;
END $$;

ALTER TABLE core_org.organizations
    ALTER COLUMN corp_code SET DEFAULT ('CORP-' || nextval('core_org.corp_code_seq'));

ALTER TABLE core_org.organizations
    ALTER COLUMN corp_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_organizations_corp_code
    ON core_org.organizations (corp_code);

-- 3. FAC ID sequence & fac_code column on core_org.facilities
CREATE SEQUENCE IF NOT EXISTS core_org.fac_code_seq START WITH 10001 INCREMENT BY 1;

ALTER TABLE core_org.facilities
    ADD COLUMN IF NOT EXISTS fac_code TEXT;

DO $$
DECLARE
    rec RECORD;
BEGIN
    FOR rec IN
        SELECT id
        FROM core_org.facilities
        WHERE fac_code IS NULL
        ORDER BY created_at ASC, id ASC
    LOOP
        UPDATE core_org.facilities
        SET fac_code = 'FAC-' || nextval('core_org.fac_code_seq')
        WHERE id = rec.id;
    END LOOP;
END $$;

ALTER TABLE core_org.facilities
    ALTER COLUMN fac_code SET DEFAULT ('FAC-' || nextval('core_org.fac_code_seq'));

ALTER TABLE core_org.facilities
    ALTER COLUMN fac_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_facilities_fac_code
    ON core_org.facilities (fac_code);

-- 4. Pharmacy <-> Facility (FAC ID) Binding (Never CORP ID)
CREATE TABLE IF NOT EXISTS core_org.pharmacy_facility_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pharmacy_org_id UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    pharmacy_source_code TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    linked_by UUID REFERENCES core_auth.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_pharmacy_facility_link UNIQUE (pharmacy_org_id, facility_id)
);

CREATE INDEX IF NOT EXISTS ix_pharmacy_facility_links_pharmacy
    ON core_org.pharmacy_facility_links (pharmacy_org_id)
    WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS ix_pharmacy_facility_links_facility
    ON core_org.pharmacy_facility_links (facility_id)
    WHERE is_active = TRUE;

-- 5. Many-to-Many Resident <-> Pharmacy Assignment
CREATE TABLE IF NOT EXISTS core_census.resident_pharmacy_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    resident_id UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE RESTRICT,
    pharmacy_org_id UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    assignment_source VARCHAR(32) NOT NULL DEFAULT 'manual',
    assigned_by UUID REFERENCES core_auth.users(id),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_resident_pharmacy_assignment_source
        CHECK (assignment_source IN ('manual', 'auto_order_match')),
    CONSTRAINT uq_resident_pharmacy_link UNIQUE (resident_id, pharmacy_org_id)
);

CREATE INDEX IF NOT EXISTS ix_resident_pharmacy_links_pharmacy_fac
    ON core_census.resident_pharmacy_links (pharmacy_org_id, facility_id)
    WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS ix_resident_pharmacy_links_resident
    ON core_census.resident_pharmacy_links (resident_id)
    WHERE is_active = TRUE;

-- 6. MANDATORY Audit Triggers (AGENTS.md §4)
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
            WHERE n.nspname = 'core_org' AND c.relname = 'pharmacy_facility_links'
              AND t.tgname = 'trg_audit_pharmacy_facility_links'
        ) THEN
            CREATE TRIGGER trg_audit_pharmacy_facility_links
                AFTER INSERT OR UPDATE OR DELETE ON core_org.pharmacy_facility_links
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_census' AND c.relname = 'resident_pharmacy_links'
              AND t.tgname = 'trg_audit_resident_pharmacy_links'
        ) THEN
            CREATE TRIGGER trg_audit_resident_pharmacy_links
                AFTER INSERT OR UPDATE OR DELETE ON core_census.resident_pharmacy_links
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;
    END IF;
END $$;

COMMIT;
