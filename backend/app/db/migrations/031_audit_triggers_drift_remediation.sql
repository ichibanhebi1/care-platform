-- backend/app/db/migrations/031_audit_triggers_drift_remediation.sql
-- Audit trigger hygiene (AGENTS.md §4 — Drift Guardian Remediation).
--
-- Requirement: **Every** PHI, auth, and org table attaches
-- `core_audit.fn_audit_row_change()` so every INSERT / UPDATE / DELETE is
-- written to the append-only, hash-chained `core_audit.ledger`.
--
-- Forward-migrates missing audit triggers onto:
--   - core_org.state_rulebooks
--   - clinical_emar.inbound_interface_messages
--
-- Idempotent | Requires: migrations 001-030 applied first

BEGIN;

DO $$
BEGIN
    IF to_regclass('core_org.state_rulebooks') IS NOT NULL THEN
        DROP TRIGGER IF EXISTS trg_audit_state_rulebooks ON core_org.state_rulebooks;
        CREATE TRIGGER trg_audit_state_rulebooks
            AFTER INSERT OR UPDATE OR DELETE ON core_org.state_rulebooks
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

        COMMENT ON TRIGGER trg_audit_state_rulebooks ON core_org.state_rulebooks
            IS 'Audits all inserts, updates, and deletes on core_org.state_rulebooks (AGENTS.md §4).';
    END IF;
END $$;

DO $$
BEGIN
    IF to_regclass('clinical_emar.inbound_interface_messages') IS NOT NULL THEN
        DROP TRIGGER IF EXISTS trg_audit_inbound_interface_messages ON clinical_emar.inbound_interface_messages;
        CREATE TRIGGER trg_audit_inbound_interface_messages
            AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.inbound_interface_messages
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

        COMMENT ON TRIGGER trg_audit_inbound_interface_messages ON clinical_emar.inbound_interface_messages
            IS 'Audits all inserts, updates, and deletes on clinical_emar.inbound_interface_messages (AGENTS.md §4).';
    END IF;
END $$;

SELECT 'Migration 031 applied: audit triggers attached to core_org.state_rulebooks and clinical_emar.inbound_interface_messages' AS status;

COMMIT;
