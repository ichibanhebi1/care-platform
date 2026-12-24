-- backend/app/db/migrations/052_rls_tenancy_helper_security_definer.sql
-- Symphony (care-platform) — Fix PostgreSQL RLS helper recursion
--
-- core_tenancy.has_role()/has_any_role() query core_auth.user_facility_roles,
-- whose own RLS policy calls core_tenancy.has_any_role(). Under a
-- NOSUPERUSER NOBYPASSRLS application role this recurses until PostgreSQL hits
-- "stack depth limit exceeded", so RLS-backed tenant isolation failed closed
-- with a 500-level error instead of a clean tenant boundary.
--
-- Marking the two read-only helper functions SECURITY DEFINER lets them resolve
-- the caller's role rows without re-entering RLS, making tenant policies
-- evaluate deterministically and quickly. Purely additive/idempotent
-- (CREATE OR REPLACE FUNCTION; signatures unchanged).

BEGIN;

CREATE OR REPLACE FUNCTION core_tenancy.has_role(p_role role_key) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM core_auth.user_facility_roles ufr
        WHERE ufr.user_id = core_tenancy.current_user_id()
          AND ufr.facility_id = core_tenancy.current_facility_id()
          AND ufr.role = p_role
          AND ufr.is_active
          AND (ufr.expires_at IS NULL OR ufr.expires_at > now())
    );
$function$;

CREATE OR REPLACE FUNCTION core_tenancy.has_any_role(VARIADIC p_roles role_key[]) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM core_auth.user_facility_roles ufr
        WHERE ufr.user_id = core_tenancy.current_user_id()
          AND ufr.facility_id = core_tenancy.current_facility_id()
          AND ufr.role = ANY(p_roles)
          AND ufr.is_active
          AND (ufr.expires_at IS NULL OR ufr.expires_at > now())
    );
$function$;

COMMIT;
