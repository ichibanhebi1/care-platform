-- 005_regulatory_watchdogs.sql
-- State Assessment & Controlled-Substance Watchdog Agents + Clinician Overrides
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp (enabled in 001), core_audit (001), core_org (001), core_tenancy (002), clinical_emar (002), core_ai (001)
-- Run after: 004_seed.sql

-- =============================================================================
-- SCHEMA: core_org (State Rulebooks)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_org;

-- State Rulebooks: Versioned regulatory rules per state
-- Categories: 'assessment' (AL/MC/SNF facility assessments, CMS standards)
--             'controlled_substance' (DEA schedules, state pharmacy board rules, PDMP)
CREATE TABLE core_org.state_rulebooks (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    state_code      CHAR(2) NOT NULL,                    -- e.g., 'ID', 'OH', 'WA'
    rule_category   TEXT NOT NULL CHECK (rule_category IN ('assessment', 'controlled_substance')),
    version_tag     TEXT NOT NULL,                       -- e.g., '2025-Q1', 'DEA-2025-001', 'CMS-483.71-2024'
    effective_date  DATE NOT NULL,
    source_citation TEXT NOT NULL,                       -- e.g., '42 CFR § 483.71', '21 CFR Part 1308', 'ID Admin Code 16.03.22'
    source_url      TEXT,                                -- Official source URL for verification
    rules_jsonb     JSONB NOT NULL DEFAULT '{}',         -- Structured rules for programmatic evaluation
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (state_code, rule_category, version_tag)
);

-- Indexes for rulebook lookups
CREATE INDEX idx_state_rulebooks_state_category ON core_org.state_rulebooks (state_code, rule_category, is_active);
CREATE INDEX idx_state_rulebooks_effective ON core_org.state_rulebooks (effective_date DESC);

-- =============================================================================
-- SCHEMA: core_ai (Regulatory Updates Staging Queue)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS core_ai;

-- Regulatory Updates: Watchdog-discovered changes staged for human review
CREATE TABLE core_ai.regulatory_updates (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    state_code          CHAR(2) NOT NULL,
    watchdog_type       TEXT NOT NULL CHECK (watchdog_type IN ('state_assessment', 'controlled_substance')),
    summary             TEXT NOT NULL,                   -- Human-readable summary of the change
    diff_jsonb          JSONB NOT NULL DEFAULT '{}',     -- Structured diff: {added: [], removed: [], modified: []}
    source_citation     TEXT,                            -- Regulatory citation of the change
    source_url          TEXT,                            -- URL to official notice
    status              TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'adopted', 'dismissed')),
    reviewed_by         UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    reviewed_at         TIMESTAMPTZ,
    review_notes        TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX idx_regulatory_updates_state_status ON core_ai.regulatory_updates (state_code, status);
CREATE INDEX idx_regulatory_updates_watchdog ON core_ai.regulatory_updates (watchdog_type, created_at DESC);

-- =============================================================================
-- SCHEMA: clinical_emar (Controlled Substance Schedule Overrides)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS clinical_emar;

-- Controlled Overrides: Clinician-initiated schedule reclassification for a facility
-- Used when state rules change ahead of scheduled watchdog sync
CREATE TABLE clinical_emar.controlled_overrides (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    medication_rxcui    TEXT NOT NULL,                   -- RxNorm CUI for precise identification
    medication_name     TEXT NOT NULL,                   -- Human-readable name
    state_code          CHAR(2) NOT NULL,
    default_schedule    TEXT NOT NULL,                   -- Current system schedule (e.g., 'C-II', 'Legend', 'OTC')
    override_schedule   TEXT NOT NULL,                   -- New schedule per state rule (e.g., 'C-V', 'Schedule V')
    clinical_reason     TEXT NOT NULL,                   -- Mandatory justification
    clinician_id        UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    witness_id          UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    signed_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at          TIMESTAMPTZ,                     -- Optional: auto-expire when rulebook syncs
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Segregation of Duties: Clinician cannot be their own witness for schedule overrides
    CONSTRAINT chk_sod_override_witness CHECK (clinician_id <> witness_id)
);

CREATE UNIQUE INDEX ix_controlled_overrides_active_unique ON clinical_emar.controlled_overrides (facility_id, medication_rxcui, state_code) WHERE is_active;

-- Indexes
CREATE INDEX idx_controlled_overrides_facility ON clinical_emar.controlled_overrides (facility_id, is_active);
CREATE INDEX idx_controlled_overrides_medication ON clinical_emar.controlled_overrides (medication_rxcui, state_code);
CREATE INDEX idx_controlled_overrides_clinician ON clinical_emar.controlled_overrides (clinician_id, signed_at DESC);

-- =============================================================================
-- ENABLE ROW LEVEL SECURITY
-- =============================================================================
ALTER TABLE core_org.state_rulebooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_ai.regulatory_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.controlled_overrides ENABLE ROW LEVEL SECURITY;

-- Force RLS for table owners (defense in depth)
ALTER TABLE core_org.state_rulebooks FORCE ROW LEVEL SECURITY;
ALTER TABLE core_ai.regulatory_updates FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.controlled_overrides FORCE ROW LEVEL SECURITY;

-- =============================================================================
-- RLS POLICIES: core_org.state_rulebooks
-- =============================================================================
-- Tenant-scoped read: Users see rulebooks for their org's facility states
CREATE POLICY pol_state_rulebooks_tenant_read ON core_org.state_rulebooks
    FOR SELECT
    USING (
        state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
    );

-- Tenant admin rulebook writes (insert + update), restricted to org_admin / super_admin
CREATE POLICY pol_state_rulebooks_tenant_insert ON core_org.state_rulebooks
    FOR INSERT
    WITH CHECK (
        state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin')
    );

CREATE POLICY pol_state_rulebooks_tenant_update ON core_org.state_rulebooks
    FOR UPDATE
    USING (
        state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin')
    )
    WITH CHECK (
        state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin')
    );

-- =============================================================================
-- RLS POLICIES: core_ai.regulatory_updates
-- =============================================================================
-- Clinical staff and admins see pending/adopted updates for their tenant's states
CREATE POLICY pol_regulatory_updates_tenant_read ON core_ai.regulatory_updates
    FOR SELECT
    USING (
        state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna', 'med_aide', 'caregiver'
        )
    );

-- Watchdog system and admins can stage new updates (INSERT)
CREATE POLICY pol_regulatory_updates_insert ON core_ai.regulatory_updates
    FOR INSERT
    WITH CHECK (
        core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
        AND state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
    );

-- Watchdog system and admins can update existing updates (UPDATE)
CREATE POLICY pol_regulatory_updates_update ON core_ai.regulatory_updates
    FOR UPDATE
    USING (
        core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
        AND state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
    )
    WITH CHECK (
        core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
        AND state_code IN (
            SELECT DISTINCT f.state
            FROM core_org.facilities f
            WHERE f.org_id = core_tenancy.current_tenant_id()
              AND f.is_active
        )
    );

-- =============================================================================
-- RLS POLICIES: clinical_emar.controlled_overrides
-- =============================================================================
-- Facility-scoped: Clinical staff and admins see overrides for their facility
CREATE POLICY pol_controlled_overrides_tenant_read ON clinical_emar.controlled_overrides
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role(
            'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
            'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph'
        )
    );

-- Clinical staff (RN, LPN, NP, PA, MD, DO, RPh) can create overrides with witness
CREATE POLICY pol_controlled_overrides_create ON clinical_emar.controlled_overrides
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph')
        AND clinician_id = core_tenancy.current_user_id()
        AND witness_id <> clinician_id  -- Enforced by chk_sod_override_witness too
    );

-- Admins can deactivate/expire overrides
CREATE POLICY pol_controlled_overrides_admin_update ON clinical_emar.controlled_overrides
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
    );

-- =============================================================================
-- core_auth.users: stored shift-PIN hash for controlled-override witness verification
-- =============================================================================
ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS pin_hash TEXT;

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE
-- Explicit table-level grants only: SELECT, INSERT, UPDATE. DELETE is withheld.
-- =============================================================================
GRANT USAGE ON SCHEMA core_org TO symphony;
GRANT USAGE ON SCHEMA core_ai TO symphony;
GRANT USAGE ON SCHEMA clinical_emar TO symphony;

GRANT SELECT, INSERT, UPDATE ON core_org.state_rulebooks TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_ai.regulatory_updates TO symphony;
GRANT SELECT, INSERT, UPDATE ON clinical_emar.controlled_overrides TO symphony;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_org TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_ai TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA clinical_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_org GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_ai GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_org GRANT USAGE, SELECT ON SEQUENCES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_ai GRANT USAGE, SELECT ON SEQUENCES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- =============================================================================
-- AUDIT TRIGGERS (using core_audit.fn_audit_row_change from 001)
-- =============================================================================
CREATE TRIGGER trg_audit_state_rulebooks
AFTER INSERT OR UPDATE OR DELETE ON core_org.state_rulebooks
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_regulatory_updates
AFTER INSERT OR UPDATE OR DELETE ON core_ai.regulatory_updates
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_controlled_overrides
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.controlled_overrides
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- BASELINE RULEBOOK ENTRIES FOR ID, OH, WA
-- =============================================================================
DO $$
DECLARE
    v_org_id UUID;
    v_facility_id UUID;
BEGIN
    -- Get seeded facility to determine active states
    SELECT f.org_id, f.id INTO v_org_id, v_facility_id
    FROM core_org.facilities f
    JOIN core_org.organizations o ON o.id = f.org_id
    WHERE o.name = 'Willowbrook Community'
    LIMIT 1;

    -- If no seeded data, use defaults
    IF v_facility_id IS NULL THEN
        -- We'll insert with the states we know are active from seed
        v_org_id := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
        v_facility_id := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID;
    END IF;

    -- ============================================================
    -- FEDERAL BASELINE: DEA Controlled Substance Schedules (21 CFR Part 1308)
    -- ============================================================
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    -- Federal DEA baseline (applies to all states unless overridden)
    ('US', 'controlled_substance', 'DEA-2025-Baseline', '2025-01-01',
     '21 CFR Part 1308', 'https://www.deadiversion.usdoj.gov/21cfr/21usc/21usc.htm',
     '{
         "schedules": {
             "C-I": ["Heroin", "LSD", "Marijuana (Federal)", "MDMA", "Peyote"],
             "C-II": ["Oxycodone", "Morphine", "Fentanyl", "Hydromorphone", "Methadone", "Methylphenidate", "Amphetamine", "Dextroamphetamine"],
             "C-III": ["Buprenorphine", "Ketamine", "Testosterone", "Anabolic steroids", "Codeine combinations (<90mg)"],
             "C-IV": ["Alprazolam", "Clonazepam", "Diazepam", "Lorazepam", "Zolpidem", "Tramadol"],
             "C-V": ["Codeine preparations (<200mg/100ml)", "Diphenoxylate/Atropine", "Pregabalin", "Lacosamide"]
         },
         "pdmp_reporting_required": true,
         "pdmp_reporting_frequency": "24_hours",
         "electronic_prescribing_mandate": "C-II_and_above",
         "prescription_limits": {
             "C-II": {"max_days_supply": 30, "no_refills": true},
             "C-III": {"max_days_supply": 30, "max_refills": 5},
             "C-IV": {"max_days_supply": 30, "max_refills": 5},
             "C-V": {"max_days_supply": 30, "max_refills": 5}
         }
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    -- ============================================================
    -- FEDERAL BASELINE: CMS Facility Assessment Standards (42 CFR § 483.71)
    -- ============================================================
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    ('US', 'assessment', 'CMS-483.71-2024', '2024-10-01',
     '42 CFR § 483.71', 'https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-483/subpart-B/section-483.71',
     '{
         "assessment_types": {
             "comprehensive": {
                 "frequency_days": 365,
                 "required_elements": ["resident_rights", "admission_transfer_discharge", "quality_of_life", "nursing_services", "dietary_services", "physician_services", "specialized_rehab", "dental_services", "pharmacy_services", "infection_control", "physical_environment", "administration"]
             },
             "quarterly": {
                 "frequency_days": 92,
                 "required_elements": ["care_plan_review", "medication_review", "vital_signs_trends", "weight_changes", "skin_integrity", "falls_risk", "pain_management"]
             },
             "significant_change": {
                 "trigger": "significant_change_in_condition",
                 "required_elements": ["full_reassessment", "care_plan_revision", "interdisciplinary_team_review"]
             }
         },
         "memory_care_additional": {
             "behavioral_assessment": true,
             "wandering_risk": true,
             "elopement_prevention": true,
             "antipsychotic_review_frequency_days": 180
         },
         "skilled_nursing_additional": {
             "mra_review": true,
             "pdp_monitoring": true,
             "therapy_progress": true
         }
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    -- ============================================================
    -- IDAHO (ID) STATE-SPECIFIC RULES
    -- ============================================================
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    -- Idaho Assessment Rules (IDAPA 16.03.22)
    ('ID', 'assessment', 'IDAPA-16.03.22-2024', '2024-07-01',
     'IDAPA 16.03.22', 'https://adminrules.idaho.gov/rules/current/16/160322.pdf',
     '{
         "assessment_types": {
             "comprehensive": {
                 "frequency_days": 365,
                 "required_elements": ["resident_rights", "admission_transfer_discharge", "quality_of_life", "nursing_services", "dietary_services", "physician_services", "pharmacy_services", "infection_control", "physical_environment", "administration", "emergency_preparedness"]
             },
             "quarterly": {
                 "frequency_days": 92,
                 "required_elements": ["care_plan_review", "medication_review", "vital_signs_trends", "weight_changes", "skin_integrity", "falls_risk", "pain_management", "behavioral_health_screening"]
             }
         },
         "memory_care_additional": {
             "behavioral_assessment": true,
             "wandering_risk": true,
             "elopement_prevention": true,
             "secure_unit_requirements": true,
             "antipsychotic_review_frequency_days": 180,
             "dementia_specific_training_hours": 8
         },
         "assisted_living_additional": {
             "negotiated_service_agreement": true,
             "medication_management_assessment": true,
             "respite_care_standards": true
         }
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    -- Idaho Controlled Substance Rules (ID Board of Pharmacy)
    -- Idaho follows federal DEA schedules but adds Gabapentin to Schedule V (effective 2023)
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    ('ID', 'controlled_substance', 'ID-BOP-2024', '2024-01-01',
     'ID Code § 37-2705, IDAPA 27.01.01', 'https://bop.idaho.gov/laws-rules/',
     '{
         "schedule_v_additions": ["Gabapentin", "Pregabalin"],
         "pdmp_name": "Idaho Prescription Monitoring Program",
         "pdmp_reporting_frequency": "24_hours",
         "pdmp_reporting_exceptions": ["C-V_non_opioid"],
         "electronic_prescribing_mandate": "C-II_and_above",
         "prescription_limits": {
             "C-II": {"max_days_supply": 30, "no_refills": true, "partial_fills_allowed": false},
             "C-III": {"max_days_supply": 30, "max_refills": 5},
             "C-IV": {"max_days_supply": 30, "max_refills": 5},
             "C-V": {"max_days_supply": 30, "max_refills": 5, "gabapentin_reporting": true}
         },
         "naloxone_co_prescribing": {
             "required_mme_threshold": 50,
             "required_for_benzodiazepine_concurrent": true
         }
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    -- ============================================================
    -- OHIO (OH) STATE-SPECIFIC RULES
    -- ============================================================
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    -- Ohio Assessment Rules (OAC 3701-17)
    ('OH', 'assessment', 'OAC-3701-17-2024', '2024-07-01',
     'OAC 3701-17', 'https://codes.ohio.gov/ohio-administrative-code/rule-3701-17',
     '{
         "assessment_types": {
             "comprehensive": {
                 "frequency_days": 365,
                 "required_elements": ["resident_rights", "admission_transfer_discharge", "quality_of_life", "nursing_services", "dietary_services", "physician_services", "specialized_rehab", "dental_services", "pharmacy_services", "infection_control", "physical_environment", "administration", "emergency_preparedness", "abuse_prevention"]
             },
             "quarterly": {
                 "frequency_days": 92,
                 "required_elements": ["care_plan_review", "medication_review", "vital_signs_trends", "weight_changes", "skin_integrity", "falls_risk", "pain_management", "behavioral_health_screening", "nutritional_status"]
             }
         },
         "memory_care_additional": {
             "behavioral_assessment": true,
             "wandering_risk": true,
             "elopement_prevention": true,
             "special_care_unit_standards": true,
             "antipsychotic_review_frequency_days": 180,
             "dementia_training_hours_initial": 8,
             "dementia_training_hours_annual": 4
         }
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    -- Ohio Controlled Substance Rules (OAC 4729)
    -- Ohio adds Gabapentin to Schedule V and has OARRS PDMP
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    ('OH', 'controlled_substance', 'OAC-4729-2024', '2024-01-01',
     'ORC 4729, OAC 4729', 'https://www.pharmacy.ohio.gov/LawsRules.aspx',
     '{
         "schedule_v_additions": ["Gabapentin", "Pregabalin"],
         "pdmp_name": "Ohio Automated Rx Reporting System (OARRS)",
         "pdmp_reporting_frequency": "real_time",
         "pdmp_query_mandate": "before_prescribing_C-II_C-III_C-IV",
         "electronic_prescribing_mandate": "all_controlled_substances",
         "prescription_limits": {
             "C-II": {"max_days_supply": 30, "no_refills": true, "partial_fills_allowed": false, "mme_daily_limit": 50},
             "C-III": {"max_days_supply": 30, "max_refills": 5},
             "C-IV": {"max_days_supply": 30, "max_refills": 5},
             "C-V": {"max_days_supply": 30, "max_refills": 5, "gabapentin_reporting": true}
         },
         "naloxone_co_prescribing": {
             "required_mme_threshold": 50,
             "required_for_benzodiazepine_concurrent": true,
             "required_for_history_of_overdose": true
         },
         "opioid_prescribing_guidelines": "Ohio_Guidelines_2022"
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    -- ============================================================
    -- WASHINGTON (WA) STATE-SPECIFIC RULES
    -- ============================================================
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    -- Washington Assessment Rules (WAC 388-78A / 388-97)
    ('WA', 'assessment', 'WAC-388-78A-2024', '2024-07-01',
     'WAC 388-78A, WAC 388-97', 'https://apps.leg.wa.gov/wac/default.aspx?cite=388-78A',
     '{
         "assessment_types": {
             "comprehensive": {
                 "frequency_days": 365,
                 "required_elements": ["resident_rights", "admission_transfer_discharge", "quality_of_life", "nursing_services", "dietary_services", "physician_services", "specialized_rehab", "dental_services", "pharmacy_services", "infection_control", "physical_environment", "administration", "emergency_preparedness", "abuse_prevention", "cultural_competency"]
             },
             "quarterly": {
                 "frequency_days": 92,
                 "required_elements": ["care_plan_review", "medication_review", "vital_signs_trends", "weight_changes", "skin_integrity", "falls_risk", "pain_management", "behavioral_health_screening", "nutritional_status", "advance_directives_review"]
             }
         },
         "memory_care_additional": {
             "behavioral_assessment": true,
             "wandering_risk": true,
             "elopement_prevention": true,
             "specialty_care_unit_requirements": true,
             "antipsychotic_review_frequency_days": 180,
             "dementia_training_hours_initial": 10,
             "dementia_training_hours_annual": 5
         },
         "enhanced_services_facility": {
             "behavioral_health_integration": true,
             "peer_support_services": true
         }
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    -- Washington Controlled Substance Rules (WAC 246-919 / RCW 69.50)
    -- WA has PMP AWARxE, adds Gabapentin to Schedule V, strict opioid rules
    INSERT INTO core_org.state_rulebooks (state_code, rule_category, version_tag, effective_date, source_citation, source_url, rules_jsonb)
    VALUES
    ('WA', 'controlled_substance', 'WAC-246-919-2024', '2024-01-01',
     'RCW 69.50, WAC 246-919', 'https://www.doh.wa.gov/LicensesPermitsandCertificates/ProfessionsNewReneworUpdate/Professions/Pharmacist/LawsRules',
     '{
         "schedule_v_additions": ["Gabapentin", "Pregabalin"],
         "pdmp_name": "Washington Prescription Monitoring Program (PMP AWARxE)",
         "pdmp_reporting_frequency": "real_time",
         "pdmp_query_mandate": "before_prescribing_all_controlled",
         "electronic_prescribing_mandate": "all_controlled_substances",
         "prescription_limits": {
             "C-II": {"max_days_supply": 30, "no_refills": true, "partial_fills_allowed": true, "mme_daily_limit": 60, "acute_pain_max_days": 7},
             "C-III": {"max_days_supply": 30, "max_refills": 5},
             "C-IV": {"max_days_supply": 30, "max_refills": 5},
             "C-V": {"max_days_supply": 30, "max_refills": 5, "gabapentin_reporting": true}
         },
         "naloxone_co_prescribing": {
             "required_mme_threshold": 50,
             "required_for_benzodiazepine_concurrent": true,
             "required_for_history_of_overdose": true,
             "required_for_opioid_use_disorder": true
         },
         "opioid_prescribing_rules": "WA_Opioid_Rules_2023",
         "chronic_pain_agreement_required": true
     }')
    ON CONFLICT (state_code, rule_category, version_tag) DO NOTHING;

    RAISE NOTICE 'Seeded baseline rulebooks for US, ID, OH, WA';
END $$;