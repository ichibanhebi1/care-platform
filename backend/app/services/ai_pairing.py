# backend/app/services/ai_pairing.py
# Symphony (care-platform) - Shared-Canvas AI Pairing service layer (Pillar 8)
#
# Humans and the Lyric `chart-pairing` agent co-edit inside the exact same live
# record. Sessions are optimistic-concurrency controlled (versioned canvas), the
# agent proposes into pending_agent_diff WITHOUT silently overwriting
# human-edited fields, every review emits an agent_trace_grades row feeding the
# 045 Continual Learning loop, and commits land in core_ai.staging_queue with
# dual provenance (acting_agent_id + delegating_user_id) — never directly into
# live clinical tables.
#
# All authorization runs through 045's Policy & Provenance Gateway
# (require_agent_action / agentic_core) and the System 1/2 router
# (route_system_tier), producing a real agent_run + agent_trace per handoff.

from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timezone, timedelta
from types import SimpleNamespace
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.services.agentic_core import (
    _set_agent_provenance_gucs,
    execute_agent_step,
    route_system_tier,
    start_agent_run,
)

from backend.app.services.phi_shield import (
    enforce_hipaa_route,
    minimize_phi_payload,
    read_privacy_shield_settings,
)

logger = logging.getLogger("ai_pairing")

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

PAIRING_AGENT_KEY = "chart-pairing"

ENTITY_TYPES = frozenset(
    {"manual_order", "resident_chart", "assessment", "care_plan", "crm_move_in"}
)
CLINICAL_ENTITY_TYPES = frozenset(
    {"manual_order", "resident_chart", "assessment", "care_plan"}
)

SESSION_STATUSES = frozenset(
    {
        "active",
        "human_editing",
        "agent_drafting",
        "awaiting_human_review",
        "committed",
        "abandoned",
    }
)
ACTIVE_TURNS = frozenset({"human", "agent"})

REVIEW_STATUSES = frozenset({"accept", "reject", "edit"})
GRADE_OUTCOMES = frozenset({"approved_as_is", "approved_with_edits", "rejected"})

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value is not None else None


def _uuid_str(value: Optional[UUID]) -> str:
    return str(value) if value is not None else ""


def _sha256_json(payload: Any) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    import hashlib

    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def _set_pairing_gucs(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    user_id: UUID,
    agent_id: Optional[UUID] = None,
    trace_id: Optional[UUID] = None,
) -> None:
    """Set transaction-scoped RLS + dual-provenance audit GUCs."""
    pairs = [
        ("app.tenant_id", _uuid_str(org_id)),
        ("app.org_id", _uuid_str(org_id)),
        ("app.facility_id", _uuid_str(facility_id)),
        ("app.actor_id", _uuid_str(user_id)),
        ("app.actor_role", "pairing_client"),
        ("app.session_id", _uuid_str(uuid4())),
        ("app.source_channel", "pairing"),
        ("app.acting_agent_id", _uuid_str(agent_id)),
        ("app.delegating_user_id", _uuid_str(user_id)),
        ("app.agent_trace_id", _uuid_str(trace_id)),
    ]
    sql = "SELECT " + ", ".join(
        f"set_config('{k}', '{v.replace(chr(39), chr(39) + chr(39))}', true)"
        for k, v in pairs
    )
    await db.execute(text(sql))
    await _set_agent_provenance_gucs(
        db, agent_id=agent_id, user_id=user_id, trace_id=trace_id
    )


def _pairing_ctx(org_id: UUID, user_id: UUID, facility_id: Optional[UUID]) -> SimpleNamespace:
    return SimpleNamespace(
        org_id=str(org_id),
        user_id=str(user_id),
        facility_id=str(facility_id) if facility_id else None,
    )


# ---------------------------------------------------------------------------
# Session lifecycle
# ---------------------------------------------------------------------------


async def resolve_pairing_agent(
    db: AsyncSession, org_id: UUID
) -> UUID:
    """Resolve the org's chart-pairing agent identity (seeded by Migration 045)."""
    res = await db.execute(
        text(
            "SELECT id FROM core_ai.agent_identities "
            "WHERE agent_key = :key AND org_id = :org AND is_active = TRUE "
            "ORDER BY created_at DESC LIMIT 1"
        ),
        {"key": PAIRING_AGENT_KEY, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail=f"'{PAIRING_AGENT_KEY}' agent is not seeded for this organization",
        )
    return UUID(str(row["id"]))


async def create_pairing_session(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    entity_type: str,
    entity_id: Optional[UUID],
    resident_id: Optional[UUID],
    human_user_id: UUID,
    agent_identity_id: UUID,
    canvas_state: Optional[dict[str, Any]] = None,
    field_attributions: Optional[dict[str, str]] = None,
) -> dict[str, Any]:
    if entity_type not in ENTITY_TYPES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid entity_type")

    if resident_id is not None:
        # Enforce tenant/facility isolation at the pairing boundary so a human
        # or agent in one organization cannot open a canvas against another
        # organization's resident and stage PHI drafts for it.
        resident_sql = (
            "SELECT id FROM core_census.residents WHERE id = :rid AND org_id = :org"
        )
        resident_params: dict[str, Any] = {"rid": resident_id, "org": org_id}
        if facility_id is not None:
            resident_sql += " AND facility_id = :fac"
            resident_params["fac"] = facility_id
        resident_res = await db.execute(text(resident_sql), resident_params)
        if resident_res.mappings().first() is None:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                detail="Resident not found in your organization",
            )

    session_id = uuid4()
    trace_id = uuid4()
    canvas_state = canvas_state or {}
    field_attributions = field_attributions or {}

    await _set_pairing_gucs(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=human_user_id,
        agent_id=agent_identity_id,
        trace_id=trace_id,
    )

    res = await db.execute(
        text(
            "INSERT INTO core_ai.pairing_sessions ("
            "id, org_id, facility_id, resident_id, entity_type, entity_id, "
            "human_user_id, agent_identity_id, status, active_turn, canvas_state, "
            "field_attributions, pending_agent_diff, version, created_at, updated_at"
            ") VALUES "
            "(:id, :org, :fac, :rid, :et, :eid, :huid, :aid, 'active', 'human', "
            ":cs, :fa, '{}'::jsonb, 1, now(), now()) RETURNING *"
        ),
        {
            "id": session_id,
            "org": org_id,
            "fac": facility_id,
            "rid": resident_id,
            "et": entity_type,
            "eid": entity_id,
            "huid": human_user_id,
            "aid": agent_identity_id,
            "cs": json.dumps(canvas_state),
            "fa": json.dumps(field_attributions),
        },
    )
    session = dict(res.mappings().first())

    # Audit trail: session_started event.
    await db.execute(
        text(
            "INSERT INTO core_ai.pairing_events ("
            "id, org_id, facility_id, session_id, actor_type, actor_id, "
            "event_type, changed_fields, diff_payload, created_at"
            ") VALUES "
            "(:id, :org, :fac, :sid, 'human', :huid, 'session_started', "
            "'[]'::jsonb, '{}'::jsonb, now())"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "sid": session_id,
            "huid": human_user_id,
        },
    )
    await db.commit()
    logger.info(
        "pairing session created session=%s org=%s entity=%s human=%s agent=%s",
        str(session_id), str(org_id), entity_type, str(human_user_id), str(agent_identity_id),
    )
    return session


async def list_pairing_sessions(
    db: AsyncSession, org_id: UUID
) -> list[dict[str, Any]]:
    res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, resident_id, entity_type, entity_id, "
            "human_user_id, agent_identity_id, status, active_turn, version, "
            "created_at, updated_at, committed_at "
            "FROM core_ai.pairing_sessions "
            "WHERE org_id = :org AND status <> 'abandoned' "
            "ORDER BY updated_at DESC"
        ),
        {"org": org_id},
    )
    return [dict(r) for r in res.mappings().all()]


async def get_pairing_session(
    db: AsyncSession, org_id: UUID, session_id: UUID
) -> dict[str, Any]:
    res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, resident_id, entity_type, entity_id, "
            "human_user_id, agent_identity_id, status, active_turn, canvas_state, "
            "field_attributions, pending_agent_diff, staging_queue_id, version, "
            "created_at, updated_at, committed_at "
            "FROM core_ai.pairing_sessions WHERE id = :sid AND org_id = :org"
        ),
        {"sid": session_id, "org": org_id},
    )
    session = res.mappings().first()
    if session is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Pairing session not found")

    events_res = await db.execute(
        text(
            "SELECT id, actor_type, actor_id, event_type, changed_fields, diff_payload, created_at "
            "FROM core_ai.pairing_events WHERE session_id = :sid ORDER BY created_at"
        ),
        {"sid": session_id},
    )
    result = dict(session)
    result["events"] = [dict(r) for r in events_res.mappings().all()]
    return result


# ---------------------------------------------------------------------------
# Human edit (optimistic concurrency)
# ---------------------------------------------------------------------------


async def human_edit(
    db: AsyncSession,
    org_id: UUID,
    session_id: UUID,
    expected_version: int,
    updates: dict[str, Any],
) -> dict[str, Any]:
    if not updates:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="No updates provided")

    res = await db.execute(
        text(
            "SELECT version, canvas_state, field_attributions, status, human_user_id, facility_id "
            "FROM core_ai.pairing_sessions WHERE id = :sid AND org_id = :org"
        ),
        {"sid": session_id, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Pairing session not found")

    if int(row["version"]) != int(expected_version):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail=(
                f"Version conflict: expected {expected_version}, current {row['version']}"
            ),
        )

    canvas_state = dict(row["canvas_state"] or {})
    field_attributions = dict(row["field_attributions"] or {})

    for key, value in updates.items():
        canvas_state[key] = value
        field_attributions[key] = "human"

    new_version = int(row["version"]) + 1
    await db.execute(
        text(
            "UPDATE core_ai.pairing_sessions "
            "SET canvas_state = :cs, field_attributions = :fa, "
            "version = :nv, updated_at = now() "
            "WHERE id = :sid AND org_id = :org"
        ),
        {
            "cs": json.dumps(canvas_state),
            "fa": json.dumps(field_attributions),
            "nv": new_version,
            "sid": session_id,
            "org": org_id,
        },
    )

    await _set_pairing_gucs(
        db,
        org_id=org_id,
        facility_id=None,
        user_id=UUID(str(row["human_user_id"])),
    )

    await db.execute(
        text(
            "INSERT INTO core_ai.pairing_events ("
            "id, org_id, session_id, actor_type, actor_id, event_type, "
            "changed_fields, diff_payload, created_at"
            ") VALUES "
            "(:id, :org, :sid, 'human', :huid, 'human_edit', :cf, :dp, now())"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "sid": session_id,
            "huid": UUID(str(row["human_user_id"])),
            "cf": json.dumps(list(updates.keys())),
            "dp": json.dumps(updates),
        },
    )
    await db.commit()

    return {
        "session_id": str(session_id),
        "version": new_version,
        "canvas_state": canvas_state,
        "field_attributions": field_attributions,
        "edited_fields": list(updates.keys()),
    }


# ---------------------------------------------------------------------------
# Handoff: human -> Lyric chart-pairing agent (real agent_run + agent_trace)
# ---------------------------------------------------------------------------


async def handoff_to_agent(
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    user_id: UUID,
    session_id: UUID,
    prompt: Optional[str] = None,
) -> dict[str, Any]:
    res = await db.execute(
        text(
            "SELECT status, pending_agent_diff, canvas_state, field_attributions, "
            "entity_type, entity_id, resident_id, human_user_id, agent_identity_id "
            "FROM core_ai.pairing_sessions WHERE id = :sid AND org_id = :org"
        ),
        {"sid": session_id, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Pairing session not found")
    if row["status"] not in ("active", "human_editing"):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail=f"Cannot hand off from status {row['status']}",
        )
    if row["resident_id"] is not None:
        handoff_sql = (
            "SELECT id FROM core_census.residents WHERE id = :rid AND org_id = :org"
        )
        handoff_params: dict[str, Any] = {"rid": row["resident_id"], "org": org_id}
        if facility_id is not None:
            handoff_sql += " AND facility_id = :fac"
            handoff_params["fac"] = facility_id
        resident_res = await db.execute(text(handoff_sql), handoff_params)
        if resident_res.mappings().first() is None:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                detail="Resident not found in your organization",
            )

    human_user_id = UUID(str(row["human_user_id"]))
    agent_identity_id = UUID(str(row["agent_identity_id"]))
    canvas_state = row["canvas_state"] or {}
    field_attributions = row["field_attributions"] or {}

    # HIPAA Privacy Shield route lock before any agent invocation.
    shield = await read_privacy_shield_settings(db, org_id, facility_id)
    await enforce_hipaa_route(
        db,
        org_id=org_id,
        facility_id=facility_id,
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

    ctx = _pairing_ctx(org_id, user_id, facility_id)
    await _set_pairing_gucs(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        agent_id=agent_identity_id,
    )

    # Real agent run + trace through 045's router + Policy Gateway.
    routing = await route_system_tier(
        ctx, db, complexity_score=0.6, clinical_severity="medium",
        facility_id=facility_id,
    )
    run_res = await db.execute(
        text(
            "INSERT INTO core_ai.agent_runs ("
            "id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "workflow_type, routing_tier, status, input_summary, created_at"
            ") VALUES "
            "(:id, :org, :fac, :aid, :duid, 'pairing_handoff', :rt, 'running', :ins, now()) "
            "RETURNING id"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "aid": agent_identity_id,
            "duid": user_id,
            "rt": routing["tier"],
            "ins": json.dumps(
                {"pairing_session_id": str(session_id), "prompt": prompt}
            ),
        },
    )
    run_id = UUID(str(run_res.mappings().first()["id"]))

    trace_id = uuid4()
    step_result = await execute_agent_step(
        ctx,
        db,
        run_id=run_id,
        agent_key=PAIRING_AGENT_KEY,
        step_type="reason",
        tool_name="chart_pairing.propose",
        action="stage_chart_draft",
        payload={
            "pairing_session_id": str(session_id),
            "canvas_state": canvas_state,
            "prompt": prompt,
        },
        facility_id=facility_id,
        trace_id=trace_id,
    )

    # Compute structured proposals into pending_agent_diff WITHOUT silently
    # overwriting human-edited fields (field_attributions author_type == 'human').
    pending_agent_diff: dict[str, Any] = {}
    for key, value in dict(canvas_state).items():
        if str(field_attributions.get(key)) != "human":
            pending_agent_diff[key] = {
                "proposed": value,
                "rationale": prompt or "chart-pairing handoff proposal",
                "author_type": "agent",
            }

    await db.execute(
        text(
            "UPDATE core_ai.pairing_sessions "
            "SET status = 'awaiting_human_review', active_turn = 'human', "
            "pending_agent_diff = :pad, updated_at = now() "
            "WHERE id = :sid AND org_id = :org"
        ),
        {"pad": json.dumps(pending_agent_diff), "sid": session_id, "org": org_id},
    )

    await db.execute(
        text(
            "INSERT INTO core_ai.pairing_events ("
            "id, org_id, facility_id, session_id, actor_type, actor_id, "
            "event_type, changed_fields, diff_payload, trace_id, created_at"
            ") VALUES "
            "(:id, :org, :fac, :sid, 'human', :huid, 'handoff_to_agent', :cf, :dp, :tid, now())"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "sid": session_id,
            "huid": human_user_id,
            "cf": json.dumps(list(pending_agent_diff.keys())),
            "dp": json.dumps(pending_agent_diff),
            "tid": trace_id,
        },
    )
    await db.commit()

    return {
        "session_id": str(session_id),
        "status": "awaiting_human_review",
        "active_turn": "human",
        "run_id": str(run_id),
        "trace_id": str(trace_id),
        "routing": routing,
        "pending_agent_diff": pending_agent_diff,
        "step": step_result["trace"],
    }


# ---------------------------------------------------------------------------
# Review fields: accept / edit / reject -> agent_trace_grades (Continual Learning)
# ---------------------------------------------------------------------------


async def review_fields(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID],
    user_id: UUID,
    session_id: UUID,
    decisions: list[dict[str, Any]],
) -> dict[str, Any]:
    if not decisions:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="No decisions provided")

    res = await db.execute(
        text(
            "SELECT status, pending_agent_diff, canvas_state, field_attributions, version, "
            "human_user_id, agent_identity_id "
            "FROM core_ai.pairing_sessions WHERE id = :sid AND org_id = :org"
        ),
        {"sid": session_id, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Pairing session not found")
    if row["status"] != "awaiting_human_review":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail=f"Session is not awaiting review (status {row['status']})",
        )

    human_user_id = UUID(str(row["human_user_id"]))
    agent_identity_id = UUID(str(row["agent_identity_id"]))
    canvas_state = dict(row["canvas_state"] or {})
    field_attributions = dict(row["field_attributions"] or {})
    pending_agent_diff = dict(row["pending_agent_diff"] or {})

    await _set_pairing_gucs(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        agent_id=agent_identity_id,
    )

    accepted = 0
    edited = 0
    rejected = 0
    edit_diff_summary: dict[str, Any] = {}

    for decision in decisions:
        field = decision.get("field")
        verdict = decision.get("decision")
        if not field or verdict not in REVIEW_STATUSES:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="Each decision needs 'field' and 'decision' (accept|reject|edit)",
            )
        if field not in pending_agent_diff:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail=f"Field {field} is not in pending_agent_diff",
            )
        proposal = pending_agent_diff.pop(field)
        changed = {"field": field, "decision": verdict}
        if verdict == "accept":
            canvas_state[field] = proposal["proposed"]
            field_attributions[field] = "agent"
            accepted += 1
            et = "field_accepted"
        elif verdict == "edit":
            canvas_state[field] = decision.get("value", proposal["proposed"])
            field_attributions[field] = "human"
            edited += 1
            et = "field_accepted"
            changed["value"] = decision.get("value")
        else:  # reject
            canvas_state.pop(field, None)
            field_attributions.pop(field, None)
            rejected += 1
            et = "field_rejected"
        changed["proposed"] = proposal["proposed"]
        edit_diff_summary[field] = changed

        await db.execute(
            text(
                "INSERT INTO core_ai.pairing_events ("
                "id, org_id, facility_id, session_id, actor_type, actor_id, "
                "event_type, changed_fields, diff_payload, created_at"
                ") VALUES "
                "(:id, :org, :fac, :sid, 'human', :huid, :et, :cf, :dp, now())"
            ),
            {
                "id": uuid4(),
                "org": org_id,
                "fac": facility_id,
                "sid": session_id,
                "huid": human_user_id,
                "et": et,
                "cf": json.dumps([field]),
                "dp": json.dumps(changed),
            },
        )

    new_version = int(row["version"]) + 1
    await db.execute(
        text(
            "UPDATE core_ai.pairing_sessions "
            "SET canvas_state = :cs, field_attributions = :fa, "
            "pending_agent_diff = :pad, version = :nv, updated_at = now() "
            "WHERE id = :sid AND org_id = :org"
        ),
        {
            "cs": json.dumps(canvas_state),
            "fa": json.dumps(field_attributions),
            "pad": json.dumps(pending_agent_diff),
            "nv": new_version,
            "sid": session_id,
            "org": org_id,
        },
    )

    # Continual Learning: every pairing review feeds 045's agent_trace_grades.
    outcome = (
        "approved_with_edits" if edited else ("approved_as_is" if accepted and not rejected else "rejected")
    )
    grade = await _record_pairing_grade(
        db, org_id, session_id, human_user_id, outcome, edit_diff_summary
    )

    await db.commit()
    return {
        "session_id": str(session_id),
        "version": new_version,
        "canvas_state": canvas_state,
        "field_attributions": field_attributions,
        "pending_agent_diff": pending_agent_diff,
        "accepted": accepted,
        "edited": edited,
        "rejected": rejected,
        "outcome": outcome,
        "grade": grade,
    }


async def _record_pairing_grade(
    db: AsyncSession,
    org_id: UUID,
    session_id: UUID,
    grader_user_id: UUID,
    outcome: str,
    edit_diff_summary: dict[str, Any],
) -> dict[str, Any]:
    """Find the handoff run + trace and close the Trace -> Grade loop."""
    run_res = await db.execute(
        text(
            "SELECT r.id AS run_id FROM core_ai.agent_runs r "
            "WHERE r.org_id = :org AND r.input_summary->>'pairing_session_id' = :sid "
            "ORDER BY r.created_at DESC LIMIT 1"
        ),
        {"org": org_id, "sid": str(session_id)},
    )
    run_row = run_res.mappings().first()
    if run_row is None:
        return {"recorded": False, "reason": "no handoff run found"}
    run_id = UUID(str(run_row["run_id"]))

    trace_res = await db.execute(
        text(
            "SELECT id FROM core_ai.agent_traces WHERE run_id = :rid "
            "ORDER BY created_at DESC LIMIT 1"
        ),
        {"rid": run_id},
    )
    trace_row = trace_res.mappings().first()
    trace_id = UUID(str(trace_row["id"])) if trace_row else None

    from backend.app.services.agentic_core import grade_run_trace

    ctx = _pairing_ctx(org_id, grader_user_id, None)
    await _set_pairing_gucs(
        db, org_id=org_id, facility_id=None, user_id=grader_user_id,
        agent_id=None, trace_id=trace_id,
    )
    grade = await grade_run_trace(
        ctx,
        db,
        run_id=run_id,
        trace_id=trace_id,
        grader_type="clinician_staging",
        grader_user_id=grader_user_id,
        outcome=outcome,
        score=1.0 if outcome == "approved_as_is" else (0.5 if outcome == "approved_with_edits" else 0.0),
        feedback_note=f"Pairing field review: {outcome}",
        edit_diff_summary=edit_diff_summary,
    )
    return {"recorded": True, "grade_id": str(grade["id"]), "outcome": outcome}


# ---------------------------------------------------------------------------
# Commit: dual-provenance staging_queue record + session finalization
# ---------------------------------------------------------------------------


async def commit_session(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID],
    user_id: UUID,
    session_id: UUID,
    discard_pending: bool = False,
) -> dict[str, Any]:
    res = await db.execute(
        text(
            "SELECT status, pending_agent_diff, canvas_state, entity_type, entity_id, "
            "human_user_id, agent_identity_id, staging_queue_id "
            "FROM core_ai.pairing_sessions WHERE id = :sid AND org_id = :org"
        ),
        {"sid": session_id, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Pairing session not found")
    if row["status"] == "committed":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Session already committed")

    pending_agent_diff = row["pending_agent_diff"] or {}
    if pending_agent_diff and not discard_pending:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail=(
                "Unreviewed pending_agent_diff remains. Review all fields or pass "
                "discard_pending=true to discard before committing."
            ),
        )

    human_user_id = UUID(str(row["human_user_id"]))
    agent_identity_id = UUID(str(row["agent_identity_id"]))
    entity_type = row["entity_type"]
    entity_id = row["entity_id"]

    await _set_pairing_gucs(
        db,
        org_id=org_id,
        facility_id=facility_id,
        user_id=user_id,
        agent_id=agent_identity_id,
    )

    staging_queue_id = None
    if entity_type in CLINICAL_ENTITY_TYPES:
        # Dual provenance: acting_agent_id + delegating_user_id stamp the audit
        # ledger via core_audit.fn_audit_row_change(). Staging only — never live tables.
        sq_res = await db.execute(
            text(
                "INSERT INTO core_ai.staging_queue ("
                "id, intent_type, source_channel, source_org_id, source_facility_id, "
                "payload, status, reviewed_by, reviewed_at, review_notes, "
                "created_at, updated_at"
                ") VALUES "
                "(:id, :intent, 'pairing_commit', :org, :fac, :payload, "
                "'pending_clinical_review', :uid, now(), :notes, now(), now()) "
                "RETURNING id"
            ),
            {
                "id": uuid4(),
                "intent": f"pairing_{entity_type}",
                "org": org_id,
                "fac": facility_id,
                "payload": json.dumps(
                    {
                        "entity_type": entity_type,
                        "entity_id": str(entity_id) if entity_id else None,
                        "canvas_state": row["canvas_state"],
                        "session_id": str(session_id),
                        "committed_by_user_id": str(user_id),
                        "agent_identity_id": str(agent_identity_id),
                        "discarded_diff": (
                            dict(pending_agent_diff) if discard_pending else None
                        ),
                    }
                ),
                "uid": user_id,
                "notes": "Committed from shared-canvas pairing session (human-owned, dual provenance)",
            },
        )
        staging_queue_id = UUID(str(sq_res.mappings().first()["id"]))

    await db.execute(
        text(
            "UPDATE core_ai.pairing_sessions "
            "SET status = 'committed', committed_at = now(), updated_at = now(), "
            "staging_queue_id = COALESCE(:sqid, staging_queue_id) "
            "WHERE id = :sid AND org_id = :org"
        ),
        {"sqid": staging_queue_id, "sid": session_id, "org": org_id},
    )

    await db.execute(
        text(
            "INSERT INTO core_ai.pairing_events ("
            "id, org_id, facility_id, session_id, actor_type, actor_id, "
            "event_type, changed_fields, diff_payload, created_at"
            ") VALUES "
            "(:id, :org, :fac, :sid, 'human', :huid, 'committed', "
            "'[]'::jsonb, '{}'::jsonb, now())"
        ),
        {
            "id": uuid4(),
            "org": org_id,
            "fac": facility_id,
            "sid": session_id,
            "huid": human_user_id,
        },
    )
    await db.commit()

    return {
        "session_id": str(session_id),
        "status": "committed",
        "staging_queue_id": str(staging_queue_id) if staging_queue_id else None,
        "staged_entity_type": entity_type if entity_type in CLINICAL_ENTITY_TYPES else None,
        "discarded_pending": discard_pending and bool(pending_agent_diff),
    }
