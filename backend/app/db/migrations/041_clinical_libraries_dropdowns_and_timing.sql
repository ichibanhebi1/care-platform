-- 041_clinical_libraries_dropdowns_and_timing.sql
-- Symphony (care-platform) — Track 2: Clinical Order Libraries, Custom Dropdowns,
-- Liberal Timing Setups & Missouri CSR (2026-06-30) PRN Validation Columns
--
-- 1. Creates core_emar.clinical_order_templates (Corporate-first inheritable order library).
-- 2. Creates core_emar.custom_dropdown_options (Corporate-inheritable, facility-extensible picklists).
-- 3. Adds liberal timing & Missouri CSR PRN columns to core_emar.medication_orders.
-- 4. Enables PostgreSQL RLS + core_audit.fn_audit_row_change() triggers on both new tables.
-- 5. Seeds Willowbrook Main Campus (FAC-10001) with 4 realistic templates + starter dropdown sets.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Clinical Order Templates (core_emar.clinical_order_templates)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.clinical_order_templates (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                    UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id               UUID NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    template_name             TEXT NOT NULL,
    category                  TEXT NOT NULL
        CHECK (category IN ('medication', 'prn', 'treatment', 'sliding_scale', 'supplement')),
    medication_name           TEXT NOT NULL,
    strength                  TEXT NULL,
    dose                      TEXT NULL,
    route                     TEXT NULL,
    frequency                 TEXT NULL,
    timing_mode               TEXT NOT NULL DEFAULT 'standard'
        CHECK (timing_mode IN ('standard', 'liberal', 'strict_time_critical')),
    liberal_window_before_min INT NULL,
    liberal_window_after_min  INT NULL,
    default_prn_indication    TEXT NULL,
    default_prn_max_frequency TEXT NULL,
    hold_parameters_json      JSONB NULL,
    instructions              TEXT NULL,
    is_active                 BOOLEAN NOT NULL DEFAULT TRUE,
    created_by                UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_clinical_order_templates_org_fac_active
    ON core_emar.clinical_order_templates (org_id, facility_id, is_active);

CREATE INDEX IF NOT EXISTS ix_clinical_order_templates_category
    ON core_emar.clinical_order_templates (org_id, category)
    WHERE is_active = TRUE;

-- ---------------------------------------------------------------------------
-- 2. Custom Dropdown Options (core_emar.custom_dropdown_options)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.custom_dropdown_options (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id   UUID NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    list_type     TEXT NOT NULL
        CHECK (list_type IN (
            'hold_reason',
            'prn_indication',
            'refusal_reason',
            'late_reason',
            'waste_reason',
            'route',
            'administration_site'
        )),
    code          TEXT NOT NULL,
    label         TEXT NOT NULL,
    sort_order    INT NOT NULL DEFAULT 100,
    requires_note BOOLEAN NOT NULL DEFAULT FALSE,
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_custom_dropdown_options_scope_code
    ON core_emar.custom_dropdown_options (
        org_id,
        COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'::UUID),
        list_type,
        code
    );

CREATE INDEX IF NOT EXISTS ix_custom_dropdown_options_lookup
    ON core_emar.custom_dropdown_options (org_id, list_type, is_active, sort_order);

-- ---------------------------------------------------------------------------
-- 3. Liberal Timing & Missouri CSR PRN Columns on core_emar.medication_orders
-- ---------------------------------------------------------------------------
ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS timing_mode TEXT NOT NULL DEFAULT 'standard';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_medication_orders_timing_mode'
          AND conrelid = 'core_emar.medication_orders'::regclass
    ) THEN
        ALTER TABLE core_emar.medication_orders
            ADD CONSTRAINT chk_medication_orders_timing_mode
            CHECK (timing_mode IN ('standard', 'liberal', 'strict_time_critical'));
    END IF;
END $$;

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS liberal_window_before_min INT NULL;

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS liberal_window_after_min INT NULL;

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS prn_max_frequency TEXT NULL;

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS prn_reason_for_admin TEXT NULL;

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS template_id UUID NULL REFERENCES core_emar.clinical_order_templates(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- 4. Row-Level Security (RLS) & Mandatory Audit Triggers (AGENTS.md §4)
-- ---------------------------------------------------------------------------
ALTER TABLE core_emar.clinical_order_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.custom_dropdown_options ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_tbl TEXT;
    v_pol TEXT;
    v_trg TEXT;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY['clinical_order_templates', 'custom_dropdown_options']
    LOOP
        v_pol := 'pol_' || v_tbl || '_tenant';
        IF NOT EXISTS (
            SELECT 1 FROM pg_policies
            WHERE schemaname = 'core_emar' AND tablename = v_tbl AND policyname = v_pol
        ) THEN
            EXECUTE format(
                'CREATE POLICY %I ON core_emar.%I
                 USING (
                     org_id = core_tenancy.current_tenant_id()
                     OR core_tenancy.has_role(''super_admin'')
                     OR core_tenancy.has_role(''platform_super_admin'')
                 )
                 WITH CHECK (
                     org_id = core_tenancy.current_tenant_id()
                     OR core_tenancy.has_role(''super_admin'')
                     OR core_tenancy.has_role(''platform_super_admin'')
                 )',
                v_pol,
                v_tbl
            );
        END IF;

        IF EXISTS (
            SELECT 1
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
        ) THEN
            v_trg := 'trg_audit_' || v_tbl;
            IF NOT EXISTS (
                SELECT 1 FROM pg_trigger t
                JOIN pg_class c ON c.oid = t.tgrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'core_emar' AND c.relname = v_tbl AND t.tgname = v_trg
            ) THEN
                EXECUTE format(
                    'CREATE TRIGGER %I
                     AFTER INSERT OR UPDATE OR DELETE ON core_emar.%I
                     FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change()',
                    v_trg,
                    v_tbl
                );
            END IF;
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Idempotent Seed for Willowbrook Main Campus (FAC-10001)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_fac_id UUID;
    v_org_id UUID;
BEGIN
    SELECT id, org_id INTO v_fac_id, v_org_id
    FROM core_org.facilities
    WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID OR fac_code = 'FAC-10001'
    LIMIT 1;

    IF v_fac_id IS NULL THEN
        RETURN;
    END IF;

    -- 4 Realistic Clinical Order Templates
    INSERT INTO core_emar.clinical_order_templates (
        id, org_id, facility_id, template_name, category,
        medication_name, strength, dose, route, frequency,
        timing_mode, liberal_window_before_min, liberal_window_after_min,
        default_prn_indication, default_prn_max_frequency,
        hold_parameters_json, instructions
    )
    VALUES
        (
            'c4100000-0000-0000-0000-000000000001'::UUID,
            v_org_id, NULL, 'Acetaminophen 500 mg PRN Pain/Fever', 'prn',
            'Acetaminophen', '500 mg', '1–2 tablets (500–1000 mg)', 'PO', 'q6h PRN',
            'standard', NULL, NULL,
            'Mild to moderate pain (1–5/10) or fever >= 100.4°F', 'Max 3,000 mg per 24 hours (q6h)',
            NULL, 'Document pain score or temperature prior to administration and 60-minute follow-up.'
        ),
        (
            'c4100000-0000-0000-0000-000000000002'::UUID,
            v_org_id, NULL, 'Lisinopril 10 mg Daily w/ BP Hold', 'medication',
            'Lisinopril', '10 mg', '1 tablet (10 mg)', 'PO', 'QD',
            'standard', NULL, NULL,
            NULL, NULL,
            '{"metric": "bp_systolic", "operator": "<", "threshold": 100, "free_text": "Hold if SBP < 100 mmHg or HR < 60 bpm"}'::jsonb,
            'Check blood pressure prior to administration. Hold and notify MD if SBP < 100.'
        ),
        (
            'c4100000-0000-0000-0000-000000000003'::UUID,
            v_org_id, NULL, 'Vitamin D3 2000 IU Liberal Timing', 'supplement',
            'Cholecalciferol (Vitamin D3)', '2000 IU', '1 softgel (2000 IU)', 'PO', 'QD',
            'liberal', 120, 120,
            NULL, NULL,
            NULL, 'Give with morning or midday meal (±120 min liberal pass window).'
        ),
        (
            'c4100000-0000-0000-0000-000000000004'::UUID,
            v_org_id, NULL, 'Carbidopa-Levodopa Time-Critical (±30m)', 'medication',
            'Carbidopa-Levodopa', '25-100 mg', '1 tablet', 'PO', 'TID',
            'strict_time_critical', 30, 30,
            NULL, NULL,
            NULL, 'TIME-CRITICAL Parkinson therapy: administer strictly within ±30 minutes of scheduled time.'
        )
    ON CONFLICT (id) DO NOTHING;

    -- Starter Custom Dropdown Options (Corporate scope)
    INSERT INTO core_emar.custom_dropdown_options (org_id, facility_id, list_type, code, label, sort_order, requires_note)
    VALUES
        -- Hold Reasons
        (v_org_id, NULL, 'hold_reason', 'VITAL_OUT_OF_RANGE', 'Vital sign outside hold parameters', 10, TRUE),
        (v_org_id, NULL, 'hold_reason', 'RESIDENT_NPO', 'Resident NPO / fasting for procedure', 20, FALSE),
        (v_org_id, NULL, 'hold_reason', 'MD_HOLD_ORDER', 'Held per physician/NP order', 30, TRUE),
        (v_org_id, NULL, 'hold_reason', 'RESIDENT_OUT_OF_BUILDING', 'Resident out of facility / LOA', 40, FALSE),
        -- PRN Indications
        (v_org_id, NULL, 'prn_indication', 'PAIN_MILD_MOD', 'Pain (Mild to Moderate, 1–5/10)', 10, TRUE),
        (v_org_id, NULL, 'prn_indication', 'PAIN_SEVERE', 'Pain (Severe, 6–10/10)', 20, TRUE),
        (v_org_id, NULL, 'prn_indication', 'FEVER', 'Fever (>= 100.4°F / 38.0°C)', 30, TRUE),
        (v_org_id, NULL, 'prn_indication', 'ANXIETY_AGITATION', 'Acute Anxiety / Agitation', 40, TRUE),
        (v_org_id, NULL, 'prn_indication', 'NAUSEA', 'Nausea / Vomiting', 50, FALSE),
        -- Refusal Reasons
        (v_org_id, NULL, 'refusal_reason', 'VERBAL_REFUSAL', 'Resident verbally declined dose', 10, FALSE),
        (v_org_id, NULL, 'refusal_reason', 'SLEEPING_DECLINED', 'Resident sleeping / declined to wake', 20, FALSE),
        (v_org_id, NULL, 'refusal_reason', 'UPSET_STOMACH', 'Resident reports nausea / upset stomach', 30, TRUE),
        -- Late Reasons
        (v_org_id, NULL, 'late_reason', 'EMERGENCY_TRIAGE', 'Unit clinical emergency / fall triage', 10, TRUE),
        (v_org_id, NULL, 'late_reason', 'RESIDENT_ACTIVITY', 'Resident at therapy / off-unit activity', 20, FALSE),
        (v_org_id, NULL, 'late_reason', 'PHARMACY_DELIVERY', 'Awaiting pharmacy STAT / cycle delivery', 30, TRUE)
    ON CONFLICT DO NOTHING;
END $$;

COMMIT;
