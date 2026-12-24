-- backend/app/db/migrations/050_emar_inbound_rejection_reason.sql
-- Migration 050 of 045–050
--
-- Idempotent: safe to re-run. Purely additive — zero changes to existing
-- columns, RLS policies, or triggers; existing writes stay 100%
-- backward-compatible.
--
-- Adds rejection_reason to core_emar.inbound_pharmacy_orders so the Receive
-- Meds Rejected sub-tab can show the rejection reason alongside the reviewing
-- nurse and timestamp instead of burying the reason in the audit ledger only.

BEGIN;

ALTER TABLE core_emar.inbound_pharmacy_orders
    ADD COLUMN IF NOT EXISTS rejection_reason TEXT NULL;

COMMENT ON COLUMN core_emar.inbound_pharmacy_orders.rejection_reason IS
  'Reason recorded when an inbound pharmacy order is rejected from Receive Meds (core_emar.reject_inbound_order).';

SELECT 'Migration 050 applied: rejection_reason added to core_emar.inbound_pharmacy_orders' AS status;

COMMIT;
