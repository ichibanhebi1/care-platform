-- backend/app/db/migrations/053_facility_require_witness_controlled_admin.sql
-- Migration 053
--
-- Idempotent: safe to re-run. Purely additive — adds a facility-level policy
-- toggle that controls whether routine controlled-substance administrations
-- require a second witness. Controlled-substance waste/disposal ALWAYS requires
-- a witness regardless of this setting.
--
-- Default FALSE preserves existing facilities' behavior until they explicitly
-- opt in to witness-required routine controlled administrations.

BEGIN;

ALTER TABLE core_org.facilities
    ADD COLUMN IF NOT EXISTS require_witness_controlled_admin BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN core_org.facilities.require_witness_controlled_admin IS
  'When true, routine controlled-substance administrations require a distinct witness_user_id. Controlled waste/disposal always requires a witness regardless of this setting.';

SELECT 'Migration 053 applied: require_witness_controlled_admin added to core_org.facilities' AS status;

COMMIT;
