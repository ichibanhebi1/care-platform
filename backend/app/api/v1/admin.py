# backend/app/api/v1/admin.py
# Symphony (care-platform) - Admin: RBAC role builder and staff provisioning

import secrets
import string
from datetime import datetime, timezone
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, update, delete

from backend.app.core.rbac import require_admin_role, require_any_role
from backend.app.core.security import hash_password
from backend.app.db.session import apply_audit_context, get_db
from backend.app.config import settings
from backend.app.models import Facility, User, UserFacilityRole, RolePreset, CustomRole, UserCustomRole
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.admin import (
    CreateUser,
    AssignRole,
    CreateCustomRole,
    AssignCustomRole,
)


router = APIRouter(prefix="/api/v1/admin", tags=["admin"])

# Frontend role-matrix presets use workspace short codes (CORP/ADMIN/RN/QMA/...)
# while core_auth.user_facility_roles.role is the `role_key` enum. Normalize the
# preset short codes (and common aliases) to a valid role_key before insert.
_ROLE_KEY_ALIASES = {
    "corp": "org_admin",              # Corporate Portfolio Admin -> org-wide admin
    "corp_admin": "org_admin",
    "admin": "facility_admin",        # Executive Director -> single-community admin
    "executive_director": "facility_admin",
    "don": "director_nursing",
    "qma": "med_aide",
    "med_tech": "med_aide",
    "cna": "cna",
    "cpt": "pharmacy_tech",
    "cph": "pharmacy_tech",
    "prop": "maintenance",
    "vend": "maintenance",
    "bill": "billing",
}
_VALID_ROLE_KEYS = {
    "super_admin", "org_admin", "facility_admin", "director_nursing", "rn",
    "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver",
    "pharmacy_tech", "billing", "maintenance", "family", "resident",
    "platform_super_admin",
}


def _normalize_role_key(raw: str | None, has_facilities: bool) -> str:
    default = "org_admin" if not has_facilities else "rn"
    if not raw:
        return default
    candidate = raw.strip().lower()
    if candidate in _ROLE_KEY_ALIASES:
        return _ROLE_KEY_ALIASES[candidate]
    if candidate in _VALID_ROLE_KEYS:
        return candidate
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail=f"Unsupported role '{raw}' for staff assignment.",
    )


@router.post("/roles", response_model=dict)
async def create_role(
    role_data: CreateCustomRole,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_admin_role(),
):
    """
    Create a custom role with permission matrix.
    RBAC-enforced: only org_admin/facility_admin can create custom roles.
    """
    # Verify org scope
    org_id = ctx.get("org_id", "")
    
    # Check if role already exists
    existing = await db.execute(
        select(CustomRole).where(
            CustomRole.org_id == org_id,
            CustomRole.name == role_data.name,
            CustomRole.is_active == True,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Custom role '{role_data.name}' already exists in this organization",
        )
    
    # Build permission_set from preset if based_on specified
    permission_set = {}
    if role_data.based_on_role:
        preset_result = await db.execute(
            select(RolePreset).where(RolePreset.role_key == role_data.based_on_role)
        )
        preset = preset_result.scalar_one_or_none()
        if preset:
            permission_set = preset.permission_set
    
    # Set default is_clinical and is_admin based on role type
    is_clinical = role_data.name in {"director_nursing", "rn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver"}
    is_admin_flag = role_data.name in {"super_admin", "org_admin", "facility_admin", "director_nursing"}
    
    new_role = CustomRole(
        org_id=org_id,
        name=role_data.name,
        description=role_data.description,
        permission_set=permission_set,
        based_on_role=role_data.based_on_role if role_data.based_on_role in [
            "super_admin", "org_admin", "facility_admin", "director_nursing", "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver"
        ] else None,
        is_clinical=is_clinical,
        is_admin=is_admin_flag,
        created_by=UUID(ctx.get("user_id", "00000000-0000-0000-0000-000000000000")),
    )
    
    db.add(new_role)
    await db.flush()
    
    return {
        "id": str(new_role.id),
        "name": new_role.name,
        "description": new_role.description,
        "permission_set": new_role.permission_set,
        "based_on_role": new_role.based_on_role,
        "is_clinical": new_role.is_clinical,
        "is_admin": new_role.is_admin,
        "created_at": new_role.created_at.isoformat(),
    }


@router.post("/users", response_model=dict, status_code=status.HTTP_201_CREATED)
async def create_user(
    user_data: CreateUser,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_admin_role(),
):
    """
    Provision a new staff account with optional facility role assignments.
    Supports both facility-scoped staff and org-wide Corporate staff (facility_id = None
    in 0-facility Corporations), strictly stamped to the active org_id.
    """
    ctx_org_id = UUID(str(ctx.get("org_id")))
    actor_id = UUID(str(ctx.get("user_id")))
    target_org_id = user_data.org_id if user_data.org_id else ctx_org_id

    if str(target_org_id) != str(ctx_org_id) and str(ctx.get("role") or "").lower() not in (
        "platform_super_admin",
        "platform_impl",
        "super_admin",
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot provision users in another organization.",
        )

    # Resolve facility assignments strictly within target_org_id (empty for org-wide Corp staff)
    requested_fac_ids: list[UUID] = []
    if user_data.facility_ids:
        requested_fac_ids.extend(user_data.facility_ids)
    elif user_data.facility_id:
        requested_fac_ids.append(user_data.facility_id)
    requested_fac_ids = list(dict.fromkeys(requested_fac_ids))

    if requested_fac_ids:
        fac_res = await db.execute(
            select(Facility.id).where(
                Facility.id.in_(requested_fac_ids),
                Facility.org_id == target_org_id,
                Facility.is_active == True,  # noqa: E712
            )
        )
        valid_fac_ids = {row[0] for row in fac_res.all()}
        if len(valid_fac_ids) != len(requested_fac_ids):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="One or more facility_ids do not belong to the active organization.",
            )

    # Check if user already exists
    existing = await db.execute(
        select(User).where(User.email.ilike(user_data.email.strip()))
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"User with email '{user_data.email}' already exists",
        )

    raw_password = (user_data.initial_password or user_data.password or "").strip()
    generated_temp_pw: str | None = None
    if not raw_password:
        alphabet_upper = string.ascii_uppercase
        alphabet_lower = string.ascii_lowercase
        alphabet_digits = string.digits
        symbols = "!@#$%^&*"
        core_chars = (
            [secrets.choice(alphabet_upper) for _ in range(2)]
            + [secrets.choice(alphabet_lower) for _ in range(6)]
            + [secrets.choice(alphabet_digits) for _ in range(3)]
            + [secrets.choice(symbols) for _ in range(2)]
        )
        secrets.SystemRandom().shuffle(core_chars)
        raw_password = "".join(core_chars)
        generated_temp_pw = raw_password

    password_hash = hash_password(raw_password)
    new_user_id = uuid4()
    primary_fac_id = requested_fac_ids[0] if requested_fac_ids else None
    role_key = _normalize_role_key(user_data.default_role, bool(requested_fac_ids))

    async with apply_audit_context(
        db,
        actor_id=str(actor_id),
        actor_role=ctx.get("role"),
        session_id=str(ctx.get("session_id")) if ctx.get("session_id") else None,
        org_id=str(target_org_id),
        facility_id=str(primary_fac_id) if primary_fac_id else None,
        source_channel=ctx.get("source_channel", "api"),
    ):
        new_user = User(
            id=new_user_id,
            org_id=target_org_id,
            email=user_data.email.strip(),
            password_hash=password_hash,
            full_name=user_data.full_name.strip(),
            phone=user_data.phone,
            is_active=user_data.is_active,
            mfa_enabled=user_data.mfa_enabled,
            force_password_change=user_data.must_change_password,
            is_platform_staff=False,
        )
        db.add(new_user)
        await db.flush()

        for fid in requested_fac_ids:
            db.add(
                UserFacilityRole(
                    user_id=new_user_id,
                    facility_id=fid,
                    role=role_key,
                    granted_by=actor_id,
                    is_active=True,
                )
            )

        db.add(
            LedgerEntry(
                event_type="user_provisioned",
                actor_id=actor_id,
                actor_role=ctx.get("role"),
                session_id=UUID(str(ctx.get("session_id"))) if ctx.get("session_id") else None,
                org_id=target_org_id,
                facility_id=primary_fac_id,
                source_channel=ctx.get("source_channel", "api"),
                table_name="core_auth.users",
                record_id=new_user_id,
                operation="INSERT",
                new_values={
                    "email": new_user.email,
                    "org_id": str(target_org_id),
                    "facility_ids": [str(f) for f in requested_fac_ids],
                    "role": role_key,
                    "temporary_password_issued": generated_temp_pw is not None,
                    "must_change_password": user_data.must_change_password,
                },
            )
        )
        await db.commit()

    resp = {
        "id": str(new_user.id),
        "email": new_user.email,
        "full_name": new_user.full_name,
        "org_id": str(new_user.org_id),
        "facility_id": str(primary_fac_id) if primary_fac_id else None,
        "facility_ids": [str(f) for f in requested_fac_ids],
        "role": role_key,
        "is_active": new_user.is_active,
        "mfa_enabled": new_user.mfa_enabled,
        "must_change_password": user_data.must_change_password,
        "temporary_password_issued": generated_temp_pw is not None,
        "created_at": new_user.created_at.isoformat() if getattr(new_user, "created_at", None) else datetime.now(timezone.utc).isoformat(),
    }
    if generated_temp_pw is not None:
        resp["generated_temporary_password"] = generated_temp_pw
    return resp


@router.post("/roles/assign", response_model=dict)
async def assign_custom_role(
    assign_data: AssignCustomRole,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_admin_role(),
):
    """
    Assign a custom role to a user at a facility.
    Enforces SOX segregation of duties: granted_by != user_id for privileged roles.
    """
    org_id = ctx.get("org_id", "")
    target_org_id = assign_data.org_id if assign_data.org_id else org_id
    
    # Verify custom role exists and is in same org
    role_result = await db.execute(
        select(CustomRole).where(
            CustomRole.id == assign_data.custom_role_id,
            CustomRole.org_id == target_org_id,
            CustomRole.is_active == True,
        )
    )
    custom_role = role_result.scalar_one_or_none()
    if not custom_role:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Custom role not found or not accessible",
        )
    
    # Verify user exists
    user_result = await db.execute(
        select(User).where(User.id == assign_data.user_id)
    )
    target_user = user_result.scalar_one_or_none()
    if not target_user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )
    
    # Check for existing assignment
    existing_result = await db.execute(
        select(UserCustomRole).where(
            UserCustomRole.user_id == assign_data.user_id,
            UserCustomRole.custom_role_id == assign_data.custom_role_id,
            UserCustomRole.facility_id == assign_data.facility_id,
            UserCustomRole.is_active == True,
        )
    )
    if existing_result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="User already has this custom role assignment",
        )
    
    # SOX: Check segregation of duties - grantor cannot be the same as grantee
    # This is enforced at DB level via chk_sod_custom_role_grant
    
    new_assignment = UserCustomRole(
        id=uuid4(),
        user_id=assign_data.user_id,
        custom_role_id=assign_data.custom_role_id,
        facility_id=assign_data.facility_id,
        granted_by=UUID(ctx.get("user_id", "00000000-0000-0000-0000-000000000000")),
        expires_at=assign_data.expires_at,
    )
    
    db.add(new_assignment)
    await db.flush()
    
    return {
        "id": str(new_assignment.id),
        "user_id": str(new_assignment.user_id),
        "custom_role_id": str(new_assignment.custom_role_id),
        "facility_id": str(new_assignment.facility_id),
        "granted_by": str(new_assignment.granted_by),
        "granted_at": new_assignment.granted_at.isoformat(),
        "expires_at": new_assignment.expires_at.isoformat() if new_assignment.expires_at else None,
        "is_active": new_assignment.is_active,
    }