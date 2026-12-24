# backend/app/api/v1/clinical_libraries.py
# Symphony (care-platform) — Track 2 (Migration 041):
# Clinical Order Libraries (Corporate-first inheritable), Custom Clinical Dropdowns,
# and Liberal Timing / Missouri CSR PRN helper utilities.

import json
from datetime import datetime, timezone
from typing import Any, List, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import AuthContext, get_current_context
from backend.app.db.session import apply_audit_context, get_db
from backend.app.models.core_audit import LedgerEntry

router = APIRouter(prefix="/api/v1/clinical-libraries", tags=["clinical-libraries"])

VALID_CATEGORIES = {"medication", "prn", "treatment", "sliding_scale", "supplement"}
VALID_TIMING_MODES = {"standard", "liberal", "strict_time_critical"}
VALID_LIST_TYPES = {
    "hold_reason",
    "prn_indication",
    "refusal_reason",
    "late_reason",
    "waste_reason",
    "route",
    "administration_site",
}

CORP_LIBRARY_ADMIN_ROLES = {"corp_admin", "org_admin", "super_admin", "platform_super_admin", "platform_impl"}
FACILITY_LIBRARY_ADMIN_ROLES = CORP_LIBRARY_ADMIN_ROLES | {"director_nursing", "don", "facility_admin", "executive_director"}
CLINICAL_READ_ROLES = FACILITY_LIBRARY_ADMIN_ROLES | {"rn", "lpn", "np", "pa", "md", "do", "rph", "med_aide", "qma", "pharm_tech", "pharmacy_tech"}


# ---------------------------------------------------------------------------
# Shared Timing & Missouri CSR Validation Helpers (imported by emar.py & tests)
# ---------------------------------------------------------------------------


DEFAULT_PASS_TIME_BUCKETS: list[dict[str, str]] = [
    {"id": "am", "label": "AM", "start": "06:00", "end": "10:59"},
    {"id": "midday", "label": "Midday", "start": "11:00", "end": "15:59"},
    {"id": "pm", "label": "PM", "start": "16:00", "end": "20:59"},
    {"id": "hs", "label": "HS", "start": "21:00", "end": "05:59"},
]

DEFAULT_TIMING_WINDOWS: dict[str, dict[str, int]] = {
    "standard": {"before_min": 60, "after_min": 60},
    "liberal": {"before_min": 120, "after_min": 120},
    "strict_time_critical": {"before_min": 30, "after_min": 30},
}

VALID_LIBRARY_SOURCE_MODES = {"both", "corp_only", "facility_only"}


def resolve_order_timing_window(
    timing_mode: Optional[str],
    facility_early_grace: int = 60,
    facility_late_grace: int = 60,
    liberal_before: Optional[int] = None,
    liberal_after: Optional[int] = None,
    *,
    policy_timing_windows: Optional[dict[str, Any]] = None,
) -> tuple[int, int]:
    """Return (early_grace_minutes, late_grace_minutes) for an order's timing_mode.

    Per-order explicit liberal_before/after take precedence; otherwise pulls from
    the facility's effective `timing_windows` policy (falling back to defaults:
    standard=facility grace, liberal=±120m, strict_time_critical=±30m).
    """
    mode = (timing_mode or "standard").strip().lower()
    tw = policy_timing_windows or {}
    if mode == "liberal":
        win = tw.get("liberal") or DEFAULT_TIMING_WINDOWS["liberal"]
        default_b = int(win.get("before_min", 120))
        default_a = int(win.get("after_min", 120))
        return (
            int(liberal_before) if liberal_before is not None else default_b,
            int(liberal_after) if liberal_after is not None else default_a,
        )
    if mode == "strict_time_critical":
        win = tw.get("strict_time_critical") or DEFAULT_TIMING_WINDOWS["strict_time_critical"]
        default_b = int(win.get("before_min", 30))
        default_a = int(win.get("after_min", 30))
        return (
            int(liberal_before) if liberal_before is not None else default_b,
            int(liberal_after) if liberal_after is not None else default_a,
        )
    if "standard" in tw and isinstance(tw["standard"], dict):
        return (
            int(tw["standard"].get("before_min", facility_early_grace)),
            int(tw["standard"].get("after_min", facility_late_grace)),
        )
    return (int(facility_early_grace), int(facility_late_grace))


async def resolve_effective_clinical_policy(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID] = None,
) -> dict[str, Any]:
    """Resolve effective clinical pass policy (library_source_mode, pass_time_buckets, timing_windows)."""
    try:
        if facility_id is not None:
            res = await db.execute(
                text(
                    """
                    SELECT facility_id, inherit_from_corp, library_source_mode,
                           pass_time_buckets, timing_windows,
                           controlled_admin_witness_policy, updated_at
                    FROM core_emar.clinical_pass_policies
                    WHERE org_id = :org_id
                      AND (facility_id = :fac_id OR facility_id IS NULL)
                    ORDER BY CASE WHEN facility_id = :fac_id THEN 0 ELSE 1 END
                    """
                ),
                {"org_id": org_id, "fac_id": facility_id},
            )
        else:
            res = await db.execute(
                text(
                    """
                    SELECT facility_id, inherit_from_corp, library_source_mode,
                           pass_time_buckets, timing_windows,
                           controlled_admin_witness_policy, updated_at
                    FROM core_emar.clinical_pass_policies
                    WHERE org_id = :org_id AND facility_id IS NULL
                    LIMIT 1
                    """
                ),
                {"org_id": org_id},
            )
        rows = res.all()
    except Exception:
        rows = []

    fac_row = next((r for r in rows if r and r[0] is not None), None)
    corp_row = next((r for r in rows if r and r[0] is None), None)
    chosen = fac_row if (fac_row is not None and not bool(fac_row[1])) else (corp_row or fac_row)

    if chosen is None:
        return {
            "org_id": org_id,
            "facility_id": facility_id,
            "source": "default",
            "inherit_from_corp": True,
            "library_source_mode": "both",
            "use_shifts_as_pass_rounds": False,
            "pass_time_buckets": list(DEFAULT_PASS_TIME_BUCKETS),
            "timing_windows": dict(DEFAULT_TIMING_WINDOWS),
            "controlled_admin_witness_policy": "c2_only",
            "updated_at": None,
        }
    raw_windows = dict(chosen[4]) if isinstance(chosen[4], dict) and chosen[4] else dict(DEFAULT_TIMING_WINDOWS)
    use_shifts = bool(raw_windows.pop("use_shifts_as_pass_rounds", False))
    return {
        "org_id": org_id,
        "facility_id": facility_id,
        "source": "facility_override" if (fac_row is not None and chosen is fac_row and not bool(fac_row[1])) else "corporate_default",
        "inherit_from_corp": bool(chosen[1]) if fac_row is not None else True,
        "library_source_mode": str(chosen[2] or "both"),
        "use_shifts_as_pass_rounds": use_shifts,
        "pass_time_buckets": list(chosen[3]) if isinstance(chosen[3], list) and chosen[3] else list(DEFAULT_PASS_TIME_BUCKETS),
        "timing_windows": raw_windows if raw_windows else dict(DEFAULT_TIMING_WINDOWS),
        "controlled_admin_witness_policy": str(chosen[5] or "c2_only"),
        "updated_at": chosen[6],
    }


def validate_missouri_csr_prn_order(
    *,
    state_code: Optional[str],
    order_type: Optional[str],
    prn_max_frequency: Optional[str],
    prn_reason_for_admin: Optional[str],
    strict_prn_required: bool = False,
) -> None:
    """Enforce Missouri CSR (2026-06-30) PRN validation requiring both max frequency
    and reason for administration on all PRN orders in MO facilities."""
    if str(order_type or "").strip().lower() != "prn":
        return
    is_mo = str(state_code or "").strip().upper() == "MO"
    if not (is_mo or strict_prn_required):
        return
    if not (prn_max_frequency or "").strip() or not (prn_reason_for_admin or "").strip():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Missouri CSR (2026-06-30) requires PRN orders to specify both max frequency and reason for administration",
        )


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------


class ClinicalOrderTemplateRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: Optional[UUID] = None
    scope: str = "corporate"  # 'corporate' | 'facility'
    template_name: str
    category: str
    medication_name: str
    strength: Optional[str] = None
    dose: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    timing_mode: str = "standard"
    liberal_window_before_min: Optional[int] = None
    liberal_window_after_min: Optional[int] = None
    default_prn_indication: Optional[str] = None
    default_prn_max_frequency: Optional[str] = None
    hold_parameters_json: Optional[dict[str, Any]] = None
    instructions: Optional[str] = None
    is_active: bool = True
    created_by: Optional[UUID] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class ClinicalOrderTemplateCreate(BaseModel):
    scope: str = Field(default="facility", description="'corporate' or 'facility'")
    facility_id: Optional[UUID] = None
    template_name: str = Field(..., min_length=1, max_length=200)
    category: str = Field(default="medication")
    medication_name: str = Field(..., min_length=1, max_length=200)
    strength: Optional[str] = None
    dose: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    timing_mode: str = Field(default="standard")
    liberal_window_before_min: Optional[int] = Field(default=None, ge=5, le=360)
    liberal_window_after_min: Optional[int] = Field(default=None, ge=5, le=360)
    default_prn_indication: Optional[str] = None
    default_prn_max_frequency: Optional[str] = None
    hold_parameters_json: Optional[dict[str, Any]] = None
    instructions: Optional[str] = None


class ClinicalOrderTemplateUpdate(BaseModel):
    template_name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    category: Optional[str] = None
    medication_name: Optional[str] = None
    strength: Optional[str] = None
    dose: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    timing_mode: Optional[str] = None
    liberal_window_before_min: Optional[int] = Field(default=None, ge=5, le=360)
    liberal_window_after_min: Optional[int] = Field(default=None, ge=5, le=360)
    default_prn_indication: Optional[str] = None
    default_prn_max_frequency: Optional[str] = None
    hold_parameters_json: Optional[dict[str, Any]] = None
    instructions: Optional[str] = None
    is_active: Optional[bool] = None


class CustomDropdownOptionRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: Optional[UUID] = None
    scope: str = "corporate"  # 'corporate' | 'facility'
    list_type: str
    code: str
    label: str
    sort_order: int = 100
    requires_note: bool = False
    is_active: bool = True
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class CustomDropdownOptionCreate(BaseModel):
    scope: str = Field(default="facility", description="'corporate' or 'facility'")
    facility_id: Optional[UUID] = None
    list_type: str
    code: Optional[str] = None
    label: str = Field(..., min_length=1, max_length=200)
    sort_order: int = 100
    requires_note: bool = False


class CustomDropdownOptionUpdate(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=200)
    sort_order: Optional[int] = None
    requires_note: Optional[bool] = None
    is_active: Optional[bool] = None


class ClinicalPassPolicyRead(BaseModel):
    org_id: UUID
    facility_id: Optional[UUID] = None
    source: str = "default"
    inherit_from_corp: bool = True
    library_source_mode: str = "both"
    use_shifts_as_pass_rounds: bool = False
    pass_time_buckets: List[dict[str, Any]] = Field(default_factory=list)
    timing_windows: dict[str, dict[str, int]] = Field(default_factory=dict)
    controlled_admin_witness_policy: str = "c2_only"
    updated_at: Optional[datetime] = None


class ClinicalPassPolicyUpdate(BaseModel):
    scope: str = Field(default="facility", description="'corporate' or 'facility'")
    facility_id: Optional[UUID] = None
    inherit_from_corp: bool = False
    library_source_mode: str = "both"
    use_shifts_as_pass_rounds: bool = False
    pass_time_buckets: Optional[List[dict[str, Any]]] = None
    timing_windows: Optional[dict[str, dict[str, int]]] = None
    controlled_admin_witness_policy: Optional[str] = Field(
        None, description="'none' | 'c2_only' | 'all_controlled'"
    )


class CopyCorpItemsResponse(BaseModel):
    templates_copied: int = 0
    dropdowns_copied: int = 0


# ---------------------------------------------------------------------------
# RBAC Helpers
# ---------------------------------------------------------------------------


def _effective_role(ctx: AuthContext) -> str:
    if getattr(ctx.user, "is_platform_staff", False):
        pr = str(getattr(ctx.user, "platform_role", "") or "").strip().lower()
        if pr:
            return pr
    return str(getattr(ctx, "role", "") or "").strip().lower()


def _require_clinical_read(ctx: AuthContext) -> None:
    if _effective_role(ctx) not in CLINICAL_READ_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinical or admin role required to view clinical libraries.",
        )


def _require_library_write(ctx: AuthContext, *, is_corporate_scope: bool) -> None:
    role = _effective_role(ctx)
    if is_corporate_scope:
        if role not in CORP_LIBRARY_ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Corporate Admin or Symphony Platform Staff required to manage corporate clinical libraries.",
            )
    else:
        if role not in FACILITY_LIBRARY_ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="DON, Facility Admin, or Corporate Admin required to manage facility clinical libraries.",
            )


# ---------------------------------------------------------------------------
# Order Template Endpoints
# ---------------------------------------------------------------------------


@router.get("/templates", response_model=List[ClinicalOrderTemplateRead])
async def list_clinical_order_templates(
    facility_id: Optional[UUID] = Query(default=None),
    category: Optional[str] = Query(default=None),
    include_inactive: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return effective active order templates honoring the facility's library_source_mode."""
    _require_clinical_read(ctx)
    target_fac_id = facility_id or getattr(ctx, "facility_id", None)
    eff_policy = await resolve_effective_clinical_policy(db, ctx.org_id, target_fac_id)
    src_mode = str(eff_policy.get("library_source_mode", "both"))

    clauses = ["org_id = :org_id"]
    params: dict[str, Any] = {"org_id": ctx.org_id}
    if not include_inactive:
        clauses.append("is_active = TRUE")
    if target_fac_id is not None:
        if src_mode == "corp_only":
            clauses.append("facility_id IS NULL")
        elif src_mode == "facility_only":
            clauses.append("facility_id = :fac_id")
            params["fac_id"] = target_fac_id
        else:
            clauses.append("(facility_id IS NULL OR facility_id = :fac_id)")
            params["fac_id"] = target_fac_id
    else:
        clauses.append("facility_id IS NULL")
    if category:
        clauses.append("category = :cat")
        params["cat"] = category.strip().lower()

    where_sql = " AND ".join(clauses)
    res = await db.execute(
        text(
            f"""
            SELECT
                id, org_id, facility_id, template_name, category,
                medication_name, strength, dose, route, frequency,
                timing_mode, liberal_window_before_min, liberal_window_after_min,
                default_prn_indication, default_prn_max_frequency,
                hold_parameters_json, instructions, is_active,
                created_by, created_at, updated_at
            FROM core_emar.clinical_order_templates
            WHERE {where_sql}
            ORDER BY
                CASE WHEN facility_id IS NULL THEN 0 ELSE 1 END,
                category ASC,
                template_name ASC
            """
        ),
        params,
    )
    items: List[ClinicalOrderTemplateRead] = []
    for row in res.all():
        fid = UUID(str(row[2])) if row[2] else None
        items.append(
            ClinicalOrderTemplateRead(
                id=UUID(str(row[0])),
                org_id=UUID(str(row[1])),
                facility_id=fid,
                scope="facility" if fid else "corporate",
                template_name=row[3],
                category=row[4],
                medication_name=row[5],
                strength=row[6],
                dose=row[7],
                route=row[8],
                frequency=row[9],
                timing_mode=row[10],
                liberal_window_before_min=row[11],
                liberal_window_after_min=row[12],
                default_prn_indication=row[13],
                default_prn_max_frequency=row[14],
                hold_parameters_json=row[15],
                instructions=row[16],
                is_active=bool(row[17]),
                created_by=UUID(str(row[18])) if row[18] else None,
                created_at=row[19],
                updated_at=row[20],
            )
        )
    return items


@router.post("/templates", response_model=ClinicalOrderTemplateRead, status_code=status.HTTP_201_CREATED)
async def create_clinical_order_template(
    payload: ClinicalOrderTemplateCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a Corporate-wide (facility_id=NULL) or Facility-specific clinical order template."""
    scope_clean = (payload.scope or "facility").strip().lower()
    is_corp = scope_clean == "corporate"
    _require_library_write(ctx, is_corporate_scope=is_corp)

    cat = payload.category.strip().lower()
    if cat not in VALID_CATEGORIES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid category '{cat}'.")
    t_mode = payload.timing_mode.strip().lower()
    if t_mode not in VALID_TIMING_MODES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid timing_mode '{t_mode}'.")

    target_fac_id: Optional[UUID] = None if is_corp else (payload.facility_id or getattr(ctx, "facility_id", None))
    if not is_corp and target_fac_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="facility_id required for facility-scoped template.")

    tid = uuid4()
    now = datetime.now(timezone.utc)
    hold_json = json.dumps(payload.hold_parameters_json) if payload.hold_parameters_json is not None else None

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(target_fac_id) if target_fac_id else None,
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_emar.clinical_order_templates (
                    id, org_id, facility_id, template_name, category,
                    medication_name, strength, dose, route, frequency,
                    timing_mode, liberal_window_before_min, liberal_window_after_min,
                    default_prn_indication, default_prn_max_frequency,
                    hold_parameters_json, instructions, is_active,
                    created_by, created_at, updated_at
                )
                VALUES (
                    :id, :org_id, :fac_id, :template_name, :category,
                    :med_name, :strength, :dose, :route, :freq,
                    :timing_mode, :win_before, :win_after,
                    :prn_ind, :prn_max,
                    CAST(:hold_json AS jsonb), :instructions, TRUE,
                    :created_by, :now, :now
                )
                """
            ),
            {
                "id": tid,
                "org_id": ctx.org_id,
                "fac_id": target_fac_id,
                "template_name": payload.template_name.strip(),
                "category": cat,
                "med_name": payload.medication_name.strip(),
                "strength": (payload.strength or "").strip() or None,
                "dose": (payload.dose or "").strip() or None,
                "route": (payload.route or "").strip() or None,
                "freq": (payload.frequency or "").strip() or None,
                "timing_mode": t_mode,
                "win_before": payload.liberal_window_before_min,
                "win_after": payload.liberal_window_after_min,
                "prn_ind": (payload.default_prn_indication or "").strip() or None,
                "prn_max": (payload.default_prn_max_frequency or "").strip() or None,
                "hold_json": hold_json,
                "instructions": (payload.instructions or "").strip() or None,
                "created_by": ctx.user_id,
                "now": now,
            },
        )
        db.add(
            LedgerEntry(
                event_type="clinical_order_template_created",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=target_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.clinical_order_templates",
                record_id=tid,
                operation="INSERT",
                new_values={
                    "template_id": str(tid),
                    "scope": "corporate" if is_corp else "facility",
                    "template_name": payload.template_name.strip(),
                    "timing_mode": t_mode,
                },
            )
        )
        await db.commit()

    return ClinicalOrderTemplateRead(
        id=tid,
        org_id=ctx.org_id,
        facility_id=target_fac_id,
        scope="corporate" if is_corp else "facility",
        template_name=payload.template_name.strip(),
        category=cat,
        medication_name=payload.medication_name.strip(),
        strength=(payload.strength or "").strip() or None,
        dose=(payload.dose or "").strip() or None,
        route=(payload.route or "").strip() or None,
        frequency=(payload.frequency or "").strip() or None,
        timing_mode=t_mode,
        liberal_window_before_min=payload.liberal_window_before_min,
        liberal_window_after_min=payload.liberal_window_after_min,
        default_prn_indication=(payload.default_prn_indication or "").strip() or None,
        default_prn_max_frequency=(payload.default_prn_max_frequency or "").strip() or None,
        hold_parameters_json=payload.hold_parameters_json,
        instructions=(payload.instructions or "").strip() or None,
        is_active=True,
        created_by=ctx.user_id,
        created_at=now,
        updated_at=now,
    )


@router.patch("/templates/{template_id}", response_model=ClinicalOrderTemplateRead)
async def update_clinical_order_template(
    template_id: UUID,
    payload: ClinicalOrderTemplateUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update a clinical order template (scope-aware Admin/DON RBAC)."""
    res = await db.execute(
        text(
            """
            SELECT id, org_id, facility_id, template_name, category,
                   medication_name, strength, dose, route, frequency,
                   timing_mode, liberal_window_before_min, liberal_window_after_min,
                   default_prn_indication, default_prn_max_frequency,
                   hold_parameters_json, instructions, is_active, created_by, created_at
            FROM core_emar.clinical_order_templates
            WHERE id = :tid
            """
        ),
        {"tid": template_id},
    )
    row = res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order template not found")

    fid = UUID(str(row[2])) if row[2] else None
    is_corp = fid is None
    _require_library_write(ctx, is_corporate_scope=is_corp)

    new_cat = payload.category.strip().lower() if payload.category is not None else str(row[4])
    if new_cat not in VALID_CATEGORIES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid category '{new_cat}'.")
    new_tm = payload.timing_mode.strip().lower() if payload.timing_mode is not None else str(row[10])
    if new_tm not in VALID_TIMING_MODES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid timing_mode '{new_tm}'.")

    new_name = payload.template_name.strip() if payload.template_name is not None else str(row[3])
    new_med = payload.medication_name.strip() if payload.medication_name is not None else str(row[5])
    new_strength = (payload.strength.strip() or None) if payload.strength is not None else row[6]
    new_dose = (payload.dose.strip() or None) if payload.dose is not None else row[7]
    new_route = (payload.route.strip() or None) if payload.route is not None else row[8]
    new_freq = (payload.frequency.strip() or None) if payload.frequency is not None else row[9]
    new_wb = payload.liberal_window_before_min if payload.liberal_window_before_min is not None else row[11]
    new_wa = payload.liberal_window_after_min if payload.liberal_window_after_min is not None else row[12]
    new_ind = (payload.default_prn_indication.strip() or None) if payload.default_prn_indication is not None else row[13]
    new_max = (payload.default_prn_max_frequency.strip() or None) if payload.default_prn_max_frequency is not None else row[14]
    new_hold = payload.hold_parameters_json if payload.hold_parameters_json is not None else row[15]
    new_inst = (payload.instructions.strip() or None) if payload.instructions is not None else row[16]
    new_active = payload.is_active if payload.is_active is not None else bool(row[17])
    now = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(row[1]),
        facility_id=str(fid) if fid else None,
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_emar.clinical_order_templates
                SET template_name = :name, category = :cat, medication_name = :med,
                    strength = :strength, dose = :dose, route = :route, frequency = :freq,
                    timing_mode = :tm, liberal_window_before_min = :wb, liberal_window_after_min = :wa,
                    default_prn_indication = :ind, default_prn_max_frequency = :max_f,
                    hold_parameters_json = CAST(:hold_json AS jsonb), instructions = :inst,
                    is_active = :active, updated_at = :now
                WHERE id = :tid
                """
            ),
            {
                "name": new_name, "cat": new_cat, "med": new_med,
                "strength": new_strength, "dose": new_dose, "route": new_route, "freq": new_freq,
                "tm": new_tm, "wb": new_wb, "wa": new_wa, "ind": new_ind, "max_f": new_max,
                "hold_json": json.dumps(new_hold) if new_hold is not None else None,
                "inst": new_inst, "active": new_active, "now": now, "tid": template_id,
            },
        )
        db.add(
            LedgerEntry(
                event_type="clinical_order_template_updated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=UUID(str(row[1])),
                facility_id=fid,
                source_channel=ctx.source_channel,
                table_name="core_emar.clinical_order_templates",
                record_id=template_id,
                operation="UPDATE",
                new_values={"template_name": new_name, "timing_mode": new_tm, "is_active": new_active},
            )
        )
        await db.commit()

    return ClinicalOrderTemplateRead(
        id=template_id,
        org_id=UUID(str(row[1])),
        facility_id=fid,
        scope="corporate" if is_corp else "facility",
        template_name=new_name,
        category=new_cat,
        medication_name=new_med,
        strength=new_strength,
        dose=new_dose,
        route=new_route,
        frequency=new_freq,
        timing_mode=new_tm,
        liberal_window_before_min=new_wb,
        liberal_window_after_min=new_wa,
        default_prn_indication=new_ind,
        default_prn_max_frequency=new_max,
        hold_parameters_json=new_hold,
        instructions=new_inst,
        is_active=new_active,
        created_by=UUID(str(row[18])) if row[18] else None,
        created_at=row[19],
        updated_at=now,
    )


@router.delete("/templates/{template_id}", status_code=status.HTTP_200_OK)
async def deactivate_clinical_order_template(
    template_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Soft-deactivate a clinical order template."""
    res = await db.execute(
        text("SELECT org_id, facility_id, template_name FROM core_emar.clinical_order_templates WHERE id = :tid"),
        {"tid": template_id},
    )
    row = res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order template not found")
    fid = UUID(str(row[1])) if row[1] else None
    _require_library_write(ctx, is_corporate_scope=(fid is None))

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(row[0]),
        facility_id=str(fid) if fid else None,
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text("UPDATE core_emar.clinical_order_templates SET is_active = FALSE, updated_at = NOW() WHERE id = :tid"),
            {"tid": template_id},
        )
        db.add(
            LedgerEntry(
                event_type="clinical_order_template_deactivated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=UUID(str(row[0])),
                facility_id=fid,
                source_channel=ctx.source_channel,
                table_name="core_emar.clinical_order_templates",
                record_id=template_id,
                operation="UPDATE",
                new_values={"template_name": row[2], "is_active": False},
            )
        )
        await db.commit()
    return {"id": str(template_id), "is_active": False}


# ---------------------------------------------------------------------------
# Custom Dropdown Option Endpoints
# ---------------------------------------------------------------------------


@router.get("/dropdowns", response_model=List[CustomDropdownOptionRead])
async def list_custom_dropdowns(
    list_type: Optional[str] = Query(default=None),
    facility_id: Optional[UUID] = Query(default=None),
    include_inactive: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return merged Corporate + Facility active clinical dropdown options honoring library_source_mode."""
    _require_clinical_read(ctx)
    target_fac_id = facility_id or getattr(ctx, "facility_id", None)
    eff_policy = await resolve_effective_clinical_policy(db, ctx.org_id, target_fac_id)
    src_mode = str(eff_policy.get("library_source_mode", "both"))

    clauses = ["org_id = :org_id"]
    params: dict[str, Any] = {"org_id": ctx.org_id}
    if not include_inactive:
        clauses.append("is_active = TRUE")
    if target_fac_id is not None:
        if src_mode == "corp_only":
            clauses.append("facility_id IS NULL")
        elif src_mode == "facility_only":
            clauses.append("facility_id = :fac_id")
            params["fac_id"] = target_fac_id
        else:
            clauses.append("(facility_id IS NULL OR facility_id = :fac_id)")
            params["fac_id"] = target_fac_id
    else:
        clauses.append("facility_id IS NULL")
    if list_type:
        lt = list_type.strip().lower()
        if lt not in VALID_LIST_TYPES:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid list_type '{lt}'.")
        clauses.append("list_type = :lt")
        params["lt"] = lt

    where_sql = " AND ".join(clauses)
    res = await db.execute(
        text(
            f"""
            SELECT id, org_id, facility_id, list_type, code, label, sort_order, requires_note, is_active, created_at, updated_at
            FROM core_emar.custom_dropdown_options
            WHERE {where_sql}
            ORDER BY sort_order ASC, label ASC
            """
        ),
        params,
    )
    items: List[CustomDropdownOptionRead] = []
    for row in res.all():
        fid = UUID(str(row[2])) if row[2] else None
        items.append(
            CustomDropdownOptionRead(
                id=UUID(str(row[0])),
                org_id=UUID(str(row[1])),
                facility_id=fid,
                scope="facility" if fid else "corporate",
                list_type=row[3],
                code=row[4],
                label=row[5],
                sort_order=int(row[6] or 100),
                requires_note=bool(row[7]),
                is_active=bool(row[8]),
                created_at=row[9],
                updated_at=row[10],
            )
        )
    return items


@router.post("/dropdowns", response_model=CustomDropdownOptionRead, status_code=status.HTTP_201_CREATED)
async def create_custom_dropdown(
    payload: CustomDropdownOptionCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a Corporate-wide or Facility-specific custom clinical dropdown option."""
    scope_clean = (payload.scope or "facility").strip().lower()
    is_corp = scope_clean == "corporate"
    _require_library_write(ctx, is_corporate_scope=is_corp)

    lt = payload.list_type.strip().lower()
    if lt not in VALID_LIST_TYPES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid list_type '{lt}'.")

    target_fac_id: Optional[UUID] = None if is_corp else (payload.facility_id or getattr(ctx, "facility_id", None))
    if not is_corp and target_fac_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="facility_id required for facility-scoped dropdown option.")

    raw_code = (payload.code or payload.label).strip().upper()
    code = "_".join("".join(ch if ch.isalnum() else " " for ch in raw_code).split())[:48] or f"OPT_{str(uuid4())[:6].upper()}"
    oid = uuid4()
    now = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(target_fac_id) if target_fac_id else None,
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_emar.custom_dropdown_options (
                    id, org_id, facility_id, list_type, code, label, sort_order, requires_note, is_active, created_at, updated_at
                )
                VALUES (
                    :id, :org_id, :fac_id, :lt, :code, :label, :sort_order, :req_note, TRUE, :now, :now
                )
                """
            ),
            {
                "id": oid,
                "org_id": ctx.org_id,
                "fac_id": target_fac_id,
                "lt": lt,
                "code": code,
                "label": payload.label.strip(),
                "sort_order": payload.sort_order,
                "req_note": payload.requires_note,
                "now": now,
            },
        )
        db.add(
            LedgerEntry(
                event_type="custom_dropdown_created",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=target_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.custom_dropdown_options",
                record_id=oid,
                operation="INSERT",
                new_values={"list_type": lt, "code": code, "label": payload.label.strip(), "scope": "corporate" if is_corp else "facility"},
            )
        )
        await db.commit()

    return CustomDropdownOptionRead(
        id=oid,
        org_id=ctx.org_id,
        facility_id=target_fac_id,
        scope="corporate" if is_corp else "facility",
        list_type=lt,
        code=code,
        label=payload.label.strip(),
        sort_order=payload.sort_order,
        requires_note=payload.requires_note,
        is_active=True,
        created_at=now,
        updated_at=now,
    )


@router.patch("/dropdowns/{option_id}", response_model=CustomDropdownOptionRead)
async def update_custom_dropdown(
    option_id: UUID,
    payload: CustomDropdownOptionUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update a custom dropdown option."""
    res = await db.execute(
        text(
            """
            SELECT id, org_id, facility_id, list_type, code, label, sort_order, requires_note, is_active, created_at
            FROM core_emar.custom_dropdown_options
            WHERE id = :oid
            """
        ),
        {"oid": option_id},
    )
    row = res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dropdown option not found")

    fid = UUID(str(row[2])) if row[2] else None
    is_corp = fid is None
    _require_library_write(ctx, is_corporate_scope=is_corp)

    new_label = payload.label.strip() if payload.label is not None else str(row[5])
    new_sort = payload.sort_order if payload.sort_order is not None else int(row[6] or 100)
    new_req = payload.requires_note if payload.requires_note is not None else bool(row[7])
    new_active = payload.is_active if payload.is_active is not None else bool(row[8])
    now = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(row[1]),
        facility_id=str(fid) if fid else None,
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_emar.custom_dropdown_options
                SET label = :label, sort_order = :sort_order, requires_note = :req_note,
                    is_active = :active, updated_at = :now
                WHERE id = :oid
                """
            ),
            {"label": new_label, "sort_order": new_sort, "req_note": new_req, "active": new_active, "now": now, "oid": option_id},
        )
        db.add(
            LedgerEntry(
                event_type="custom_dropdown_updated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=UUID(str(row[1])),
                facility_id=fid,
                source_channel=ctx.source_channel,
                table_name="core_emar.custom_dropdown_options",
                record_id=option_id,
                operation="UPDATE",
                new_values={"label": new_label, "sort_order": new_sort, "is_active": new_active},
            )
        )
        await db.commit()

    return CustomDropdownOptionRead(
        id=option_id,
        org_id=UUID(str(row[1])),
        facility_id=fid,
        scope="corporate" if is_corp else "facility",
        list_type=row[3],
        code=row[4],
        label=new_label,
        sort_order=new_sort,
        requires_note=new_req,
        is_active=new_active,
        created_at=row[9],
        updated_at=now,
    )


@router.delete("/dropdowns/{option_id}", status_code=status.HTTP_200_OK)
async def deactivate_custom_dropdown(
    option_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Soft-deactivate a custom dropdown option."""
    res = await db.execute(
        text("SELECT org_id, facility_id, label FROM core_emar.custom_dropdown_options WHERE id = :oid"),
        {"oid": option_id},
    )
    row = res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dropdown option not found")
    fid = UUID(str(row[1])) if row[1] else None
    _require_library_write(ctx, is_corporate_scope=(fid is None))

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(row[0]),
        facility_id=str(fid) if fid else None,
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text("UPDATE core_emar.custom_dropdown_options SET is_active = FALSE, updated_at = NOW() WHERE id = :oid"),
            {"oid": option_id},
        )
        db.add(
            LedgerEntry(
                event_type="custom_dropdown_deactivated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=UUID(str(row[0])),
                facility_id=fid,
                source_channel=ctx.source_channel,
                table_name="core_emar.custom_dropdown_options",
                record_id=option_id,
                operation="UPDATE",
                new_values={"label": row[2], "is_active": False},
            )
        )
        await db.commit()
    return {"id": str(option_id), "is_active": False}


# ---------------------------------------------------------------------------
# Clinical Pass Policy: Library Source Mode, Pass Time Buckets & Timing Windows
# ---------------------------------------------------------------------------


@router.get("/policy", response_model=ClinicalPassPolicyRead)
async def get_clinical_pass_policy(
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return effective clinical pass policy for Corporate HQ or an active FAC ID."""
    _require_clinical_read(ctx)
    target_fac_id = facility_id or getattr(ctx, "facility_id", None)
    eff = await resolve_effective_clinical_policy(db, ctx.org_id, target_fac_id)
    return ClinicalPassPolicyRead(**eff)


@router.put("/policy", response_model=ClinicalPassPolicyRead)
async def upsert_clinical_pass_policy(
    payload: ClinicalPassPolicyUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Save Corporate default or Facility override clinical pass policy."""
    is_corp = (payload.scope or "facility").strip().lower() == "corporate"
    _require_library_write(ctx, is_corporate_scope=is_corp)

    mode = (payload.library_source_mode or "both").strip().lower()
    if mode not in VALID_LIBRARY_SOURCE_MODES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid library_source_mode '{mode}'. Must be both, corp_only, or facility_only.",
        )

    witness_policy = (payload.controlled_admin_witness_policy or "c2_only").strip().lower()
    if witness_policy not in ("none", "c2_only", "all_controlled"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"Invalid controlled_admin_witness_policy '{witness_policy}'. "
                "Must be none, c2_only, or all_controlled."
            ),
        )

    target_fac_id: Optional[UUID] = None if is_corp else (payload.facility_id or getattr(ctx, "facility_id", None))
    if not is_corp and target_fac_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="facility_id required for facility policy.")

    buckets = payload.pass_time_buckets if payload.pass_time_buckets else list(DEFAULT_PASS_TIME_BUCKETS)
    windows: dict[str, Any] = dict(payload.timing_windows) if payload.timing_windows else dict(DEFAULT_TIMING_WINDOWS)
    windows_to_store = {**windows, "use_shifts_as_pass_rounds": bool(payload.use_shifts_as_pass_rounds)}
    now = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(target_fac_id) if target_fac_id else None,
        source_channel=ctx.source_channel,
    ):
        existing_res = await db.execute(
            text(
                """
                SELECT id FROM core_emar.clinical_pass_policies
                WHERE org_id = :org_id
                  AND COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'::UUID)
                      = COALESCE(:fac_id, '00000000-0000-0000-0000-000000000000'::UUID)
                LIMIT 1
                """
            ),
            {"org_id": ctx.org_id, "fac_id": target_fac_id},
        )
        ex_row = existing_res.first()
        if ex_row:
            pid = UUID(str(ex_row[0]))
            await db.execute(
                text(
                    """
                    UPDATE core_emar.clinical_pass_policies
                    SET inherit_from_corp = :inherit,
                        library_source_mode = :mode,
                        pass_time_buckets = CAST(:buckets AS jsonb),
                        timing_windows = CAST(:windows AS jsonb),
                        controlled_admin_witness_policy = :witness_policy,
                        updated_at = :now
                    WHERE id = :pid
                    """
                ),
                {
                    "inherit": False if not is_corp else True,
                    "mode": mode,
                    "buckets": json.dumps(buckets),
                    "windows": json.dumps(windows_to_store),
                    "witness_policy": witness_policy,
                    "now": now,
                    "pid": pid,
                },
            )
        else:
            pid = uuid4()
            await db.execute(
                text(
                    """
                    INSERT INTO core_emar.clinical_pass_policies (
                        id, org_id, facility_id, inherit_from_corp,
                        library_source_mode, pass_time_buckets, timing_windows,
                        controlled_admin_witness_policy, created_at, updated_at
                    )
                    VALUES (
                        :pid, :org_id, :fac_id, :inherit,
                        :mode, CAST(:buckets AS jsonb), CAST(:windows AS jsonb),
                        :witness_policy, :now, :now
                    )
                    """
                ),
                {
                    "pid": pid,
                    "org_id": ctx.org_id,
                    "fac_id": target_fac_id,
                    "inherit": False if not is_corp else True,
                    "mode": mode,
                    "buckets": json.dumps(buckets),
                    "windows": json.dumps(windows_to_store),
                    "witness_policy": witness_policy,
                    "now": now,
                },
            )

        db.add(
            LedgerEntry(
                event_type="clinical_pass_policy_updated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=target_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.clinical_pass_policies",
                record_id=pid,
                operation="UPDATE" if ex_row else "INSERT",
                new_values={
                    "scope": "corporate" if is_corp else "facility",
                    "library_source_mode": mode,
                    "pass_time_buckets": buckets,
                    "timing_windows": windows,
                },
            )
        )
        await db.commit()

    return ClinicalPassPolicyRead(
        org_id=ctx.org_id,
        facility_id=target_fac_id,
        source="corporate_default" if is_corp else "facility_override",
        inherit_from_corp=True if is_corp else False,
        library_source_mode=mode,
        use_shifts_as_pass_rounds=bool(payload.use_shifts_as_pass_rounds),
        pass_time_buckets=buckets,
        timing_windows=windows,
        updated_at=now,
    )


@router.post("/copy-corp-to-facility", response_model=CopyCorpItemsResponse)
async def copy_corp_items_to_facility(
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Clone Corporate order templates and custom dropdown options into a target facility."""
    _require_library_write(ctx, is_corporate_scope=False)
    target_fac_id = facility_id or getattr(ctx, "facility_id", None)
    if not target_fac_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="facility_id required.")

    now = datetime.now(timezone.utc)
    templates_copied = 0
    dropdowns_copied = 0

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(target_fac_id),
        source_channel=ctx.source_channel,
    ):
        ex_t_res = await db.execute(
            text("SELECT LOWER(template_name) FROM core_emar.clinical_order_templates WHERE org_id = :org_id AND facility_id = :fac_id AND is_active = TRUE"),
            {"org_id": ctx.org_id, "fac_id": target_fac_id},
        )
        existing_tpl_names = {str(r[0]) for r in ex_t_res.all()}

        corp_t_res = await db.execute(
            text(
                """
                SELECT template_name, category, medication_name, strength, dose, route, frequency,
                       timing_mode, liberal_window_before_min, liberal_window_after_min,
                       default_prn_indication, default_prn_max_frequency, hold_parameters_json, instructions
                FROM core_emar.clinical_order_templates
                WHERE org_id = :org_id AND facility_id IS NULL AND is_active = TRUE
                """
            ),
            {"org_id": ctx.org_id},
        )
        for r in corp_t_res.all():
            if str(r[0]).lower() in existing_tpl_names:
                continue
            await db.execute(
                text(
                    """
                    INSERT INTO core_emar.clinical_order_templates (
                        id, org_id, facility_id, template_name, category, medication_name,
                        strength, dose, route, frequency, timing_mode,
                        liberal_window_before_min, liberal_window_after_min,
                        default_prn_indication, default_prn_max_frequency,
                        hold_parameters_json, instructions, is_active, created_by, created_at, updated_at
                    )
                    VALUES (
                        :id, :org_id, :fac_id, :name, :cat, :med,
                        :strength, :dose, :route, :freq, :tm,
                        :wb, :wa, :ind, :max_f,
                        CAST(:hold_json AS jsonb), :inst, TRUE, :uid, :now, :now
                    )
                    """
                ),
                {
                    "id": uuid4(),
                    "org_id": ctx.org_id,
                    "fac_id": target_fac_id,
                    "name": r[0],
                    "cat": r[1],
                    "med": r[2],
                    "strength": r[3],
                    "dose": r[4],
                    "route": r[5],
                    "freq": r[6],
                    "tm": r[7],
                    "wb": r[8],
                    "wa": r[9],
                    "ind": r[10],
                    "max_f": r[11],
                    "hold_json": json.dumps(r[12]) if r[12] is not None else None,
                    "inst": r[13],
                    "uid": ctx.user_id,
                    "now": now,
                },
            )
            templates_copied += 1

        ex_d_res = await db.execute(
            text("SELECT list_type, code FROM core_emar.custom_dropdown_options WHERE org_id = :org_id AND facility_id = :fac_id"),
            {"org_id": ctx.org_id, "fac_id": target_fac_id},
        )
        existing_dd = {(str(r[0]), str(r[1])) for r in ex_d_res.all()}

        corp_d_res = await db.execute(
            text(
                """
                SELECT list_type, code, label, sort_order, requires_note
                FROM core_emar.custom_dropdown_options
                WHERE org_id = :org_id AND facility_id IS NULL AND is_active = TRUE
                """
            ),
            {"org_id": ctx.org_id},
        )
        for r in corp_d_res.all():
            if (str(r[0]), str(r[1])) in existing_dd:
                continue
            await db.execute(
                text(
                    """
                    INSERT INTO core_emar.custom_dropdown_options (
                        id, org_id, facility_id, list_type, code, label, sort_order, requires_note, is_active, created_at, updated_at
                    )
                    VALUES (
                        :id, :org_id, :fac_id, :lt, :code, :label, :sort_order, :req_note, TRUE, :now, :now
                    )
                    """
                ),
                {
                    "id": uuid4(),
                    "org_id": ctx.org_id,
                    "fac_id": target_fac_id,
                    "lt": r[0],
                    "code": r[1],
                    "label": r[2],
                    "sort_order": int(r[3] or 100),
                    "req_note": bool(r[4]),
                    "now": now,
                },
            )
            dropdowns_copied += 1

        db.add(
            LedgerEntry(
                event_type="corp_clinical_library_copied_to_facility",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=target_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.clinical_order_templates",
                record_id=target_fac_id,
                operation="INSERT",
                new_values={"templates_copied": templates_copied, "dropdowns_copied": dropdowns_copied},
            )
        )
        await db.commit()

    return CopyCorpItemsResponse(templates_copied=templates_copied, dropdowns_copied=dropdowns_copied)


@router.post("/policy/copy-to-facilities", status_code=status.HTTP_200_OK)
async def copy_clinical_policy_to_facilities(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Reset all clinical facilities under the active Corporation to inherit the Corporate policy."""
    _require_library_write(ctx, is_corporate_scope=True)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=None,
        source_channel=ctx.source_channel,
    ):
        res = await db.execute(
            text(
                """
                UPDATE core_emar.clinical_pass_policies
                SET inherit_from_corp = TRUE, updated_at = NOW()
                WHERE org_id = :org_id AND facility_id IS NOT NULL
                """
            ),
            {"org_id": ctx.org_id},
        )
        affected = int(getattr(res, "rowcount", 0) or 0)
        db.add(
            LedgerEntry(
                event_type="clinical_pass_policy_copied_to_facilities",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=None,
                source_channel=ctx.source_channel,
                table_name="core_emar.clinical_pass_policies",
                record_id=ctx.org_id,
                operation="UPDATE",
                new_values={"reset_overrides_count": affected},
            )
        )
        await db.commit()

    return {"reset_overrides_count": affected}


@router.post("/policy/reset-to-corp", response_model=ClinicalPassPolicyRead)
async def reset_facility_policy_to_corp(
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Revert a single facility's clinical pass policy back to Corporate defaults."""
    _require_library_write(ctx, is_corporate_scope=False)
    target_fac_id = facility_id or getattr(ctx, "facility_id", None)
    if not target_fac_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="facility_id required.")

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(target_fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_emar.clinical_pass_policies
                SET inherit_from_corp = TRUE, updated_at = NOW()
                WHERE org_id = :org_id AND facility_id = :fac_id
                """
            ),
            {"org_id": ctx.org_id, "fac_id": target_fac_id},
        )
        db.add(
            LedgerEntry(
                event_type="clinical_pass_policy_reset_to_corp",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=target_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.clinical_pass_policies",
                record_id=target_fac_id,
                operation="UPDATE",
                new_values={"facility_id": str(target_fac_id), "inherit_from_corp": True},
            )
        )
        await db.commit()

    eff = await resolve_effective_clinical_policy(db, ctx.org_id, target_fac_id)
    return ClinicalPassPolicyRead(**eff)
