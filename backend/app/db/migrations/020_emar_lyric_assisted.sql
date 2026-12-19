-- backend/app/db/migrations/020_emar_lyric_assisted.sql
-- Lyric-assisted order attribution on medication orders
-- Run after: 019_org_ai_settings.sql

ALTER TABLE core_emar.medication_orders
ADD COLUMN IF NOT EXISTS lyric_assisted BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN core_emar.medication_orders.lyric_assisted IS 'True when the order was drafted/pre-populated by the Lyric AI assistant and requires clinician verification before administration.';

CREATE INDEX IF NOT EXISTS ix_medication_orders_lyric_assisted
    ON core_emar.medication_orders (lyric_assisted);
