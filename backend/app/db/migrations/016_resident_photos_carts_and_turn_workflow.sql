-- backend/app/db/migrations/016_resident_photos_carts_and_turn_workflow.sql
-- Step 10F-A: Resident Face-Sheet Photos, Med Cart / Shift Filtering, and
-- Unit Make-Ready Turnover Checklists — Migration 016
-- PostgreSQL 16 | Requires: migrations 001-015 applied first

-- =============================================================================
-- core_census.residents — Face-sheet photo metadata
-- =============================================================================
ALTER TABLE core_census.residents
    ADD COLUMN IF NOT EXISTS photo_storage_key VARCHAR(255) NULL,
    ADD COLUMN IF NOT EXISTS photo_content_type VARCHAR(64) NULL,
    ADD COLUMN IF NOT EXISTS photo_updated_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS ix_census_residents_photo_updated
    ON core_census.residents (photo_updated_at) WHERE photo_updated_at IS NOT NULL;

-- =============================================================================
-- core_census.wings — Med cart name + station label (make-ready workflow)
-- =============================================================================
ALTER TABLE core_census.wings
    ADD COLUMN IF NOT EXISTS med_cart_name VARCHAR(120) NULL,
    ADD COLUMN IF NOT EXISTS station_label VARCHAR(120) NULL;

-- Backfill Willowbrook's clinical wings with med cart / station labels.
-- Willowbrook Main Campus = bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb
-- Existing wings: Maple Wing (Floor 1, assisted_living), Cedar Grove (Floor 2, memory_care)
UPDATE core_census.wings
SET med_cart_name = 'Maple Med Cart',
    station_label = 'Wellness Desk',
    updated_at = now()
WHERE facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  AND name = 'Maple Wing';

UPDATE core_census.wings
SET med_cart_name = 'Cedar Care Station',
    station_label = 'Cedar Med Cart',
    updated_at = now()
WHERE facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  AND name = 'Cedar Grove';

-- =============================================================================
-- core_census.beds — Turn checklist + turn-started-at (make-ready workflow)
-- =============================================================================
ALTER TABLE core_census.beds
    ADD COLUMN IF NOT EXISTS turn_checklist JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS turn_started_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS ix_census_beds_turn_status_started
    ON core_census.beds (turn_status, turn_started_at) WHERE turn_status <> 'ready';

-- =============================================================================
-- Re-assert RLS, FORCE RLS, and audit triggers remain intact on the three
-- census tables after column additions.
-- =============================================================================
ALTER TABLE core_census.residents ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_census.residents FORCE ROW LEVEL SECURITY;
ALTER TABLE core_census.wings ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_census.wings FORCE ROW LEVEL SECURITY;
ALTER TABLE core_census.beds ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_census.beds FORCE ROW LEVEL SECURITY;

-- Grants (idempotent) for the symphony application role on the census schema.
GRANT USAGE ON SCHEMA core_census TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_census.residents TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_census.wings TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_census.beds TO symphony;

-- Audit triggers (idempotent) so photo metadata, wing cart labels, and bed
-- turn checklists write tamper-evident SHA-256 hash-chained audit records.
DROP TRIGGER IF EXISTS trg_audit_census_residents ON core_census.residents;
CREATE TRIGGER trg_audit_census_residents
AFTER INSERT OR UPDATE OR DELETE ON core_census.residents
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_census_wings ON core_census.wings;
CREATE TRIGGER trg_audit_census_wings
AFTER INSERT OR UPDATE OR DELETE ON core_census.wings
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_census_beds ON core_census.beds;
CREATE TRIGGER trg_audit_census_beds
AFTER INSERT OR UPDATE OR DELETE ON core_census.beds
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

SELECT 'Migration 016 applied successfully' AS status;
