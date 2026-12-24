-- Migration 055: Per-Community AI Override Allowlist
-- Adds ai_override_facility_ids (JSONB list of FAC IDs) to
-- core_settings.org_ai_settings so Corporate Admins can choose exactly which
-- communities may override Corporate AI defaults when
-- allow_facility_ai_override is TRUE.
--
-- Semantics:
--   allow_facility_ai_override = FALSE -> no community may override (master lock)
--   allow_facility_ai_override = TRUE  + empty list -> all communities may override
--   allow_facility_ai_override = TRUE  + non-empty list -> only listed FAC IDs may override

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS ai_override_facility_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN core_settings.org_ai_settings.ai_override_facility_ids IS
    'Per-community AI override allowlist (FAC ID list). Empty = all communities allowed when allow_facility_ai_override is TRUE.';
