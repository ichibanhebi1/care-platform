-- backend/app/db/migrations/018_emar_stat_order.sql
-- STAT order flag on medication orders for urgent one-time/first doses
-- Run after: 017_emar_prn_safety_fields.sql

ALTER TABLE core_emar.medication_orders
ADD COLUMN IF NOT EXISTS is_stat BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN core_emar.medication_orders.is_stat IS 'STAT order flag — urgent one-time/first dose that stands out on the MAR';

CREATE INDEX IF NOT EXISTS ix_medication_orders_is_stat
    ON core_emar.medication_orders (is_stat);
