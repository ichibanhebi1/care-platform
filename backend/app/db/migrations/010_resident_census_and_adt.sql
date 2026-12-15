-- backend/app/db/migrations/010_resident_census_and_adt.sql
-- Step 8A: Multi-Mode Properties, Units/Beds, Resident Census & Conditional HL7 ADT
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp (001), core_audit (001), core_org (001),
--                 core_tenancy (002), core_auth (002), core_census (new)
-- Run after: 009_shift_roster_and_audit_console.sql

-- =============================================================================
-- SCHEMA: core_census (Resident Census & Conditional HL7 ADT)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_census;

-- -----------------------------------------------------------------------------
-- Extend core_org.facilities with multi-mode property attributes
-- -----------------------------------------------------------------------------
ALTER TABLE core_org.facilities ADD COLUMN IF NOT EXISTS property_type TEXT
    DEFAULT 'assisted_living'
    CHECK (property_type IN (
        'assisted_living', 'memory_care', 'skilled_nursing',
        'ccrc', 'independent_living', 'multifamily', 'residential_portfolio'
    ));
ALTER TABLE core_org.facilities ADD COLUMN IF NOT EXISTS clinical_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE core_org.facilities ADD COLUMN IF NOT EXISTS postal_code TEXT;

-- -----------------------------------------------------------------------------
-- core_census.wings — Wings on clinical campuses / Buildings/Phases on residential
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_census.wings (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id   UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    name          TEXT NOT NULL,
    care_level    TEXT,
    floor_label   TEXT,
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_census_wings_facility_active
    ON core_census.wings (facility_id, is_active);

-- -----------------------------------------------------------------------------
-- core_census.beds — Units/beds within a wing
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_census.beds (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id           UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    wing_id               UUID REFERENCES core_census.wings(id) ON DELETE SET NULL,
    room_number           TEXT NOT NULL,
    bed_label             TEXT,
    unit_type             TEXT NOT NULL DEFAULT 'private',
    monthly_base_rate_cents INTEGER NOT NULL DEFAULT 0,
    status                TEXT NOT NULL DEFAULT 'available'
        CHECK (status IN ('available', 'occupied', 'reserved', 'isolation', 'maintenance')),
    turn_status           TEXT NOT NULL DEFAULT 'ready'
        CHECK (turn_status IN ('ready', 'cleaning', 'maintenance_turn', 'inspection_pending')),
    precautions           TEXT[] NOT NULL DEFAULT '{}',
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_census_beds_facility_status
    ON core_census.beds (facility_id, status);
CREATE INDEX IF NOT EXISTS ix_census_beds_wing
    ON core_census.beds (wing_id);
CREATE INDEX IF NOT EXISTS ix_census_beds_room
    ON core_census.beds (room_number, bed_label);

-- -----------------------------------------------------------------------------
-- core_census.residents — Current residents / tenants
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_census.residents (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id           UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    mrn                   TEXT NOT NULL,
    first_name            TEXT NOT NULL,
    last_name             TEXT NOT NULL,
    preferred_name        TEXT,
    date_of_birth         DATE NOT NULL,
    gender                TEXT,
    code_status           TEXT,
    care_level_tier       TEXT,
    payer_type            TEXT,
    lease_or_residency_type TEXT,
    monthly_rate_cents    INTEGER NOT NULL DEFAULT 0,
    responsible_party     JSONB NOT NULL DEFAULT '{}',
    primary_physician     TEXT,
    pharmacy_name         TEXT,
    allergies             JSONB NOT NULL DEFAULT '{}',
    diagnoses             JSONB NOT NULL DEFAULT '{}',
    diet_consistency      TEXT,
    fall_risk             BOOLEAN NOT NULL DEFAULT FALSE,
    isolation_precaution  BOOLEAN NOT NULL DEFAULT FALSE,
    status                TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'loa', 'discharged')),
    current_bed_id        UUID REFERENCES core_census.beds(id) ON DELETE SET NULL,
    admitted_at           TIMESTAMPTZ,
    discharged_at         TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (facility_id, mrn)
);

CREATE INDEX IF NOT EXISTS ix_census_residents_facility_status
    ON core_census.residents (facility_id, status);
CREATE INDEX IF NOT EXISTS ix_census_residents_mrn
    ON core_census.residents (facility_id, mrn);
CREATE INDEX IF NOT EXISTS ix_census_residents_bed
    ON core_census.residents (current_bed_id);

-- -----------------------------------------------------------------------------
-- core_census.occupancy_events — Move-in / transfer / move-out / LOA / profile
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_census.occupancy_events (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id            UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id       UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    resident_id       UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE RESTRICT,
    event_category    TEXT NOT NULL
        CHECK (event_category IN ('move_in', 'transfer', 'move_out', 'loa_out', 'loa_return', 'profile_update')),
    hl7_adt_trigger   VARCHAR(10) NULL
        CHECK (hl7_adt_trigger IN ('A01', 'A02', 'A03', 'A04', 'A05', 'A08')),
    from_bed_id       UUID REFERENCES core_census.beds(id) ON DELETE SET NULL,
    to_bed_id         UUID REFERENCES core_census.beds(id) ON DELETE SET NULL,
    reason            TEXT,
    disposition       TEXT,
    notes             TEXT,
    performed_by      UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    effective_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_census_occupancy_resident
    ON core_census.occupancy_events (resident_id, effective_at);
CREATE INDEX IF NOT EXISTS ix_census_occupancy_facility
    ON core_census.occupancy_events (facility_id, effective_at);
CREATE INDEX IF NOT EXISTS ix_census_occupancy_hl7
    ON core_census.occupancy_events (hl7_adt_trigger) WHERE hl7_adt_trigger IS NOT NULL;

-- =============================================================================
-- ROW LEVEL SECURITY on core_census tables (FORCE RLS, tenant-scoped)
-- =============================================================================
ALTER TABLE core_census.wings ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_census.wings FORCE ROW LEVEL SECURITY;
ALTER TABLE core_census.beds ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_census.beds FORCE ROW LEVEL SECURITY;
ALTER TABLE core_census.residents ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_census.residents FORCE ROW LEVEL SECURITY;
ALTER TABLE core_census.occupancy_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_census.occupancy_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_census_wings_tenant_read ON core_census.wings;
CREATE POLICY pol_census_wings_tenant_read ON core_census.wings
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna',
            'med_aide', 'caregiver', 'pharmacy_tech', 'maintenance'
        )
    );

DROP POLICY IF EXISTS pol_census_wings_tenant_insert ON core_census.wings;
CREATE POLICY pol_census_wings_tenant_insert ON core_census.wings
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing'
        )
    );

DROP POLICY IF EXISTS pol_census_wings_tenant_update ON core_census.wings;
CREATE POLICY pol_census_wings_tenant_update ON core_census.wings
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing'
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing'
        )
    );

DROP POLICY IF EXISTS pol_census_beds_tenant_read ON core_census.beds;
CREATE POLICY pol_census_beds_tenant_read ON core_census.beds
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna',
            'med_aide', 'caregiver', 'pharmacy_tech', 'maintenance'
        )
    );

DROP POLICY IF EXISTS pol_census_beds_tenant_insert ON core_census.beds;
CREATE POLICY pol_census_beds_tenant_insert ON core_census.beds
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing'
        )
    );

DROP POLICY IF EXISTS pol_census_beds_tenant_update ON core_census.beds;
CREATE POLICY pol_census_beds_tenant_update ON core_census.beds
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'maintenance'
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'maintenance'
        )
    );

DROP POLICY IF EXISTS pol_census_residents_tenant_read ON core_census.residents;
CREATE POLICY pol_census_residents_tenant_read ON core_census.residents
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna',
            'med_aide', 'caregiver', 'pharmacy_tech', 'maintenance'
        )
    );

DROP POLICY IF EXISTS pol_census_residents_tenant_insert ON core_census.residents;
CREATE POLICY pol_census_residents_tenant_insert ON core_census.residents
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing'
        )
    );

DROP POLICY IF EXISTS pol_census_residents_tenant_update ON core_census.residents;
CREATE POLICY pol_census_residents_tenant_update ON core_census.residents
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna',
            'med_aide', 'caregiver', 'pharmacy_tech', 'maintenance'
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna',
            'med_aide', 'caregiver', 'pharmacy_tech', 'maintenance'
        )
    );

DROP POLICY IF EXISTS pol_census_occupancy_tenant_read ON core_census.occupancy_events;
CREATE POLICY pol_census_occupancy_tenant_read ON core_census.occupancy_events
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna',
            'med_aide', 'caregiver', 'pharmacy_tech', 'maintenance'
        )
    );

DROP POLICY IF EXISTS pol_census_occupancy_tenant_insert ON core_census.occupancy_events;
CREATE POLICY pol_census_occupancy_tenant_insert ON core_census.occupancy_events
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna',
            'med_aide', 'caregiver', 'pharmacy_tech', 'maintenance'
        )
    );

-- =============================================================================
-- AUDIT TRIGGERS on core_census tables (hash-chained ledger entries)
-- =============================================================================
DROP TRIGGER IF EXISTS trg_audit_census_wings ON core_census.wings;
CREATE TRIGGER trg_audit_census_wings
AFTER INSERT OR UPDATE OR DELETE ON core_census.wings
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_census_beds ON core_census.beds;
CREATE TRIGGER trg_audit_census_beds
AFTER INSERT OR UPDATE OR DELETE ON core_census.beds
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_census_residents ON core_census.residents;
CREATE TRIGGER trg_audit_census_residents
AFTER INSERT OR UPDATE OR DELETE ON core_census.residents
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_census_occupancy_events ON core_census.occupancy_events;
CREATE TRIGGER trg_audit_census_occupancy_events
AFTER INSERT OR UPDATE OR DELETE ON core_census.occupancy_events
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE (SELECT, INSERT, UPDATE only - NO DELETE)
-- =============================================================================
GRANT USAGE ON SCHEMA core_census TO symphony;

GRANT SELECT, INSERT, UPDATE ON core_census.wings TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_census.beds TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_census.residents TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_census.occupancy_events TO symphony;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_census TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_census GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_census GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- =============================================================================
-- SEED: Willowbrook Community (assisted_living, clinical_enabled=TRUE)
-- =============================================================================
DO $$
DECLARE
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_willow_fac UUID := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID;
    v_wing_maple UUID;
    v_wing_cedar UUID;
    v_bed_id UUID;
    i INTEGER;
BEGIN
    -- Update Willowbrook facility to assisted_living + clinical
    UPDATE core_org.facilities
    SET property_type = 'assisted_living',
        clinical_enabled = TRUE,
        postal_code = '83702',
        updated_at = now()
    WHERE id = v_willow_fac;

    -- Wings: Maple Wing, Cedar Grove
    INSERT INTO core_census.wings (id, org_id, facility_id, name, care_level, floor_label, is_active)
    VALUES (
        '11111111-1111-1111-1111-111111111111'::UUID, v_willow_org, v_willow_fac,
        'Maple Wing', 'assisted_living', '1', TRUE
    )
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
    RETURNING id INTO v_wing_maple;

    IF v_wing_maple IS NULL THEN
        SELECT id INTO v_wing_maple FROM core_census.wings WHERE name = 'Maple Wing' AND facility_id = v_willow_fac;
    END IF;

    INSERT INTO core_census.wings (id, org_id, facility_id, name, care_level, floor_label, is_active)
    VALUES (
        '22222222-2222-2222-2222-222222222222'::UUID, v_willow_org, v_willow_fac,
        'Cedar Grove', 'memory_care', '2', TRUE
    )
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
    RETURNING id INTO v_wing_cedar;

    IF v_wing_cedar IS NULL THEN
        SELECT id INTO v_wing_cedar FROM core_census.wings WHERE name = 'Cedar Grove' AND facility_id = v_willow_fac;
    END IF;

    -- 16 beds across Maple Wing (8) and Cedar Grove (8)
    FOR i IN 1..8 LOOP
        INSERT INTO core_census.beds (id, org_id, facility_id, wing_id, room_number, bed_label,
                                      unit_type, monthly_base_rate_cents, status, turn_status, precautions)
        VALUES (
            gen_random_uuid(), v_willow_org, v_willow_fac, v_wing_maple,
            '10' || i::TEXT, 'A', 'assisted_living', 450000, 'available', 'ready', '{}'
        )
        ON CONFLICT DO NOTHING;
    END LOOP;

    FOR i IN 1..8 LOOP
        INSERT INTO core_census.beds (id, org_id, facility_id, wing_id, room_number, bed_label,
                                      unit_type, monthly_base_rate_cents, status, turn_status, precautions)
        VALUES (
            gen_random_uuid(), v_willow_org, v_willow_fac, v_wing_cedar,
            '20' || i::TEXT, 'B', 'memory_care', 650000, 'available', 'ready', '{}'
        )
        ON CONFLICT DO NOTHING;
    END LOOP;

    -- 8 synthetic residents SYNTH-0001 through SYNTH-0008
    INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name,
        preferred_name, date_of_birth, gender, code_status, care_level_tier, payer_type,
        lease_or_residency_type, monthly_rate_cents, responsible_party, primary_physician,
        pharmacy_name, allergies, diagnoses, diet_consistency, fall_risk,
        isolation_precaution, status, current_bed_id, admitted_at, created_at, updated_at)
    VALUES
        ('33333333-3333-3333-3333-333333333331'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0001',
         'Eleanor', 'Vance', 'Ellie', '1948-03-12', 'F', 'Full Code', 'AL2', 'Private Pay',
         'assisted_living', 450000, '{"name": "Margaret Vance", "relation": "daughter", "phone": "(208) 555-0111"}',
         'Dr. Alan Reed', 'Willowbrook Pharmacy', '{"penicillin": "rash"}', '{"hypertension": true}',
         'regular', TRUE, FALSE, 'active', NULL, now(), now(), now()),
        ('33333333-3333-3333-3333-333333333332'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0002',
         'Robert', 'Chen', 'Bob', '1952-07-22', 'M', 'DNR', 'AL3', 'Medicaid',
         'assisted_living', 520000, '{"name": "Lisa Chen", "relation": "daughter", "phone": "(208) 555-0112"}',
         'Dr. Susan Lee', 'Riverstone Pharmacy', '{}', '{"diabetes": true}', 'no added salt', FALSE, FALSE,
         'active', NULL, now(), now(), now()),
        ('33333333-3333-3333-3333-333333333333'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0003',
         'Maria', 'Rodriguez', NULL, '1945-11-08', 'F', 'Full Code', 'MC1', 'Medicare',
         'memory_care', 650000, '{"name": "Carlos Rodriguez", "relation": "son", "phone": "(208) 555-0113"}',
         'Dr. Elena Vasquez', 'Cedar Pharmacy', '{"sulfa": "hives"}', '{"dementia": true}',
         'mechanical soft', TRUE, FALSE, 'active', NULL, now(), now(), now()),
        ('33333333-3333-3333-3333-333333333334'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0004',
         'James', 'Wilson', 'Jim', '1950-05-19', 'M', 'Full Code', 'AL1', 'Long-Term Care Insurance',
         'assisted_living', 380000, '{}', 'Dr. Michael Torres', 'MediScript', '{}', '{}',
         'regular', FALSE, TRUE, 'active', NULL, now(), now(), now()),
        ('33333333-3333-3333-3333-333333333335'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0005',
         'Patricia', 'Kim', 'Trish', '1949-09-30', 'F', 'DNR', 'AL2', 'Private Pay',
         'assisted_living', 460000, '{"name": "David Kim", "relation": "husband", "phone": "(208) 555-0115"}',
         'Dr. Rachel Green', 'Willowbrook Pharmacy', '{"aspirin": "bruising"}', '{"osteoporosis": true}',
         'regular', TRUE, FALSE, 'active', NULL, now(), now(), now()),
        ('33333333-3333-3333-3333-333333333336'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0006',
         'Thomas', 'Baker', 'Tom', '1947-01-15', 'M', 'Full Code', 'MC2', 'VA Benefits',
         'memory_care', 700000, '{"name": "Susan Baker", "relation": "wife", "phone": "(208) 555-0116"}',
         'Dr. Elena Vasquez', 'Cedar Pharmacy', '{}', '{"alzheimers": true}', 'pureed', TRUE, TRUE,
         'active', NULL, now(), now(), now()),
        ('33333333-3333-3333-3333-333333333337'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0007',
         'Linda', 'Martinez', NULL, '1953-12-03', 'F', 'Full Code', 'AL3', 'Private Pay',
         'assisted_living', 530000, '{}', 'Dr. Michael Torres', 'MediScript', '{"shellfish": "anaphylaxis"}',
         '{"hypothyroidism": true}', 'regular', FALSE, FALSE, 'active', NULL, now(), now(), now()),
        ('33333333-3333-3333-3333-333333333338'::UUID, v_willow_org, v_willow_fac, 'SYNTH-0008',
         'George', 'Foster', 'Geo', '1946-06-27', 'M', 'DNR', 'AL1', 'Medicare',
         'assisted_living', 390000, '{"name": "Anne Foster", "relation": "daughter", "phone": "(208) 555-0118"}',
         'Dr. Alan Reed', 'Riverstone Pharmacy', '{}', '{"copd": true}', 'regular', FALSE, FALSE,
         'active', NULL, now(), now(), now())
    ON CONFLICT (facility_id, mrn) DO UPDATE SET
        first_name = EXCLUDED.first_name,
        last_name = EXCLUDED.last_name,
        updated_at = now();

    -- Seed occupancy move_in events with hl7_adt_trigger='A01' for Willowbrook (clinical_enabled=TRUE)
    INSERT INTO core_census.occupancy_events (id, org_id, facility_id, resident_id,
        event_category, hl7_adt_trigger, from_bed_id, to_bed_id, reason, disposition, notes,
        performed_by, effective_at, created_at)
    SELECT
        gen_random_uuid(), v_willow_org, v_willow_fac, r.id,
        'move_in', 'A01', NULL, NULL, 'Initial admission', 'admitted',
        'Seed move-in event for SYNTH resident', NULL,
        now(), now()
    FROM core_census.residents r
    WHERE r.facility_id = v_willow_fac
    AND r.mrn LIKE 'SYNTH-%'
    ON CONFLICT DO NOTHING;
END $$;

-- =============================================================================
-- SEED: Riverstone Flats (multifamily, clinical_enabled=FALSE)
-- =============================================================================
DO $$
DECLARE
    v_river_org UUID;
    v_river_fac UUID := 'cccccccc-cccc-cccc-cccc-cccccccccccc'::UUID;
    v_wing_building_a UUID;
    v_bed_id UUID;
BEGIN
    -- Organization for Riverstone (may already exist from 004 buildings seed)
    INSERT INTO core_org.organizations (id, name, legal_name, ein, npi, address_line1, city, state, zip_code, phone, email, timezone)
    VALUES (
        'dddddddd-dddd-dddd-dddd-dddddddddddd'::UUID,
        'Riverstone Flats LLC',
        'Riverstone Flats Property Management',
        '98-7654321',
        NULL,
        '456 River View Lane',
        'Boise',
        'ID',
        '83706',
        '(208) 555-0200',
        'mgmt@riverstoneflats.example.com',
        'America/Denver'
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING id INTO v_river_org;

    IF v_river_org IS NULL THEN
        SELECT id INTO v_river_org FROM core_org.organizations WHERE name = 'Riverstone Flats LLC';
    END IF;

    -- Facility
    INSERT INTO core_org.facilities (id, org_id, name, license_number, cms_certification_number,
                                     address_line1, city, state, zip_code, phone, email, timezone,
                                     property_type, clinical_enabled, postal_code)
    VALUES (
        v_river_fac, v_river_org, 'Riverstone Flats', NULL, NULL,
        '456 River View Lane', 'Boise', 'ID', '83706', '(208) 555-0201',
        'mgmt@riverstoneflats.example.com', 'America/Denver',
        'multifamily', FALSE, '83706'
    )
    ON CONFLICT (id) DO UPDATE SET
        property_type = 'multifamily',
        clinical_enabled = FALSE,
        postal_code = '83706',
        updated_at = now();

    -- Wing: Building A
    INSERT INTO core_census.wings (id, org_id, facility_id, name, care_level, floor_label, is_active)
    VALUES (
        '44444444-4444-4444-4444-444444444444'::UUID, v_river_org, v_river_fac,
        'Building A', 'independent_living', '1', TRUE
    )
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
    RETURNING id INTO v_wing_building_a;

    IF v_wing_building_a IS NULL THEN
        SELECT id INTO v_wing_building_a FROM core_census.wings WHERE name = 'Building A' AND facility_id = v_river_fac;
    END IF;

    -- 4 residential apartments (1BR, 2BR)
    INSERT INTO core_census.beds (id, org_id, facility_id, wing_id, room_number, bed_label,
                                  unit_type, monthly_base_rate_cents, status, turn_status, precautions)
    VALUES
        (gen_random_uuid(), v_river_org, v_river_fac, v_wing_building_a, '101', NULL,
         '1BR', 140000, 'available', 'ready', '{}'),
        (gen_random_uuid(), v_river_org, v_river_fac, v_wing_building_a, '102', NULL,
         '2BR', 180000, 'available', 'ready', '{}'),
        (gen_random_uuid(), v_river_org, v_river_fac, v_wing_building_a, '103', NULL,
         '1BR', 145000, 'available', 'ready', '{}'),
        (gen_random_uuid(), v_river_org, v_river_fac, v_wing_building_a, '104', NULL,
         '2BR', 185000, 'available', 'ready', '{}')
    ON CONFLICT DO NOTHING;

    -- 2 residential tenants with move_in event, hl7_adt_trigger=NULL (residential-only)
    INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name,
        preferred_name, date_of_birth, gender, code_status, care_level_tier, payer_type,
        lease_or_residency_type, monthly_rate_cents, responsible_party, primary_physician,
        pharmacy_name, allergies, diagnoses, diet_consistency, fall_risk,
        isolation_precaution, status, current_bed_id, admitted_at, created_at, updated_at)
    VALUES
        ('55555555-5555-5555-5555-555555555551'::UUID, v_river_org, v_river_fac, 'RS-001',
         'Alice', 'Johnson', NULL, '1985-04-10', 'F', NULL, NULL, 'Market Rate',
         'residential_lease', 140000, '{}', NULL, NULL, '{}', '{}',
         'regular', FALSE, FALSE, 'active', NULL, now(), now(), now()),
        ('55555555-5555-5555-5555-555555555552'::UUID, v_river_org, v_river_fac, 'RS-002',
         'Brian', 'Smith', NULL, '1978-11-30', 'M', NULL, NULL, 'Market Rate',
         'residential_lease', 180000, '{}', NULL, NULL, '{}', '{}',
         'regular', FALSE, FALSE, 'active', NULL, now(), now(), now())
    ON CONFLICT (facility_id, mrn) DO UPDATE SET
        first_name = EXCLUDED.first_name,
        last_name = EXCLUDED.last_name,
        updated_at = now();

    -- Seed move_in events with hl7_adt_trigger=NULL for Riverstone (residential-only)
    INSERT INTO core_census.occupancy_events (id, org_id, facility_id, resident_id,
        event_category, hl7_adt_trigger, from_bed_id, to_bed_id, reason, disposition, notes,
        performed_by, effective_at, created_at)
    SELECT
        gen_random_uuid(), v_river_org, v_river_fac, r.id,
        'move_in', NULL, NULL, NULL, 'Residential lease inception', 'leased in',
        'Seed move-in event for Riverstone tenant', NULL,
        now(), now()
    FROM core_census.residents r
    WHERE r.facility_id = v_river_fac
    AND r.mrn LIKE 'RS-%'
    ON CONFLICT DO NOTHING;
END $$;

-- =============================================================================
-- SEED: Property Manager user for Riverstone Flats
-- =============================================================================
DO $$
BEGIN
    INSERT INTO core_auth.users (id, org_id, email, password_hash, pin_hash, full_name, phone, is_active, mfa_enabled)
    VALUES (
        '66666666-6666-6666-6666-666666666666'::UUID,
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID,
        'pm@riverstone.test',
        '$argon2id$v=19$m=65536,t=3,p=4$zozTB2hjhmzeOe/Josqn0Q$YhqQomYv4ohtkPnMtDiHcGN5QsDRtJh9DaqcswbvAnw',
        '$argon2id$v=19$m=65536,t=3,p=4$fpkZPSFA1qL7lXrQ6+I+CA$avWdT5xcl9Qr6M45P1aa0EMdp1fS8Vyw9djga3Ga0FY',
        'Property Manager',
        '(208) 555-0202',
        TRUE, FALSE
    )
    ON CONFLICT (email) DO UPDATE SET
        password_hash = EXCLUDED.password_hash,
        pin_hash = EXCLUDED.pin_hash,
        is_active = EXCLUDED.is_active,
        full_name = EXCLUDED.full_name;

    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by, is_active)
    VALUES (
        '66666666-6666-6666-6666-666666666666'::UUID,
        'cccccccc-cccc-cccc-cccc-cccccccccccc'::UUID,
        'facility_admin',
        'a1111111-2222-3333-4444-555555555555'::UUID,
        TRUE
    )
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;
END $$;
