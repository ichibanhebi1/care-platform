-- backend/app/db/migrations/026_emar_order_schedule_weekly_weekdays.sql
-- Step 10F: Order Schedule Editor — persist weekly_weekdays on medication
-- orders and their parts so the Order Schedule drawer round-trips the
-- intended weekday + time schedule across reloads.
-- PostgreSQL 16 | Requires: migrations 001-025 applied first

-- =============================================================================
-- core_emar.medication_orders — weekly weekday schedule
-- =============================================================================
ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS weekly_weekdays TEXT[] NULL;

-- =============================================================================
-- core_emar.medication_order_parts — weekly weekday schedule per part
-- =============================================================================
ALTER TABLE core_emar.medication_order_parts
    ADD COLUMN IF NOT EXISTS weekly_weekdays TEXT[] NULL;

SELECT 'Migration 026 applied: weekly_weekdays added to medication_orders and medication_order_parts' AS status;
