# backend/app/schemas/platform.py
# Symphony (care-platform) - Platform Console, SOX Support Access, Geo-Security schemas (Step 8D-A)

from datetime import datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Platform Organizations
# ---------------------------------------------------------------------------
class PlatformOrganizationRead(BaseModel):
    id: UUID
    name: str
    legal_name: Optional[str] = None
    org_type: str = "senior_living"
    is_corporation: bool = True
    account_number: Optional[str] = None
    corp_code: Optional[str] = None
    facility_count: int = 0
    sox_access_gate_enabled: bool = False
    sox_max_grant_days: int = 180
    is_active: bool
    created_at: datetime
    has_active_support_access: bool = False
    active_grant_expires_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class PlatformOrganizationCreate(BaseModel):
    name: str
    legal_name: Optional[str] = None
    ein: Optional[str] = None
    address_line1: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    zip_code: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    timezone: str = "America/Denver"

    # Initial property (completely optional so bare CORP IDs can be created with 0 communities)
    property_name: Optional[str] = None
    property_type: str = "assisted_living"
    clinical_enabled: Optional[bool] = None

    # Organization type (Step 8F-A)
    org_type: str = "senior_living"

    # Initial org_admin user (optional when creating a bare corporation)
    admin_email: Optional[str] = None
    admin_password: Optional[str] = None
    admin_full_name: Optional[str] = None
    admin_phone: Optional[str] = None
    admin_pin: str = "2026"


class StandaloneCommunityCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    property_type: str = "assisted_living"
    org_type: Optional[str] = None
    address_line1: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    zip_code: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    timezone: str = "America/Denver"

    # Optional initial Community Admin
    admin_email: Optional[str] = None
    admin_password: Optional[str] = None
    admin_full_name: Optional[str] = None
    admin_phone: Optional[str] = None
    admin_pin: str = "2026"


class StandaloneCommunityRead(BaseModel):
    facility_id: UUID
    fac_code: Optional[str] = None
    name: str
    property_type: str = "assisted_living"
    clinical_enabled: bool = True
    org_id: UUID
    org_name: Optional[str] = None
    org_type: str = "senior_living"
    corp_code: Optional[str] = None
    is_corporation: bool = False
    address_line1: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    zip_code: Optional[str] = None
    timezone: str = "America/Denver"
    sox_access_gate_enabled: bool = False
    has_active_support_access: bool = True
    is_active: bool = True
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Platform Staff
# ---------------------------------------------------------------------------
class PlatformStaffRead(BaseModel):
    id: UUID
    email: str
    full_name: str
    is_active: bool
    is_platform_staff: bool
    platform_role: Optional[str] = None
    org_id: UUID
    scopes: List[UUID] = []

    model_config = ConfigDict(from_attributes=True)


class PlatformStaffCreate(BaseModel):
    email: str
    password: str
    full_name: str
    phone: Optional[str] = None
    platform_role: str = "platform_support"
    scope_org_ids: List[UUID] = []


class PlatformStaffScopeUpdate(BaseModel):
    scope_org_ids: List[UUID]


# ---------------------------------------------------------------------------
# SOX Support Access Requests
# ---------------------------------------------------------------------------
class SupportAccessRequestRead(BaseModel):
    id: UUID
    platform_user_id: UUID
    platform_user_email: str
    target_org_id: UUID
    target_org_name: str
    reason: str
    duration_hours: int
    status: str
    reviewed_by: Optional[UUID] = None
    reviewed_at: Optional[datetime] = None
    expires_at: datetime
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class SupportAccessRequestCreate(BaseModel):
    target_org_id: UUID
    reason: str
    duration_hours: int = 8
    # Flexible window (Step 8F-A): duration_unit + duration_value
    duration_unit: str = "hours"  # hours | days | weeks | months
    duration_value: Optional[int] = None


class SupportAccessRequestReview(BaseModel):
    status: str = Field(..., description="approved | denied")
    expires_at: Optional[datetime] = None


# ---------------------------------------------------------------------------
# Enter Org (audited org-scoped session for platform staff)
# ---------------------------------------------------------------------------
class EnterOrgResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int
    org_id: UUID
    facility_id: Optional[UUID] = None
    has_active_facility: bool = True
    sox_grant_id: Optional[UUID] = None
    effective_permissions: list[str] = []
    role: str


class PlatformTodayZeroFacilityOrg(BaseModel):
    id: UUID
    name: str
    account_number: Optional[str] = None
    org_type: str


class PlatformTodaySummaryRead(BaseModel):
    root_org_id: UUID
    pending_sox_requests_count: int
    zero_facility_orgs: list[PlatformTodayZeroFacilityOrg]
    unmatched_pharmacy_feeds_count: int
    recent_audit_alerts_count: int


# ---------------------------------------------------------------------------
# Security Policy
# ---------------------------------------------------------------------------
class SecurityPolicyRead(BaseModel):
    id: UUID
    org_id: UUID
    min_password_length: int
    require_uppercase: bool
    require_lowercase: bool
    require_number: bool
    require_special: bool
    password_max_age_days: int
    password_history_count: int
    session_idle_timeout_minutes: int
    mfa_required: bool
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class SecurityPolicyUpdate(BaseModel):
    min_password_length: Optional[int] = None
    require_uppercase: Optional[bool] = None
    require_lowercase: Optional[bool] = None
    require_number: Optional[bool] = None
    require_special: Optional[bool] = None
    password_max_age_days: Optional[int] = None
    password_history_count: Optional[int] = None
    session_idle_timeout_minutes: Optional[int] = None
    mfa_required: Optional[bool] = None


# ---------------------------------------------------------------------------
# User with geo-security fields (for admin user management)
# ---------------------------------------------------------------------------
class UserGeoPolicy(BaseModel):
    geo_restriction_enabled: bool = False
    geo_enforcement_mode: str = "enforce"
    geo_allowed_countries: List[str] = ["US"]
    geo_allowed_states: List[str] = []
    geo_allowed_cidrs: List[str] = []
    geo_allow_private_lan: bool = True


class UserWithGeo(BaseModel):
    id: UUID
    email: str
    full_name: str
    phone: Optional[str] = None
    title_credential: Optional[str] = None
    address: Optional[str] = None
    emergency_contact_name: Optional[str] = None
    emergency_contact_relationship: Optional[str] = None
    emergency_contact_phone: Optional[str] = None
    is_active: bool
    is_platform_staff: bool = False
    platform_role: Optional[str] = None
    org_id: UUID
    facility_id: Optional[UUID] = None
    facility_ids: List[UUID] = []
    assigned_facilities: List[UUID] = []
    role: Optional[str] = None
    geo_policy: UserGeoPolicy
    password_expires_at: Optional[datetime] = None
    force_password_change: bool = False
    must_change_password: bool = False
    has_password: bool = False
    has_shift_pin: bool = False
    webauthn_enrolled: bool = False

    model_config = ConfigDict(from_attributes=True)


class StaffProfileUpdate(BaseModel):
    """Editable staff profile fields for the Staff & Roles Edit drawer."""
    full_name: Optional[str] = Field(None, min_length=1, max_length=128)
    title_credential: Optional[str] = Field(None, max_length=160)
    phone: Optional[str] = Field(None, max_length=40)
    address: Optional[str] = Field(None, max_length=500)
    emergency_contact_name: Optional[str] = Field(None, max_length=160)
    emergency_contact_relationship: Optional[str] = Field(None, max_length=80)
    emergency_contact_phone: Optional[str] = Field(None, max_length=40)
    role_key: Optional[str] = None
    facility_ids: Optional[List[UUID]] = None


class StaffPasswordResetResponse(BaseModel):
    id: UUID
    email: str
    temporary_password: str
    must_change_password: bool = True


class StaffStatusUpdate(BaseModel):
    is_active: bool


class UserSecurityUpdate(BaseModel):
    """Per-user multi-property assignment + geo-security policy (existing Staff & Roles inline editor)."""
    facility_ids: List[UUID] = Field(default_factory=list)
    geo_policy: Optional[UserGeoPolicy] = None


# ---------------------------------------------------------------------------
# Change Password
# ---------------------------------------------------------------------------
class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str
