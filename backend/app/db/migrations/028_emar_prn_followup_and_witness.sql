-- 028_emar_prn_followup_and_witness.sql
-- Symphony (care-platform) — PRN effectiveness follow-up fields, overdue
-- notification dedupe marker, and controlled-substance witness / waste fields
-- on core_emar.med_administrations.
--
-- Compliance (AGENTS.md §4): Ensures core_audit.fn_audit_row_change() remains
-- attached to core_emar.med_administrations.

BEGIN;

ALTER TABLE core_emar.med_administrations
    ADD COLUMN IF NOT EXISTS prn_baseline_score INTEGER,
    ADD COLUMN IF NOT EXISTS prn_followup_outcome TEXT,
    ADD COLUMN IF NOT EXISTS prn_followup_score INTEGER,
    ADD COLUMN IF NOT EXISTS prn_followup_by UUID REFERENCES core_auth.users(id),
    ADD COLUMN IF NOT EXISTS prn_followup_overdue_notified_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS witnessed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS waste_quantity TEXT,
    ADD COLUMN IF NOT EXISTS waste_reason TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_med_administrations_prn_outcome'
    ) THEN
        ALTER TABLE core_emar.med_administrations
            ADD CONSTRAINT chk_med_administrations_prn_outcome
            CHECK (
                prn_followup_outcome IS NULL
                OR prn_followup_outcome IN ('effective', 'partially_effective', 'ineffective')
            );
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_med_administrations_sod_witness'
    ) THEN
        ALTER TABLE core_emar.med_administrations
            ADD CONSTRAINT chk_med_administrations_sod_witness
            CHECK (
                witness_user_id IS NULL
                OR witness_user_id <> administered_by
            );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_med_administrations_prn_due
    ON core_emar.med_administrations (facility_id, prn_followup_due_at)
    WHERE prn_followup_due_at IS NOT NULL AND prn_followup_at IS NULL;

-- Ensure HIPAA/SOX audit trigger is attached to core_emar.med_administrations
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_emar'
          AND c.relname = 'med_administrations'
          AND t.tgname = 'trg_audit_med_administrations'
    ) THEN
        CREATE TRIGGER trg_audit_med_administrations
            AFTER INSERT OR UPDATE OR DELETE ON core_emar.med_administrations
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMIT;
