-- backend/app/db/migrations/013_state_regulatory_log.sql
-- Step 9A: State-Indexed Regulatory Change Log & Compliance Attestation — Migration 013
-- PostgreSQL 16 | Requires: migrations 001-012 applied first

-- =============================================================================
-- SCHEMA: core_compliance (Regulatory change log & compliance attestations)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_compliance;

-- -----------------------------------------------------------------------------
-- core_compliance.regulatory_changes — State/federal regulatory change entries
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_compliance.regulatory_changes (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    jurisdiction_code   VARCHAR(16) NOT NULL,          -- e.g., 'ID', 'CA', 'WA', 'TX', 'FEDERAL'
    jurisdiction_name   VARCHAR(120) NOT NULL,
    agency_code         VARCHAR(80) NOT NULL,          -- e.g., 'IDAPA 16.03.22', 'CMS-3442-F', 'HIPAA 45 CFR 164'
    citation_number     VARCHAR(120) NOT NULL,
    title               VARCHAR(255) NOT NULL,
    summary             TEXT NOT NULL,
    operational_impact  TEXT NOT NULL,
    domain_scope        VARCHAR(24) NOT NULL           -- 'clinical', 'residential', 'all'
        CHECK (domain_scope IN ('clinical', 'residential', 'all')),
    severity            VARCHAR(24) NOT NULL           -- 'critical', 'high', 'standard', 'informational'
        CHECK (severity IN ('critical', 'high', 'standard', 'informational')),
    status              VARCHAR(24) NOT NULL DEFAULT 'upcoming'  -- 'upcoming', 'action_required', 'in_review', 'attested', 'archived'
        CHECK (status IN ('upcoming', 'action_required', 'in_review', 'attested', 'archived')),
    published_date      DATE NOT NULL,
    effective_date      DATE NOT NULL,
    attestation_due_date DATE NULL,
    source_url          TEXT NULL,
    created_by          UUID NOT NULL REFERENCES core_auth.users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_regulatory_changes_org
    ON core_compliance.regulatory_changes (org_id);
CREATE INDEX IF NOT EXISTS ix_regulatory_changes_jurisdiction
    ON core_compliance.regulatory_changes (jurisdiction_code);
CREATE INDEX IF NOT EXISTS ix_regulatory_changes_domain
    ON core_compliance.regulatory_changes (domain_scope);
CREATE INDEX IF NOT EXISTS ix_regulatory_changes_status
    ON core_compliance.regulatory_changes (status);
CREATE INDEX IF NOT EXISTS ix_regulatory_changes_effective
    ON core_compliance.regulatory_changes (effective_date);

-- -----------------------------------------------------------------------------
-- core_compliance.regulatory_attestations — Compliance sign-off attestations
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_compliance.regulatory_attestations (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    regulatory_change_id UUID NOT NULL REFERENCES core_compliance.regulatory_changes(id) ON DELETE CASCADE,
    attested_by         UUID NOT NULL REFERENCES core_auth.users(id),
    attested_by_name    VARCHAR(160) NOT NULL,
    attested_by_role    VARCHAR(64) NOT NULL,
    policy_reference    VARCHAR(160) NULL,
    notes               TEXT NULL,
    attested_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_regulatory_attestations_org
    ON core_compliance.regulatory_attestations (org_id);
CREATE INDEX IF NOT EXISTS ix_regulatory_attestations_change
    ON core_compliance.regulatory_attestations (regulatory_change_id);
CREATE INDEX IF NOT EXISTS ix_regulatory_attestations_attested_by
    ON core_compliance.regulatory_attestations (attested_by);

-- =============================================================================
-- ROW LEVEL SECURITY on new tables (FORCE RLS, tenant-scoped)
-- =============================================================================
ALTER TABLE core_compliance.regulatory_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_compliance.regulatory_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE core_compliance.regulatory_attestations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_compliance.regulatory_attestations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_regulatory_changes_tenant ON core_compliance.regulatory_changes;
CREATE POLICY pol_regulatory_changes_tenant ON core_compliance.regulatory_changes
    FOR ALL
    USING (
        org_id = core_tenancy.current_tenant_id()
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'platform_super_admin')
            OR created_by = core_tenancy.current_user_id()
        )
    )
    WITH CHECK (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'platform_super_admin')
    );

DROP POLICY IF EXISTS pol_regulatory_attestations_tenant ON core_compliance.regulatory_attestations;
CREATE POLICY pol_regulatory_attestations_tenant ON core_compliance.regulatory_attestations
    FOR ALL
    USING (
        org_id = core_tenancy.current_tenant_id()
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'platform_super_admin')
            OR attested_by = core_tenancy.current_user_id()
        )
    )
    WITH CHECK (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'platform_super_admin')
    );

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE
-- =============================================================================
GRANT USAGE ON SCHEMA core_compliance TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_compliance.regulatory_changes TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_compliance.regulatory_attestations TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_compliance TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_compliance GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_compliance GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- =============================================================================
-- AUDIT TRIGGERS on new core_compliance tables
-- =============================================================================
DROP TRIGGER IF EXISTS trg_audit_regulatory_changes ON core_compliance.regulatory_changes;
CREATE TRIGGER trg_audit_regulatory_changes
AFTER INSERT OR UPDATE OR DELETE ON core_compliance.regulatory_changes
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_regulatory_attestations ON core_compliance.regulatory_attestations;
CREATE TRIGGER trg_audit_regulatory_attestations
AFTER INSERT OR UPDATE OR DELETE ON core_compliance.regulatory_attestations
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- Seed data: Willowbrook Senior Living Corp (SYM-10001) — clinical entries
-- =============================================================================
DO $$
DECLARE
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_don UUID := 'a1111111-2222-3333-4444-555555555555'::UUID;
    v_rc1 UUID := gen_random_uuid();
    v_rc2 UUID := gen_random_uuid();
    v_rc3 UUID := gen_random_uuid();
    v_rc4 UUID := gen_random_uuid();
BEGIN
    -- Willowbrook clinical entry 1: Idaho Assisted Living IDAPA 16.03.22 — medication assistance & PRN documentation (attested by don)
    INSERT INTO core_compliance.regulatory_changes (
        id, org_id, jurisdiction_code, jurisdiction_name, agency_code, citation_number,
        title, summary, operational_impact, domain_scope, severity, status,
        published_date, effective_date, attestation_due_date, source_url, created_by
    ) VALUES (
        v_rc1, v_willow_org, 'ID', 'Idaho', 'IDAPA 16.03.22', '16.03.22.400',
        'Medication Assistance and PRN Documentation Requirements',
        'Idaho assisted living facilities must document all medication assistance and PRN (as-needed) medication administration per IDAPA 16.03.22.',
        'All medication assistance and PRN administration must be documented in the eMAR with staff signature, time, dose, and resident response.',
        'clinical', 'high', 'attested',
        '2026-01-15', '2026-02-01', '2026-03-01',
        'https://adminrules.idaho.gov/rules/16/0322.pdf', v_don
    );

    -- Willowbrook clinical entry 2: CMS/HIPAA 45 CFR 164 — audit retention alignment (upcoming)
    INSERT INTO core_compliance.regulatory_changes (
        id, org_id, jurisdiction_code, jurisdiction_name, agency_code, citation_number,
        title, summary, operational_impact, domain_scope, severity, status,
        published_date, effective_date, attestation_due_date, source_url, created_by
    ) VALUES (
        v_rc2, v_willow_org, 'FEDERAL', 'Federal', 'HIPAA 45 CFR 164', '45 CFR 164.312',
        'HIPAA Security Rule — Audit Controls and Retention Alignment',
        'Align audit log retention and access controls with HIPAA Security Rule 45 CFR 164.312 requirements for ePHI.',
        'Extend audit log retention to 7 years and implement automated access review for all ePHI systems.',
        'clinical', 'critical', 'action_required',
        '2026-03-01', '2026-06-01', '2026-05-01',
        'https://www.hhs.gov/hipaa/for-professionals/security/164312/index.html', v_don
    );

    -- Willowbrook clinical entry 3: Life-Safety / water temperature log rules (upcoming)
    INSERT INTO core_compliance.regulatory_changes (
        id, org_id, jurisdiction_code, jurisdiction_name, agency_code, citation_number,
        title, summary, operational_impact, domain_scope, severity, status,
        published_date, effective_date, attestation_due_date, source_url, created_by
    ) VALUES (
        v_rc3, v_willow_org, 'ID', 'Idaho', 'IDAPA 16.03.22', '16.03.22.250',
        'Life Safety and Water Temperature Monitoring',
        'Idaho assisted living facilities must maintain water temperature logs and life safety documentation per IDAPA 16.03.22.',
        'Implement daily water temperature logging and monthly life safety equipment checks.',
        'all', 'standard', 'upcoming',
        '2026-04-01', '2026-07-01', '2026-06-01',
        'https://adminrules.idaho.gov/rules/16/0322.pdf', v_don
    );

    -- Attest entry 1 (don@willowbrook.test attests IDAPA 16.03.22 medication assistance)
    INSERT INTO core_compliance.regulatory_attestations (
        org_id, facility_id, regulatory_change_id, attested_by, attested_by_name,
        attested_by_role, policy_reference, notes
    ) VALUES (
        v_willow_org, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID, v_rc1, v_don,
        'Don Willowbrook', 'director_nursing', 'POL-MED-2026-001',
        'Medication assistance and PRN documentation policy updated and staff trained.'
    );

    -- Update regulatory change 1 status to attested
    UPDATE core_compliance.regulatory_changes
    SET status = 'attested', updated_at = now()
    WHERE id = v_rc1;
END $$;

-- =============================================================================
-- Seed data: Riverstone Residential Group (SYM-10002) — residential entries
-- =============================================================================
DO $$
DECLARE
    v_riverstone_org UUID := 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::UUID;
    v_don UUID := 'a1111111-2222-3333-4444-555555555555'::UUID;
    v_rc5 UUID := gen_random_uuid();
    v_rc6 UUID := gen_random_uuid();
BEGIN
    -- Riverstone residential entry 1: Idaho habitability / smoke & CO detector notice (upcoming)
    INSERT INTO core_compliance.regulatory_changes (
        id, org_id, jurisdiction_code, jurisdiction_name, agency_code, citation_number,
        title, summary, operational_impact, domain_scope, severity, status,
        published_date, effective_date, attestation_due_date, source_url, created_by
    ) VALUES (
        v_rc5, v_riverstone_org, 'ID', 'Idaho', 'Idaho Code § 6-320', 'ID Code 6-320',
        'Residential Habitability — Smoke and CO Detector Notice',
        'Idaho residential properties must provide smoke and carbon monoxide detector notices to tenants per Idaho Code § 6-320.',
        'Post detector notices in all residential units and maintain signed acknowledgment forms.',
        'residential', 'high', 'upcoming',
        '2026-02-01', '2026-05-01', '2026-04-01',
        'https://legislature.idaho.gov/statutesrules/idstat/Title6/T6CH2/SECT6-320/', v_don
    );

    -- Riverstone residential entry 2: Fair Housing screening update (upcoming)
    INSERT INTO core_compliance.regulatory_changes (
        id, org_id, jurisdiction_code, jurisdiction_name, agency_code, citation_number,
        title, summary, operational_impact, domain_scope, severity, status,
        published_date, effective_date, attestation_due_date, source_url, created_by
    ) VALUES (
        v_rc6, v_riverstone_org, 'ID', 'Idaho', 'Idaho Fair Housing Act', 'ID Code 18-7901',
        'Fair Housing Tenant Screening Update',
        'Updated fair housing screening criteria for residential tenant applications per Idaho Fair Housing Act.',
        'Revise tenant screening application and staff training on fair housing criteria.',
        'residential', 'standard', 'upcoming',
        '2026-03-01', '2026-06-01', '2026-05-01',
        'https://legislature.idaho.gov/statutesrules/idstat/Title18/T18CH79/SECT18-7901/', v_don
    );
END $$;
