# backend/app/services/symphony_mcp.py
# Symphony (care-platform) - Stateless Symphony MCP Server (2026-07-28)
#
# Agent-Native Web pillars: Describe, Connect, Identify, Permit.
# Fully stateless: every POST /mcp is authenticated and authorized on its own
# merits — no sticky Mcp-Session-Id dependency. Identity and permission checks
# run outside the LLM, before any tool executes, and every call is written to
# core_ai.mcp_tool_invocations for repudiation-proof provenance.
#
# Token contract (stateless JWT, HS256, settings.SESSION_SECRET_KEY):
#   iss = MCP_ISSUER            (RFC 9207 issuer validation)
#   aud = MCP_RESOURCE_URL      (RFC 8707 resource indicator / exact audience)
#   jti = unique id; only SHA-256(jti) is persisted in core_ai.mcp_access_tokens
#   scopes: granted subset of symphony:pulse:read | symphony:radar:read |
#           symphony:chart:read | symphony:draft:stage

from __future__ import annotations

import hashlib
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, Optional
from uuid import UUID, uuid4

import jwt
from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
from backend.app.services.agentic_core import (
    _set_agent_provenance_gucs,
    require_agent_action,
)

logger = logging.getLogger("symphony_mcp")

# ---------------------------------------------------------------------------
# Constants — Agent-Native Web (2026-07-28)
# ---------------------------------------------------------------------------

MCP_PROTOCOL_VERSION = "2026-07-28"
MCP_ISSUER = settings.MCP_ISSUER                      # RFC 9207 issuer (env-configurable)
MCP_RESOURCE_URL = settings.MCP_RESOURCE_URL          # RFC 8707 aud / resource (env-configurable)
WELLKNOWN_RESOURCE_METADATA = "/.well-known/oauth-protected-resource"

MCP_SCOPES = [
    "symphony:pulse:read",
    "symphony:radar:read",
    "symphony:chart:read",
    "symphony:draft:stage",
]

# Tool -> minimum required OAuth scope (resource-bound, RFC 8707 style)
TOOL_REQUIRED_SCOPE: dict[str, str] = {
    "read_resident_pulse": "symphony:pulse:read",
    "read_resident_radar": "symphony:radar:read",
    "query_cross_module_chart": "symphony:chart:read",
    "stage_order_draft": "symphony:draft:stage",
    "stage_reassessment_draft": "symphony:draft:stage",
}

# Tool -> Policy & Provenance Gateway action (reuses 045's gateway verbatim)
TOOL_GATEWAY_ACTION: dict[str, str] = {
    "read_resident_pulse": "vitals.read",
    "read_resident_radar": "residents.read",
    "query_cross_module_chart": "charts.read",
    "stage_order_draft": "stage_order_draft",
    "stage_reassessment_draft": "stage_acuity_draft",
}

# Hard clinical commit block — never satisfiable by any grant or scope.
HARD_BLOCKED_TOOLS = frozenset(
    {"sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"}
)

DISCOVERY_METHODS = frozenset(
    {"initialize", "server/discover", "tools/list", "resources/list"}
)

JWT_ALGORITHM = "HS256"
MCP_TOKEN_TTL_SECONDS = 900  # short-lived, per OAuth 2.1

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value is not None else None


def _uuid_str(value: Optional[UUID]) -> str:
    return str(value) if value is not None else ""


async def _set_mcp_gucs(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    user_id: UUID,
    agent_id: Optional[UUID] = None,
    trace_id: Optional[UUID] = None,
) -> None:
    """Set transaction-scoped GUCs: RLS tenancy + dual-provenance audit GUCs."""
    pairs = [
        ("app.tenant_id", _uuid_str(org_id)),
        ("app.org_id", _uuid_str(org_id)),
        ("app.facility_id", _uuid_str(facility_id)),
        ("app.actor_id", _uuid_str(user_id)),
        ("app.actor_role", "mcp_client"),
        ("app.session_id", _uuid_str(uuid4())),
        ("app.source_channel", "mcp"),
        ("app.acting_agent_id", _uuid_str(agent_id)),
        ("app.delegating_user_id", _uuid_str(user_id)),
        ("app.agent_trace_id", _uuid_str(trace_id)),
    ]
    sql = "SELECT " + ", ".join(
        f"set_config('{k}', '{v.replace(chr(39), chr(39) + chr(39))}', true)"
        for k, v in pairs
    )
    await db.execute(text(sql))
    # Also stamp the dual-provenance GUCs consumed by core_audit triggers.
    await _set_agent_provenance_gucs(
        db, agent_id=agent_id, user_id=user_id, trace_id=trace_id
    )


def _mcp_ctx(org_id: UUID, user_id: UUID, facility_id: Optional[UUID]) -> SimpleNamespace:
    """Lightweight context shaped like AuthContext for require_agent_action."""
    return SimpleNamespace(
        org_id=str(org_id),
        user_id=str(user_id),
        facility_id=str(facility_id) if facility_id else None,
    )


def _classify_gateway_denial(exc: HTTPException) -> str:
    detail = (exc.detail or "").lower()
    if "kill-switch" in detail:
        return "denied_kill_switch"
    if "no valid, non-expired, non-revoked task grant" in detail:
        return "denied_auth"  # revoked / expired grant = authorization failure
    if "not scoped to facility" in detail:
        return "denied_tenant"
    if "hard-denied" in detail:
        return "denied_hard_block"
    if "not in allowed_tools" in detail or "not in allowed_actions" in detail:
        return "denied_tenant"
    if "certification tier" in detail:
        return "denied_tenant"
    if "not found in your organization" in detail:
        return "denied_tenant"
    return "denied_tenant"


# ---------------------------------------------------------------------------
# RFC 9728 Protected Resource Metadata (well-known)
# ---------------------------------------------------------------------------


def wellknown_metadata() -> dict[str, Any]:
    """Public RFC 9728 OAuth 2.0 Protected Resource Metadata.

    Served identically at /.well-known/oauth-protected-resource and
    /.well-known/oauth-protected-resource/mcp.
    """
    return {
        "resource": MCP_RESOURCE_URL,
        "authorization_servers": [MCP_ISSUER],
        "scopes_supported": list(MCP_SCOPES),
        "bearer_methods_supported": ["header"],
        "mcp_protocol_version": MCP_PROTOCOL_VERSION,
        "client_id_metadata_document_supported": True,
    }


# ---------------------------------------------------------------------------
# CIMD client registration management (Admin / Corp / Platform)
# ---------------------------------------------------------------------------


async def list_clients(db: AsyncSession, org_id: UUID) -> list[dict]:
    res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, client_id_url, client_name, "
            "metadata_json, bound_agent_identity_id, allowed_scopes, is_active, "
            "verified_at, created_by_user_id, created_at, updated_at "
            "FROM core_ai.mcp_client_registrations "
            "WHERE org_id = :org ORDER BY created_at DESC"
        ),
        {"org": org_id},
    )
    return [dict(r) for r in res.mappings().all()]


async def create_client(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    client_id_url: str,
    client_name: Optional[str],
    metadata_json: dict[str, Any],
    bound_agent_identity_id: Optional[UUID],
    allowed_scopes: list[str],
    is_active: bool,
    created_by_user_id: Optional[UUID],
) -> dict:
    lower = client_id_url.strip().lower()
    if not (lower.startswith("https://") or lower.startswith("http://localhost")):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="client_id_url must be an HTTPS metadata document URL "
            "(http://localhost allowed for dev)",
        )
    res = await db.execute(
        text(
            "INSERT INTO core_ai.mcp_client_registrations ("
            "id, org_id, facility_id, client_id_url, client_name, metadata_json, "
            "bound_agent_identity_id, allowed_scopes, is_active, "
            "created_by_user_id, created_at, updated_at"
            ") VALUES "
            "(:id, :org, :fac, :url, :name, :meta, :agent, :scopes, :active, "
            ":by, now(), now()) RETURNING *"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "url": client_id_url.strip(),
            "name": client_name,
            "meta": json.dumps(metadata_json or {}),
            "agent": bound_agent_identity_id,
            "scopes": json.dumps(allowed_scopes or []),
            "active": is_active,
            "by": created_by_user_id,
        },
    )
    await db.commit()
    return dict(res.mappings().first())


async def patch_client(
    db: AsyncSession,
    org_id: UUID,
    client_id: UUID,
    patch: dict[str, Any],
) -> dict:
    allowed = {
        "client_name": "client_name",
        "metadata_json": "metadata_json",
        "bound_agent_identity_id": "bound_agent_identity_id",
        "allowed_scopes": "allowed_scopes",
        "is_active": "is_active",
    }
    sets = []
    params: dict[str, Any] = {"cid": client_id, "org": org_id}
    for key, column in allowed.items():
        if key in patch and patch[key] is not None:
            val = patch[key]
            if column in ("metadata_json", "allowed_scopes"):
                val = json.dumps(val)
            sets.append(f"{column} = :{key}")
            params[key] = val
    if not sets:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="No updatable fields")
    sets.append("updated_at = now()")
    res = await db.execute(
        text(
            "UPDATE core_ai.mcp_client_registrations SET "
            + ", ".join(sets)
            + " WHERE id = :cid AND org_id = :org RETURNING *"
        ),
        params,
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Client registration not found"
        )
    await db.commit()
    return dict(row)


# ---------------------------------------------------------------------------
# OAuth 2.1 + RFC 8707 / RFC 9207 token minting
# ---------------------------------------------------------------------------


async def mint_access_token(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    client_registration_id: UUID,
    agent_identity_id: UUID,
    delegating_user_id: UUID,
    task_grant_id: Optional[UUID],
    resource_indicator: str,
    scopes: list[str],
    ttl_seconds: int = MCP_TOKEN_TTL_SECONDS,
) -> dict[str, Any]:
    """Mint a short-lived MCP access JWT.

    Only SHA-256(jti) is persisted — raw tokens are never stored.
    aud is bound exactly to MCP_RESOURCE_URL (RFC 8707 resource indicator).
    """
    if resource_indicator != MCP_RESOURCE_URL:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail=f"resource_indicator must equal the Symphony MCP resource URL "
            f"({MCP_RESOURCE_URL})",
        )

    res = await db.execute(
        text(
            "SELECT r.client_id_url, r.is_active "
            "FROM core_ai.mcp_client_registrations r "
            "WHERE r.id = :rid AND r.org_id = :org"
        ),
        {"rid": client_registration_id, "org": org_id},
    )
    reg = res.mappings().first()
    if reg is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            detail="Client registration not found in your organization",
        )
    if not reg["is_active"]:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="Client registration is inactive"
        )

    jti = str(uuid4())
    jti_hash = _sha256_hex(jti)
    now = _now()
    exp = now + timedelta(seconds=ttl_seconds)
    granted = [s for s in dict.fromkeys(scopes or []) if s in MCP_SCOPES]

    payload = {
        "sub": str(delegating_user_id),
        "jti": jti,
        "iss": MCP_ISSUER,
        "aud": MCP_RESOURCE_URL,
        "client_id_url": reg["client_id_url"],
        "agent_identity_id": str(agent_identity_id),
        "delegating_user_id": str(delegating_user_id),
        "task_grant_id": str(task_grant_id) if task_grant_id else None,
        "org_id": str(org_id),
        "facility_id": str(facility_id) if facility_id else None,
        "scope": " ".join(granted),
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
        "type": "mcp_access",
    }
    token = jwt.encode(payload, settings.SESSION_SECRET_KEY, algorithm=JWT_ALGORITHM)

    await db.execute(
        text(
            "INSERT INTO core_ai.mcp_access_tokens ("
            "id, org_id, facility_id, client_registration_id, agent_identity_id, "
            "delegating_user_id, task_grant_id, token_jti_hash, issuer, "
            "resource_indicator, granted_scopes, expires_at, created_at"
            ") VALUES "
            "(:id, :org, :fac, :rid, :aid, :duid, :tgid, :jti_hash, :iss, :ri, "
            ":scopes, :exp, now()) RETURNING id"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "rid": client_registration_id,
            "aid": agent_identity_id,
            "duid": delegating_user_id,
            "tgid": task_grant_id,
            "jti_hash": jti_hash,
            "iss": MCP_ISSUER,
            "ri": resource_indicator,
            "scopes": json.dumps(granted),
            "exp": exp,
        },
    )
    await db.commit()

    logger.info(
        "mcp token minted org=%s agent=%s user=%s scopes=%s",
        str(org_id), str(agent_identity_id), str(delegating_user_id), granted,
    )
    return {
        "access_token": token,
        "token_type": "Bearer",
        "expires_in": int(ttl_seconds),
        "jti_hash": jti_hash,
        "issuer": MCP_ISSUER,
        "resource": MCP_RESOURCE_URL,
        "scope": " ".join(granted),
    }


async def revoke_token(
    db: AsyncSession,
    org_id: UUID,
    token_id: UUID,
    revoked_by_user_id: UUID,
) -> dict:
    res = await db.execute(
        text(
            "UPDATE core_ai.mcp_access_tokens "
            "SET revoked_at = now(), revoked_by_user_id = :by "
            "WHERE id = :tid AND org_id = :org AND revoked_at IS NULL "
            "RETURNING id, token_jti_hash, revoked_at"
        ),
        {"tid": token_id, "org": org_id, "by": revoked_by_user_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Token not found or already revoked"
        )
    await db.commit()
    return dict(row)


# ---------------------------------------------------------------------------
# Stateless token validation (Identify & Permit, outside the LLM)
# ---------------------------------------------------------------------------


class MCPTokenData:
    __slots__ = (
        "org_id", "facility_id", "agent_identity_id", "delegating_user_id",
        "client_registration_id", "client_id_url", "granted_scopes",
    )

    def __init__(
        self,
        org_id: UUID,
        facility_id: Optional[UUID],
        agent_identity_id: UUID,
        delegating_user_id: UUID,
        client_registration_id: UUID,
        client_id_url: str,
        granted_scopes: list[str],
    ):
        self.org_id = org_id
        self.facility_id = facility_id
        self.agent_identity_id = agent_identity_id
        self.delegating_user_id = delegating_user_id
        self.client_registration_id = client_registration_id
        self.client_id_url = client_id_url
        self.granted_scopes = granted_scopes

    def has_scope(self, scope: str) -> bool:
        return scope in self.granted_scopes or "*" in self.granted_scopes


def _decode_unverified(token: str) -> Optional[dict[str, Any]]:
    """Best-effort payload decode for ledger logging on failed validation."""
    try:
        return jwt.decode(
            token, options={"verify_signature": False}
        )  # type: ignore[arg-type]
    except Exception:  # noqa: BLE001
        return None


async def validate_mcp_access_token(
    db: AsyncSession, token: str
) -> MCPTokenData:
    """Validate a bearer MCP access token. Raises HTTP 401 on any failure."""
    # 1. JWT structure + signature + expiry (PyJWT verifies exp automatically).
    try:
        payload = jwt.decode(
            token,
            settings.SESSION_SECRET_KEY,
            algorithms=[JWT_ALGORITHM],
            options={"verify_aud": False},  # aud validated manually below (RFC 8707)
        )
    except jwt.ExpiredSignatureError:
        unv = _decode_unverified(token)
        _org_id = _safe_uuid(unv.get("org_id")) if unv else None
        await _log_invocation(
            db,
            org_id=_org_id,
            facility_id=None,
            agent_identity_id=None,
            delegating_user_id=None,
            client_id_url=None,
            protocol_version=None,
            rpc_method=None,
            tool_name=None,
            required_scope=None,
            decision="denied_auth",
            request_hash=None,
            response_hash=None,
            latency_ms=None,
            error_detail="expired_token",
        )
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Token has expired",
            headers={
                "WWW-Authenticate": (
                    'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                    'error="invalid_token"'
                )
            },
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid token: {exc}",
            headers={
                "WWW-Authenticate": (
                    'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                    'error="invalid_token"'
                )
            },
        )

    if payload.get("type") != "mcp_access":
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Not an MCP access token",
            headers={
                "WWW-Authenticate": (
                    'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                    'error="invalid_token"'
                )
            },
        )

    # 2. RFC 9207: issuer must be the expected authorization server.
    if payload.get("iss") != MCP_ISSUER:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token issuer",
            headers={
                "WWW-Authenticate": (
                    'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                    'error="invalid_token"'
                )
            },
        )
    # 3. RFC 8707: audience must be exactly the MCP resource URL.
    if payload.get("aud") != MCP_RESOURCE_URL:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token audience",
            headers={
                "WWW-Authenticate": (
                    'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                    'error="invalid_token"'
                )
            },
        )

    # 4. Ledger check: SHA-256(jti) present, not revoked, not expired.
    jti = payload.get("jti")
    if not jti:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Token missing jti",
            headers={
                "WWW-Authenticate": (
                    'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                    'error="invalid_token"'
                )
            },
        )
    jti_hash = _sha256_hex(jti)
    res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, agent_identity_id, "
            "delegating_user_id, client_registration_id, granted_scopes "
            "FROM core_ai.mcp_access_tokens "
            "WHERE token_jti_hash = :jti AND revoked_at IS NULL AND expires_at > now()"
        ),
        {"jti": jti_hash},
    )
    row = res.mappings().first()
    if row is None:
        # Log the failed ledger lookup against the org named in the token, if any.
        _org_id = _safe_uuid(payload.get("org_id"))
        await _log_invocation(
            db,
            org_id=_org_id,
            facility_id=None,
            agent_identity_id=None,
            delegating_user_id=None,
            client_id_url=payload.get("client_id_url"),
            protocol_version=None,
            rpc_method=None,
            tool_name=None,
            required_scope=None,
            decision="denied_auth",
            request_hash=None,
            response_hash=None,
            latency_ms=None,
            error_detail="revoked_or_unknown_token",
        )
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Token revoked or not found",
            headers={
                "WWW-Authenticate": (
                    'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                    'error="invalid_token"'
                )
            },
        )

    granted_raw = row["granted_scopes"] or []
    granted_scopes = list(granted_raw) if isinstance(granted_raw, list) else []

    return MCPTokenData(
        org_id=UUID(str(row["org_id"])),
        facility_id=UUID(str(row["facility_id"])) if row["facility_id"] else None,
        agent_identity_id=UUID(str(row["agent_identity_id"])),
        delegating_user_id=UUID(str(row["delegating_user_id"])),
        client_registration_id=UUID(str(row["client_registration_id"])),
        client_id_url=payload.get("client_id_url") or "",
        granted_scopes=granted_scopes,
    )


def _safe_uuid(value: Any) -> Optional[UUID]:
    if value is None:
        return None
    try:
        return UUID(str(value))
    except (ValueError, AttributeError, TypeError):  # noqa: BLE001
        return None


# ---------------------------------------------------------------------------
# Invocation ledger (immutable provenance)
# ---------------------------------------------------------------------------


async def _log_invocation(
    db: AsyncSession,
    *,
    org_id: Optional[UUID],
    facility_id: Optional[UUID],
    agent_identity_id: Optional[UUID],
    delegating_user_id: Optional[UUID],
    client_id_url: Optional[str],
    protocol_version: Optional[str],
    rpc_method: Optional[str],
    tool_name: Optional[str],
    required_scope: Optional[str],
    decision: str,
    request_hash: Optional[str],
    response_hash: Optional[str],
    latency_ms: Optional[int],
    error_detail: Optional[str],
) -> None:
    """Best-effort append to core_ai.mcp_tool_invocations. Never raises."""
    try:
        if org_id is None:
            return  # cannot satisfy NOT NULL org_id without knowing the tenant
        await db.execute(
            text(
                "INSERT INTO core_ai.mcp_tool_invocations ("
                "id, org_id, facility_id, agent_identity_id, delegating_user_id, "
                "client_id_url, protocol_version, rpc_method, tool_name, "
                "required_scope, decision, request_hash, response_hash, "
                "latency_ms, error_detail, created_at"
                ") VALUES "
                "(:id, :org, :fac, :aid, :duid, :url, :pv, :method, :tool, "
                ":scope, :decision, :req, :resp, :lat, :err, now())"
            ),
            {
                "id": uuid4(),
                "org": org_id,
                "fac": facility_id,
                "aid": agent_identity_id,
                "duid": delegating_user_id,
                "url": client_id_url,
                "pv": protocol_version,
                "method": rpc_method,
                "tool": tool_name,
                "scope": required_scope,
                "decision": decision,
                "req": request_hash,
                "resp": response_hash,
                "lat": latency_ms,
                "err": error_detail,
            },
        )
    except Exception:  # noqa: BLE001 - ledger must never break the response
        logger.exception("failed to write mcp_tool_invocations ledger row")


# ---------------------------------------------------------------------------
# Policy & Provenance Gateway (045 conventions, keyed by agent_identity_id)
# ---------------------------------------------------------------------------


async def _gateway_check(
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    user_id: UUID,
    agent_identity_id: UUID,
    action: str,
    trace_id: UUID,
) -> tuple[str, Optional[dict]]:
    """Run 045's require_agent_action for the MCP-bound agent.

    Returns (decision, agent_row_or_None).
    """
    ctx = _mcp_ctx(org_id, user_id, facility_id)
    try:
        res = await db.execute(
            text(
                "SELECT agent_key FROM core_ai.agent_identities WHERE id = :aid "
                "AND org_id = :org"
            ),
            {"aid": agent_identity_id, "org": org_id},
        )
        row = res.mappings().first()
        if row is None:
            return "denied_tenant", None
        agent = await require_agent_action(
            ctx, db, agent_key=row["agent_key"], action=action,
            facility_id=facility_id, trace_id=trace_id,
        )
        return "allowed", agent
    except HTTPException as exc:
        return _classify_gateway_denial(exc), None


# ---------------------------------------------------------------------------
# MCP tool implementations (deterministic, no LLM calls)
# ---------------------------------------------------------------------------


async def _ensure_resident_in_tenant(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID],
    resident_id: Any,
) -> None:
    """Verify a resident belongs to the caller's org/facility scope.

    Enforces cross-tenant AND cross-facility isolation at the tool boundary so
    an agent token can never read or stage drafts for another tenant's
    resident. Raises HTTP 404 (no existence leak) when out of scope.
    """
    sql = "SELECT id FROM core_census.residents WHERE id = :rid AND org_id = :org"
    params: dict[str, Any] = {"rid": resident_id, "org": org_id}
    if facility_id is not None:
        sql += " AND facility_id = :fac"
        params["fac"] = facility_id
    res = await db.execute(text(sql), params)
    if res.mappings().first() is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            detail="Resident not found in your organization",
        )


async def _tool_read_resident_pulse(
    db: AsyncSession, org_id: UUID, facility_id: UUID, params: dict[str, Any],
    delegating_user_id: Optional[UUID] = None,
) -> dict[str, Any]:
    resident_id = params.get("resident_id")
    if not resident_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="resident_id required")
    # Confirm the resident belongs to the caller's org/facility (cross-tenant isolation).
    await _ensure_resident_in_tenant(db, org_id, facility_id, resident_id)
    since = _now() - timedelta(days=30)

    vitals_res = await db.execute(
        text(
            "SELECT recorded_at, value_numeric, unit, vital_definition_id "
            "FROM core_emar.vital_readings "
            "WHERE resident_id = :rid AND org_id = :org AND facility_id = :fac "
            "AND recorded_at >= :since ORDER BY recorded_at DESC LIMIT 200"
        ),
        {"rid": resident_id, "org": org_id, "fac": facility_id, "since": since},
    )
    vitals = [
        {
            "recorded_at": _iso(r["recorded_at"]),
            "value_numeric": (
                float(r["value_numeric"]) if r["value_numeric"] is not None else None
            ),
            "unit": r["unit"],
            "vital_definition_id": (
                str(r["vital_definition_id"]) if r["vital_definition_id"] else None
            ),
        }
        for r in vitals_res.mappings().all()
    ]

    admins_res = await db.execute(
        text(
            "SELECT ma.id, ma.scheduled_time, ma.administered_at, ma.status, "
            "ma.dose_given, ma.prn_reason, mo.medication_name "
            "FROM core_emar.med_administrations ma "
            "JOIN core_emar.medication_orders mo ON mo.id = ma.order_id "
            "WHERE ma.resident_id = :rid AND ma.org_id = :org AND ma.facility_id = :fac "
            "AND ma.administered_at >= :since ORDER BY ma.administered_at DESC LIMIT 200"
        ),
        {"rid": resident_id, "org": org_id, "fac": facility_id, "since": since},
    )
    administrations = [
        {
            "id": str(r["id"]),
            "scheduled_time": _iso(r["scheduled_time"]),
            "administered_at": _iso(r["administered_at"]),
            "status": r["status"],
            "dose_given": r["dose_given"],
            "prn_reason": r["prn_reason"],
            "medication_name": r["medication_name"],
        }
        for r in admins_res.mappings().all()
    ]

    given = [a for a in administrations if a["status"] == "given"]
    adherence = round(len(given) / len(administrations), 3) if administrations else None

    return {
        "resident_id": str(resident_id),
        "lookback_days": 30,
        "vitals": vitals,
        "administrations": administrations,
        "adherence": adherence,
        "active_meds_count": len(
            {a["medication_name"] for a in administrations if a["status"] == "given"}
        ),
    }


async def _tool_read_resident_radar(
    db: AsyncSession, org_id: UUID, facility_id: UUID, params: dict[str, Any],
    delegating_user_id: Optional[UUID] = None,
) -> dict[str, Any]:
    resident_id = params.get("resident_id")
    if not resident_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="resident_id required")
    # Confirm the resident belongs to the caller's org/facility (cross-tenant isolation).
    await _ensure_resident_in_tenant(db, org_id, facility_id, resident_id)
    res = await db.execute(
        text(
            "SELECT id, hypothesis_type, loop_stage, title, summary, confidence_score, "
            "severity, evidence_refs, recommended_action, clinician_verdict, created_at "
            "FROM core_ai.clinical_hypotheses "
            "WHERE resident_id = :rid AND org_id = :org AND facility_id = :fac "
            "ORDER BY created_at DESC"
        ),
        {"rid": resident_id, "org": org_id, "fac": facility_id},
    )
    hypotheses = [
        {
            "id": str(r["id"]),
            "hypothesis_type": r["hypothesis_type"],
            "loop_stage": r["loop_stage"],
            "title": r["title"],
            "summary": r["summary"],
            "confidence_score": (
                float(r["confidence_score"]) if r["confidence_score"] is not None else None
            ),
            "severity": r["severity"],
            "evidence_refs": r["evidence_refs"] or [],
            "recommended_action": r["recommended_action"],
            "clinician_verdict": r["clinician_verdict"],
            "created_at": _iso(r["created_at"]),
        }
        for r in res.mappings().all()
    ]
    return {
        "resident_id": str(resident_id),
        "hypotheses": hypotheses,
        "hypothesis_count": len(hypotheses),
    }


async def _tool_query_cross_module_chart(
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    params: dict[str, Any],
    delegating_user_id: Optional[UUID] = None,
) -> dict[str, Any]:
    resident_id = params.get("resident_id")
    if not resident_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="resident_id required")

    await _ensure_resident_in_tenant(db, org_id, facility_id, resident_id)
    chart_sql = (
        "SELECT id, mrn, first_name, last_name, date_of_birth, status, facility_id "
        "FROM core_census.residents WHERE id = :rid AND org_id = :org"
    )
    chart_params: dict[str, Any] = {"rid": resident_id, "org": org_id}
    if facility_id is not None:
        chart_sql += " AND facility_id = :fac"
        chart_params["fac"] = facility_id
    resident_res = await db.execute(text(chart_sql), chart_params)
    resident = resident_res.mappings().first()
    if resident is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Resident not found in your organization")

    # Finance/payer fields are withheld unless the delegating user holds a
    # finance or admin role at this facility.
    finance_roles = (
        "rph", "billing", "org_admin", "super_admin", "facility_admin",
        "director_nursing", "platform_super_admin",
    )
    role_res = await db.execute(
        text(
            "SELECT role FROM core_auth.user_facility_roles "
            "WHERE user_id = :uid AND facility_id = :fac AND is_active = TRUE"
        ),
        {"uid": delegating_user_id, "fac": facility_id},
    ) if delegating_user_id is not None else None
    user_roles = {r["role"] for r in role_res.mappings().all()} if role_res is not None else set()
    may_see_payer = bool(user_roles & set(finance_roles))

    meds_res = await db.execute(
        text(
            "SELECT id, medication_name, status, order_type, frequency, created_at "
            "FROM core_emar.medication_orders "
            "WHERE resident_id = :rid AND org_id = :org AND facility_id = :fac "
            "ORDER BY created_at DESC LIMIT 50"
        ),
        {"rid": resident_id, "org": org_id, "fac": facility_id},
    )
    medications = [
        {
            "id": str(r["id"]),
            "medication_name": r["medication_name"],
            "status": r["status"],
            "order_type": r["order_type"],
            "frequency": r["frequency"],
            "created_at": _iso(r["created_at"]),
        }
        for r in meds_res.mappings().all()
    ]

    pulse = await _tool_read_resident_pulse(db, org_id, facility_id, params)
    radar = await _tool_read_resident_radar(db, org_id, facility_id, params)

    chart: dict[str, Any] = {
        "resident_id": str(resident_id),
        "mrn": resident["mrn"],
        "name": f"{resident['first_name']} {resident['last_name']}",
        "date_of_birth": _iso(resident["date_of_birth"]),
        "status": resident["status"],
        "facility_id": (
            str(resident["facility_id"]) if resident["facility_id"] else None
        ),
        "medications": medications,
        "pulse": pulse,
        "radar": radar,
    }
    if may_see_payer:
        chart["payer"] = {"withheld": False}
    else:
        chart["payer"] = {"withheld": True, "reason": "finance_or_admin_role_required"}
    return chart


async def _tool_stage_order_draft(
    db: AsyncSession, org_id: UUID, facility_id: UUID, params: dict[str, Any],
    delegating_user_id: Optional[UUID] = None,
) -> dict[str, Any]:
    resident_id = params.get("resident_id")
    medication_name = params.get("medication_name")
    dose = params.get("dose")
    route = params.get("route")
    frequency = params.get("frequency")
    if not all([resident_id, medication_name, dose, route, frequency]):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="resident_id, medication_name, dose, route, frequency are required",
        )
    # Never stage a draft against a resident outside the caller's tenant/facility.
    await _ensure_resident_in_tenant(db, org_id, facility_id, resident_id)
    payload = {
        "entity_type": "manual_order",
        "order_type": "medication",
        "resident_id": str(resident_id),
        "medication_name": medication_name,
        "dose": dose,
        "route": route,
        "frequency": frequency,
        "prn_reason": params.get("prn_reason"),
        "held_for_vitals": params.get("held_for_vitals"),
        "staged_via": "symphony_mcp",
    }
    res = await db.execute(
        text(
            "INSERT INTO core_ai.staging_queue ("
            "id, intent_type, source_channel, source_org_id, source_facility_id, "
            "payload, status, created_at, updated_at"
            ") VALUES "
            "(:id, 'medication_order_draft', 'mcp', :org, :fac, :payload, "
            "'pending_clinical_review', now(), now()) RETURNING id, status"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "payload": json.dumps(payload),
        },
    )
    row = res.mappings().first()
    return {
        "staging_queue_id": str(row["id"]),
        "status": row["status"],
        "entity_type": "manual_order",
        "note": "Staged for licensed human review — not written to live medication orders",
    }


async def _tool_stage_reassessment_draft(
    db: AsyncSession, org_id: UUID, facility_id: UUID, params: dict[str, Any],
    delegating_user_id: Optional[UUID] = None,
) -> dict[str, Any]:
    resident_id = params.get("resident_id")
    acuity_level = params.get("acuity_level")
    level_of_care = params.get("level_of_care")
    evidence_refs = params.get("evidence_refs") or []
    if not resident_id or acuity_level is None or level_of_care is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="resident_id, acuity_level, level_of_care are required",
        )
    # Never stage a draft against a resident outside the caller's tenant/facility.
    await _ensure_resident_in_tenant(db, org_id, facility_id, resident_id)
    payload = {
        "entity_type": "assessment",
        "assessment_type": "acuity_loc_reassessment",
        "resident_id": str(resident_id),
        "acuity_level": acuity_level,
        "level_of_care": level_of_care,
        "evidence_refs": list(evidence_refs),
        "radar_linked": True,
        "staged_via": "symphony_mcp",
    }
    res = await db.execute(
        text(
            "INSERT INTO core_ai.staging_queue ("
            "id, intent_type, source_channel, source_org_id, source_facility_id, "
            "payload, status, created_at, updated_at"
            ") VALUES "
            "(:id, 'acuity_reassessment_draft', 'mcp', :org, :fac, :payload, "
            "'pending_clinical_review', now(), now()) RETURNING id, status"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "payload": json.dumps(payload),
        },
    )
    row = res.mappings().first()
    return {
        "staging_queue_id": str(row["id"]),
        "status": row["status"],
        "entity_type": "assessment",
        "note": "Staged for nurse review — linked to Radar evidence; not written to live charts",
    }


TOOL_HANDLERS = {
    "read_resident_pulse": _tool_read_resident_pulse,
    "read_resident_radar": _tool_read_resident_radar,
    "query_cross_module_chart": _tool_query_cross_module_chart,
    "stage_order_draft": _tool_stage_order_draft,
    "stage_reassessment_draft": _tool_stage_reassessment_draft,
}

# Tool JSON Schema 2020-12 definitions (Describe pillar)
_TOOL_DESCRIPTIONS = {
    "read_resident_pulse": "Live 30-day vitals, adherence, and active/pending meds for a resident within caller tenant scope.",
    "read_resident_radar": "Active clinical hypotheses with evidence references for a resident (Resident Radar).",
    "query_cross_module_chart": "Unified tenant-scoped resident brief (demographics, meds, pulse, radar); payer fields only with finance/admin role.",
    "stage_order_draft": "Stage a draft medication order into core_ai.staging_queue for licensed human review (never live orders).",
    "stage_reassessment_draft": "Stage an acuity/LOC reassessment draft linked to Radar evidence into core_ai.staging_queue for nurse review.",
}

_TOOL_INPUT_SCHEMAS = {
    "read_resident_pulse": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "required": ["resident_id"],
        "properties": {
            "resident_id": {"type": "string", "format": "uuid"},
        },
        "additionalProperties": False,
    },
    "read_resident_radar": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "required": ["resident_id"],
        "properties": {
            "resident_id": {"type": "string", "format": "uuid"},
        },
        "additionalProperties": False,
    },
    "query_cross_module_chart": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "required": ["resident_id"],
        "properties": {
            "resident_id": {"type": "string", "format": "uuid"},
        },
        "additionalProperties": False,
    },
    "stage_order_draft": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "required": ["resident_id", "medication_name", "dose", "route", "frequency"],
        "properties": {
            "resident_id": {"type": "string", "format": "uuid"},
            "medication_name": {"type": "string"},
            "dose": {"type": "string"},
            "route": {"type": "string"},
            "frequency": {"type": "string"},
            "prn_reason": {"type": "string"},
            "held_for_vitals": {"type": "boolean"},
        },
        "additionalProperties": False,
    },
    "stage_reassessment_draft": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "required": ["resident_id", "acuity_level", "level_of_care"],
        "properties": {
            "resident_id": {"type": "string", "format": "uuid"},
            "acuity_level": {"type": "string"},
            "level_of_care": {"type": "string"},
            "evidence_refs": {"type": "array", "items": {"type": "string"}},
        },
        "additionalProperties": False,
    },
}


# ---------------------------------------------------------------------------
# Stateless RPC dispatcher (POST /mcp)
# ---------------------------------------------------------------------------


async def process_mcp_message(
    db: AsyncSession,
    *,
    token: MCPTokenData,
    protocol_version: str,
    message: dict[str, Any],
) -> dict[str, Any]:
    """Execute one stateless MCP JSON-RPC 2.0 request.

    Returns the JSON-RPC result object (the caller adds the jsonrpc/id
    envelope). Raises HTTPException with the MCP-mapped error on any auth /
    policy failure. Every routed call is logged to core_ai.mcp_tool_invocations
    before the response is returned.
    """
    org_id = token.org_id
    facility_id = token.facility_id
    user_id = token.delegating_user_id
    agent_identity_id = token.agent_identity_id
    trace_id = uuid4()
    t0 = time.monotonic()

    await _set_mcp_gucs(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        agent_id=agent_identity_id,
        trace_id=trace_id,
    )

    method = message.get("method")
    params = message.get("params") or {}
    request_hash = _sha256_hex(json.dumps(message, sort_keys=True, default=str))

    async def _log(
        decision: str,
        *,
        tool_name: Optional[str] = None,
        required_scope: Optional[str] = None,
        error_detail: Optional[str] = None,
        response_hash: Optional[str] = None,
    ) -> None:
        await _log_invocation(
            db,
            org_id=org_id,
            facility_id=facility_id,
            agent_identity_id=agent_identity_id,
            delegating_user_id=user_id,
            client_id_url=token.client_id_url,
            protocol_version=protocol_version,
            rpc_method=method,
            tool_name=tool_name,
            required_scope=required_scope,
            decision=decision,
            request_hash=request_hash,
            response_hash=response_hash,
            latency_ms=int((time.monotonic() - t0) * 1000),
            error_detail=error_detail,
        )

    # --- Discovery (no scope required; valid MCP token is sufficient) -------
    if method in DISCOVERY_METHODS:
        if method == "initialize":
            result = {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "serverInfo": {"name": "symphony-mcp", "version": "0.1.0"},
                "capabilities": {
                    "tools": {"listChanged": False},
                    "resources": {"subscribe": False, "listChanged": False},
                },
                "instructions": (
                    "Symphony MCP Server 2026-07-28. Stateless OAuth 2.1 + "
                    "RFC 8707 resource-bound access. Identify and Permit run "
                    "outside the LLM; all clinical mutations stage via "
                    "core_ai.staging_queue for licensed human review."
                ),
            }
        elif method == "server/discover":
            result = {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "serverInfo": {"name": "symphony-mcp", "version": "0.1.0"},
                "auth": {
                    "issuer": MCP_ISSUER,
                    "resource": MCP_RESOURCE_URL,
                    "scopes_supported": list(MCP_SCOPES),
                    "bearer_methods_supported": ["header"],
                },
                "capabilities": {
                    "tools": {"listChanged": False},
                    "resources": {"subscribe": False, "listChanged": False},
                },
                "tools_summary": sorted(TOOL_REQUIRED_SCOPE.keys()),
                "resource_templates": [
                    "symphony://residents/{resident_id}/pulse",
                    "symphony://residents/{resident_id}/radar",
                ],
            }
        elif method == "tools/list":
            result = {
                "tools": [
                    {
                        "name": name,
                        "description": _TOOL_DESCRIPTIONS[name],
                        "inputSchema": _TOOL_INPUT_SCHEMAS[name],
                        "required_scope": scope,
                        "annotations": {
                            "readOnlyHint": scope
                            in (
                                "symphony:pulse:read",
                                "symphony:radar:read",
                                "symphony:chart:read",
                            ),
                            "stagedWriteOnly": scope == "symphony:draft:stage",
                        },
                    }
                    for name, scope in TOOL_REQUIRED_SCOPE.items()
                ],
            }
        else:  # resources/list
            result = {
                "resources": [
                    {
                        "uriTemplate": "symphony://residents/{resident_id}/pulse",
                        "name": "Resident Pulse",
                        "mimeType": "application/json",
                    },
                    {
                        "uriTemplate": "symphony://residents/{resident_id}/radar",
                        "name": "Resident Radar",
                        "mimeType": "application/json",
                    },
                ]
            }
        await _log("allowed")
        return result

    # --- resources/read (read-only, scope-gated) ---------------------------
    if method == "resources/read":
        uri = params.get("uri", "")
        required_scope = "symphony:pulse:read"
        if uri.endswith("/radar"):
            required_scope = "symphony:radar:read"
        if not token.has_scope(required_scope):
            await _log(
                "denied_scope",
                required_scope=required_scope,
                error_detail="insufficient_scope",
            )
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                detail=f"Scope {required_scope} required",
                headers={
                    "WWW-Authenticate": (
                        'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                        f'error="insufficient_scope", scope="{required_scope}"'
                    )
                },
            )
        resident_id = uri.rsplit("/", 1)[-1] if "/" in uri else None
        if uri.startswith("symphony://residents/") and resident_id:
            if uri.endswith("/pulse"):
                result = await _tool_read_resident_pulse(
                    db, org_id, facility_id, {"resident_id": resident_id}
                )
            else:
                result = await _tool_read_resident_radar(
                    db, org_id, facility_id, {"resident_id": resident_id}
                )
        else:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, detail="Unsupported resource URI"
            )
        await _log("allowed", tool_name="resources/read", required_scope=required_scope)
        return {
            "contents": [
                {"uri": uri, "mimeType": "application/json", "json": result}
            ]
        }

    # --- tools/call (Identify + Permit + Execute) --------------------------
    if method == "tools/call":
        tool_name = params.get("name")
        call_args = params.get("arguments") or {}

        # Hard clinical commit block — deterministic, before everything else.
        if tool_name in HARD_BLOCKED_TOOLS:
            await _log(
                "denied_hard_block",
                tool_name=tool_name,
                required_scope=TOOL_REQUIRED_SCOPE.get(tool_name),
                error_detail="hard_blocked_action",
            )
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                detail=f"Action {tool_name} is hard-denied (clinical commit block)",
            )
        if tool_name not in TOOL_REQUIRED_SCOPE:
            await _log(
                "denied_hard_block",
                tool_name=tool_name,
                error_detail="unknown_or_blocked_tool",
            )
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                detail=f"Tool {tool_name} is not available",
            )

        required_scope = TOOL_REQUIRED_SCOPE[tool_name]
        gateway_action = TOOL_GATEWAY_ACTION[tool_name]

        # Scope check (RFC 8707 resource-bound scope).
        if not token.has_scope(required_scope):
            await _log(
                "denied_scope",
                tool_name=tool_name,
                required_scope=required_scope,
                error_detail="insufficient_scope",
            )
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                detail=f"Scope {required_scope} required for {tool_name}",
                headers={
                    "WWW-Authenticate": (
                        'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                        f'error="insufficient_scope", scope="{required_scope}"'
                    )
                },
            )

        # 045 Policy & Provenance Gateway (kill switch, grant, hard-denied,
        # certification tier, org/facility scope, dual-provenance GUCs).
        decision, _agent = await _gateway_check(
            db, org_id, facility_id, user_id, agent_identity_id,
            gateway_action, trace_id,
        )
        if decision != "allowed":
            await _log(
                decision,
                tool_name=tool_name,
                required_scope=required_scope,
                error_detail="policy_gateway_denial",
            )
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                detail=f"Policy gateway denied {tool_name}: {decision}",
            )

        # Execute the tool (tenant-scoped reads / staging-only writes).
        try:
            result = await TOOL_HANDLERS[tool_name](
                db, org_id, facility_id, call_args,
                delegating_user_id=user_id,
            )
            response_hash = _sha256_hex(
                json.dumps(result, sort_keys=True, default=str)
            )
            await _log(
                "allowed",
                tool_name=tool_name,
                required_scope=required_scope,
                response_hash=response_hash,
            )
            return result
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.exception("mcp tool %s failed", tool_name)
            await _log(
                "error",
                tool_name=tool_name,
                required_scope=required_scope,
                error_detail=str(exc)[:500],
            )
            raise HTTPException(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Tool {tool_name} failed: {exc}",
            )

    # --- Unknown method ------------------------------------------------------
    await _log("denied_hard_block", tool_name=str(method), error_detail="unknown_method")
    raise HTTPException(
        status.HTTP_400_BAD_REQUEST,
        detail=f"Unknown MCP method: {method}",
    )
