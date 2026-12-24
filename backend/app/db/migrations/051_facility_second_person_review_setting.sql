-- backend/app/db/migrations/051_facility_second_person_review_setting.sql
-- Migration 051 of 045–051
--
-- Idempotent: safe to re-run. Purely additive — zero changes to existing
-- columns, RLS policies, or triggers; existing writes stay 100%
-- backward-compatible.
--
-- Adds require_second_person_review_manual_orders to core_org.facilities so a
-- facility can elect to require a second-person clinical review (by a user
-- other than the order creator) before a manually entered medication order may
-- be administered. Pharmacy-sent (non-manual inbound) orders always require
-- clinical review regardless of this flag and are enforced server-side in the
-- administer endpoint.

BEGIN;

ALTER TABLE core_org.facilities
    ADD COLUMN IF NOT EXISTS require_second_person_review_manual_orders BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN core_org.facilities.require_second_person_review_manual_orders IS
  'When true, manually entered medication orders must be reviewed by a clinician other than the creator before administration. Pharmacy-sent inbound orders always require clinical review regardless of this flag.';

SELECT 'Migration 051 applied: require_second_person_review_manual_orders added to core_org.facilities' AS status;

COMMIT;
