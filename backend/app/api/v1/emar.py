# backend/app/api/v1/emar.py
# Symphony (care-platform) - eMAR medication administration endpoints

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_, and_, text, cast, String, table, column, case
from sqlalchemy.exc import IntegrityError
from uuid import UUID, uuid4
from datetime import datetime, timedelta, timezone, date
from decimal import Decimal
from typing import Any, Optional, Iterable
import re

from backend.app.core.rbac import (
    require_emar_role,
    require_c2_witness_role,
    require_permission,
    require_clinical_role,
    require_any_role,
)
from backend.app.core.security import verify_password
from backend.app.core.shifts_and_cooldowns import (
    compute_order_cooldown,
    is_slot_in_shift,
    parse_interval_minutes,
    resolve_facility_shift_config,
)
from backend.app.core.domain_events import (
    EVENT_INBOUND_ORDER_RECEIVED,
    EVENT_MED_PASS_MISSED_OR_HELD,
    EVENT_PRN_FOLLOWUP_OVERDUE,
    emit_domain_event,
)
from backend.app.api.v1.hierarchy import auto_link_resident_pharmacy
from backend.app.api.v1.clinical_libraries import (
    resolve_effective_clinical_policy,
    resolve_order_timing_window,
    validate_missouri_csr_prn_order,
)
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import User, UserFacilityRole, Facility
from backend.app.models.core_org import MedCart, NursingStation
from backend.app.models.mod_org_census import Resident as ModOrgResident
from backend.app.models.census import CensusResident, Wing, Bed
from backend.app.models.clinical_emar import (
    Medication,
    MedicationOrder,
    Administration,
    VitalSigns,
    ControlledOverride,
    FacilityInventory,
)
from backend.app.models.emar import (
    PharmacyResidentLink,
    InboundPharmacyOrder,
    EmarMedicationOrder,
    MedAdministration,
    MedicationOrderPart,
    RelatedMedication,
    VitalDefinition,
    VitalReading,
)
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.emar import (
    AdministerMedication,
    AdministerC2,
    VitalSignsRead,
    OrderAuditEntryRead,
    AdministerMedicationRead,
    # Step 10A schemas
    PharmacyResidentLinkRead,
    PharmacyResidentLinkCreate,
    InboundPharmacyOrderRead,
    IngestPharmacyOrder,
    LinkAndAcceptOrder,
    CreateMedicationOrder,
    MedicationOrderRead,
    CreateMedAdministration,
    MedAdministrationRead,
    PrnFollowup,
    DuePrnFollowupRead,
    MarBoardSummary,
    MarBoardOrder,
    MarBoardRead,
    # Step 10D-A schemas
    MedicationOrderPartRead,
    # Step 10E-A schemas
    RejectInboundOrder,
    # Related Medications schemas
    RelatedMedicationCreate,
    RelatedMedicationRead,
    RelatedMedicationUpdate,
    # Vital Definitions schemas
    VitalDefinitionCreate,
    VitalDefinitionRead,
    VitalDefinitionUpdate,
    VitalReadingCreate,
    VitalReadingRead,
    # Step 10F: order schedule update + detail / 3-stage edit lock
    EmarScheduleUpdate,
    EmarOrderUpdate,
    OrderChangeLogEntry,
    OrderDetailRead,
    OrderFieldChange,
)
from backend.app.schemas.regulatory import ControlledOverrideCreate, ControlledOverrideRead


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


_VITAL_METRIC_ALIASES: dict[str, tuple[str, ...]] = {
    "sbp": ("sbp", "systolic", "bp_systolic"),
    "dbp": ("dbp", "diastolic", "bp_diastolic"),
    "hr": ("hr", "pulse", "heart_rate"),
    "bg": ("bg", "glucose", "blood_glucose"),
    "spo2": ("spo2", "o2_sat", "oxygen_saturation"),
    "temp": ("temp", "temperature"),
    "rr": ("rr", "resp_rate", "respiratory_rate"),
}


def _resolve_vital_snapshot_value(
    metric: str, vitals_snapshot: Optional[dict]
) -> Optional[float]:
    if not metric or not vitals_snapshot:
        return None
    lower_map = {str(k).lower(): v for k, v in vitals_snapshot.items()}
    key = str(metric).lower().strip()
    candidates = [key]
    for canonical, aliases in _VITAL_METRIC_ALIASES.items():
        if key == canonical or key in aliases:
            candidates.extend(aliases)
            break
    for c in candidates:
        val = lower_map.get(c)
        if val is not None:
            try:
                return float(val)
            except (TypeError, ValueError):
                continue
    return None


def _eval_single_hold_criterion(
    criterion: dict, vitals_snapshot: dict
) -> tuple[bool, Optional[str]]:
    metric = criterion.get("metric")
    operator = criterion.get("operator")
    threshold_raw = criterion.get("threshold")
    if not metric or not operator or threshold_raw is None:
        return False, None
    actual = _resolve_vital_snapshot_value(str(metric), vitals_snapshot)
    if actual is None:
        return False, None
    try:
        threshold = float(threshold_raw)
    except (TypeError, ValueError):
        return False, None

    tripped = False
    if operator == "<" and actual < threshold:
        tripped = True
    elif operator == ">" and actual > threshold:
        tripped = True
    elif operator == "<=" and actual <= threshold:
        tripped = True
    elif operator == ">=" and actual >= threshold:
        tripped = True
    elif operator == "==" and actual == threshold:
        tripped = True
    elif operator == "!=" and actual != threshold:
        tripped = True

    if not tripped:
        return False, None
    return True, f"{str(metric).upper()} {actual:g} ({str(metric).upper()} {operator} {threshold:g})"


def _evaluate_vitals_hold_rule(
    rule: Optional[dict], vitals_snapshot: Optional[dict]
) -> tuple[bool, Optional[str]]:
    """Evaluate a structured vitals_hold_rule (composite {match, rules} or legacy single) against captured vitals."""
    if not rule or not vitals_snapshot:
        return False, None

    criteria = rule.get("rules")
    if isinstance(criteria, list) and len(criteria) > 0:
        match_mode = str(rule.get("match") or "any").lower()
        results = [_eval_single_hold_criterion(c, vitals_snapshot) for c in criteria if isinstance(c, dict)]
        tripped_reasons = [reason for ok, reason in results if ok and reason]
        if match_mode == "all":
            if results and all(ok for ok, _ in results):
                return True, f"Triggered hold rule: {' AND '.join(tripped_reasons)}"
            return False, None
        if tripped_reasons:
            return True, f"Triggered hold rule: {', '.join(tripped_reasons)}"
        return False, None

    ok, detail = _eval_single_hold_criterion(rule, vitals_snapshot)
    if not ok or not detail:
        return False, None
    return True, f"Triggered hold rule: {detail}"


def _match_vital_definition_for_key(
    key: str, defs_by_code: dict[str, VitalDefinition]
) -> Optional[VitalDefinition]:
    k = str(key).lower().strip()
    if k in defs_by_code:
        return defs_by_code[k]
    for canonical, aliases in _VITAL_METRIC_ALIASES.items():
        if k == canonical or k in aliases:
            for alias in (canonical, *aliases):
                if alias in defs_by_code:
                    return defs_by_code[alias]
    return None


def corroborate_resident_identity(
    resident: Any,
    patient_name_raw: Optional[str],
    patient_dob_raw: Optional[str] = None,
) -> tuple[bool, Optional[str]]:
    """Two-identifier safety check: an MRN / external_patient_id crosswalk match
    MUST corroborate last name (or DOB) against the inbound patient demographics.
    Returns (True, None) on match, or (False, conflict_message) on collision."""
    res_last = str(getattr(resident, "last_name", "") or "").strip().lower()
    res_first = str(getattr(resident, "first_name", "") or "").strip().lower()
    res_pref = str(getattr(resident, "preferred_name", "") or "").strip().lower()
    res_dob = getattr(resident, "date_of_birth", None)

    dob_match = False
    if patient_dob_raw and res_dob is not None:
        raw_dob_clean = str(patient_dob_raw).strip()[:10]
        res_dob_str = res_dob.isoformat()[:10] if hasattr(res_dob, "isoformat") else str(res_dob)[:10]
        if raw_dob_clean == res_dob_str:
            dob_match = True

    raw_name = str(patient_name_raw or "").strip().lower()
    # Tokenize letters only so "Vance, Eleanor" and "Eleanor Vance" both produce {"vance", "eleanor"}
    tokens = set(re.findall(r"[a-z]+", raw_name))
    name_match = bool(res_last and res_last in tokens)
    if not name_match and res_first and res_first in tokens and (not res_last or res_last in raw_name):
        name_match = True
    if not name_match and res_pref and res_pref in tokens and res_last and res_last in raw_name:
        name_match = True

    if name_match or dob_match:
        return True, None

    res_label = f"{getattr(resident, 'first_name', '')} {getattr(resident, 'last_name', '')}".strip()
    return (
        False,
        f"Identifier collision: inbound '{patient_name_raw}' does not corroborate matched resident '{res_label}' (MRN {getattr(resident, 'mrn', '')}). Manual review required.",
    )


_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def normalize_schedule_times(times: Optional[Iterable[str]]) -> list[str]:
    """Validate HH:MM slots, dedupe preserving first-seen order, sort chronologically.

    Invalid slots are dropped (never surfaced as chips). An empty/None input
    yields an empty list.
    """
    if not times:
        return []
    seen: set[str] = set()
    valid: list[str] = []
    for t in times:
        if not isinstance(t, str):
            continue
        t = t.strip()
        if not t or not _TIME_RE.match(t):
            continue
        # Normalize to zero-padded HH:MM
        h, m = t.split(":")
        normalized = f"{int(h):02d}:{int(m):02d}"
        if normalized in seen:
            continue
        seen.add(normalized)
        valid.append(normalized)
    valid.sort()
    return valid


CONTROLLED_WITNESS_ROLES = [
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "rph",
    "director_nursing",
    "org_admin",
    "platform_super_admin",
    "super_admin",
]


async def _verify_controlled_witness_credential(
    db: AsyncSession,
    witness_id: UUID,
    facility_id: UUID,
    witness_pin: str,
) -> User:
    """Verify distinct controlled-substance witness: active, licensed/authorized role (never med_aide),
    same facility (or platform_super_admin), and valid Argon2id PIN or password."""
    result = await db.execute(
        select(User)
        .outerjoin(
            UserFacilityRole,
            and_(
                UserFacilityRole.user_id == User.id,
                UserFacilityRole.facility_id == facility_id,
                UserFacilityRole.is_active == True,  # noqa: E712
            ),
        )
        .where(
            User.id == witness_id,
            User.is_active == True,  # noqa: E712
            or_(
                cast(UserFacilityRole.role, String).in_(CONTROLLED_WITNESS_ROLES),
                and_(
                    User.is_platform_staff == True,  # noqa: E712
                    User.platform_role == "platform_super_admin",
                ),
            ),
        )
    )
    witness = result.scalar_one_or_none()
    if not witness:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Witness must be an active licensed/authorized clinician assigned to this facility (med_aide not permitted)",
        )
    cred_valid = False
    if witness.pin_hash:
        try:
            cred_valid = verify_password(witness_pin, witness.pin_hash)
        except Exception:
            cred_valid = False
    if not cred_valid and getattr(witness, "password_hash", None):
        try:
            cred_valid = verify_password(witness_pin, witness.password_hash)
        except Exception:
            cred_valid = False
    if not cred_valid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid witness shift PIN or credential",
        )
    return witness


async def _verify_witness_pin(
    db: AsyncSession,
    witness_id: UUID,
    facility_id: UUID,
    witness_pin: str,
) -> User:
    """Verify witness: active, clinical role, same facility, valid Argon2id PIN."""
    result = await db.execute(
        select(User).join(UserFacilityRole, User.id == UserFacilityRole.user_id).where(
            User.id == witness_id,
            User.is_active == True,  # noqa: E712
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,  # noqa: E712
            cast(UserFacilityRole.role, String).in_(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing"]),
        )
    )
    witness = result.scalar_one_or_none()
    if not witness:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Witness must be an active clinical staff member assigned to this facility",
        )
    pin_valid = False
    if witness.pin_hash:
        try:
            pin_valid = verify_password(witness_pin, witness.pin_hash)
        except Exception:
            pin_valid = False
    if not pin_valid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid witness shift PIN",
        )
    return witness


async def _resolve_effective_schedule(
    db: AsyncSession,
    medication: Medication,
    facility_id: UUID,
) -> tuple[str, ControlledOverride | None]:
    """Resolve effective controlled schedule: medication schedule merged with any active override."""
    override_result = await db.execute(
        select(ControlledOverride).where(
            ControlledOverride.facility_id == facility_id,
            ControlledOverride.medication_rxcui == medication.rxcui,
            ControlledOverride.is_active == True,  # noqa: E712
            or_(
                ControlledOverride.expires_at.is_(None),
                ControlledOverride.expires_at > func.now(),
            ),
        )
    )
    override = override_result.scalar_one_or_none()
    if override:
        return override.override_schedule, override
    return medication.dea_schedule or "Legend", None


def _is_dea_controlled(schedule: Optional[str]) -> bool:
    """True for DEA schedules C-II through C-V (accepts 'C-II' or 'II' forms)."""
    if not schedule:
        return False
    s = str(schedule).strip().upper()
    if s.startswith("C"):
        s = s[1:].lstrip("-")
    return s in {"II", "III", "IV", "V"}


def _is_c2(schedule: Optional[str]) -> bool:
    """True only for schedule C-II (accepts 'C-II' or 'II' form)."""
    s = str(schedule or "").strip().upper()
    if s.startswith("C"):
        s = s[1:].lstrip("-")
    return s == "II"


_METRIC_LABELS: dict[str, str] = {
    "sbp": "SBP",
    "systolic": "SBP",
    "bp_systolic": "SBP",
    "dbp": "DBP",
    "diastolic": "DBP",
    "bp_diastolic": "DBP",
    "hr": "HR",
    "pulse": "HR",
    "heart_rate": "HR",
    "bg": "BG",
    "glucose": "BG",
    "blood_glucose": "BG",
    "spo2": "SpO2",
    "o2_sat": "SpO2",
    "oxygen_saturation": "SpO2",
    "temp": "Temperature",
    "temperature": "Temperature",
    "rr": "Respiratory Rate",
    "resp_rate": "Respiratory Rate",
    "respiratory_rate": "Respiratory Rate",
}


def _snapshot_has_metric(metric: str, snapshot: Optional[dict]) -> bool:
    """True when a numeric textual vital value is present under any known alias."""
    if not snapshot:
        return False
    key = str(metric).strip().lower()
    candidates = {key}
    for canonical, aliases in _VITAL_METRIC_ALIASES.items():
        if key == canonical or key in aliases:
            candidates.add(canonical)
            candidates.update(aliases)
            break
    lower_map = {str(k).strip().lower(): v for k, v in snapshot.items()}
    for candidate in candidates:
        if candidate not in lower_map:
            continue
        val = lower_map[candidate]
        if val is None:
            continue
        if isinstance(val, str):
            if not val.strip():
                continue
            try:
                float(val)
            except ValueError:
                return True
            return True
        try:
            float(val)
        except (TypeError, ValueError):
            continue
        return True
    return False


def _hold_rule_metrics(rule: Optional[dict]) -> list[str]:
    if not isinstance(rule, dict):
        return []
    raw_rules = rule.get("rules")
    criteria: list[Any] = (
        list(raw_rules) if isinstance(raw_rules, list) and raw_rules else [rule]
    )
    metrics: list[str] = []
    for criterion in criteria:
        if not isinstance(criterion, dict):
            continue
        metric = str(criterion.get("metric") or "").strip().lower()
        if metric and metric not in metrics:
            metrics.append(metric)
    return metrics


def _missing_required_vital_labels(
    order: Any,
    vital_defs_by_id: dict[UUID, Any],
    vital_defs_by_code: dict[str, Any],
    snapshot: Optional[dict],
    provided_def_ids: Optional[set[UUID]] = None,
) -> list[str]:
    """Return human-readable labels of required pre-pass vitals that are missing.

    Considers both order.required_vital_ids (expanding composite BP into SBP+DBP)
    and metrics referenced by order.vitals_hold_rule.
    """
    labels: list[str] = []
    provided = provided_def_ids or set()

    def add_label(label: str) -> None:
        if label and label not in labels:
            labels.append(label)

    for raw_id in (getattr(order, "required_vital_ids", None) or []):
        try:
            vid = raw_id if isinstance(raw_id, UUID) else UUID(str(raw_id))
        except (TypeError, ValueError):
            continue
        definition = vital_defs_by_id.get(vid)
        if definition is None:
            if vid not in provided:
                add_label("Required vital")
            continue
        code = str(getattr(definition, "code", "") or "").strip().lower()
        is_composite = bool(getattr(definition, "is_composite", False)) or code == "bp"
        if is_composite:
            sbp_def = vital_defs_by_code.get("sbp")
            dbp_def = vital_defs_by_code.get("dbp")
            sbp_ok = (
                _snapshot_has_metric("sbp", snapshot)
                or (sbp_def is not None and sbp_def.id in provided)
                or vid in provided
            )
            dbp_ok = (
                _snapshot_has_metric("dbp", snapshot)
                or (dbp_def is not None and dbp_def.id in provided)
                or vid in provided
            )
            if not sbp_ok:
                add_label("SBP")
            if not dbp_ok:
                add_label("DBP")
        else:
            if vid not in provided and not _snapshot_has_metric(code, snapshot):
                add_label(
                    str(getattr(definition, "name", None) or getattr(definition, "code", None) or code)
                )

    for metric in _hold_rule_metrics(getattr(order, "vitals_hold_rule", None)):
        if metric == "bp":
            if not _snapshot_has_metric("sbp", snapshot):
                add_label("SBP")
            if not _snapshot_has_metric("dbp", snapshot):
                add_label("DBP")
        elif not _snapshot_has_metric(metric, snapshot):
            add_label(_METRIC_LABELS.get(metric, metric.upper()))
    return labels


_WITNESS_POLICY_ORDER = {"none": 0, "c2_only": 1, "all_controlled": 2}


def _normalize_witness_policy(raw: Any) -> str:
    """Normalize the canonical controlled_admin_witness_policy value."""
    value = str(raw or "").strip().lower().replace("-", "_")
    if value in _WITNESS_POLICY_ORDER:
        return value
    return "c2_only"


def _effective_witness_policy(policy_raw: Any, facility_requires_witness: bool) -> str:
    """Stricter effective rule during transition from the legacy facility boolean.

    Canonical policy lives on core_emar.clinical_pass_policies. The legacy
    core_org.facilities.require_witness_controlled_admin boolean is treated as
    'all_controlled' when true, so it can only make the rule stricter.
    """
    policy = _normalize_witness_policy(policy_raw)
    if (
        facility_requires_witness
        and _WITNESS_POLICY_ORDER[policy] < _WITNESS_POLICY_ORDER["all_controlled"]
    ):
        return "all_controlled"
    return policy


def _witness_required_for_schedule(policy: str, schedule: Any) -> bool:
    if policy == "all_controlled":
        return True
    if policy == "c2_only":
        return _is_c2(schedule)
    return False


def _clinical_pass_policy_subquery(org_id: UUID, facility_id: UUID):
    """Correlated scalar subquery: facility override, else org default."""
    policy_table = table(
        "clinical_pass_policies",
        column("org_id"),
        column("facility_id"),
        column("controlled_admin_witness_policy", String),
        schema="core_emar",
    )
    return (
        select(policy_table.c.controlled_admin_witness_policy)
        .where(
            policy_table.c.org_id == org_id,
            or_(policy_table.c.facility_id == facility_id, policy_table.c.facility_id.is_(None)),
        )
        .order_by(case((policy_table.c.facility_id == facility_id, 0), else_=1))
        .limit(1)
        .scalar_subquery()
    )


def _parse_clinical_witness_row(row: Any) -> tuple[bool, bool, str]:
    """Parse (clinical_enabled, require_witness_controlled_admin, policy) row or mock value."""
    if row is None:
        return False, False, "c2_only"
    try:
        clinical_enabled = bool(row[0])
    except (IndexError, KeyError, TypeError):
        return bool(row), False, "c2_only"
    try:
        requires_witness = bool(row[1])
    except (IndexError, KeyError, TypeError):
        requires_witness = False
    try:
        policy_raw = row[2]
    except (IndexError, KeyError, TypeError):
        policy_raw = "c2_only"
    return clinical_enabled, requires_witness, _normalize_witness_policy(policy_raw)


async def _load_active_vital_def_maps(
    db: AsyncSession, org_id: UUID
) -> tuple[dict[UUID, VitalDefinition], dict[str, VitalDefinition]]:
    vd_result = await db.execute(
        select(VitalDefinition).where(
            VitalDefinition.is_active == True,  # noqa: E712
            or_(
                VitalDefinition.org_id == org_id,
                VitalDefinition.org_id.is_(None),
            ),
        )
    )
    vital_defs = list(vd_result.scalars().all())
    defs_by_id: dict[UUID, VitalDefinition] = {vd.id: vd for vd in vital_defs}
    defs_by_code: dict[str, VitalDefinition] = {}
    for vd in vital_defs:
        code_l = str(getattr(vd, "code", "") or "").lower()
        if not code_l:
            continue
        if code_l not in defs_by_code or getattr(vd, "org_id", None) is not None:
            defs_by_code[code_l] = vd
    return defs_by_id, defs_by_code


async def _resolve_controlled_witness_policy(
    db: AsyncSession, org_id: UUID, facility_id: UUID
) -> str:
    """Resolve the facility's controlled_admin_witness_policy ('none' | 'c2_only' | 'all_controlled').

    Falls back to 'c2_only' when no policy row exists or the column is not yet
    available, so a missing/old policy never widens witness requirements.
    """
    try:
        res = await db.execute(
            text(
                """
                SELECT controlled_admin_witness_policy
                FROM core_emar.clinical_pass_policies
                WHERE org_id = :org_id
                  AND (facility_id = :fac_id OR facility_id IS NULL)
                ORDER BY CASE WHEN facility_id = :fac_id THEN 0 ELSE 1 END
                LIMIT 1
                """
            ),
            {"org_id": org_id, "fac_id": facility_id},
        )
        row = res.first()
        if row and row[0]:
            return _normalize_witness_policy(row[0])
    except Exception:
        pass
    return "c2_only"


router = APIRouter(prefix="/api/v1/emar", tags=["emar"])


@router.post("/administer", response_model=AdministerMedicationRead)
async def administer_medication(
    admin_data: AdministerMedication,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_emar_role(),
):
    """
    Administer a medication with full med-pass guardrails and audit trail.

    Uses the live core_emar schema (core_emar.medication_orders +
    core_emar.med_administrations) and enforces required pre-pass vitals,
    vitals hold rules, controlled-substance witness policy, and Segregation
    of Duties.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    clinician_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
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
        # Fetch the medication order (schema-qualified core_emar.medication_orders)
        order_result = await db.execute(
            select(EmarMedicationOrder).where(
                EmarMedicationOrder.id == admin_data.medication_order_id,
                EmarMedicationOrder.facility_id == facility_id,
                EmarMedicationOrder.status == "active",
            )
        )
        order = order_result.scalar_one_or_none()
        if not order:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        # --- Facility clinical policy + second-person review enforcement ---
        fac_result = await db.execute(
            select(
                Facility.require_second_person_review_manual_orders,
                Facility.require_witness_controlled_admin,
                _clinical_pass_policy_subquery(org_id, facility_id).label(
                    "controlled_admin_witness_policy"
                ),
            ).where(Facility.id == facility_id)
        )
        fac_row = fac_result.first() if hasattr(fac_result, "first") else fac_result.scalar_one_or_none()
        (
            require_second_person,
            facility_requires_witness,
            witness_policy_raw,
        ) = _parse_clinical_witness_row(fac_row)
        effective_witness_policy = _effective_witness_policy(
            witness_policy_raw, facility_requires_witness
        )

        order_source = str(getattr(order, "order_source", "") or "").strip().lower()
        is_manual_order = order_source in ("manual_entry", "manual")

        if not is_manual_order:
            # Pharmacy-sent inbound order: clinical review is mandatory
            # regardless of the facility setting.
            if not getattr(order, "reviewed_by", None):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Pharmacy-sent orders require clinical review before administration.",
                )
        elif require_second_person:
            # Manual order and facility requires second-person review by a
            # clinician other than the order creator.
            if not getattr(order, "reviewed_by", None) or order.reviewed_by == getattr(order, "created_by", None):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=(
                        "This facility requires second-person review by a "
                        "different clinician before manual orders can be administered."
                    ),
                )

        # Effective controlled schedule comes directly from the live order.
        effective_schedule = str(getattr(order, "dea_schedule", None) or "Legend")
        override_applied = bool(admin_data.override_id)
        is_controlled_med = bool(
            getattr(order, "is_controlled", False)
            or _is_dea_controlled(effective_schedule)
        )

        # Administration status (default 'given'). Hold/refused never require routine witness.
        admin_status = str(getattr(admin_data, "status", None) or "given").strip().lower()
        if admin_status not in ("given", "held", "refused", "missed", "late"):
            admin_status = "given"
        was_held = admin_status == "held"
        was_refused = bool(admin_data.was_refused) or admin_status == "refused"

        # Parse any controlled waste quantity (e.g. '2.5 mg (0.5 tab)').
        waste_qty_text = (getattr(admin_data, "waste_qty", None) or "").strip() or None
        waste_qty = None
        if waste_qty_text:
            _waste_match = re.search(r"[-+]?\d+(?:\.\d+)?", waste_qty_text)
            waste_qty = Decimal(_waste_match.group(0)) if _waste_match else None
        waste_reason = (getattr(admin_data, "waste_reason", None) or "").strip() or None
        witness_name_in = (getattr(admin_data, "witness_name", None) or "").strip() or None
        waste_disposal = bool(waste_qty_text) and (waste_qty is None or waste_qty > 0)

        # Controlled witness policy (canonical policy + transition guard):
        #   - waste/disposal ALWAYS requires a distinct witness
        #   - routine controlled administration uses the stricter effective rule
        #     from clinical_pass_policies.controlled_admin_witness_policy and the
        #     legacy facility require_witness_controlled_admin boolean
        witness_required = False
        if is_controlled_med:
            if waste_disposal:
                witness_required = True
            elif admin_status in ("given", "late") and _witness_required_for_schedule(
                effective_witness_policy, effective_schedule
            ):
                witness_required = True

        witnessed_by = None
        witness_name = None
        witnessed_at = None
        if witness_required:
            if waste_disposal and not waste_reason:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Waste reason is required for controlled-substance waste disposal",
                )
            if not admin_data.witness_id:
                if waste_disposal:
                    detail = "Controlled-substance waste disposal requires witness co-sign"
                else:
                    detail = f"{effective_schedule} medication requires witness co-sign"
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=detail,
                )
            if admin_data.witness_id == clinician_id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Clinician cannot witness their own administration (Segregation of Duties)",
                )
            if not admin_data.witness_pin or not admin_data.witness_pin.strip():
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Witness shift PIN required for controlled-substance administration",
                )
            witness = await _verify_witness_pin(
                db, admin_data.witness_id, facility_id, admin_data.witness_pin.strip()
            )
            witnessed_by = admin_data.witness_id
            witness_name = witness_name_in or getattr(witness, "full_name", None) or getattr(witness, "email", None)
            witnessed_at = datetime.now(timezone.utc)

        # Build vitals snapshot from payload fields.
        vitals_snapshot: dict[str, Any] = {}
        if admin_data.systolic_bp is not None:
            vitals_snapshot["sbp"] = admin_data.systolic_bp
        if admin_data.diastolic_bp is not None:
            vitals_snapshot["dbp"] = admin_data.diastolic_bp
        if admin_data.heart_rate is not None:
            vitals_snapshot["hr"] = admin_data.heart_rate
        if admin_data.temperature is not None:
            vitals_snapshot["temp"] = admin_data.temperature
        if admin_data.oxygen_saturation is not None:
            vitals_snapshot["spo2"] = admin_data.oxygen_saturation
        if admin_data.respiratory_rate is not None:
            vitals_snapshot["rr"] = admin_data.respiratory_rate
        if admin_data.pain_scale is not None:
            vitals_snapshot["pain"] = admin_data.pain_scale

        # Enforce required pre-pass vitals (order.required_vital_ids + hold-rule metrics).
        vital_defs_by_id: dict[UUID, VitalDefinition] = {}
        vital_defs_by_code: dict[str, VitalDefinition] = {}
        if getattr(order, "required_vital_ids", None):
            vital_defs_by_id, vital_defs_by_code = await _load_active_vital_def_maps(db, org_id)

        missing_vitals = _missing_required_vital_labels(
            order,
            vital_defs_by_id,
            vital_defs_by_code,
            vitals_snapshot,
        )
        if admin_status == "given" and missing_vitals:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    f"Required pre-pass vitals missing before administering "
                    f"{order.medication_name}: {', '.join(missing_vitals)}. "
                    "Enter the required vitals or select Hold, Refused, or Missed."
                ),
            )

        # Live vitals hold rule guardrail.
        hold_required, hold_rule_reason = _evaluate_vitals_hold_rule(
            getattr(order, "vitals_hold_rule", None), vitals_snapshot
        )
        override_reason_clean = (getattr(admin_data, "hold_override_reason", None) or "").strip() or None
        hold_reason = None
        if was_held:
            hold_reason = override_reason_clean or hold_rule_reason or admin_data.notes or "Held"
        if hold_required and admin_status == "given" and not override_reason_clean:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    f"Vitals hold rule triggered ({hold_rule_reason}). "
                    "Select Hold, Refused, or Missed, or provide an explicit clinical override reason."
                ),
            )
        hold_rule_overridden = bool(
            hold_required and admin_status == "given" and override_reason_clean
        )

        refusal_reason = admin_data.refusal_reason if admin_data.refusal_reason else None

        # Create administration record in live core_emar.med_administrations
        administered_at = datetime.now(timezone.utc)
        administration_id = uuid4()
        admin_name = (
            getattr(admin_data, "administered_by_name", None)
            or ctx.get("full_name")
            or ctx.get("actor_name")
            or ctx.get("email")
            or "Clinician"
        )
        administration = MedAdministration(
            id=administration_id,
            org_id=org_id,
            facility_id=facility_id,
            resident_id=order.resident_id,
            order_id=order.id,
            order_part_id=getattr(admin_data, "order_part_id", None),
            administered_at=administered_at,
            idempotency_key=uuid4(),
            status=admin_status,
            dose_given=admin_data.dose_given,
            vitals_snapshot=vitals_snapshot or None,
            hold_override_reason=override_reason_clean or (hold_reason if was_held else None),
            witness_user_id=witnessed_by,
            witness_name=witness_name,
            witnessed_at=witnessed_at,
            waste_quantity=waste_qty_text,
            waste_reason=waste_reason,
            notes=admin_data.notes or (refusal_reason if was_refused else None),
            administered_by=clinician_id,
            administered_by_name=str(admin_name),
        )
        db.add(administration)
        await db.flush()

        # Record audit ledger entry
        if was_held:
            event_type = "medication_hold"
        elif was_refused:
            event_type = "medication_refused"
        elif admin_status == "missed":
            event_type = "medication_missed"
        elif witnessed_by:
            event_type = "medication_administered_c2"
        else:
            event_type = "medication_administered"

        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type=event_type,
            actor_id=clinician_id,
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=org_id,
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_emar.med_administrations",
            record_id=administration_id,
            operation="INSERT",
            approver_id=witnessed_by if witness_required else None,
            new_values={
                "administration_id": str(administration_id),
                "resident_id": str(order.resident_id),
                "order_id": str(order.id),
                "medication_name": order.medication_name,
                "dose_given": admin_data.dose_given,
                "effective_schedule": effective_schedule,
                "status": admin_status,
                "was_held": was_held,
                "hold_reason": hold_reason,
                "was_refused": was_refused,
                "refusal_reason": refusal_reason,
                "vitals_snapshot": vitals_snapshot or None,
                "witnessed_by": str(witnessed_by) if witnessed_by else None,
                "witness_name": witness_name,
                "witnessed_at": witnessed_at.isoformat() if witnessed_at else None,
                "waste_qty": str(waste_qty) if waste_qty is not None else waste_qty_text,
                "waste_reason": waste_reason,
                "override_id": str(admin_data.override_id) if admin_data.override_id else None,
                "hold_rule_overridden": hold_rule_overridden,
                "hold_override_reason": override_reason_clean,
                "is_controlled": is_controlled_med,
            },
        )
        db.add(ledger_entry)

        await db.commit()
        await db.refresh(administration)

        return AdministerMedicationRead(
            administration_id=administration.id,
            resident_id=order.resident_id,
            medication_id=None,
            dose_given=administration.dose_given,
            route=order.route,
            administered_at=administration.administered_at.isoformat(),
            was_held=was_held,
            hold_reason=hold_reason if was_held else None,
            was_refused=was_refused,
            refusal_reason=refusal_reason,
            witnessed_by=witnessed_by,
            witness_name=witness_name,
            waste_qty=waste_qty_text,
            waste_reason=waste_reason,
            systolic_bp=admin_data.systolic_bp,
            diastolic_bp=admin_data.diastolic_bp,
            heart_rate=admin_data.heart_rate,
            temperature=str(admin_data.temperature) if admin_data.temperature is not None else None,
            oxygen_saturation=admin_data.oxygen_saturation,
            inventory_decremented=False,
            override_applied=override_applied,
            audit_logged=True,
        )


@router.post("/controlled-override", response_model=ControlledOverrideRead)
async def create_controlled_override(
    override_data: ControlledOverrideCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """
    Clinical override of a medication's controlled schedule for a facility.
    """
    user_id_raw = ctx.get("user_id")
    org_id_raw = ctx.get("org_id")
    facility_id_raw = ctx.get("facility_id")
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
    if not facility_id_raw:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="facility_id missing from request context",
        )

    clinician_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    facility_id = UUID(facility_id_raw)

    # Prevent self-witnessing (Segregation of Duties) before any witness lookup / PIN verification
    if override_data.witness_id == clinician_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinician cannot witness their own controlled schedule override (Segregation of Duties)",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Verify witness exists, is active, and holds an active clinical role
        # at the SAME facility as the clinician.
        witness_result = await db.execute(
            select(User).join(UserFacilityRole, User.id == UserFacilityRole.user_id).where(
                User.id == override_data.witness_id,
                User.is_active == True,  # noqa: E712
                UserFacilityRole.facility_id == facility_id,
                UserFacilityRole.is_active == True,  # noqa: E712
                cast(UserFacilityRole.role, String).in_(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing"]),
            )
        )
        witness = witness_result.scalar_one_or_none()
        if not witness:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Witness must be an active clinical staff member assigned to this facility",
            )

        # Cryptographically verify the witness shift PIN against the witness's
        # stored Argon2id hash in core_auth.users (same verifier as auth.py).
        pin_valid = False
        if witness.pin_hash:
            try:
                pin_valid = verify_password(override_data.witness_pin, witness.pin_hash)
            except Exception:
                # Any verification error fails closed
                pin_valid = False
        if not pin_valid:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid witness shift PIN",
            )

        # Verify medication exists in this facility's formulary
        med_result = await db.execute(
            select(Medication).where(
                Medication.rxcui == override_data.medication_rxcui,
                Medication.facility_id == facility_id,
            )
        )
        medication = med_result.scalar_one_or_none()
        if not medication:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication not found in facility formulary",
            )

        # Check for existing active override (one per facility/medication/state)
        existing = await db.execute(
            select(ControlledOverride).where(
                ControlledOverride.facility_id == facility_id,
                ControlledOverride.medication_rxcui == override_data.medication_rxcui,
                ControlledOverride.state_code == override_data.state_code.upper(),
                ControlledOverride.is_active == True,  # noqa: E712
            )
        )
        if existing.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Active override already exists for this medication at this facility",
            )

        # Create override
        override = ControlledOverride(
            id=uuid4(),
            facility_id=facility_id,
            medication_rxcui=override_data.medication_rxcui,
            medication_name=override_data.medication_name or medication.name,
            state_code=override_data.state_code.upper(),
            default_schedule=override_data.default_schedule,
            override_schedule=override_data.override_schedule,
            clinical_reason=override_data.clinical_reason,
            clinician_id=clinician_id,
            witness_id=override_data.witness_id,
            expires_at=override_data.expires_at,
        )
        db.add(override)

        await db.commit()
        await db.refresh(override)
        return override


# ---------------------------------------------------------------------------
# Order Change History Endpoint
# ---------------------------------------------------------------------------
# Roles permitted to resolve MAR holes / missed-med variances / late-entry
# resolutions. Narcotic diversion risk keeps this strictly administrator /
# leadership: rn, lpn, med_tech, cna receive HTTP 403.
ADMIN_VARIANCE_ROLES = [
    "platform_super_admin",
    "super_admin",
    "org_admin",
    "corp_admin",
    "executive_director",
    "clinical_director",
    "don",
    "director_nursing",
]

# Roles permitted to read order administration history / change logs (OrderCardFooterTabs
# Admin History & Change Log tabs). Broadened beyond require_clinical_role() so
# platform_super_admin / corp_admin / executive_director / don / clinical_director and
# med_tech can read their active facility's order admin history, while raw HL7/SCRIPT on
# /technical stays strictly RBAC-gated.
ORDER_TAB_READ_ROLES = [
    "platform_super_admin",
    "super_admin",
    "org_admin",
    "corp_admin",
    "executive_director",
    "clinical_director",
    "don",
    "director_nursing",
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "rph",
    "med_tech",
    "med_aide",
]


@router.get("/orders/{order_id}/history", response_model=list[OrderAuditEntryRead])
async def get_order_history(
    order_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ORDER_TAB_READ_ROLES),
):
    """Get chronological audit history for a medication order."""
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
        # Verify the order exists in this facility (schema-qualified core_emar.medication_orders)
        order_result = await db.execute(
            text(
                """
                SELECT id FROM core_emar.medication_orders
                WHERE id = :oid AND facility_id = :fac_id
                LIMIT 1
                """
            ),
            {"oid": order_id, "fac_id": facility_id},
        )
        if not order_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        # Query audit ledger for this order. Accept the legacy clinical_emar
        # table name for historical entries while preferring core_emar for new ones.
        result = await db.execute(
            select(LedgerEntry).where(
                LedgerEntry.table_name.in_(
                    ("core_emar.medication_orders", "clinical_emar.medication_orders")
                ),
                LedgerEntry.record_id == order_id,
            ).order_by(LedgerEntry.created_at.asc(), LedgerEntry.id.asc())
        )
        entries = result.scalars().all()

        return [
            {
                "id": entry.id,
                "event_id": entry.event_id,
                "event_type": entry.event_type,
                "actor_id": entry.actor_id,
                "actor_role": entry.actor_role,
                "session_id": entry.session_id,
                "org_id": entry.org_id,
                "facility_id": entry.facility_id,
                "source_channel": entry.source_channel,
                "table_name": entry.table_name,
                "record_id": entry.record_id,
                "operation": entry.operation,
                "before_data": entry.old_values,
                "after_data": entry.new_values,
                "reason_code": entry.reason_code,
                "approver_id": entry.approver_id,
                "created_at": entry.created_at,
            }
            for entry in entries
        ]


RAW_HL7_ALLOWED_ROLES = {
    "platform_super_admin",
    "platform_impl",
    "it_admin",
    "super_admin",
    "corp_admin",
    "org_admin",
}


@router.get("/orders/{order_id}/administrations")
async def get_order_administrations(
    order_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ORDER_TAB_READ_ROLES),
):
    """Order-scoped chronological administration log (Admin History tab)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)
    res = await db.execute(
        text(
            """
            SELECT
                ma.id, ma.order_id, ma.order_part_id, ma.status, ma.dose_given,
                ma.scheduled_time, ma.administered_at, ma.administered_by,
                ma.administered_by_name, ma.vitals_snapshot, ma.hold_override_reason,
                ma.prn_reason, ma.prn_baseline_score, ma.prn_followup_score,
                ma.prn_followup_note, ma.notes, ma.is_late_entry, ma.late_entry_reason,
                ma.created_at
            FROM core_emar.med_administrations ma
            WHERE ma.order_id = :oid AND ma.facility_id = :fac_id
            ORDER BY COALESCE(ma.administered_at, ma.created_at) DESC
            LIMIT 100
            """
        ),
        {"oid": order_id, "fac_id": facility_id},
    )
    items = []
    for r in res.all():
        items.append(
            {
                "id": str(r[0]),
                "order_id": str(r[1]),
                "order_part_id": str(r[2]) if r[2] else None,
                "status": r[3],
                "dose_given": r[4],
                "scheduled_time": r[5].isoformat() if hasattr(r[5], "isoformat") else r[5],
                "administered_at": r[6].isoformat() if hasattr(r[6], "isoformat") else r[6],
                "administered_by": str(r[7]) if r[7] else None,
                "administered_by_name": r[8],
                "vitals_snapshot": r[9],
                "hold_override_reason": r[10],
                "prn_reason": r[11],
                "prn_baseline_score": r[12],
                "prn_followup_score": r[13],
                "prn_followup_note": r[14],
                "notes": r[15],
                "is_late_entry": bool(r[16]) if r[16] is not None else False,
                "late_entry_reason": r[17],
                "created_at": r[18].isoformat() if hasattr(r[18], "isoformat") else r[18],
            }
        )
    return {"order_id": str(order_id), "administrations": items}


@router.get("/orders/{order_id}/technical")
async def get_order_technical_details(
    order_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ORDER_TAB_READ_ROLES),
):
    """Structured feed metadata + RBAC-gated raw HL7/SCRIPT message for Technical / HL7 tab."""
    _user_id_raw, _org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)
    role_lower = str(ctx.get("platform_role") or ctx.get("role") or "").strip().lower()
    can_view_raw = role_lower in RAW_HL7_ALLOWED_ROLES

    ord_res = await db.execute(
        text(
            """
            SELECT
                id, rx_number, ndc, order_source
            FROM core_emar.medication_orders
            WHERE id = :oid AND facility_id = :fac_id
            LIMIT 1
            """
        ),
        {"oid": order_id, "fac_id": facility_id},
    )
    ord_row = ord_res.first()
    if not ord_row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Medication order not found",
        )

    raw_msg = None
    msg_type = None
    source_channel = ord_row[3]
    if can_view_raw:
        try:
            im_res = await db.execute(
                text(
                    """
                    SELECT message_type, raw_payload, source_channel
                    FROM core_emar.interface_messages
                    WHERE facility_id = :fac_id
                      AND (linked_order_id = :oid OR payload_json->>'order_id' = :oid_s)
                    ORDER BY created_at DESC
                    LIMIT 1
                    """
                ),
                {"fac_id": facility_id, "oid": order_id, "oid_s": str(order_id)},
            )
            im_row = im_res.first()
            if im_row:
                msg_type = im_row[0]
                raw_msg = im_row[1]
                source_channel = im_row[2] or source_channel
        except Exception:
            pass

    return {
        "order_id": str(ord_row[0]),
        "rx_number": ord_row[1],
        "ndc": ord_row[2],
        "rxcui": None,
        "order_source": source_channel,
        "message_type": msg_type,
        "can_view_raw_message": can_view_raw,
        "raw_message": raw_msg if can_view_raw else None,
        "raw_message_restricted": not can_view_raw,
    }


@router.get("/orders/{order_id}", response_model=MedicationOrderRead)
async def get_medication_order(
    order_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ORDER_TAB_READ_ROLES),
):
    """Return the complete medication order with all linked split/titration parts,
    so clicking View Details on any part displays the entire order as originally reviewed."""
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
        order_res = await db.execute(
            select(EmarMedicationOrder).where(
                EmarMedicationOrder.id == order_id,
                EmarMedicationOrder.facility_id == facility_id,
            )
        )
        order = order_res.scalar_one_or_none()
        if not order:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        parts_res = await db.execute(
            select(MedicationOrderPart)
            .where(MedicationOrderPart.order_id == order_id)
            .order_by(MedicationOrderPart.part_number.asc())
        )
        parts = parts_res.scalars().all()

    policy = await _resolve_controlled_witness_policy(db, UUID(org_id_raw), facility_id)

    part_reads = [
        MedicationOrderPartRead(
            id=p.id,
            org_id=p.org_id,
            facility_id=p.facility_id,
            order_id=p.order_id,
            part_number=p.part_number,
            tq1_sequence=p.tq1_sequence,
            part_label=p.part_label,
            part_type=p.part_type,
            dose=p.dose,
            frequency=p.frequency,
            scheduled_times=normalize_schedule_times(p.scheduled_times),
            part_instructions=p.part_instructions,
            prn_indication=p.prn_indication,
            prn_max_doses_per_day=getattr(p, "prn_max_doses_per_day", None),
            prn_min_interval_minutes=getattr(p, "prn_min_interval_minutes", None),
            min_interval_minutes=getattr(p, "min_interval_minutes", None),
            max_doses_per_24h=getattr(p, "max_doses_per_24h", None),
            hold_rules=p.hold_rules,
            start_date=p.start_date,
            end_date=p.end_date,
            weekly_weekdays=getattr(p, "weekly_weekdays", None),
            status=p.status,
            created_at=p.created_at,
            updated_at=p.updated_at,
        )
        for p in parts
    ]

    return MedicationOrderRead(
        id=order.id,
        org_id=order.org_id,
        facility_id=order.facility_id,
        resident_id=order.resident_id,
        inbound_order_id=order.inbound_order_id,
        order_source=order.order_source,
        medication_name=order.medication_name,
        ndc=order.ndc,
        strength=order.strength,
        dosage=order.dosage,
        route=order.route,
        frequency=order.frequency,
        order_type=order.order_type,
        schedules=normalize_schedule_times(order.schedules or []),
        sliding_scale=order.sliding_scale,
        vitals_hold_rule=order.vitals_hold_rule,
        is_controlled=bool(order.is_controlled),
        dea_schedule=order.dea_schedule,
        instructions=order.instructions,
        prescriber_name=order.prescriber_name,
        start_date=order.start_date,
        end_date=order.end_date,
        weekly_weekdays=order.weekly_weekdays,
        status=order.status,
        rx_number=order.rx_number,
        signed_off_by=order.signed_off_by,
        signed_off_at=order.signed_off_at,
        lyric_assisted=bool(order.lyric_assisted),
        reviewed_by=order.reviewed_by,
        reviewed_at=order.reviewed_at,
        required_vital_ids=list(order.required_vital_ids or []),
        parts=part_reads,
        created_by=order.created_by,
        created_at=order.created_at,
        updated_at=order.updated_at,
        controlled_admin_witness_policy=policy,
    )


@router.get("/administrations/{admin_id}")
async def get_administration_detail(
    admin_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ORDER_TAB_READ_ROLES),
):
    """Full transaction detail for a single MAR administration cell (interactive grid drill-down)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    res = await db.execute(
        select(MedAdministration).where(
            MedAdministration.id == admin_id,
            MedAdministration.facility_id == facility_id,
        )
    )
    admin = res.scalar_one_or_none()
    if not admin:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Administration record not found",
        )

    administered_by_name = admin.administered_by_name
    administered_by_role = None
    if admin.administered_by:
        ures = await db.execute(select(User).where(User.id == admin.administered_by))
        urow = ures.scalar_one_or_none()
        if urow:
            administered_by_role = (
                getattr(urow, "platform_role", None) or getattr(urow, "role", None) or None
            )
            if not administered_by_name:
                administered_by_name = (
                    getattr(urow, "full_name", None) or getattr(urow, "email", None)
                )

    witness_role = None
    if admin.witness_user_id:
        wres = await db.execute(select(User).where(User.id == admin.witness_user_id))
        wrow = wres.scalar_one_or_none()
        if wrow:
            witness_role = (
                getattr(wrow, "platform_role", None) or getattr(wrow, "role", None) or None
            )

    policy = await _resolve_controlled_witness_policy(db, UUID(org_id_raw), facility_id)

    return {
        "id": str(admin.id),
        "order_id": str(admin.order_id),
        "order_part_id": str(admin.order_part_id) if admin.order_part_id else None,
        "resident_id": str(admin.resident_id),
        "status": admin.status,
        "administered_at": admin.administered_at.isoformat()
        if admin.administered_at
        else None,
        "administered_by_name": administered_by_name,
        "administered_by_role": administered_by_role,
        "dose_given": admin.dose_given,
        "notes": admin.notes,
        "hold_reason": admin.hold_override_reason,
        "refusal_reason": None,
        "variance_reason": admin.late_entry_reason if admin.is_late_entry else None,
        "vitals_snapshot": admin.vitals_snapshot,
        "witness_name": admin.witness_name,
        "witness_role": witness_role,
        "witnessed_at": getattr(admin, "witnessed_at", None).isoformat()
        if getattr(admin, "witnessed_at", None)
        else None,
        "waste_qty": admin.waste_quantity,
        "waste_reason": admin.waste_reason,
        "prn_followup_note": admin.prn_followup_note,
        "prn_effectiveness": admin.prn_followup_outcome,
        "is_late_entry": bool(admin.is_late_entry),
        "resolved_by_name": None,
        "controlled_admin_witness_policy": policy,
    }


# =============================================================================
# Step 10A: eMAR Pass, Receive Meds HL7 Intake Queue, PID-3 Linking
# =============================================================================

# Roles that can access eMAR board and receive meds
EMAR_BOARD_ROLES = ["director_nursing", "rn", "lpn", "rph", "med_aide", "org_admin", "platform_super_admin", "super_admin"]

EMAR_ORDER_ROLES = ["director_nursing", "rph", "rn", "lpn", "org_admin", "platform_super_admin", "super_admin"]

EMAR_ADMIN_ROLES = ["rn", "lpn", "np", "pa", "md", "do", "rph", "med_aide", "director_nursing", "org_admin", "platform_super_admin", "super_admin", "corp_admin", "executive_director", "don", "clinical_director"]

def _part_due_bucket(
    part,
    local_hour: int,
    now: datetime,
    administered_part_ids_today: set,
    *,
    early_grace_minutes: int = 60,
    late_grace_minutes: int = 60,
) -> str:
    """Compute the due bucket for a single medication order part using facility pass-window grace."""
    today = now.date()
    if part.start_date and part.start_date > today:
        return "future_step"
    if part.part_type == "prn":
        return "prn"

    scheduled_times = part.scheduled_times or []
    if not scheduled_times:
        return "upcoming_today"

    # Local "now" time-of-minute for the facility clock
    now_minute = local_hour * 60 + now.minute

    best_bucket = "upcoming_today"
    for st in scheduled_times:
        try:
            sh, sm = str(st).split(":")
            sched_minute = int(sh) * 60 + int(sm)
        except Exception:
            continue
        # Signed delta: positive = past scheduled time (late), negative = before scheduled time (early)
        raw_delta = now_minute - sched_minute
        if raw_delta > 720:
            raw_delta -= 1440
        elif raw_delta < -720:
            raw_delta += 1440
        administered = part.id in administered_part_ids_today
        if -early_grace_minutes <= raw_delta <= late_grace_minutes and not administered:
            return "due_now"  # most urgent; short-circuit
        if not administered:
            if raw_delta > late_grace_minutes:
                best_bucket = "overdue"
            else:
                best_bucket = "upcoming_today"
        else:
            best_bucket = "completed_today"
    return best_bucket


@router.get("/board", response_model=MarBoardRead, status_code=status.HTTP_200_OK)
async def emar_board(
    facility_id: Optional[UUID] = None,
    resident_id: Optional[UUID] = None,
    wing_id: Optional[UUID] = None,
    med_cart: Optional[str] = None,
    med_cart_id: Optional[UUID] = None,
    station_id: Optional[UUID] = None,
    shift_window: str = Query("due_now", description="'due_now', 'overdue', 'am', 'midday', 'pm', 'hs', 'prn', 'all'"),
    local_hour: Optional[int] = Query(None, description="Nurse's local facility clock hour (0-23), defaults to America/Boise / UTC fallback"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_BOARD_ROLES),
):
    """
    Shift MAR board with real clinical DUE NOW / shift / cart / resident filtering.
    Returns only medication_orders with status IN ('active', 'held') — never unapproved
    inbound_pharmacy_orders. Computes a per-part due_bucket so `due_now` reflects only
    medication parts actually due right now (never future titration steps or all active orders).
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    org_id = UUID(org_id_raw)
    role = ctx.get("role", "")

    # Determine target facility with fallback to org's clinical facilities
    target_facility_id = facility_id or UUID(facility_id_raw)

    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == target_facility_id)
    )
    clinical_enabled = fac_result.scalar_one_or_none()
    if not clinical_enabled:
        fallback_result = await db.execute(
            select(Facility.id)
            .where(
                Facility.org_id == org_id,
                Facility.clinical_enabled == True,  # noqa: E712
                Facility.is_active == True,  # noqa: E712
            )
            .order_by(Facility.created_at.asc())
            .limit(1)
        )
        fallback_facility_id = fallback_result.scalar_one_or_none()
        if not fallback_facility_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="No clinical facilities found in your organization",
            )
        target_facility_id = fallback_facility_id

    # Local hour for due-now computation (America/Boise default, UTC fallback)
    if local_hour is None:
        try:
            from zoneinfo import ZoneInfo
            local_hour = datetime.now(ZoneInfo("America/Boise")).hour
        except Exception:
            local_hour = datetime.now(timezone.utc).hour
    local_hour = max(0, min(23, int(local_hour)))
    now = datetime.now(timezone.utc)

    # Resolve active FAC ID's custom shifts and early/late pass grace windows
    shift_cfg = await resolve_facility_shift_config(db, org_id, target_facility_id)
    clinical_policy = await resolve_effective_clinical_policy(db, org_id, target_facility_id)
    policy_timing_windows = clinical_policy.get("timing_windows") or {}
    early_grace_minutes = int(shift_cfg.get("early_grace_minutes", 60))
    late_grace_minutes = int(shift_cfg.get("late_grace_minutes", 60))
    shift_by_code = {
        str(s.get("code", "")).strip().lower(): s
        for s in (shift_cfg.get("shifts") or [])
        if s.get("code")
    }
    matched_custom_shift = shift_by_code.get((shift_window or "").strip().lower())

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Base query: active/held orders for the facility, joined to resident + wing
        q = (
            select(EmarMedicationOrder, CensusResident, Wing)
            .join(CensusResident, CensusResident.id == EmarMedicationOrder.resident_id)
            .outerjoin(Wing, Wing.id == CensusResident.current_bed_id)  # wing via bed
            .where(
                EmarMedicationOrder.facility_id == target_facility_id,
                EmarMedicationOrder.status.in_(["active", "held"]),
            )
        )
        # Scope by org for org-wide roles; facility-scoped roles already limited by RLS
        if role in ("org_admin", "platform_super_admin", "super_admin"):
            q = q.where(CensusResident.org_id == org_id)
        if resident_id:
            q = q.where(EmarMedicationOrder.resident_id == resident_id)
        if wing_id:
            q = q.where(CensusResident.current_bed_id.in_(
                select(Bed.id).where(Bed.wing_id == wing_id)
            ))
        if med_cart:
            q = q.where(Wing.med_cart_name == med_cart)
        if med_cart_id:
            q = q.where(CensusResident.med_cart_id == med_cart_id)
        if station_id:
            q = q.where(
                CensusResident.med_cart_id.in_(
                    select(MedCart.id).where(
                        MedCart.station_id == station_id,
                        MedCart.is_active == True,  # noqa: E712
                    )
                )
            )

        orders_result = await db.execute(q.order_by(EmarMedicationOrder.created_at.asc()))
        rows = orders_result.all()

        # Preload cart & station metadata for resident cart labels (gracefully skipped in lightweight mocks)
        cart_meta_by_id: dict[UUID, tuple[str, Optional[str]]] = {}
        if isinstance(db, AsyncSession):
            try:
                cart_rows = await db.execute(
                    select(MedCart.id, MedCart.name, NursingStation.name)
                    .outerjoin(NursingStation, NursingStation.id == MedCart.station_id)
                    .where(MedCart.facility_id == target_facility_id, MedCart.is_active == True)  # noqa: E712
                )
                for cid, cname, sname in cart_rows.all():
                    cart_meta_by_id[cid] = (cname, sname)
            except Exception:
                cart_meta_by_id = {}

        order_reads = []
        due_now_count = 0
        controlled_count = 0
        pending_count = 0

        for order, resident, wing in rows:
            # Pending receive meds count (unmatched/pending_review inbound for this facility)
            # (computed once below; keep here simple)
            # Parts for this order
            parts_result = await db.execute(
                select(MedicationOrderPart).where(
                    MedicationOrderPart.order_id == order.id,
                ).order_by(MedicationOrderPart.part_number.asc())
            )
            parts = parts_result.scalars().all()

            # Latest administration for this order
            latest_admin_result = await db.execute(
                select(MedAdministration).where(
                    MedAdministration.order_id == order.id,
                ).order_by(MedAdministration.administered_at.desc()).limit(1)
            )
            latest_admin = latest_admin_result.scalar_one_or_none()

            # Administrations in last 48h for this order (for due_bucket + server-authoritative cooldowns)
            today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
            cooldown_lookback = now - timedelta(hours=48)
            admin_recent_result = await db.execute(
                select(MedAdministration).where(
                    MedAdministration.order_id == order.id,
                    MedAdministration.administered_at >= cooldown_lookback,
                ).order_by(MedAdministration.administered_at.desc())
            )
            recent_admins = list(admin_recent_result.scalars().all())
            administered_part_ids_today = {
                a.order_part_id
                for a in recent_admins
                if a.order_part_id and a.administered_at >= today_start
            }
            recent_given_all = [a for a in recent_admins if (a.status or "").lower() == "given"]

            # Order-level cooldown metadata
            order_min_interval = (
                getattr(order, "min_interval_minutes", None)
                or parse_interval_minutes(order.frequency)
                or parse_interval_minutes(order.instructions)
            )
            order_max_24h = getattr(order, "max_doses_per_24h", None)
            order_cd = compute_order_cooldown(
                min_interval_minutes=order_min_interval,
                max_doses_per_24h=order_max_24h,
                recent_given_admins=recent_given_all,
                now=now,
            )

            # Compute per-part due_bucket & cooldown metadata (respecting per-order timing_mode + live policy)
            eff_early_grace, eff_late_grace = resolve_order_timing_window(
                getattr(order, "timing_mode", "standard"),
                early_grace_minutes,
                late_grace_minutes,
                getattr(order, "liberal_window_before_min", None),
                getattr(order, "liberal_window_after_min", None),
                policy_timing_windows=policy_timing_windows,
            )
            part_reads = []
            order_due_bucket = "future_step"
            for p in parts:
                bucket = _part_due_bucket(
                    p,
                    local_hour,
                    now,
                    administered_part_ids_today,
                    early_grace_minutes=eff_early_grace,
                    late_grace_minutes=eff_late_grace,
                )
                part_min_interval = (
                    getattr(p, "min_interval_minutes", None)
                    or getattr(p, "prn_min_interval_minutes", None)
                    or parse_interval_minutes(p.frequency)
                    or order_min_interval
                )
                part_max_24h = (
                    getattr(p, "max_doses_per_24h", None)
                    or getattr(p, "prn_max_doses_per_day", None)
                    or order_max_24h
                )
                part_given = [
                    a for a in recent_given_all
                    if a.order_part_id is None or a.order_part_id == p.id
                ]
                part_cd = compute_order_cooldown(
                    min_interval_minutes=part_min_interval,
                    max_doses_per_24h=part_max_24h,
                    recent_given_admins=part_given,
                    now=now,
                )
                part_reads.append(
                    MedicationOrderPartRead(
                        id=p.id,
                        org_id=p.org_id,
                        facility_id=p.facility_id,
                        order_id=p.order_id,
                        part_number=p.part_number,
                        tq1_sequence=p.tq1_sequence,
                        part_label=p.part_label,
                        part_type=p.part_type,
                        dose=p.dose,
                        frequency=p.frequency,
                        scheduled_times=normalize_schedule_times(p.scheduled_times),
                        part_instructions=p.part_instructions,
                        prn_indication=p.prn_indication,
                        prn_max_doses_per_day=getattr(p, "prn_max_doses_per_day", None),
                        prn_min_interval_minutes=getattr(p, "prn_min_interval_minutes", None),
                        min_interval_minutes=part_cd["min_interval_minutes"],
                        max_doses_per_24h=part_cd["max_doses_per_24h"],
                        hold_rules=p.hold_rules,
                        start_date=p.start_date,
                        end_date=p.end_date,
                        weekly_weekdays=p.weekly_weekdays,
                        status=p.status,
                        created_at=p.created_at,
                        updated_at=p.updated_at,
                        due_bucket=bucket,
                        last_given_at=part_cd["last_given_at"],
                        last_given_by=part_cd["last_given_by"],
                        next_eligible_at=part_cd["next_eligible_at"],
                        cooldown_total_seconds=part_cd["cooldown_total_seconds"],
                        cooldown_remaining_seconds=part_cd["cooldown_remaining_seconds"],
                        cooldown_active=part_cd["cooldown_active"],
                        doses_given_24h=part_cd["doses_given_24h"],
                        cooldown_reason=part_cd["cooldown_reason"],
                    )
                )
                if bucket == "due_now":
                    order_due_bucket = "due_now"
                    due_now_count += 1
                elif order_due_bucket not in ("due_now",) and bucket == "overdue":
                    order_due_bucket = "overdue"
                elif order_due_bucket not in ("due_now", "overdue") and bucket in ("upcoming_today", "prn"):
                    order_due_bucket = bucket

            # Shift-window & pass-round filter (supports dynamic facility shifts, Due Now incl. Overdue, and zero black-hole orders)
            all_order_slots = list(normalize_schedule_times(order.schedules))
            for pr in part_reads:
                all_order_slots.extend(pr.scheduled_times or [])
            # Ensure sliding-scale / AC Meals insulin orders carry realistic mealtime slots instead of falling into a black hole
            if (
                not all_order_slots
                and (
                    order.order_type == "sliding_scale"
                    or "insulin" in str(order.medication_name or "").lower()
                )
            ):
                all_order_slots = ["07:30", "11:30", "17:00"]

            if matched_custom_shift is not None:
                in_shift = any(
                    is_slot_in_shift(
                        slot,
                        matched_custom_shift["start_time"],
                        matched_custom_shift["end_time"],
                        matched_custom_shift.get("crosses_midnight"),
                    )
                    for slot in all_order_slots
                )
                include_order = in_shift or order.order_type == "prn" or not all_order_slots
            elif shift_window == "all":
                include_order = True
            elif shift_window == "due_now":
                # Pin Overdue orders inside Due Now alongside active pass-window orders
                include_order = order_due_bucket in ("due_now", "overdue")
            elif shift_window == "prn":
                # Unscheduled orders (PRN or as-needed sliding scale) are always reachable under PRN
                include_order = order_due_bucket == "prn" or order.order_type == "prn" or not all_order_slots
            else:
                include_order = order_due_bucket == shift_window

            effective_schedules = normalize_schedule_times(order.schedules) or (
                ["07:30", "11:30", "17:00"]
                if (order.order_type == "sliding_scale" or "insulin" in str(order.medication_name or "").lower())
                else []
            )

            if not include_order:
                pass
            else:
                resident_has_photo = bool(resident.photo_storage_key)
                order_reads.append(MarBoardOrder(
                    order_id=order.id,
                    resident_id=order.resident_id,
                    resident_mrn=resident.mrn,
                    medication_name=order.medication_name,
                    strength=order.strength,
                    dosage=order.dosage,
                    route=order.route,
                    frequency=order.frequency,
                    order_type=order.order_type,
                    schedules=effective_schedules,
                    sliding_scale=order.sliding_scale,
                    vitals_hold_rule=order.vitals_hold_rule,
                    is_controlled=order.is_controlled,
                    dea_schedule=order.dea_schedule,
                    status=order.status,
                    rx_number=order.rx_number,
                    wing_id=str(wing.id) if wing else None,
                    wing_name=wing.name if wing else None,
                    med_cart_id=getattr(resident, "med_cart_id", None),
                    med_cart_name=(
                        cart_meta_by_id[resident.med_cart_id][0]
                        if getattr(resident, "med_cart_id", None) in cart_meta_by_id
                        else (wing.med_cart_name if wing else None)
                    ),
                    station_name=(
                        cart_meta_by_id[resident.med_cart_id][1]
                        if getattr(resident, "med_cart_id", None) in cart_meta_by_id
                        else None
                    ),
                    weekly_weekdays=order.weekly_weekdays,
                    resident_has_photo=resident_has_photo,
                    resident_photo_url=(
                        f"/api/v1/census/residents/{resident.id}/photo"
                        if resident_has_photo else None
                    ),
                    parts=part_reads,
                    last_administered_at=latest_admin.administered_at if latest_admin else None,
                    last_status=latest_admin.status if latest_admin else None,
                    required_vital_ids=list(order.required_vital_ids or []),
                    min_interval_minutes=order_cd["min_interval_minutes"],
                    max_doses_per_24h=order_cd["max_doses_per_24h"],
                    timing_mode=getattr(order, "timing_mode", "standard") or "standard",
                    liberal_window_before_min=getattr(order, "liberal_window_before_min", None),
                    liberal_window_after_min=getattr(order, "liberal_window_after_min", None),
                    prn_max_frequency=getattr(order, "prn_max_frequency", None),
                    prn_reason_for_admin=getattr(order, "prn_reason_for_admin", None),
                    template_id=getattr(order, "template_id", None),
                    last_given_at=order_cd["last_given_at"],
                    last_given_by=order_cd["last_given_by"],
                    next_eligible_at=order_cd["next_eligible_at"],
                    cooldown_total_seconds=order_cd["cooldown_total_seconds"],
                    cooldown_remaining_seconds=order_cd["cooldown_remaining_seconds"],
                    cooldown_active=order_cd["cooldown_active"],
                    doses_given_24h=order_cd["doses_given_24h"],
                    cooldown_reason=order_cd["cooldown_reason"],
                ))
            if order.is_controlled:
                controlled_count += 1

        # Count pending receive meds for summary
        pending_result = await db.execute(
            select(func.count(InboundPharmacyOrder.id)).where(
                InboundPharmacyOrder.facility_id == target_facility_id,
                InboundPharmacyOrder.status.in_(["unmatched", "pending_review"]),
            )
        )
        pending_count = pending_result.scalar_one() or 0

        return MarBoardRead(
            summary=MarBoardSummary(
                facility_id=target_facility_id,
                due_now=due_now_count,
                holds_active=0,
                prn_followups_due=0,
                receive_meds_pending=pending_count,
                controlled_count=controlled_count,
                controlled_admin_witness_policy=str(
                    clinical_policy.get("controlled_admin_witness_policy") or "c2_only"
                ),
            ),
            orders=order_reads,
        )


@router.get("/receive-meds", response_model=list[InboundPharmacyOrderRead], status_code=status.HTTP_200_OK)
async def receive_meds(
    facility_id: Optional[UUID] = None,
    status_filter: Optional[str] = Query(
        None, description="Filter inbound orders by status (e.g. 'rejected' for the Rejected sub-tab)"
    ),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_BOARD_ROLES),
) -> list[InboundPharmacyOrderRead]:
    """
    List unmatched and pending_review inbound pharmacy orders for the facility.
    When `status` is supplied (e.g. 'rejected') only orders with that status are
    returned, joined with the reviewing user so the Rejected sub-tab can show the
    rejection reason, nurse name, and timestamp.
    Joins core_census.residents so every pending_review row returns matched resident
    fields. Enforces that any inbound order with resident_id IS NULL always has
    status = 'unmatched' (never 'pending_review').
    """
    user_id_raw = ctx.get("user_id")
    org_id_raw = ctx.get("org_id")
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
    org_id = UUID(org_id_raw)
    facility_id_raw = ctx.get("facility_id")

    # Determine target facility: explicit param first, then session facility.
    # Zero-facility sessions (brand-new org / just-created first property) pass
    # facility_id explicitly, so a missing session facility_id is not a 403.
    target_facility_id = facility_id or (
        UUID(str(facility_id_raw)) if facility_id_raw else None
    )
    if target_facility_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="facility_id is required",
        )

    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == target_facility_id)
    )
    clinical_enabled = fac_result.scalar_one_or_none()
    if not clinical_enabled:
        fallback_result = await db.execute(
            select(Facility.id)
            .where(
                Facility.org_id == org_id,
                Facility.clinical_enabled == True,  # noqa: E712
                Facility.is_active == True,  # noqa: E712
            )
            .order_by(Facility.created_at.asc())
            .limit(1)
        )
        fallback_facility_id = fallback_result.scalar_one_or_none()
        if not fallback_facility_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="No clinical facilities found in your organization",
            )
        target_facility_id = fallback_facility_id

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Data integrity: any inbound order with resident_id IS NULL must never be
        # 'pending_review' — reset only those back to 'unmatched'. Leave 'accepted'
        # and 'rejected' orders untouched.
        await db.execute(
            text(
                """
                UPDATE core_emar.inbound_pharmacy_orders
                SET status = 'unmatched'
                WHERE resident_id IS NULL
                  AND facility_id = :facility_id
                  AND status = 'pending_review'
                """
            ),
            {"facility_id": target_facility_id},
        )

        # Build the status filter: pending queue by default, or a single status
        # (e.g. 'rejected') for the Rejected sub-tab.
        statuses: list[str] = ["unmatched", "pending_review"]
        if status_filter:
            statuses = [status_filter]

        # Join residents so matched rows return resident fields, and the reviewing
        # user so rejected rows can show the rejecting nurse's name.
        result = await db.execute(
            select(InboundPharmacyOrder, CensusResident, User)
            .outerjoin(
                CensusResident,
                CensusResident.id == InboundPharmacyOrder.resident_id,
            )
            .outerjoin(User, User.id == InboundPharmacyOrder.reviewed_by)
            .where(
                InboundPharmacyOrder.facility_id == target_facility_id,
                InboundPharmacyOrder.status.in_(statuses),
            )
            .order_by(InboundPharmacyOrder.created_at.asc())
        )
        rows = result.all()

        return [
            InboundPharmacyOrderRead(
                id=o.id,
                org_id=o.org_id,
                facility_id=o.facility_id,
                pharmacy_source=o.pharmacy_source,
                hl7_message_type=o.hl7_message_type,
                external_order_id=o.external_order_id,
                external_patient_id=o.external_patient_id,
                patient_name_raw=o.patient_name_raw,
                resident_id=o.resident_id,
                matched_resident_name=(f"{r.first_name} {r.last_name}" if r else None),
                matched_resident_preferred_name=(r.preferred_name if r else None),
                matched_resident_mrn=(r.mrn if r else None),
                matched_room_label=None,
                medication_name=o.medication_name,
                ndc=o.ndc,
                strength=o.strength,
                dosage=o.dosage,
                route=o.route,
                frequency=o.frequency,
                raw_sig=o.raw_sig,
                structured_schedules=o.structured_schedules or [],
                sliding_scale=o.sliding_scale,
                is_controlled=o.is_controlled,
                dea_schedule=o.dea_schedule,
                status=o.status,
                match_conflict=o.match_conflict,
                raw_hl7_payload=o.raw_hl7_payload,
                rx_number=o.rx_number,
                reviewed_by=o.reviewed_by,
                reviewed_at=o.reviewed_at,
                rejection_reason=o.rejection_reason,
                reviewed_by_name=(u.full_name if u else None),
                created_at=o.created_at,
            )
            for o, r, u in rows
        ]


@router.post("/receive-meds/ingest", response_model=InboundPharmacyOrderRead, status_code=status.HTTP_201_CREATED)
async def ingest_pharmacy_order(
    ingest: IngestPharmacyOrder,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_BOARD_ROLES),
):
    """
    Ingest an inbound pharmacy order payload.
    Automatically checks pharmacy_resident_links for (facility_id, pharmacy_source, external_patient_id)
    and sets resident_id + status='pending_review' if previously linked, or status='unmatched' if first-time.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    # Verify facility is clinical
    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == facility_id)
    )
    clinical_enabled = fac_result.scalar_one_or_none()
    if not clinical_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Check for existing pharmacy-resident link strictly scoped to org_id + facility_id
        link_result = await db.execute(
            select(PharmacyResidentLink).where(
                PharmacyResidentLink.org_id == UUID(org_id_raw),
                PharmacyResidentLink.facility_id == facility_id,
                PharmacyResidentLink.pharmacy_source == ingest.pharmacy_source,
                PharmacyResidentLink.external_patient_id == ingest.external_patient_id,
            )
        )
        link = link_result.scalar_one_or_none()

        resident_id = None
        order_status = "unmatched"
        match_conflict = None

        if link:
            res_lookup = await db.execute(
                select(CensusResident).where(
                    CensusResident.id == link.resident_id,
                    CensusResident.org_id == UUID(org_id_raw),
                    CensusResident.facility_id == facility_id,
                )
            )
            linked_res = res_lookup.scalar_one_or_none()
            if linked_res:
                ok, conflict_msg = corroborate_resident_identity(
                    linked_res,
                    ingest.patient_name_raw,
                    getattr(ingest, "patient_dob_raw", None),
                )
                if ok:
                    resident_id = linked_res.id
                    order_status = "pending_review"
                else:
                    resident_id = None
                    order_status = "unmatched"
                    match_conflict = conflict_msg

        new_order = InboundPharmacyOrder(
            id=uuid4(),
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            pharmacy_source=ingest.pharmacy_source,
            hl7_message_type=ingest.hl7_message_type,
            external_order_id=ingest.external_order_id,
            external_patient_id=ingest.external_patient_id,
            patient_name_raw=ingest.patient_name_raw,
            resident_id=resident_id,
            medication_name=ingest.medication_name,
            ndc=ingest.ndc,
            strength=ingest.strength,
            dosage=ingest.dosage,
            route=ingest.route,
            frequency=ingest.frequency,
            raw_sig=ingest.raw_sig,
            structured_schedules=ingest.structured_schedules or [],
            sliding_scale=ingest.sliding_scale,
            is_controlled=ingest.is_controlled,
            dea_schedule=ingest.dea_schedule,
            status=order_status,
            match_conflict=match_conflict,
            raw_hl7_payload=ingest.raw_hl7_payload,
        )
        db.add(new_order)
        if resident_id is not None:
            try:
                await auto_link_resident_pharmacy(
                    db,
                    org_id=UUID(org_id_raw),
                    facility_id=facility_id,
                    resident_id=resident_id,
                    pharmacy_source_code=ingest.pharmacy_source,
                    assigned_by=UUID(user_id_raw),
                )
            except Exception:
                # Non-fatal if pharmacy_facility_links table/source has no matching pharmacy org
                pass
        await emit_domain_event(
            db,
            event_name=EVENT_INBOUND_ORDER_RECEIVED,
            ctx=ctx,
            table_name="core_emar.inbound_pharmacy_orders",
            record_id=new_order.id,
            payload={
                "inbound_order_id": str(new_order.id),
                "resident_id": str(resident_id) if resident_id else None,
                "medication_name": new_order.medication_name,
                "pharmacy_source": new_order.pharmacy_source,
                "status": new_order.status,
            },
        )
        await db.flush()
        await db.refresh(new_order)

        return InboundPharmacyOrderRead(
            id=new_order.id,
            org_id=new_order.org_id,
            facility_id=new_order.facility_id,
            pharmacy_source=new_order.pharmacy_source,
            hl7_message_type=new_order.hl7_message_type,
            external_order_id=new_order.external_order_id,
            external_patient_id=new_order.external_patient_id,
            patient_name_raw=new_order.patient_name_raw,
            resident_id=new_order.resident_id,
            medication_name=new_order.medication_name,
            ndc=new_order.ndc,
            strength=new_order.strength,
            dosage=new_order.dosage,
            route=new_order.route,
            frequency=new_order.frequency,
            raw_sig=new_order.raw_sig,
            structured_schedules=new_order.structured_schedules or [],
            sliding_scale=new_order.sliding_scale,
            is_controlled=new_order.is_controlled,
            dea_schedule=new_order.dea_schedule,
            status=new_order.status,
            match_conflict=getattr(new_order, "match_conflict", None),
            raw_hl7_payload=new_order.raw_hl7_payload,
            reviewed_by=new_order.reviewed_by,
            reviewed_at=new_order.reviewed_at,
            created_at=new_order.created_at,
        )


@router.post("/receive-meds/{inbound_id}/link-and-accept", response_model=MedicationOrderRead, status_code=status.HTTP_201_CREATED)
async def link_and_accept_order(
    inbound_id: UUID,
    link_data: LinkAndAcceptOrder,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """
    Links resident_id to the inbound pharmacy order (upserting pharmacy_resident_links
    and updating core_census.residents.external_pharmacy_id), allows optional schedule/Sig edits,
    promotes the order into core_emar.medication_orders, and logs to core_audit.ledger.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    # Verify facility is clinical
    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == facility_id)
    )
    clinical_enabled = fac_result.scalar_one_or_none()
    if not clinical_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Fetch the inbound order
        inbound_result = await db.execute(
            select(InboundPharmacyOrder).where(
                InboundPharmacyOrder.id == inbound_id,
                InboundPharmacyOrder.facility_id == facility_id,
            )
        )
        inbound = inbound_result.scalar_one_or_none()
        if not inbound:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Inbound pharmacy order not found",
            )

        # Upsert pharmacy_resident_link
        existing_link_result = await db.execute(
            select(PharmacyResidentLink).where(
                PharmacyResidentLink.facility_id == facility_id,
                PharmacyResidentLink.pharmacy_source == inbound.pharmacy_source,
                PharmacyResidentLink.external_patient_id == inbound.external_patient_id,
            )
        )
        existing_link = existing_link_result.scalar_one_or_none()

        if existing_link:
            existing_link.resident_id = link_data.resident_id
            existing_link.linked_by = link_data.linked_by
            existing_link.linked_at = datetime.now(timezone.utc)
        else:
            new_link = PharmacyResidentLink(
                id=uuid4(),
                org_id=UUID(org_id_raw),
                facility_id=facility_id,
                pharmacy_source=inbound.pharmacy_source,
                external_patient_id=inbound.external_patient_id,
                resident_id=link_data.resident_id,
                linked_by=link_data.linked_by,
            )
            db.add(new_link)

        # Update resident's external_pharmacy_id
        await db.execute(
            text("""
                UPDATE core_census.residents
                SET external_pharmacy_id = :epid
                WHERE id = :rid
            """),
            {"epid": inbound.external_patient_id, "rid": link_data.resident_id},
        )

        # Promote to medication_order
        new_order_id = uuid4()
        start_date = link_data.start_date or date.today()

        promoted_order = EmarMedicationOrder(
            id=new_order_id,
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            resident_id=link_data.resident_id,
            inbound_order_id=inbound_id,
            order_source="pharmacy_hl7",
            medication_name=link_data.medication_name or inbound.medication_name,
            ndc=inbound.ndc,
            strength=link_data.strength or inbound.strength,
            dosage=link_data.dosage or inbound.dosage,
            route=link_data.route or inbound.route,
            frequency=link_data.frequency or inbound.frequency,
            order_type="scheduled",
            schedules=link_data.schedules if link_data.schedules is not None else (inbound.structured_schedules or []),
            sliding_scale=link_data.sliding_scale if link_data.sliding_scale is not None else inbound.sliding_scale,
            vitals_hold_rule=link_data.vitals_hold_rule,
            is_controlled=inbound.is_controlled,
            is_stat=link_data.is_stat,
            dea_schedule=inbound.dea_schedule,
            instructions=link_data.instructions,
            prescriber_name=link_data.prescriber_name,
            start_date=start_date,
            status="active",
            rx_number=link_data.rx_number or inbound.rx_number,
            signed_off_by=None,
            signed_off_at=None,
            lyric_assisted=bool(link_data.lyric_assisted),
            # Approving a pharmacy-sent inbound order *is* the mandatory clinical
            # review (migration 051). Reviewer is the clinician who approved it;
            # manual-entry orders continue to require distinct second-person
            # review enforcement at administration time.
            reviewed_by=link_data.linked_by,
            reviewed_at=datetime.now(timezone.utc),
            required_vital_ids=list(link_data.required_vital_ids or []),
            min_interval_minutes=(
                link_data.min_interval_minutes
                or parse_interval_minutes(link_data.frequency or inbound.frequency)
                or parse_interval_minutes(link_data.instructions or inbound.raw_sig)
            ),
            max_doses_per_24h=link_data.max_doses_per_24h,
            created_by=link_data.linked_by,
        )
        db.add(promoted_order)
        await db.flush()  # Flush to get new_order.id for parts

        # Auto-assign pharmacy to resident on manual link/approval (ON CONFLICT DO NOTHING)
        try:
            await auto_link_resident_pharmacy(
                db,
                org_id=UUID(org_id_raw),
                facility_id=facility_id,
                resident_id=link_data.resident_id,
                pharmacy_source_code=inbound.pharmacy_source,
                assigned_by=link_data.linked_by or UUID(user_id_raw),
            )
        except Exception:
            pass

        # Create order parts if provided, otherwise auto-create Part 1 from inbound order
        if link_data.parts:
            for part_data in link_data.parts:
                part = MedicationOrderPart(
                    id=uuid4(),
                    org_id=UUID(org_id_raw),
                    facility_id=facility_id,
                    order_id=new_order_id,
                    part_number=part_data.part_number,
                    tq1_sequence=part_data.tq1_sequence,
                    part_label=part_data.part_label,
                    part_type=part_data.part_type,
                    dose=part_data.dose,
                    frequency=part_data.frequency,
                    scheduled_times=part_data.scheduled_times or [],
                    part_instructions=part_data.part_instructions,
                    prn_indication=part_data.prn_indication,
                    hold_rules=part_data.hold_rules,
                    max_24h_dose_amount=part_data.max_24h_dose_amount,
                    max_24h_dose_unit=part_data.max_24h_dose_unit,
                    start_date=part_data.start_date or start_date,
                    end_date=part_data.end_date,
                    status=part_data.status,
                )
                db.add(part)
        else:
            # Auto-create Part 1 from promoted order fields
            part = MedicationOrderPart(
                id=uuid4(),
                org_id=UUID(org_id_raw),
                facility_id=facility_id,
                order_id=new_order_id,
                part_number=1,
                tq1_sequence=1,
                part_label="Part 1",
                part_type="scheduled",
                dose=f"{promoted_order.strength} {promoted_order.dosage}",
                frequency=promoted_order.frequency,
                scheduled_times=promoted_order.schedules or [],
                part_instructions=promoted_order.instructions or "Administer as prescribed.",
                prn_indication=None,
                start_date=start_date,
                end_date=promoted_order.end_date,
                status="active",
            )
            db.add(part)

        # Update inbound order status to accepted
        inbound.status = "accepted"
        inbound.reviewed_by = link_data.linked_by
        inbound.reviewed_at = datetime.now(timezone.utc)

        # Audit ledger entry
        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type="emar_order_accepted",
            actor_id=link_data.linked_by,
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_emar.medication_orders",
            record_id=new_order_id,
            operation="INSERT",
            new_values={
                "action": "link_and_accept",
                "inbound_order_id": str(inbound_id),
                "resident_id": str(link_data.resident_id),
                "external_patient_id": inbound.external_patient_id,
                "medication_name": promoted_order.medication_name,
                "rx_number": link_data.rx_number or inbound.rx_number,
                "part_count": len(link_data.parts) if link_data.parts else 1,
            },
        )
        db.add(ledger_entry)

        await db.commit()
        await db.refresh(promoted_order)

        # Fetch parts for response
        parts_result = await db.execute(
            select(MedicationOrderPart).where(
                MedicationOrderPart.order_id == new_order_id,
            ).order_by(MedicationOrderPart.part_number.asc())
        )
        parts = parts_result.scalars().all()

        return MedicationOrderRead(
            id=promoted_order.id,
            org_id=promoted_order.org_id,
            facility_id=promoted_order.facility_id,
            resident_id=promoted_order.resident_id,
            inbound_order_id=promoted_order.inbound_order_id,
            order_source=promoted_order.order_source,
            medication_name=promoted_order.medication_name,
            ndc=promoted_order.ndc,
            strength=promoted_order.strength,
            dosage=promoted_order.dosage,
            route=promoted_order.route,
            frequency=promoted_order.frequency,
            order_type=promoted_order.order_type,
            schedules=promoted_order.schedules or [],
            sliding_scale=promoted_order.sliding_scale,
            vitals_hold_rule=promoted_order.vitals_hold_rule,
            is_controlled=promoted_order.is_controlled,
            dea_schedule=promoted_order.dea_schedule,
            instructions=promoted_order.instructions,
            prescriber_name=promoted_order.prescriber_name,
            start_date=promoted_order.start_date,
            end_date=promoted_order.end_date,
            status=promoted_order.status,
            rx_number=promoted_order.rx_number,
            parts=[
                MedicationOrderPartRead(
                    id=p.id,
                    org_id=p.org_id,
                    facility_id=p.facility_id,
                    order_id=p.order_id,
                    part_number=p.part_number,
                    tq1_sequence=p.tq1_sequence,
                    part_label=p.part_label,
                    part_type=p.part_type,
                    dose=p.dose,
                    frequency=p.frequency,
                    scheduled_times=p.scheduled_times or [],
                    part_instructions=p.part_instructions,
                    prn_indication=p.prn_indication,
                    hold_rules=p.hold_rules,
                    max_24h_dose_amount=p.max_24h_dose_amount,
                    max_24h_dose_unit=p.max_24h_dose_unit,
                    start_date=p.start_date,
                    end_date=p.end_date,
                    status=p.status,
                    created_at=p.created_at,
                    updated_at=p.updated_at,
                )
                for p in parts
            ],
            signed_off_by=promoted_order.signed_off_by,
            signed_off_at=promoted_order.signed_off_at,
            lyric_assisted=promoted_order.lyric_assisted,
            reviewed_by=promoted_order.reviewed_by,
            reviewed_at=promoted_order.reviewed_at,
            required_vital_ids=list(promoted_order.required_vital_ids or []),
            created_by=promoted_order.created_by,
            created_at=promoted_order.created_at,
            updated_at=promoted_order.updated_at,
        )


@router.post(
    "/receive-meds/{inbound_id}/reject", status_code=status.HTTP_200_OK
)
async def reject_inbound_order(
    inbound_id: UUID,
    reject_data: RejectInboundOrder,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_BOARD_ROLES),
):
    """
    Reject a duplicate or cancelled inbound pharmacy order, setting
    status = 'rejected' and logging to core_audit.ledger.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    org_id = UUID(org_id_raw)
    facility_id = UUID(facility_id_raw)

    # Verify facility is clinical
    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == facility_id)
    )
    clinical_enabled = fac_result.scalar_one_or_none()
    if not clinical_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Fetch the inbound order
        result = await db.execute(
            select(InboundPharmacyOrder).where(
                InboundPharmacyOrder.id == inbound_id,
                InboundPharmacyOrder.facility_id == facility_id,
            )
        )
        inbound = result.scalar_one_or_none()
        if not inbound:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Inbound pharmacy order not found",
            )

        # Only unmatched / pending_review can be rejected
        if inbound.status not in ("unmatched", "pending_review"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Cannot reject order with status '{inbound.status}'",
            )

        previous_status = inbound.status
        inbound.status = "rejected"
        inbound.reviewed_by = UUID(user_id_raw)
        inbound.reviewed_at = datetime.now(timezone.utc)
        inbound.rejection_reason = reject_data.reason

        # Audit ledger entry
        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type="emar_inbound_order_rejected",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=org_id,
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_emar.inbound_pharmacy_orders",
            record_id=inbound_id,
            operation="UPDATE",
            new_values={
                "action": "reject_inbound_order",
                "inbound_order_id": str(inbound_id),
                "external_order_id": inbound.external_order_id,
                "external_patient_id": inbound.external_patient_id,
                "reason": reject_data.reason,
                "previous_status": previous_status,
            },
        )
        db.add(ledger_entry)

        await db.commit()
        await db.refresh(inbound)

        return {
            "id": str(inbound.id),
            "status": inbound.status,
            "reason": reject_data.reason,
            "rejected_by": str(UUID(user_id_raw)),
            "rejected_at": inbound.reviewed_at.isoformat() if inbound.reviewed_at else None,
        }


@router.post("/orders", response_model=MedicationOrderRead, status_code=status.HTTP_201_CREATED)
async def create_medication_order(
    order_data: CreateMedicationOrder,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """
    Manual medication order entry supporting scheduled, prn, multi-part schedules,
    sliding_scale tiers, vitals_hold_rule, ndc, and controlled-substance flags.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    # Verify facility is clinical and load state code for Missouri CSR PRN validation
    fac_result = await db.execute(
        select(Facility.clinical_enabled, Facility.state).where(Facility.id == facility_id)
    )
    fac_row = fac_result.first()
    if not fac_row:
        clinical_enabled, fac_state = None, None
    elif isinstance(fac_row, (tuple, list)) or hasattr(fac_row, "__len__"):
        clinical_enabled = fac_row[0]
        fac_state = fac_row[1] if len(fac_row) > 1 else None
    else:
        clinical_enabled, fac_state = fac_row, None

    if not clinical_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    # Missouri CSR (2026-06-30) PRN order validation guardrail
    validate_missouri_csr_prn_order(
        state_code=fac_state,
        order_type=order_data.order_type,
        prn_max_frequency=order_data.prn_max_frequency,
        prn_reason_for_admin=order_data.prn_reason_for_admin,
    )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        new_order_id = uuid4()
        start_date = order_data.start_date or date.today()

        new_order = EmarMedicationOrder(
            id=new_order_id,
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            resident_id=order_data.resident_id,
            inbound_order_id=order_data.inbound_order_id,
            order_source=order_data.order_source,
            medication_name=order_data.medication_name,
            ndc=order_data.ndc,
            strength=order_data.strength,
            dosage=order_data.dosage,
            route=order_data.route,
            frequency=order_data.frequency,
            order_type=order_data.order_type,
            schedules=order_data.schedules or [],
            sliding_scale=order_data.sliding_scale,
            vitals_hold_rule=order_data.vitals_hold_rule,
            required_vital_ids=order_data.required_vital_ids,
            is_controlled=order_data.is_controlled,
            dea_schedule=order_data.dea_schedule,
            instructions=order_data.instructions,
            prescriber_name=order_data.prescriber_name,
            start_date=start_date,
            end_date=order_data.end_date,
            status="active",
            rx_number=order_data.rx_number,
            signed_off_by=None,
            signed_off_at=None,
            lyric_assisted=order_data.lyric_assisted,
            # reviewed_by/reviewed_at are set server-side when a Lyric-assisted
            # order is created — never trusted from the client payload.
            reviewed_by=UUID(user_id_raw) if order_data.lyric_assisted else None,
            reviewed_at=datetime.now(timezone.utc) if order_data.lyric_assisted else None,
            min_interval_minutes=(
                order_data.min_interval_minutes
                or parse_interval_minutes(order_data.frequency)
                or parse_interval_minutes(order_data.instructions)
            ),
            max_doses_per_24h=order_data.max_doses_per_24h,
            timing_mode=(order_data.timing_mode or "standard").strip().lower(),
            liberal_window_before_min=order_data.liberal_window_before_min,
            liberal_window_after_min=order_data.liberal_window_after_min,
            prn_max_frequency=(order_data.prn_max_frequency or "").strip() or None,
            prn_reason_for_admin=(order_data.prn_reason_for_admin or "").strip() or None,
            template_id=order_data.template_id,
            created_by=UUID(user_id_raw),
        )
        db.add(new_order)
        await db.flush()  # Flush to get new_order.id for parts

        # Create order parts if provided, otherwise auto-create Part 1
        if order_data.parts:
            for part_data in order_data.parts:
                part = MedicationOrderPart(
                    id=uuid4(),
                    org_id=UUID(org_id_raw),
                    facility_id=facility_id,
                    order_id=new_order_id,
                    part_number=part_data.part_number,
                    tq1_sequence=part_data.tq1_sequence,
                    part_label=part_data.part_label,
                    part_type=part_data.part_type,
                    dose=part_data.dose,
                    frequency=part_data.frequency,
                    scheduled_times=part_data.scheduled_times or [],
                    part_instructions=part_data.part_instructions,
                    prn_indication=part_data.prn_indication,
                    hold_rules=part_data.hold_rules,
                    max_24h_dose_amount=part_data.max_24h_dose_amount,
                    max_24h_dose_unit=part_data.max_24h_dose_unit,
                    start_date=part_data.start_date or start_date,
                    end_date=part_data.end_date,
                    status=part_data.status,
                )
                db.add(part)
        else:
            # Auto-create Part 1 from parent order fields
            part = MedicationOrderPart(
                id=uuid4(),
                org_id=UUID(org_id_raw),
                facility_id=facility_id,
                order_id=new_order_id,
                part_number=1,
                tq1_sequence=1,
                part_label="Part 1",
                part_type=order_data.order_type,
                dose=f"{order_data.strength} {order_data.dosage}",
                frequency=order_data.frequency,
                scheduled_times=order_data.schedules or [],
                part_instructions=order_data.instructions or "Administer as prescribed.",
                prn_indication=None,
                start_date=start_date,
                end_date=order_data.end_date,
                status="active",
            )
            db.add(part)

        # Audit ledger entry
        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type="emar_order_created",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_emar.medication_orders",
            record_id=new_order_id,
            operation="INSERT",
            new_values={
                "action": "create_medication_order",
                "resident_id": str(order_data.resident_id),
                "medication_name": order_data.medication_name,
                "order_type": order_data.order_type,
                "is_controlled": order_data.is_controlled,
                "rx_number": order_data.rx_number,
                "part_count": len(order_data.parts) if order_data.parts else 1,
            },
        )
        db.add(ledger_entry)

        await db.commit()
        await db.refresh(new_order)

        # Fetch parts for response
        parts_result = await db.execute(
            select(MedicationOrderPart).where(
                MedicationOrderPart.order_id == new_order_id,
            ).order_by(MedicationOrderPart.part_number.asc())
        )
        parts = parts_result.scalars().all()

        return MedicationOrderRead(
            id=new_order.id,
            org_id=new_order.org_id,
            facility_id=new_order.facility_id,
            resident_id=new_order.resident_id,
            inbound_order_id=new_order.inbound_order_id,
            order_source=new_order.order_source,
            medication_name=new_order.medication_name,
            ndc=new_order.ndc,
            strength=new_order.strength,
            dosage=new_order.dosage,
            route=new_order.route,
            frequency=new_order.frequency,
            order_type=new_order.order_type,
            schedules=new_order.schedules or [],
            sliding_scale=new_order.sliding_scale,
            vitals_hold_rule=new_order.vitals_hold_rule,
            is_controlled=new_order.is_controlled,
            dea_schedule=new_order.dea_schedule,
            instructions=new_order.instructions,
            prescriber_name=new_order.prescriber_name,
            start_date=new_order.start_date,
            end_date=new_order.end_date,
            status=new_order.status,
            rx_number=new_order.rx_number,
            lyric_assisted=new_order.lyric_assisted,
            parts=[
                MedicationOrderPartRead(
                    id=p.id,
                    org_id=p.org_id,
                    facility_id=p.facility_id,
                    order_id=p.order_id,
                    part_number=p.part_number,
                    tq1_sequence=p.tq1_sequence,
                    part_label=p.part_label,
                    part_type=p.part_type,
                    dose=p.dose,
                    frequency=p.frequency,
                    scheduled_times=p.scheduled_times or [],
                    part_instructions=p.part_instructions,
                    prn_indication=p.prn_indication,
                    hold_rules=p.hold_rules,
                    max_24h_dose_amount=p.max_24h_dose_amount,
                    max_24h_dose_unit=p.max_24h_dose_unit,
                    start_date=p.start_date,
                    end_date=p.end_date,
                    status=p.status,
                    created_at=p.created_at,
                    updated_at=p.updated_at,
                )
                for p in parts
            ],
            signed_off_by=new_order.signed_off_by,
            signed_off_at=new_order.signed_off_at,
            reviewed_by=new_order.reviewed_by,
            reviewed_at=new_order.reviewed_at,
            required_vital_ids=list(new_order.required_vital_ids or []),
            created_by=new_order.created_by,
            created_at=new_order.created_at,
            updated_at=new_order.updated_at,
        )


@router.patch(
    "/orders/{order_id}/schedule",
    response_model=MedicationOrderRead,
    status_code=status.HTTP_200_OK,
)
async def update_medication_order_schedule(
    order_id: UUID,
    schedule_data: EmarScheduleUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """
    Update a medication order's schedule (HH:MM slots, weekly weekdays,
    start_date, end_date). RBAC-scoped to EMAR_ORDER_ROLES and the caller's
    org/facility — the order must live at the caller's facility. A required
    reason is written to core_audit.ledger so the change persists across
    reloads and survives an audit walk of the hash chain.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    # Verify facility is clinical
    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == facility_id)
    )
    clinical_enabled = fac_result.scalar_one_or_none()
    if not clinical_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    # Fetch the order, scoped to the caller's facility (org bound by ctx)
    order_result = await db.execute(
        select(EmarMedicationOrder).where(
            EmarMedicationOrder.id == order_id,
            EmarMedicationOrder.facility_id == facility_id,
        )
    )
    order = order_result.scalar_one_or_none()
    if not order:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Medication order not found or not accessible at this facility",
        )

    before_values = {
        "schedules": order.schedules or [],
        "start_date": str(order.start_date) if order.start_date else None,
        "end_date": str(order.end_date) if order.end_date else None,
        "weekly_weekdays": order.weekly_weekdays,
    }

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        changed_fields: list[str] = []

        if schedule_data.scheduled_times is not None:
            for raw in schedule_data.scheduled_times:
                if not isinstance(raw, str) or not _TIME_RE.match(raw.strip()):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"Invalid scheduled time: {raw!r}. Use HH:MM.",
                    )
            order.schedules = normalize_schedule_times(schedule_data.scheduled_times)
            changed_fields.append("scheduled_times")

        if schedule_data.weekly_weekdays is not None:
            valid_days = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}
            weekdays = [
                w.strip()
                for w in schedule_data.weekly_weekdays
                if w and w.strip() in valid_days
            ]
            seen_w: set[str] = set()
            weekdays = [
                w
                for w in weekdays
                if not (w in seen_w or seen_w.add(w))
            ]
            order.weekly_weekdays = weekdays or None
            changed_fields.append("weekly_weekdays")

        if schedule_data.start_date is not None and order.start_date != schedule_data.start_date:
            order.start_date = schedule_data.start_date
            changed_fields.append("start_date")
        if schedule_data.end_date is not None and order.end_date != schedule_data.end_date:
            order.end_date = schedule_data.end_date
            changed_fields.append("end_date")
        if schedule_data.min_interval_minutes is not None:
            order.min_interval_minutes = schedule_data.min_interval_minutes
            changed_fields.append("min_interval_minutes")
        if schedule_data.max_doses_per_24h is not None:
            order.max_doses_per_24h = schedule_data.max_doses_per_24h
            changed_fields.append("max_doses_per_24h")

        # Push normalized slots/weekdays/cooldowns to every part of the order so
        # part-level schedule rows render the same deduped schedule.
        parts_result = await db.execute(
            select(MedicationOrderPart).where(
                MedicationOrderPart.order_id == order_id
            ).order_by(MedicationOrderPart.part_number.asc())
        )
        parts = parts_result.scalars().all()
        normalized_times = normalize_schedule_times(order.schedules or [])
        for part in parts:
            if schedule_data.scheduled_times is not None:
                part.scheduled_times = normalized_times
            if schedule_data.weekly_weekdays is not None:
                part.weekly_weekdays = order.weekly_weekdays
            if schedule_data.min_interval_minutes is not None:
                part.min_interval_minutes = schedule_data.min_interval_minutes
            if schedule_data.max_doses_per_24h is not None:
                part.max_doses_per_24h = schedule_data.max_doses_per_24h

        await db.flush()

        # Explicit audit ledger entry with the required reason
        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type="emar_order_schedule_updated",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_emar.medication_orders",
            record_id=order_id,
            operation="UPDATE",
            reason_code=schedule_data.reason.strip(),
            old_values=before_values,
            new_values={
                "action": "update_order_schedule",
                "order_id": str(order_id),
                "resident_id": str(order.resident_id),
                "changed_fields": changed_fields,
                "schedules": order.schedules or [],
                "weekly_weekdays": order.weekly_weekdays,
                "start_date": str(order.start_date) if order.start_date else None,
                "end_date": str(order.end_date) if order.end_date else None,
                "reason": schedule_data.reason.strip(),
            },
        )
        db.add(ledger_entry)

        await db.commit()
        await db.refresh(order)

    # Re-fetch parts for the response
    parts_result = await db.execute(
        select(MedicationOrderPart).where(
            MedicationOrderPart.order_id == order_id,
        ).order_by(MedicationOrderPart.part_number.asc())
    )
    parts = parts_result.scalars().all()

    return MedicationOrderRead(
        id=order.id,
        org_id=order.org_id,
        facility_id=order.facility_id,
        resident_id=order.resident_id,
        inbound_order_id=order.inbound_order_id,
        order_source=order.order_source,
        medication_name=order.medication_name,
        ndc=order.ndc,
        strength=order.strength,
        dosage=order.dosage,
        route=order.route,
        frequency=order.frequency,
        order_type=order.order_type,
        schedules=normalize_schedule_times(order.schedules),
        sliding_scale=order.sliding_scale,
        vitals_hold_rule=order.vitals_hold_rule,
        is_controlled=order.is_controlled,
        dea_schedule=order.dea_schedule,
        instructions=order.instructions,
        prescriber_name=order.prescriber_name,
        start_date=order.start_date,
        end_date=order.end_date,
        status=order.status,
        rx_number=order.rx_number,
        weekly_weekdays=order.weekly_weekdays,
        signed_off_by=order.signed_off_by,
        signed_off_at=order.signed_off_at,
        lyric_assisted=order.lyric_assisted,
        reviewed_by=order.reviewed_by,
        reviewed_at=order.reviewed_at,
        parts=[
            MedicationOrderPartRead(
                id=p.id,
                org_id=p.org_id,
                facility_id=p.facility_id,
                order_id=p.order_id,
                part_number=p.part_number,
                tq1_sequence=p.tq1_sequence,
                part_label=p.part_label,
                part_type=p.part_type,
                dose=p.dose,
                frequency=p.frequency,
                scheduled_times=normalize_schedule_times(p.scheduled_times),
                part_instructions=p.part_instructions,
                prn_indication=p.prn_indication,
                hold_rules=p.hold_rules,
                max_24h_dose_amount=p.max_24h_dose_amount,
                max_24h_dose_unit=p.max_24h_dose_unit,
                start_date=p.start_date,
                end_date=p.end_date,
                weekly_weekdays=p.weekly_weekdays,
                status=p.status,
                created_at=p.created_at,
                updated_at=p.updated_at,
                due_bucket=None,
            )
            for p in parts
        ],
        required_vital_ids=list(order.required_vital_ids or []),
        created_by=order.created_by,
        created_at=order.created_at,
        updated_at=order.updated_at,
    )


@router.get(
    "/related-medications",
    response_model=list[RelatedMedicationRead],
    status_code=status.HTTP_200_OK,
)
async def list_related_medications(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """List active related-medication links for a resident."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    result = await db.execute(
        select(RelatedMedication).where(
            RelatedMedication.resident_id == resident_id,
            RelatedMedication.facility_id == facility_id,
            RelatedMedication.is_active == True,
        )
    )
    return result.scalars().all()


@router.post(
    "/related-medications",
    response_model=RelatedMedicationRead,
    status_code=status.HTTP_201_CREATED,
)
async def create_related_medication(
    link_data: RelatedMedicationCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """Link two medication orders as related (companion, co-therapy, combined dose)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    # Verify both orders belong to the same resident/facility
    order_result = await db.execute(
        select(EmarMedicationOrder).where(
            EmarMedicationOrder.id.in_(
                [link_data.primary_order_id, link_data.related_order_id]
            ),
            EmarMedicationOrder.resident_id == link_data.resident_id,
            EmarMedicationOrder.facility_id == facility_id,
        )
    )
    orders = order_result.scalars().all()
    if len(orders) != 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Both orders must belong to the same resident and facility",
        )

    # Check for existing active link in either direction (symmetric pair).
    existing = await db.execute(
        select(RelatedMedication).where(
            RelatedMedication.is_active == True,  # noqa: E712
            or_(
                and_(
                    RelatedMedication.primary_order_id == link_data.primary_order_id,
                    RelatedMedication.related_order_id == link_data.related_order_id,
                ),
                and_(
                    RelatedMedication.primary_order_id == link_data.related_order_id,
                    RelatedMedication.related_order_id == link_data.primary_order_id,
                ),
            ),
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An active link between these orders already exists",
        )

    link = RelatedMedication(
        org_id=UUID(org_id_raw),
        facility_id=facility_id,
        resident_id=link_data.resident_id,
        primary_order_id=link_data.primary_order_id,
        related_order_id=link_data.related_order_id,
        relationship_label=link_data.relationship_label,
        relationship_note=link_data.relationship_note,
        created_by=UUID(user_id_raw),
    )
    db.add(link)
    await db.commit()
    await db.refresh(link)
    return link


@router.patch(
    "/related-medications/{related_id}",
    response_model=RelatedMedicationRead,
    status_code=status.HTTP_200_OK,
)
async def update_related_medication(
    related_id: UUID,
    update_data: RelatedMedicationUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """Update a related-medication link (soft-unlink via is_active=false)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    result = await db.execute(
        select(RelatedMedication).where(
            RelatedMedication.id == related_id,
            RelatedMedication.facility_id == facility_id,
        )
    )
    link = result.scalar_one_or_none()
    if not link:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Related medication link not found",
        )

    if update_data.is_active is False and link.is_active:
        link.is_active = False
        link.unlinked_at = datetime.now(timezone.utc)
    if update_data.relationship_label is not None:
        link.relationship_label = update_data.relationship_label
    if update_data.relationship_note is not None:
        link.relationship_note = update_data.relationship_note

    await db.commit()
    await db.refresh(link)
    return link


@router.delete(
    "/related-medications/{related_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_related_medication(
    related_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """Soft-unlink a related-medication link (no hard delete)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    result = await db.execute(
        select(RelatedMedication).where(
            RelatedMedication.id == related_id,
            RelatedMedication.facility_id == facility_id,
        )
    )
    link = result.scalar_one_or_none()
    if not link:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Related medication link not found",
        )

    link.is_active = False
    link.unlinked_at = datetime.now(timezone.utc)
    await db.commit()
    return None


@router.get(
    "/vital-definitions",
    response_model=list[VitalDefinitionRead],
    status_code=status.HTTP_200_OK,
)
async def list_vital_definitions(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """List active vital definitions (standard + custom)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    result = await db.execute(
        select(VitalDefinition).where(
            VitalDefinition.is_active == True,
            (VitalDefinition.org_id.is_(None)) | (VitalDefinition.org_id == UUID(org_id_raw)),
        )
    )
    return result.scalars().all()


@router.post(
    "/vital-definitions",
    response_model=VitalDefinitionRead,
    status_code=status.HTTP_201_CREATED,
)
async def create_vital_definition(
    vd_data: VitalDefinitionCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """Create a custom vital definition."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    vd = VitalDefinition(
        org_id=UUID(org_id_raw) if vd_data.org_id is None else vd_data.org_id,
        code=vd_data.code,
        name=vd_data.name,
        unit=vd_data.unit,
        input_type=vd_data.input_type,
        normal_range_low=vd_data.normal_range_low,
        normal_range_high=vd_data.normal_range_high,
        is_composite=vd_data.is_composite,
        is_active=vd_data.is_active,
        created_by=UUID(user_id_raw),
    )
    db.add(vd)
    await db.commit()
    await db.refresh(vd)
    return vd


@router.patch(
    "/vital-definitions/{vd_id}",
    response_model=VitalDefinitionRead,
    status_code=status.HTTP_200_OK,
)
async def update_vital_definition(
    vd_id: UUID,
    update_data: VitalDefinitionUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """Update a vital definition (soft-disable via is_active=false).

    Tenants cannot edit global seeded rows (org_id IS NULL) — 403.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    result = await db.execute(
        select(VitalDefinition).where(VitalDefinition.id == vd_id)
    )
    vd = result.scalar_one_or_none()
    if not vd:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Vital definition not found",
        )

    # Global seeded rows (org_id IS NULL) are read-only for tenants.
    if vd.org_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Global seeded vital definitions cannot be edited by tenants",
        )
    # Org-scoped rows must belong to the caller's org.
    if vd.org_id != UUID(org_id_raw):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not scoped to edit this vital definition",
        )

    update_values = update_data.model_dump(exclude_unset=True)
    for field, value in update_values.items():
        setattr(vd, field, value)

    await db.commit()
    await db.refresh(vd)
    return vd


@router.get(
    "/vital-readings",
    response_model=list[VitalReadingRead],
    status_code=status.HTTP_200_OK,
)
async def list_vital_readings(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """List vital readings for a resident."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    result = await db.execute(
        select(VitalReading).where(
            VitalReading.resident_id == resident_id,
            VitalReading.facility_id == facility_id,
        ).order_by(VitalReading.recorded_at.desc())
    )
    return result.scalars().all()


@router.post(
    "/vital-readings",
    response_model=VitalReadingRead,
    status_code=status.HTTP_201_CREATED,
)
async def record_vital_reading(
    reading_data: VitalReadingCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """Record a vital sign reading."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    reading = VitalReading(
        org_id=UUID(org_id_raw),
        facility_id=facility_id,
        resident_id=reading_data.resident_id,
        vital_definition_id=reading_data.vital_definition_id,
        value_numeric=reading_data.value_numeric,
        value_text=reading_data.value_text,
        unit=reading_data.unit,
        recorded_by=UUID(user_id_raw),
        order_id=reading_data.order_id,
        order_part_id=reading_data.order_part_id,
        notes=reading_data.notes,
    )
    db.add(reading)
    await db.commit()
    await db.refresh(reading)
    return reading


@router.post("/administrations", response_model=MedAdministrationRead, status_code=status.HTTP_201_CREATED)
async def record_administration(
    admin_data: CreateMedAdministration,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ADMIN_ROLES),
):
    """
    Records a 5-Rights med pass (given, held, refused, missed) with idempotency_key
    deduplication, enforces required pre-pass vitals and vitals_hold_rule, requires a
    distinct witness for controlled waste/disposal (and for controlled administration
    when the facility's require_witness_controlled_admin setting is enabled), and
    schedules prn_followup_due_at for PRN administrations.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)
    org_id = UUID(org_id_raw)

    # Verify facility is clinical and read controlled-admin witness policy.
    fac_result = await db.execute(
        select(
            Facility.clinical_enabled,
            Facility.require_witness_controlled_admin,
            _clinical_pass_policy_subquery(org_id, facility_id).label(
                "controlled_admin_witness_policy"
            ),
        ).where(Facility.id == facility_id)
    )
    fac_row = fac_result.first() if hasattr(fac_result, "first") else fac_result.scalar_one_or_none()
    (
        clinical_enabled,
        facility_requires_witness_controlled_admin,
        witness_policy_raw,
    ) = _parse_clinical_witness_row(fac_row)
    effective_witness_policy = _effective_witness_policy(
        witness_policy_raw, facility_requires_witness_controlled_admin
    )
    if not clinical_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Fetch the order
        order_result = await db.execute(
            select(EmarMedicationOrder).where(
                EmarMedicationOrder.id == admin_data.order_id,
                EmarMedicationOrder.facility_id == facility_id,
            )
        )
        order = order_result.scalar_one_or_none()
        if not order:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        # Idempotency: if idempotency_key already exists, return existing record
        if admin_data.idempotency_key:
            existing_result = await db.execute(
                select(MedAdministration).where(
                    MedAdministration.idempotency_key == admin_data.idempotency_key,
                )
            )
            existing = existing_result.scalar_one_or_none()
            if existing:
                return MedAdministrationRead(
                    id=existing.id,
                    org_id=existing.org_id,
                    facility_id=existing.facility_id,
                    resident_id=existing.resident_id,
                    order_id=existing.order_id,
                    scheduled_time=existing.scheduled_time,
                    administered_at=existing.administered_at,
                    client_recorded_at=existing.client_recorded_at,
                    offline_recorded=existing.offline_recorded,
                    idempotency_key=existing.idempotency_key,
                    status=existing.status,
                    dose_given=existing.dose_given,
                    vitals_snapshot=existing.vitals_snapshot,
                    hold_override_reason=existing.hold_override_reason,
                    witness_user_id=existing.witness_user_id,
                    witness_name=existing.witness_name,
                    prn_reason=existing.prn_reason,
                    prn_followup_due_at=existing.prn_followup_due_at,
                    prn_followup_note=existing.prn_followup_note,
                    prn_followup_at=existing.prn_followup_at,
                    notes=existing.notes,
                    administered_by=existing.administered_by,
                    administered_by_name=existing.administered_by_name,
                    created_at=existing.created_at,
                )

        # Persist vital readings linked to their vital_definition_id (both explicit
        # vital_readings payloads and numeric vitals_snapshot keys matched to catalog).
        effective_vitals_snapshot: dict = dict(admin_data.vitals_snapshot or {})
        persisted_vital_definition_ids: list[str] = []
        persisted_def_id_set: set[UUID] = set()
        provided_def_id_set: set[UUID] = set()
        vital_defs_by_id: dict[UUID, VitalDefinition] = {}
        vital_defs_by_code: dict[str, VitalDefinition] = {}

        if (
            admin_data.vital_readings
            or effective_vitals_snapshot
            or getattr(order, "required_vital_ids", None)
        ):
            vd_result = await db.execute(
                select(VitalDefinition).where(
                    VitalDefinition.is_active == True,  # noqa: E712
                    or_(
                        VitalDefinition.org_id == UUID(org_id_raw),
                        VitalDefinition.org_id.is_(None),
                    ),
                )
            )
            vital_defs = list(vd_result.scalars().all())
            vital_defs_by_id = {vd.id: vd for vd in vital_defs}
            for vd in vital_defs:
                code_l = str(getattr(vd, "code", "") or "").lower()
                if not code_l:
                    continue
                # Prefer org-specific definition over global fallback if both exist
                if code_l not in vital_defs_by_code or getattr(vd, "org_id", None) is not None:
                    vital_defs_by_code[code_l] = vd

            for vr in admin_data.vital_readings or []:
                if vr.value_numeric is None and not (vr.value_text and vr.value_text.strip()):
                    continue
                provided_def_id_set.add(vr.vital_definition_id)
                matched_def = vital_defs_by_id.get(vr.vital_definition_id)
                db.add(
                    VitalReading(
                        org_id=UUID(org_id_raw),
                        facility_id=facility_id,
                        resident_id=order.resident_id,
                        vital_definition_id=vr.vital_definition_id,
                        value_numeric=vr.value_numeric,
                        value_text=vr.value_text,
                        unit=vr.unit or (matched_def.unit if matched_def else None),
                        recorded_by=UUID(user_id_raw),
                        order_id=order.id,
                        order_part_id=admin_data.order_part_id,
                        notes=vr.notes or f"Captured during med pass for {order.medication_name}",
                    )
                )
                persisted_def_id_set.add(vr.vital_definition_id)
                persisted_vital_definition_ids.append(str(vr.vital_definition_id))
                if matched_def and vr.value_numeric is not None:
                    code_l = matched_def.code.lower()
                    if code_l not in effective_vitals_snapshot:
                        effective_vitals_snapshot[code_l] = vr.value_numeric

            for snap_key, snap_val in list(effective_vitals_snapshot.items()):
                if snap_val is None:
                    continue
                try:
                    num_val = float(snap_val)
                except (TypeError, ValueError):
                    continue
                matched_def = _match_vital_definition_for_key(snap_key, vital_defs_by_code)
                if matched_def and matched_def.id not in persisted_def_id_set:
                    db.add(
                        VitalReading(
                            org_id=UUID(org_id_raw),
                            facility_id=facility_id,
                            resident_id=order.resident_id,
                            vital_definition_id=matched_def.id,
                            value_numeric=num_val,
                            value_text=None,
                            unit=matched_def.unit or None,
                            recorded_by=UUID(user_id_raw),
                            order_id=order.id,
                            order_part_id=admin_data.order_part_id,
                            notes=f"Captured during med pass for {order.medication_name}",
                        )
                    )
                    persisted_def_id_set.add(matched_def.id)
                    persisted_vital_definition_ids.append(str(matched_def.id))

        # Enforce required pre-pass vitals (order.required_vital_ids + hold-rule metrics)
        # before allowing a Given administration. Hold/Refused/Missed remain allowed.
        effective_status_early = str(admin_data.status or "").strip().lower()
        missing_required_vitals = _missing_required_vital_labels(
            order,
            vital_defs_by_id,
            vital_defs_by_code,
            effective_vitals_snapshot,
            provided_def_id_set,
        )
        if effective_status_early == "given" and missing_required_vitals:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    f"Required pre-pass vitals missing before administering "
                    f"{order.medication_name}: {', '.join(missing_required_vitals)}. "
                    "Enter the required vitals or select Hold, Refused, or Missed."
                ),
            )

        # Enforce medication cooldown (min_interval_minutes & rolling max_doses_per_24h)
        # when status == 'given' and not a retrospective late entry.
        cooldown_override_applied = False
        cooldown_override_reason_clean: Optional[str] = None
        if (admin_data.status or "").strip().lower() == "given" and not admin_data.is_late_entry:
            target_part = None
            if admin_data.order_part_id:
                tp_res = await db.execute(
                    select(MedicationOrderPart).where(
                        MedicationOrderPart.id == admin_data.order_part_id
                    )
                )
                target_part = tp_res.scalar_one_or_none()

            eff_min_interval = (
                (getattr(target_part, "min_interval_minutes", None) if target_part else None)
                or (getattr(target_part, "prn_min_interval_minutes", None) if target_part else None)
                or getattr(order, "min_interval_minutes", None)
                or parse_interval_minutes(getattr(target_part, "frequency", None) if target_part else None)
                or parse_interval_minutes(order.frequency)
            )
            eff_max_24h = (
                (getattr(target_part, "max_doses_per_24h", None) if target_part else None)
                or (getattr(target_part, "prn_max_doses_per_day", None) if target_part else None)
                or getattr(order, "max_doses_per_24h", None)
            )

            if eff_min_interval or eff_max_24h:
                now_cd = datetime.now(timezone.utc)
                cd_query = select(MedAdministration).where(
                    MedAdministration.order_id == order.id,
                    MedAdministration.status == "given",
                    MedAdministration.administered_at >= now_cd - timedelta(hours=48),
                )
                if admin_data.order_part_id:
                    cd_query = cd_query.where(
                        or_(
                            MedAdministration.order_part_id == admin_data.order_part_id,
                            MedAdministration.order_part_id.is_(None),
                        )
                    )
                cd_res = await db.execute(cd_query.order_by(MedAdministration.administered_at.desc()))
                cd_state = compute_order_cooldown(
                    min_interval_minutes=eff_min_interval,
                    max_doses_per_24h=eff_max_24h,
                    recent_given_admins=list(cd_res.scalars().all()),
                    now=now_cd,
                )

                if cd_state["cooldown_active"]:
                    if not admin_data.cooldown_override:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail={
                                "code": "MEDICATION_COOLDOWN_ACTIVE",
                                "message": "Medication is currently on cooldown and cannot be administered yet.",
                                "cooldown_reason": cd_state["cooldown_reason"],
                                "cooldown_remaining_seconds": cd_state["cooldown_remaining_seconds"],
                                "next_eligible_at": (
                                    cd_state["next_eligible_at"].isoformat()
                                    if cd_state["next_eligible_at"]
                                    else None
                                ),
                                "doses_given_24h": cd_state["doses_given_24h"],
                                "max_doses_per_24h": cd_state["max_doses_per_24h"],
                            },
                        )

                    caller_role = str(ctx.get("role") or "").strip().lower()
                    if caller_role in ("med_aide", "qma", "caregiver"):
                        raise HTTPException(
                            status_code=status.HTTP_403_FORBIDDEN,
                            detail="Med Aides / QMAs cannot override active medication cooldowns. Escalate to a licensed nurse.",
                        )
                    if caller_role not in (
                        "rn",
                        "lpn",
                        "director_nursing",
                        "don",
                        "np",
                        "pa",
                        "md",
                        "do",
                        "rph",
                        "org_admin",
                        "platform_super_admin",
                        "super_admin",
                    ):
                        raise HTTPException(
                            status_code=status.HTTP_403_FORBIDDEN,
                            detail="Licensed clinical role required to override medication cooldowns.",
                        )

                    cooldown_override_reason_clean = (admin_data.cooldown_override_reason or "").strip()
                    if not cooldown_override_reason_clean:
                        raise HTTPException(
                            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                            detail="cooldown_override_reason is required when overriding an active medication cooldown.",
                        )
                    cooldown_override_applied = True

        # Enforce live vitals_hold_rule
        hold_required, hold_reason = _evaluate_vitals_hold_rule(
            order.vitals_hold_rule, effective_vitals_snapshot
        )

        override_reason_clean = (admin_data.hold_override_reason or "").strip() or None
        effective_status = admin_data.status
        if hold_required and admin_data.status == "given" and not override_reason_clean:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    f"Vitals hold rule triggered ({hold_reason}). "
                    "Switch to Hold or provide an explicit clinical override reason."
                ),
            )
        hold_rule_overridden = bool(hold_required and effective_status == "given" and override_reason_clean)

        # Late Entry validation (resolving open MAR holes): restricted to
        # administrator/leadership roles to mitigate narcotic diversion risk.
        if admin_data.is_late_entry:
            caller_role = str(ctx.get("role") or "").lower()
            if caller_role not in ADMIN_VARIANCE_ROLES:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Late-entry / MAR variance resolution is restricted to administrator and leadership roles",
                )
            if not (admin_data.late_entry_reason and admin_data.late_entry_reason.strip()):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="late_entry_reason is required when recording a Late Entry",
                )
            # When the late-entry reason is "other", a non-empty notes narrative
            # is required so the variance is auditable and not hand-waved away.
            if (admin_data.late_entry_reason or "").strip().lower() == "other":
                if not (admin_data.notes or "").strip():
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="notes is required when late_entry_reason is 'other'.",
                    )

        # Controlled-substance witness / co-sign & PIN verification (SoD: distinct licensed witness).
        # Waste/disposal ALWAYS requires a witness; routine controlled administration uses the
        # stricter effective rule from the canonical pass policy + legacy facility boolean.
        waste_quantity_clean = (admin_data.waste_quantity or "").strip()
        is_controlled_order = bool(
            getattr(order, "is_controlled", False)
            or _is_dea_controlled(getattr(order, "dea_schedule", None))
        )
        requires_witness = False
        if is_controlled_order:
            if waste_quantity_clean:
                requires_witness = True
            elif effective_status in ("given", "late") and _witness_required_for_schedule(
                effective_witness_policy, getattr(order, "dea_schedule", None)
            ):
                requires_witness = True
        witnessed_at: Optional[datetime] = None
        resolved_witness_user_id: Optional[UUID] = None
        resolved_witness_name: Optional[str] = None
        if requires_witness:
            if not admin_data.witness_user_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="witness_user_id is required for controlled substance administration or waste",
                )
            if admin_data.witness_user_id == UUID(user_id_raw):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Clinician cannot witness their own controlled-substance administration (Segregation of Duties)",
                )
            if not admin_data.witness_pin or not admin_data.witness_pin.strip():
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="witness_pin is required for controlled substance co-sign verification",
                )
            verified_witness = await _verify_controlled_witness_credential(
                db, admin_data.witness_user_id, facility_id, admin_data.witness_pin.strip()
            )
            witnessed_at = datetime.now(timezone.utc)
            resolved_witness_user_id = verified_witness.id
            resolved_witness_name = (
                getattr(verified_witness, "full_name", None)
                or admin_data.witness_name
                or getattr(verified_witness, "email", None)
            )

        # Schedule PRN effectiveness follow-up (default +60 min, configurable via prn_followup_minutes)
        administered_at = datetime.now(timezone.utc)
        prn_followup_due_at = None
        is_prn_admin = order.order_type == "prn" or bool(
            admin_data.prn_reason and admin_data.prn_reason.strip()
        )
        if is_prn_admin and effective_status == "given":
            followup_mins = admin_data.prn_followup_minutes or 60
            prn_followup_due_at = administered_at + timedelta(minutes=followup_mins)

        new_admin_id = uuid4()

        # Resolve med_cart_id: explicit payload -> resident's assigned cart -> nurse's checked-out cart
        resolved_med_cart_id = admin_data.med_cart_id
        if resolved_med_cart_id is None and isinstance(db, AsyncSession):
            try:
                cart_lookup = await db.execute(
                    text(
                        """
                        SELECT COALESCE(
                            (SELECT r.med_cart_id FROM core_census.residents r WHERE r.id = :rid),
                            (SELECT c.id FROM core_org.med_carts c
                             WHERE c.facility_id = :fid AND c.assigned_nurse_user_id = :uid AND c.is_active = TRUE
                             ORDER BY c.assigned_shift_at DESC NULLS LAST LIMIT 1)
                        )
                        """
                    ),
                    {"rid": order.resident_id, "fid": facility_id, "uid": UUID(user_id_raw)},
                )
                resolved_med_cart_id = cart_lookup.scalar_one_or_none()
            except Exception:
                resolved_med_cart_id = None

        new_admin = MedAdministration(
            id=new_admin_id,
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            resident_id=order.resident_id,
            order_id=order.id,
            order_part_id=admin_data.order_part_id,
            med_cart_id=resolved_med_cart_id,
            scheduled_time=admin_data.scheduled_time,
            administered_at=administered_at,
            client_recorded_at=admin_data.client_recorded_at,
            offline_recorded=admin_data.offline_recorded,
            idempotency_key=admin_data.idempotency_key or uuid4(),
            status=effective_status,
            dose_given=admin_data.dose_given,
            vitals_snapshot=effective_vitals_snapshot or None,
            hold_override_reason=override_reason_clean,
            witness_user_id=resolved_witness_user_id,
            witness_name=resolved_witness_name,
            witnessed_at=witnessed_at,
            waste_quantity=(admin_data.waste_quantity or "").strip() or None,
            waste_reason=(admin_data.waste_reason or "").strip() or None,
            prn_reason=admin_data.prn_reason,
            prn_baseline_score=admin_data.prn_baseline_score,
            prn_followup_due_at=prn_followup_due_at,
            prn_followup_note=admin_data.prn_followup_note,
            notes=admin_data.notes,
            is_late_entry=bool(admin_data.is_late_entry),
            late_entry_reason=(admin_data.late_entry_reason or "").strip() or None,
            cooldown_override=cooldown_override_applied,
            cooldown_override_reason=cooldown_override_reason_clean,
            administered_by=UUID(user_id_raw),
            administered_by_name=admin_data.administered_by_name,
        )
        db.add(new_admin)

        # Audit ledger entry
        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type="emar_administration_recorded",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_emar.med_administrations",
            record_id=new_admin_id,
            operation="INSERT",
            approver_id=resolved_witness_user_id if requires_witness else None,
            new_values={
                "action": "record_administration",
                "order_id": str(order.id),
                "order_part_id": str(admin_data.order_part_id) if admin_data.order_part_id else None,
                "resident_id": str(order.resident_id),
                "status": effective_status,
                "hold_required": hold_required,
                "hold_reason": hold_reason,
                "hold_rule_overridden": hold_rule_overridden,
                "hold_override_reason": override_reason_clean,
                "persisted_vital_definition_ids": persisted_vital_definition_ids,
                "is_controlled": order.is_controlled,
                "witness_user_id": str(resolved_witness_user_id) if resolved_witness_user_id else None,
                "witness_name": resolved_witness_name,
                "witnessed_at": witnessed_at.isoformat() if witnessed_at else None,
                "waste_quantity": new_admin.waste_quantity,
                "waste_reason": new_admin.waste_reason,
                "prn_reason": new_admin.prn_reason,
                "prn_baseline_score": new_admin.prn_baseline_score,
                "prn_followup_due_at": prn_followup_due_at.isoformat() if prn_followup_due_at else None,
                "is_late_entry": bool(admin_data.is_late_entry),
                "late_entry_reason": (admin_data.late_entry_reason or "").strip() or None,
                "cooldown_override": cooldown_override_applied,
                "cooldown_override_reason": cooldown_override_reason_clean,
            },
        )
        db.add(ledger_entry)

        if effective_status in ("missed", "held"):
            await emit_domain_event(
                db,
                event_name=EVENT_MED_PASS_MISSED_OR_HELD,
                ctx=ctx,
                table_name="core_emar.med_administrations",
                record_id=new_admin_id,
                payload={
                    "administration_id": str(new_admin_id),
                    "order_id": str(order.id),
                    "resident_id": str(order.resident_id),
                    "status": effective_status,
                    "hold_required": hold_required,
                    "hold_reason": hold_reason,
                    "vitals_snapshot": effective_vitals_snapshot or None,
                },
            )

        await db.commit()
        await db.refresh(new_admin)

        return MedAdministrationRead(
            id=new_admin.id,
            org_id=new_admin.org_id,
            facility_id=new_admin.facility_id,
            resident_id=new_admin.resident_id,
            order_id=new_admin.order_id,
            order_part_id=new_admin.order_part_id,
            scheduled_time=new_admin.scheduled_time,
            administered_at=new_admin.administered_at,
            client_recorded_at=new_admin.client_recorded_at,
            offline_recorded=new_admin.offline_recorded,
            idempotency_key=new_admin.idempotency_key,
            status=new_admin.status,
            dose_given=new_admin.dose_given,
            vitals_snapshot=new_admin.vitals_snapshot,
            hold_override_reason=new_admin.hold_override_reason,
            witness_user_id=new_admin.witness_user_id,
            witness_name=new_admin.witness_name,
            witnessed_at=getattr(new_admin, "witnessed_at", None),
            waste_quantity=getattr(new_admin, "waste_quantity", None),
            waste_reason=getattr(new_admin, "waste_reason", None),
            prn_reason=new_admin.prn_reason,
            prn_baseline_score=getattr(new_admin, "prn_baseline_score", None),
            prn_followup_due_at=new_admin.prn_followup_due_at,
            prn_followup_outcome=getattr(new_admin, "prn_followup_outcome", None),
            prn_followup_score=getattr(new_admin, "prn_followup_score", None),
            prn_followup_note=new_admin.prn_followup_note,
            prn_followup_by=getattr(new_admin, "prn_followup_by", None),
            prn_followup_at=new_admin.prn_followup_at,
            notes=new_admin.notes,
            is_late_entry=bool(getattr(new_admin, "is_late_entry", False)),
            late_entry_reason=getattr(new_admin, "late_entry_reason", None),
            cooldown_override=bool(getattr(new_admin, "cooldown_override", False)),
            cooldown_override_reason=getattr(new_admin, "cooldown_override_reason", None),
            administered_by=new_admin.administered_by,
            administered_by_name=new_admin.administered_by_name,
            created_at=new_admin.created_at,
        )


@router.post("/administrations/{admin_id}/prn-followup", response_model=MedAdministrationRead, status_code=status.HTTP_200_OK)
async def record_prn_followup(
    admin_id: UUID,
    followup: PrnFollowup,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ADMIN_ROLES),
):
    """
    Records PRN effectiveness follow-up note and timestamp.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    # Verify facility is clinical
    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == facility_id)
    )
    clinical_enabled = fac_result.scalar_one_or_none()
    if not clinical_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        result = await db.execute(
            select(MedAdministration).where(
                MedAdministration.id == admin_id,
                MedAdministration.facility_id == facility_id,
            )
        )
        admin = result.scalar_one_or_none()
        if not admin:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Administration record not found",
            )

        admin.prn_followup_outcome = followup.prn_followup_outcome or "effective"
        admin.prn_followup_score = followup.prn_followup_score
        admin.prn_followup_note = followup.prn_followup_note
        admin.prn_followup_by = UUID(user_id_raw)
        admin.prn_followup_at = followup.prn_followup_at or datetime.now(timezone.utc)

        # Audit ledger entry
        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type="emar_prn_followup_recorded",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=UUID(org_id_raw),
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_emar.med_administrations",
            record_id=admin_id,
            operation="UPDATE",
            new_values={
                "action": "record_prn_followup",
                "prn_followup_outcome": admin.prn_followup_outcome,
                "prn_followup_score": admin.prn_followup_score,
                "prn_followup_note": followup.prn_followup_note,
                "prn_followup_by": str(admin.prn_followup_by),
                "prn_followup_at": admin.prn_followup_at.isoformat() if admin.prn_followup_at else None,
            },
        )
        db.add(ledger_entry)

        await db.commit()
        await db.refresh(admin)

        return MedAdministrationRead(
            id=admin.id,
            org_id=admin.org_id,
            facility_id=admin.facility_id,
            resident_id=admin.resident_id,
            order_id=admin.order_id,
            scheduled_time=admin.scheduled_time,
            administered_at=admin.administered_at,
            client_recorded_at=admin.client_recorded_at,
            offline_recorded=admin.offline_recorded,
            idempotency_key=admin.idempotency_key,
            status=admin.status,
            dose_given=admin.dose_given,
            vitals_snapshot=admin.vitals_snapshot,
            hold_override_reason=admin.hold_override_reason,
            witness_user_id=admin.witness_user_id,
            witness_name=admin.witness_name,
            witnessed_at=getattr(admin, "witnessed_at", None),
            waste_quantity=getattr(admin, "waste_quantity", None),
            waste_reason=getattr(admin, "waste_reason", None),
            prn_reason=admin.prn_reason,
            prn_baseline_score=getattr(admin, "prn_baseline_score", None),
            prn_followup_due_at=admin.prn_followup_due_at,
            prn_followup_outcome=getattr(admin, "prn_followup_outcome", None),
            prn_followup_score=getattr(admin, "prn_followup_score", None),
            prn_followup_note=admin.prn_followup_note,
            prn_followup_by=getattr(admin, "prn_followup_by", None),
            prn_followup_at=admin.prn_followup_at,
            notes=admin.notes,
            administered_by=admin.administered_by,
            administered_by_name=admin.administered_by_name,
            created_at=admin.created_at,
        )


@router.get(
    "/prn-followups/due",
    response_model=list[DuePrnFollowupRead],
    status_code=status.HTTP_200_OK,
)
async def list_due_prn_followups(
    facility_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_BOARD_ROLES),
):
    """List pending PRN effectiveness follow-ups for the facility and emit
    deduped `prn.followup_overdue` domain events for newly overdue rows."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    target_facility_id = facility_id or UUID(facility_id_raw)

    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == target_facility_id)
    )
    if not fac_result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="eMAR endpoints are not available for non-clinical properties",
        )

    now = datetime.now(timezone.utc)
    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        result = await db.execute(
            select(MedAdministration, EmarMedicationOrder, CensusResident)
            .join(EmarMedicationOrder, EmarMedicationOrder.id == MedAdministration.order_id)
            .join(CensusResident, CensusResident.id == MedAdministration.resident_id)
            .where(
                MedAdministration.facility_id == target_facility_id,
                MedAdministration.prn_followup_due_at.is_not(None),
                MedAdministration.prn_followup_at.is_(None),
            )
            .order_by(MedAdministration.prn_followup_due_at.asc())
        )
        rows = result.all()

        out: list[DuePrnFollowupRead] = []
        stamped_any = False
        for admin, order, resident in rows:
            due_at = admin.prn_followup_due_at
            is_overdue = bool(due_at and due_at < now)
            overdue_mins = max(0, int((now - due_at).total_seconds() // 60)) if is_overdue and due_at else 0

            # Dedupe: emit prn.followup_overdue once per overdue administration
            if is_overdue and getattr(admin, "prn_followup_overdue_notified_at", None) is None:
                await emit_domain_event(
                    db,
                    event_name=EVENT_PRN_FOLLOWUP_OVERDUE,
                    ctx=ctx,
                    table_name="core_emar.med_administrations",
                    record_id=admin.id,
                    payload={
                        "administration_id": str(admin.id),
                        "order_id": str(order.id),
                        "resident_id": str(resident.id),
                        "medication_name": order.medication_name,
                        "prn_reason": admin.prn_reason,
                        "prn_followup_due_at": due_at.isoformat() if due_at else None,
                        "overdue_minutes": overdue_mins,
                    },
                )
                admin.prn_followup_overdue_notified_at = now
                stamped_any = True

            out.append(
                DuePrnFollowupRead(
                    administration_id=admin.id,
                    order_id=order.id,
                    resident_id=resident.id,
                    resident_name=f"{resident.first_name} {resident.last_name}",
                    resident_mrn=resident.mrn,
                    medication_name=order.medication_name,
                    dose_given=admin.dose_given,
                    prn_reason=admin.prn_reason,
                    prn_baseline_score=getattr(admin, "prn_baseline_score", None),
                    administered_at=admin.administered_at,
                    prn_followup_due_at=due_at,
                    is_overdue=is_overdue,
                    overdue_minutes=overdue_mins,
                )
            )

        if stamped_any:
            await db.commit()

        return out


# =============================================================================
# Medication Details (Details / Change Log / Admin History) & 3-Stage Edit Lock
# =============================================================================

_CLINICALLY_LOCKED_ORDER_FIELDS = {
    "medication_name",
    "strength",
    "route",
    "rx_number",
    "ndc",
    "prescriber_name",
    "instructions",
    "sig",
    "dea_schedule",
    "vitals_hold_rule",
}


def _classify_change_log_actor(entry: LedgerEntry) -> tuple[str, str]:
    ch = str(entry.source_channel or "").lower()
    ev = str(entry.event_type or "").lower()
    nv = entry.new_values or {}
    if ch in ("hl7", "fhir", "ncpdp") or "pharmacy" in ev or "inbound" in ev:
        src = nv.get("pharmacy_source") or "Pharmacy Interface"
        return "pharmacy_interface", f"{src} (HL7 Interface)"
    if str(entry.actor_role or "").lower() in ("system", ""):
        return "system", "Symphony System"
    label = nv.get("actor_name") or nv.get("administered_by_name") or str(entry.actor_role or "Clinician").upper()
    return "manual_user", str(label)


def _extract_field_changes(entry: LedgerEntry) -> list[OrderFieldChange]:
    old_v = entry.old_values or {}
    new_v = entry.new_values or {}
    changes: list[OrderFieldChange] = []
    if isinstance(new_v.get("changes"), list):
        for ch in new_v["changes"]:
            if isinstance(ch, dict) and ch.get("field"):
                changes.append(
                    OrderFieldChange(
                        field=str(ch["field"]),
                        from_value=ch.get("from_value"),
                        to_value=ch.get("to_value"),
                    )
                )
        return changes
    skip = {"action", "order_id", "resident_id", "reason"}
    for key, to_val in new_v.items():
        if key in skip:
            continue
        from_val = old_v.get(key)
        if from_val != to_val:
            changes.append(OrderFieldChange(field=key, from_value=from_val, to_value=to_val))
    return changes


@router.get(
    "/orders/{order_id}/detail",
    response_model=OrderDetailRead,
    status_code=status.HTTP_200_OK,
)
async def get_medication_order_detail(
    order_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_BOARD_ROLES),
):
    """Return full medication order, schedule parts, 3-stage edit lock state,
    chronological change_log from core_audit.ledger, and chronological admin_history."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        ord_res = await db.execute(
            select(EmarMedicationOrder).where(
                EmarMedicationOrder.id == order_id,
                EmarMedicationOrder.facility_id == facility_id,
            )
        )
        order = ord_res.scalar_one_or_none()
        if not order:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        parts_res = await db.execute(
            select(MedicationOrderPart)
            .where(MedicationOrderPart.order_id == order_id)
            .order_by(MedicationOrderPart.tq1_sequence.asc())
        )
        parts = parts_res.scalars().all()

        admins_res = await db.execute(
            select(MedAdministration)
            .where(
                MedAdministration.order_id == order_id,
                MedAdministration.facility_id == facility_id,
            )
            .order_by(MedAdministration.administered_at.desc())
        )
        admins = admins_res.scalars().all()

        ledger_res = await db.execute(
            select(LedgerEntry)
            .where(
                LedgerEntry.record_id == order_id,
                LedgerEntry.facility_id == facility_id,
            )
            .order_by(LedgerEntry.created_at.desc())
        )
        ledger_entries = ledger_res.scalars().all()

        # Log PHI_READ in the same transaction (AGENTS.md §4)
        db.add(
            LedgerEntry(
                event_id=uuid4(),
                event_type="PHI_READ",
                actor_id=UUID(user_id_raw),
                actor_role=ctx.get("role", ""),
                session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
                org_id=UUID(org_id_raw),
                facility_id=facility_id,
                source_channel=ctx.get("source_channel", "api"),
                table_name="core_emar.medication_orders",
                record_id=order_id,
                operation="READ",
                new_values={"action": "get_medication_order_detail", "order_id": str(order_id)},
            )
        )
        await db.commit()

        change_log: list[OrderChangeLogEntry] = []
        for entry in ledger_entries:
            if entry.event_type == "PHI_READ":
                continue
            actor_type, actor_label = _classify_change_log_actor(entry)
            nv = entry.new_values or {}
            change_log.append(
                OrderChangeLogEntry(
                    event_id=str(entry.event_id),
                    timestamp=entry.created_at,
                    actor_type=actor_type,
                    actor_label=actor_label,
                    action=str(nv.get("action") or entry.event_type),
                    reason=entry.reason_code or nv.get("reason"),
                    changes=_extract_field_changes(entry),
                )
            )

        admin_history = [
            MedAdministrationRead(
                id=a.id,
                org_id=a.org_id,
                facility_id=a.facility_id,
                resident_id=a.resident_id,
                order_id=a.order_id,
                order_part_id=a.order_part_id,
                scheduled_time=a.scheduled_time,
                administered_at=a.administered_at,
                client_recorded_at=a.client_recorded_at,
                offline_recorded=a.offline_recorded,
                idempotency_key=a.idempotency_key,
                status=a.status,
                dose_given=a.dose_given,
                vitals_snapshot=a.vitals_snapshot,
                hold_override_reason=a.hold_override_reason,
                witness_user_id=a.witness_user_id,
                witness_name=a.witness_name,
                witnessed_at=getattr(a, "witnessed_at", None),
                waste_quantity=getattr(a, "waste_quantity", None),
                waste_reason=getattr(a, "waste_reason", None),
                prn_reason=a.prn_reason,
                prn_baseline_score=getattr(a, "prn_baseline_score", None),
                prn_followup_due_at=a.prn_followup_due_at,
                prn_followup_outcome=getattr(a, "prn_followup_outcome", None),
                prn_followup_score=getattr(a, "prn_followup_score", None),
                prn_followup_note=a.prn_followup_note,
                prn_followup_by=getattr(a, "prn_followup_by", None),
                prn_followup_at=a.prn_followup_at,
                notes=a.notes,
                is_late_entry=bool(getattr(a, "is_late_entry", False)),
                late_entry_reason=getattr(a, "late_entry_reason", None),
                administered_by=a.administered_by,
                administered_by_name=a.administered_by_name,
                created_at=a.created_at,
            )
            for a in admins
        ]

        part_reads = [MedicationOrderPartRead.model_validate(p) for p in parts]
        order_read = MedicationOrderRead(
            id=order.id,
            org_id=order.org_id,
            facility_id=order.facility_id,
            resident_id=order.resident_id,
            inbound_order_id=order.inbound_order_id,
            order_source=order.order_source,
            medication_name=order.medication_name,
            ndc=order.ndc,
            strength=order.strength,
            dosage=order.dosage,
            route=order.route,
            frequency=order.frequency,
            order_type=order.order_type,
            schedules=normalize_schedule_times(order.schedules or []),
            sliding_scale=order.sliding_scale,
            vitals_hold_rule=order.vitals_hold_rule,
            is_controlled=bool(order.is_controlled),
            dea_schedule=order.dea_schedule,
            instructions=order.instructions,
            prescriber_name=order.prescriber_name,
            start_date=order.start_date,
            end_date=order.end_date,
            weekly_weekdays=order.weekly_weekdays,
            status=order.status,
            rx_number=order.rx_number,
            signed_off_by=order.signed_off_by,
            signed_off_at=order.signed_off_at,
            lyric_assisted=bool(order.lyric_assisted),
            reviewed_by=order.reviewed_by,
            reviewed_at=order.reviewed_at,
            required_vital_ids=list(order.required_vital_ids or []),
            parts=part_reads,
            created_by=order.created_by,
            created_at=order.created_at,
            updated_at=order.updated_at,
        )

        admin_count = len(admins)
        return OrderDetailRead(
            order=order_read,
            is_related_med=bool(getattr(order, "is_related_med", False)),
            administration_count=admin_count,
            is_clinically_locked=admin_count > 0,
            change_log=change_log,
            admin_history=admin_history,
        )


@router.patch(
    "/orders/{order_id}",
    response_model=MedicationOrderRead,
    status_code=status.HTTP_200_OK,
)
async def update_medication_order(
    order_id: UUID,
    patch: EmarOrderUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(EMAR_ORDER_ROLES),
):
    """Update a medication order enforcing the 3-Stage Edit Lock:
    - administration_count == 0: all clinical and operational fields editable.
    - administration_count >= 1: clinical identity fields locked (HTTP 409),
      while operational flags like is_related_med remain editable."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=str(facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        ord_res = await db.execute(
            select(EmarMedicationOrder).where(
                EmarMedicationOrder.id == order_id,
                EmarMedicationOrder.facility_id == facility_id,
            )
        )
        order = ord_res.scalar_one_or_none()
        if not order:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        count_res = await db.execute(
            select(func.count(MedAdministration.id)).where(
                MedAdministration.order_id == order_id,
                MedAdministration.facility_id == facility_id,
            )
        )
        admin_count = int(count_res.scalar() or 0)

        provided = patch.model_dump(exclude_unset=True)
        provided.pop("reason", None)
        if "sig" in provided and "instructions" not in provided:
            provided["instructions"] = provided.pop("sig")
        else:
            provided.pop("sig", None)

        attempted_locked = [f for f in provided.keys() if f in _CLINICALLY_LOCKED_ORDER_FIELDS]
        if admin_count >= 1 and attempted_locked:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Order has MAR administrations; clinical fields are locked to prevent MAR variances",
            )

        old_vals: dict = {}
        new_vals: dict = {}
        changes: list[dict] = []
        for field, new_val in provided.items():
            old_val = getattr(order, field, None)
            if old_val != new_val:
                old_vals[field] = old_val
                new_vals[field] = new_val
                changes.append({"field": field, "from_value": old_val, "to_value": new_val})
                setattr(order, field, new_val)

        if changes:
            order.updated_at = datetime.now(timezone.utc)
            db.add(
                LedgerEntry(
                    event_id=uuid4(),
                    event_type="emar_order_updated",
                    actor_id=UUID(user_id_raw),
                    actor_role=ctx.get("role", ""),
                    session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
                    org_id=UUID(org_id_raw),
                    facility_id=facility_id,
                    source_channel=ctx.get("source_channel", "api"),
                    table_name="core_emar.medication_orders",
                    record_id=order_id,
                    operation="UPDATE",
                    reason_code=patch.reason,
                    old_values=old_vals,
                    new_values={
                        "action": "update_medication_order",
                        "reason": patch.reason,
                        "changes": changes,
                    },
                )
            )
            await db.commit()
            await db.refresh(order)

        return MedicationOrderRead(
            id=order.id,
            org_id=order.org_id,
            facility_id=order.facility_id,
            resident_id=order.resident_id,
            inbound_order_id=order.inbound_order_id,
            order_source=order.order_source,
            medication_name=order.medication_name,
            ndc=order.ndc,
            strength=order.strength,
            dosage=order.dosage,
            route=order.route,
            frequency=order.frequency,
            order_type=order.order_type,
            schedules=normalize_schedule_times(order.schedules or []),
            sliding_scale=order.sliding_scale,
            vitals_hold_rule=order.vitals_hold_rule,
            is_controlled=bool(order.is_controlled),
            dea_schedule=order.dea_schedule,
            instructions=order.instructions,
            prescriber_name=order.prescriber_name,
            start_date=order.start_date,
            end_date=order.end_date,
            weekly_weekdays=order.weekly_weekdays,
            status=order.status,
            rx_number=order.rx_number,
            signed_off_by=order.signed_off_by,
            signed_off_at=order.signed_off_at,
            lyric_assisted=bool(order.lyric_assisted),
            reviewed_by=order.reviewed_by,
            reviewed_at=order.reviewed_at,
            required_vital_ids=list(order.required_vital_ids or []),
            parts=[],
            created_by=order.created_by,
            created_at=order.created_at,
            updated_at=order.updated_at,
        )
