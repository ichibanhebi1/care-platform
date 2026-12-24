-- 034_standalone_communities_and_platform_staff_cleanup.sql
-- Symphony (care-platform) — Priority 1C: Standalone ("Mom & Pop") Communities,
-- Bare Corporation Creation, Dynamic CORP ID Assignment & Symphony Staff Cleanup
--
-- 1. Adds is_corporation BOOLEAN NOT NULL DEFAULT TRUE on core_org.organizations.
-- 2. Allows corp_code to be NULL for non-corporation standalone community tenant
--    wrappers (is_corporation = FALSE), replacing the unique index with a partial
--    unique index WHERE corp_code IS NOT NULL.
-- 3. Keeps Symphony Sanctuary as org_type = 'platform', is_corporation = FALSE,
--    corp_code = 'SYM-00000'.
-- 4. Demotes dev standalone communities (Willowbrook Community / FAC-10001 and
--    Riverstone Flats LLC / FAC-10002) out of corp status while preserving all
--    facilities, residents, med orders, and staff 100% intact, and keeps
--    Riverstone Residential Group (CORP-10003) as is_corporation = TRUE.
-- 5. Cleans up synthetic/extra is_platform_staff = TRUE accounts (e.g.
--    support*@symphony.io) while preserving Peter Admin
--    (77777777-7777-7777-7777-777777777777 / peter@symphony.ai / peter@symphony.io).

BEGIN;

-- 1. Add is_corporation column to core_org.organizations
ALTER TABLE core_org.organizations
    ADD COLUMN IF NOT EXISTS is_corporation BOOLEAN NOT NULL DEFAULT TRUE;

-- 2. Allow corp_code to be NULL for standalone community tenant wrappers
--    and enforce uniqueness only when corp_code IS NOT NULL
ALTER TABLE core_org.organizations
    ALTER COLUMN corp_code DROP NOT NULL;

DROP INDEX IF EXISTS core_org.ux_organizations_corp_code;
CREATE UNIQUE INDEX IF NOT EXISTS ux_organizations_corp_code
    ON core_org.organizations (corp_code)
    WHERE corp_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_organizations_is_corporation_active
    ON core_org.organizations (is_corporation, is_active)
    WHERE org_type <> 'platform';

-- 3. Keep Symphony Sanctuary as org_type = 'platform', is_corporation = FALSE, corp_code = 'SYM-00000'
UPDATE core_org.organizations
SET is_corporation = FALSE,
    corp_code = 'SYM-00000',
    updated_at = now()
WHERE id = '00000000-0000-0000-0000-000000000001'::UUID
   OR org_type = 'platform';

-- 4. Convert existing dev communities out of corp status (preserving all data)
--    - Willowbrook Community (org owning FAC-10001)
UPDATE core_org.organizations o
SET is_corporation = FALSE,
    corp_code = NULL,
    updated_at = now()
WHERE o.org_type <> 'platform'
  AND o.id <> '00000000-0000-0000-0000-000000000001'::UUID
  AND (
      o.id IN (SELECT org_id FROM core_org.facilities WHERE fac_code = 'FAC-10001')
      OR o.name = 'Willowbrook Community'
  );

--    - Riverstone Flats LLC (org owning FAC-10002; never demote Riverstone Residential Group / CORP-10003)
UPDATE core_org.organizations o
SET is_corporation = FALSE,
    corp_code = NULL,
    updated_at = now()
WHERE o.org_type <> 'platform'
  AND o.id <> '00000000-0000-0000-0000-000000000001'::UUID
  AND COALESCE(o.corp_code, '') <> 'CORP-10003'
  AND o.name NOT ILIKE 'Riverstone Residential Group%'
  AND (
      o.id IN (SELECT org_id FROM core_org.facilities WHERE fac_code = 'FAC-10002')
      OR o.name = 'Riverstone Flats LLC'
  );

--    - Explicitly keep Riverstone Residential Group (CORP-10003) as is_corporation = TRUE
UPDATE core_org.organizations
SET is_corporation = TRUE,
    updated_at = now()
WHERE org_type <> 'platform'
  AND (
      corp_code = 'CORP-10003'
      OR name ILIKE 'Riverstone Residential Group%'
  );

-- 5. Clean up extra Symphony platform staff EXCEPT Peter Admin
--    (77777777-7777-7777-7777-777777777777 / peter@symphony.ai / peter@symphony.io)
DO $$
DECLARE
    v_user RECORD;
BEGIN
    FOR v_user IN
        SELECT id, email
        FROM core_auth.users
        WHERE is_platform_staff = TRUE
          AND id <> '77777777-7777-7777-7777-777777777777'::UUID
          AND LOWER(COALESCE(email, '')) NOT IN ('peter@symphony.ai', 'peter@symphony.io')
    LOOP
        -- Remove platform scopes and facility role bindings
        DELETE FROM core_platform.platform_staff_scopes
        WHERE platform_user_id = v_user.id;

        DELETE FROM core_auth.user_facility_roles
        WHERE user_id = v_user.id;

        DELETE FROM core_auth.sessions
        WHERE user_id = v_user.id;

        -- Delete unreferenced synthetic/extra platform users; soft-deactivate if
        -- referenced by immutable core_audit.ledger or other FK constraints.
        BEGIN
            DELETE FROM core_auth.users WHERE id = v_user.id;
        EXCEPTION
            WHEN foreign_key_violation THEN
                UPDATE core_auth.users
                SET is_active = FALSE,
                    updated_at = now()
                WHERE id = v_user.id;
        END;
    END LOOP;
END $$;

COMMIT;
