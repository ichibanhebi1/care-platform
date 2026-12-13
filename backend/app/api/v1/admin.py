# backend/app/api/v1/admin.py
# Symphony (care-platform) - Admin: RBAC role builder and staff provisioning

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, update, delete

from backend.app.core.rbac import require_admin_role, require_any_role
from backend.app.db.session import get_db
from backend.app.config import settings
from backend.app.models import User, UserFacilityRole, RolePreset, CustomRole, UserCustomRole
from backend.app.models.core_auth import role_key as role_key_enum
from backend.app.schemas.admin import (
    CreateUser,
    AssignRole,
    CreateCustomRole,
    AssignCustomRole,
)


router = APIRouter(prefix="/api/v1/admin", tags=["admin"])


@router.post("/roles", response_model=dict)
async def create_role(
    role_data: CreateCustomRole,
    db: AsyncSession = Depends(get_db),
    ctx: dict = Depends(require_admin_role),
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


@router.post("/users", response_model=dict)
async def create_user(
    user_data: CreateUser,
    db: AsyncSession = Depends(get_db),
    ctx: dict = Depends(require_admin_role),
):
    """
    Provision a new staff account with role assignments.
    RBAC-enforced: only admin roles can provision users.
    """
    org_id = ctx.get("org_id", "")
    
    # Check if user already exists
    existing = await db.execute(
        select(User).where(User.email == user_data.email)
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"User with email '{user_data.email}' already exists",
        )
    
    # Hash password
    password_hash = hash_password(user_data.password)
    
    new_user = User(
        id=uuid4(),
        org_id=org_id,
        email=user_data.email,
        password_hash=password_hash,
        full_name=user_data.full_name,
        phone=user_data.phone,
        is_active=user_data.is_active if hasattr(user_data, 'is_active') else True,
        mfa_enabled=user_data.mfa_enabled if hasattr(user_data, 'mfa_enabled') else False,
    )
    
    db.add(new_user)
    await db.flush()
    
    # Assign default role if specified
    if user_data.default_role:
        # Validate role exists
        role_result = await db.execute(
            select(CustomRole).where(
                CustomRole.org_id == org_id,
                CustomRole.name == user_data.default_role,
                CustomRole.is_active == True,
            )
        )
        custom_role = result.scalar_one_or_none()
        if not custom_role:
            # Try standard role preset
            role_result = await db.execute(
                select(RolePreset).where(RolePreset.role_key == user_data.default_role)
            )
            preset = result.scalar_one_or_none()
            if preset:
                # Create user-facility-role mapping
                # ... (need facility_id)
                pass
    
    return {
        "id": str(new_user.id),
        "email": new_user.email,
        "full_name": new_user.full_name,
        "org_id": str(new_user.org_id),
        "is_active": new_user.is_active,
        "mfa_enabled": new_user.mfa_enabled,
        "created_at": new_user.created_at.isoformat(),
    } if hasattr(new_user, 'created_at') else {}


@router.post("/roles/assign", response_model=dict)
async def assign_custom_role(
    assign_data: AssignCustomRole,
    db: AsyncSession = Depends(get_db),
    ctx: dict = Depends(require_admin_role),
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