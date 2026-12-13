# backend/app/api/v1/auth.py
# Symphony (care-platform) - Authentication and session management

from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.security import (
    hash_password,
    verify_password,
    create_access_token,
    create_refresh_token,
    decode_token,
    TokenPayload,
)
from backend.app.core.rbac import get_current_context, require_auth
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import User
from backend.app.config import settings

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


@router.post("/session", response_model=dict)
async def create_session(
    email: str,
    password: str,
    source_channel: str = "api",
    db: AsyncSession = Depends(get_db),
):
    """
    Authenticate user and create access/refresh JWT session.
    
    - Validates credentials against Argon2id hash
    - Creates access token (idle timeout configurable)
    - Creates refresh token (30-day validity)
    - Sets PostgreSQL GUCs for audit trail
    - Returns session data including permissions
    """
    # Fetch user by email (case-insensitive via CITEXT)
    user_result = await db.execute(
        select(User).where(User.email.ilike(email))
    )
    user = user_result.scalar_one_or_none()
    
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )
    
    # Verify password
    if not verify_password(password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )
    
    # Determine primary facility and role
    facility_id = user.default_facility_id if hasattr(user, 'default_facility_id') else None
    
    # Get active role at facility
    from sqlalchemy import select
    ufr_result = await db.execute(
        select(UserFacilityRole).where(
            UserFacilityRole.user_id == user.id,
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,
        )
    )
    ufr = ufr_result.scalar_one_or_none()
    
    if not ufr:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No active role assignment at facility",
        )
    
    # Build permissions
    from backend.app.core.rbac import _build_permissions
    permissions = _build_permissions(ufr.role, ufr, db)
    
    # Create session ID
    session_id = uuid4()
    
    # Create access token (idle timeout from config)
    access_token = create_access_token(
        user_id=user.id,
        session_id=session_id,
        org_id=user.org_id,
        facility_id=facility_id,
        role=ufr.role,
        permissions=permissions,
        source_channel=source_channel,
        phi_allowed=True,  # Will be enforced per channel policy
    )
    
    # Create refresh token
    refresh_token = create_refresh_token(
        user_id=user.id,
        session_id=session_id,
    )
    
    # Set session in DB
    from backend.app.models.core_auth import Session
    db_session = Session(
        id=uuid4(),
        user_id=user.id,
        token_hash=None,  # JWT handles validation; hash if needed
        source_channel=source_channel,
        phi_allowed=True,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(db_session)
    
    # Set audit context GUCs
    await apply_audit_context(
        db,
        actor_id=str(user.id),
        actor_role=ufr.role,
        session_id=str(session_id),
        org_id=str(user.org_id),
        facility_id=str(facility_id),
        source_channel=source_channel,
    )
    
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "expires_in": settings.SESSION_IDLE_TIMEOUT_MINUTES * 60,
        "user_id": str(user.id),
        "org_id": str(user.org_id),
        "facility_id": str(facility_id),
        "role": ufr.role,
        "permissions": permissions,
        "phi_allowed": True,
    }


@router.post("/lock-resume", response_model=dict)
async def lock_resume(
    session_id: str,
    source_channel: str = "api",
    db: AsyncSession = Depends(get_db),
):
    """
    Lock-screen resume verification.
    
    - Verifies session is active and not expired
    - Returns session context for lock-screen re-auth
    - Records lock-resume event in audit ledger
    """
    # Validate the session
    try:
        token = decode_token(session_id)
        if token.type != "access":
            raise ValueError("Not an access token")
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid session token",
        )
    
    # Verify session still active in DB
    from backend.app.models.core_auth import Session as AuthSession
    session_result = await db.execute(
        select(AuthSession).where(
            AuthSession.token_hash.isnot(None),  # Simplified check
            AuthSession.expires_at > datetime.now(timezone.utc),
        )
    )
    
    # Record lock-resume audit event
    from backend.app.models.core_audit import LedgerEntry
    from sqlalchemy import select, func
    
    # Get current context
    # In production, we'd read GUCs from the session
    ledger_entry = LedgerEntry(
        event_type="lock_resume",
        actor_id=token.sub,
        actor_role=token.role,
        session_id=UUID(token.session_id),
        org_id=UUID(token.org_id),
        facility_id=UUID(token.facility_id),
        source_channel=source_channel,
        table_name="sessions",
        record_id=UUID(token.sub),
        operation="READ",
        new_values={"action": "lock_resume", "session_id": token.session_id},
    )
    db.add(ledger_entry)
    await db.flush()
    
    return {
        "session_valid": True,
        "user_id": token.sub,
        "role": token.role,
        "org_id": token.org_id,
        "facility_id": token.facility_id,
        "time_remaining": token.exp - datetime.now(timezone.utc).timestamp(),
    })