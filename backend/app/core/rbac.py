# backend/app/core/rbac.py
# Symphony (care-platform) - RBAC dependencies and permission guards

from functools import wraps
from typing import Annotated, Any, Callable, Optional
from uuid import UUID, uuid4

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
from backend.app.core.security import decode_token, TokenPayload
from backend.app.db.session import get_db
from backend.app.models import User, UserFacilityRole, Facility


class AuthContext:
    """Authenticated request context with RBAC info."""
    def __init__(
        self,
        token: TokenPayload,
        user: User,
        ufr: UserFacilityRole,
        db: AsyncSession,
    ):
        self.token = token
        self.user = user
        self.ufr = ufr
        self.db = db
        
        # Convenience properties
        self.user_id = token.sub
        self.session_id = token.session_id
        self.org_id = token.org_id
        self.facility_id = token.facility_id
        self.role = token.role
        self.permissions = token.perissions if hasattr(token, 'perissions') else token.permissions
        self.source_channel = token.source_channel
        self.phi_allowed = token.phi_allowed
        self.sox_grant_id = getattr(token, "sox_grant_id", None)
        self.platform_scope_profile = (
            getattr(token, "platform_scope_profile", None)
            or getattr(user, "platform_scope_profile", None)
            or "full"
        )

    def get(self, key: str, default=None):
        """Dict-compatible accessor so AuthContext can be used where a dict is expected."""
        return getattr(self, key, default)

    def has_permission(self, permission: str) -> bool:
        """Check if current context has a specific permission."""
        return permission in self.permissions or "*" in self.permissions

    def has_any_permission(self, permissions: list[str]) -> bool:
        """Check if current context has any of the specified permissions."""
        return any(p in self.permissions for p in permissions) or "*" in self.permissions

    def has_role(self, role: str) -> bool:
        """Check if current context has a specific role."""
        return self.role == role

    def has_any_role(self, roles: list[str]) -> bool:
        """Check if current context has any of the specified roles."""
        return self.role in roles

    def require_permission(self, permission: str) -> None:
        """Raise 403 if permission not granted."""
        if not self.has_permission(permission):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Permission denied: {permission} required",
            )

    def require_any_permission(self, permissions: list[str]) -> None:
        """Raise 403 if none of the permissions granted."""
        if not self.has_any_permission(permissions):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Permission denied: one of {permissions} required",
            )

    def require_role(self, role: str) -> None:
        """Raise 403 if role doesn't match."""
        if not self.has_role(role):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role required: {role}",
            )

    def require_any_role(self, roles: list[str]) -> None:
        """Raise 403 if role not in list."""
        if not self.has_any_role(roles):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"One of roles required: {roles}",
            )


async def get_current_context(
    request: Request,
    authorization: Annotated[Optional[str], Header()] = None,
    db: AsyncSession = Depends(get_db),
) -> AuthContext:
    """
    FastAPI dependency to get authenticated context.
    Sets PostgreSQL GUCs for audit trail.
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization header",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    token_str = authorization[7:]  # Strip "Bearer "
    token = decode_token(token_str)
    
    # Fetch user
    user_result = await db.execute(
        select(User).where(User.id == UUID(token.sub))
    )
    user = user_result.scalar_one_or_none()
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive",
        )
    
    # Fetch active facility role (or allow org-scoped session when facility_id is None
    # for zero-facility organizations entered by platform staff / org_admin).
    ufr = None
    if token.facility_id:
        ufr_result = await db.execute(
            select(UserFacilityRole).where(
                UserFacilityRole.user_id == user.id,
                UserFacilityRole.facility_id == UUID(token.facility_id),
                UserFacilityRole.is_active == True,
            )
        )
        ufr = ufr_result.scalar_one_or_none()

    if not ufr:
        is_platform_staff_role = bool(
            user.is_platform_staff
            and user.platform_role in ("platform_super_admin", "platform_impl", "platform_support")
        )
        is_platform_super = bool(
            user.is_platform_staff and user.platform_role == "platform_super_admin"
        )
        is_org_admin = token.role in ("org_admin", "super_admin", "platform_super_admin")

        if token.facility_id:
            # Platform super_admin and org_admin get org-wide facility access
            # without requiring a per-facility UserFacilityRole row.
            target_facility_id = UUID(token.facility_id)

            # Verify the target facility belongs to the user's org
            fac_result = await db.execute(
                select(Facility.id).where(
                    Facility.id == target_facility_id,
                    Facility.org_id == token.org_id,
                )
            )
            if not fac_result.first():
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Facility not in your organization",
                )

            if is_platform_super or is_platform_staff_role or is_org_admin:
                # Find any active role for this user to use as ufr template
                ufr_result2 = await db.execute(
                    select(UserFacilityRole).where(
                        UserFacilityRole.user_id == user.id,
                        UserFacilityRole.is_active == True,  # noqa: E712
                    ).limit(1)
                )
                ufr = ufr_result2.scalar_one_or_none()
                if ufr is None:
                    # No role row exists at all - create a synthetic ufr
                    ufr = UserFacilityRole(
                        id=uuid4(),
                        user_id=user.id,
                        facility_id=target_facility_id,
                        role=token.role,
                        is_active=True,
                    )
            else:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="No active role at this facility",
                )
        else:
            # Zero-facility org-scoped session: permitted for platform staff and org_admin
            if is_platform_staff_role or is_org_admin:
                ufr = UserFacilityRole(
                    id=uuid4(),
                    user_id=user.id,
                    facility_id=None,
                    role=token.role,
                    is_active=True,
                )
            else:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="No active facility in session",
                )
    
    # Check session validity
    # (In production, also check core_auth.sessions table for revocation)
    
    # Build permissions from role preset + custom roles
    permissions = _build_permissions(token.role, ufr, db)
    
    # Create context with merged permissions (exclude permissions from model_dump
    # to avoid passing it twice — once via **dump and once as a kwarg).
    token_with_perms = TokenPayload(
        **token.model_dump(exclude={"permissions"}),
        permissions=permissions,
    )
    
    ctx = AuthContext(token_with_perms, user, ufr, db)
    
    # Set PostgreSQL GUCs for audit trail (single SET_CONFIG SELECT so asyncpg
    # can prepare it in one call — comma-separated SET LOCAL is invalid SQL).
    await db.execute(
        text(
            "SELECT "
            + ", ".join(
                f"set_config('{k}', '{v}', true)"
                for k, v in {
                    "app.actor_id": ctx.user_id,
                    "app.actor_role": ctx.role,
                    "app.session_id": ctx.session_id,
                    "app.tenant_id": ctx.org_id or "",
                    "app.org_id": ctx.org_id,
                    "app.facility_id": ctx.facility_id or "",
                    "app.source_channel": ctx.source_channel,
                    "app.sox_grant_id": ctx.sox_grant_id or "",
                }.items()
            )
        )
    )
    
    # Attach to request state for downstream access
    request.state.auth = ctx
    
    return ctx


def _build_permissions(role: str, ufr: UserFacilityRole, db: AsyncSession) -> list[str]:
    """Build flattened permission list from role preset and custom roles."""
    # In a full implementation, this would query core_iam.role_presets
    # and core_iam.custom_roles/user_custom_roles
    # For now, return basic role-based permissions
    role_permissions = {
        "platform_super_admin": ["*"],
        "platform_impl": ["organizations.read", "facilities.*", "users.read", "work_orders.*", "residents.read", "medications.read", "reports.*"],
        "platform_support": ["organizations.read", "facilities.read", "users.read", "work_orders.*", "residents.read", "medications.read", "reports.read"],
        "super_admin": ["*"],
        "org_admin": ["organizations.read", "organizations.update", "facilities.*", "users.*", "roles.*", "reports.*"],
        "facility_admin": ["facilities.read", "facilities.update", "users.read", "users.update", "roles.read", "roles.assign", "reports.*", "incidents.*"],
        "director_nursing": ["residents.*", "care_plans.*", "medications.read", "medications.verify", "administrations.*", "staff.read", "staff.schedule", "incidents.*"],
        "rn": ["residents.read", "residents.update", "vitals.*", "medications.read", "medications.administer", "medications.hold", "administrations.*", "care_plans.read", "care_plans.update", "orders.read", "orders.verify", "incidents.create", "incidents.read"],
        "lpn": ["residents.read", "vitals.create", "vitals.read", "medications.read", "medications.administer", "administrations.create", "administrations.read", "care_plans.read"],
        "np": ["residents.*", "vitals.*", "medications.*", "administrations.*", "care_plans.*", "orders.*"],
        "pa": ["residents.*", "vitals.*", "medications.read", "medications.prescribe", "medications.administer", "administrations.*", "care_plans.read", "care_plans.update", "orders.*"],
        "md": ["residents.*", "vitals.*", "medications.*", "administrations.read", "administrations.verify", "care_plans.*", "orders.*"],
        "do": ["residents.*", "vitals.*", "medications.*", "administrations.read", "administrations.verify", "care_plans.*", "orders.*"],
        "rph": ["medications.*", "orders.read", "orders.verify", "administrations.read", "formulary.*"],
        "cna": ["residents.read", "vitals.create", "vitals.read", "administrations.read", "care_tasks.*"],
        "med_aide": ["residents.read", "medications.read", "medications.administer_limited", "administrations.create", "administrations.read"],
        "caregiver": ["residents.read", "vitals.read", "care_tasks.create", "care_tasks.read"],
        "pharmacy_tech": ["medications.read", "medications.prep", "orders.read", "inventory.*"],
        "billing": ["billing.*", "residents.read", "reports.*"],
        "maintenance": ["work_orders.*", "assets.read", "assets.update", "safety.read"],
        "family": ["residents.read_limited", "communications.*"],
        "resident": ["self.read", "self.update_limited", "communications.*"],
    }
    return role_permissions.get(role, [])


# Dependency shortcuts
RequireAuth = Annotated[AuthContext, Depends(get_current_context)]


def require_permission(permission: str) -> Callable:
    """Decorator to require a specific permission."""
    def dependency(ctx: RequireAuth) -> AuthContext:
        ctx.require_permission(permission)
        return ctx
    return Depends(dependency)


def require_any_permission(permissions: list[str]) -> Callable:
    """Decorator to require any of the specified permissions."""
    def dependency(ctx: RequireAuth) -> AuthContext:
        ctx.require_any_permission(permissions)
        return ctx
    return Depends(dependency)


def require_role(role: str) -> Callable:
    """Decorator to require a specific role."""
    def dependency(ctx: RequireAuth) -> AuthContext:
        ctx.require_role(role)
        return ctx
    return Depends(dependency)


_CLINICAL_ROUTE_ROLES = {"rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "med_aide"}

_PROPERTY_ONLY_PERMISSIONS = [
    "organizations.read",
    "facilities.read",
    "facilities.update",
    "work_orders.*",
    "assets.*",
    "property.*",
    "units.*",
    "leases.*",
]

_CLINICAL_PERMISSIONS = [
    "residents.*",
    "vitals.*",
    "medications.*",
    "administrations.*",
    "care_plans.*",
    "orders.*",
    "reports.*",
]


def compute_effective_platform_permissions(
    platform_role: Optional[str],
    scope_profile: Optional[str],
    target_org_type: Optional[str],
) -> list[str]:
    """Compute effective permissions as the intersection of Symphony Role Matrix
    (platform_role + scope_profile) and the target organization's enabled modules."""
    role = (platform_role or "platform_support").strip().lower()
    profile = (scope_profile or "full").strip().lower()
    org_type = (target_org_type or "senior_living").strip().lower()

    # Property-only platform staff can NEVER access clinical/eMAR PHI, even in hybrid/senior_living orgs
    if profile == "property_only":
        return list(_PROPERTY_ONLY_PERMISSIONS)

    # Property-management target orgs have no clinical/eMAR module enabled
    if org_type == "property_management":
        if role == "platform_super_admin":
            return list(_PROPERTY_ONLY_PERMISSIONS) + ["users.*", "roles.*", "billing.*", "audit.read"]
        return list(_PROPERTY_ONLY_PERMISSIONS)

    if profile == "clinical_only":
        return list(_CLINICAL_PERMISSIONS)

    if role == "platform_super_admin":
        return ["*"]

    return list(_PROPERTY_ONLY_PERMISSIONS) + ["residents.read", "medications.read", "reports.read"]


def assert_clinical_access_allowed(ctx: Any) -> None:
    """Block property-only Symphony platform staff from clinical/eMAR PHI routes."""
    scope_profile = (
        ctx.get("platform_scope_profile")
        if isinstance(ctx, dict)
        else getattr(ctx, "platform_scope_profile", None)
    )
    if str(scope_profile or "").strip().lower() == "property_only":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Property-only Symphony staff cannot access clinical or eMAR PHI",
        )


def require_any_role(roles: list[str]) -> Callable:
    """Decorator to require any of the specified roles."""
    is_clinical_route = bool(set(roles) & _CLINICAL_ROUTE_ROLES)

    def dependency(ctx: RequireAuth) -> AuthContext:
        ctx.require_any_role(roles)
        if is_clinical_route:
            assert_clinical_access_allowed(ctx)
        return ctx
    return Depends(dependency)


def require_clinical_role() -> Callable:
    """Decorator to require any clinical role."""
    clinical_roles = ["rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver", "director_nursing"]
    return require_any_role(clinical_roles)


def require_admin_role() -> Callable:
    """Decorator to require any admin role."""
    admin_roles = ["super_admin", "org_admin", "facility_admin", "director_nursing", "platform_super_admin"]
    return require_any_role(admin_roles)


def require_prescriber_role() -> Callable:
    """Decorator to require a prescriber role (can create medication orders)."""
    prescriber_roles = ["np", "pa", "md", "do"]
    return require_any_role(prescriber_roles)


def require_emar_role() -> Callable:
    """Decorator to require eMAR administration role."""
    emar_roles = ["rn", "lpn", "np", "pa", "md", "do", "rph", "med_aide", "director_nursing"]
    return require_any_role(emar_roles)


def require_c2_witness_role() -> Callable:
    """Decorator to require a role that can witness C-II administrations."""
    # Typically RN, RPh, MD/DO, NP, PA
    witness_roles = ["rn", "rph", "md", "do", "np", "pa", "director_nursing"]
    return require_any_role(witness_roles)