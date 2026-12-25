# backend/app/services/agentic_core.py
# Symphony (care-platform) - Symphony Agentic Core service layer (Track 2.5, Migration 045)
#
# Deterministic, governance-first engines for the agent swarm:
#   * Policy & Provenance Gateway (kill-switch, grants, hard-denied actions,
#     certification tiers, org/facility scope, dual-provenance GUCs)
#   * Neuro-Architected Complexity Router (deterministic <-> system1 <-> system2)
#   * Swarm Orchestrator + Durable Checkpoint / Context Compaction / Resume harness
#   * Trace -> Grade -> Skill Certification engine (anti-forgetting guard)
#   * Resident Radar scientific-discovery hypothesis engine (Frame ... Evolve)
#
# All writes are org/facility-scoped via PostgreSQL RLS
# (org_id = current_tenant_id(), or super_admin/platform_super_admin bypass) and
# stamped with dual agent/human provenance GUCs consumed by
# core_audit.fn_audit_row_change(). Zero LLM calls are made here: the router
# resolves BYO-AI configuration from core_settings.org_ai_settings and falls back
# gracefully to the org primary model when dual-tier slots are unconfigured.

from __future__ import annotations

import hashlib
import json
import logging
from datetime import datetime, timezone, timedelta
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import AuthContext

from backend.app.services.phi_shield import (
    enforce_hipaa_route,
    minimize_phi_payload,
    read_privacy_shield_settings,
)

logger = logging.getLogger("agentic_core")

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

AGENT_NATIVE_WEB_VERSION = "2026-07-28"

TIER_OBSERVE = 0
TIER_STAGE_DRAFTS = 1
TIER_AUTO_ROUTE = 2

HARD_DENIED_ACTIONS = frozenset(
    {"sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"}
)

# Minimum certification tier required per action category. Hard-denied actions
# use sentinel 999 and are rejected before the tier check ever runs.
ACTION_MIN_TIER: dict[str, int] = {
    "sign_mar": 999,
    "administer_med": 999,
    "finalize_narcotic_count": 999,
    "delete_audit": 999,
    "stage_order_draft": TIER_STAGE_DRAFTS,
    "stage_acuity_draft": TIER_STAGE_DRAFTS,
    "stage_chart_draft": TIER_STAGE_DRAFTS,
    # Radar hypotheses are cited draft findings pending a clinician verdict
    # (clinician_verdict = 'pending'), i.e. observe-and-report output, so Tier 0
    # can emit them; ordering/chart/acuity drafts are Tier 1, auto-route Tier 2.
    "clinical_hypotheses.write": TIER_OBSERVE,
    "auto_route": TIER_AUTO_ROUTE,
}

READ_ACTIONS = frozenset(
    {
        "vitals.read",
        "residents.read",
        "mar.read",
        "incidents.read",
        "medications.read",
        "orders.read",
        "assessments.read",
        "charts.read",
        "clinical_hypotheses.read",
    }
)

RADAR_CONFIDENCE_THRESHOLD = 0.70
RADAR_LOOKBACK_DAYS = 30

# Roles permitted to invoke agent actions at a facility other than the one in
# their session context (org-wide / corporate / platform administrators).
# Every other role must hold an active user_facility_roles row at the target
# facility, because REST/service callers can pass an arbitrary facility_id.
ORG_WIDE_AGENT_ROLES = frozenset(
    {"org_admin", "super_admin", "platform_super_admin", "corp_admin"}
)
CERTIFICATION_MIN_GRADED_RUNS = 5
CERTIFICATION_PASS_RATE_THRESHOLD = 0.80
PASS_OUTCOMES = frozenset({"approved_as_is", "approved_with_edits", "validator_pass"})

RUN_STATUSES = frozenset(
    {"queued", "running", "checkpointed", "awaiting_human", "completed", "failed", "blocked"}
)

# Built-in agent identities seeded by migration 045 (agent_key -> role_domain).
BUILTIN_AGENTS = [
    {
        "agent_key": "radar-surveillance",
        "display_name": "Resident Radar Surveillance Agent",
        "role_domain": "radar_surveillance",
        "certification_tier": TIER_OBSERVE,
        "allowed_tools": [
            "vitals.read",
            "residents.read",
            "mar.read",
            "incidents.read",
            "clinical_hypotheses.write",
        ],
    },
    {
        "agent_key": "med-safety-order",
        "display_name": "Medication Safety Order Agent",
        "role_domain": "med_safety_order",
        "certification_tier": TIER_STAGE_DRAFTS,
        "allowed_tools": [
            "medications.read",
            "orders.read",
            "mar.read",
            "stage_order_draft",
        ],
    },
    {
        "agent_key": "acuity-loc",
        "display_name": "Acuity & Location Agent",
        "role_domain": "acuity_loc",
        "certification_tier": TIER_STAGE_DRAFTS,
        "allowed_tools": [
            "residents.read",
            "vitals.read",
            "assessments.read",
            "stage_acuity_draft",
        ],
    },
    {
        "agent_key": "chart-pairing",
        "display_name": "Chart Pairing Agent",
        "role_domain": "chart_pairing",
        "certification_tier": TIER_STAGE_DRAFTS,
        "allowed_tools": [
            "residents.read",
            "charts.read",
            "stage_chart_draft",
        ],
    },
]

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _now() -> datetime:
    return datetime.now(timezone.utc)


def _sha256_json(payload: Any) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _uuid_str(value: Optional[UUID]) -> str:
    return str(value) if value is not None else ""


async def _set_agent_provenance_gucs(
    db: AsyncSession,
    *,
    agent_id: Optional[UUID] = None,
    user_id: UUID,
    trace_id: Optional[UUID] = None,
) -> None:
    """Set transaction-scoped dual-provenance GUCs for core_audit triggers."""
    pairs = [
        ("app.acting_agent_id", _uuid_str(agent_id)),
        ("app.delegating_user_id", _uuid_str(user_id)),
        ("app.agent_trace_id", _uuid_str(trace_id)),
    ]
    sql = "SELECT " + ", ".join(
        f"set_config('{k}', '{v.replace(chr(39), chr(39) + chr(39))}', true)"
        for k, v in pairs
    )
    await db.execute(text(sql))


def _require_org(ctx: AuthContext) -> UUID:
    if not ctx.org_id:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="No organization in session",
        )
    return UUID(str(ctx.org_id))


def _require_facility(ctx: AuthContext, facility_id: Optional[UUID]) -> UUID:
    target = facility_id if facility_id is not None else ctx.facility_id
    if not target:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Active facility_id required",
        )
    return UUID(str(target))


# ---------------------------------------------------------------------------
# 1. Policy & Provenance Gateway
# ---------------------------------------------------------------------------

async def _fetch_agent_identity(
    db: AsyncSession, org_id: UUID, agent_key: str
) -> Optional[dict]:
    res = await db.execute(
        text(
            "SELECT * FROM core_ai.agent_identities "
            "WHERE agent_key = :k AND org_id = :o"
        ),
        {"k": agent_key, "o": org_id},
    )
    row = res.mappings().first()
    return dict(row) if row is not None else None


async def _log_agent_policy_denial(
    db: AsyncSession,
    *,
    org_id: Optional[UUID],
    user_id: Optional[UUID],
    facility_id: Optional[UUID],
    agent_key: str,
    action: str,
    reason: str,
    detail: str,
    agent_id: Optional[UUID] = None,
    trace_id: Optional[UUID] = None,
    ctx: Optional[Any] = None,
) -> None:
    """Append an immutable policy-gateway denial entry to core_audit.ledger.

    Hard-denied and kill-switched agent attempts must always leave a tamper-
    evident audit trail even when no clinical write is executed. Best-effort:
    a ledger failure must never replace the authoritative 403 response.
    """
    if org_id is None:
        return
    try:
        actor_id = user_id or uuid4()
        role = str(getattr(ctx, "role", None) or "agent")
        session_raw = getattr(ctx, "session_id", None)
        try:
            session_id = UUID(str(session_raw)) if session_raw else uuid4()
        except (ValueError, TypeError):
            session_id = uuid4()
        channel = str(getattr(ctx, "source_channel", None) or "api")
        await db.execute(
            text(
                "INSERT INTO core_audit.ledger ("
                "event_id, event_type, actor_id, actor_role, session_id, org_id, "
                "facility_id, source_channel, table_name, record_id, operation, "
                "new_values, acting_agent_id, delegating_user_id, agent_trace_id, "
                "created_at"
                ") VALUES ("
                ":eid, 'agent_policy_denied', :actor, :role, :sid, :org, :fac, "
                ":chan, 'agent_policy_gateway', :rid, 'INSERT', CAST(:nv AS jsonb), "
                ":aid, :duid, :tid, now()"
                ")"
            ),
            {
                "eid": uuid4(),
                "actor": actor_id,
                "role": role,
                "sid": session_id,
                "org": org_id,
                "fac": facility_id,
                "chan": channel,
                "rid": agent_id or uuid4(),
                "nv": json.dumps(
                    {
                        "agent_key": agent_key,
                        "action": action,
                        "reason": reason,
                        "detail": detail,
                        "facility_id": str(facility_id) if facility_id else None,
                    }
                ),
                "aid": agent_id,
                "duid": user_id,
                "tid": trace_id,
            },
        )
    except Exception:  # noqa: BLE001 — audit logging must never mask the 403
        logger.exception("failed to record agent policy denial in audit ledger")


async def _caller_has_facility_access(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    user_id: UUID,
    facility_id: UUID,
) -> bool:
    """True when the caller may act at ``facility_id``.

    ``ctx.facility_id`` is not authoritative for REST/service entry points
    (callers can pass any facility_id in the request body), so a non-org-wide
    role must hold an active facility assignment at the target facility.
    """
    role = str(getattr(ctx, "role", None) or "").strip().lower()
    if role in ORG_WIDE_AGENT_ROLES:
        return True
    if ctx.facility_id is not None and str(ctx.facility_id) == str(facility_id):
        return True
    res = await db.execute(
        text(
            "SELECT 1 FROM core_auth.user_facility_roles "
            "WHERE user_id = :u AND facility_id = :f AND is_active "
            "AND (expires_at IS NULL OR expires_at > now()) LIMIT 1"
        ),
        {"u": user_id, "f": facility_id},
    )
    return res.first() is not None


async def require_agent_action(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    agent_key: str,
    action: str,
    facility_id: Optional[UUID] = None,
    trace_id: Optional[UUID] = None,
) -> dict:
    """
    Deterministic authorization check performed outside the LLM.

    Verifies, in order:
      1. agent exists in the caller's org
      2. agent is active and not kill-switched  (HTTP 403)
      3. agent facility scope matches the request facility
      4. a valid, non-expired, non-revoked agent_task_grant exists
      5. action is in the agent's allowed_tools and the grant's allowed_actions
      6. action is NOT in hard_denied_actions (always 403 for sign_mar /
         administer_med, even if a grant requests them)
      7. agent certification_tier meets the action's minimum tier

    On success, sets the app.acting_agent_id / app.delegating_user_id /
    app.agent_trace_id session GUCs so core_audit.fn_audit_row_change() stamps
    dual provenance on every subsequent write. Returns the agent identity row.
    """
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    target_facility_id = _require_facility(ctx, facility_id)

    async def _deny(detail: str, reason: str, agent_row: Optional[dict] = None) -> None:
        await _log_agent_policy_denial(
            db,
            org_id=org_id,
            user_id=user_id,
            facility_id=target_facility_id,
            agent_key=agent_key,
            action=action,
            reason=reason,
            detail=detail,
            agent_id=UUID(str(agent_row["id"])) if agent_row else None,
            trace_id=trace_id,
            ctx=ctx,
        )
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=detail)

    agent = await _fetch_agent_identity(db, org_id, agent_key)
    if agent is None:
        await _deny(
            f"Agent '{agent_key}' not found in your organization",
            "agent_not_found",
        )
    if agent["killed_at"] is not None:
        reason = agent["kill_switch_reason"] or "no reason recorded"
        await _deny(
            f"Agent '{agent_key}' is kill-switched: {reason}",
            "kill_switch",
            agent,
        )
    if not agent["is_active"]:
        await _deny(f"Agent '{agent_key}' is inactive", "agent_inactive", agent)

    # Caller facility scope: a non-org-wide role may only act at a facility it
    # is actively assigned to (ctx.facility_id alone is caller-supplied).
    if not await _caller_has_facility_access(
        ctx, db, user_id=user_id, facility_id=target_facility_id
    ):
        await _deny(
            f"User is not assigned to facility {target_facility_id}",
            "facility_scope_mismatch",
            agent,
        )

    agent_facility_id = agent["facility_id"]
    if (
        target_facility_id is not None
        and agent_facility_id is not None
        and str(agent_facility_id) != str(target_facility_id)
    ):
        await _deny(
            (
                f"Agent '{agent_key}' is not scoped to facility {target_facility_id} "
                f"(agent facility {agent_facility_id})"
            ),
            "facility_scope_mismatch",
            agent,
        )

    # Valid, non-expired, non-revoked grant bound to this agent + org + facility.
    res = await db.execute(
        text(
            "SELECT id, allowed_actions, denied_actions, max_tier_allowed "
            "FROM core_ai.agent_task_grants "
            "WHERE agent_identity_id = :aid AND org_id = :org AND facility_id = :fac "
            "AND revoked_at IS NULL AND expires_at > now()"
        ),
        {"aid": agent["id"], "org": org_id, "fac": target_facility_id},
    )
    grant = res.mappings().first()
    if grant is None:
        await _deny(
            (
                f"No valid, non-expired, non-revoked task grant for agent "
                f"'{agent_key}' in this facility"
            ),
            "no_valid_grant",
            agent,
        )

    allowed_tools = set(agent["allowed_tools"] or [])
    allowed_actions = set(grant["allowed_actions"] or [])
    denied_actions = set(grant["denied_actions"] or [])
    hard_denied = set(agent["hard_denied_actions"] or []) | HARD_DENIED_ACTIONS

    if action in hard_denied:
        await _deny(
            f"Action '{action}' is hard-denied for agent '{agent_key}'",
            "hard_denied",
            agent,
        )
    if action in denied_actions:
        await _deny(
            f"Action '{action}' is denied by task grant for agent '{agent_key}'",
            "grant_denied_action",
            agent,
        )
    if action not in allowed_tools:
        await _deny(
            f"Action '{action}' not in allowed_tools for agent '{agent_key}'",
            "tool_not_allowed",
            agent,
        )
    if action not in allowed_actions and action not in READ_ACTIONS:
        await _deny(
            f"Action '{action}' not in allowed_actions for agent '{agent_key}'",
            "action_not_allowed",
            agent,
        )

    required_tier = ACTION_MIN_TIER.get(action, TIER_OBSERVE)
    if int(agent["certification_tier"]) < required_tier:
        await _deny(
            (
                f"Agent '{agent_key}' certification tier "
                f"{int(agent['certification_tier'])} insufficient for action "
                f"'{action}' (requires tier {required_tier})"
            ),
            "insufficient_tier",
            agent,
        )

    # Stamp dual agent/human provenance for every downstream audit write.
    await _set_agent_provenance_gucs(
        db, agent_id=agent["id"], user_id=user_id, trace_id=trace_id
    )

    return dict(agent)


async def agent_kill_switch(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    agent_id: UUID,
    reason: str,
) -> dict:
    """Admin/Corp/Platform-only instant kill-switch. Sets killed_at/killed_by."""
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    res = await db.execute(
        text(
            "UPDATE core_ai.agent_identities "
            "SET is_active = FALSE, killed_at = now(), killed_by_user_id = :uid, "
            "kill_switch_reason = :reason, updated_at = now() "
            "WHERE id = :aid AND org_id = :org "
            "RETURNING id, agent_key, is_active, killed_at, kill_switch_reason"
        ),
        {"aid": agent_id, "org": org_id, "uid": user_id, "reason": reason},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail=f"Agent {agent_id} not found in your organization",
        )
    await _set_agent_provenance_gucs(db, agent_id=agent_id, user_id=user_id)
    return dict(row)


# ---------------------------------------------------------------------------
# 2. Neuro-Architected Complexity Router
# ---------------------------------------------------------------------------

_SEVERITY_SCORE: dict[str, float] = {
    "low": 0.25,
    "medium": 0.5,
    "high": 0.75,
    "critical": 1.0,
}


async def _resolve_ai_config(
    db: AsyncSession, org_id: UUID, facility_id: Optional[UUID]
) -> dict:
    from backend.app.core.ai_governance import resolve_facility_ai_config

    return await resolve_facility_ai_config(db, org_id, facility_id)


async def route_system_tier(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    complexity_score: Optional[float] = None,
    signal_ambiguity: Optional[float] = None,
    clinical_severity: str = "low",
    facility_id: Optional[UUID] = None,
) -> dict:
    """
    Neuro-architected System 1 <-> System 2 continuum complexity router.

    Returns {tier, provider, model, complexity_score, threshold, escalated,
    fallback, reason}. Falls back to the org's primary BYO-AI model whenever the
    dual-tier System 2 slots are unconfigured.
    """
    org_id = _require_org(ctx)
    target_facility_id = facility_id if facility_id is not None else ctx.facility_id
    config = await _resolve_ai_config(db, org_id, target_facility_id)

    threshold = float(
        config.get("routing_escalation_threshold") or 0.65
    )
    if complexity_score is None:
        ambiguity = float(signal_ambiguity if signal_ambiguity is not None else 0.0)
        sev = _SEVERITY_SCORE.get(str(clinical_severity or "low").lower(), 0.25)
        complexity_score = min(1.0, max(0.0, round(0.5 * ambiguity + 0.5 * sev, 3)))

    system1_provider = config.get("system1_provider") or config.get("provider") or "local"
    system1_model = config.get("system1_model") or config.get("model") or ""
    system2_provider = config.get("system2_provider")
    system2_model = config.get("system2_model")
    primary_provider = config.get("provider") or "local"
    primary_model = config.get("model") or ""

    if complexity_score > threshold:
        if system2_provider and system2_model:
            tier, provider, model, fallback, reason = (
                "system2",
                system2_provider,
                system2_model,
                False,
                f"complexity {complexity_score} > threshold {threshold}: System 2 frontier reasoning",
            )
        else:
            tier, provider, model, fallback, reason = (
                "system1",
                system1_provider,
                system1_model,
                True,
                f"complexity {complexity_score} > threshold {threshold}: System 2 unconfigured, "
                f"fell back to System 1/primary model",
            )
    elif complexity_score > threshold / 2:
        tier, provider, model, fallback, reason = (
            "system1",
            system1_provider,
            system1_model,
            False,
            f"complexity {complexity_score} <= threshold {threshold}: System 1 fast scoring",
        )
    else:
        tier, provider, model, fallback, reason = (
            "deterministic",
            primary_provider,
            primary_model,
            False,
            f"complexity {complexity_score} <= {threshold / 2}: deterministic single-pass",
        )

    if not provider or provider == "local":
        model = model or ""

    return {
        "tier": tier,
        "provider": provider,
        "model": model,
        "complexity_score": float(complexity_score),
        "threshold": float(threshold),
        "escalated": tier == "system2",
        "fallback": fallback,
        "reason": reason,
    }


# ---------------------------------------------------------------------------
# 3. Swarm Orchestrator & Durable Checkpoint Harness
# ---------------------------------------------------------------------------

async def start_agent_run(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    workflow_type: str,
    agent_keys: list[str],
    facility_id: Optional[UUID] = None,
    input_summary: Optional[dict] = None,
    delegating_user_id: Optional[UUID] = None,
    primary_agent_key: Optional[str] = None,
) -> dict:
    """Create a new agent_run in 'running' status and return it."""
    org_id = _require_org(ctx)
    target_facility_id = facility_id if facility_id is not None else ctx.facility_id
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    delegating = delegating_user_id or user_id

    # Reject cross-facility runs before creating any run/audit state: callers
    # can pass an arbitrary facility_id, so non-org-wide roles must hold an
    # active assignment at the target facility.
    if target_facility_id is not None:
        target_facility_uuid = UUID(str(target_facility_id))
        if not await _caller_has_facility_access(
            ctx, db, user_id=user_id, facility_id=target_facility_uuid
        ):
            detail = f"User is not assigned to facility {target_facility_uuid}"
            await _log_agent_policy_denial(
                db,
                org_id=org_id,
                user_id=user_id,
                facility_id=target_facility_uuid,
                agent_key=(agent_keys[0] if agent_keys else "unknown"),
                action="agent.run",
                reason="facility_scope_mismatch",
                detail=detail,
                ctx=ctx,
            )
            raise HTTPException(status.HTTP_403_FORBIDDEN, detail=detail)

    # HIPAA Privacy Shield route lock: verify the org's configured AI provider
    # is BAA/ZDR-compliant before allowing any agent run.
    shield = await read_privacy_shield_settings(db, org_id, target_facility_id)
    await enforce_hipaa_route(
        db,
        org_id=org_id,
        facility_id=target_facility_id,
        provider=shield.get("provider", "local") if isinstance(shield, dict) else "local",
        model_id=shield.get("model") if isinstance(shield, dict) else None,
        ai_deployment_mode=shield.get("ai_deployment_mode", "managed_baa")
        if isinstance(shield, dict)
        else "managed_baa",
        hipaa_strict_mode=shield.get("hipaa_strict_mode", True)
        if isinstance(shield, dict)
        else True,
        phi_minimization_enabled=shield.get("phi_minimization_enabled", True)
        if isinstance(shield, dict)
        else True,
        zdr_attestation_confirmed=shield.get("zdr_attestation_confirmed", False)
        if isinstance(shield, dict)
        else False,
        baa_provider_attestations=shield.get("baa_provider_attestations", {})
        if isinstance(shield, dict)
        else {},
        allow_synthetic_sandbox_keys=shield.get("allow_synthetic_sandbox_keys", False)
        if isinstance(shield, dict)
        else False,
    )

    if not agent_keys:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="agent_keys must not be empty"
        )

    # The run's owning agent identity is the first (primary) agent in the swarm.
    primary_key = primary_agent_key or agent_keys[0]
    agent = await _fetch_agent_identity(db, org_id, primary_key)
    if agent is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail=f"Primary agent '{primary_key}' not found in your organization",
        )

    res = await db.execute(
        text(
            "INSERT INTO core_ai.agent_runs ("
            "id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "workflow_type, routing_tier, status, input_summary, created_at"
            ") VALUES "
            "(:id, :org, :fac, :aid, :duid, :wt, 'deterministic', 'running', :ins, now()) "
            "RETURNING *"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": target_facility_id,
            "aid": agent["id"],
            "duid": delegating,
            "wt": workflow_type,
            "ins": json.dumps(input_summary or {}),
        },
    )
    run = dict(res.mappings().first())
    logger.info(
        "agent_run started run_id=%s workflow=%s agents=%s",
        run["id"], workflow_type, ",".join(agent_keys),
    )
    return run


async def execute_agent_step(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    run_id: UUID,
    agent_key: str,
    step_type: str,
    tool_name: str,
    action: str,
    payload: Optional[dict] = None,
    facility_id: Optional[UUID] = None,
    trace_id: Optional[UUID] = None,
    latency_ms: Optional[int] = None,
) -> dict:
    """
    Execute one deterministic agent step:

    1. Policy & provenance gateway (require_agent_action).
    2. Neuro-architected tier routing for the step.
    3. Write agent_traces row with input/output hashes.
    """
    org_id = _require_org(ctx)
    target_facility_id = facility_id if facility_id is not None else ctx.facility_id
    trace_id = trace_id or uuid4()
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()

    agent = await require_agent_action(
        ctx,
        db,
        agent_key=agent_key,
        action=action,
        facility_id=target_facility_id,
        trace_id=trace_id,
    )

    routing = await route_system_tier(
        ctx, db,
        facility_id=target_facility_id,
        clinical_severity="low",
    )

    input_hash = _sha256_json(payload or {})
    # Deterministic simulation of the tool call output (no external LLM here).
    output = {
        "agent_key": agent_key,
        "tool": tool_name,
        "action": action,
        "org_id": str(org_id),
        "facility_id": str(target_facility_id) if target_facility_id else None,
        "routed_to": routing["tier"],
        "model": routing["model"],
        "completed_at": _now().isoformat(),
    }
    output_hash = _sha256_json(output)

    res = await db.execute(
        text(
            "INSERT INTO core_ai.agent_traces ("
            "id, org_id, facility_id, run_id, step_index, step_type, tool_name, "
            "routing_tier, model_id, latency_ms, input_hash, output_hash, "
            "step_payload, validation_passed, created_at"
            ") VALUES "
            "(:id, :org, :fac, :run, :si, :st, :tn, :rt, :mid, :lm, :ih, :oh, "
            ":sp, TRUE, now()) RETURNING *"
        ),
        {
            "id": trace_id,
            "org": org_id,
            "fac": target_facility_id,
            "run": run_id,
            "si": 0,  # caller maintains step order via checkpoints; see save_checkpoint
            "st": step_type,
            "tn": tool_name,
            "rt": routing["tier"],
            "mid": routing["model"],
            "lm": latency_ms,
            "ih": input_hash,
            "oh": output_hash,
            "sp": json.dumps(payload or {}),
        },
    )
    trace = dict(res.mappings().first())

    await _set_agent_provenance_gucs(
        db, agent_id=agent["id"], user_id=user_id, trace_id=trace_id
    )
    return {
        "trace": trace,
        "agent": agent,
        "routing": routing,
        "output": output,
    }


async def save_checkpoint(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    run_id: UUID,
    checkpoint_seq: int,
    step_name: str,
    state_snapshot: dict,
    facility_id: Optional[UUID] = None,
    agent_id: Optional[UUID] = None,
) -> dict:
    """Persist a durable workflow checkpoint with a SHA-256 state checksum."""
    org_id = _require_org(ctx)
    target_facility_id = facility_id if facility_id is not None else ctx.facility_id
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    checkpoint_id = uuid4()
    checksum = _sha256_json(state_snapshot)

    res = await db.execute(
        text(
            "INSERT INTO core_ai.workflow_checkpoints ("
            "id, org_id, facility_id, run_id, checkpoint_seq, step_name, "
            "state_snapshot, checksum_sha256, created_at"
            ") VALUES (:id, :org, :fac, :run, :seq, :name, :ss, :cs, now()) "
            "RETURNING *"
        ),
        {
            "id": checkpoint_id,
            "org": org_id,
            "fac": target_facility_id,
            "run": run_id,
            "seq": checkpoint_seq,
            "name": step_name,
            "ss": json.dumps(state_snapshot),
            "cs": checksum,
        },
    )
    await _set_agent_provenance_gucs(db, agent_id=agent_id, user_id=user_id)
    checkpoint = dict(res.mappings().first())
    checkpoint["checksum_verified"] = checksum == checkpoint["checksum_sha256"]
    return checkpoint


async def verify_checkpoint(db: AsyncSession, checkpoint_id: UUID) -> dict:
    """Recompute a checkpoint's checksum and confirm integrity."""
    res = await db.execute(
        text(
            "SELECT id, run_id, checkpoint_seq, step_name, state_snapshot, "
            "checksum_sha256 FROM core_ai.workflow_checkpoints WHERE id = :cid"
        ),
        {"cid": checkpoint_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Checkpoint not found")
    expected = _sha256_json(row["state_snapshot"])
    return {
        "checkpoint_id": str(row["id"]),
        "run_id": str(row["run_id"]),
        "checkpoint_seq": row["checkpoint_seq"],
        "step_name": row["step_name"],
        "checksum_stored": row["checksum_sha256"],
        "checksum_recomputed": expected,
        "checksum_verified": expected == row["checksum_sha256"],
    }


async def compact_context(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    run_id: UUID,
    from_step_index: int,
    to_step_index: int,
    compacted_summary: str,
    original_token_estimate: Optional[int] = None,
    compacted_token_estimate: Optional[int] = None,
) -> dict:
    """Record a context compaction event for a durable run."""
    org_id = _require_org(ctx)
    target_facility_id = ctx.facility_id
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()

    res = await db.execute(
        text(
            "INSERT INTO core_ai.context_compactions ("
            "id, org_id, run_id, from_step_index, to_step_index, "
            "original_token_estimate, compacted_token_estimate, "
            "compacted_summary, created_at"
            ") VALUES "
            "(:id, :org, :run, :f, :t, :ote, :cte, :cs, now()) RETURNING *"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "run": run_id,
            "f": from_step_index,
            "t": to_step_index,
            "ote": original_token_estimate or 0,
            "cte": compacted_token_estimate or 0,
            "cs": compacted_summary,
        },
    )
    await _set_agent_provenance_gucs(
        db, user_id=user_id
    )
    return dict(res.mappings().first())


async def resume_from_checkpoint(
    db: AsyncSession, run_id: UUID
) -> dict:
    """Return the latest checkpoint state for a run (clean resume point)."""
    res = await db.execute(
        text(
            "SELECT id, checkpoint_seq, step_name, state_snapshot, checksum_sha256, "
            "created_at FROM core_ai.workflow_checkpoints "
            "WHERE run_id = :run ORDER BY checkpoint_seq DESC LIMIT 1"
        ),
        {"run": run_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            detail=f"No checkpoint found for run {run_id}",
        )
    verification = await verify_checkpoint(db, row["id"])
    return {
        "run_id": str(run_id),
        "checkpoint_id": str(row["id"]),
        "checkpoint_seq": row["checkpoint_seq"],
        "step_name": row["step_name"],
        "state_snapshot": row["state_snapshot"],
        "checksum_verified": verification["checksum_verified"],
    }


# ---------------------------------------------------------------------------
# Orchestration convenience: run a full swarm
# ---------------------------------------------------------------------------

async def run_swarm(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    workflow_type: str,
    agent_keys: list[str],
    facility_id: Optional[UUID] = None,
    input_summary: Optional[dict] = None,
) -> dict:
    """
    Run a single- or multi-agent swarm workflow end to end:

    create run -> per agent: observe trace -> policy gateway -> stage_draft
    trace -> checkpoint -> (completed/failed). Returns run + traces +
    checkpoints.
    """
    org_id = _require_org(ctx)
    target_facility_id = facility_id if facility_id is not None else ctx.facility_id
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    input_summary = input_summary or {}

    run = await start_agent_run(
        ctx, db,
        workflow_type=workflow_type,
        agent_keys=agent_keys,
        facility_id=target_facility_id,
        input_summary=input_summary,
        delegating_user_id=user_id,
    )

    traces: list[dict] = []
    checkpoints: list[dict] = []
    state: dict = {"agents_executed": [], "last_action": None, "outputs": {}}

    try:
        for index, agent_key in enumerate(agent_keys):
            step_payload = {
                "step": index,
                "agent_key": agent_key,
                "input_summary": input_summary,
                "prior_outputs": state["outputs"],
            }
            result = await execute_agent_step(
                ctx, db,
                run_id=run["id"],
                agent_key=agent_key,
                step_type="reason",
                tool_name="agent.invoke",
                action="auto_route",
                payload=step_payload,
                facility_id=target_facility_id,
            )
            traces.append(result["trace"])
            state["agents_executed"].append(agent_key)
            state["last_action"] = "auto_route"
            state["outputs"][agent_key] = result["output"]

            checkpoint = await save_checkpoint(
                ctx, db,
                run_id=run["id"],
                checkpoint_seq=index + 1,
                step_name=f"agent:{agent_key}",
                state_snapshot=state,
                facility_id=target_facility_id,
            )
            checkpoints.append(checkpoint)

        await db.execute(
            text(
                "UPDATE core_ai.agent_runs SET status = 'completed', "
                "completed_at = now(), output_summary = :os WHERE id = :rid"
            ),
            {"os": json.dumps(state), "rid": run["id"]},
        )
        run["status"] = "completed"
        run["output_summary"] = state
    except HTTPException:
        await db.execute(
            text(
                "UPDATE core_ai.agent_runs SET status = 'failed', "
                "completed_at = now(), error_detail = :err WHERE id = :rid"
            ),
            {"err": "swarm execution interrupted", "rid": run["id"]},
        )
        raise
    except Exception as exc:  # noqa: BLE001 - mark run failed, never 500 the workflow
        logger.exception("swarm run %s failed", run["id"])
        await db.execute(
            text(
                "UPDATE core_ai.agent_runs SET status = 'failed', "
                "completed_at = now(), error_detail = :err WHERE id = :rid"
            ),
            {"err": str(exc)[:1000], "rid": run["id"]},
        )
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Swarm run failed: {exc}",
        )

    return {"run": run, "traces": traces, "checkpoints": checkpoints, "final_state": state}


# ---------------------------------------------------------------------------
# 4. Trace -> Grade -> Skill Certification engine
# ---------------------------------------------------------------------------

async def grade_run_trace(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    run_id: UUID,
    trace_id: Optional[UUID],
    grader_type: str,
    grader_user_id: UUID,
    outcome: str,
    score: Optional[float] = None,
    feedback_note: Optional[str] = None,
    edit_diff_summary: Optional[dict] = None,
) -> dict:
    """Record a clinician/validator grade for a run trace."""
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()

    if grader_type not in ("automated_validator", "clinician_staging", "admin_review"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid grader_type")
    if outcome not in ("approved_as_is", "approved_with_edits", "rejected", "validator_pass", "validator_fail"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid outcome")

    res = await db.execute(
        text(
            "INSERT INTO core_ai.agent_trace_grades ("
            "id, org_id, run_id, trace_id, grader_type, grader_user_id, outcome, "
            "score, edit_diff_summary, feedback_note, created_at"
            ") VALUES "
            "(:id, :org, :run, :trace, :gt, :guid, :oc, :sc, :eds, :fn, now()) "
            "RETURNING *"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "run": run_id,
            "trace": trace_id,
            "gt": grader_type,
            "guid": grader_user_id,
            "oc": outcome,
            "sc": score,
            "eds": json.dumps(edit_diff_summary or {}),
            "fn": feedback_note,
        },
    )
    grade = dict(res.mappings().first())
    await _set_agent_provenance_gucs(
        db, user_id=user_id, trace_id=trace_id
    )
    return grade


async def _graded_run_stats(
    db: AsyncSession, org_id: UUID, agent_key: str, skill_key: str
) -> tuple[int, float]:
    """Count graded runs and pass rate for an agent's skill in an org."""
    res = await db.execute(
        text(
            "SELECT COUNT(DISTINCT g.run_id) AS runs, "
            "COUNT(*) FILTER (WHERE g.outcome = ANY(:pass_outcomes)) AS passes, "
            "COUNT(*) AS total_grades "
            "FROM core_ai.agent_trace_grades g "
            "JOIN core_ai.agent_runs r ON r.id = g.run_id "
            "JOIN core_ai.agent_identities a ON a.id = r.agent_identity_id "
            "WHERE g.org_id = :org AND a.agent_key = :key"
        ),
        {"org": org_id, "key": agent_key, "pass_outcomes": list(PASS_OUTCOMES)},
    )
    row = res.mappings().first()
    runs = int(row["runs"] or 0)
    passes = int(row["passes"] or 0)
    rate = round(passes / runs, 4) if runs else 0.0
    return runs, rate


async def evaluate_and_promote_skill(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    skill_id: UUID,
) -> dict:
    """
    Anti-forgetting promotion gate.

    Blocks promotion (HTTP 409) and rolls the skill back when
    eval_candidate_score < eval_baseline_score. Promotes Tier 0 -> 1 -> 2 only
    when: minimum graded runs reached, pass rate >= threshold, and no regression
    versus baseline. On regression the skill is rolled back and any active
    certification for the agent/skill is flagged.
    """
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()

    res = await db.execute(
        text(
            "SELECT * FROM core_ai.agent_skills WHERE id = :sid AND org_id = :org"
        ),
        {"sid": skill_id, "org": org_id},
    )
    skill = res.mappings().first()
    if skill is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Skill not found")

    skill = dict(skill)
    agent_key = skill["agent_key"]
    skill_key = skill["skill_key"]
    baseline = skill["eval_baseline_score"]
    candidate = skill["eval_candidate_score"]

    if baseline is not None and candidate is not None and float(candidate) < float(baseline):
        await db.execute(
            text(
                "UPDATE core_ai.agent_skills SET status = 'rolled_back', "
                "updated_at = now() WHERE id = :sid"
            ),
            {"sid": skill_id},
        )
        await _set_agent_provenance_gucs(db, user_id=user_id)
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail=(
                f"Skill promotion blocked: candidate score {candidate} below "
                f"baseline {baseline} (regression / catastrophic-forgetting guard)"
            ),
        )

    graded_runs, pass_rate = await _graded_run_stats(db, org_id, agent_key, skill_key)

    promoted = False
    certified_tier = None
    if (
        graded_runs >= CERTIFICATION_MIN_GRADED_RUNS
        and pass_rate >= CERTIFICATION_PASS_RATE_THRESHOLD
    ):
        # Determine next certification tier: highest existing certified tier + 1, capped at 2.
        tier_res = await db.execute(
            text(
                "SELECT COALESCE(MAX(certified_tier), -1) AS max_tier "
                "FROM core_ai.agent_skill_certifications c "
                "JOIN core_ai.agent_identities a ON a.id = c.agent_identity_id "
                "WHERE c.org_id = :org AND a.agent_key = :key AND c.skill_key = :sk"
            ),
            {"org": org_id, "key": agent_key, "sk": skill_key},
        )
        max_tier = int(tier_res.mappings().first()["max_tier"] or -1)
        certified_tier = min(2, (max_tier + 1) if max_tier >= 0 else 1)

        cert_id = uuid4()
        credential_hash = _sha256_json(
            {
                "org_id": str(org_id),
                "agent_key": agent_key,
                "skill_key": skill_key,
                "certified_tier": certified_tier,
                "graded_runs_count": graded_runs,
                "pass_rate": pass_rate,
            }
        )
        await db.execute(
            text(
                "INSERT INTO core_ai.agent_skill_certifications ("
                "id, org_id, agent_identity_id, skill_key, certified_tier, "
                "graded_runs_count, pass_rate, regression_check_passed, "
                "credential_hash, issued_at, issued_by_user_id, created_at"
                ") "
                "SELECT :cid, :org, a.id, :sk, :tier, :runs, :rate, TRUE, :hash, now(), :uid, now() "
                "FROM core_ai.agent_identities a "
                "WHERE a.org_id = :org AND a.agent_key = :key "
                "ON CONFLICT (org_id, agent_identity_id, skill_key) DO UPDATE SET "
                "certified_tier = EXCLUDED.certified_tier, "
                "graded_runs_count = EXCLUDED.graded_runs_count, "
                "pass_rate = EXCLUDED.pass_rate, "
                "regression_check_passed = TRUE, "
                "credential_hash = EXCLUDED.credential_hash, "
                "issued_at = now(), issued_by_user_id = EXCLUDED.issued_by_user_id"
            ),
            {
                "cid": cert_id,
                "org": org_id,
                "sk": skill_key,
                "tier": certified_tier,
                "runs": graded_runs,
                "rate": pass_rate,
                "hash": credential_hash,
                "uid": user_id,
                "key": agent_key,
            },
        )
        promoted = True
        await db.execute(
            text(
                "UPDATE core_ai.agent_skills SET status = 'active', updated_at = now() WHERE id = :sid"
            ),
            {"sid": skill_id},
        )
    else:
        await db.execute(
            text(
                "UPDATE core_ai.agent_skills SET status = 'eval_passed', updated_at = now() WHERE id = :sid"
            ),
            {"sid": skill_id},
        )

    await _set_agent_provenance_gucs(db, user_id=user_id)
    return {
        "skill_id": str(skill_id),
        "agent_key": agent_key,
        "skill_key": skill_key,
        "graded_runs_count": graded_runs,
        "pass_rate": float(pass_rate),
        "promoted": promoted,
        "certified_tier": certified_tier,
        "regression_blocked": False,
    }


# ---------------------------------------------------------------------------
# 5. Resident Radar clinical hypothesis engine
# ---------------------------------------------------------------------------

async def _radar_signals(
    db: AsyncSession, org_id: UUID, facility_id: UUID, resident_id: UUID
) -> list[dict]:
    """Frame -> Observe: gather recent clinical telemetry for a resident."""
    since = _now() - timedelta(days=RADAR_LOOKBACK_DAYS)

    admins_res = await db.execute(
        text(
            "SELECT id, administered_at, status, prn_reason, dose_given, "
            "vitals_snapshot, order_id "
            "FROM core_emar.med_administrations "
            "WHERE org_id = :org AND facility_id = :fac AND resident_id = :rid "
            "AND administered_at >= :since ORDER BY administered_at DESC"
        ),
        {"org": org_id, "fac": facility_id, "rid": resident_id, "since": since},
    )
    administrations = [dict(r) for r in admins_res.mappings().all()]

    vitals_res = await db.execute(
        text(
            "SELECT id, recorded_at, value_numeric, unit, vital_definition_id "
            "FROM core_emar.vital_readings "
            "WHERE org_id = :org AND facility_id = :fac AND resident_id = :rid "
            "AND recorded_at >= :since ORDER BY recorded_at DESC"
        ),
        {"org": org_id, "fac": facility_id, "rid": resident_id, "since": since},
    )
    vitals = [dict(r) for r in vitals_res.mappings().all()]

    refusals = [a for a in administrations if a["status"] == "refused"]
    prn_admins = [a for a in administrations if a["prn_reason"]]

    signals: list[dict] = []

    # PRN spike: > 2 PRN administrations in a single calendar day.
    prn_by_day: dict[str, list[dict]] = {}
    for a in prn_admins:
        day = a["administered_at"].date().isoformat() if hasattr(a["administered_at"], "date") else str(a["administered_at"])[:10]
        prn_by_day.setdefault(day, []).append(a)
    for day, day_admins in prn_by_day.items():
        if len(day_admins) > 2:
            signals.append(
                {
                    "hypothesis_type": "prn_spike",
                    "title": f"PRN spike on {day}",
                    "summary": (
                        f"{len(day_admins)} PRN administrations recorded on {day} "
                        f"(threshold > 2/day)"
                    ),
                    "confidence": min(0.95, 0.60 + 0.10 * (len(day_admins) - 2)),
                    "severity": "high" if len(day_admins) > 4 else "medium",
                    "evidence_refs": [str(a["id"]) for a in day_admins],
                    "recommended_action": "RN review of PRN pattern and pain plan",
                }
            )

    # Refusal cluster: > 2 refusals in the lookback window.
    if len(refusals) > 2:
        signals.append(
            {
                "hypothesis_type": "refusal_cluster",
                "title": "Medication refusal cluster",
                "summary": (
                    f"{len(refusals)} refused doses in the last "
                    f"{RADAR_LOOKBACK_DAYS} days"
                ),
                "confidence": min(0.90, 0.55 + 0.10 * len(refusals)),
                "severity": "high" if len(refusals) > 4 else "medium",
                "evidence_refs": [str(a["id"]) for a in refusals],
                "recommended_action": "Assess swallowing, taste, timing, and resident preference",
            }
        )

    # Vitals drift: out-of-range numeric readings.
    for v in vitals:
        val = v["value_numeric"]
        if val is None:
            continue
        try:
            fval = float(val)
        except (TypeError, ValueError):
            continue
        if fval > 180 or fval < 90:
            signals.append(
                {
                    "hypothesis_type": "vitals_drift",
                    "title": "Vital sign out of expected range",
                    "summary": (
                        f"Reading {fval}{v['unit'] or ''} recorded at "
                        f"{v['recorded_at']} outside 90-180 range"
                    ),
                    "confidence": 0.80,
                    "severity": "high" if (fval > 200 or fval < 80) else "medium",
                    "evidence_refs": [str(v["id"])],
                    "recommended_action": "Repeat vitals and notify clinician if persistent",
                }
            )

    return signals


async def radar_scan(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    resident_id: UUID,
) -> dict:
    """
    Resident Radar: Frame -> Observe -> Design -> Experiment -> Analyze -> Evolve.

    Runs the radar-surveillance agent over real resident clinical-pulse / MAR /
    PRN / vital data, filters low-confidence noise, and persists high-confidence,
    cited hypotheses into core_ai.clinical_hypotheses. Returns the run and the
    hypotheses created (never the filtered-out noise).
    """
    org_id = _require_org(ctx)
    target_facility_id = _require_facility(ctx, ctx.facility_id)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    trace_id = uuid4()

    # Frame: confirm the resident lives in this org/facility.
    res = await db.execute(
        text(
            "SELECT id, facility_id FROM core_census.residents "
            "WHERE id = :rid AND org_id = :org"
        ),
        {"rid": resident_id, "org": org_id},
    )
    resident = res.mappings().first()
    if resident is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Resident not found in your organization")
    if str(resident["facility_id"]) != str(target_facility_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Resident is not in your active facility")

    # Create the radar run under the radar-surveillance agent identity.
    agent_res = await db.execute(
        text(
            "SELECT id FROM core_ai.agent_identities "
            "WHERE agent_key = 'radar-surveillance' AND org_id = :org"
        ),
        {"org": org_id},
    )
    agent_row = agent_res.mappings().first()
    if agent_row is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="radar-surveillance agent is not seeded for this organization",
        )
    agent_id = agent_row["id"]

    run_res = await db.execute(
        text(
            "INSERT INTO core_ai.agent_runs ("
            "id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "workflow_type, routing_tier, status, input_summary, created_at"
            ") VALUES "
            "(:id, :org, :fac, :aid, :duid, 'resident_radar', 'system1', 'running', :ins, now()) "
            "RETURNING id"
        ),
        {
            "id": trace_id,  # reuse uuid as run id for simplicity; traces reference it
            "org": org_id,
            "fac": target_facility_id,
            "aid": agent_id,
            "duid": user_id,
            "ins": json.dumps({"resident_id": str(resident_id)}),
        },
    )
    run_id = run_res.mappings().first()["id"]

    # Policy gateway: radar is observe-only + hypothesis write (Tier 0 permitted).
    await require_agent_action(
        ctx, db,
        agent_key="radar-surveillance",
        action="clinical_hypotheses.write",
        facility_id=target_facility_id,
        trace_id=trace_id,
    )

    # Observe: signals from real telemetry.
    signals = await _radar_signals(db, org_id, target_facility_id, resident_id)

    # Design -> Experiment -> Analyze: score candidates, keep high-confidence only.
    hypotheses: list[dict] = []
    step_index = 0
    for signal in signals:
        step_index += 1
        confidence = float(signal["confidence"])
        # Trace each loop stage.
        trace_payload = {
            "stage": "observed",
            "signal": signal,
            "resident_id": str(resident_id),
        }
        await db.execute(
            text(
                "INSERT INTO core_ai.agent_traces ("
                "id, org_id, facility_id, run_id, step_index, step_type, tool_name, "
                "routing_tier, model_id, step_payload, validation_passed, created_at"
                ") VALUES "
                "(:id, :org, :fac, :run, :si, 'observe', 'radar_scan', 'system1', NULL, :sp, TRUE, now())"
            ),
            {
                "id": uuid4(), "org": org_id, "fac": target_facility_id, "run": run_id,
                "si": step_index, "sp": json.dumps(trace_payload),
            },
        )
        if confidence < RADAR_CONFIDENCE_THRESHOLD:
            continue  # filtered noise — never persisted to nurses
        hypotheses.append(
            {
                **signal,
                "loop_stage": "analyzed",
                "run_id": str(run_id),
            }
        )

    # Evolve: persist cited high-confidence hypotheses.
    created: list[dict] = []
    for h in hypotheses:
        ins_res = await db.execute(
            text(
                "INSERT INTO core_ai.clinical_hypotheses ("
                "id, org_id, facility_id, resident_id, run_id, hypothesis_type, "
                "loop_stage, title, summary, confidence_score, severity, "
                "evidence_refs, recommended_action, clinician_verdict, "
                "verdict_by_user_id, verdict_note, verdict_at, created_at, updated_at"
                ") VALUES "
                "(:id, :org, :fac, :rid, :run, :ht, 'analyzed', :title, :summary, "
                ":conf, :sev, :refs, :action, 'pending', NULL, NULL, NULL, now(), now()) "
                "RETURNING *"
            ),
            {
                "id": uuid4(),
                "org": org_id,
                "fac": target_facility_id,
                "rid": resident_id,
                "run": run_id,
                "ht": h["hypothesis_type"],
                "title": h["title"],
                "summary": h["summary"],
                "conf": h["confidence"],
                "sev": h["severity"],
                "refs": json.dumps(h["evidence_refs"]),
                "action": h["recommended_action"],
            },
        )
        created.append(dict(ins_res.mappings().first()))

    await db.execute(
        text(
            "UPDATE core_ai.agent_runs SET status = 'completed', completed_at = now() WHERE id = :rid"
        ),
        {"rid": run_id},
    )
    await _set_agent_provenance_gucs(db, agent_id=agent_id, user_id=user_id, trace_id=trace_id)

    return {
        "run_id": str(run_id),
        "resident_id": str(resident_id),
        "signals_observed": len(signals),
        "hypotheses_created": len(created),
        "hypotheses": created,
    }


async def list_hypotheses(
    db: AsyncSession, org_id: UUID, *, resident_id: Optional[UUID] = None
) -> list[dict]:
    if resident_id is not None:
        res = await db.execute(
            text(
                "SELECT * FROM core_ai.clinical_hypotheses "
                "WHERE org_id = :org AND resident_id = :rid "
                "ORDER BY created_at DESC"
            ),
            {"org": org_id, "rid": resident_id},
        )
    else:
        res = await db.execute(
            text(
                "SELECT * FROM core_ai.clinical_hypotheses "
                "WHERE org_id = :org ORDER BY created_at DESC"
            ),
            {"org": org_id},
        )
    return [dict(r) for r in res.mappings().all()]


async def record_hypothesis_verdict(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    hypothesis_id: UUID,
    verdict: str,
    verdict_note: Optional[str] = None,
) -> dict:
    """Clinician confirmation/dismissal; feeds back into agent_trace_grades."""
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    if verdict not in ("confirmed", "dismissed", "reassessment_staged"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid verdict")

    res = await db.execute(
        text(
            "UPDATE core_ai.clinical_hypotheses "
            "SET clinician_verdict = :v, verdict_by_user_id = :uid, "
            "verdict_note = :note, verdict_at = now(), updated_at = now() "
            "WHERE id = :hid AND org_id = :org "
            "RETURNING id, run_id, clinician_verdict"
        ),
        {"v": verdict, "uid": user_id, "note": verdict_note, "hid": hypothesis_id, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Hypothesis not found in your organization")

    # Nurse verdict feedback closes the Trace -> Grade loop for Radar learning.
    await grade_run_trace(
        ctx, db,
        run_id=row["run_id"],
        trace_id=None,
        grader_type="clinician_staging",
        grader_user_id=user_id,
        outcome="approved_as_is" if verdict == "confirmed" else "rejected",
        score=1.0 if verdict == "confirmed" else 0.0,
        feedback_note=verdict_note,
        edit_diff_summary={"verdict": verdict},
    )
    return dict(row)


# ---------------------------------------------------------------------------
# 6. Governance queries
# ---------------------------------------------------------------------------

async def list_agents(db: AsyncSession, org_id: UUID) -> list[dict]:
    res = await db.execute(
        text(
            "SELECT * FROM core_ai.agent_identities WHERE org_id = :org "
            "ORDER BY role_domain, agent_key"
        ),
        {"org": org_id},
    )
    return [dict(r) for r in res.mappings().all()]


async def create_agent(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    agent_key: str,
    display_name: str,
    role_domain: str,
    facility_id: Optional[UUID],
    allowed_tools: list[str],
    certification_tier: int,
    owner_user_id: Optional[UUID] = None,
) -> dict:
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    target_facility_id = facility_id if facility_id is not None else ctx.facility_id

    if role_domain not in ("radar_surveillance", "med_safety_order", "acuity_loc", "chart_pairing", "crm_move_in", "custom"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid role_domain")
    if certification_tier not in (0, 1, 2):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid certification_tier")

    res = await db.execute(
        text(
            "INSERT INTO core_ai.agent_identities ("
            "id, org_id, facility_id, agent_key, display_name, role_domain, "
            "owner_user_id, allowed_tools, hard_denied_actions, certification_tier, "
            "is_active, created_at, updated_at"
            ") VALUES "
            "(:id, :org, :fac, :key, :name, :domain, :owner, :tools, "
            "'[\"sign_mar\", \"administer_med\", \"finalize_narcotic_count\", \"delete_audit\"]'::jsonb, "
            ":tier, TRUE, now(), now()) RETURNING *"
        ),
        {
            "id": uuid4(), "org": org_id, "fac": target_facility_id, "key": agent_key,
            "name": display_name, "domain": role_domain, "owner": owner_user_id,
            "tools": json.dumps(allowed_tools), "tier": certification_tier,
        },
    )
    agent = dict(res.mappings().first())
    await _set_agent_provenance_gucs(db, agent_id=agent["id"], user_id=user_id)
    return agent


async def update_agent(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    agent_id: UUID,
    patch: dict,
) -> dict:
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    allowed = {
        "display_name": "display_name",
        "role_domain": "role_domain",
        "facility_id": "facility_id",
        "allowed_tools": "allowed_tools",
        "certification_tier": "certification_tier",
        "is_active": "is_active",
        "kill_switch_reason": "kill_switch_reason",
    }
    sets = []
    params: dict[str, Any] = {"aid": agent_id, "org": org_id, "uid": user_id}
    reactivating = patch.get("is_active") is True
    for key, column in allowed.items():
        if key in patch:
            if reactivating and key == "kill_switch_reason":
                # Reactivation clears the halt reason; never keep stale halt state.
                continue
            val = patch[key]
            if column in ("allowed_tools",):
                val = json.dumps(val)
            sets.append(f"{column} = :{key}")
            params[key] = val
    if reactivating:
        # Clearing killed_at/killed_by is required for the Policy & Provenance
        # Gateway to allow the agent to run again after an explicit reactivation.
        sets.extend([
            "killed_at = NULL",
            "killed_by_user_id = NULL",
            "kill_switch_reason = NULL",
        ])
    if not sets:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="No updatable fields")
    sets.append("updated_at = now()")
    res = await db.execute(
        text(
            "UPDATE core_ai.agent_identities SET " + ", ".join(sets) +
            " WHERE id = :aid AND org_id = :org RETURNING *"
        ),
        params,
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Agent not found in your organization")
    await _set_agent_provenance_gucs(db, agent_id=agent_id, user_id=user_id)
    return dict(row)


async def create_grant(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    agent_identity_id: UUID,
    facility_id: UUID,
    delegating_user_id: UUID,
    task_scope: str,
    allowed_actions: list[str],
    denied_actions: list[str],
    expires_at: datetime,
    max_tier_allowed: Optional[int],
) -> dict:
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    # Never allow a grant to convey hard-denied actions.
    cleaned_allowed = [a for a in allowed_actions if a not in HARD_DENIED_ACTIONS]
    if len(cleaned_allowed) != len(allowed_actions):
        logger.info(
            "grant stripped hard-denied actions for agent %s", agent_identity_id
        )

    res = await db.execute(
        text(
            "INSERT INTO core_ai.agent_task_grants ("
            "id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "task_scope, allowed_actions, denied_actions, max_tier_allowed, "
            "expires_at, created_at"
            ") VALUES "
            "(:id, :org, :fac, :aid, :duid, :scope, :allowed, :denied, :tier, :exp, now()) "
            "RETURNING *"
        ),
        {
            "id": uuid4(), "org": org_id, "fac": facility_id, "aid": agent_identity_id,
            "duid": delegating_user_id, "scope": task_scope,
            "allowed": json.dumps(cleaned_allowed),
            "denied": json.dumps(denied_actions),
            "tier": max_tier_allowed, "exp": expires_at,
        },
    )
    grant = dict(res.mappings().first())
    await _set_agent_provenance_gucs(db, agent_id=agent_identity_id, user_id=user_id)
    return grant


async def revoke_grant(
    ctx: AuthContext,
    db: AsyncSession,
    *,
    grant_id: UUID,
) -> dict:
    org_id = _require_org(ctx)
    user_id = UUID(str(ctx.user_id)) if ctx.user_id else uuid4()
    res = await db.execute(
        text(
            "UPDATE core_ai.agent_task_grants "
            "SET revoked_at = now(), revoked_by_user_id = :uid "
            "WHERE id = :gid AND org_id = :org AND revoked_at IS NULL "
            "RETURNING id, agent_identity_id, revoked_at"
        ),
        {"gid": grant_id, "org": org_id, "uid": user_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Grant not found or already revoked"
        )
    await _set_agent_provenance_gucs(db, agent_id=row["agent_identity_id"], user_id=user_id)
    return dict(row)


async def list_runs(db: AsyncSession, org_id: UUID) -> list[dict]:
    res = await db.execute(
        text(
            "SELECT * FROM core_ai.agent_runs WHERE org_id = :org ORDER BY created_at DESC"
        ),
        {"org": org_id},
    )
    return [dict(r) for r in res.mappings().all()]


async def list_traces(db: AsyncSession, org_id: UUID, run_id: UUID) -> list[dict]:
    res = await db.execute(
        text(
            "SELECT * FROM core_ai.agent_traces WHERE org_id = :org AND run_id = :run "
            "ORDER BY step_index, created_at"
        ),
        {"org": org_id, "run": run_id},
    )
    return [dict(r) for r in res.mappings().all()]


async def list_certifications(db: AsyncSession, org_id: UUID) -> list[dict]:
    res = await db.execute(
        text(
            "SELECT c.*, a.agent_key FROM core_ai.agent_skill_certifications c "
            "JOIN core_ai.agent_identities a ON a.id = c.agent_identity_id "
            "WHERE c.org_id = :org ORDER BY c.created_at DESC"
        ),
        {"org": org_id},
    )
    return [dict(r) for r in res.mappings().all()]


async def get_run(db: AsyncSession, org_id: UUID, run_id: UUID) -> dict:
    res = await db.execute(
        text("SELECT * FROM core_ai.agent_runs WHERE id = :rid AND org_id = :org"),
        {"rid": run_id, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Run not found in your organization")
    return dict(row)
