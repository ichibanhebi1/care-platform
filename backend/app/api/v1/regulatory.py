# backend/app/api/v1/regulatory.py
# Symphony (care-platform) - Regulatory Watchdog Endpoints
#
# POST /emar/controlled-override now lives in backend/app/api/v1/emar.py
# (router prefix /api/v1/emar). This module registers rulebook/watchdog routes
# under /api/v1/regulatory only.

from datetime import date
from typing import Annotated, Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import StringConstraints
from sqlalchemy import select, func, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import get_current_context, require_admin_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models.core_org import StateRulebook, Facility
from backend.app.models.core_ai import RegulatoryUpdate
from backend.app.models.core_auth import User
from backend.app.schemas.regulatory import (
    RulebookRead,
    RegulatoryUpdateRead,
    WatchdogRunRequest,
    WatchdogRunResponse,
    AdoptUpdateRequest,
    StateCode,
)

router = APIRouter(prefix="/api/v1/regulatory", tags=["regulatory"])


def _require_ctx_fields(ctx: dict) -> tuple[str, str, str]:
    """Fail closed if user_id / org_id / facility_id is missing from the auth context.

    No fallback UUIDs: an incomplete context is treated as unauthenticated /
    unauthorized instead of being papered over with a nil UUID.
    """
    user_id = ctx.get("user_id")
    org_id = ctx.get("org_id")
    facility_id = ctx.get("facility_id")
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


def deep_merge(base: dict, diff: dict) -> dict[str, Any]:
    """Deep-merge `diff` into `base`. Nested dicts recurse; every other value
    is replaced. Never overwrites the whole rulebook with a partial diff."""
    result: dict[str, Any] = dict(base)
    for key, value in diff.items():
        if key in result and isinstance(result[key], dict) and isinstance(value, dict):
            result[key] = deep_merge(result[key], value)
        else:
            result[key] = value
    return result


@router.get("/rulebooks/{state_code}", response_model=list[RulebookRead])
async def get_state_rulebooks(
    state_code: StateCode = Path(..., min_length=2, max_length=2, description="2-letter state code"),
    rule_category: str | None = None,
    db: AsyncSession = Depends(get_db),
    ctx: dict = Depends(get_current_context),
):
    """
    Get active rulebooks for a state (RLS-scoped to tenant's facility states).
    Optional filter by rule_category: 'assessment' | 'controlled_substance'.
    """
    user_id, org_id, facility_id = _require_ctx_fields(ctx)
    async with apply_audit_context(
        db,
        actor_id=user_id,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id,
        facility_id=facility_id,
        source_channel=ctx.get("source_channel", "api"),
    ):
        stmt = select(StateRulebook).where(
            StateRulebook.state_code == state_code.upper(),
            StateRulebook.is_active == True,  # noqa: E712
        )
        if rule_category:
            stmt = stmt.where(StateRulebook.rule_category == rule_category)
        stmt = stmt.order_by(StateRulebook.effective_date.desc())
        result = await db.execute(stmt)
        return result.scalars().all()


@router.get("/updates", response_model=list[RegulatoryUpdateRead])
async def get_regulatory_updates(
    state_code: str | None = Query(None, min_length=2, max_length=2),
    watchdog_type: str | None = None,
    status: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    ctx: dict = Depends(get_current_context),
):
    """
    Get staged regulatory updates (RLS-scoped).
    Filters: state_code, watchdog_type ('state_assessment' | 'controlled_substance'), status.
    """
    user_id, org_id, facility_id = _require_ctx_fields(ctx)
    async with apply_audit_context(
        db,
        actor_id=user_id,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id,
        facility_id=facility_id,
        source_channel=ctx.get("source_channel", "api"),
    ):
        stmt = select(RegulatoryUpdate).order_by(RegulatoryUpdate.created_at.desc()).limit(limit).offset(offset)
        if state_code:
            stmt = stmt.where(RegulatoryUpdate.state_code == state_code.upper())
        if watchdog_type:
            stmt = stmt.where(RegulatoryUpdate.watchdog_type == watchdog_type)
        if status:
            stmt = stmt.where(RegulatoryUpdate.status == status)
        result = await db.execute(stmt)
        return result.scalars().all()


@router.post("/watchdogs/run-now", response_model=WatchdogRunResponse)
async def run_watchdogs_now(
    request: WatchdogRunRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_admin_role(),
):
    """
    Trigger immediate watchdog check for active facility states.
    Stages findings into core_ai.regulatory_updates and logs to audit ledger.
    Admin-only endpoint.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    facility_id = UUID(facility_id_raw) if facility_id_raw else None
    role = ctx.get("role")
    session_id_raw = ctx.get("session_id")
    session_id = UUID(session_id_raw) if session_id_raw else None
    source_channel = ctx.get("source_channel", "api")

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=role,
        session_id=session_id_raw,
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=source_channel,
    ):
        # Tenant's active facility states (RLS tenant scope)
        fac_result = await db.execute(
            select(Facility.state).where(Facility.org_id == org_id, Facility.is_active == True).distinct()  # noqa: E712
        )
        tenant_states = {row[0] for row in fac_result.all() if row[0]}

        if request.state_codes:
            state_codes = [s.upper() for s in request.state_codes]
            if role != "super_admin":
                invalid = [s for s in state_codes if s not in tenant_states]
                if invalid:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail=f"State codes not within this tenant's active facilities: {invalid}",
                    )
        else:
            state_codes = sorted(tenant_states)

        if not state_codes:
            return WatchdogRunResponse(
                triggered=True,
                states_checked=[],
                updates_staged=0,
                findings=[],
                message="No active facility states found for this tenant",
            )

        updates_staged = 0
        duplicates_skipped = 0
        findings = []

        for state_code in state_codes:
            if request.watchdog_types is None or "state_assessment" in request.watchdog_types:
                count, dups, finds = await _check_state_assessment_rules(
                    db, state_code, org_id, facility_id
                )
                updates_staged += count
                duplicates_skipped += dups
                findings.extend(finds)

            if request.watchdog_types is None or "controlled_substance" in request.watchdog_types:
                count, dups, finds = await _check_controlled_substance_rules(
                    db, state_code, org_id, facility_id
                )
                updates_staged += count
                duplicates_skipped += dups
                findings.extend(finds)

        await db.commit()

        return WatchdogRunResponse(
            triggered=True,
            states_checked=state_codes,
            updates_staged=updates_staged,
            findings=findings,
            message=(
                f"Watchdog check completed for {len(state_codes)} states, "
                f"{updates_staged} updates staged, {duplicates_skipped} duplicates skipped"
            ),
            duplicates_skipped=duplicates_skipped,
        )


@router.post("/updates/{update_id}/adopt", response_model=RegulatoryUpdateRead)
async def adopt_regulatory_update(
    update_id: UUID,
    request: AdoptUpdateRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_admin_role(),
):
    """
    Promote a staged regulatory update into core_org.state_rulebooks.
    Restricted to org_admin / super_admin.

    - Deep-merges update.diff_jsonb into the current active rulebook's rules_jsonb
      (never overwrites the whole rulebook with a partial diff).
    - Deactivates the prior active version (is_active = False).
    """
    user_id, org_id, facility_id = _require_ctx_fields(ctx)
    role = ctx.get("role")
    if role not in ("org_admin", "super_admin", "platform_super_admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Rulebook adoption is restricted to org_admin or super_admin",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id,
        actor_role=role,
        session_id=ctx.get("session_id"),
        org_id=org_id,
        facility_id=facility_id,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Fetch the staged update
        result = await db.execute(select(RegulatoryUpdate).where(RegulatoryUpdate.id == update_id))
        staged_update = result.scalar_one_or_none()
        if not staged_update:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Regulatory update not found")
        if staged_update.status != "pending_review":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=f"Update already {staged_update.status}"
            )

        rule_category = (
            "assessment" if staged_update.watchdog_type == "state_assessment" else "controlled_substance"
        )

        # Current active rulebook for this state / category (the merge base)
        current = await db.execute(
            select(StateRulebook)
            .where(
                StateRulebook.state_code == staged_update.state_code,
                StateRulebook.rule_category == rule_category,
                StateRulebook.is_active == True,  # noqa: E712
            )
            .order_by(StateRulebook.effective_date.desc())
            .limit(1)
        )
        current_rulebook = current.scalar_one_or_none()
        base_rules = current_rulebook.rules_jsonb if current_rulebook else {}
        merged_rules = deep_merge(base_rules, staged_update.diff_jsonb or {})

        # Deactivate the prior active version(s) of this rulebook
        await db.execute(
            update(StateRulebook)
            .where(
                StateRulebook.state_code == staged_update.state_code,
                StateRulebook.rule_category == rule_category,
                StateRulebook.is_active == True,  # noqa: E712
            )
            .values(is_active=False)
        )

        new_version_tag = request.version_tag or f"{staged_update.state_code}-{staged_update.watchdog_type}-{date.today().isoformat()}"
        rulebook = StateRulebook(
            id=uuid4(),
            state_code=staged_update.state_code,
            rule_category=rule_category,
            version_tag=new_version_tag,
            effective_date=request.effective_date or date.today(),
            source_citation=staged_update.source_citation or "Watchdog adoption",
            source_url=staged_update.source_url,
            rules_jsonb=merged_rules,
            is_active=True,
        )
        db.add(rulebook)

        # Update the staged update
        staged_update.status = "adopted"
        staged_update.reviewed_by = UUID(user_id)
        staged_update.reviewed_at = func.now()
        staged_update.review_notes = request.review_notes

        await db.commit()
        await db.refresh(staged_update)
        return staged_update


async def _check_state_assessment_rules(
    db: AsyncSession,
    state_code: str,
    org_id: UUID,
    facility_id: UUID | None,
) -> tuple[int, int, list[str]]:
    """
    Check for state assessment rule changes.
    Returns (updates_staged, duplicates_skipped, findings).
    """
    findings: list[str] = []
    count = 0
    duplicates = 0

    async def _stage(summary: str, diff: dict, citation: str, url: str | None) -> None:
        nonlocal count, duplicates
        if await _already_staged(db, state_code, "state_assessment", summary):
            duplicates += 1
            return
        db.add(
            RegulatoryUpdate(
                id=uuid4(),
                state_code=state_code,
                watchdog_type="state_assessment",
                summary=summary,
                diff_jsonb=diff,
                source_citation=citation,
                source_url=url,
            )
        )
        count += 1

    # Mock check: simulate finding a new quarterly assessment requirement
    if state_code == "WA":
        await _stage(
            f"WA WAC 388-78A updated: Quarterly assessments must now include advance directives review",
            {
                "added": ["advance_directives_review"],
                "modified": {"quarterly": {"required_elements": ["+advance_directives_review"]}},
            },
            "WAC 388-78A",
            "https://apps.leg.wa.gov/wac/default.aspx?cite=388-78A",
        )
        findings.append("WA: Added advance_directives_review to quarterly assessment requirements")

    if state_code == "OH":
        await _stage(
            f"OH OAC 3701-17 updated: Quarterly assessments must include nutritional status",
            {
                "added": ["nutritional_status"],
                "modified": {"quarterly": {"required_elements": ["+nutritional_status"]}},
            },
            "OAC 3701-17",
            "https://codes.ohio.gov/ohio-administrative-code/rule-3701-17",
        )
        findings.append("OH: Added nutritional_status to quarterly assessment requirements")

    return count, duplicates, findings


async def _check_controlled_substance_rules(
    db: AsyncSession,
    state_code: str,
    org_id: UUID,
    facility_id: UUID | None,
) -> tuple[int, int, list[str]]:
    """
    Check for controlled substance scheduling/PDMP changes.
    Returns (updates_staged, duplicates_skipped, findings).
    """
    findings: list[str] = []
    count = 0
    duplicates = 0

    async def _stage(summary: str, diff: dict, citation: str, url: str | None) -> None:
        nonlocal count, duplicates
        if await _already_staged(db, state_code, "controlled_substance", summary):
            duplicates += 1
            return
        db.add(
            RegulatoryUpdate(
                id=uuid4(),
                state_code=state_code,
                watchdog_type="controlled_substance",
                summary=summary,
                diff_jsonb=diff,
                source_citation=citation,
                source_url=url,
            )
        )
        count += 1

    # Mock: ID added Gabapentin to Schedule V (already in baseline, but simulate new addition)
    if state_code == "ID":
        await _stage(
            f"ID Board of Pharmacy: Gabapentin reclassified to Schedule V effective 2024, PDMP reporting required",
            {
                "added": ["Gabapentin"],
                "modified": {
                    "schedule_v_additions": ["Gabapentin", "Pregabalin"],
                    "prescription_limits": {"C-V": {"gabapentin_reporting": True}},
                },
            },
            "IDAPA 27.01.01",
            "https://bop.idaho.gov/laws-rules/",
        )
        findings.append("ID: Gabapentin added to Schedule V with PDMP reporting")

    # Mock: OH OARRS real-time reporting mandate
    if state_code == "OH":
        await _stage(
            f"OH OARRS updated: Real-time PDMP reporting now mandatory for all controlled substances",
            {
                "modified": {
                    "pdmp_reporting_frequency": "real_time",
                    "pdmp_query_mandate": "before_prescribing_C-II_C-III_C-IV",
                },
            },
            "ORC 4729",
            "https://www.pharmacy.ohio.gov/LawsRules.aspx",
        )
        findings.append("OH: OARRS real-time PDMP reporting mandate")

    # Mock: WA chronic pain agreement requirement
    if state_code == "WA":
        await _stage(
            f"WA: Chronic pain treatment agreement now required for opioid therapy >90 days",
            {
                "added": ["chronic_pain_agreement_required"],
                "modified": {"opioid_prescribing_rules": "WA_Opioid_Rules_2023"},
            },
            "WAC 246-919",
            "https://www.doh.wa.gov/LicensesPermitsandCertificates/ProfessionsNewReneworUpdate/Professions/Pharmacist/LawsRules",
        )
        findings.append("WA: Chronic pain agreement required for long-term opioid therapy")

    return count, duplicates, findings


async def _already_staged(
    db: AsyncSession, state_code: str, watchdog_type: str, summary: str
) -> bool:
    """Duplicate check: a pending update with the same state, type and summary
    is already staged, so do not stage it again (idempotent run-now)."""
    result = await db.execute(
        select(RegulatoryUpdate).where(
            RegulatoryUpdate.state_code == state_code,
            RegulatoryUpdate.watchdog_type == watchdog_type,
            RegulatoryUpdate.status == "pending_review",
            RegulatoryUpdate.summary == summary,
        )
    )
    return result.scalar_one_or_none() is not None
