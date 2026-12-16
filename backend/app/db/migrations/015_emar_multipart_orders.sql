-- backend/app/db/migrations/015_emar_multipart_orders.sql
-- Step 10D-A: Multi-Part / Multi-TQ1 Medication Order Parts with Per-Part Instructions
-- and Start/End Dates — Migration 015
-- PostgreSQL 16 | Requires: migrations 001-014 applied first

-- =============================================================================
-- core_emar.medication_order_parts — Multi-part (TQ1) medication order parts
-- =============================================================================
CREATE TABLE IF NOT EXISTS core_emar.medication_order_parts (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    order_id            UUID NOT NULL REFERENCES core_emar.medication_orders(id) ON DELETE CASCADE,
    part_number         INT NOT NULL DEFAULT 1,
    tq1_sequence        INT NOT NULL DEFAULT 1,
    part_label          VARCHAR(120) NOT NULL,
    part_type           VARCHAR(24) NOT NULL DEFAULT 'scheduled'
        CHECK (part_type IN ('scheduled', 'prn', 'titration', 'sliding_scale')),
    dose                VARCHAR(80) NOT NULL,
    frequency           VARCHAR(80) NOT NULL,
    scheduled_times     JSONB NOT NULL DEFAULT '[]'::jsonb,
    part_instructions   TEXT NOT NULL,
    prn_indication      VARCHAR(160) NULL,
    start_date          DATE NOT NULL DEFAULT CURRENT_DATE,
    end_date            DATE NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'upcoming', 'completed', 'held', 'discontinued')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (order_id, part_number)
);

CREATE INDEX IF NOT EXISTS ix_medication_order_parts_order
    ON core_emar.medication_order_parts (order_id);
CREATE INDEX IF NOT EXISTS ix_medication_order_parts_facility
    ON core_emar.medication_order_parts (facility_id);
CREATE INDEX IF NOT EXISTS ix_medication_order_parts_part_type
    ON core_emar.medication_order_parts (part_type);

-- =============================================================================
-- Add rx_number to medication_orders and inbound_pharmacy_orders
-- =============================================================================
ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS rx_number VARCHAR(64) NULL;

ALTER TABLE core_emar.inbound_pharmacy_orders
    ADD COLUMN IF NOT EXISTS rx_number VARCHAR(64) NULL;

CREATE INDEX IF NOT EXISTS ix_medication_orders_rx_number
    ON core_emar.medication_orders (rx_number);
CREATE INDEX IF NOT EXISTS ix_inbound_pharmacy_orders_rx_number
    ON core_emar.inbound_pharmacy_orders (rx_number);

-- =============================================================================
-- Add order_part_id to med_administrations
-- =============================================================================
ALTER TABLE core_emar.med_administrations
    ADD COLUMN IF NOT EXISTS order_part_id UUID NULL
        REFERENCES core_emar.medication_order_parts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_med_administrations_order_part
    ON core_emar.med_administrations (order_part_id);

-- =============================================================================
-- RLS, grants, and audit trigger on medication_order_parts
-- =============================================================================
ALTER TABLE core_emar.medication_order_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.medication_order_parts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_medication_order_parts_tenant ON core_emar.medication_order_parts;
CREATE POLICY pol_medication_order_parts_tenant ON core_emar.medication_order_parts
    FOR ALL
    USING (org_id = core_tenancy.current_tenant_id())
    WITH CHECK (org_id = core_tenancy.current_tenant_id());

GRANT USAGE ON SCHEMA core_emar TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_emar.medication_order_parts TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

DROP TRIGGER IF EXISTS trg_audit_medication_order_parts ON core_emar.medication_order_parts;
CREATE TRIGGER trg_audit_medication_order_parts
AFTER INSERT OR UPDATE OR DELETE ON core_emar.medication_order_parts
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- Backfill Part 1 for every existing medication_orders row without child parts
-- =============================================================================
DO $$
DECLARE
    v_order RECORD;
    v_part UUID;
BEGIN
    FOR v_order IN
        SELECT mo.id, mo.org_id, mo.facility_id, mo.medication_name, mo.strength,
               mo.dosage, mo.route, mo.frequency, mo.schedules, mo.start_date,
               mo.end_date, mo.status, mo.order_type, mo.vitals_hold_rule,
               mo.instructions
        FROM core_emar.medication_orders mo
        WHERE NOT EXISTS (
            SELECT 1 FROM core_emar.medication_order_parts mop
            WHERE mop.order_id = mo.id
        )
    LOOP
        v_part := gen_random_uuid();
        INSERT INTO core_emar.medication_order_parts (
            id, org_id, facility_id, order_id, part_number, tq1_sequence,
            part_label, part_type, dose, frequency, scheduled_times,
            part_instructions, prn_indication, start_date, end_date, status,
            created_at, updated_at
        ) VALUES (
            v_part, v_order.org_id, v_order.facility_id, v_order.id,
            1, 1,
            'Part 1', v_order.order_type,
            v_order.strength || ' ' || v_order.dosage, v_order.frequency,
            COALESCE(v_order.schedules, '[]'::jsonb),
            COALESCE(v_order.instructions, 'Administer as prescribed.'),
            NULL, v_order.start_date, v_order.end_date,
            v_order.status, NOW(), NOW()
        );
    END LOOP;
END $$;

-- =============================================================================
-- Seed active clinical orders across ALL Willowbrook clinical facilities
-- that currently have 0 active medication orders
-- =============================================================================
DO $$
DECLARE
    v_willow_org UUID := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID;
    v_don UUID := 'a1111111-2222-3333-4444-555555555555'::UUID;
    v_rx_tramadol UUID := gen_random_uuid();
    v_rx_prednisone UUID := gen_random_uuid();
    v_part_tramadol_routine UUID := gen_random_uuid();
    v_part_tramadol_prn UUID := gen_random_uuid();
    v_part_pred_step1 UUID := gen_random_uuid();
    v_part_pred_step2 UUID := gen_random_uuid();
    v_part_pred_step3 UUID := gen_random_uuid();
    v_inbound_tramadol UUID := gen_random_uuid();
    v_inbound_prednisone UUID := gen_random_uuid();
    v_fac RECORD;
    v_resident UUID;
BEGIN
    -- For each clinical facility in Willowbrook with 0 active orders,
    -- seed realistic medication orders and inbound HL7 items.
    FOR v_fac IN
        SELECT f.id AS facility_id
        FROM core_org.facilities f
        WHERE f.org_id = v_willow_org
          AND f.clinical_enabled = true
          AND f.is_active = true
          AND NOT EXISTS (
              SELECT 1 FROM core_emar.medication_orders mo
              WHERE mo.facility_id = f.id AND mo.status = 'active'
          )
    LOOP
        -- Get any resident at this facility (or use SYNTH-0001 if at Main Campus)
        SELECT id INTO v_resident
        FROM core_census.residents
        WHERE facility_id = v_fac.facility_id
        LIMIT 1;

        -- If no resident at this facility, skip (need a resident to link orders to)
        IF v_resident IS NULL THEN
            CONTINUE;
        END IF;

        -- ---- RX-440812: Tramadol HCl 50 mg Tablet (DEA C-IV) - Routine + PRN ----
        INSERT INTO core_emar.medication_orders (
            id, org_id, facility_id, resident_id, rx_number, order_source,
            medication_name, ndc, strength, dosage, route, frequency,
            order_type, schedules, sliding_scale, vitals_hold_rule,
            is_controlled, dea_schedule, instructions, prescriber_name,
            start_date, end_date, status, signed_off_by, signed_off_at, created_by
        ) VALUES (
            v_rx_tramadol, v_willow_org, v_fac.facility_id, v_resident,
            'RX-440812', 'manual_entry',
            'Tramadol HCl', '000093-0058-01', '50 mg', '1 tablet', 'PO', 'twice daily',
            'scheduled',
            '["08:00", "20:00"]'::jsonb,
            NULL,
            '{"metric": "sbp", "operator": "<", "threshold": 90}'::jsonb,
            TRUE, 'C-IV',
            'Take 1 tablet (50 mg) by mouth twice daily for chronic osteoarthritis pain. Do not exceed 8 tablets per day.',
            'Dr. Eleanor Vance, MD', CURRENT_DATE - 3, CURRENT_DATE + 27,
            'active', v_don, NOW(), v_don
        );

        -- Part 1: TQ1-1 Routine
        INSERT INTO core_emar.medication_order_parts (
            id, org_id, facility_id, order_id, part_number, tq1_sequence,
            part_label, part_type, dose, frequency, scheduled_times,
            part_instructions, prn_indication, start_date, end_date, status,
            created_at, updated_at
        ) VALUES (
            v_part_tramadol_routine, v_willow_org, v_fac.facility_id, v_rx_tramadol,
            1, 1,
            'TQ1-1 Routine', 'scheduled',
            '50 mg', 'twice daily',
            '["08:00", "20:00"]'::jsonb,
            'Take 1 tablet (50 mg) by mouth twice daily at 08:00 and 20:00 for chronic osteoarthritis pain.',
            NULL, CURRENT_DATE - 3, CURRENT_DATE + 27,
            'active', NOW(), NOW()
        );

        -- Part 2: TQ1-2 PRN
        INSERT INTO core_emar.medication_order_parts (
            id, org_id, facility_id, order_id, part_number, tq1_sequence,
            part_label, part_type, dose, frequency, scheduled_times,
            part_instructions, prn_indication, start_date, end_date, status,
            created_at, updated_at
        ) VALUES (
            v_part_tramadol_prn, v_willow_org, v_fac.facility_id, v_rx_tramadol,
            2, 2,
            'TQ1-2 PRN', 'prn',
            '50 mg', 'every 6 hours as needed',
            '[]'::jsonb,
            'Take 1 tablet (50 mg) by mouth every 6 hours as needed for breakthrough pain > 5/10 (Max 4 tablets/24h).',
            'Breakthrough pain > 5/10', CURRENT_DATE - 3, CURRENT_DATE + 11,
            'active', NOW(), NOW()
        );

        -- ---- RX-440915: Prednisone 10 mg Tablet - 3-Step Titration ----
        INSERT INTO core_emar.medication_orders (
            id, org_id, facility_id, resident_id, rx_number, order_source,
            medication_name, ndc, strength, dosage, route, frequency,
            order_type, schedules, sliding_scale, vitals_hold_rule,
            is_controlled, dea_schedule, instructions, prescriber_name,
            start_date, end_date, status, signed_off_by, signed_off_at, created_by
        ) VALUES (
            v_rx_prednisone, v_willow_org, v_fac.facility_id, v_resident,
            'RX-440915', 'manual_entry',
            'Prednisone', '000054-0018-25', '10 mg', '1-3 tablets', 'PO', 'daily',
            'scheduled',
            '["08:00"]'::jsonb,
            NULL,
            NULL,
            FALSE, NULL,
            '3-step titration: 30 mg days 1-5, 20 mg days 6-10, 10 mg days 11-15. Take with breakfast.',
            'Dr. Robert Chen, MD', CURRENT_DATE - 2, CURRENT_DATE + 12,
            'active', v_don, NOW(), v_don
        );

        -- Part 1: TQ1-1 Days 1-5 Active (30 mg)
        INSERT INTO core_emar.medication_order_parts (
            id, org_id, facility_id, order_id, part_number, tq1_sequence,
            part_label, part_type, dose, frequency, scheduled_times,
            part_instructions, prn_indication, start_date, end_date, status,
            created_at, updated_at
        ) VALUES (
            v_part_pred_step1, v_willow_org, v_fac.facility_id, v_rx_prednisone,
            1, 1,
            'TQ1-1 Days 1-5', 'titration',
            '30 mg', 'daily',
            '["08:00"]'::jsonb,
            'Take 3 tablets (30 mg) by mouth every morning at 08:00 with breakfast.',
            NULL, CURRENT_DATE - 2, CURRENT_DATE + 2,
            'active', NOW(), NOW()
        );

        -- Part 2: TQ1-2 Days 6-10 Upcoming (20 mg)
        INSERT INTO core_emar.medication_order_parts (
            id, org_id, facility_id, order_id, part_number, tq1_sequence,
            part_label, part_type, dose, frequency, scheduled_times,
            part_instructions, prn_indication, start_date, end_date, status,
            created_at, updated_at
        ) VALUES (
            v_part_pred_step2, v_willow_org, v_fac.facility_id, v_rx_prednisone,
            2, 2,
            'TQ1-2 Days 6-10', 'titration',
            '20 mg', 'daily',
            '["08:00"]'::jsonb,
            'Take 2 tablets (20 mg) by mouth every morning at 08:00 with breakfast.',
            NULL, CURRENT_DATE + 3, CURRENT_DATE + 7,
            'upcoming', NOW(), NOW()
        );

        -- Part 3: TQ1-3 Days 11-15 Upcoming (10 mg)
        INSERT INTO core_emar.medication_order_parts (
            id, org_id, facility_id, order_id, part_number, tq1_sequence,
            part_label, part_type, dose, frequency, scheduled_times,
            part_instructions, prn_indication, start_date, end_date, status,
            created_at, updated_at
        ) VALUES (
            v_part_pred_step3, v_willow_org, v_fac.facility_id, v_rx_prednisone,
            3, 3,
            'TQ1-3 Days 11-15', 'titration',
            '10 mg', 'daily',
            '["08:00"]'::jsonb,
            'Take 1 tablet (10 mg) by mouth every morning at 08:00 with breakfast.',
            NULL, CURRENT_DATE + 8, CURRENT_DATE + 12,
            'upcoming', NOW(), NOW()
        );

        -- ---- Inbound pharmacy order 1: unmatched multi-TQ1 OMP^O09 (Tramadol) ----
        INSERT INTO core_emar.inbound_pharmacy_orders (
            id, org_id, facility_id, pharmacy_source, hl7_message_type,
            external_order_id, external_patient_id, patient_name_raw,
            resident_id, medication_name, ndc, strength, dosage, route,
            frequency, raw_sig, structured_schedules, sliding_scale,
            is_controlled, dea_schedule, status, raw_hl7_payload, rx_number,
            created_at
        ) VALUES (
            v_inbound_tramadol, v_willow_org, v_fac.facility_id, 'FrameworkLTC',
            'OMP^O09', 'FW-ORD-TRAM-' || substr(v_fac.facility_id::text, 1, 8),
            'FW-PAT-' || substr(v_fac.facility_id::text, 1, 8),
            'Vance, Eleanor', v_resident,
            'Tramadol HCl', '000093-0058-01', '50 mg', '1 tablet', 'PO',
            'twice daily',
            'Take 1 tablet by mouth twice daily. Sliding scale for pain: 1-2 tabs Q6H PRN.',
            '["08:00", "20:00"]'::jsonb,
            NULL, TRUE, 'C-IV', 'unmatched',
            'MSH|^~\&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150800||OMP^O09|FW-ORD-TRAM|P|2.3',
            'RX-440812', NOW()
        );

        -- ---- Inbound pharmacy order 2: pending_review multi-TQ1 RDE^O11 (Prednisone) ----
        INSERT INTO core_emar.inbound_pharmacy_orders (
            id, org_id, facility_id, pharmacy_source, hl7_message_type,
            external_order_id, external_patient_id, patient_name_raw,
            resident_id, medication_name, ndc, strength, dosage, route,
            frequency, raw_sig, structured_schedules, sliding_scale,
            is_controlled, dea_schedule, status, raw_hl7_payload, rx_number,
            created_at
        ) VALUES (
            v_inbound_prednisone, v_willow_org, v_fac.facility_id, 'FrameworkLTC',
            'RDE^O11', 'FW-ORD-PRED-' || substr(v_fac.facility_id::text, 1, 8),
            'FW-PAT-' || substr(v_fac.facility_id::text, 1, 8),
            'Vance, Eleanor', v_resident,
            'Prednisone', '000054-0018-25', '10 mg', '1-3 tablets', 'PO',
            'daily',
            'Titration schedule: 30 mg daily days 1-5, 20 mg daily days 6-10, 10 mg daily days 11-15.',
            '[]'::jsonb,
            NULL, FALSE, NULL, 'pending_review',
            'MSH|^~\&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150830||RDE^O11|FW-ORD-PRED|P|2.3',
            'RX-440915', NOW()
        );
    END LOOP;
END $$;

SELECT 'Migration 015 applied successfully' AS status;
