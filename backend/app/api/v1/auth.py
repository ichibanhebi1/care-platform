# backend/app/api/v1/auth.py
# Symphony (care-platform) - Authentication, lock-screen shift roster, and passkey endpoints

from datetime import datetime, timedelta, timezone
from typing import Optional, List
from uuid import UUID, uuid4
import hashlib

from fastapi import APIRouter, Depends, HTTPException, Query, Body, status
from sqlalchemy import select, func, and_, or_, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import (
    AuthContext,
    require_any_role,
    get_current_context,
    _build_permissions,
)
from backend.app.core.security import (
    hash_password,
    verify_password,
    create_access_token,
    create_refresh_token,
    decode_token,
    TokenPayload,
)
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import User, UserFacilityRole, Facility, SecurityPolicy
from backend.app.models.core_auth import Session as AuthSession
from backend.app.models.core_audit import LedgerEntry
from backend.app.config import settings
from backend.app.schemas.auth import (
    AuthLoginRequest,
    AuthLoginResponse,
    AuthLogoutRequest,
    AuthLogoutResponse,
    UserProfileRead,
    AuthMeResponse,
    ShiftPinUpdateRequest,
    ShiftPinUpdateResponse,
    ShiftCheckinRequest,
    ShiftCheckinResponse,
    ShiftCheckoutRequest,
    ShiftCheckoutResponse,
    AuthLockRequest,
    AuthLockResponse,
    AuthUnlockPinRequest,
    AuthUnlockPinResponse,
    ShiftRosterRead,
    ShiftRosterEntryRead,
    PasskeyOptionsRequest,
    PasskeyOptionsResponse,
    PasskeyVerifyRequest,
    PasskeyVerifyResponse,
    LockStatusRead,
)
from backend.app.schemas.platform import ChangePasswordRequest, UserGeoPolicy

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

# Symphony Root Organization (org_type = 'platform')
SYMPHONY_ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")

# Roles permitted to view the shift roster
SHIFT_ROSTER_ROLES = [
    "platform_super_admin",
    "super_admin", "org_admin", "facility_admin", "director_nursing",
    "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide",
    "maintenance", "caregiver", "pharmacy_tech",
]

# Roles denied from the shift roster
SHIFT_ROSTER_DENIED_ROLES = ["family", "unauthenticated"]

# Staff category mapping by role
ROLE_STAFF_CATEGORY = {
    "rn": "clinical",
    "lpn": "clinical",
    "np": "clinical",
    "pa": "clinical",
    "md": "clinical",
    "do": "clinical",
    "rph": "clinical",
    "director_nursing": "clinical",
    "cna": "clinical",
    "med_aide": "clinical",
    "caregiver": "clinical",
    "maintenance": "maintenance",
    "facility_admin": "administrative",
    "org_admin": "administrative",
    "super_admin": "administrative",
    "pharmacy_tech": "administrative",
}


def _require_ctx_fields(ctx) -> tuple[str, str, str]:
    """Fail closed if user_id / org_id / facility_id is missing from the auth context."""
    if hasattr(ctx, "get"):
        user_id = ctx.get("user_id")
        org_id = ctx.get("org_id")
        facility_id = ctx.get("facility_id")
    else:
        user_id = getattr(ctx, "user_id", None)
        org_id = getattr(ctx, "org_id", None)
        facility_id = getattr(ctx, "facility_id", None)
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="user_id missing from request context",
        )
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="org_id missing from request context",
        )
    if not facility_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="facility_id missing from request context",
        )
    return user_id, org_id, facility_id


# ---------------------------------------------------------------------------
# Password policy validation
# ---------------------------------------------------------------------------
async def _get_security_policy(db: AsyncSession, org_id: UUID) -> Optional[SecurityPolicy]:
    result = await db.execute(select(SecurityPolicy).where(SecurityPolicy.org_id == org_id))
    return result.scalar_one_or_none()


def _validate_password_policy(
    password: str,
    policy: SecurityPolicy,
    password_history: list,
) -> tuple[bool, Optional[str]]:
    """Validate password against org security policy. Returns (ok, error_detail)."""
    if len(password) < policy.min_password_length:
        return False, f"Password must be at least {policy.min_password_length} characters"
    if policy.require_uppercase and not any(c.isupper() for c in password):
        return False, "Password must contain at least one uppercase letter"
    if policy.require_lowercase and not any(c.islower() for c in password):
        return False, "Password must contain at least one lowercase letter"
    if policy.require_number and not any(c.isdigit() for c in password):
        return False, "Password must contain at least one digit"
    if policy.require_special and not any(c in "!@#$%^&*()_+-=[]{}|;:,.<>?" for c in password):
        return False, "Password must contain at least one special character"

    # Password history reuse check
    if policy.password_history_count > 0:
        for entry in password_history[-policy.password_history_count:]:
            if isinstance(entry, dict) and entry.get("password_hash"):
                if verify_password(password, entry["password_hash"]):
                    return False, "Password cannot be reused within history window"

    return True, None


def _compute_password_expiry(policy: SecurityPolicy) -> Optional[datetime]:
    if policy.password_max_age_days == 0:
        return None
    return datetime.now(timezone.utc) + timedelta(days=policy.password_max_age_days)


async def _get_primary_facility_for_user(
    db: AsyncSession,
    user_id: UUID,
) -> UUID | None:
    """Return the user's earliest active facility role (primary facility), or None."""
    result = await db.execute(
        select(UserFacilityRole.facility_id)
        .where(
            UserFacilityRole.user_id == user_id,
            UserFacilityRole.is_active == True,  # noqa: E712
        )
        .order_by(UserFacilityRole.facility_id.asc())
        .limit(1)
    )
    row = result.scalar_one_or_none()
    return row


async def _get_user_facility_role(
    db: AsyncSession,
    user_id: UUID,
    facility_id: UUID,
) -> tuple[User | None, UserFacilityRole | None]:
    """Fetch user and their active UserFacilityRole at a facility."""
    result = await db.execute(
        select(User, UserFacilityRole)
        .join(UserFacilityRole, UserFacilityRole.user_id == User.id)
        .where(
            User.id == user_id,
            User.is_active == True,  # noqa: E712
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,  # noqa: E712
        )
    )
    row = result.first()
    if not row:
        return None, None
    return row[0], row[1]


async def _resolve_user_by_email(db: AsyncSession, email: str) -> Optional[User]:
    """Fetch user by email (case-insensitive) with symmetric @symphony.io <-> @symphony.ai fallback."""
    normalized = email.strip()
    user_result = await db.execute(select(User).where(User.email.ilike(normalized)))
    user = user_result.scalar_one_or_none()
    if user:
        return user

    lower = normalized.lower()
    alt_email: Optional[str] = None
    if lower.endswith("@symphony.io"):
        alt_email = normalized[:-3] + ".ai"
    elif lower.endswith("@symphony.ai"):
        alt_email = normalized[:-3] + ".io"

    if alt_email:
        alias_result = await db.execute(select(User).where(User.email.ilike(alt_email)))
        user = alias_result.scalar_one_or_none()
    return user


async def _resolve_login_scope(
    db: AsyncSession,
    user: User,
    requested_facility_id: Optional[UUID] = None,
) -> tuple[UUID, Optional[UUID], str, Optional[UserFacilityRole], bool]:
    """Resolve (org_id, facility_id, role, ufr, is_platform_login) for auth_login and passkey_login.

    Platform staff without an explicit customer facility_id ALWAYS authenticate into the
    Symphony Root Organization (SYMPHONY_ROOT_ORG_ID) with facility_id=None and their
    true platform_role — never falling back to a customer facility org_admin role.
    """
    is_platform_login = bool(user.is_platform_staff and user.platform_role)
    facility_id = requested_facility_id
    ufr: Optional[UserFacilityRole] = None

    if is_platform_login and not facility_id:
        return SYMPHONY_ROOT_ORG_ID, None, user.platform_role, None, True

    if not facility_id:
        facility_id = await _get_primary_facility_for_user(db, user.id)
        if not facility_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="No facility specified and user has no active facility role",
            )

    # Resolve the facility's owning org so org_id/facility_id can never be
    # cross-joined across two different organizations.
    fac_result = await db.execute(select(Facility.org_id).where(Facility.id == facility_id))
    fac_row = fac_result.first()
    if not fac_row:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Facility not found",
        )
    token_org_id = fac_row[0]

    # Get active role at facility (platform staff carry their true platform_role)
    user_obj, ufr = await _get_user_facility_role(db, user.id, facility_id)
    if not is_platform_login and (not user_obj or not ufr):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No active role assignment at facility",
        )
    effective_role = user.platform_role if is_platform_login else ufr.role
    return token_org_id, facility_id, effective_role, ufr, is_platform_login


# ---------------------------------------------------------------------------
# Login
# ---------------------------------------------------------------------------

@router.post("/login", response_model=AuthLoginResponse, status_code=status.HTTP_200_OK)
async def auth_login(
    login: AuthLoginRequest,
    db: AsyncSession = Depends(get_db),
):
    """Authenticate user and establish a session.

    Supports password verification plus APP_ENV=development seeded persona login
    when enabled. Logs auth_login to core_audit.ledger.
    """
    user = await _resolve_user_by_email(db, login.email)

    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )

    # Verify password (Argon2id) BEFORE resolving facility/role scope so an
    # invalid credential always returns 401 instead of leaking role/facility
    # state via a 403.
    password_valid = False
    if user.password_hash:
        try:
            password_valid = verify_password(login.password, user.password_hash)
        except Exception:
            password_valid = False

    # Development seeded persona fallback
    if not password_valid and settings.APP_ENV == "development":
        # Seeded persona login: allow well-known test credentials.
        # Passwords are intentionally NOT hardcoded here — they come from
        # DEV_DON_PASSWORD / DEV_RPH_PASSWORD / DEV_RN_PASSWORD (gitignored dev config).
        # Empty settings mean the persona is disabled until configured.
        email_l = login.email.strip().lower()
        is_platform_hint = bool(
            getattr(user, "is_platform_staff", False)
            and getattr(user, "platform_role", None) == "platform_super_admin"
        ) or email_l in ("peter@symphony.io", "peter@symphony.ai")
        if (
            settings.DEV_DON_PASSWORD
            and login.email == "don@willowbrook.test"
            and login.password == settings.DEV_DON_PASSWORD
        ):
            password_valid = True
        elif (
            settings.DEV_RPH_PASSWORD
            and login.email == "rph@willowbrook.test"
            and login.password == settings.DEV_RPH_PASSWORD
        ):
            password_valid = True
        elif (
            settings.DEV_RN_PASSWORD
            and login.email == "rn@willowbrook.test"
            and login.password == settings.DEV_RN_PASSWORD
        ):
            password_valid = True
        elif (
            is_platform_hint
            and email_l in ("peter@symphony.io", "peter@symphony.ai")
            and (
                (settings.DEV_PLATFORM_ADMIN_PASSWORD and login.password == settings.DEV_PLATFORM_ADMIN_PASSWORD)
                or (settings.DEV_DON_PASSWORD and login.password == settings.DEV_DON_PASSWORD)
            )
        ):
            password_valid = True

    if not password_valid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )

    token_org_id, facility_id, effective_role, ufr, is_platform_login = await _resolve_login_scope(
        db, user, login.facility_id
    )

    # Build permissions
    permissions = _build_permissions(effective_role, ufr, db)
    scope_profile = getattr(user, "platform_scope_profile", None) if is_platform_login else None
    phi_allowed = scope_profile != "property_only"

    # Create session
    session_id = uuid4()
    access_token = create_access_token(
        user_id=user.id,
        session_id=session_id,
        org_id=token_org_id,
        facility_id=facility_id,
        role=effective_role,
        permissions=permissions,
        source_channel=login.source_channel,
        phi_allowed=phi_allowed,
        platform_scope_profile=scope_profile,
    )
    refresh_token = create_refresh_token(
        user_id=user.id,
        session_id=session_id,
    )

    # Set audit context GUCs and log auth_login
    async with apply_audit_context(
        db,
        actor_id=str(user.id),
        actor_role=effective_role,
        session_id=str(session_id),
        org_id=str(token_org_id),
        facility_id=str(facility_id) if facility_id else None,
        source_channel=login.source_channel,
    ):
        # Record session in DB
        db_session = AuthSession(
            id=session_id,
            user_id=user.id,
            token_hash=None,
            source_channel=login.source_channel,
            phi_allowed=True,
            expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
        )
        db.add(db_session)

        ledger_entry = LedgerEntry(
            event_type="auth_login",
            actor_id=user.id,
            actor_role=effective_role,
            session_id=session_id,
            org_id=token_org_id,
            facility_id=facility_id,
            source_channel=login.source_channel,
            table_name="core_auth.users",
            record_id=user.id,
            operation="INSERT",
            new_values={"action": "auth_login", "facility_id": str(facility_id) if facility_id else None},
        )
        db.add(ledger_entry)
        # Auto-start an active shift session if facility-scoped and none exists
        if facility_id is not None:
            existing_shift = await db.execute(
                text(
                    """
                    SELECT id FROM core_auth.active_shift_sessions
                    WHERE user_id = :user_id
                      AND facility_id = :facility_id
                      AND is_active = TRUE
                    ORDER BY checked_in_at DESC LIMIT 1
                    """
                ),
                {"user_id": user.id, "facility_id": facility_id},
            )
            if not existing_shift.first():
                await db.execute(
                    text(
                        """
                        INSERT INTO core_auth.active_shift_sessions
                        (org_id, facility_id, user_id, active_role, staff_category,
                         shift_label, station_zone, is_active, expires_at)
                        VALUES (:org_id, :facility_id, :user_id, :role, :staff_category,
                                'Active Shift', 'General Floor', TRUE,
                                now() + interval '24 hours')
                        """
                    ),
                    {
                        "org_id": token_org_id,
                        "facility_id": facility_id,
                        "user_id": user.id,
                        "role": effective_role,
                        "staff_category": ROLE_STAFF_CATEGORY.get(effective_role, "clinical"),
                    },
                )
        await db.commit()

    return AuthLoginResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        token_type="bearer",
        expires_in=settings.SESSION_IDLE_TIMEOUT_MINUTES * 60,
        user_id=user.id,
        org_id=token_org_id,
        facility_id=facility_id,
        role=effective_role,
        permissions=permissions,
        phi_allowed=phi_allowed,
        is_platform_staff=bool(getattr(user, "is_platform_staff", False)),
        platform_role=getattr(user, "platform_role", None),
    )


# ---------------------------------------------------------------------------
# Logout
# ---------------------------------------------------------------------------

@router.post("/logout", response_model=AuthLogoutResponse, status_code=status.HTTP_200_OK)
async def auth_logout(
    logout: AuthLogoutRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES + ["family"]),
):
    """Log out the current user and record auth_logout in the audit ledger."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=logout.source_channel,
    ):
        ledger_entry = LedgerEntry(
            event_type="auth_logout",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=UUID(ctx.get("session_id")) if ctx.get("session_id") else None,
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=logout.source_channel,
            table_name="core_auth.sessions",
            record_id=UUID(user_id_raw),
            operation="UPDATE",
            new_values={"action": "auth_logout"},
        )
        db.add(ledger_entry)
        # Clear any active (locked) shift session for this user/facility so a
        # terminal lock does not persist across a full password sign-out / sign-in.
        await db.execute(
            text(
                """
                UPDATE core_auth.active_shift_sessions
                SET locked_at = NULL
                WHERE user_id = :user_id
                  AND facility_id = :facility_id
                  AND is_active = TRUE
                """
            ),
            {"user_id": UUID(user_id_raw), "facility_id": UUID(facility_id_raw)},
        )
        await db.commit()

    return AuthLogoutResponse(
        message="Logged out successfully",
        logged_out_at=datetime.now(timezone.utc),
    )


# ---------------------------------------------------------------------------
# Me (current user profile)
# ---------------------------------------------------------------------------

@router.get("/me", response_model=AuthMeResponse, status_code=status.HTTP_200_OK)
async def auth_me(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES + ["family"]),
):
    """Return current authenticated user profile, active facility role, and lock state."""
    user_id_raw = ctx.get("user_id") if isinstance(ctx, dict) else getattr(ctx, "user_id", None)
    org_id_raw = ctx.get("org_id") if isinstance(ctx, dict) else getattr(ctx, "org_id", None)
    facility_id_raw = ctx.get("facility_id") if isinstance(ctx, dict) else getattr(ctx, "facility_id", None)
    if not user_id_raw:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="user_id missing from request context",
        )
    if not org_id_raw:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="org_id missing from request context",
        )
    user_id = UUID(str(user_id_raw))
    facility_id = UUID(str(facility_id_raw)) if facility_id_raw else None

    async with apply_audit_context(
        db,
        actor_id=str(user_id_raw),
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=str(org_id_raw),
        facility_id=str(facility_id_raw) if facility_id_raw else None,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Fetch user
        user_result = await db.execute(select(User).where(User.id == user_id))
        user = user_result.scalar_one_or_none()
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found",
            )

        # Get active role at facility (if session is facility-scoped)
        ufr = None
        shift_row = None
        if facility_id is not None:
            _user_obj, ufr = await _get_user_facility_role(db, user_id, facility_id)

            # Get active shift session (for lock state)
            from sqlalchemy import text
            shift_result = await db.execute(
                text("""
                    SELECT locked_at, is_active, active_role, staff_category
                    FROM core_auth.active_shift_sessions
                    WHERE user_id = :user_id AND facility_id = :facility_id AND is_active = TRUE
                    ORDER BY checked_in_at DESC LIMIT 1
                """),
                {"user_id": user_id, "facility_id": facility_id},
            )
            shift_row = shift_result.first()

        is_locked = bool(shift_row and shift_row[0] is not None)
        active_role = (
            shift_row[2]
            if shift_row
            else (ufr.role if ufr else (ctx.get("role") if isinstance(ctx, dict) else getattr(ctx, "role", None)))
        )
        staff_category = (
            shift_row[3]
            if shift_row
            else (ROLE_STAFF_CATEGORY.get(ufr.role) if ufr else ROLE_STAFF_CATEGORY.get(active_role or ""))
        )

        # Get user's facilities
        facilities_result = await db.execute(
            select(UserFacilityRole.facility_id).where(
                UserFacilityRole.user_id == user_id,
                UserFacilityRole.is_active == True,  # noqa: E712
            )
        )
        facility_ids = [row[0] for row in facilities_result.all()]

        # Password expiry info
        days_until_expiry = None
        if user.password_expires_at:
            delta = user.password_expires_at - datetime.now(timezone.utc)
            days_until_expiry = max(0, delta.days)

        profile = UserProfileRead(
            id=user.id,
            email=user.email,
            full_name=getattr(user, "full_name", None),
            is_active=user.is_active,
            staff_category=staff_category,
            default_facility_id=None,
            org_id=user.org_id,
            pin_registered=bool(user.pin_hash),
            has_shift_pin=bool(user.pin_hash),
            passkey_registered=False,  # WebAuthn credential registry not in scope
            facilities=facility_ids,
            active_role=active_role,
            is_locked=is_locked,
            password_expires_at=user.password_expires_at,
            days_until_expiry=days_until_expiry,
            force_password_change=user.force_password_change or False,
            geo_restriction_enabled=user.geo_restriction_enabled or False,
            geo_enforcement_mode=user.geo_enforcement_mode or "enforce",
            geo_allowed_countries=list(user.geo_allowed_countries or []),
            geo_allowed_states=list(user.geo_allowed_states or []),
            geo_allowed_cidrs=list(user.geo_allowed_cidrs or []),
            geo_allow_private_lan=user.geo_allow_private_lan if user.geo_allow_private_lan is not None else True,
            is_platform_staff=bool(getattr(user, "is_platform_staff", False)),
            platform_role=getattr(user, "platform_role", None),
        )

    return AuthMeResponse(user=profile)


@router.put("/me/shift-pin", response_model=ShiftPinUpdateResponse, status_code=status.HTTP_200_OK)
async def update_my_shift_pin(
    payload: ShiftPinUpdateRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Self-service Shift PIN setup or reset for any authenticated user (including Symphony Sanctuary Root Org)."""
    new_pin = (payload.new_pin or "").strip()
    if not new_pin.isdigit() or not (4 <= len(new_pin) <= 6):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Shift PIN must be 4 to 6 numeric digits.",
        )
    if payload.confirm_pin is not None and payload.confirm_pin.strip() != new_pin:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="PIN confirmation does not match.",
        )

    user_id = UUID(str(ctx.user_id))
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else SYMPHONY_ROOT_ORG_ID
    facility_id = UUID(str(ctx.facility_id)) if ctx.facility_id else None

    async with apply_audit_context(
        db,
        actor_id=str(user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id) if ctx.session_id else None,
        org_id=str(org_id),
        facility_id=str(facility_id) if facility_id else None,
        source_channel=getattr(ctx, "source_channel", "web") or "web",
    ):
        user_res = await db.execute(select(User).where(User.id == user_id))
        user = user_res.scalar_one_or_none()
        if not user:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

        user.pin_hash = hash_password(new_pin)
        db.add(
            LedgerEntry(
                event_type="shift_pin_updated",
                actor_id=user_id,
                actor_role=ctx.role,
                session_id=UUID(str(ctx.session_id)) if ctx.session_id else None,
                org_id=org_id,
                facility_id=facility_id,
                source_channel=getattr(ctx, "source_channel", "web") or "web",
                table_name="core_auth.users",
                record_id=user_id,
                operation="UPDATE",
                new_values={"action": "shift_pin_updated", "has_shift_pin": True},
            )
        )
        await db.commit()

    return ShiftPinUpdateResponse(
        has_shift_pin=True,
        pin_registered=True,
        message="Shift PIN saved successfully.",
    )


# ---------------------------------------------------------------------------
# Shift check-in / check-out
# ---------------------------------------------------------------------------

@router.post("/shift-checkin", response_model=ShiftCheckinResponse, status_code=status.HTTP_201_CREATED)
async def shift_checkin(
    checkin: ShiftCheckinRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Check the authenticated staff member onto the facility's active shift roster."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    user_id = UUID(user_id_raw)
    target_facility_id = checkin.facility_id

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Verify user has an active role at the target facility
        user_obj, ufr = await _get_user_facility_role(db, user_id, target_facility_id)
        if not user_obj or not ufr:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="No active role assignment at this facility",
            )

        staff_category = ROLE_STAFF_CATEGORY.get(ufr.role, "administrative")
        # Check if user already has an active shift at this facility
        existing_result = await db.execute(
            text("""
                SELECT id FROM core_auth.active_shift_sessions
                WHERE user_id = :user_id AND facility_id = :facility_id AND is_active = TRUE
                LIMIT 1
            """),
            {"user_id": user_id, "facility_id": target_facility_id},
        )
        if existing_result.first():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="User already has an active shift at this facility",
            )

        session_id = uuid4()
        expires_at = datetime.now(timezone.utc) + timedelta(hours=12)

        # Insert active shift session
        await db.execute(
            text("""
                INSERT INTO core_auth.active_shift_sessions
                (id, org_id, facility_id, user_id, active_role, staff_category,
                 shift_label, station_zone, checked_in_at, last_activity_at,
                 expires_at, is_active)
                VALUES
                (:id, :org_id, :facility_id, :user_id, :active_role, :staff_category,
                 :shift_label, :station_zone, now(), now(), :expires_at, TRUE)
            """),
            {
                "id": session_id,
                "org_id": user_obj.org_id,
                "facility_id": target_facility_id,
                "user_id": user_id,
                "active_role": ufr.role,
                "staff_category": staff_category,
                "shift_label": checkin.shift_label,
                "station_zone": checkin.station_zone,
                "expires_at": expires_at,
            },
        )

        # Log shift_checkin to audit ledger
        ledger_entry = LedgerEntry(
            event_type="shift_checkin",
            actor_id=user_id,
            actor_role=ufr.role,
            session_id=session_id,
            org_id=user_obj.org_id,
            facility_id=target_facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_auth.active_shift_sessions",
            record_id=session_id,
            operation="INSERT",
            new_values={
                "action": "shift_checkin",
                "facility_id": str(target_facility_id),
                "shift_label": checkin.shift_label,
                "staff_category": staff_category,
            },
        )
        db.add(ledger_entry)
        await db.commit()

    return ShiftCheckinResponse(
        session_id=session_id,
        facility_id=target_facility_id,
        user_id=user_id,
        active_role=ufr.role,
        staff_category=staff_category,
        shift_label=checkin.shift_label,
        station_zone=checkin.station_zone,
        checked_in_at=datetime.now(timezone.utc),
        expires_at=expires_at,
    )


@router.post("/shift-checkout", response_model=ShiftCheckoutResponse, status_code=status.HTTP_200_OK)
async def shift_checkout(
    checkout: ShiftCheckoutRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Check the authenticated staff member off the facility's active shift roster."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    user_id = UUID(user_id_raw)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=checkout.source_channel,
    ):
        # Find active shift session
        shift_result = await db.execute(
            text("""
                SELECT id FROM core_auth.active_shift_sessions
                WHERE user_id = :user_id AND facility_id = :facility_id AND is_active = TRUE
                ORDER BY checked_in_at DESC LIMIT 1
            """),
            {"user_id": user_id, "facility_id": facility_id},
        )
        shift_row = shift_result.first()
        if not shift_row:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No active shift found for this user at this facility",
            )

        session_id = shift_row[0]

        # Check out: set is_active = FALSE and record checkout time
        await db.execute(
            text("""
                UPDATE core_auth.active_shift_sessions
                SET is_active = FALSE, last_activity_at = now(), updated_at = now()
                WHERE id = :session_id
            """),
            {"session_id": session_id},
        )

        # Log shift_checkout to audit ledger
        ledger_entry = LedgerEntry(
            event_type="shift_checkout",
            actor_id=user_id,
            actor_role=ctx.get("role"),
            session_id=session_id,
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            source_channel=checkout.source_channel,
            table_name="core_auth.active_shift_sessions",
            record_id=session_id,
            operation="UPDATE",
            new_values={"action": "shift_checkout"},
        )
        db.add(ledger_entry)
        await db.commit()

    return ShiftCheckoutResponse(
        session_id=session_id,
        checked_out_at=datetime.now(timezone.utc),
    )


# ---------------------------------------------------------------------------
# Terminal lock / unlock
# ---------------------------------------------------------------------------

@router.post("/lock", response_model=AuthLockResponse, status_code=status.HTTP_200_OK)
async def auth_lock(
    lock: AuthLockRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Lock the active terminal (works in Symphony Sanctuary Root Org and customer facilities)."""
    user_id_raw = str(ctx.get("user_id") or "")
    org_id_raw = str(ctx.get("org_id") or str(SYMPHONY_ROOT_ORG_ID))
    facility_id_raw = ctx.get("facility_id")
    if not user_id_raw:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing user context")
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    facility_id = UUID(str(facility_id_raw)) if facility_id_raw else None
    fallback_session_id = UUID(str(ctx.get("session_id"))) if ctx.get("session_id") else uuid4()

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=str(fallback_session_id),
        org_id=org_id_raw,
        facility_id=str(facility_id) if facility_id else None,
        source_channel=lock.source_channel,
    ):
        session_id = fallback_session_id
        if facility_id is not None:
            shift_result = await db.execute(
                text("""
                    SELECT id FROM core_auth.active_shift_sessions
                    WHERE user_id = :user_id AND facility_id = :facility_id AND is_active = TRUE
                    ORDER BY checked_in_at DESC LIMIT 1
                """),
                {"user_id": user_id, "facility_id": facility_id},
            )
            shift_row = shift_result.first()
            if not shift_row:
                shift_insert = await db.execute(
                    text("""
                        INSERT INTO core_auth.active_shift_sessions
                        (org_id, facility_id, user_id, active_role, staff_category,
                         shift_label, station_zone, is_active, expires_at)
                        VALUES (:org_id, :facility_id, :user_id, :role, :staff_category,
                                'Active Shift', 'General Floor', TRUE,
                                now() + interval '24 hours')
                        RETURNING id
                    """),
                    {
                        "org_id": org_id,
                        "facility_id": facility_id,
                        "user_id": user_id,
                        "role": ctx.get("role"),
                        "staff_category": ROLE_STAFF_CATEGORY.get(ctx.get("role"), "clinical"),
                    },
                )
                shift_row = shift_insert.first()
            if shift_row:
                session_id = shift_row[0]
                await db.execute(
                    text("""
                        UPDATE core_auth.active_shift_sessions
                        SET locked_at = now(), last_activity_at = now(), updated_at = now()
                        WHERE id = :session_id
                    """),
                    {"session_id": session_id},
                )

        # Log session_locked to audit ledger
        ledger_entry = LedgerEntry(
            event_type="session_locked",
            actor_id=user_id,
            actor_role=ctx.get("role"),
            session_id=session_id,
            org_id=org_id,
            facility_id=facility_id,
            source_channel=lock.source_channel,
            table_name="core_auth.active_shift_sessions" if facility_id else "core_auth.sessions",
            record_id=session_id,
            operation="UPDATE",
            new_values={"action": "session_locked", "root_org_lock": facility_id is None},
        )
        db.add(ledger_entry)
        await db.commit()

    return AuthLockResponse(
        session_id=session_id,
        locked_at=datetime.now(timezone.utc),
    )


@router.post("/unlock-pin", response_model=AuthUnlockPinResponse, status_code=status.HTTP_200_OK)
async def auth_unlock_pin(
    unlock: AuthUnlockPinRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Unlock the terminal via Argon2id shift PIN verification.

    Works across Symphony Sanctuary Root Org (facility_id = None), Customer Corporations,
    and Standalone Communities. Preserves active org/facility context on unlock.
    """
    user_id_raw = str(ctx.get("user_id") or "")
    org_id_raw = str(ctx.get("org_id") or str(SYMPHONY_ROOT_ORG_ID))
    facility_id_raw = ctx.get("facility_id")
    if not user_id_raw:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing user context")
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    facility_id = UUID(str(facility_id_raw)) if facility_id_raw else None
    session_id = UUID(str(ctx.get("session_id"))) if ctx.get("session_id") else uuid4()

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=str(session_id),
        org_id=org_id_raw,
        facility_id=str(facility_id) if facility_id else None,
        source_channel=ctx.get("source_channel", "api"),
    ):
        shift_session_id = None
        if facility_id is not None:
            shift_result = await db.execute(
                text("""
                    SELECT id, locked_at FROM core_auth.active_shift_sessions
                    WHERE user_id = :user_id AND facility_id = :facility_id AND is_active = TRUE
                    ORDER BY checked_in_at DESC LIMIT 1
                """),
                {"user_id": user_id, "facility_id": facility_id},
            )
            shift_row = shift_result.first()
            if shift_row:
                shift_session_id = shift_row[0]
                session_id = shift_session_id

        # Verify PIN directly against core_auth.users.pin_hash
        user_result = await db.execute(select(User).where(User.id == user_id))
        user = user_result.scalar_one_or_none()
        if not user or not user.pin_hash:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="No shift PIN registered for this user",
            )

        pin_valid = False
        try:
            pin_valid = verify_password(unlock.pin, user.pin_hash)
        except Exception:
            pin_valid = False

        if not pin_valid:
            ledger_entry = LedgerEntry(
                event_type="session_unlock_failed",
                actor_id=user_id,
                actor_role=ctx.get("role"),
                session_id=session_id,
                org_id=org_id,
                facility_id=facility_id,
                source_channel=ctx.get("source_channel", "api"),
                table_name="core_auth.active_shift_sessions" if shift_session_id else "core_auth.sessions",
                record_id=session_id,
                operation="UPDATE",
                new_values={"action": "session_unlock_failed", "reason": "invalid_pin"},
            )
            db.add(ledger_entry)
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid shift PIN",
            )

        if shift_session_id is not None:
            await db.execute(
                text("""
                    UPDATE core_auth.active_shift_sessions
                    SET locked_at = NULL, last_activity_at = now(), updated_at = now()
                    WHERE id = :session_id
                """),
                {"session_id": shift_session_id},
            )

        ledger_entry = LedgerEntry(
            event_type="session_unlocked_pin",
            actor_id=user_id,
            actor_role=ctx.get("role"),
            session_id=session_id,
            org_id=org_id,
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_auth.active_shift_sessions" if shift_session_id else "core_auth.sessions",
            record_id=session_id,
            operation="UPDATE",
            new_values={"action": "session_unlocked_pin"},
        )
        db.add(ledger_entry)
        await db.commit()

    return AuthUnlockPinResponse(
        session_id=session_id,
        unlocked_at=datetime.now(timezone.utc),
    )


# ---------------------------------------------------------------------------
# Shift roster
# ---------------------------------------------------------------------------

@router.get("/shift-roster", response_model=ShiftRosterRead, status_code=status.HTTP_200_OK)
async def shift_roster(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Return active checked-in staff for the facility.

    RBAC-scoped visibility across clinical, maintenance, and administrative
    categories. family and unauthenticated users denied 403/401.
    Never exposes password_hash, pin_hash, or WebAuthn credential secrets.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)
    role = ctx.get("role")

    # Deny family role explicitly
    if role == "family":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Family role not permitted to view shift roster",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=role,
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Verify user has an active role at this facility (non-org_admin/super_admin)
        if role not in ("org_admin", "super_admin"):
            user_obj, ufr = await _get_user_facility_role(
                db, UUID(user_id_raw), facility_id
            )
            if not user_obj or not ufr:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="No active role assignment at this facility",
                )

        # Query active shift sessions joined with users (no secret fields)
        roster_result = await db.execute(
            text("""
                SELECT ass.id, ass.user_id, u.email, u.full_name,
                       ass.active_role, ass.staff_category, ass.shift_label,
                       ass.station_zone, ass.checked_in_at, ass.last_activity_at,
                       ass.locked_at, ass.is_active
                FROM core_auth.active_shift_sessions ass
                JOIN core_auth.users u ON u.id = ass.user_id
                WHERE ass.facility_id = :facility_id
                  AND ass.is_active = TRUE
                  AND u.is_active = TRUE
                ORDER BY ass.checked_in_at ASC
            """),
            {"facility_id": facility_id},
        )
        rows = roster_result.all()

        staff_entries = []
        for row in rows:
            staff_entries.append(ShiftRosterEntryRead(
                id=row[0],
                user_id=row[1],
                user_email=row[2],
                user_full_name=row[3],
                active_role=row[4],
                staff_category=row[5],
                shift_label=row[6],
                station_zone=row[7],
                checked_in_at=row[8],
                last_activity_at=row[9],
                locked_at=row[10],
                is_active=row[11],
            ))

    return ShiftRosterRead(
        facility_id=facility_id,
        staff_count=len(staff_entries),
        staff=staff_entries,
    )


# ---------------------------------------------------------------------------
# Passkey / WebAuthn
# ---------------------------------------------------------------------------

@router.post("/passkey/options", response_model=PasskeyOptionsResponse, status_code=status.HTTP_200_OK)
async def passkey_options(
    options: PasskeyOptionsRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Generate WebAuthn/Passkey authentication challenge for active registered credentials.

    Returns clean 400/404 when no passkey credential is registered for the user.
    """
    try:
        user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
        target_user_id = UUID(options.user_id) if options.user_id else UUID(user_id_raw)

        # No passkey credential registry implemented in this milestone
        # Return 404 to indicate no registered credentials
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No passkey registered for this user",
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No passkey registered for this user",
        )


@router.post("/passkey/verify", response_model=PasskeyVerifyResponse, status_code=status.HTTP_200_OK)
async def passkey_verify(
    verify: PasskeyVerifyRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Verify WebAuthn/Passkey authentication response.

    Returns clean 400/404 when no passkey credential is registered for the user.
    """
    try:
        user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

        # No passkey credential registry implemented in this milestone
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No passkey registered for this user",
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No passkey registered for this user",
        )


# ---------------------------------------------------------------------------
# Change Password (with policy enforcement)
# ---------------------------------------------------------------------------
@router.post("/change-password", response_model=dict, status_code=status.HTTP_200_OK)
async def auth_change_password(
    change: ChangePasswordRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(SHIFT_ROSTER_ROLES),
):
    """Change user password with org security policy enforcement.

    Validates against the active organization's security_policies:
    min_password_length, uppercase/lowercase/number/special flags,
    and password_history_count reuse check.
    Updates password_changed_at and computes password_expires_at.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Fetch user
        user_result = await db.execute(select(User).where(User.id == user_id))
        user = user_result.scalar_one_or_none()
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found",
            )

        # Verify current password
        if not verify_password(change.current_password, user.password_hash):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Current password is incorrect",
            )

        # Get security policy
        policy = await _get_security_policy(db, org_id)
        if not policy:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Security policy not found for organization",
            )

        # Validate new password against policy
        history = user.password_history or []
        ok, error = _validate_password_policy(change.new_password, policy, history)
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=error,
            )

        # Hash new password
        new_hash = hash_password(change.new_password)

        # Append to password history
        new_history = list(history) if isinstance(history, list) else []
        new_history.append({
            "password_hash": new_hash,
            "changed_at": datetime.now(timezone.utc).isoformat(),
        })
        # Trim history to policy count
        if policy.password_history_count > 0:
            new_history = new_history[-policy.password_history_count:]

        # Update user
        user.password_hash = new_hash
        user.password_history = new_history
        user.password_changed_at = datetime.now(timezone.utc)
        user.password_expires_at = _compute_password_expiry(policy)
        user.force_password_change = False
        user.updated_at = datetime.now(timezone.utc)

        await db.commit()

        # Log to audit ledger
        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=user_id,
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=org_id,
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_auth.users",
            record_id=user_id,
            operation="UPDATE",
            new_values={"action": "change_password", "password_expires_at": user.password_expires_at.isoformat() if user.password_expires_at else None},
        )
        db.add(ledger_entry)
        await db.commit()

    return {
        "message": "Password changed successfully",
        "password_expires_at": user.password_expires_at,
        "days_until_expiry": (
            (user.password_expires_at - datetime.now(timezone.utc)).days
            if user.password_expires_at else None
        ),
    }


# ---------------------------------------------------------------------------
# Passkey / PIN / SSO dev login — issues a JWT session without password check
# ---------------------------------------------------------------------------
@router.post(
    "/passkey-login",
    response_model=AuthLoginResponse,
    status_code=status.HTTP_200_OK,
)
async def passkey_login(
    body: dict = Body(...),
    db: AsyncSession = Depends(get_db),
):
    """
    Passkey / WebAuthn / PIN / SSO dev sign-in: issues a JWT session token
    without password verification. Intended for development / synthetic
    preview mode where the frontend has already established identity via
    WebAuthn or a lock-screen gesture.

    Fail closed outside APP_ENV=development: production and staging must never
    mint a credential-free session, even if the route is reachable.
    """
    if settings.APP_ENV != "development":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Passkey dev sign-in is only available in development preview environments.",
        )

    email = body.get("email")
    if not email:
        raise HTTPException(status_code=400, detail="email is required")

    user = await _resolve_user_by_email(db, str(email))
    if not user or not user.is_active:
        raise HTTPException(status_code=404, detail="User not found")

    raw_facility_id = body.get("facility_id")
    requested_facility_id: Optional[UUID] = None
    if raw_facility_id:
        try:
            requested_facility_id = UUID(str(raw_facility_id))
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid facility_id")

    token_org_id, facility_id, effective_role, ufr, is_platform_login = await _resolve_login_scope(
        db, user, requested_facility_id
    )

    # Build permissions & scope profile
    permissions = _build_permissions(effective_role, ufr, db)
    scope_profile = getattr(user, "platform_scope_profile", None) if is_platform_login else None
    phi_allowed = scope_profile != "property_only"

    # Create session
    session_id = uuid4()
    access_token = create_access_token(
        user_id=user.id,
        session_id=session_id,
        org_id=token_org_id,
        facility_id=facility_id,
        role=effective_role,
        permissions=permissions,
        source_channel="passkey",
        phi_allowed=phi_allowed,
        platform_scope_profile=scope_profile,
    )
    refresh_token = create_refresh_token(
        user_id=user.id,
        session_id=session_id,
    )

    # Audit ledger entry
    async with apply_audit_context(
        db,
        actor_id=str(user.id),
        actor_role=effective_role,
        session_id=str(session_id),
        org_id=str(token_org_id),
        facility_id=str(facility_id) if facility_id else None,
        source_channel="passkey",
    ):
        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type="auth_passkey_login",
            actor_id=str(user.id),
            actor_role=effective_role,
            session_id=session_id,
            org_id=token_org_id,
            facility_id=facility_id,
            source_channel="passkey",
            table_name="core_auth.users",
            record_id=user.id,
            operation="INSERT",
            new_values={
                "action": "passkey_login",
                "facility_id": str(facility_id) if facility_id else None,
            },
        )
        db.add(ledger_entry)
        await db.commit()

    return AuthLoginResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        token_type="bearer",
        expires_in=900,
        user_id=user.id,
        org_id=token_org_id,
        facility_id=facility_id,
        role=effective_role,
        permissions=permissions,
        phi_allowed=phi_allowed,
        is_platform_staff=bool(getattr(user, "is_platform_staff", False)),
        platform_role=getattr(user, "platform_role", None),
    )
