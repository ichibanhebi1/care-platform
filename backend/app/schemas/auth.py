# backend/app/schemas/auth.py
# Symphony (care-platform) - Authentication, lock-screen shift roster, and passkey schemas

from datetime import datetime
from typing import Optional, List
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Login / Logout
# ---------------------------------------------------------------------------

class AuthLoginRequest(BaseModel):
    """Login credentials."""
    email: str = Field(..., description="User email address")
    password: str = Field(..., description="User password")
    source_channel: str = Field("api", description="Source channel for audit logging")
    facility_id: Optional[UUID] = Field(None, description="Facility to authenticate at (defaults to user's primary facility)")


class AuthLoginResponse(BaseModel):
    """Login response with session tokens."""
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int
    user_id: UUID
    org_id: UUID
    facility_id: Optional[UUID] = None
    role: str
    permissions: List[str]
    phi_allowed: bool
    is_platform_staff: bool = False
    platform_role: Optional[str] = None


class AuthLogoutRequest(BaseModel):
    """Logout request."""
    source_channel: str = Field("api", description="Source channel for audit logging")


class AuthLogoutResponse(BaseModel):
    """Logout confirmation."""
    message: str
    logged_out_at: datetime


# ---------------------------------------------------------------------------
# Me (current user profile)
# ---------------------------------------------------------------------------

class UserProfileRead(BaseModel):
    """Current authenticated user profile."""
    id: UUID
    email: str
    full_name: Optional[str] = None
    is_active: bool
    staff_category: Optional[str] = None
    default_facility_id: Optional[UUID] = None
    org_id: UUID
    pin_registered: bool = False
    has_shift_pin: bool = False
    passkey_registered: bool = False
    facilities: List[UUID] = []
    active_role: Optional[str] = None
    is_locked: bool = False
    is_platform_staff: bool = False
    platform_role: Optional[str] = None
    # Password expiry
    password_expires_at: Optional[datetime] = None
    days_until_expiry: Optional[int] = None
    force_password_change: bool = False
    # Geo-security
    geo_restriction_enabled: bool = False
    geo_enforcement_mode: str = "enforce"
    geo_allowed_countries: List[str] = ["US"]
    geo_allowed_states: List[str] = []
    geo_allowed_cidrs: List[str] = []
    geo_allow_private_lan: bool = True


class AuthMeResponse(BaseModel):
    """GET /api/v1/auth/me response."""
    user: UserProfileRead


class ShiftPinUpdateRequest(BaseModel):
    """Self-service Shift PIN set/reset (4-6 numeric digits)."""
    new_pin: str = Field(..., min_length=4, max_length=6, pattern=r"^\d{4,6}$")
    confirm_pin: Optional[str] = Field(default=None, min_length=4, max_length=6)


class ShiftPinUpdateResponse(BaseModel):
    has_shift_pin: bool = True
    pin_registered: bool = True
    message: str = "Shift PIN updated"


# ---------------------------------------------------------------------------
# Shift check-in / check-out
# ---------------------------------------------------------------------------

class ShiftCheckinRequest(BaseModel):
    """Check into a facility shift."""
    facility_id: UUID = Field(..., description="Facility to check into")
    shift_label: str = Field("Day Shift", description="Shift label (e.g., 'Day Shift', 'Night Shift')")
    station_zone: Optional[str] = Field(None, description="Station/zone assignment")


class ShiftCheckinResponse(BaseModel):
    """Shift check-in confirmation."""
    session_id: UUID
    facility_id: UUID
    user_id: UUID
    active_role: str
    staff_category: str
    shift_label: str
    station_zone: Optional[str] = None
    checked_in_at: datetime
    expires_at: datetime


class ShiftCheckoutRequest(BaseModel):
    """Check out of current shift."""
    source_channel: str = Field("api", description="Source channel for audit logging")


class ShiftCheckoutResponse(BaseModel):
    """Shift check-out confirmation."""
    session_id: UUID
    checked_out_at: datetime


# ---------------------------------------------------------------------------
# Terminal lock / unlock
# ---------------------------------------------------------------------------

class AuthLockRequest(BaseModel):
    """Lock the active terminal/session."""
    source_channel: str = Field("api", description="Source channel for audit logging")


class AuthLockResponse(BaseModel):
    """Lock confirmation."""
    session_id: UUID
    locked_at: datetime


class AuthUnlockPinRequest(BaseModel):
    """Unlock terminal via Argon2id shift PIN."""
    pin: str = Field(..., description="Shift PIN (verified against stored Argon2id hash)")


class AuthUnlockPinResponse(BaseModel):
    """Unlock confirmation."""
    session_id: UUID
    unlocked_at: datetime


# ---------------------------------------------------------------------------
# Shift roster
# ---------------------------------------------------------------------------

class ShiftRosterEntryRead(BaseModel):
    """Single entry in the active shift roster."""
    id: UUID
    user_id: UUID
    user_email: str
    user_full_name: Optional[str] = None
    active_role: str
    staff_category: str
    shift_label: str
    station_zone: Optional[str] = None
    checked_in_at: datetime
    last_activity_at: datetime
    locked_at: Optional[datetime] = None
    is_active: bool


class ShiftRosterRead(BaseModel):
    """GET /api/v1/auth/shift-roster response."""
    facility_id: UUID
    staff_count: int
    staff: List[ShiftRosterEntryRead]


# ---------------------------------------------------------------------------
# Passkey / WebAuthn
# ---------------------------------------------------------------------------

class PasskeyOptionsRequest(BaseModel):
    """Request WebAuthn authentication options."""
    user_id: Optional[UUID] = Field(None, description="User ID (defaults to current user)")


class PasskeyOptionsResponse(BaseModel):
    """WebAuthn authentication options (challenge)."""
    challenge: str = Field(..., description="Base64-encoded challenge")
    rp_id: str = Field(..., description="Relying party ID")
    allow_credentials: List[dict] = Field(default_factory=list, description="Allowed credential IDs")
    user_verification: str = Field("preferred", description="User verification requirement")


class PasskeyVerifyRequest(BaseModel):
    """Verify WebAuthn authentication response."""
    credential_id: str = Field(..., description="Base64-encoded credential ID")
    authenticator_data: str = Field(..., description="Base64-encoded authenticator data")
    client_data_json: str = Field(..., description="Base64-encoded client data JSON")
    signature: str = Field(..., description="Base64-encoded signature")


class PasskeyVerifyResponse(BaseModel):
    """Passkey verification result."""
    verified: bool
    user_id: UUID
    verified_at: datetime


# ---------------------------------------------------------------------------
# Lock status
# ---------------------------------------------------------------------------

class LockStatusRead(BaseModel):
    """Terminal lock status."""
    session_id: UUID
    is_locked: bool
    locked_at: Optional[datetime] = None
    locked_by: Optional[UUID] = None

    model_config = ConfigDict(from_attributes=True)
