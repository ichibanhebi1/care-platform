-- backend/app/db/migrations/022_org_ai_settings_audit_trigger.sql
-- Attach core_audit.fn_audit_row_change() to core_settings.org_ai_settings
-- Run after: 020_emar_lyric_assisted.sql
-- org_ai_settings was created in 019_org_ai_settings.sql without an audit
-- trigger; this forward migration adds it (do not edit 019 in place).

DROP TRIGGER IF EXISTS trg_audit_org_ai_settings ON core_settings.org_ai_settings;
CREATE TRIGGER trg_audit_org_ai_settings
AFTER INSERT OR UPDATE OR DELETE ON core_settings.org_ai_settings
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

COMMENT ON TRIGGER trg_audit_org_ai_settings ON core_settings.org_ai_settings
IS 'Audits all inserts, updates, and deletes on org-scoped AI/Lyric provider settings (contains encrypted API keys).';
