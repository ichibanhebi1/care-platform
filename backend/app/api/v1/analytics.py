# backend/app/api/v1/analytics.py
# Symphony (care-platform) - C-II & Controlled-Substance Diversion Analytics Backend

from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import require_any_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import User, UserFacilityRole
from backend.app.models.clinical_emar import (
    Administration,
    ControlledOverride,
    DiversionAlert,
    FacilityInventory,
    Medication,
    MedicationOrder,
    NarcoticShiftCount,
    NarcoticWasteEvent,
)
from backend.app.models.core_auth import User as AuthUser
from backend.app.schemas.analytics import (
    DiversionAlertRead,
    DiversionAlertReviewRequest,
    DiversionAlertReviewResponse,
    DiversionAlertScanRequest,
    DiversionAlertScanResponse,
    DiversionAlertsListRead,
    DiversionAnomaliesRead,
    DiversionAnomalyFlag,
    DiversionSummaryRead,
    DiversionTrendEntry,
    DiversionTrendsRead,
)

router = APIRouter(prefix="/api/v1/analytics", tags=["analytics"])

# Roles permitted to read diversion analytics and review diversion alerts
DIVERSION_ANALYTICS_ROLES = [
    "director_nursing",
    "rph",
    "org_admin",
    "super_admin",
    "corp_admin",
    "facility_admin",
    "executive_director",
    "platform_super_admin",
    "platform_impl",
]

# After-hours window (UTC): 22:00–06:00
AFTER_HOURS_START = time(22, 0)
AFTER_HOURS_END = time(6, 0)


def _require_ctx_fields(ctx: dict) -> tuple[str, str, str]:
    """Fail closed if user_id / org_id / facility_id is missing from the auth context."""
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


async def _verify_same_facility_role(
    db: AsyncSession,
    user_id: UUID,
    facility_id: UUID,
) -> None:
    """Verify a user holds an active UserFacilityRole at the given facility."""
    result = await db.execute(
        select(User).join(UserFacilityRole, User.id == UserFacilityRole.user_id).where(
            User.id == user_id,
            User.is_active == True,  # noqa: E712
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,  # noqa: E712
        )
    )
    if not result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User must have an active role at this facility",
        )


def _is_after_hours(ts: datetime) -> bool:
    """Check if a UTC datetime falls in the after-hours window (22:00–06:00)."""
    t = ts.astimezone(timezone.utc).time()
    if AFTER_HOURS_START <= AFTER_HOURS_END:
        return AFTER_HOURS_START <= t < AFTER_HOURS_END
    # Window wraps midnight (not the case here, but kept for correctness)
    return t >= AFTER_HOURS_START or t < AFTER_HOURS_END


async def _compute_diversion_anomalies(
    db: AsyncSession,
    facility_id: UUID,
    days: int,
    since: datetime,
) -> list[DiversionAnomalyFlag]:
    """Compute deterministic diversion anomaly flags for a facility and lookback window."""
    flags: list[DiversionAnomalyFlag] = []

    # (a) Repeated partial-dose wastage above threshold (>3 waste events per clinician)
    waste_result = await db.execute(
        select(NarcoticWasteEvent).where(
            NarcoticWasteEvent.facility_id == facility_id,
            NarcoticWasteEvent.created_at >= since,
        )
    )
    waste_events = waste_result.scalars().all()
    clinician_waste_counts: dict[UUID, int] = {}
    clinician_waste_totals: dict[UUID, float] = {}
    for event in waste_events:
        clinician_waste_counts[event.outgoing_clinician_id] = (
            clinician_waste_counts.get(event.outgoing_clinician_id, 0) + 1
        )
        clinician_waste_totals[event.outgoing_clinician_id] = (
            clinician_waste_totals.get(event.outgoing_clinician_id, 0.0)
            + float(event.waste_amount)
        )
    for clinician_id, count in clinician_waste_counts.items():
        if count >= 3:
            flags.append(DiversionAnomalyFlag(
                clinician_id=clinician_id,
                clinician_name=None,
                medication_rxcui=None,
                medication_name=None,
                anomaly_type="high_waste_frequency",
                description=(
                    f"{count} waste events in {days} days "
                    f"(total {clinician_waste_totals[clinician_id]} units)"
                ),
                metric_value=float(count),
                threshold=3.0,
                evidence={
                    "waste_count": int(count),
                    "total_waste": clinician_waste_totals[clinician_id],
                    "days": days,
                },
            ))

    # (b) Unresolved shift-count discrepancies
    disc_result = await db.execute(
        select(NarcoticShiftCount).where(
            NarcoticShiftCount.facility_id == facility_id,
            NarcoticShiftCount.created_at >= since,
            NarcoticShiftCount.discrepancy_status == "unresolved",
        )
    )
    discrepancies = disc_result.scalars().all()
    clinician_disc_counts: dict[UUID, int] = {}
    clinician_disc_deltas: dict[UUID, float] = {}
    for disc in discrepancies:
        clinician_disc_counts[disc.outgoing_clinician_id] = (
            clinician_disc_counts.get(disc.outgoing_clinician_id, 0) + 1
        )
        clinician_disc_deltas[disc.outgoing_clinician_id] = (
            clinician_disc_deltas.get(disc.outgoing_clinician_id, 0.0)
            + float(disc.discrepancy_delta)
        )
    for clinician_id, count in clinician_disc_counts.items():
        flags.append(DiversionAnomalyFlag(
            clinician_id=clinician_id,
            clinician_name=None,
            medication_rxcui=None,
            medication_name=None,
            anomaly_type="unresolved_discrepancy",
            description=(
                f"{count} unresolved shift-count discrepancies "
                f"(cumulative delta {clinician_disc_deltas[clinician_id]})"
            ),
            metric_value=float(count),
            threshold=1.0,
            evidence={
                "discrepancy_count": int(count),
                "total_delta": clinician_disc_deltas[clinician_id],
                "days": days,
            },
        ))

    # (c) Reciprocal witness pairs (two clinicians disproportionately witnessing each other)
    admin_result = await db.execute(
        select(Administration).where(
            Administration.facility_id == facility_id,
            Administration.administered_at >= since,
            Administration.witnessed_by.is_not(None),
        )
    )
    admin_rows = admin_result.scalars().all()
    pair_counts: dict[tuple[UUID, UUID], int] = {}
    for admin in admin_rows:
        pair = (admin.administered_by, admin.witnessed_by)
        pair_counts[pair] = pair_counts.get(pair, 0) + 1

    reciprocal_pairs: set[tuple[UUID, UUID]] = set()
    for (a, b), count_ab in pair_counts.items():
        count_ba = pair_counts.get((b, a), 0)
        if count_ba > 0 and count_ab >= 2 and count_ba >= 2:
            canonical = (a, b) if a < b else (b, a)
            reciprocal_pairs.add(canonical)

    for pair in reciprocal_pairs:
        flags.append(DiversionAnomalyFlag(
            clinician_id=pair[0],
            clinician_name=None,
            medication_rxcui=None,
            medication_name=None,
            anomaly_type="reciprocal_witness_pair",
            description=(
                f"Clinicians {str(pair[0])[:8]} and {str(pair[1])[:8]} "
                f"witness each other reciprocally ({pair_counts.get((pair[0], pair[1]), 0)} "
                f"and {pair_counts.get((pair[1], pair[0]), 0)} administrations)"
            ),
            metric_value=float(max(
                pair_counts.get((pair[0], pair[1]), 0),
                pair_counts.get((pair[1], pair[0]), 0),
            )),
            threshold=2.0,
            evidence={
                "clinician_a": str(pair[0]),
                "clinician_b": str(pair[1]),
                "count_a_witnesses_b": pair_counts.get((pair[0], pair[1]), 0),
                "count_b_witnesses_a": pair_counts.get((pair[1], pair[0]), 0),
            },
        ))

    # (d) Elevated after-hours C-II activity (>5 after-hours C-II administrations per clinician)
    c2_admin_result = await db.execute(
        select(Administration).where(
            Administration.facility_id == facility_id,
            Administration.administered_at >= since,
            Administration.was_held == False,  # noqa: E712
            Administration.was_refused == False,  # noqa: E712
            Administration.medication_id.in_(
                select(Medication.id).where(
                    Medication.facility_id == facility_id,
                    Medication.dea_schedule == "C-II",
                    Medication.is_active == True,  # noqa: E712
                )
            ),
        )
    )
    after_hours_by_clinician: dict[UUID, int] = {}
    for admin in c2_admin_result.scalars().all():
        if _is_after_hours(admin.administered_at):
            after_hours_by_clinician[admin.administered_by] = (
                after_hours_by_clinician.get(admin.administered_by, 0) + 1
            )

    for clinician_id, count in after_hours_by_clinician.items():
        if count >= 5:
            flags.append(DiversionAnomalyFlag(
                clinician_id=clinician_id,
                clinician_name=None,
                medication_rxcui=None,
                medication_name=None,
                anomaly_type="after_hours_c2",
                description=(
                    f"{count} after-hours C-II administrations in {days} days "
                    f"(22:00–06:00 UTC)"
                ),
                metric_value=float(count),
                threshold=5.0,
                evidence={
                    "after_hours_c2_count": int(count),
                    "days": days,
                },
            ))

    return flags


# ---------------------------------------------------------------------------
# Diversion Summary
# ---------------------------------------------------------------------------

@router.get("/diversion-summary", response_model=DiversionSummaryRead)
async def get_diversion_summary(
    days: int = Query(30, ge=1, le=365, description="Lookback window in days"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(DIVERSION_ANALYTICS_ROLES),
):
    """Facility-scoped diversion KPI rollup."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    since = datetime.now(timezone.utc) - timedelta(days=days)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Non-org_admin/super_admin must hold an active same-facility role
        role = ctx.get("role")
        if role not in ("org_admin", "super_admin"):
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        # C-II & override-elevated administrations
        c2_result = await db.execute(
            select(func.count(Administration.id)).where(
                Administration.facility_id == facility_id,
                Administration.administered_at >= since,
                Administration.was_held == False,  # noqa: E712
                Administration.was_refused == False,  # noqa: E712
                or_(
                    Administration.medication_id.in_(
                        select(Medication.id).where(
                            Medication.facility_id == facility_id,
                            Medication.dea_schedule == "C-II",
                            Medication.is_active == True,  # noqa: E712
                        )
                    ),
                    Administration.override_id.is_not(None),
                ),
            )
        )
        total_c2 = c2_result.scalar_one() or 0

        # Override-elevated administrations (subset with override_id set)
        override_result = await db.execute(
            select(func.count(Administration.id)).where(
                Administration.facility_id == facility_id,
                Administration.administered_at >= since,
                Administration.was_held == False,  # noqa: E712
                Administration.was_refused == False,  # noqa: E712
                Administration.override_id.is_not(None),
            )
        )
        total_override_elevated = override_result.scalar_one() or 0

        # After-hours C-II administrations (incl. override-elevated)
        after_hours_result = await db.execute(
            select(Administration).where(
                Administration.facility_id == facility_id,
                Administration.administered_at >= since,
                Administration.was_held == False,  # noqa: E712
                Administration.was_refused == False,  # noqa: E712
                or_(
                    Administration.medication_id.in_(
                        select(Medication.id).where(
                            Medication.facility_id == facility_id,
                            Medication.dea_schedule == "C-II",
                            Medication.is_active == True,  # noqa: E712
                        )
                    ),
                    Administration.override_id.is_not(None),
                ),
            )
        )
        after_hours_c2 = 0
        for admin in after_hours_result.scalars().all():
            if _is_after_hours(admin.administered_at):
                after_hours_c2 += 1

        # Waste events & total wasted quantity
        waste_count_result = await db.execute(
            select(func.count(NarcoticWasteEvent.id)).where(
                NarcoticWasteEvent.facility_id == facility_id,
                NarcoticWasteEvent.created_at >= since,
            )
        )
        total_waste_events = waste_count_result.scalar_one() or 0

        waste_qty_result = await db.execute(
            select(func.coalesce(func.sum(NarcoticWasteEvent.waste_amount), 0)).where(
                NarcoticWasteEvent.facility_id == facility_id,
                NarcoticWasteEvent.created_at >= since,
            )
        )
        total_wasted_quantity = float(waste_qty_result.scalar_one() or 0)

        # Unresolved shift discrepancies & cumulative delta
        disc_count_result = await db.execute(
            select(func.count(NarcoticShiftCount.id)).where(
                NarcoticShiftCount.facility_id == facility_id,
                NarcoticShiftCount.created_at >= since,
                NarcoticShiftCount.discrepancy_status == "unresolved",
            )
        )
        unresolved_discrepancies = disc_count_result.scalar_one() or 0

        disc_delta_result = await db.execute(
            select(func.coalesce(func.sum(NarcoticShiftCount.discrepancy_delta), 0)).where(
                NarcoticShiftCount.facility_id == facility_id,
                NarcoticShiftCount.created_at >= since,
                NarcoticShiftCount.discrepancy_status == "unresolved",
            )
        )
        cumulative_delta = float(disc_delta_result.scalar_one() or 0)

        # Active controlled overrides
        override_result = await db.execute(
            select(func.count(ControlledOverride.id)).where(
                ControlledOverride.facility_id == facility_id,
                ControlledOverride.is_active == True,  # noqa: E712
                or_(
                    ControlledOverride.expires_at.is_(None),
                    ControlledOverride.expires_at > func.now(),
                ),
            )
        )
        active_overrides = override_result.scalar_one() or 0

        # Open diversion alerts (strictly "open", disjoint from investigating)
        alerts_result = await db.execute(
            select(func.count(DiversionAlert.id)).where(
                DiversionAlert.facility_id == facility_id,
                DiversionAlert.status == "open",
            )
        )
        open_alerts = alerts_result.scalar_one() or 0

        investigating_result = await db.execute(
            select(func.count(DiversionAlert.id)).where(
                DiversionAlert.facility_id == facility_id,
                DiversionAlert.status == "investigating",
            )
        )
        investigating_alerts = investigating_result.scalar_one() or 0

        return DiversionSummaryRead(
            facility_id=facility_id,
            days=days,
            total_c2_administrations=int(total_c2),
            total_override_elevated_administrations=int(total_override_elevated),
            after_hours_c2_count=after_hours_c2,
            total_waste_events=int(total_waste_events),
            total_wasted_quantity=total_wasted_quantity,
            unresolved_shift_discrepancies=int(unresolved_discrepancies),
            cumulative_discrepancy_delta=cumulative_delta,
            active_controlled_overrides=int(active_overrides),
            open_diversion_alerts=int(open_alerts),
            investigating_diversion_alerts=int(investigating_alerts),
        )


# ---------------------------------------------------------------------------
# Diversion Trends
# ---------------------------------------------------------------------------

@router.get("/diversion-trends", response_model=DiversionTrendsRead)
async def get_diversion_trends(
    days: int = Query(30, ge=1, le=365, description="Lookback window in days"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(DIVERSION_ANALYTICS_ROLES),
):
    """Chronological daily diversion trend buckets for dashboard charts."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    since = datetime.now(timezone.utc) - timedelta(days=days)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        role = ctx.get("role")
        if role not in ("org_admin", "super_admin"):
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        # Build daily buckets
        buckets: dict[date, DiversionTrendEntry] = {}
        for i in range(days):
            d = (datetime.now(timezone.utc) - timedelta(days=days - 1 - i)).date()
            buckets[d] = DiversionTrendEntry(date=d)

        # Pre-fetch C-II medication IDs for this facility (eliminates per-row N+1)
        c2_med_ids_result = await db.execute(
            select(Medication.id).where(
                Medication.facility_id == facility_id,
                Medication.dea_schedule == "C-II",
                Medication.is_active == True,  # noqa: E712
            )
        )
        c2_med_ids: set[UUID] = {row[0] for row in c2_med_ids_result.all()}

        # Administrations
        admin_result = await db.execute(
            select(Administration).where(
                Administration.facility_id == facility_id,
                Administration.administered_at >= since,
                Administration.was_held == False,  # noqa: E712
                Administration.was_refused == False,  # noqa: E712
            )
        )
        for admin in admin_result.scalars().all():
            d = admin.administered_at.astimezone(timezone.utc).date()
            if d in buckets:
                entry = buckets[d]
                is_c2_or_override = admin.medication_id in c2_med_ids or admin.override_id is not None
                if is_c2_or_override and _is_after_hours(admin.administered_at):
                    entry.after_hours_c2 += 1
                if is_c2_or_override:
                    entry.c2_administrations += 1

        # Waste events
        waste_result = await db.execute(
            select(NarcoticWasteEvent).where(
                NarcoticWasteEvent.facility_id == facility_id,
                NarcoticWasteEvent.created_at >= since,
            )
        )
        for waste in waste_result.scalars().all():
            d = waste.created_at.astimezone(timezone.utc).date()
            if d in buckets:
                buckets[d].waste_events += 1

        # Discrepancies flagged
        disc_result = await db.execute(
            select(NarcoticShiftCount).where(
                NarcoticShiftCount.facility_id == facility_id,
                NarcoticShiftCount.created_at >= since,
                NarcoticShiftCount.discrepancy_status == "unresolved",
            )
        )
        for disc in disc_result.scalars().all():
            d = disc.created_at.astimezone(timezone.utc).date()
            if d in buckets:
                buckets[d].discrepancies_flagged += 1

        return DiversionTrendsRead(
            facility_id=facility_id,
            days=days,
            buckets=list(buckets.values()),
        )


# ---------------------------------------------------------------------------
# Diversion Anomalies
# ---------------------------------------------------------------------------

@router.get("/diversion-anomalies", response_model=DiversionAnomaliesRead)
async def get_diversion_anomalies(
    days: int = Query(30, ge=1, le=365, description="Lookback window in days"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(DIVERSION_ANALYTICS_ROLES),
):
    """Deterministic, explainable anomaly detection for diversion indicators."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    since = datetime.now(timezone.utc) - timedelta(days=days)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        role = ctx.get("role")
        if role not in ("org_admin", "super_admin"):
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        flags = await _compute_diversion_anomalies(db, facility_id, days, since)

        return DiversionAnomaliesRead(
            facility_id=facility_id,
            days=days,
            flags=flags,
        )


# ---------------------------------------------------------------------------
# Diversion Alert Scan
# ---------------------------------------------------------------------------

@router.post("/diversion-alerts/scan", response_model=DiversionAlertScanResponse)
async def scan_diversion_alerts(
    scan_request: DiversionAlertScanRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(DIVERSION_ANALYTICS_ROLES),
):
    """Evaluate anomalies and idempotently stage new `open` diversion alerts."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    days = scan_request.days
    since = datetime.now(timezone.utc) - timedelta(days=days)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        role = ctx.get("role")
        if role not in ("org_admin", "super_admin"):
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        alerts_created = 0
        alerts_skipped = 0

        # Get anomalies (no nested apply_audit_context here)
        flags = await _compute_diversion_anomalies(db, facility_id, days, since)

        for flag in flags:
            # Determine alert_type and severity from anomaly_type
            alert_type = flag.anomaly_type
            if flag.metric_value >= flag.threshold * 3:
                severity = "critical"
            elif flag.metric_value >= flag.threshold * 2:
                severity = "high"
            elif flag.metric_value >= flag.threshold * 1.5:
                severity = "medium"
            else:
                severity = "low"

            # Idempotency: check if an identical open alert already exists
            existing = await db.execute(
                select(DiversionAlert).where(
                    DiversionAlert.facility_id == facility_id,
                    DiversionAlert.alert_type == alert_type,
                    DiversionAlert.subject_clinician_id == flag.clinician_id,
                    DiversionAlert.medication_rxcui == flag.medication_rxcui,
                    DiversionAlert.status == "open",
                    DiversionAlert.created_at >= since,
                )
            )
            if existing.scalar_one_or_none():
                alerts_skipped += 1
                continue

            alert = DiversionAlert(
                id=uuid4(),
                facility_id=facility_id,
                alert_type=alert_type,
                severity=severity,
                subject_clinician_id=flag.clinician_id,
                medication_rxcui=flag.medication_rxcui,
                metric_payload_jsonb=flag.evidence,
                status="open",
                created_at=datetime.now(timezone.utc),
                updated_at=datetime.now(timezone.utc),
            )
            db.add(alert)
            alerts_created += 1

        await db.commit()

        return DiversionAlertScanResponse(
            facility_id=facility_id,
            days=days,
            alerts_created=alerts_created,
            alerts_skipped_duplicate=alerts_skipped,
        )


# ---------------------------------------------------------------------------
# List Diversion Alerts
# ---------------------------------------------------------------------------

@router.get("/diversion-alerts", response_model=DiversionAlertsListRead)
async def list_diversion_alerts(
    status_filter: str | None = Query(None, alias="status", description="Filter by status"),
    severity_filter: str | None = Query(None, alias="severity", description="Filter by severity"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(DIVERSION_ANALYTICS_ROLES),
):
    """List facility-scoped diversion alerts newest first."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        role = ctx.get("role")
        if role not in ("org_admin", "super_admin"):
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        query = select(DiversionAlert).where(DiversionAlert.facility_id == facility_id)
        if status_filter:
            query = query.where(DiversionAlert.status == status_filter)
        if severity_filter:
            query = query.where(DiversionAlert.severity == severity_filter)
        query = query.order_by(DiversionAlert.created_at.desc())
        result = await db.execute(query)
        alerts = result.scalars().all()

        return DiversionAlertsListRead(
            facility_id=facility_id,
            alerts=[
                DiversionAlertRead(
                    id=alert.id,
                    facility_id=alert.facility_id,
                    alert_type=alert.alert_type,
                    severity=alert.severity,
                    subject_clinician_id=alert.subject_clinician_id,
                    medication_rxcui=alert.medication_rxcui,
                    metric_payload_jsonb=alert.metric_payload_jsonb,
                    status=alert.status,
                    reviewed_by=alert.reviewed_by,
                    reviewed_at=alert.reviewed_at.isoformat() if alert.reviewed_at else None,
                    review_notes=alert.review_notes,
                    created_at=alert.created_at.isoformat(),
                    updated_at=alert.updated_at.isoformat(),
                )
                for alert in alerts
            ],
        )


# ---------------------------------------------------------------------------
# Review Diversion Alert
# ---------------------------------------------------------------------------

@router.patch("/diversion-alerts/{alert_id}/review", response_model=DiversionAlertReviewResponse)
async def review_diversion_alert(
    alert_id: UUID,
    review: DiversionAlertReviewRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(DIVERSION_ANALYTICS_ROLES),
):
    """Transition alert status, deriving reviewed_by from ctx."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        role = ctx.get("role")
        if role not in ("org_admin", "super_admin"):
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        result = await db.execute(
            select(DiversionAlert).where(
                DiversionAlert.id == alert_id,
                DiversionAlert.facility_id == facility_id,
            )
        )
        alert = result.scalar_one_or_none()
        if not alert:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Diversion alert not found",
            )

        valid_statuses = {"investigating", "dismissed", "escalated_dea"}
        if review.status not in valid_statuses:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid status. Must be one of: {', '.join(sorted(valid_statuses))}",
            )

        alert.status = review.status
        alert.reviewed_by = UUID(user_id_raw)
        alert.reviewed_at = datetime.now(timezone.utc)
        alert.review_notes = review.review_notes
        alert.updated_at = datetime.now(timezone.utc)

        await db.commit()
        await db.refresh(alert)

        return DiversionAlertReviewResponse(
            alert_id=alert.id,
            status=alert.status,
            reviewed_by=alert.reviewed_by,
            reviewed_at=alert.reviewed_at.isoformat(),
            review_notes=alert.review_notes,
        )
