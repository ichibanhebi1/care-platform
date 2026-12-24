-- backend/app/db/migrations/017_emar_prn_safety_fields.sql
-- PRN safety fields on medication order parts: max doses/day, min interval, repeat/hold rules
-- Run after: 016_resident_photos_carts_and_turn_workflow.sql

ALTER TABLE core_emar.medication_order_parts
ADD COLUMN IF NOT EXISTS prn_max_doses_per_day INTEGER NULL
    CONSTRAINT chk_prn_max_doses_per_day CHECK (prn_max_doses_per_day IS NULL OR prn_max_doses_per_day > 0);

ALTER TABLE core_emar.medication_order_parts
ADD COLUMN IF NOT EXISTS prn_min_interval_minutes INTEGER NULL
    CONSTRAINT chk_prn_min_interval_minutes CHECK (prn_min_interval_minutes IS NULL OR prn_min_interval_minutes > 0);

ALTER TABLE core_emar.medication_order_parts
ADD COLUMN IF NOT EXISTS prn_repeat_hold_rules JSONB NULL
    DEFAULT '{}'::jsonb;

COMMENT ON COLUMN core_emar.medication_order_parts.prn_max_doses_per_day IS 'Maximum number of PRN doses allowed per 24-hour period';
COMMENT ON COLUMN core_emar.medication_order_parts.prn_min_interval_minutes IS 'Minimum minutes between consecutive PRN doses';
COMMENT ON COLUMN core_emar.medication_order_parts.prn_repeat_hold_rules IS 'Optional structured repeat/hold rules for PRN administration';
