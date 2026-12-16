-- backend/app/db/migrations/014_emar_orders_and_receive_meds.sql
-- Step 10A: eMAR Pass, Receive Meds HL7 Intake Queue, Deterministic PID-3 Resident Linking,
-- and Manual/Sliding-Scale Order Entry — Migration 014
-- PostgreSQL 16 | Requires: migrations 001-013 applied first

-- =============================================================================
-- SCHEMA: core_emar (Electronic Medication Administration Record)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_emar;

-- -----------------------------------------------------------------------------
-- core_emar.pharmacy_resident_links — Deterministic PID-3 resident cross-reference
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.pharmacy_resident_links (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    pharmacy_source     VARCHAR(80) NOT NULL,           -- e.g., 'FrameworkLTC'
    external_patient_id VARCHAR(80) NOT NULL,           -- HL7 PID-3
    resident_id         UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE CASCADE,
    linked_by           UUID NOT NULL REFERENCES core_auth.users(id),
    linked_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (facility_id, pharmacy_source, external_patient_id)
);

CREATE INDEX IF NOT EXISTS ix_pharmacy_resident_links_facility
    ON core_emar.pharmacy_resident_links (facility_id);
CREATE INDEX IF NOT EXISTS ix_pharmacy_resident_links_external
    ON core_emar.pharmacy_resident_links (pharmacy_source, external_patient_id);

-- -----------------------------------------------------------------------------
-- core_emar.inbound_pharmacy_orders — HL7 intake queue (OMP^O09, RDE^O11, etc.)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.inbound_pharmacy_orders (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    pharmacy_source     VARCHAR(80) NOT NULL,
    hl7_message_type    VARCHAR(24) NOT NULL,           -- e.g., 'OMP^O09', 'RDE^O11'
    external_order_id   VARCHAR(80) NOT NULL,
    external_patient_id VARCHAR(80) NOT NULL,           -- HL7 PID-3
    patient_name_raw    VARCHAR(160) NOT NULL,
    resident_id         UUID NULL REFERENCES core_census.residents(id) ON DELETE SET NULL,
    medication_name     VARCHAR(200) NOT NULL,
    ndc                 VARCHAR(20) NULL,               -- preserves 10-, 11-, 12-digit NDCs with leading zeros
    strength            VARCHAR(80) NOT NULL,
    dosage              VARCHAR(80) NOT NULL,
    route               VARCHAR(40) NOT NULL,
    frequency           VARCHAR(80) NOT NULL,
    raw_sig             TEXT NOT NULL,
    structured_schedules JSONB DEFAULT '[]'::jsonb,
    sliding_scale       JSONB NULL,
    is_controlled       BOOLEAN NOT NULL DEFAULT FALSE,
    dea_schedule        VARCHAR(8) NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'unmatched'
        CHECK (status IN ('unmatched', 'pending_review', 'accepted', 'rejected')),
    raw_hl7_payload     TEXT NULL,
    reviewed_by         UUID NULL REFERENCES core_auth.users(id),
    reviewed_at         TIMESTAMPTZ NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_inbound_pharmacy_orders_facility
    ON core_emar.inbound_pharmacy_orders (facility_id);
CREATE INDEX IF NOT EXISTS ix_inbound_pharmacy_orders_status
    ON core_emar.inbound_pharmacy_orders (status);
CREATE INDEX IF NOT EXISTS ix_inbound_pharmacy_orders_external
    ON core_emar.inbound_pharmacy_orders (pharmacy_source, external_order_id);
CREATE INDEX IF NOT EXISTS ix_inbound_pharmacy_orders_patient
    ON core_emar.inbound_pharmacy_orders (pharmacy_source, external_patient_id);

-- -----------------------------------------------------------------------------
-- core_emar.medication_orders — Active MAR orders (HL7, manual, or OCR-sourced)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.medication_orders (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    resident_id         UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE CASCADE,
    inbound_order_id    UUID NULL REFERENCES core_emar.inbound_pharmacy_orders(id) ON DELETE SET NULL,
    order_source        VARCHAR(24) NOT NULL            -- 'pharmacy_hl7', 'manual_entry', 'lyric_ocr'
        CHECK (order_source IN ('pharmacy_hl7', 'manual_entry', 'lyric_ocr')),
    medication_name     VARCHAR(200) NOT NULL,
    ndc                 VARCHAR(20) NULL,
    strength            VARCHAR(80) NOT NULL,
    dosage              VARCHAR(80) NOT NULL,
    route               VARCHAR(40) NOT NULL,
    frequency           VARCHAR(80) NOT NULL,
    order_type          VARCHAR(24) NOT NULL            -- 'scheduled', 'prn', 'sliding_scale'
        CHECK (order_type IN ('scheduled', 'prn', 'sliding_scale')),
    schedules             JSONB DEFAULT '[]'::jsonb,
    sliding_scale         JSONB NULL,
    vitals_hold_rule      JSONB NULL,
    is_controlled         BOOLEAN NOT NULL DEFAULT FALSE,
    dea_schedule          VARCHAR(8) NULL,
    instructions          TEXT NULL,
    prescriber_name       VARCHAR(160) NULL,
    start_date            DATE NOT NULL DEFAULT CURRENT_DATE,
    end_date              DATE NULL,
    status                VARCHAR(24) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'held', 'discontinued', 'completed')),
    signed_off_by         UUID NULL REFERENCES core_auth.users(id),
    signed_off_at         TIMESTAMPTZ NULL,
    created_by            UUID NOT NULL REFERENCES core_auth.users(id),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_medication_orders_facility
    ON core_emar.medication_orders (facility_id);
CREATE INDEX IF NOT EXISTS ix_medication_orders_resident
    ON core_emar.medication_orders (resident_id, status);
CREATE INDEX IF NOT EXISTS ix_medication_orders_inbound
    ON core_emar.medication_orders (inbound_order_id);

-- -----------------------------------------------------------------------------
-- core_emar.med_administrations — Medication pass records (5-Rights)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.med_administrations (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    resident_id         UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE CASCADE,
    order_id            UUID NOT NULL REFERENCES core_emar.medication_orders(id) ON DELETE CASCADE,
    scheduled_time      TIMESTAMPTZ NULL,
    administered_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    client_recorded_at  TIMESTAMPTZ NULL,
    offline_recorded    BOOLEAN NOT NULL DEFAULT FALSE,
    idempotency_key     UUID UNIQUE DEFAULT gen_random_uuid(),
    status              VARCHAR(24) NOT NULL            -- 'given', 'held', 'refused', 'missed', 'late'
        CHECK (status IN ('given', 'held', 'refused', 'missed', 'late')),
    dose_given          VARCHAR(80) NULL,
    vitals_snapshot     JSONB NULL,
    hold_override_reason  TEXT NULL,
    witness_user_id     UUID NULL REFERENCES core_auth.users(id),
    witness_name        VARCHAR(160) NULL,
    prn_reason          TEXT NULL,
    prn_followup_due_at   TIMESTAMPTZ NULL,
    prn_followup_note     TEXT NULL,
    prn_followup_at       TIMESTAMPTZ NULL,
    notes               TEXT NULL,
    administered_by     UUID NOT NULL REFERENCES core_auth.users(id),
    administered_by_name  VARCHAR(160) NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_med_administrations_facility
    ON core_emar.med_administrations (facility_id);
CREATE INDEX IF NOT EXISTS ix_med_administrations_resident
    ON core_emar.med_administrations (resident_id, administered_at DESC);
CREATE INDEX IF NOT EXISTS ix_med_administrations_order
    ON core_emar.med_administrations (order_id, administered_at DESC);
CREATE INDEX IF NOT EXISTS ix_med_administrations_idempotency
    ON core_emar.med_administrations (idempotency_key);

-- =============================================================================
-- ROW LEVEL SECURITY on new tables (FORCE RLS, tenant-scoped)
-- =============================================================================
ALTER TABLE core_emar.pharmacy_resident_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.pharmacy_resident_links FORCE ROW LEVEL SECURITY;
ALTER TABLE core_emar.inbound_pharmacy_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.inbound_pharmacy_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE core_emar.medication_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.medication_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE core_emar.med_administrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.med_administrations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_pharmacy_resident_links_tenant ON core_emar.pharmacy_resident_links;
CREATE POLICY pol_pharmacy_resident_links_tenant ON core_emar.pharmacy_resident_links
    FOR ALL
    USING (org_id = core_tenancy.current_tenant_id())
    WITH CHECK (org_id = core_tenancy.current_tenant_id());

DROP POLICY IF EXISTS pol_inbound_pharmacy_orders_tenant ON core_emar.inbound_pharmacy_orders;
CREATE POLICY pol_inbound_pharmacy_orders_tenant ON core_emar.inbound_pharmacy_orders
    FOR ALL
    USING (org_id = core_tenancy.current_tenant_id())
    WITH CHECK (org_id = core_tenancy.current_tenant_id());

DROP POLICY IF EXISTS pol_medication_orders_tenant ON core_emar.medication_orders;
CREATE POLICY pol_medication_orders_tenant ON core_emar.medication_orders
    FOR ALL
    USING (org_id = core_tenancy.current_tenant_id())
    WITH CHECK (org_id = core_tenancy.current_tenant_id());

DROP POLICY IF EXISTS pol_med_administrations_tenant ON core_emar.med_administrations;
CREATE POLICY pol_med_administrations_tenant ON core_emar.med_administrations
    FOR ALL
    USING (org_id = core_tenancy.current_tenant_id())
    WITH CHECK (org_id = core_tenancy.current_tenant_id());

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE
-- =============================================================================
GRANT USAGE ON SCHEMA core_emar TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_emar.pharmacy_resident_links TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_emar.inbound_pharmacy_orders TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_emar.medication_orders TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_emar.med_administrations TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- =============================================================================
-- AUDIT TRIGGERS on new core_emar tables
-- =============================================================================
DROP TRIGGER IF EXISTS trg_audit_pharmacy_resident_links ON core_emar.pharmacy_resident_links;
CREATE TRIGGER trg_audit_pharmacy_resident_links
AFTER INSERT OR UPDATE OR DELETE ON core_emar.pharmacy_resident_links
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_inbound_pharmacy_orders ON core_emar.inbound_pharmacy_orders;
CREATE TRIGGER trg_audit_inbound_pharmacy_orders
AFTER INSERT OR UPDATE OR DELETE ON core_emar.inbound_pharmacy_orders
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_medication_orders ON core_emar.medication_orders;
CREATE TRIGGER trg_audit_medication_orders
AFTER INSERT OR UPDATE OR DELETE ON core_emar.medication_orders
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_med_administrations ON core_emar.med_administrations;
CREATE TRIGGER trg_audit_med_administrations
AFTER INSERT OR UPDATE OR DELETE ON core_emar.med_administrations
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- Seed data: Willowbrook Senior Living Corp (SYM-10001) — clinical orders
-- =============================================================================
DO $$
DECLARE
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_willow_fac UUID := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID;
    v_don UUID := 'a1111111-2222-3333-4444-555555555555'::UUID;
    v_rn UUID := 'c3333333-4444-5555-6666-777777777777'::UUID;
    v_rph UUID := 'b2222222-3333-4444-5555-666666666666'::UUID;
    v_synth_001 UUID := '33333333-3333-3333-3333-333333333331'::UUID;
    v_synth_002 UUID := '33333333-3333-3333-3333-333333333332'::UUID;
    v_synth_003 UUID := '33333333-3333-3333-3333-333333333333'::UUID;
    v_synth_004 UUID := '33333333-3333-3333-3333-333333333334'::UUID;
    v_synth_005 UUID := '33333333-3333-3333-3333-333333333335'::UUID;
    v_synth_006 UUID := '33333333-3333-3333-3333-333333333336'::UUID;
    v_order_001 UUID := gen_random_uuid();
    v_order_002 UUID := gen_random_uuid();
    v_order_003 UUID := gen_random_uuid();
    v_order_004 UUID := gen_random_uuid();
    v_order_005 UUID := gen_random_uuid();
    v_inbound_001 UUID := gen_random_uuid();
    v_inbound_002 UUID := gen_random_uuid();
BEGIN
    -- Active scheduled order: Metoprolol Tartrate 25 mg with vitals_hold_rule (SYNTH-0001)
    INSERT INTO core_emar.medication_orders (
        id, org_id, facility_id, resident_id, order_source, medication_name,
        ndc, strength, dosage, route, frequency, order_type,
        schedules, vitals_hold_rule, is_controlled, dea_schedule,
        instructions, prescriber_name, start_date, status, signed_off_by, signed_off_at, created_by
    ) VALUES (
        v_order_001, v_willow_org, v_willow_fac, v_synth_001, 'manual_entry',
        'Metoprolol Tartrate', '00378-3250', '25 mg', '1 tablet', 'PO', 'daily',
        'scheduled',
        '["08:00", "20:00"]'::jsonb,
        '{"metric": "sbp", "operator": "<", "threshold": 100}'::jsonb,
        FALSE, NULL,
        'Hold if systolic BP < 100 mmHg', 'Dr. Robert Chen, MD', CURRENT_DATE,
        'active', v_don, now(), v_don
    );

    -- Active PRN order: Acetaminophen 500 mg (SYNTH-0002)
    INSERT INTO core_emar.medication_orders (
        id, org_id, facility_id, resident_id, order_source, medication_name,
        ndc, strength, dosage, route, frequency, order_type,
        schedules, is_controlled, dea_schedule,
        instructions, prescriber_name, start_date, status, signed_off_by, signed_off_at, created_by
    ) VALUES (
        v_order_002, v_willow_org, v_willow_fac, v_synth_002, 'manual_entry',
        'Acetaminophen', '55154-3322', '500 mg', '1-2 tablets', 'PO', 'q6h prn',
        'prn',
        '[]'::jsonb,
        FALSE, NULL,
        'For pain or fever, max 4 doses in 24 hours', 'Dr. Linda Martinez, MD', CURRENT_DATE,
        'active', v_don, now(), v_don
    );

    -- Active sliding-scale order: Insulin Lispro (SYNTH-0003)
    INSERT INTO core_emar.medication_orders (
        id, org_id, facility_id, resident_id, order_source, medication_name,
        ndc, strength, dosage, route, frequency, order_type,
        schedules, sliding_scale, is_controlled, dea_schedule,
        instructions, prescriber_name, start_date, status, signed_off_by, signed_off_at, created_by
    ) VALUES (
        v_order_003, v_willow_org, v_willow_fac, v_synth_003, 'manual_entry',
        'Insulin Lispro', '00002-7523', '100 units/mL', 'per sliding scale', 'SUBQ', 'qac and hs',
        'sliding_scale',
        '[]'::jsonb,
        '[{"bg_low": 70, "bg_high": 150, "dose_units": 2}, {"bg_low": 151, "bg_high": 200, "dose_units": 4}, {"bg_low": 201, "bg_high": 250, "dose_units": 6}, {"bg_low": 251, "bg_high": 300, "dose_units": 8}, {"bg_low": 301, "bg_high": 350, "dose_units": 10}]'::jsonb,
        FALSE, NULL,
        'Administer per sliding scale before meals and at bedtime', 'Dr. Patricia Kim, MD', CURRENT_DATE,
        'active', v_don, now(), v_don
    );

    -- Controlled substance: Oxycodone IR 5 mg DEA Schedule II (SYNTH-0004)
    INSERT INTO core_emar.medication_orders (
        id, org_id, facility_id, resident_id, order_source, medication_name,
        ndc, strength, dosage, route, frequency, order_type,
        schedules, is_controlled, dea_schedule,
        instructions, prescriber_name, start_date, status, signed_off_by, signed_off_at, created_by
    ) VALUES (
        v_order_004, v_willow_org, v_willow_fac, v_synth_004, 'manual_entry',
        'Oxycodone IR', '00406-0552', '5 mg', '1 tablet', 'PO', 'q6h prn',
        'prn',
        '[]'::jsonb,
        TRUE, 'C-II',
        'For breakthrough pain, requires witness co-sign for administration', 'Dr. George Foster, DO', CURRENT_DATE,
        'active', v_don, now(), v_don
    );

    -- Scheduled order: Lisinopril 10 mg (SYNTH-0005)
    INSERT INTO core_emar.medication_orders (
        id, org_id, facility_id, resident_id, order_source, medication_name,
        ndc, strength, dosage, route, frequency, order_type,
        schedules, is_controlled, dea_schedule,
        instructions, prescriber_name, start_date, status, signed_off_by, signed_off_at, created_by
    ) VALUES (
        v_order_005, v_willow_org, v_willow_fac, v_synth_005, 'manual_entry',
        'Lisinopril', '00378-3250', '10 mg', '1 tablet', 'PO', 'daily',
        'scheduled',
        '["09:00"]'::jsonb,
        FALSE, NULL,
        'Once daily in the morning', 'Dr. Thomas Baker, MD', CURRENT_DATE,
        'active', v_don, now(), v_don
    );

    -- Inbound pharmacy order 1: unmatched first-time HL7 order (FrameworkLTC, FW-99412)
    INSERT INTO core_emar.inbound_pharmacy_orders (
        id, org_id, facility_id, pharmacy_source, hl7_message_type, external_order_id,
        external_patient_id, patient_name_raw, resident_id, medication_name, ndc,
        strength, dosage, route, frequency, raw_sig, structured_schedules,
        sliding_scale, is_controlled, dea_schedule, status, raw_hl7_payload, created_at
    ) VALUES (
        v_inbound_001, v_willow_org, v_willow_fac, 'FrameworkLTC', 'OMP^O09',
        'FW-ORD-99412', 'FW-99412', 'Holloway, M.', NULL,
        'Eliquis', '50458-0331', '5 mg', '1 tablet', 'PO', 'twice daily',
        'Take 1 tablet by mouth twice daily', '[]'::jsonb,
        NULL, FALSE, NULL, 'unmatched',
        'MSH|^~\&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150800||OMP^O09|FW-ORD-99412|P|2.3|||AL|NE', now()
    );

    -- Inbound pharmacy order 2: pending_review already matched to SYNTH-0001 (Lisinopril 10 mg)
    INSERT INTO core_emar.inbound_pharmacy_orders (
        id, org_id, facility_id, pharmacy_source, hl7_message_type, external_order_id,
        external_patient_id, patient_name_raw, resident_id, medication_name, ndc,
        strength, dosage, route, frequency, raw_sig, structured_schedules,
        sliding_scale, is_controlled, dea_schedule, status, raw_hl7_payload, created_at
    ) VALUES (
        v_inbound_002, v_willow_org, v_willow_fac, 'FrameworkLTC', 'RDE^O11',
        'FW-ORD-88210', 'SYNTH-0001', 'Vance, Eleanor', v_synth_001,
        'Lisinopril', '00378-0032', '10 mg', '1 tablet', 'PO', 'daily',
        'Take 1 tablet by mouth once daily', '[]'::jsonb,
        NULL, FALSE, NULL, 'pending_review',
        'MSH|^~\&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150830||RDE^O11|FW-ORD-88210|P|2.3|||AL|NE', now()
    );
END $$;
