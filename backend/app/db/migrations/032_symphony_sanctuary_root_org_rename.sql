-- 032_symphony_sanctuary_root_org_rename.sql
-- Symphony (care-platform) — Priority 1 Polish: Rename permanent Root Org to "Symphony Sanctuary" (SYM-00000)

BEGIN;

UPDATE core_org.organizations
SET name = 'Symphony Sanctuary',
    org_type = 'platform',
    account_number = 'SYM-00000',
    is_active = TRUE,
    updated_at = now()
WHERE id = '00000000-0000-0000-0000-000000000001'::UUID;

COMMIT;
