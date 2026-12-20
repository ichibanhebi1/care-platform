-- backend/app/db/migrations/027_audit_triggers_hygiene.sql
-- Audit trigger hygiene (AGENTS.md §4, HIPAA Compliance / Audit Triggers).
--
-- Requirement: **Every** PHI, auth, and org table attaches
-- `core_audit.fn_audit_row_change()` so every INSERT / UPDATE / DELETE is
-- written to the append-only, hash-chained `core_audit.ledger`.
--
-- Migration 019 created `core_settings.org_ai_settings` without an audit
-- trigger; migration 022 added it forward. This hygiene migration re-asserts
-- the trigger on `core_settings.org_ai_settings` (and every other org/PHI/auth
-- table introduced or touched by migrations 019-026) using idempotent
-- `DROP TRIGGER IF EXISTS ...; CREATE TRIGGER ...` so it is a safe no-op on
-- databases where the trigger already exists and self-heals if a table was
-- ever created or edited without one.
--
-- Idempotent | Requires: migrations 001-026 applied first

-- ============================================================================
-- core_settings.org_ai_settings (org-scoped BYO-model/Lyric config; 019 + 022)
-- ============================================================================
DROP TRIGGER IF EXISTS trg_audit_org_ai_settings ON core_settings.org_ai_settings;
CREATE TRIGGER trg_audit_org_ai_settings
AFTER INSERT OR UPDATE OR DELETE ON core_settings.org_ai_settings
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- ============================================================================
-- core_emar tables touched by migrations 023-026
-- ============================================================================
DROP TRIGGER IF EXISTS trg_audit_related_medications ON core_emar.related_medications;
CREATE TRIGGER trg_audit_related_medications
AFTER INSERT OR UPDATE OR DELETE ON core_emar.related_medications
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_vital_readings ON core_emar.vital_readings;
CREATE TRIGGER trg_audit_vital_readings
AFTER INSERT OR UPDATE OR DELETE ON core_emar.vital_readings
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- ============================================================================
-- core_vitals tables (migration 024)
-- ============================================================================
DROP TRIGGER IF EXISTS trg_audit_vital_definitions ON core_vitals.vital_definitions;
CREATE TRIGGER trg_audit_vital_definitions
AFTER INSERT OR UPDATE OR DELETE ON core_vitals.vital_definitions
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

SELECT 'Migration 027 applied: audit trigger hygiene for org_ai_settings, related_medications, vital_readings, vital_definitions' AS status;
