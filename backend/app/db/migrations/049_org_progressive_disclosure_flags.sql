-- backend/app/db/migrations/049_org_progressive_disclosure_flags.sql
-- Symphony (care-platform) — Baton D: Progressive Disclosure & Dormant Enterprise Flags
-- Migration 049 of 045–049
--
-- Idempotent: safe to re-run. Purely additive — zero changes to existing
-- columns, RLS policies, or triggers; existing writes stay 100% backward-compatible.
--
-- Adds three org-level progressive disclosure / sleep-mode feature flags to
-- core_settings.org_ai_settings:
--   advanced_governance_enabled  FALSE = Symphony Essentials Mode (small /
--                                  independent communities); TRUE = Enterprise Cockpit
--   enable_mcp_console           Dormant sleep mode for MCP 2026-07-28 Console
--   enable_skill_certifications  Dormant sleep mode for SHA-256 Skill Certifications
--
-- Audit coverage: core_settings.org_ai_settings already carries
-- trg_audit_org_ai_settings -> core_audit.fn_audit_row_change() (Migration 022),
-- so these new columns are audited automatically. No CREATE TABLE here; nothing
-- additional to attach.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. core_settings.org_ai_settings — Progressive Disclosure / Sleep-Mode flags
-- ---------------------------------------------------------------------------
ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS advanced_governance_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS enable_mcp_console BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE core_settings.org_ai_settings
    ADD COLUMN IF NOT EXISTS enable_skill_certifications BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN core_settings.org_ai_settings.advanced_governance_enabled IS
    'Progressive disclosure: FALSE = Symphony Essentials Mode (calm, single-switch Lyric AI experience for small/independent communities); TRUE = Enterprise Cockpit (BYO-AI models, System 1/2 routing, Agent Kill-Switches, MCP 2026-07-28 Console, Skill Certifications).';

COMMENT ON COLUMN core_settings.org_ai_settings.enable_mcp_console IS
    'Dormant sleep-mode flag: when TRUE, enables the Symphony MCP 2026-07-28 Console sub-tab in Agentic Governance. FALSE keeps the module hidden (sleep mode) even in Enterprise Cockpit.';

COMMENT ON COLUMN core_settings.org_ai_settings.enable_skill_certifications IS
    'Dormant sleep-mode flag: when TRUE, enables the Verifiable Skill Certifications (SHA-256) panel in Agentic Governance. FALSE keeps the panel hidden (sleep mode) even in Enterprise Cockpit.';

SELECT 'Migration 049 applied: advanced_governance_enabled, enable_mcp_console, enable_skill_certifications added to core_settings.org_ai_settings (defaults FALSE)' AS status;

COMMIT;
