-- 003_rls_policies.sql
-- Row-Level Security Policies for all schemas
-- PostgreSQL 16 | Requires: core_tenancy functions from 002

-- =============================================================================
-- RLS POLICIES: core_audit
-- =============================================================================
-- Ledger: Users can only see entries for their tenant (org_id)
-- Super admins can see all (handled by role check in policy)
CREATE POLICY pol_ledger_tenant_isolation ON core_audit.ledger
    USING (
        org_id = core_tenancy.current_tenant_id()
        OR core_tenancy.has_role('super_admin')
    )
    WITH CHECK (
        org_id = core_tenancy.current_tenant_id()
        OR core_tenancy.has_role('super_admin')
    );

-- =============================================================================
-- RLS POLICIES: core_org
-- =============================================================================
-- Organizations: Users see only their own org
CREATE POLICY pol_organizations_tenant ON core_org.organizations
    USING (id = core_tenancy.current_tenant_id())
    WITH CHECK (id = core_tenancy.current_tenant_id());

-- Facilities: Users see facilities in their org
CREATE POLICY pol_facilities_tenant ON core_org.facilities
    USING (org_id = core_tenancy.current_tenant_id())
    WITH CHECK (org_id = core_tenancy.current_tenant_id());

-- Buildings: Users see buildings in their org's facilities
CREATE POLICY pol_buildings_tenant ON core_org.buildings
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

-- =============================================================================
-- RLS POLICIES: core_auth
-- =============================================================================
-- Users: Users see users in their org (facility admins see their facility)
CREATE POLICY pol_users_tenant ON core_auth.users
    USING (
        org_id = core_tenancy.current_tenant_id()
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
            OR id = core_tenancy.current_user_id()
        )
    )
    WITH CHECK (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin')
    );

-- User-Facility-Roles: Users see role assignments in their org/facility
CREATE POLICY pol_user_facility_roles_tenant ON core_auth.user_facility_roles
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
            OR user_id = core_tenancy.current_user_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
    );

-- Sessions: Users see only their own sessions (admins see all in org)
CREATE POLICY pol_sessions_tenant ON core_auth.sessions
    USING (
        user_id = core_tenancy.current_user_id()
        OR (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin')
            AND user_id IN (
                SELECT id FROM core_auth.users WHERE org_id = core_tenancy.current_tenant_id()
            )
        )
    )
    WITH CHECK (
        user_id = core_tenancy.current_user_id()
        OR (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin')
            AND user_id IN (
                SELECT id FROM core_auth.users WHERE org_id = core_tenancy.current_tenant_id()
            )
        )
    );

-- =============================================================================
-- RLS POLICIES: core_iam
-- =============================================================================
-- Role Presets: Readable by all authenticated users in tenant (reference data)
CREATE POLICY pol_role_presets_read ON core_iam.role_presets
    USING (core_tenancy.current_tenant_id() IS NOT NULL)
    WITH CHECK (FALSE);  -- Immutable reference data, no writes via API

-- Custom Roles: Tenant-scoped, admins manage
CREATE POLICY pol_custom_roles_tenant ON core_iam.custom_roles
    USING (
        org_id = core_tenancy.current_tenant_id()
    )
    WITH CHECK (
        org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin')
    );

-- User Custom Roles: Tenant/facility scoped
CREATE POLICY pol_user_custom_roles_tenant ON core_iam.user_custom_roles
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
            OR user_id = core_tenancy.current_user_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
    );

-- =============================================================================
-- RLS POLICIES: mod_org_census
-- =============================================================================
-- Units: Facility-scoped
CREATE POLICY pol_units_tenant ON mod_org_census.units
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'lpn', 'np', 'pa', 'md', 'do', 'cna', 'med_aide', 'caregiver')
    );

-- Rooms/Beds: Facility-scoped
CREATE POLICY pol_rooms_beds_tenant ON mod_org_census.rooms_beds
    USING (
        unit_id IN (
            SELECT id FROM mod_org_census.units u
            JOIN core_org.facilities f ON f.id = u.facility_id
            WHERE f.org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        unit_id IN (
            SELECT id FROM mod_org_census.units u
            JOIN core_org.facilities f ON f.id = u.facility_id
            WHERE f.org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing')
    );

-- Residents: Facility-scoped, clinical staff see all in facility
CREATE POLICY pol_residents_tenant ON mod_org_census.residents
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role(
                'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
                'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna', 'med_aide', 'caregiver'
            )
            OR id IN (
                SELECT resident_id FROM mod_org_census.residents
                WHERE room_bed_id IN (
                    SELECT id FROM mod_org_census.rooms_beds rb
                    JOIN mod_org_census.units u ON u.id = rb.unit_id
                    JOIN core_org.facilities f ON f.id = u.facility_id
                    WHERE f.org_id = core_tenancy.current_tenant_id()
                )
            )
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'np', 'pa', 'md', 'do')
    );

-- ADT Events: Facility-scoped
CREATE POLICY pol_adt_events_tenant ON mod_org_census.adt_events
    USING (
        resident_id IN (
            SELECT id FROM mod_org_census.residents r
            JOIN core_org.facilities f ON f.id = r.facility_id
            WHERE f.org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        resident_id IN (
            SELECT id FROM mod_org_census.residents r
            JOIN core_org.facilities f ON f.id = r.facility_id
            WHERE f.org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'lpn', 'np', 'pa', 'md', 'do', 'cna', 'med_aide', 'caregiver')
    );

-- =============================================================================
-- RLS POLICIES: core_ai
-- =============================================================================
-- Staging Queue: Org-scoped, clinical reviewers see pending
CREATE POLICY pol_staging_queue_tenant ON core_ai.staging_queue
    USING (
        source_org_id = core_tenancy.current_tenant_id()
        AND (
            core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph')
            OR reviewed_by = core_tenancy.current_user_id()
        )
    )
    WITH CHECK (
        source_org_id = core_tenancy.current_tenant_id()
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph')
    );

-- =============================================================================
-- RLS POLICIES: clinical_emar
-- =============================================================================
-- Medications: Facility formulary
CREATE POLICY pol_medications_tenant ON clinical_emar.medications
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rph', 'md', 'do', 'np', 'pa')
    );

-- Medication Orders: Resident/facility scoped
CREATE POLICY pol_medication_orders_tenant ON clinical_emar.medication_orders
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role(
                'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
                'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna', 'med_aide', 'caregiver'
            )
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'np', 'pa', 'md', 'do', 'rph')
    );

-- Administrations: Resident/facility scoped, C-II witness enforcement
CREATE POLICY pol_administrations_tenant ON clinical_emar.administrations
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role(
                'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
                'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna', 'med_aide', 'caregiver'
            )
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'med_aide')
        -- C-II witness requirement enforced at application layer + trigger
    );

-- Vital Signs: Resident/facility scoped
CREATE POLICY pol_vital_signs_tenant ON clinical_emar.vital_signs
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND (
            core_tenancy.has_any_role(
                'super_admin', 'org_admin', 'facility_admin', 'director_nursing',
                'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna', 'med_aide', 'caregiver'
            )
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND core_tenancy.has_any_role('super_admin', 'org_admin', 'facility_admin', 'director_nursing', 'rn', 'lpn', 'np', 'pa', 'md', 'do', 'rph', 'cna', 'med_aide', 'caregiver')
    );

-- =============================================================================
-- GRANT USAGE ON SCHEMAS (for RLS to work with application roles)
-- =============================================================================
-- Note: Actual role grants happen in seed/init script
GRANT USAGE ON SCHEMA core_tenancy TO PUBLIC;
GRANT USAGE ON SCHEMA core_iam TO PUBLIC;
GRANT USAGE ON SCHEMA clinical_emar TO PUBLIC;