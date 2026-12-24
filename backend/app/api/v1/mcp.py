# backend/app/api/v1/mcp.py
# Symphony (care-platform) - Stateless Symphony MCP (2026-07-28)
#
# Routes:
#   GET  /.well-known/oauth-protected-resource               (RFC 9728 metadata)
#   GET  /.well-known/oauth-protected-resource/mcp           (RFC 9728 metadata)
#   POST /mcp                                                (stateless Streamable HTTP)
#   (mounted under /api/v1/mcp in main.py)
#   GET/POST   /api/v1/mcp/clients                           (CIMD register/list)
#   PATCH  /api/v1/mcp/clients/{id}
#   POST   /api/v1/mcp/tokens                                (mint RFC 8707/9207 JWT)
#   POST   /api/v1/mcp/tokens/{id}/revoke
#   GET    /api/v1/mcp/invocations                           (provenance audit log)
#
# The well-known and /mcp routes carry NO prefix (mounted at app root); the
# admin routes carry the /api/v1/mcp prefix. All admin routes require
# Admin / Corp / Platform roles.

from __future__ import annotations

from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from uuid import UUID, uuid4

from backend.app.core.rbac import AuthContext, get_current_context
from backend.app.db.session import get_db
from backend.app.services.symphony_mcp import (
    MCP_PROTOCOL_VERSION,
    WELLKNOWN_RESOURCE_METADATA,
    create_client,
    list_clients,
    mint_access_token,
    patch_client,
    process_mcp_message,
    revoke_token,
    validate_mcp_access_token,
    wellknown_metadata,
)

PLATFORM_ADMIN_ROLES = ["super_admin", "org_admin", "facility_admin", "platform_super_admin", "corp_admin"]

# ---------------------------------------------------------------------------
# Router with NO prefix: well-known metadata + stateless /mcp endpoint
# ---------------------------------------------------------------------------

mcp_root_router = APIRouter(tags=["mcp"])


def _mcp_headers(extra: Optional[dict[str, str]] = None) -> dict[str, str]:
    headers = {"MCP-Protocol-Version": MCP_PROTOCOL_VERSION}
    if extra:
        headers.update(extra)
    return headers


def _unauthorized(message: str = "invalid_token") -> JSONResponse:
    return JSONResponse(
        {"jsonrpc": "2.0", "error": {"code": -32600, "message": message}},
        status_code=status.HTTP_401_UNAUTHORIZED,
        headers={
            **_mcp_headers(),
            "WWW-Authenticate": (
                'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                f'error="{message}"'
            ),
        },
    )


def _forbidden_scopes(scope: str) -> JSONResponse:
    return JSONResponse(
        {"jsonrpc": "2.0", "error": {"code": -32600, "message": "insufficient_scope"}},
        status_code=status.HTTP_403_FORBIDDEN,
        headers={
            **_mcp_headers(),
            "WWW-Authenticate": (
                'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                f'error="insufficient_scope", scope="{scope}"'
            ),
        },
    )


async def _commit_mcp_audit(db: AsyncSession) -> None:
    """Persist MCP invocation/ledger writes before returning the HTTP response.

    ``get_db`` closes the session without committing, so every /mcp response
    path (allowed or denied) must commit its immutable audit rows explicitly.
    """
    try:
        await db.commit()
    except Exception:  # noqa: BLE001 — never replace the authoritative response
        try:
            await db.rollback()
        except Exception:
            pass


@mcp_root_router.get(
    WELLKNOWN_RESOURCE_METADATA, response_model=dict, tags=["mcp"]
)
@mcp_root_router.get(
    WELLKNOWN_RESOURCE_METADATA + "/mcp", response_model=dict, tags=["mcp"]
)
async def oauth_protected_resource() -> dict[str, Any]:
    """RFC 9728 OAuth 2.0 Protected Resource Metadata (public)."""
    return wellknown_metadata()


@mcp_root_router.post("/mcp", response_model=dict, tags=["mcp"])
async def mcp_endpoint(
    request: Request,
    db: AsyncSession = Depends(get_db),
    mcp_version: Optional[str] = Header(None, alias="MCP-Protocol-Version"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
) -> JSONResponse:
    """Stateless Streamable HTTP endpoint (POST /mcp).

    Every call is authenticated via an OAuth 2.1 bearer MCP token (Identify +
    Permit, outside the LLM) and executed without any session stickiness.
    """
    # Always echo the protocol version on the response.
    base_headers = _mcp_headers()

    # 1. JSON-RPC 2.0 envelope validation.
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(
            {
                "jsonrpc": "2.0",
                "error": {"code": -32700, "message": "Parse error"},
                "id": None,
            },
            status_code=status.HTTP_400_BAD_REQUEST,
            headers=base_headers,
        )
    if not isinstance(body, dict):
        body = {}

    # 2. MCP-Protocol-Version must be exactly 2026-07-28.
    if mcp_version != MCP_PROTOCOL_VERSION:
        return JSONResponse(
            {
                "jsonrpc": "2.0",
                "id": body.get("id"),
                "error": {
                    "code": -32600,
                    "message": (
                        f"MCP-Protocol-Version must be {MCP_PROTOCOL_VERSION}"
                    ),
                },
            },
            status_code=status.HTTP_400_BAD_REQUEST,
            headers=base_headers,
        )

    # 3. Identify & Permit: validate the bearer MCP access token.
    token_data = None
    if authorization and authorization.startswith("Bearer "):
        try:
            token_data = await validate_mcp_access_token(db, authorization[7:])
        except HTTPException as exc:
            await _commit_mcp_audit(db)
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": body.get("id"),
                    "error": {
                        "code": -32600,
                        "message": exc.detail or "invalid_token",
                    },
                },
                status_code=status.HTTP_401_UNAUTHORIZED,
                headers={
                    **base_headers,
                    "WWW-Authenticate": (
                        'Bearer resource_metadata="/.well-known/oauth-protected-resource", '
                        'error="invalid_token"'
                    ),
                },
            )
    if token_data is None:
        return _unauthorized("invalid_token")

    # 4. Dispatch the stateless RPC call (Permit + Execute + ledger).
    try:
        result = await process_mcp_message(
            db, token=token_data, protocol_version=mcp_version, message=body
        )
    except HTTPException as exc:
        await _commit_mcp_audit(db)
        headers = dict(base_headers)
        if exc.headers:
            headers.update(exc.headers)
        return JSONResponse(
            {
                "jsonrpc": "2.0",
                "id": body.get("id"),
                "error": {"code": -32600, "message": exc.detail},
            },
            status_code=exc.status_code,
            headers=headers,
        )

    await _commit_mcp_audit(db)
    return JSONResponse(
        {"jsonrpc": "2.0", "id": body.get("id"), "result": result},
        status_code=status.HTTP_200_OK,
        headers=base_headers,
    )


# ---------------------------------------------------------------------------
# Router with /api/v1/mcp prefix: admin / corp / platform management
# ---------------------------------------------------------------------------

mcp_admin_router = APIRouter(prefix="/api/v1/mcp", tags=["mcp"])


async def _require_platform_admin(ctx: AuthContext = Depends(get_current_context)) -> AuthContext:
    ctx.require_any_role(PLATFORM_ADMIN_ROLES)
    return ctx


@mcp_admin_router.get("/clients", response_model=list[dict])
async def list_mcp_clients_endpoint(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(_require_platform_admin),
) -> list[dict]:
    org_id = UUID(str(ctx.org_id))
    return await list_clients(db, org_id)


@mcp_admin_router.post("/clients", response_model=dict, status_code=status.HTTP_201_CREATED)
async def create_mcp_client_endpoint(
    request: Request,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(_require_platform_admin),
) -> dict:
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    body = await request.json()
    return await create_client(
        db,
        org_id=org_id,
        facility_id=UUID(str(ctx.facility_id)) if ctx.facility_id else None,
        client_id_url=body.get("client_id_url", ""),
        client_name=body.get("client_name"),
        metadata_json=body.get("metadata_json") or {},
        bound_agent_identity_id=UUID(str(body["bound_agent_identity_id"]))
        if body.get("bound_agent_identity_id")
        else None,
        allowed_scopes=body.get("allowed_scopes") or [],
        is_active=body.get("is_active", True),
        created_by_user_id=user_id,
    )


@mcp_admin_router.patch("/clients/{client_id}", response_model=dict)
async def patch_client_endpoint(
    client_id: UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(_require_platform_admin),
) -> dict:
    org_id = UUID(str(ctx.org_id))
    body = await request.json()
    return await patch_client(db, org_id, client_id, body)


@mcp_admin_router.post("/tokens", response_model=dict, status_code=status.HTTP_201_CREATED)
async def mint_token_endpoint(
    request: Request,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(_require_platform_admin),
) -> dict:
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    body = await request.json()
    return await mint_access_token(
        db,
        org_id=org_id,
        facility_id=UUID(str(ctx.facility_id)) if ctx.facility_id else None,
        client_registration_id=UUID(str(body["client_registration_id"])),
        agent_identity_id=UUID(str(body["agent_identity_id"])),
        delegating_user_id=UUID(str(body.get("delegating_user_id") or ctx.user_id)),
        task_grant_id=UUID(str(body["task_grant_id"])) if body.get("task_grant_id") else None,
        resource_indicator=body.get("resource_indicator") or settings.MCP_RESOURCE_URL,
        scopes=body.get("scopes") or [],
    )


@mcp_admin_router.post("/tokens/{token_id}/revoke", response_model=dict)
async def revoke_token_endpoint(
    token_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(_require_platform_admin),
) -> dict:
    org_id = UUID(str(ctx.org_id))
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    return await revoke_token(db, org_id, token_id, user_id)


@mcp_admin_router.get("/invocations", response_model=list[dict])
async def invocations_endpoint(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(_require_platform_admin),
) -> list[dict]:
    org_id = UUID(str(ctx.org_id))
    res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "client_id_url, protocol_version, rpc_method, tool_name, required_scope, "
            "decision, request_hash, response_hash, latency_ms, error_detail, "
            "created_at "
            "FROM core_ai.mcp_tool_invocations "
            "WHERE org_id = :org ORDER BY created_at DESC LIMIT 200"
        ),
        {"org": org_id},
    )
    return [dict(r) for r in res.mappings().all()]
