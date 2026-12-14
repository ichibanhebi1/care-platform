-- backend/app/db/migrations/007_emar_med_pass_and_interfaces.sql
-- eMAR Med-Pass Execution, Vital-Sign Hold Guardrails, and Inbound HL7/NCPDP Parser
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp (001), core_audit (001), core_org (001),
--                 core_tenancy (002), clinical_emar (002), core_auth (002)
-- Run after: 006_inventory_and_narcotics.sql

-- =============================================================================
-- SCHEMA: clinical_emar (Med-Pass / Interface message logging)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS clinical_emar;

-- -----------------------------------------------------------------------------
-- inbound_interface_messages: Idempotent log of inbound pharmacy feeds
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_emar.inbound_interface_messages (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id             UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    source_channel          TEXT NOT NULL CHECK (source_channel IN ('hl7_interface', 'ncpdp_interface')),
    message_type            TEXT NOT NULL,                          -- 'OMP^O09', 'RDE^O11', 'NEWRX', 'RXCHG', 'CANRX'
    external_message_id     TEXT NOT NULL,                          -- HL7 MSH-10 / NCPDP Message ID
    sending_pharmacy_name   TEXT,
    sending_pharmacy_ncpdp_id TEXT,
    raw_payload_hash        TEXT NOT NULL,                          -- SHA-256 of raw payload (dedup + integrity)
    parsed_summary_jsonb    JSONB DEFAULT '{}',                     -- Structured summary of parsed fields
    processing_status       TEXT NOT NULL DEFAULT 'processed'
        CHECK (processing_status IN ('processed', 'duplicate_ignored', 'rejected')),
    error_detail            TEXT,                                   -- Populated when processing_status = 'rejected'
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_inbound_interface_message
        UNIQUE (facility_id, source_channel, external_message_id)
);

CREATE INDEX ix_inbound_interface_messages_facility ON clinical_emar.inbound_interface_messages (facility_id, created_at DESC);
CREATE INDEX ix_inbound_interface_messages_external ON clinical_emar.inbound_interface_messages (external_message_id);
CREATE INDEX ix_inbound_interface_messages_status ON clinical_emar.inbound_interface_messages (processing_status);

-- -----------------------------------------------------------------------------
-- Med-Pass columns on administrations (inventory decrement link + override ref)
-- -----------------------------------------------------------------------------
ALTER TABLE clinical_emar.administrations
    ADD COLUMN IF NOT EXISTS inventory_id UUID REFERENCES clinical_emar.facility_inventory(id) ON DELETE SET NULL;

ALTER TABLE clinical_emar.administrations
    ADD COLUMN IF NOT EXISTS override_id UUID REFERENCES clinical_emar.controlled_overrides(id) ON DELETE SET NULL;

-- Indexes for new administration columns
CREATE INDEX IF NOT EXISTS ix_administrations_inventory ON clinical_emar.administrations (inventory_id);
CREATE INDEX IF NOT EXISTS ix_administrations_override ON clinical_emar.administrations (override_id);

-- =============================================================================
-- FORCE ROW LEVEL SECURITY on new tables
-- =============================================================================
ALTER TABLE clinical_emar.inbound_interface_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.inbound_interface_messages FORCE ROW LEVEL SECURITY;

-- =============================================================================
-- RLS POLICIES: clinical_emar.inbound_interface_messages
-- =============================================================================
CREATE POLICY pol_inbound_interface_messages_tenant_read ON clinical_emar.inbound_interface_messages
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna', 'med_aide', 'caregiver', 'pharmacy_tech'
        )
    );

CREATE POLICY pol_inbound_interface_messages_tenant_insert ON clinical_emar.inbound_interface_messages
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'pharmacy_tech', 'rph')
    );

CREATE POLICY pol_inbound_interface_messages_tenant_update ON clinical_emar.inbound_interface_messages
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'pharmacy_tech', 'rph')
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'pharmacy_tech', 'rph')
    );

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE (SELECT, INSERT, UPDATE only - NO DELETE)
-- =============================================================================
GRANT USAGE ON SCHEMA clinical_emar TO symphony;

GRANT SELECT, INSERT, UPDATE ON clinical_emar.inbound_interface_messages TO symphony;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA clinical_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- =============================================================================
-- AUDIT TRIGGERS on new tables (core_audit.fn_audit_row_change from 001)
-- =============================================================================
CREATE TRIGGER trg_audit_inbound_interface_messages
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.inbound_interface_messages
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
