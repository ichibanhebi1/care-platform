-- backend/app/db/migrations/024_vital_definitions_and_readings.sql
-- Vital Definitions catalog + Custom Vitals + Vital Readings
-- Run after: 023_related_medications.sql

CREATE SCHEMA IF NOT EXISTS core_vitals;

-- Vital Definitions catalog — seeded standard vitals + custom vitals
CREATE TABLE IF NOT EXISTS core_vitals.vital_definitions (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id         UUID NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    code           TEXT NOT NULL UNIQUE,                 -- e.g. 'SBP', 'DBP', 'HR', 'TEMP', 'SPO2', 'RR', 'BG', 'WEIGHT', 'PAIN'
    name           TEXT NOT NULL,                        -- e.g. 'Systolic BP', 'Heart Rate', 'Temperature'
    unit           TEXT NOT NULL DEFAULT '',             -- e.g. 'mmHg', 'bpm', '°F', 'mg/dL'
    input_type     TEXT NOT NULL DEFAULT 'numeric'
        CHECK (input_type IN ('numeric', 'boolean', 'text', 'select')),
    normal_range_low   NUMERIC NULL,
    normal_range_high  NUMERIC NULL,
    is_composite       BOOLEAN NOT NULL DEFAULT FALSE,   -- e.g. BP is composite of SBP+DBP
    is_active          BOOLEAN NOT NULL DEFAULT TRUE,
    created_by         UUID NOT NULL REFERENCES core_auth.users(id),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE core_vitals.vital_definitions IS 'Catalog of vital sign definitions — standard seeded vitals plus custom vitals. BP is one composite definition; SBP/DBP are its components.';
COMMENT ON COLUMN core_vitals.vital_definitions.code IS 'Short code for the vital (e.g. SBP, DBP, HR, TEMP).';
COMMENT ON COLUMN core_vitals.vital_definitions.input_type IS 'How the value is captured: numeric, boolean, text, or select.';
COMMENT ON COLUMN core_vitals.vital_definitions.is_composite IS 'True for composite vitals like BP that comprise multiple component readings.';

CREATE UNIQUE INDEX IF NOT EXISTS ix_vital_definitions_code ON core_vitals.vital_definitions (code);
CREATE INDEX IF NOT EXISTS ix_vital_definitions_org ON core_vitals.vital_definitions (org_id);
CREATE INDEX IF NOT EXISTS ix_vital_definitions_active ON core_vitals.vital_definitions (is_active);

-- Vital Readings — actual observations stored against a vital_definition_id
CREATE TABLE IF NOT EXISTS core_emar.vital_readings (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id             UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id        UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    resident_id        UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE CASCADE,
    vital_definition_id UUID NOT NULL REFERENCES core_vitals.vital_definitions(id) ON DELETE CASCADE,
    value_numeric      NUMERIC NULL,
    value_text         TEXT NULL,
    unit               TEXT NULL,
    recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    recorded_by        UUID NOT NULL REFERENCES core_auth.users(id),
    order_id           UUID NULL REFERENCES core_emar.medication_orders(id) ON DELETE SET NULL,
    order_part_id      UUID NULL REFERENCES core_emar.medication_order_parts(id) ON DELETE SET NULL,
    notes              TEXT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE core_emar.vital_readings IS 'Vital sign readings captured during med pass or clinical review, stored against a vital_definition_id so any custom vital appears on reports.';
COMMENT ON COLUMN core_emar.vital_readings.value_numeric IS 'Numeric value (for numeric input_type).';
COMMENT ON COLUMN core_emar.vital_readings.value_text IS 'Text value (for boolean/text/select input_type).';

CREATE INDEX IF NOT EXISTS ix_vital_readings_resident ON core_emar.vital_readings (resident_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS ix_vital_readings_definition ON core_emar.vital_readings (vital_definition_id);
CREATE INDEX IF NOT EXISTS ix_vital_readings_order ON core_emar.vital_readings (order_id);

-- RLS
ALTER TABLE core_vitals.vital_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_vitals.vital_definitions FORCE ROW LEVEL SECURITY;
ALTER TABLE core_emar.vital_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.vital_readings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_vital_definitions_tenant ON core_vitals.vital_definitions;
CREATE POLICY pol_vital_definitions_tenant ON core_vitals.vital_definitions
    FOR ALL
    TO symphony
    USING (org_id IS NULL OR org_id = current_setting('app.org_id', true)::UUID);

DROP POLICY IF EXISTS pol_vital_readings_tenant ON core_emar.vital_readings;
CREATE POLICY pol_vital_readings_tenant ON core_emar.vital_readings
    FOR ALL
    TO symphony
    USING (org_id = current_setting('app.org_id', true)::UUID
           AND facility_id = current_setting('app.facility_id', true)::UUID);

GRANT USAGE ON SCHEMA core_vitals TO symphony;
GRANT USAGE ON SCHEMA core_emar TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_vitals.vital_definitions TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_emar.vital_readings TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_vitals TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_vitals GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_vitals GRANT USAGE, SELECT ON SEQUENCES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- Audit triggers
DROP TRIGGER IF EXISTS trg_audit_vital_definitions ON core_vitals.vital_definitions;
CREATE TRIGGER trg_audit_vital_definitions
AFTER INSERT OR UPDATE OR DELETE ON core_vitals.vital_definitions
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_vital_readings ON core_emar.vital_readings;
CREATE TRIGGER trg_audit_vital_readings
AFTER INSERT OR UPDATE OR DELETE ON core_emar.vital_readings
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- Seed standard vital definitions (org_id NULL = platform-level, visible to all orgs)
INSERT INTO core_vitals.vital_definitions (
    org_id, code, name, unit, input_type, normal_range_low, normal_range_high,
    is_composite, is_active, created_by, created_at, updated_at
) VALUES
    (NULL, 'SBP', 'Systolic BP', 'mmHg', 'numeric', 90, 180, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'DBP', 'Diastolic BP', 'mmHg', 'numeric', 60, 120, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'HR', 'Heart Rate', 'bpm', 'numeric', 60, 100, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'TEMP', 'Temperature', '°F', 'numeric', 97.0, 99.5, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'SPO2', 'Oxygen Saturation', '%', 'numeric', 92, 100, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'RR', 'Respiratory Rate', 'breaths/min', 'numeric', 12, 20, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'BG', 'Blood Glucose', 'mg/dL', 'numeric', 70, 140, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'WEIGHT', 'Weight', 'lbs', 'numeric', NULL, NULL, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now()),
    (NULL, 'PAIN', 'Pain Score', '0-10', 'numeric', 0, 10, FALSE, TRUE,
     'a1111111-2222-3333-4444-555555555555', now(), now())
ON CONFLICT (code) DO NOTHING;
