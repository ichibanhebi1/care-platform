-- 002_core_tenancy_iam.sql
-- Multi-tenant RLS, IAM, Custom Roles, and SOX controls
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp (enabled in 001)

-- =============================================================================
-- SCHEMA: core_tenancy (Multi-tenant Row-Level Security)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_tenancy;

-- Tenant context function for RLS policies
CREATE OR REPLACE FUNCTION core_tenancy.current_tenant_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION core_tenancy.current_user_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.actor_id', TRUE), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION core_tenancy.current_role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.actor_role', TRUE), '');
$$;

CREATE OR REPLACE FUNCTION core_tenancy.current_facility_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.facility_id', TRUE), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION core_tenancy.current_session_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('app.session_id', TRUE), '')::UUID;
$$;

-- Helper: Check if current user has a specific role at current facility
CREATE OR REPLACE FUNCTION core_tenancy.has_role(p_role core_auth.role_key)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
    SELECT EXISTS (
        SELECT 1 FROM core_auth.user_facility_roles ufr
        WHERE ufr.user_id = core_tenancy.current_user_id()
          AND ufr.facility_id = core_tenancy.current_facility_id()
          AND ufr.role = p_role
          AND ufr.is_active
          AND (ufr.expires_at IS NULL OR ufr.expires_at > now())
    );
$$;

-- Helper: Check if current user has ANY of the specified roles
CREATE OR REPLACE FUNCTION core_tenancy.has_any_role(VARIADIC p_roles core_auth.role_key[])
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
    SELECT EXISTS (
        SELECT 1 FROM core_auth.user_facility_roles ufr
        WHERE ufr.user_id = core_tenancy.current_user_id()
          AND ufr.facility_id = core_tenancy.current_facility_id()
          AND ufr.role = ANY(p_roles)
          AND ufr.is_active
          AND (ufr.expires_at IS NULL OR ufr.expires_at > now())
    );
$$;

-- =============================================================================
-- SCHEMA: core_iam (Identity & Access Management - Extended)
-- =============================================================================
-- Standard Role Presets (immutable definitions of permission matrices)
CREATE TABLE core_iam.role_presets (
    role_key        core_auth.role_key PRIMARY KEY,
    display_name    TEXT NOT NULL,
    description     TEXT,
    permission_set  JSONB NOT NULL DEFAULT '{}',  -- Canonical permission matrix
    is_clinical     BOOLEAN NOT NULL DEFAULT FALSE,
    is_admin        BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order      INTEGER NOT NULL DEFAULT 100,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Custom Roles (tenant-scoped, JSONB permission matrix)
CREATE TABLE core_iam.custom_roles (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    description     TEXT,
    permission_set  JSONB NOT NULL DEFAULT '{}',  -- Custom permission matrix
    based_on_role   core_auth.role_key REFERENCES core_iam.role_presets(role_key) ON DELETE SET NULL,
    created_by      UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX ix_custom_roles_active_unique ON core_iam.custom_roles (org_id, name) WHERE is_active;

-- User-CustomRole assignments (tenant-scoped)
CREATE TABLE core_iam.user_custom_roles (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    custom_role_id  UUID NOT NULL REFERENCES core_iam.custom_roles(id) ON DELETE CASCADE,
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    granted_by      UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    -- SOX: Segregation of Duties - grantor cannot be the same as user for admin/custom roles
    CONSTRAINT chk_sod_custom_role_grant CHECK (
        granted_by <> user_id
    )
);

CREATE UNIQUE INDEX ix_user_custom_roles_active_unique ON core_iam.user_custom_roles (user_id, custom_role_id, facility_id) WHERE is_active;

-- Indexes
CREATE INDEX idx_custom_roles_org ON core_iam.custom_roles (org_id, is_active);
CREATE INDEX idx_user_custom_roles_user ON core_iam.user_custom_roles (user_id, is_active);
CREATE INDEX idx_user_custom_roles_facility ON core_iam.user_custom_roles (facility_id, is_active);

-- Audit triggers on core_iam tables
CREATE TRIGGER trg_audit_role_presets
AFTER INSERT OR UPDATE OR DELETE ON core_iam.role_presets
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_custom_roles
AFTER INSERT OR UPDATE OR DELETE ON core_iam.custom_roles
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_user_custom_roles
AFTER INSERT OR UPDATE OR DELETE ON core_iam.user_custom_roles
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- SCHEMA: clinical_emar (Electronic Medication Administration Record)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS clinical_emar;

-- Medications catalog (facility-scoped formulary)
CREATE TABLE clinical_emar.medications (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    name                TEXT NOT NULL,
    generic_name        TEXT,
    strength            TEXT,                          -- e.g., '10mg', '500mg/5ml'
    dosage_form         TEXT,                          -- 'tablet', 'capsule', 'liquid', 'patch', 'injection', 'inhaler'
    route               TEXT,                          -- 'PO', 'IV', 'IM', 'SUBQ', 'TD', 'INH', 'PR', 'SL'
    ndc                 TEXT,                          -- National Drug Code
    dea_schedule        TEXT,                          -- 'C-II', 'C-III', 'C-IV', 'C-V', 'VI', 'OTC', 'Legend'
    is_controlled       BOOLEAN GENERATED ALWAYS AS (dea_schedule IN ('C-II', 'C-III', 'C-IV', 'C-V')) STORED,
    requires_witness    BOOLEAN GENERATED ALWAYS AS (dea_schedule = 'C-II') STORED,  -- C-II requires co-sign
    max_dose_per_admin  NUMERIC(10,3),                 -- Safety limit per administration
    max_dose_per_day    NUMERIC(10,3),                 -- Safety limit per 24h
    hold_parameters     JSONB DEFAULT '{}',            -- e.g., {"systolic_bp_min": 90, "heart_rate_max": 120}
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX ix_medications_active_unique ON clinical_emar.medications (facility_id, name, strength, dosage_form) WHERE is_active;

-- Medication Orders (prescriptions)
CREATE TABLE clinical_emar.medication_orders (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                  UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id             UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    resident_id             UUID NOT NULL REFERENCES mod_org_census.residents(id) ON DELETE RESTRICT,
    medication_id           UUID NOT NULL REFERENCES clinical_emar.medications(id) ON DELETE RESTRICT,
    prescriber_id           UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    dose                    TEXT NOT NULL,                        -- e.g., '10mg', '1 tablet'
    route                   TEXT NOT NULL,
    frequency               TEXT NOT NULL,                        -- e.g., 'BID', 'TID', 'Q8H', 'PRN', 'DAILY'
    prn_reason              TEXT,                                 -- Required if frequency = 'PRN'
    start_date              DATE NOT NULL,
    end_date                DATE,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    hold_reason             TEXT,
    held_by                 UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    held_at                 TIMESTAMPTZ,
    -- Verification workflow
    verified_by             UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    verified_at             TIMESTAMPTZ,
    -- C-II specific
    witness_required        BOOLEAN GENERATED ALWAYS AS (
        EXISTS (
            SELECT 1 FROM clinical_emar.medications m
            WHERE m.id = medication_id AND m.dea_schedule = 'C-II'
        )
    ) STORED,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Medication Administrations (eMAR charting)
CREATE TABLE clinical_emar.administrations (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                  UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id             UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    resident_id             UUID NOT NULL REFERENCES mod_org_census.residents(id) ON DELETE RESTRICT,
    medication_order_id     UUID NOT NULL REFERENCES clinical_emar.medication_orders(id) ON DELETE RESTRICT,
    medication_id           UUID NOT NULL REFERENCES clinical_emar.medications(id) ON DELETE RESTRICT,
    administered_by         UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    witnessed_by            UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,  -- C-II co-sign
    dose_given              TEXT NOT NULL,
    route                   TEXT NOT NULL,
    site                    TEXT,                                 -- e.g., 'Left arm', 'Right thigh'
    administered_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Vital signs at time of administration (for hold validation)
    systolic_bp             INTEGER,
    diastolic_bp            INTEGER,
    heart_rate              INTEGER,
    temperature             NUMERIC(4,1),
    oxygen_saturation       INTEGER,
    -- Hold / refusal tracking
    was_held                BOOLEAN NOT NULL DEFAULT FALSE,
    hold_reason             TEXT,
    was_refused             BOOLEAN NOT NULL DEFAULT FALSE,
    refusal_reason          TEXT,
    -- Documentation
    notes                   TEXT,
    -- Verification chain
    verified_by             UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    verified_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Vital Signs (standalone observations, also linked from administrations)
CREATE TABLE clinical_emar.vital_signs (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                  UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id             UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    resident_id             UUID NOT NULL REFERENCES mod_org_census.residents(id) ON DELETE RESTRICT,
    recorded_by             UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    systolic_bp             INTEGER,
    diastolic_bp            INTEGER,
    heart_rate              INTEGER,
    temperature             NUMERIC(4,1),                         -- Celsius
    oxygen_saturation       INTEGER,                              -- Percentage
    respiratory_rate        INTEGER,
    pain_scale              INTEGER,                              -- 0-10
    weight_kg               NUMERIC(6,2),
    height_cm               NUMERIC(5,2),
    bmi                     NUMERIC(5,2) GENERATED ALWAYS AS (
        CASE WHEN weight_kg IS NOT NULL AND height_cm IS NOT NULL AND height_cm > 0
        THEN round(weight_kg / pow(height_cm / 100.0, 2), 1) END
    ) STORED,
    recorded_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    notes                   TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX idx_medications_facility ON clinical_emar.medications (facility_id, is_active);
CREATE INDEX idx_med_orders_resident ON clinical_emar.medication_orders (resident_id, is_active);
CREATE INDEX idx_med_orders_med ON clinical_emar.medication_orders (medication_id);
CREATE INDEX idx_administrations_resident ON clinical_emar.administrations (resident_id, administered_at DESC);
CREATE INDEX idx_administrations_order ON clinical_emar.administrations (medication_order_id, administered_at DESC);
CREATE INDEX idx_administrations_witnessed ON clinical_emar.administrations (witnessed_by) WHERE witnessed_by IS NOT NULL;
CREATE INDEX idx_vitals_resident ON clinical_emar.vital_signs (resident_id, recorded_at DESC);

-- Audit triggers on clinical_emar tables
CREATE TRIGGER trg_audit_medications
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.medications
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_medication_orders
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.medication_orders
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_administrations
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.administrations
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_vital_signs
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.vital_signs
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- ENABLE ROW LEVEL SECURITY on new tables
-- =============================================================================
ALTER TABLE core_iam.role_presets ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.custom_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_iam.user_custom_roles ENABLE ROW LEVEL SECURITY;

ALTER TABLE clinical_emar.medications ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.medication_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.administrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.vital_signs ENABLE ROW LEVEL SECURITY;

-- Force RLS for table owners
ALTER TABLE core_iam.role_presets FORCE ROW LEVEL SECURITY;
ALTER TABLE core_iam.custom_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE core_iam.user_custom_roles FORCE ROW LEVEL SECURITY;

ALTER TABLE clinical_emar.medications FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.medication_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.administrations FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.vital_signs FORCE ROW LEVEL SECURITY;