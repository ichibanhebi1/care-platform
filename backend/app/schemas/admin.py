# backend/app/schemas/admin.py
# Symphony (care-platform) - Admin request/response schemas

from datetime import date, datetime
from uuid import UUID
from typing import Optional, List, Dict, Any

from pydantic import BaseModel, Field


class CreateCustomRole(BaseModel):
    """Create a new custom role with permission matrix."""
    name: str = Field(..., min_length=1, max_length=64, description="Role display name")
    description: Optional[str] = Field(None, description="Role description")
    based_on_role: Optional[str] = Field(
        None,
        description="Standard role preset to base permissions on (super_admin, org_admin, facility_admin, director_nursing, rn, lpn, np, pa, md, do, rph, cna, med_aide, caregiver)",
    )
    permission_override: Optional[Dict[str, Any]] = Field(
        None,
        description="Override specific permissions in the preset matrix",
    )


class AssignCustomRole(BaseModel):
    """Assign a custom role to a user at a facility."""
    user_id: UUID = Field(..., description="Target user UUID")
    custom_role_id: UUID = Field(..., description="Custom role UUID to assign")
    facility_id: UUID = Field(..., description="Facility UUID assignment scope")
    org_id: Optional[UUID] = Field(None, description="Organization UUID (defaults to context org)")
    expires_at: Optional[datetime] = Field(None, description="Optional expiry date/time")


class CreateUser(BaseModel):
    """Provision a new staff account."""
    email: str = Field(..., min_length=1, max_length=254, description="User email (CITEXT)")
    full_name: str = Field(..., min_length=1, max_length=128, description="User full name")
    password: Optional[str] = Field(None, min_length=8, max_length=128, description="Password (will be hashed)")
    initial_password: Optional[str] = Field(None, min_length=8, max_length=128, description="Initial password (validated & Argon2id hashed)")
    must_change_password: bool = Field(True, description="Require password rotation on first login")
    phone: Optional[str] = Field(None, max_length=32, description="Phone number")
    default_role: Optional[str] = Field(
        None,
        description="Default role preset or custom role name to assign",
    )
    org_id: Optional[UUID] = Field(None, description="Target organization UUID (defaults to active context org)")
    facility_id: Optional[UUID] = Field(None, description="Primary facility UUID (None for org-wide corporate staff)")
    facility_ids: List[UUID] = Field(default_factory=list, description="Assigned facility UUIDs")
    mfa_enabled: bool = Field(False, description="Whether to enable MFA for this user")
    is_active: bool = Field(True, description="Whether account is active")


class AssignRole(BaseModel):
    """Assign a standard role preset to a user."""
    user_id: UUID = Field(..., description="Target user UUID")
    role_key: str = Field(
        ...,
        description="Standard role key (role_key enum value)",
    )
    facility_id: UUID = Field(..., description="Facility UUID assignment scope")


class UserRead(BaseModel):
    """Read user info."""
    id: UUID
    email: str
    full_name: str
    phone: Optional[str] = None
    is_active: bool
    mfa_enabled: bool
    org_id: UUID
    created_at: datetime


class RolePresetRead(BaseModel):
    """Standard role preset info."""
    role_key: str
    display_name: str
    description: Optional[str]
    is_clinical: bool
    is_admin: bool
    permission_set: Dict[str, Any]


class CustomRoleRead(BaseModel):
    """Custom role info."""
    id: UUID
    name: str
    description: Optional[str]
    permission_set: Dict[str, Any]
    based_on_role: Optional[str]
    is_clinical: bool
    is_admin: bool
    is_active: bool
    created_at: datetime