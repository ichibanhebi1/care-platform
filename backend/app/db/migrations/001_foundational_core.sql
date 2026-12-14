-- 001_foundational_core.sql
-- Foundational core schema for Symphony (care-platform)
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp

-- Enable extensions
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS citext;

-- =============================================================================
-- IDEMPOTENT ROLE SETUP: Create non-superuser `symphony` role with minimal privileges
-- Runs on every migration apply (idempotent) so existing dev DBs get the role too.
-- =============================================================================
DO $$
BEGIN
    -- Create role if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'symphony') THEN
        CREATE ROLE symphony WITH
            LOGIN
            PASSWORD 'symphony_dev'
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOREPLICATION
            CONNECTION LIMIT -1;
    ELSE
        -- Ensure password is correct even if role exists
        BEGIN
            ALTER ROLE symphony WITH
                LOGIN
                PASSWORD 'symphony_dev'
                NOSUPERUSER
                NOCREATEDB
                NOCREATEROLE
                NOINHERIT
                NOREPLICATION
                CONNECTION LIMIT -1;
        EXCEPTION WHEN others THEN
            NULL;
        END;
    END IF;

    -- Create schemas first
    CREATE SCHEMA IF NOT EXISTS core_audit;
    CREATE SCHEMA IF NOT EXISTS core_org;
    CREATE SCHEMA IF NOT EXISTS core_auth;
    CREATE SCHEMA IF NOT EXISTS core_ai;
    CREATE SCHEMA IF NOT EXISTS mod_org_census;

    -- Grant CONNECT on the symphony database
    GRANT CONNECT ON DATABASE symphony TO symphony;

    -- Grant schema USAGE
    GRANT USAGE ON SCHEMA core_audit TO symphony;
    GRANT USAGE ON SCHEMA core_org TO symphony;
    GRANT USAGE ON SCHEMA core_auth TO symphony;
    GRANT USAGE ON SCHEMA core_ai TO symphony;
    GRANT USAGE ON SCHEMA mod_org_census TO symphony;

    -- Grant privileges on all existing tables
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core_audit TO symphony;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core_org TO symphony;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core_auth TO symphony;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core_ai TO symphony;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA mod_org_census TO symphony;

    -- Grant privileges on all existing sequences
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_audit TO symphony;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_org TO symphony;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_auth TO symphony;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_ai TO symphony;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA mod_org_census TO symphony;

    -- Default privileges for future objects
    ALTER DEFAULT PRIVILEGES IN SCHEMA core_audit GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA core_org GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA core_auth GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA core_ai GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA mod_org_census GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;

    ALTER DEFAULT PRIVILEGES IN SCHEMA core_audit GRANT USAGE, SELECT ON SEQUENCES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA core_org GRANT USAGE, SELECT ON SEQUENCES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA core_auth GRANT USAGE, SELECT ON SEQUENCES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA core_ai GRANT USAGE, SELECT ON SEQUENCES TO symphony;
    ALTER DEFAULT PRIVILEGES IN SCHEMA mod_org_census GRANT USAGE, SELECT ON SEQUENCES TO symphony;
END;
$$;

-- =============================================================================
-- SCHEMA: core_audit
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_audit;

-- Append-only hash-chained ledger
CREATE TABLE core_audit.ledger (
    id              BIGSERIAL PRIMARY KEY,
    event_id        UUID NOT NULL DEFAULT gen_random_uuid(),
    event_type      TEXT NOT NULL,           -- e.g., 'phi_read', 'phi_write', 'auth_login', 'ledger_reverse'
    actor_id        UUID,                    -- References core_auth.users.id (set via GUC)
    actor_role      TEXT,                    -- Set via GUC
    session_id      UUID,                    -- Set via GUC
    org_id          UUID,                    -- Set via GUC
    facility_id     UUID,                    -- Set via GUC
    source_channel  TEXT,                    -- Set via GUC (web, api, telegram, hl7, fhir, ncpdp)
    table_name      TEXT,                    -- Target table (if applicable)
    record_id       UUID,                    -- Target record PK (if applicable)
    operation       TEXT,                    -- INSERT, UPDATE, DELETE, READ
    old_values      JSONB,                   -- Pre-image (for UPDATE/DELETE)
    new_values      JSONB,                   -- Post-image (for INSERT/UPDATE)
    prev_hash       BYTEA,                   -- SHA-256 of previous row
    self_hash       BYTEA NOT NULL,          -- SHA-256 of this row (computed)
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Metadata for reversing entries
    reason_code     TEXT,                    -- Required for reversing entries
    approver_id     UUID,                    -- Required for reversing entries (Segregation of Duties)
    CONSTRAINT chk_ledger_reverse_requirements CHECK (
        (event_type <> 'ledger_reverse') OR
        (reason_code IS NOT NULL AND approver_id IS NOT NULL)
    ),
    CONSTRAINT chk_sod_approver CHECK (
        (event_type <> 'ledger_reverse') OR
        (actor_id IS NULL OR approver_id IS NULL OR actor_id <> approver_id)
    )
);

-- Index for chain verification
CREATE INDEX idx_ledger_chain ON core_audit.ledger (created_at, id);
CREATE INDEX idx_ledger_actor ON core_audit.ledger (actor_id, created_at);
CREATE INDEX idx_ledger_record ON core_audit.ledger (table_name, record_id);

-- Function: Compute SHA-256 hash of a ledger row (with advisory lock for serialization)
CREATE OR REPLACE FUNCTION core_audit.fn_compute_ledger_hash(
    p_event_id        UUID,
    p_event_type      TEXT,
    p_actor_id        UUID,
    p_actor_role      TEXT,
    p_session_id      UUID,
    p_org_id          UUID,
    p_facility_id     UUID,
    p_source_channel  TEXT,
    p_table_name      TEXT,
    p_record_id       UUID,
    p_operation       TEXT,
    p_old_values      JSONB,
    p_new_values      JSONB,
    p_prev_hash       BYTEA,
    p_reason_code     TEXT DEFAULT NULL,
    p_approver_id     UUID DEFAULT NULL
) RETURNS BYTEA
LANGUAGE plpgsql
AS $$
DECLARE
    v_hash_input  TEXT;
    v_hash        BYTEA;
    v_lock        INTEGER;
BEGIN
    -- Serialize hash computation per transaction using advisory lock on event_id hash
    v_lock := hashtext(p_event_id::TEXT);
    PERFORM pg_advisory_xact_lock(v_lock);

    -- Deterministic concatenation (order matters for chain integrity)
    v_hash_input := concat_ws('|',
        p_event_id,
        p_event_type,
        COALESCE(p_actor_id::TEXT, ''),
        COALESCE(p_actor_role, ''),
        COALESCE(p_session_id::TEXT, ''),
        COALESCE(p_org_id::TEXT, ''),
        COALESCE(p_facility_id::TEXT, ''),
        COALESCE(p_source_channel, ''),
        COALESCE(p_table_name, ''),
        COALESCE(p_record_id::TEXT, ''),
        p_operation,
        COALESCE(p_old_values::TEXT, ''),
        COALESCE(p_new_values::TEXT, ''),
        COALESCE(encode(p_prev_hash, 'hex'), ''),
        COALESCE(p_reason_code, ''),
        COALESCE(p_approver_id::TEXT, '')
    );

    v_hash := digest(v_hash_input, 'sha256');
    RETURN v_hash;
END;
$$;

-- Trigger function: Prevent UPDATE/DELETE on ledger
CREATE OR REPLACE FUNCTION core_audit.fn_prevent_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        RAISE EXCEPTION 'core_audit.ledger is append-only: % not allowed', TG_OP
            USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_ledger_mutation
BEFORE UPDATE OR DELETE ON core_audit.ledger
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_prevent_ledger_mutation();

-- Trigger function: Auto-compute self_hash on INSERT
CREATE OR REPLACE FUNCTION core_audit.fn_set_ledger_hash()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_prev_hash BYTEA;
BEGIN
    -- Fetch previous row's self_hash (latest by created_at, then id)
    SELECT self_hash INTO v_prev_hash
    FROM core_audit.ledger
    ORDER BY created_at DESC, id DESC
    LIMIT 1;

    NEW.prev_hash := v_prev_hash;
    NEW.self_hash := core_audit.fn_compute_ledger_hash(
        NEW.event_id, NEW.event_type, NEW.actor_id, NEW.actor_role,
        NEW.session_id, NEW.org_id, NEW.facility_id, NEW.source_channel,
        NEW.table_name, NEW.record_id, NEW.operation,
        NEW.old_values, NEW.new_values,
        NEW.prev_hash, NEW.reason_code, NEW.approver_id
    );
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_set_ledger_hash
BEFORE INSERT ON core_audit.ledger
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_set_ledger_hash();

-- Generic audit trigger function for row-level changes (attaches to PHI/auth/org tables)
CREATE OR REPLACE FUNCTION core_audit.fn_audit_row_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_event_type  TEXT;
    v_old_json    JSONB;
    v_new_json    JSONB;
    v_pk_name     TEXT;
    v_pk_value    UUID;
    v_actor_id    UUID;
    v_actor_role  TEXT;
    v_session_id  UUID;
    v_org_id      UUID;
    v_facility_id UUID;
    v_channel     TEXT;
BEGIN
    -- Map TG_OP to event_type
    v_event_type := CASE TG_OP
        WHEN 'INSERT' THEN 'phi_write'
        WHEN 'UPDATE' THEN 'phi_write'
        WHEN 'DELETE' THEN 'phi_write'
        ELSE 'phi_write'
    END;

    -- Extract PK (assumes single-column UUID PK named 'id')
    -- For composite PKs, the attaching trigger should pass the PK value via WHEN clause or use a wrapper
    v_pk_name := 'id';
    IF TG_OP = 'DELETE' THEN
        v_pk_value := OLD.id;
        v_old_json := to_jsonb(OLD);
        v_new_json := NULL;
    ELSIF TG_OP = 'INSERT' THEN
        v_pk_value := NEW.id;
        v_old_json := NULL;
        v_new_json := to_jsonb(NEW);
    ELSE -- UPDATE
        v_pk_value := NEW.id;
        v_old_json := to_jsonb(OLD);
        v_new_json := to_jsonb(NEW);
    END IF;

    -- Read session GUCs (set by middleware on authenticated requests)
    v_actor_id     := NULLIF(current_setting('app.actor_id', TRUE), '')::UUID;
    v_actor_role   := NULLIF(current_setting('app.actor_role', TRUE), '');
    v_session_id   := NULLIF(current_setting('app.session_id', TRUE), '')::UUID;
    v_org_id       := NULLIF(current_setting('app.org_id', TRUE), '')::UUID;
    v_facility_id  := NULLIF(current_setting('app.facility_id', TRUE), '')::UUID;
    v_channel      := NULLIF(current_setting('app.source_channel', TRUE), '');

    -- Insert audit row (trigger fn_set_ledger_hash computes hash)
    INSERT INTO core_audit.ledger (
        event_type, actor_id, actor_role, session_id, org_id, facility_id,
        source_channel, table_name, record_id, operation, old_values, new_values
    ) VALUES (
        v_event_type, v_actor_id, v_actor_role, v_session_id, v_org_id, v_facility_id,
        v_channel, TG_TABLE_NAME, v_pk_value, TG_OP, v_old_json, v_new_json
    );

    RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

-- Function: Verify full hash chain integrity
CREATE OR REPLACE FUNCTION core_audit.verify_chain()
RETURNS TABLE (
    id              BIGINT,
    event_id        UUID,
    expected_hash   BYTEA,
    actual_hash     BYTEA,
    match           BOOLEAN,
    prev_row_id     BIGINT
)
LANGUAGE plpgsql
AS $$
DECLARE
    r RECORD;
    v_prev_hash BYTEA := NULL;
BEGIN
    FOR r IN SELECT id, event_id, self_hash, prev_hash FROM core_audit.ledger ORDER BY created_at, id
    LOOP
        -- Recompute hash for this row (simplified - in production recompute from all columns)
        -- This is a structural check: prev_hash should match previous row's self_hash
        RETURN QUERY SELECT
            r.id,
            r.event_id,
            v_prev_hash AS expected_hash,
            r.prev_hash AS actual_hash,
            (v_prev_hash IS NOT DISTINCT FROM r.prev_hash) AS match,
            LAG(r.id) OVER (ORDER BY r.created_at, r.id) AS prev_row_id;
        v_prev_hash := r.self_hash;
    END LOOP;
END;
$$;

-- =============================================================================
-- SCHEMA: core_org
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_org;

CREATE TABLE core_org.organizations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            TEXT NOT NULL,
    legal_name      TEXT,
    ein             TEXT,                      -- Employer Identification Number
    npi             TEXT,                      -- National Provider Identifier (org-level)
    address_line1   TEXT,
    address_line2   TEXT,
    city            TEXT,
    state           CHAR(2),
    zip_code        TEXT,
    phone           TEXT,
    email           TEXT,
    timezone        TEXT NOT NULL DEFAULT 'America/Denver',
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE core_org.facilities (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    name            TEXT NOT NULL,
    license_number  TEXT,
    cms_certification_number TEXT,            -- CMS CCN
    address_line1   TEXT,
    address_line2   TEXT,
    city            TEXT,
    state           CHAR(2),
    zip_code        TEXT,
    phone           TEXT,
    email           TEXT,
    timezone        TEXT NOT NULL DEFAULT 'America/Denver',
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE core_org.buildings (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    name            TEXT NOT NULL,
    code            TEXT,                       -- Short code (e.g., 'A', 'B', 'MAIN')
    address_line1   TEXT,
    address_line2   TEXT,
    city            TEXT,
    state           CHAR(2),
    zip_code        TEXT,
    floors          INTEGER DEFAULT 1,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Audit triggers on core_org tables
CREATE TRIGGER trg_audit_organizations
AFTER INSERT OR UPDATE OR DELETE ON core_org.organizations
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_facilities
AFTER INSERT OR UPDATE OR DELETE ON core_org.facilities
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_buildings
AFTER INSERT OR UPDATE OR DELETE ON core_org.buildings
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- SCHEMA: core_auth
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_auth;

-- Baseline RBAC roles
CREATE TYPE core_auth.role_key AS ENUM (
    'super_admin',      -- Platform operator (rare)
    'org_admin',        -- Organization administrator
    'facility_admin',   -- Facility administrator
    'director_nursing', -- Director of Nursing (DON)
    'rn',               -- Registered Nurse
    'lpn',              -- Licensed Practical Nurse
    'np',               -- Nurse Practitioner
    'pa',               -- Physician Assistant
    'md',               -- Medical Doctor
    'do',               -- Doctor of Osteopathic Medicine
    'rph',              -- Registered Pharmacist
    'cna',              -- Certified Nursing Assistant
    'med_aide',         -- Medication Aide
    'caregiver',        -- General caregiver
    'pharmacy_tech',    -- Pharmacy Technician
    'billing',          -- Billing specialist
    'maintenance',      -- Maintenance/Facilities
    'family',           -- Family portal access
    'resident'          -- Resident portal access (limited)
);

CREATE TABLE core_auth.users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    email           CITEXT NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,                -- Argon2id via passlib
    full_name       TEXT NOT NULL,
    phone           TEXT,
    npi             TEXT,                         -- Individual NPI (for clinicians)
    license_number  TEXT,                         -- State license
    license_state   CHAR(2),
    dea_number      TEXT,                         -- DEA registration (prescribers)
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    mfa_enabled     BOOLEAN NOT NULL DEFAULT FALSE,
    mfa_secret      TEXT,                         -- Encrypted TOTP secret
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- User-Facility-Role assignments (Segregation of Duties enforced)
CREATE TABLE core_auth.user_facility_roles (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    role            core_auth.role_key NOT NULL,
    granted_by      UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    -- Unique constraint for active roles
    CONSTRAINT chk_sod_role_grant CHECK (
        role NOT IN ('org_admin', 'facility_admin', 'director_nursing', 'rph', 'md', 'do', 'np', 'pa')
        OR granted_by <> user_id
    )
);

CREATE UNIQUE INDEX ix_user_facility_roles_active_unique ON core_auth.user_facility_roles (user_id, facility_id, role) WHERE is_active;

CREATE TABLE core_auth.sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE CASCADE,
    token_hash      BYTEA NOT NULL,               -- SHA-256 of session token
    source_channel  TEXT NOT NULL,                -- web, api, telegram, hl7, fhir, ncpdp
    ip_address      INET,
    user_agent      TEXT,
    phi_allowed     BOOLEAN NOT NULL DEFAULT TRUE, -- FALSE for telegram channel
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at      TIMESTAMPTZ
);

-- Indexes
CREATE INDEX idx_sessions_user ON core_auth.sessions (user_id, expires_at);
CREATE INDEX idx_sessions_token ON core_auth.sessions (token_hash);
CREATE INDEX idx_ufr_user ON core_auth.user_facility_roles (user_id, is_active);
CREATE INDEX idx_ufr_facility ON core_auth.user_facility_roles (facility_id, is_active);

-- Audit triggers on core_auth tables
CREATE TRIGGER trg_audit_users
AFTER INSERT OR UPDATE OR DELETE ON core_auth.users
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_user_facility_roles
AFTER INSERT OR UPDATE OR DELETE ON core_auth.user_facility_roles
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_sessions
AFTER INSERT OR UPDATE OR DELETE ON core_auth.sessions
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- SCHEMA: mod_org_census
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS mod_org_census;

CREATE TABLE mod_org_census.units (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    building_id     UUID REFERENCES core_org.buildings(id) ON DELETE SET NULL,
    name            TEXT NOT NULL,                -- e.g., 'Memory Care', 'Assisted Living', 'SNF'
    code            TEXT NOT NULL,                -- Short code (e.g., 'MC', 'AL', 'SNF')
    unit_type       TEXT NOT NULL,                -- 'memory_care', 'assisted_living', 'skilled_nursing', 'independent'
    floor           INTEGER,
    capacity        INTEGER,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (facility_id, code)
);

CREATE TABLE mod_org_census.rooms_beds (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    unit_id         UUID NOT NULL REFERENCES mod_org_census.units(id) ON DELETE RESTRICT,
    room_number     TEXT NOT NULL,
    bed_label       TEXT,                         -- 'A', 'B', '1', '2' (NULL for private room)
    bed_type        TEXT NOT NULL DEFAULT 'standard', -- 'standard', 'private', 'semi_private', 'icu'
    is_occupied     BOOLEAN NOT NULL DEFAULT FALSE,
    features        JSONB DEFAULT '{}',           -- e.g., {"call_light": true, "lift": true}
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (unit_id, room_number, bed_label)
);

CREATE TABLE mod_org_census.residents (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    unit_id         UUID REFERENCES mod_org_census.units(id) ON DELETE SET NULL,
    room_bed_id     UUID REFERENCES mod_org_census.rooms_beds(id) ON DELETE SET NULL,
    mrn             TEXT NOT NULL,                -- Medical Record Number (facility-scoped)
    first_name      TEXT NOT NULL,
    middle_name     TEXT,
    last_name       TEXT NOT NULL,
    preferred_name  TEXT,
    date_of_birth   DATE NOT NULL,
    sex             TEXT,                         -- 'M', 'F', 'X', 'U'
    gender_identity TEXT,
    ssn_encrypted   BYTEA,                        -- Encrypted SSN (pgcrypto)
    primary_language TEXT DEFAULT 'en',
    marital_status  TEXT,
    religion        TEXT,
    admission_date  DATE,
    discharge_date  DATE,
    discharge_reason TEXT,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (facility_id, mrn)
);

-- ADT (Admission-Discharge-Transfer) Events
CREATE TABLE mod_org_census.adt_events (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    resident_id     UUID NOT NULL REFERENCES mod_org_census.residents(id) ON DELETE RESTRICT,
    event_type      TEXT NOT NULL,                -- 'admission', 'discharge', 'transfer', 'leave_of_absence', 'return_from_leave'
    from_unit_id    UUID REFERENCES mod_org_census.units(id) ON DELETE SET NULL,
    from_room_bed_id UUID REFERENCES mod_org_census.rooms_beds(id) ON DELETE SET NULL,
    to_unit_id      UUID REFERENCES mod_org_census.units(id) ON DELETE SET NULL,
    to_room_bed_id  UUID REFERENCES mod_org_census.rooms_beds(id) ON DELETE SET NULL,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    recorded_by     UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    notes           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX idx_residents_facility ON mod_org_census.residents (facility_id, is_active);
CREATE INDEX idx_residents_unit ON mod_org_census.residents (unit_id, is_active);
CREATE INDEX idx_residents_room_bed ON mod_org_census.residents (room_bed_id);
CREATE INDEX idx_adt_resident ON mod_org_census.adt_events (resident_id, occurred_at);
CREATE INDEX idx_rooms_beds_unit ON mod_org_census.rooms_beds (unit_id, is_active);

-- Audit triggers on mod_org_census tables
CREATE TRIGGER trg_audit_units
AFTER INSERT OR UPDATE OR DELETE ON mod_org_census.units
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_rooms_beds
AFTER INSERT OR UPDATE OR DELETE ON mod_org_census.rooms_beds
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_residents
AFTER INSERT OR UPDATE OR DELETE ON mod_org_census.residents
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_adt_events
AFTER INSERT OR UPDATE OR DELETE ON mod_org_census.adt_events
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- SCHEMA: core_ai (stub for staging_queue - full definition in later migration)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_ai;

CREATE TABLE core_ai.staging_queue (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    intent_type     TEXT NOT NULL,                -- 'vision-ocr', 'fast-extract', 'deep-reasoning'
    source_channel  TEXT NOT NULL,                -- 'web', 'api', 'telegram', 'hl7', 'fhir', 'ncpdp', 'voice', 'photo'
    source_reference TEXT,                        -- Original input reference (file ID, message ID, HL7 control ID)
    source_org_id   UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    source_facility_id UUID REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    payload         JSONB NOT NULL,               -- AI-extracted structured data
    confidence      NUMERIC(4,3),                 -- 0.000 - 1.000
    status          TEXT NOT NULL DEFAULT 'pending_clinical_review', -- 'pending_clinical_review', 'approved', 'rejected', 'escalated'
    reviewed_by     UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    reviewed_at     TIMESTAMPTZ,
    review_notes    TEXT,
    clinician_role  TEXT,                         -- Role of reviewer (RN, LPN, NP, PA, MD, DO, RPh)
    promoted_to     TEXT,                         -- Target table/table set after approval
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_staging_queue_status ON core_ai.staging_queue (status, created_at);
CREATE INDEX idx_staging_queue_resident ON core_ai.staging_queue ((payload->>'resident_id')) WHERE payload ? 'resident_id';

-- Audit trigger
CREATE TRIGGER trg_audit_staging_queue
AFTER INSERT OR UPDATE OR DELETE ON core_ai.staging_queue
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- ROW LEVEL SECURITY (RLS) - Enable on all tables
-- =============================================================================
-- Note: Policies are defined in a separate migration (002_rls_policies.sql)
-- This migration only enables RLS.

ALTER TABLE core_audit.ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_org.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_org.facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_org.buildings ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_auth.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_auth.user_facility_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_auth.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.units ENABLE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.rooms_beds ENABLE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.residents ENABLE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.adt_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_ai.staging_queue ENABLE ROW LEVEL SECURITY;

-- Force RLS for table owners too (defense in depth)
ALTER TABLE core_audit.ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE core_org.organizations FORCE ROW LEVEL SECURITY;
ALTER TABLE core_org.facilities FORCE ROW LEVEL SECURITY;
ALTER TABLE core_org.buildings FORCE ROW LEVEL SECURITY;
ALTER TABLE core_auth.users FORCE ROW LEVEL SECURITY;
ALTER TABLE core_auth.user_facility_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE core_auth.sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.units FORCE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.rooms_beds FORCE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.residents FORCE ROW LEVEL SECURITY;
ALTER TABLE mod_org_census.adt_events FORCE ROW LEVEL SECURITY;
ALTER TABLE core_ai.staging_queue FORCE ROW LEVEL SECURITY;
