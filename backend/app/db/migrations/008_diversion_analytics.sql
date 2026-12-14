-- backend/app/db/migrations/008_diversion_analytics.sql
-- C-II & Controlled-Substance Diversion Analytics Backend
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp (001), core_audit (001), core_org (001),
--                 core_tenancy (002), clinical_emar (002), core_auth (002)
-- Run after: 007_emar_med_pass_and_interfaces.sql

-- =============================================================================
-- SCHEMA: clinical_emar (Diversion Analytics)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS clinical_emar;

-- -----------------------------------------------------------------------------
-- diversion_alerts: Detected diversion anomalies awaiting review
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_emar.diversion_alerts (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id             UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    alert_type              TEXT NOT NULL
        CHECK (alert_type IN (
            'unresolved_discrepancy',
            'high_waste_frequency',
            'after_hours_c2',
            'reciprocal_witness_pair',
            'override_spike'
        )),
    severity                TEXT NOT NULL
        CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    subject_clinician_id    UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    medication_rxcui        TEXT,
    metric_payload_jsonb    JSONB NOT NULL DEFAULT '{}',
    status                  TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'investigating', 'dismissed', 'escalated_dea')),
    reviewed_by             UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    reviewed_at             TIMESTAMPTZ,
    review_notes            TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_diversion_alerts_severity
        CHECK (severity IN ('low', 'medium', 'high', 'critical'))
);

CREATE INDEX ix_diversion_alerts_facility_created ON clinical_emar.diversion_alerts (facility_id, created_at DESC);
CREATE INDEX ix_diversion_alerts_facility_status ON clinical_emar.diversion_alerts (facility_id, status);
CREATE INDEX ix_diversion_alerts_subject_clinician ON clinical_emar.diversion_alerts (subject_clinician_id);
CREATE INDEX ix_diversion_alerts_alert_type ON clinical_emar.diversion_alerts (alert_type);
CREATE INDEX ix_diversion_alerts_severity ON clinical_emar.diversion_alerts (severity);

-- =============================================================================
-- FORCE ROW LEVEL SECURITY
-- =============================================================================
ALTER TABLE clinical_emar.diversion_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.diversion_alerts FORCE ROW LEVEL SECURITY;

-- =============================================================================
-- RLS POLICIES: clinical_emar.diversion_alerts
-- =============================================================================
CREATE POLICY pol_diversion_alerts_tenant_read ON clinical_emar.diversion_alerts
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('director_nursing', 'rph', 'org_admin', 'super_admin')
    );

CREATE POLICY pol_diversion_alerts_tenant_insert ON clinical_emar.diversion_alerts
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('director_nursing', 'rph', 'org_admin', 'super_admin')
    );

CREATE POLICY pol_diversion_alerts_tenant_update ON clinical_emar.diversion_alerts
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('director_nursing', 'rph', 'org_admin', 'super_admin')
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('director_nursing', 'rph', 'org_admin', 'super_admin')
    );

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE (SELECT, INSERT, UPDATE only - NO DELETE)
-- =============================================================================
GRANT USAGE ON SCHEMA clinical_emar TO symphony;

GRANT SELECT, INSERT, UPDATE ON clinical_emar.diversion_alerts TO symphony;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA clinical_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- =============================================================================
-- AUDIT TRIGGER on diversion_alerts
-- =============================================================================
CREATE TRIGGER trg_audit_diversion_alerts
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.diversion_alerts
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
