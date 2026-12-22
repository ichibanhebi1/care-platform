# backend/app/core/security.py
# Symphony (care-platform) - JWT, password hashing, and session management

from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID, uuid4

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import HTTPException, status
from pydantic import BaseModel

from backend.app.config import settings

# Argon2id password hasher (OWASP recommended)
ph = PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=4,
    hash_len=32,
    salt_len=16,
)

# JWT Configuration
JWT_ALGORITHM = "HS256"
JWT_SECRET_KEY = settings.SESSION_SECRET_KEY
SESSION_IDLE_TIMEOUT = timedelta(minutes=settings.SESSION_IDLE_TIMEOUT_MINUTES)


class TokenPayload(BaseModel):
    """Decoded JWT payload."""
    sub: str                    # User ID
    session_id: str             # Session ID
    org_id: str                 # Organization ID
    facility_id: Optional[str] = None  # Facility ID (None for zero-facility org-scoped sessions)
    role: str                   # Primary role for this facility
    permissions: list[str]      # Flattened permissions
    source_channel: str         # web, api, telegram, etc.
    phi_allowed: bool           # Whether PHI access is allowed
    sox_grant_id: Optional[str] = None          # Active SOX break-glass grant ID
    platform_scope_profile: Optional[str] = None  # full | clinical_only | property_only
    iat: int                    # Issued at
    exp: int                    # Expires at
    type: str                   # "access" or "refresh"


class SessionData(BaseModel):
    """Session data returned to client."""
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int
    user_id: str
    org_id: str
    facility_id: str
    role: str
    permissions: list[str]
    phi_allowed: bool


def hash_password(password: str) -> str:
    """Hash a password using Argon2id."""
    return ph.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    """Verify a password against its Argon2id hash."""
    try:
        ph.verify(password_hash, password)
        return True
    except VerifyMismatchError:
        return False


def create_access_token(
    *,
    user_id: UUID,
    session_id: UUID,
    org_id: UUID,
    facility_id: Optional[UUID] = None,
    role: str,
    permissions: list[str],
    source_channel: str,
    phi_allowed: bool,
    sox_grant_id: Optional[UUID] = None,
    platform_scope_profile: Optional[str] = None,
    expires_delta: Optional[timedelta] = None,
) -> str:
    """Create a short-lived access token."""
    now = datetime.now(timezone.utc)
    expire = now + (expires_delta or SESSION_IDLE_TIMEOUT)
    
    payload = {
        "sub": str(user_id),
        "session_id": str(session_id),
        "org_id": str(org_id),
        "facility_id": str(facility_id) if facility_id else None,
        "role": role,
        "permissions": permissions,
        "source_channel": source_channel,
        "phi_allowed": phi_allowed,
        "sox_grant_id": str(sox_grant_id) if sox_grant_id else None,
        "platform_scope_profile": platform_scope_profile,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
        "type": "access",
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def create_refresh_token(
    *,
    user_id: UUID,
    session_id: UUID,
    expires_delta: Optional[timedelta] = None,
) -> str:
    """Create a long-lived refresh token."""
    now = datetime.now(timezone.utc)
    expire = now + (expires_delta or timedelta(days=30))
    
    payload = {
        "sub": str(user_id),
        "session_id": str(session_id),
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
        "type": "refresh",
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def decode_token(token: str) -> TokenPayload:
    """Decode and validate a JWT token.

    Expired or invalid tokens are surfaced as HTTP 401 (never as a 500) so
    expired client sessions fail closed with a clean unauthenticated response
    instead of an Internal Server Error.
    """
    try:
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        return TokenPayload(**payload)
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has expired",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except jwt.InvalidTokenError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid token: {e}",
            headers={"WWW-Authenticate": "Bearer"},
        )


def decode_refresh_token(token: str) -> tuple[UUID, UUID]:
    """Decode a refresh token and return (user_id, session_id)."""
    payload = decode_token(token)
    if payload.type != "refresh":
        raise ValueError("Not a refresh token")
    return UUID(payload.sub), UUID(payload.session_id)