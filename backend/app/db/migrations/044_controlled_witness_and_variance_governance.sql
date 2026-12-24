-- 044_controlled_witness_and_variance_governance.sql
-- Symphony (care-platform) — Track 4: Configurable Controlled-Substance 2nd Witness Policy
-- and MAR Variance / Disposal Governance.
--
-- Adds controlled_admin_witness_policy to core_emar.clinical_pass_policies so each
-- facility (or org default) can select whether routine controlled administration
-- requires a second witness: 'none' | 'c2_only' | 'all_controlled' (default 'c2_only').
-- Idempotent: safe to re-run.

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'core_emar'
          AND table_name = 'clinical_pass_policies'
          AND column_name = 'controlled_admin_witness_policy'
    ) THEN
        ALTER TABLE core_emar.clinical_pass_policies
            ADD COLUMN controlled_admin_witness_policy TEXT NOT NULL DEFAULT 'c2_only'
                CHECK (
                    controlled_admin_witness_policy IN ('none', 'c2_only', 'all_controlled')
                );
    END IF;
END $$;

-- Backfill any pre-existing rows with the default (defensive; column default covers new rows).
UPDATE core_emar.clinical_pass_policies
SET controlled_admin_witness_policy = 'c2_only'
WHERE controlled_admin_witness_policy IS NULL;

-- Extend the mandatory audit trigger (AGENTS.md §4) to cover the new column if the
-- trigger is not already attached to this table.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_emar'
          AND c.relname = 'clinical_pass_policies'
          AND t.tgname = 'trg_audit_clinical_pass_policies'
    ) THEN
        CREATE TRIGGER trg_audit_clinical_pass_policies
            AFTER INSERT OR UPDATE OR DELETE ON core_emar.clinical_pass_policies
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMIT;
