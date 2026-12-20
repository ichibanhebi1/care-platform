-- 037_corp_affiliation_handshake.sql
-- Symphony (care-platform) — Two-Sided Corporate Affiliation Handshake & Today Hub Approvals
--
-- 1. Creates core_org.corp_affiliation_requests with direction ('community_request' | 'corp_invite'),
--    status ('pending' | 'approved' | 'declined' | 'cancelled' | 'expired'), 7-day expiry,
--    and partial unique index preventing duplicate pending requests per (facility_id, target_corp_id).
-- 2. Attaches core_audit.fn_audit_row_change() trigger per AGENTS.md §4.

BEGIN;

CREATE TABLE IF NOT EXISTS core_org.corp_affiliation_requests (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id             UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    source_org_id           UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    target_corp_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    direction               VARCHAR(32) NOT NULL
        CHECK (direction IN ('community_request', 'corp_invite')),
    status                  VARCHAR(24) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'declined', 'cancelled', 'expired')),
    requested_by_user_id    UUID NOT NULL REFERENCES core_auth.users(id),
    reviewed_by_user_id     UUID NULL REFERENCES core_auth.users(id),
    request_note            TEXT NULL,
    review_note             TEXT NULL,
    expires_at              TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
    reviewed_at             TIMESTAMPTZ NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_corp_affiliation_pending
    ON core_org.corp_affiliation_requests (facility_id, target_corp_id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS ix_corp_affiliation_target_status
    ON core_org.corp_affiliation_requests (target_corp_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_corp_affiliation_source_status
    ON core_org.corp_affiliation_requests (source_org_id, status, created_at DESC);

-- MANDATORY Audit Trigger (AGENTS.md §4)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_org' AND c.relname = 'corp_affiliation_requests'
              AND t.tgname = 'trg_audit_corp_affiliation_requests'
        ) THEN
            CREATE TRIGGER trg_audit_corp_affiliation_requests
                AFTER INSERT OR UPDATE OR DELETE ON core_org.corp_affiliation_requests
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;
    END IF;
END $$;

COMMIT;
