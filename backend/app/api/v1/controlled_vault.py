# backend/app/api/v1/controlled_vault.py
# Symphony (care-platform) — Track 1: Controlled Substances & C-II Narcotics Vault (Migration 039)
#
# Endpoints (all FAC-scoped, RLS-enforced, dual-nurse Witness Shift PIN SoD, append-only ledger):
#   GET  /api/v1/controlled-vault/cards
#   POST /api/v1/controlled-vault/cards/receive
#   POST /api/v1/controlled-vault/cards/{card_id}/waste
#   POST /api/v1/controlled-vault/shift-counts
#   GET  /api/v1/controlled-vault/discrepancies
#   POST /api/v1/controlled-vault/discrepancies/{discrepancy_id}/resolve
#   GET  /api/v1/controlled-vault/cards/{card_id}/ledger

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import List, Optional
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import AuthContext, get_current_context
from backend.app.core.security import verify_password
from backend.app.db.session import apply_audit_context, get_db
from backend.app.models import User
from backend.app.models.core_audit import LedgerEntry

router = APIRouter(prefix="/api/v1/controlled-vault", tags=["controlled-vault"])

VALID_DEA_SCHEDULES = {"II", "III", "IV", "V"}

CLINICAL_VAULT_ROLES = {
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "rph",
    "pharm_tech",
    "pharmacy_tech",
    "med_aide",
    "qma",
    "director_nursing",
    "don",
    "facility_admin",
    "executive_director",
    "corp_admin",
    "org_admin",
    "super_admin",
    "platform_super_admin",
    "platform_impl",
}

DISCREPANCY_RESOLVER_ROLES = {
    "platform_super_admin",
    "corp_admin",
    "executive_director",
    "don",
    "director_nursing",
    "clinical_director",
}


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------


class ControlledCardRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    cart_id: Optional[UUID] = None
    cart_name: Optional[str] = None
    ekit_id: Optional[UUID] = None
    ekit_name: Optional[str] = None
    ekit_seal_number: Optional[str] = None
    resident_id: Optional[UUID] = None
    resident_name: Optional[str] = None
    order_id: Optional[UUID] = None
    medication_name: str
    strength: Optional[str] = None
    dosage_form: Optional[str] = None
    dea_schedule: str
    rx_number: Optional[str] = None
    lot_number: Optional[str] = None
    expires_on: Optional[date] = None
    initial_quantity: float
    current_balance: float
    unit: str
    is_emergency_kit: bool
    status: str
    received_at: datetime
    received_by: UUID
    witnessed_by: UUID
    latest_ledger_at: Optional[datetime] = None


class ReceiveControlledCardRequest(BaseModel):
    facility_id: Optional[UUID] = None
    cart_id: Optional[UUID] = None
    assignment_target: Optional[str] = Field(default=None, description="'resident' or 'ekit'")
    ekit_id: Optional[UUID] = None
    resident_id: Optional[UUID] = None
    order_id: Optional[UUID] = None
    medication_name: str = Field(..., min_length=1, max_length=200)
    strength: Optional[str] = None
    dosage_form: Optional[str] = None
    dea_schedule: str = Field(..., description="II, III, IV, or V")
    rx_number: Optional[str] = None
    lot_number: Optional[str] = None
    expires_on: Optional[date] = None
    initial_quantity: float = Field(..., gt=0)
    unit: str = Field(default="tablet", min_length=1, max_length=40)
    is_emergency_kit: bool = False
    witness_user_id: Optional[UUID] = None
    witness_email: Optional[str] = None
    witness_pin: str = Field(..., min_length=4, max_length=12)
    notes: Optional[str] = None


class FacilityEkitRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    station_id: Optional[UUID] = None
    station_name: Optional[str] = None
    cart_id: Optional[UUID] = None
    cart_name: Optional[str] = None
    name: str
    kit_type: str = "controlled"
    pharmacy_name: Optional[str] = None
    current_seal_number: Optional[str] = None
    last_seal_changed_at: Optional[datetime] = None
    last_seal_changed_by: Optional[UUID] = None
    active_card_count: int = 0
    is_active: bool = True
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class FacilityEkitCreate(BaseModel):
    facility_id: Optional[UUID] = None
    station_id: Optional[UUID] = None
    cart_id: Optional[UUID] = None
    name: str = Field(..., min_length=1, max_length=160)
    kit_type: str = Field(default="controlled")
    pharmacy_name: Optional[str] = None
    current_seal_number: Optional[str] = None


class FacilityEkitUpdate(BaseModel):
    station_id: Optional[UUID] = None
    clear_station: bool = False
    cart_id: Optional[UUID] = None
    name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    kit_type: Optional[str] = None
    pharmacy_name: Optional[str] = None
    current_seal_number: Optional[str] = None
    is_active: Optional[bool] = None


class ReplaceEkitSealRequest(BaseModel):
    new_seal_number: str = Field(..., min_length=1, max_length=80)
    reason: Optional[str] = None
    witness_user_id: Optional[UUID] = None
    witness_email: Optional[str] = None
    witness_pin: Optional[str] = None


class PullEkitDoseRequest(BaseModel):
    card_id: UUID
    resident_id: UUID
    quantity: float = Field(..., gt=0)
    new_seal_number: str = Field(..., min_length=1, max_length=80)
    witness_user_id: Optional[UUID] = None
    witness_email: Optional[str] = None
    witness_pin: Optional[str] = None
    mar_administration_id: Optional[UUID] = None
    notes: Optional[str] = None


class PullEkitDoseResponse(BaseModel):
    ekit_id: UUID
    card_id: UUID
    resident_id: UUID
    quantity_pulled: float
    previous_balance: float
    new_balance: float
    card_status: str
    old_seal_number: Optional[str] = None
    new_seal_number: str
    needs_restock: bool
    witness_user_id: Optional[UUID] = None
    pulled_at: datetime


class EkitLogEntryRead(BaseModel):
    id: UUID
    ekit_id: UUID
    event_type: str  # 'ekit_dose_pulled' | 'ekit_seal_replaced'
    actor_id: Optional[UUID] = None
    actor_name: Optional[str] = None
    witness_user_id: Optional[UUID] = None
    witness_name: Optional[str] = None
    card_id: Optional[UUID] = None
    medication_name: Optional[str] = None
    resident_id: Optional[UUID] = None
    resident_name: Optional[str] = None
    quantity_pulled: Optional[float] = None
    new_balance: Optional[float] = None
    old_seal_number: Optional[str] = None
    new_seal_number: Optional[str] = None
    needs_restock: bool = False
    notes: Optional[str] = None
    created_at: datetime


class ShiftReadinessRead(BaseModel):
    enabled: bool
    enable_ekits: bool = False
    checked_out_cart_id: Optional[UUID] = None
    checked_out_cart_name: Optional[str] = None
    active_controlled_card_count: int = 0
    shift_label: Optional[str] = None
    shift_ends_at: Optional[datetime] = None
    minutes_until_shift_end: Optional[int] = None
    remaining_scheduled_meds_on_cart: int = 0
    shift_count_completed_this_shift: bool = False
    should_prompt_shift_count: bool = False
    prompt_reason: Optional[str] = None


class WasteControlledCardRequest(BaseModel):
    quantity_wasted: float = Field(..., gt=0)
    reason: str = Field(..., min_length=2, max_length=500)
    witness_user_id: Optional[UUID] = None
    witness_email: Optional[str] = None
    witness_pin: str = Field(..., min_length=4, max_length=12)


class ShiftCountLineInput(BaseModel):
    card_id: UUID
    counted_qty: float = Field(..., ge=0)
    note: Optional[str] = None


class ShiftCountSubmitRequest(BaseModel):
    facility_id: Optional[UUID] = None
    cart_id: UUID
    shift_label: str = Field(..., min_length=1, max_length=80)
    counts: List[ShiftCountLineInput] = Field(..., min_length=1)
    witness_user_id: Optional[UUID] = None
    witness_email: Optional[str] = None
    witness_pin: str = Field(..., min_length=4, max_length=12)


class ShiftCountResponse(BaseModel):
    shift_count_id: UUID
    cart_id: UUID
    shift_label: str
    total_cards_counted: int
    discrepancy_count: int
    status: str
    opened_discrepancy_ids: List[UUID] = Field(default_factory=list)
    completed_at: datetime


class ControlledDiscrepancyRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    cart_id: UUID
    cart_name: Optional[str] = None
    card_id: UUID
    medication_name: Optional[str] = None
    dea_schedule: Optional[str] = None
    rx_number: Optional[str] = None
    shift_count_id: Optional[UUID] = None
    expected_qty: float
    counted_qty: float
    variance: float
    status: str
    reported_by: UUID
    reported_by_name: Optional[str] = None
    witness_user_id: Optional[UUID] = None
    resolution_note: Optional[str] = None
    resolved_by: Optional[UUID] = None
    resolved_at: Optional[datetime] = None
    created_at: datetime


class ResolveDiscrepancyRequest(BaseModel):
    """Resolve a controlled substance discrepancy."""

    discrepancy_status: str = Field(
        "resolved",
        description="Status: resolved (only allowed value for resolution)",
    )
    resolution_note: Optional[str] = Field(
        None,
        description="Resolution notes; required when reason is 'other'.",
        max_length=1000,
    )
    reason: Optional[str] = Field(
        None, description="Reason for the variance (e.g. 'over-waste', 'other')"
    )
    adjust_balance: bool = False
    adjusted_balance: Optional[float] = Field(default=None, ge=0)
    witness_user_id: Optional[UUID] = None
    witness_email: Optional[str] = None
    witness_pin: Optional[str] = None


class ControlledLedgerEntryRead(BaseModel):
    id: UUID
    card_id: UUID
    cart_id: UUID
    event_type: str
    previous_balance: float
    delta: float
    new_balance: float
    primary_user_id: UUID
    primary_user_name: Optional[str] = None
    witness_user_id: Optional[UUID] = None
    witness_user_name: Optional[str] = None
    shift_count_id: Optional[UUID] = None
    mar_administration_id: Optional[UUID] = None
    notes: Optional[str] = None
    created_at: datetime


# ---------------------------------------------------------------------------
# Helpers: RBAC, Facility Scoping & Witness Shift PIN Verification
# ---------------------------------------------------------------------------


def _effective_role(ctx: AuthContext) -> str:
    if getattr(ctx.user, "is_platform_staff", False):
        pr = str(getattr(ctx.user, "platform_role", "") or "").strip().lower()
        if pr:
            return pr
    return str(getattr(ctx, "role", "") or "").strip().lower()


def _require_clinical_vault_access(ctx: AuthContext) -> None:
    role = _effective_role(ctx)
    if role not in CLINICAL_VAULT_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinical or pharmacy role required for Controlled Substances Vault.",
        )


def _require_discrepancy_resolver(ctx: AuthContext) -> None:
    role = _effective_role(ctx)
    if role not in DISCREPANCY_RESOLVER_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Director of Nursing (DON), Facility Admin, or Corporate Admin role required to resolve controlled discrepancies.",
        )


def _resolve_facility_id(ctx: AuthContext, explicit_facility_id: Optional[UUID]) -> UUID:
    target = explicit_facility_id or getattr(ctx, "facility_id", None)
    if target is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Active facility (FAC ID) is required for Controlled Substances Vault operations.",
        )
    return target


async def _get_facility_vault_flags(db: AsyncSession, facility_id: UUID) -> tuple[bool, bool]:
    """Fetch (enable_controlled_inventory_count, enable_ekits) for a facility."""
    res = await db.execute(
        text(
            """
            SELECT enable_controlled_inventory_count, enable_ekits
            FROM core_org.facilities
            WHERE id = :fid
            """
        ),
        {"fid": facility_id},
    )
    row = res.first()
    if not row:
        return True, False
    return bool(row[0]), bool(row[1])


async def _require_controlled_vault_enabled(db: AsyncSession, facility_id: UUID) -> tuple[bool, bool]:
    enable_vault, enable_ekits = await _get_facility_vault_flags(db, facility_id)
    if not enable_vault:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Controlled Inventory & Shift Counts is disabled for this community. Enable it in Admin & Security → Modules & Integrations.",
        )
    return enable_vault, enable_ekits


async def _require_ekits_enabled(db: AsyncSession, facility_id: UUID) -> None:
    enable_vault, enable_ekits = await _get_facility_vault_flags(db, facility_id)
    if not enable_vault:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Controlled Inventory & Shift Counts is disabled for this community.",
        )
    if not enable_ekits:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Emergency Medication Kits (E-Kits) are disabled for this community. Enable them in Admin & Security → Modules & Integrations.",
        )


async def _verify_witness_shift_pin(
    db: AsyncSession,
    ctx: AuthContext,
    *,
    witness_user_id: Optional[UUID],
    witness_email: Optional[str],
    witness_pin: Optional[str],
) -> User:
    """Resolve the witness user, enforce strict SoD (witness != actor), and verify Argon2id Shift PIN."""
    pin_clean = (witness_pin or "").strip()
    if not pin_clean:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Witness Shift PIN is required.",
        )
    if witness_user_id is None and not (witness_email or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide witness_user_id or witness_email for dual-nurse verification.",
        )

    if witness_user_id is not None:
        res = await db.execute(select(User).where(User.id == witness_user_id))
    else:
        res = await db.execute(
            select(User).where(User.email.ilike(witness_email.strip()))
        )
    witness = res.scalar_one_or_none()
    if not witness or not getattr(witness, "is_active", True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Witness account not found or inactive.",
        )

    # Strict Segregation of Duties: actor cannot witness their own controlled transaction
    if str(witness.id) == str(ctx.user_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Segregation of duties violation: you cannot witness your own controlled substance transaction.",
        )

    pin_hash = getattr(witness, "pin_hash", None)
    if not pin_hash:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Selected witness does not have a Shift PIN configured.",
        )
    try:
        valid = verify_password(pin_clean, pin_hash)
    except Exception:
        valid = False
    if not valid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid witness Shift PIN.",
        )
    return witness


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@router.get("/cards", response_model=List[ControlledCardRead])
async def list_controlled_cards(
    facility_id: Optional[UUID] = Query(default=None),
    cart_id: Optional[UUID] = Query(default=None),
    ekit_id: Optional[UUID] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    dea_schedule: Optional[str] = Query(default=None),
    resident_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List controlled substance inventory cards for the active facility (FAC ID)."""
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, facility_id)
    await _require_controlled_vault_enabled(db, fac_id)

    clauses = ["c.facility_id = :fac_id"]
    params: dict = {"fac_id": fac_id}
    if cart_id is not None:
        clauses.append("c.cart_id = :cart_id")
        params["cart_id"] = cart_id
    if ekit_id is not None:
        clauses.append("c.ekit_id = :ekit_id")
        params["ekit_id"] = ekit_id
    if status_filter:
        clauses.append("c.status = :status_filter")
        params["status_filter"] = status_filter.strip().lower()
    if dea_schedule:
        clauses.append("c.dea_schedule = :dea_schedule")
        params["dea_schedule"] = dea_schedule.strip().upper()
    if resident_id is not None:
        clauses.append("c.resident_id = :resident_id")
        params["resident_id"] = resident_id

    where_sql = " AND ".join(clauses)
    res = await db.execute(
        text(
            f"""
            SELECT
                c.id, c.org_id, c.facility_id, c.cart_id,
                mc.name AS cart_name,
                c.ekit_id,
                ek.name AS ekit_name,
                ek.current_seal_number AS ekit_seal_number,
                c.resident_id,
                CASE
                    WHEN r.id IS NOT NULL THEN TRIM(COALESCE(r.first_name, '') || ' ' || COALESCE(r.last_name, ''))
                    ELSE NULL
                END AS resident_name,
                c.order_id, c.medication_name, c.strength, c.dosage_form,
                c.dea_schedule, c.rx_number, c.lot_number, c.expires_on,
                c.initial_quantity, c.current_balance, c.unit,
                c.is_emergency_kit, c.status,
                c.received_at, c.received_by, c.witnessed_by,
                (
                    SELECT MAX(l.created_at)
                    FROM core_emar.controlled_count_ledger l
                    WHERE l.card_id = c.id
                ) AS latest_ledger_at
            FROM core_emar.controlled_inventory_cards c
            LEFT JOIN core_org.med_carts mc ON mc.id = c.cart_id
            LEFT JOIN core_emar.facility_ekits ek ON ek.id = c.ekit_id
            LEFT JOIN core_census.residents r ON r.id = c.resident_id
            WHERE {where_sql}
            ORDER BY
                CASE WHEN c.status = 'active' THEN 0 ELSE 1 END,
                c.dea_schedule ASC,
                c.medication_name ASC
            """
        ),
        params,
    )
    items: List[ControlledCardRead] = []
    for row in res.all():
        items.append(
            ControlledCardRead(
                id=UUID(str(row[0])),
                org_id=UUID(str(row[1])),
                facility_id=UUID(str(row[2])),
                cart_id=UUID(str(row[3])) if row[3] else None,
                cart_name=row[4],
                ekit_id=UUID(str(row[5])) if row[5] else None,
                ekit_name=row[6],
                ekit_seal_number=row[7],
                resident_id=UUID(str(row[8])) if row[8] else None,
                resident_name=row[9],
                order_id=UUID(str(row[10])) if row[10] else None,
                medication_name=row[11],
                strength=row[12],
                dosage_form=row[13],
                dea_schedule=row[14],
                rx_number=row[15],
                lot_number=row[16],
                expires_on=row[17],
                initial_quantity=float(row[18]),
                current_balance=float(row[19]),
                unit=row[20],
                is_emergency_kit=bool(row[21]),
                status=row[22],
                received_at=row[23],
                received_by=UUID(str(row[24])),
                witnessed_by=UUID(str(row[25])),
                latest_ledger_at=row[26],
            )
        )
    return items


@router.post("/cards/receive", response_model=ControlledCardRead, status_code=status.HTTP_201_CREATED)
async def receive_controlled_card(
    payload: ReceiveControlledCardRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Receive a new controlled substance control card onto a med cart or named E-Kit with dual-nurse Shift PIN sign-off."""
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, payload.facility_id)
    _, ekits_enabled = await _require_controlled_vault_enabled(db, fac_id)

    sched = payload.dea_schedule.strip().upper()
    if sched not in VALID_DEA_SCHEDULES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid DEA schedule '{sched}'. Must be one of II, III, IV, V.",
        )

    target_mode = (payload.assignment_target or "").strip().lower()
    is_ekit_mode = target_mode == "ekit" or payload.ekit_id is not None or payload.is_emergency_kit

    if payload.ekit_id is not None and payload.resident_id is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="E-Kit stock cannot be pre-assigned to a resident (ekit_id and resident_id are mutually exclusive).",
        )

    resolved_cart_id = payload.cart_id
    resolved_ekit_id = payload.ekit_id
    resolved_resident_id = payload.resident_id
    resolved_ekit_name: Optional[str] = None
    resolved_ekit_seal: Optional[str] = None

    if is_ekit_mode:
        if not ekits_enabled:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Emergency Medication Kits (E-Kits) are disabled for this community.",
            )
        if target_mode == "ekit" and resolved_ekit_id is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="ekit_id is required when assignment_target is 'ekit'.",
            )
        if resolved_ekit_id is not None:
            ek_res = await db.execute(
                text(
                    """
                    SELECT id, facility_id, cart_id, name, current_seal_number, is_active
                    FROM core_emar.facility_ekits
                    WHERE id = :eid
                    """
                ),
                {"eid": resolved_ekit_id},
            )
            ek_row = ek_res.first()
            if not ek_row or not bool(ek_row[5]) or str(ek_row[1]) != str(fac_id):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Active E-Kit not found in this facility.",
                )
            resolved_ekit_name = ek_row[3]
            resolved_ekit_seal = ek_row[4]
            if resolved_cart_id is None and ek_row[2] is not None:
                resolved_cart_id = UUID(str(ek_row[2]))
        resolved_resident_id = None
    else:
        if resolved_resident_id is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="A resident_id is required unless receiving into an E-Kit.",
            )
        if resolved_cart_id is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="cart_id is required for resident-assigned controlled cards.",
            )

    if resolved_cart_id is None and resolved_ekit_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Every controlled card must be assigned to a med cart or an E-Kit.",
        )

    witness = await _verify_witness_shift_pin(
        db,
        ctx,
        witness_user_id=payload.witness_user_id,
        witness_email=payload.witness_email,
        witness_pin=payload.witness_pin,
    )

    now = datetime.now(timezone.utc)
    card_id = uuid4()
    qty = Decimal(str(round(payload.initial_quantity, 2)))

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_emar.controlled_inventory_cards (
                    id, org_id, facility_id, cart_id, ekit_id, resident_id, order_id,
                    medication_name, strength, dosage_form, dea_schedule,
                    rx_number, lot_number, expires_on,
                    initial_quantity, current_balance, unit, is_emergency_kit,
                    status, received_at, received_by, witnessed_by, created_at, updated_at
                )
                VALUES (
                    :id, :org_id, :fac_id, :cart_id, :ekit_id, :resident_id, :order_id,
                    :med_name, :strength, :dosage_form, :dea_schedule,
                    :rx_number, :lot_number, :expires_on,
                    :qty, :qty, :unit, :is_ekit,
                    'active', :now, :received_by, :witnessed_by, :now, :now
                )
                """
            ),
            {
                "id": card_id,
                "org_id": ctx.org_id,
                "fac_id": fac_id,
                "cart_id": resolved_cart_id,
                "ekit_id": resolved_ekit_id,
                "resident_id": resolved_resident_id,
                "order_id": payload.order_id,
                "med_name": payload.medication_name.strip(),
                "strength": (payload.strength or "").strip() or None,
                "dosage_form": (payload.dosage_form or "").strip() or None,
                "dea_schedule": sched,
                "rx_number": (payload.rx_number or "").strip() or None,
                "lot_number": (payload.lot_number or "").strip() or None,
                "expires_on": payload.expires_on,
                "qty": qty,
                "unit": payload.unit.strip(),
                "is_ekit": is_ekit_mode,
                "now": now,
                "received_by": ctx.user_id,
                "witnessed_by": witness.id,
            },
        )

        if resolved_cart_id is not None:
            await db.execute(
                text(
                    """
                    INSERT INTO core_emar.controlled_count_ledger (
                        id, org_id, facility_id, cart_id, card_id, event_type,
                        previous_balance, delta, new_balance,
                        primary_user_id, witness_user_id, notes, created_at
                    )
                    VALUES (
                        :lid, :org_id, :fac_id, :cart_id, :card_id, 'received',
                        0, :qty, :qty,
                        :primary_uid, :witness_uid, :notes, :now
                    )
                    """
                ),
                {
                    "lid": uuid4(),
                    "org_id": ctx.org_id,
                    "fac_id": fac_id,
                    "cart_id": resolved_cart_id,
                    "card_id": card_id,
                    "qty": qty,
                    "primary_uid": ctx.user_id,
                    "witness_uid": witness.id,
                    "notes": (payload.notes or "").strip()
                    or (f"Received into E-Kit {resolved_ekit_name}" if resolved_ekit_name else "Controlled card received into cart vault"),
                    "now": now,
                },
            )

        db.add(
            LedgerEntry(
                event_type="controlled_card_received",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.controlled_inventory_cards",
                record_id=card_id,
                operation="INSERT",
                new_values={
                    "card_id": str(card_id),
                    "cart_id": str(resolved_cart_id) if resolved_cart_id else None,
                    "ekit_id": str(resolved_ekit_id) if resolved_ekit_id else None,
                    "medication_name": payload.medication_name.strip(),
                    "dea_schedule": sched,
                    "initial_quantity": float(qty),
                    "witnessed_by": str(witness.id),
                },
            )
        )
        await db.commit()

    return ControlledCardRead(
        id=card_id,
        org_id=ctx.org_id,
        facility_id=fac_id,
        cart_id=resolved_cart_id,
        ekit_id=resolved_ekit_id,
        ekit_name=resolved_ekit_name,
        ekit_seal_number=resolved_ekit_seal,
        resident_id=resolved_resident_id,
        order_id=payload.order_id,
        medication_name=payload.medication_name.strip(),
        strength=(payload.strength or "").strip() or None,
        dosage_form=(payload.dosage_form or "").strip() or None,
        dea_schedule=sched,
        rx_number=(payload.rx_number or "").strip() or None,
        lot_number=(payload.lot_number or "").strip() or None,
        expires_on=payload.expires_on,
        initial_quantity=float(qty),
        current_balance=float(qty),
        unit=payload.unit.strip(),
        is_emergency_kit=is_ekit_mode,
        status="active",
        received_at=now,
        received_by=ctx.user_id,
        witnessed_by=witness.id,
        latest_ledger_at=now,
    )


@router.post("/cards/{card_id}/waste", response_model=ControlledCardRead)
async def record_controlled_waste(
    card_id: UUID,
    payload: WasteControlledCardRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Record witnessed waste/destruction on a controlled card, preventing negative balance and auto-depleting at 0."""
    _require_clinical_vault_access(ctx)
    witness = await _verify_witness_shift_pin(
        db,
        ctx,
        witness_user_id=payload.witness_user_id,
        witness_email=payload.witness_email,
        witness_pin=payload.witness_pin,
    )

    card_res = await db.execute(
        text(
            """
            SELECT id, org_id, facility_id, cart_id, resident_id, order_id,
                   medication_name, strength, dosage_form, dea_schedule,
                   rx_number, lot_number, expires_on,
                   initial_quantity, current_balance, unit, is_emergency_kit,
                   status, received_at, received_by, witnessed_by
            FROM core_emar.controlled_inventory_cards
            WHERE id = :cid
            """
        ),
        {"cid": card_id},
    )
    row = card_res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Controlled card not found")

    prev_bal = Decimal(str(row[14]))
    wasted = Decimal(str(round(payload.quantity_wasted, 2)))
    if wasted > prev_bal:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot waste {float(wasted)} when current balance is {float(prev_bal)}.",
        )

    new_bal = prev_bal - wasted
    new_status = "depleted" if new_bal == Decimal("0") else str(row[17])
    now = datetime.now(timezone.utc)
    card_org_id = UUID(str(row[1]))
    card_fac_id = UUID(str(row[2]))
    card_cart_id = UUID(str(row[3]))

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(card_org_id),
        facility_id=str(card_fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_emar.controlled_inventory_cards
                SET current_balance = :new_bal,
                    status = :new_status,
                    updated_at = :now
                WHERE id = :cid
                """
            ),
            {"new_bal": new_bal, "new_status": new_status, "now": now, "cid": card_id},
        )
        await db.execute(
            text(
                """
                INSERT INTO core_emar.controlled_count_ledger (
                    id, org_id, facility_id, cart_id, card_id, event_type,
                    previous_balance, delta, new_balance,
                    primary_user_id, witness_user_id, notes, created_at
                )
                VALUES (
                    :lid, :org_id, :fac_id, :cart_id, :card_id, 'waste_destroyed',
                    :prev_bal, :delta, :new_bal,
                    :primary_uid, :witness_uid, :notes, :now
                )
                """
            ),
            {
                "lid": uuid4(),
                "org_id": card_org_id,
                "fac_id": card_fac_id,
                "cart_id": card_cart_id,
                "card_id": card_id,
                "prev_bal": prev_bal,
                "delta": -wasted,
                "new_bal": new_bal,
                "primary_uid": ctx.user_id,
                "witness_uid": witness.id,
                "notes": payload.reason.strip(),
                "now": now,
            },
        )
        db.add(
            LedgerEntry(
                event_type="waste_destroyed",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=card_org_id,
                facility_id=card_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.controlled_inventory_cards",
                record_id=card_id,
                operation="UPDATE",
                new_values={
                    "card_id": str(card_id),
                    "quantity_wasted": float(wasted),
                    "previous_balance": float(prev_bal),
                    "new_balance": float(new_bal),
                    "status": new_status,
                    "witness_user_id": str(witness.id),
                    "reason": payload.reason.strip(),
                },
            )
        )
        await db.commit()

    return ControlledCardRead(
        id=card_id,
        org_id=card_org_id,
        facility_id=card_fac_id,
        cart_id=card_cart_id,
        resident_id=UUID(str(row[4])) if row[4] else None,
        order_id=UUID(str(row[5])) if row[5] else None,
        medication_name=row[6],
        strength=row[7],
        dosage_form=row[8],
        dea_schedule=row[9],
        rx_number=row[10],
        lot_number=row[11],
        expires_on=row[12],
        initial_quantity=float(row[13]),
        current_balance=float(new_bal),
        unit=row[15],
        is_emergency_kit=bool(row[16]),
        status=new_status,
        received_at=row[18],
        received_by=UUID(str(row[19])),
        witnessed_by=UUID(str(row[20])),
        latest_ledger_at=now,
    )


@router.post("/shift-counts", response_model=ShiftCountResponse, status_code=status.HTTP_201_CREATED)
async def submit_shift_count(
    payload: ShiftCountSubmitRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Submit a shift-to-shift controlled cart count with dual-nurse Shift PIN sign-off.

    Balanced cards append a `shift_count` ledger entry; any variance automatically appends
    `discrepancy_flagged`, inserts an `open` row in `core_emar.controlled_discrepancies`,
    and stamps `controlled_discrepancy_flagged` into `core_audit.ledger`.
    """
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, payload.facility_id)
    await _require_controlled_vault_enabled(db, fac_id)
    witness = await _verify_witness_shift_pin(
        db,
        ctx,
        witness_user_id=payload.witness_user_id,
        witness_email=payload.witness_email,
        witness_pin=payload.witness_pin,
    )

    now = datetime.now(timezone.utc)
    shift_count_id = uuid4()
    opened_discrepancies: List[UUID] = []

    # Load balances for the submitted cards
    card_balances: dict[UUID, Decimal] = {}
    for line in payload.counts:
        c_res = await db.execute(
            text(
                """
                SELECT id, current_balance
                FROM core_emar.controlled_inventory_cards
                WHERE id = :cid AND cart_id = :cart_id AND facility_id = :fac_id
                """
            ),
            {"cid": line.card_id, "cart_id": payload.cart_id, "fac_id": fac_id},
        )
        c_row = c_res.first()
        if not c_row:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Controlled card {line.card_id} not found on this cart.",
            )
        card_balances[line.card_id] = Decimal(str(c_row[1]))

    discrepancy_count = sum(
        1
        for line in payload.counts
        if Decimal(str(round(line.counted_qty, 2))) != card_balances[line.card_id]
    )
    overall_status = "discrepancy_flagged" if discrepancy_count > 0 else "balanced"

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_emar.controlled_shift_counts (
                    id, org_id, facility_id, cart_id, shift_label,
                    outgoing_user_id, incoming_witness_user_id,
                    total_cards_counted, discrepancy_count, status, completed_at
                )
                VALUES (
                    :scid, :org_id, :fac_id, :cart_id, :shift_label,
                    :outgoing_uid, :incoming_uid,
                    :total_cards, :disc_count, :status, :now
                )
                """
            ),
            {
                "scid": shift_count_id,
                "org_id": ctx.org_id,
                "fac_id": fac_id,
                "cart_id": payload.cart_id,
                "shift_label": payload.shift_label.strip(),
                "outgoing_uid": ctx.user_id,
                "incoming_uid": witness.id,
                "total_cards": len(payload.counts),
                "disc_count": discrepancy_count,
                "status": overall_status,
                "now": now,
            },
        )

        for line in payload.counts:
            expected = card_balances[line.card_id]
            counted = Decimal(str(round(line.counted_qty, 2)))
            variance = counted - expected
            if variance == Decimal("0"):
                await db.execute(
                    text(
                        """
                        INSERT INTO core_emar.controlled_count_ledger (
                            id, org_id, facility_id, cart_id, card_id, event_type,
                            previous_balance, delta, new_balance,
                            primary_user_id, witness_user_id, shift_count_id, notes, created_at
                        )
                        VALUES (
                            :lid, :org_id, :fac_id, :cart_id, :card_id, 'shift_count',
                            :expected, 0, :expected,
                            :primary_uid, :witness_uid, :scid, :notes, :now
                        )
                        """
                    ),
                    {
                        "lid": uuid4(),
                        "org_id": ctx.org_id,
                        "fac_id": fac_id,
                        "cart_id": payload.cart_id,
                        "card_id": line.card_id,
                        "expected": expected,
                        "primary_uid": ctx.user_id,
                        "witness_uid": witness.id,
                        "scid": shift_count_id,
                        "notes": (line.note or "").strip() or f"Shift count balanced ({payload.shift_label.strip()})",
                        "now": now,
                    },
                )
            else:
                disc_id = uuid4()
                opened_discrepancies.append(disc_id)
                await db.execute(
                    text(
                        """
                        INSERT INTO core_emar.controlled_count_ledger (
                            id, org_id, facility_id, cart_id, card_id, event_type,
                            previous_balance, delta, new_balance,
                            primary_user_id, witness_user_id, shift_count_id, notes, created_at
                        )
                        VALUES (
                            :lid, :org_id, :fac_id, :cart_id, :card_id, 'discrepancy_flagged',
                            :expected, :variance, :expected,
                            :primary_uid, :witness_uid, :scid, :notes, :now
                        )
                        """
                    ),
                    {
                        "lid": uuid4(),
                        "org_id": ctx.org_id,
                        "fac_id": fac_id,
                        "cart_id": payload.cart_id,
                        "card_id": line.card_id,
                        "expected": expected,
                        "variance": variance,
                        "primary_uid": ctx.user_id,
                        "witness_uid": witness.id,
                        "scid": shift_count_id,
                        "notes": (line.note or "").strip()
                        or f"Shift count mismatch: expected {float(expected)}, counted {float(counted)}",
                        "now": now,
                    },
                )
                await db.execute(
                    text(
                        """
                        INSERT INTO core_emar.controlled_discrepancies (
                            id, org_id, facility_id, cart_id, card_id, shift_count_id,
                            expected_qty, counted_qty, variance, status,
                            reported_by, witness_user_id, created_at
                        )
                        VALUES (
                            :did, :org_id, :fac_id, :cart_id, :card_id, :scid,
                            :expected, :counted, :variance, 'open',
                            :reported_by, :witness_uid, :now
                        )
                        """
                    ),
                    {
                        "did": disc_id,
                        "org_id": ctx.org_id,
                        "fac_id": fac_id,
                        "cart_id": payload.cart_id,
                        "card_id": line.card_id,
                        "scid": shift_count_id,
                        "expected": expected,
                        "counted": counted,
                        "variance": variance,
                        "reported_by": ctx.user_id,
                        "witness_uid": witness.id,
                        "now": now,
                    },
                )
                db.add(
                    LedgerEntry(
                        event_type="controlled_discrepancy_flagged",
                        actor_id=ctx.user_id,
                        actor_role=ctx.role,
                        session_id=ctx.session_id,
                        org_id=ctx.org_id,
                        facility_id=fac_id,
                        source_channel=ctx.source_channel,
                        table_name="core_emar.controlled_discrepancies",
                        record_id=disc_id,
                        operation="INSERT",
                        new_values={
                            "discrepancy_id": str(disc_id),
                            "shift_count_id": str(shift_count_id),
                            "card_id": str(line.card_id),
                            "expected_qty": float(expected),
                            "counted_qty": float(counted),
                            "variance": float(variance),
                            "witness_user_id": str(witness.id),
                        },
                    )
                )

        db.add(
            LedgerEntry(
                event_type="controlled_shift_count_completed",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.controlled_shift_counts",
                record_id=shift_count_id,
                operation="INSERT",
                new_values={
                    "shift_count_id": str(shift_count_id),
                    "cart_id": str(payload.cart_id),
                    "shift_label": payload.shift_label.strip(),
                    "total_cards_counted": len(payload.counts),
                    "discrepancy_count": discrepancy_count,
                    "status": overall_status,
                    "witness_user_id": str(witness.id),
                },
            )
        )
        await db.commit()

    return ShiftCountResponse(
        shift_count_id=shift_count_id,
        cart_id=payload.cart_id,
        shift_label=payload.shift_label.strip(),
        total_cards_counted=len(payload.counts),
        discrepancy_count=discrepancy_count,
        status=overall_status,
        opened_discrepancy_ids=opened_discrepancies,
        completed_at=now,
    )


@router.get("/discrepancies", response_model=List[ControlledDiscrepancyRead])
async def list_controlled_discrepancies(
    facility_id: Optional[UUID] = Query(default=None),
    cart_id: Optional[UUID] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List controlled substance discrepancies for the active facility (FAC ID)."""
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, facility_id)
    await _require_controlled_vault_enabled(db, fac_id)

    clauses = ["d.facility_id = :fac_id"]
    params: dict = {"fac_id": fac_id}
    if cart_id is not None:
        clauses.append("d.cart_id = :cart_id")
        params["cart_id"] = cart_id
    if status_filter:
        clauses.append("d.status = :status_filter")
        params["status_filter"] = status_filter.strip().lower()

    where_sql = " AND ".join(clauses)
    res = await db.execute(
        text(
            f"""
            SELECT
                d.id, d.org_id, d.facility_id, d.cart_id,
                mc.name AS cart_name,
                d.card_id,
                c.medication_name, c.dea_schedule, c.rx_number,
                d.shift_count_id,
                d.expected_qty, d.counted_qty, d.variance,
                d.status, d.reported_by,
                u.full_name AS reported_by_name,
                d.witness_user_id, d.resolution_note, d.resolved_by, d.resolved_at, d.created_at
            FROM core_emar.controlled_discrepancies d
            LEFT JOIN core_org.med_carts mc ON mc.id = d.cart_id
            LEFT JOIN core_emar.controlled_inventory_cards c ON c.id = d.card_id
            LEFT JOIN core_auth.users u ON u.id = d.reported_by
            WHERE {where_sql}
            ORDER BY
                CASE WHEN d.status = 'open' THEN 0 WHEN d.status = 'under_investigation' THEN 1 ELSE 2 END,
                d.created_at DESC
            """
        ),
        params,
    )
    items: List[ControlledDiscrepancyRead] = []
    for row in res.all():
        items.append(
            ControlledDiscrepancyRead(
                id=UUID(str(row[0])),
                org_id=UUID(str(row[1])),
                facility_id=UUID(str(row[2])),
                cart_id=UUID(str(row[3])),
                cart_name=row[4],
                card_id=UUID(str(row[5])),
                medication_name=row[6],
                dea_schedule=row[7],
                rx_number=row[8],
                shift_count_id=UUID(str(row[9])) if row[9] else None,
                expected_qty=float(row[10]),
                counted_qty=float(row[11]),
                variance=float(row[12]),
                status=row[13],
                reported_by=UUID(str(row[14])),
                reported_by_name=row[15],
                witness_user_id=UUID(str(row[16])) if row[16] else None,
                resolution_note=row[17],
                resolved_by=UUID(str(row[18])) if row[18] else None,
                resolved_at=row[19],
                created_at=row[20],
            )
        )
    return items


@router.post("/discrepancies/{discrepancy_id}/resolve", response_model=ControlledDiscrepancyRead)
async def resolve_controlled_discrepancy(
    discrepancy_id: UUID,
    payload: ResolveDiscrepancyRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Resolve a controlled substance discrepancy (DON / Facility Admin / Corp Admin / Platform Super Admin only)."""
    _require_discrepancy_resolver(ctx)

    note = (payload.resolution_note or "").strip()
    reason = (payload.reason or "").strip()
    if reason.lower() == "other" and not note:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A resolution_note is required when reason is 'other'.",
        )

    d_res = await db.execute(
        text(
            """
            SELECT id, org_id, facility_id, cart_id, card_id, shift_count_id,
                   expected_qty, counted_qty, variance, status,
                   reported_by, witness_user_id, created_at
            FROM core_emar.controlled_discrepancies
            WHERE id = :did
            """
        ),
        {"did": discrepancy_id},
    )
    row = d_res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Discrepancy not found")
    if row[9] == "resolved":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Discrepancy is already resolved")

    witness: Optional[User] = None
    if payload.adjust_balance:
        witness = await _verify_witness_shift_pin(
            db,
            ctx,
            witness_user_id=payload.witness_user_id,
            witness_email=payload.witness_email,
            witness_pin=payload.witness_pin,
        )

    now = datetime.now(timezone.utc)
    disc_org_id = UUID(str(row[1]))
    disc_fac_id = UUID(str(row[2]))
    disc_cart_id = UUID(str(row[3]))
    disc_card_id = UUID(str(row[4]))
    expected_qty = Decimal(str(row[6]))
    counted_qty = Decimal(str(row[7]))
    new_bal = (
        Decimal(str(round(payload.adjusted_balance, 2)))
        if payload.adjusted_balance is not None
        else counted_qty
    )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(disc_org_id),
        facility_id=str(disc_fac_id),
        source_channel=ctx.source_channel,
    ):
        if payload.adjust_balance:
            new_card_status = "depleted" if new_bal == Decimal("0") else "active"
            await db.execute(
                text(
                    """
                    UPDATE core_emar.controlled_inventory_cards
                    SET current_balance = :new_bal,
                        status = :new_status,
                        updated_at = :now
                    WHERE id = :cid
                    """
                ),
                {"new_bal": new_bal, "new_status": new_card_status, "now": now, "cid": disc_card_id},
            )

        await db.execute(
            text(
                """
                INSERT INTO core_emar.controlled_count_ledger (
                    id, org_id, facility_id, cart_id, card_id, event_type,
                    previous_balance, delta, new_balance,
                    primary_user_id, witness_user_id, shift_count_id, notes, created_at
                )
                VALUES (
                    :lid, :org_id, :fac_id, :cart_id, :card_id, 'discrepancy_resolved',
                    :prev_bal, :delta, :new_bal,
                    :primary_uid, :witness_uid, :scid, :notes, :now
                )
                """
            ),
            {
                "lid": uuid4(),
                "org_id": disc_org_id,
                "fac_id": disc_fac_id,
                "cart_id": disc_cart_id,
                "card_id": disc_card_id,
                "prev_bal": expected_qty,
                "delta": (new_bal - expected_qty) if payload.adjust_balance else Decimal("0"),
                "new_bal": new_bal if payload.adjust_balance else expected_qty,
                "primary_uid": ctx.user_id,
                "witness_uid": witness.id if witness else None,
                "scid": UUID(str(row[5])) if row[5] else None,
                "notes": note,
                "now": now,
            },
        )

        await db.execute(
            text(
                """
                UPDATE core_emar.controlled_discrepancies
                SET status = 'resolved',
                    resolution_note = :note,
                    resolved_by = :resolved_by,
                    resolved_at = :now
                WHERE id = :did
                """
            ),
            {"note": note, "resolved_by": ctx.user_id, "now": now, "did": discrepancy_id},
        )

        db.add(
            LedgerEntry(
                event_type="controlled_discrepancy_resolved",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=disc_org_id,
                facility_id=disc_fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.controlled_discrepancies",
                record_id=discrepancy_id,
                operation="UPDATE",
                new_values={
                    "discrepancy_id": str(discrepancy_id),
                    "card_id": str(disc_card_id),
                    "resolution_note": note,
                    "adjust_balance": payload.adjust_balance,
                    "adjusted_balance": float(new_bal) if payload.adjust_balance else None,
                    "witness_user_id": str(witness.id) if witness else None,
                },
            )
        )
        await db.commit()

    return ControlledDiscrepancyRead(
        id=discrepancy_id,
        org_id=disc_org_id,
        facility_id=disc_fac_id,
        cart_id=disc_cart_id,
        card_id=disc_card_id,
        shift_count_id=UUID(str(row[5])) if row[5] else None,
        expected_qty=float(expected_qty),
        counted_qty=float(counted_qty),
        variance=float(row[8]),
        status="resolved",
        reported_by=UUID(str(row[10])),
        witness_user_id=UUID(str(row[11])) if row[11] else None,
        resolution_note=note,
        resolved_by=ctx.user_id,
        resolved_at=now,
        created_at=row[12],
    )


@router.get("/cards/{card_id}/ledger", response_model=List[ControlledLedgerEntryRead])
async def get_controlled_card_ledger(
    card_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Chronological append-only running count ledger for a controlled substance card."""
    _require_clinical_vault_access(ctx)
    res = await db.execute(
        text(
            """
            SELECT
                l.id, l.card_id, l.cart_id, l.event_type,
                l.previous_balance, l.delta, l.new_balance,
                l.primary_user_id, u1.full_name AS primary_user_name,
                l.witness_user_id, u2.full_name AS witness_user_name,
                l.shift_count_id, l.mar_administration_id, l.notes, l.created_at
            FROM core_emar.controlled_count_ledger l
            LEFT JOIN core_auth.users u1 ON u1.id = l.primary_user_id
            LEFT JOIN core_auth.users u2 ON u2.id = l.witness_user_id
            WHERE l.card_id = :cid
            ORDER BY l.created_at DESC
            """
        ),
        {"cid": card_id},
    )
    items: List[ControlledLedgerEntryRead] = []
    for row in res.all():
        items.append(
            ControlledLedgerEntryRead(
                id=UUID(str(row[0])),
                card_id=UUID(str(row[1])),
                cart_id=UUID(str(row[2])),
                event_type=row[3],
                previous_balance=float(row[4]),
                delta=float(row[5]),
                new_balance=float(row[6]),
                primary_user_id=UUID(str(row[7])),
                primary_user_name=row[8],
                witness_user_id=UUID(str(row[9])) if row[9] else None,
                witness_user_name=row[10],
                shift_count_id=UUID(str(row[11])) if row[11] else None,
                mar_administration_id=UUID(str(row[12])) if row[12] else None,
                notes=row[13],
                created_at=row[14],
            )
        )
    return items


# ---------------------------------------------------------------------------
# Named Facility E-Kits Endpoints (Migration 040)
# ---------------------------------------------------------------------------

VALID_EKIT_TYPES = {"controlled", "non_controlled", "mixed"}


@router.get("/ekits", response_model=List[FacilityEkitRead])
async def list_facility_ekits(
    facility_id: Optional[UUID] = Query(default=None),
    include_inactive: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List named Emergency Medication Kits (E-Kits) for the active facility (FAC ID)."""
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, facility_id)
    await _require_ekits_enabled(db, fac_id)

    active_clause = "" if include_inactive else "AND ek.is_active = TRUE"
    res = await db.execute(
        text(
            f"""
            SELECT
                ek.id, ek.org_id, ek.facility_id,
                ek.station_id, st.name AS station_name,
                ek.cart_id, mc.name AS cart_name,
                ek.name, ek.kit_type, ek.pharmacy_name,
                ek.current_seal_number, ek.last_seal_changed_at, ek.last_seal_changed_by,
                (
                    SELECT COUNT(*)
                    FROM core_emar.controlled_inventory_cards c
                    WHERE c.ekit_id = ek.id AND c.status = 'active'
                ) AS active_card_count,
                ek.is_active, ek.created_at, ek.updated_at
            FROM core_emar.facility_ekits ek
            LEFT JOIN core_org.nursing_stations st ON st.id = ek.station_id
            LEFT JOIN core_org.med_carts mc ON mc.id = ek.cart_id
            WHERE ek.facility_id = :fac_id {active_clause}
            ORDER BY ek.is_active DESC, ek.name ASC
            """
        ),
        {"fac_id": fac_id},
    )
    items: List[FacilityEkitRead] = []
    for row in res.all():
        items.append(
            FacilityEkitRead(
                id=UUID(str(row[0])),
                org_id=UUID(str(row[1])),
                facility_id=UUID(str(row[2])),
                station_id=UUID(str(row[3])) if row[3] else None,
                station_name=row[4],
                cart_id=UUID(str(row[5])) if row[5] else None,
                cart_name=row[6],
                name=row[7],
                kit_type=row[8],
                pharmacy_name=row[9],
                current_seal_number=row[10],
                last_seal_changed_at=row[11],
                last_seal_changed_by=UUID(str(row[12])) if row[12] else None,
                active_card_count=int(row[13] or 0),
                is_active=bool(row[14]),
                created_at=row[15],
                updated_at=row[16],
            )
        )
    return items


@router.post("/ekits", response_model=FacilityEkitRead, status_code=status.HTTP_201_CREATED)
async def create_facility_ekit(
    payload: FacilityEkitCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a named E-Kit assigned to Central Med Room (station_id=None) or a specific Floor/Station."""
    _require_discrepancy_resolver(ctx)
    fac_id = _resolve_facility_id(ctx, payload.facility_id)
    await _require_ekits_enabled(db, fac_id)

    kit_type = payload.kit_type.strip().lower()
    if kit_type not in VALID_EKIT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid kit_type '{kit_type}'. Must be controlled, non_controlled, or mixed.",
        )

    now = datetime.now(timezone.utc)
    ekit_id = uuid4()
    seal = (payload.current_seal_number or "").strip() or None

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                INSERT INTO core_emar.facility_ekits (
                    id, org_id, facility_id, station_id, cart_id,
                    name, kit_type, pharmacy_name,
                    current_seal_number, last_seal_changed_at, last_seal_changed_by,
                    is_active, created_at, updated_at
                )
                VALUES (
                    :id, :org_id, :fac_id, :station_id, :cart_id,
                    :name, :kit_type, :pharmacy_name,
                    :seal, :seal_at, :seal_by,
                    TRUE, :now, :now
                )
                """
            ),
            {
                "id": ekit_id,
                "org_id": ctx.org_id,
                "fac_id": fac_id,
                "station_id": payload.station_id,
                "cart_id": payload.cart_id,
                "name": payload.name.strip(),
                "kit_type": kit_type,
                "pharmacy_name": (payload.pharmacy_name or "").strip() or None,
                "seal": seal,
                "seal_at": now if seal else None,
                "seal_by": ctx.user_id if seal else None,
                "now": now,
            },
        )
        db.add(
            LedgerEntry(
                event_type="facility_ekit_created",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=ctx.org_id,
                facility_id=fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.facility_ekits",
                record_id=ekit_id,
                operation="INSERT",
                new_values={
                    "ekit_id": str(ekit_id),
                    "name": payload.name.strip(),
                    "station_id": str(payload.station_id) if payload.station_id else None,
                    "kit_type": kit_type,
                    "current_seal_number": seal,
                },
            )
        )
        await db.commit()

    return FacilityEkitRead(
        id=ekit_id,
        org_id=ctx.org_id,
        facility_id=fac_id,
        station_id=payload.station_id,
        cart_id=payload.cart_id,
        name=payload.name.strip(),
        kit_type=kit_type,
        pharmacy_name=(payload.pharmacy_name or "").strip() or None,
        current_seal_number=seal,
        last_seal_changed_at=now if seal else None,
        last_seal_changed_by=ctx.user_id if seal else None,
        active_card_count=0,
        is_active=True,
        created_at=now,
        updated_at=now,
    )


@router.patch("/ekits/{ekit_id}", response_model=FacilityEkitRead)
async def update_facility_ekit(
    ekit_id: UUID,
    payload: FacilityEkitUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Rename, reassign floor/station, update pharmacy/seal, or deactivate a named E-Kit."""
    _require_discrepancy_resolver(ctx)

    row_res = await db.execute(
        text(
            """
            SELECT id, org_id, facility_id, station_id, cart_id,
                   name, kit_type, pharmacy_name,
                   current_seal_number, last_seal_changed_at, last_seal_changed_by,
                   is_active, created_at
            FROM core_emar.facility_ekits
            WHERE id = :eid
            """
        ),
        {"eid": ekit_id},
    )
    row = row_res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="E-Kit not found")

    fac_id = UUID(str(row[2]))
    org_id = UUID(str(row[1]))
    await _require_ekits_enabled(db, fac_id)

    new_station_id = None if payload.clear_station else (payload.station_id if payload.station_id is not None else (UUID(str(row[3])) if row[3] else None))
    new_cart_id = payload.cart_id if payload.cart_id is not None else (UUID(str(row[4])) if row[4] else None)
    new_name = payload.name.strip() if payload.name is not None else str(row[5])
    new_kit_type = payload.kit_type.strip().lower() if payload.kit_type is not None else str(row[6])
    if new_kit_type not in VALID_EKIT_TYPES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid kit_type '{new_kit_type}'.")
    new_pharmacy = (payload.pharmacy_name.strip() or None) if payload.pharmacy_name is not None else row[7]
    new_seal = (payload.current_seal_number.strip() or None) if payload.current_seal_number is not None else row[8]
    new_active = payload.is_active if payload.is_active is not None else bool(row[11])
    now = datetime.now(timezone.utc)
    seal_changed = payload.current_seal_number is not None and new_seal != row[8]

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_emar.facility_ekits
                SET station_id = :station_id,
                    cart_id = :cart_id,
                    name = :name,
                    kit_type = :kit_type,
                    pharmacy_name = :pharmacy_name,
                    current_seal_number = :seal,
                    last_seal_changed_at = :seal_at,
                    last_seal_changed_by = :seal_by,
                    is_active = :is_active,
                    updated_at = :now
                WHERE id = :eid
                """
            ),
            {
                "station_id": new_station_id,
                "cart_id": new_cart_id,
                "name": new_name,
                "kit_type": new_kit_type,
                "pharmacy_name": new_pharmacy,
                "seal": new_seal,
                "seal_at": now if seal_changed else row[9],
                "seal_by": ctx.user_id if seal_changed else row[10],
                "is_active": new_active,
                "now": now,
                "eid": ekit_id,
            },
        )
        db.add(
            LedgerEntry(
                event_type="facility_ekit_updated",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=org_id,
                facility_id=fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.facility_ekits",
                record_id=ekit_id,
                operation="UPDATE",
                new_values={
                    "ekit_id": str(ekit_id),
                    "old_name": row[5],
                    "new_name": new_name,
                    "station_id": str(new_station_id) if new_station_id else None,
                    "current_seal_number": new_seal,
                    "is_active": new_active,
                },
            )
        )
        await db.commit()

    return FacilityEkitRead(
        id=ekit_id,
        org_id=org_id,
        facility_id=fac_id,
        station_id=new_station_id,
        cart_id=new_cart_id,
        name=new_name,
        kit_type=new_kit_type,
        pharmacy_name=new_pharmacy,
        current_seal_number=new_seal,
        last_seal_changed_at=now if seal_changed else row[9],
        last_seal_changed_by=ctx.user_id if seal_changed else (UUID(str(row[10])) if row[10] else None),
        is_active=new_active,
        created_at=row[12],
        updated_at=now,
    )


@router.post("/ekits/{ekit_id}/replace-seal", response_model=FacilityEkitRead)
async def replace_ekit_seal(
    ekit_id: UUID,
    payload: ReplaceEkitSealRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Record a tamper-evident breakaway seal swap on an E-Kit and stamp `ekit_seal_replaced` to core_audit.ledger."""
    _require_clinical_vault_access(ctx)

    row_res = await db.execute(
        text(
            """
            SELECT id, org_id, facility_id, station_id, cart_id,
                   name, kit_type, pharmacy_name,
                   current_seal_number, is_active, created_at
            FROM core_emar.facility_ekits
            WHERE id = :eid
            """
        ),
        {"eid": ekit_id},
    )
    row = row_res.first()
    if not row or not bool(row[9]):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active E-Kit not found")

    fac_id = UUID(str(row[2]))
    org_id = UUID(str(row[1]))
    await _require_ekits_enabled(db, fac_id)

    witness: Optional[User] = None
    if payload.witness_pin or payload.witness_user_id or payload.witness_email:
        witness = await _verify_witness_shift_pin(
            db,
            ctx,
            witness_user_id=payload.witness_user_id,
            witness_email=payload.witness_email,
            witness_pin=payload.witness_pin,
        )

    old_seal = row[8]
    new_seal = payload.new_seal_number.strip()
    now = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_emar.facility_ekits
                SET current_seal_number = :new_seal,
                    last_seal_changed_at = :now,
                    last_seal_changed_by = :uid,
                    updated_at = :now
                WHERE id = :eid
                """
            ),
            {"new_seal": new_seal, "now": now, "uid": ctx.user_id, "eid": ekit_id},
        )
        db.add(
            LedgerEntry(
                event_type="ekit_seal_replaced",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=org_id,
                facility_id=fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.facility_ekits",
                record_id=ekit_id,
                operation="UPDATE",
                new_values={
                    "ekit_id": str(ekit_id),
                    "ekit_name": row[5],
                    "old_seal_number": old_seal,
                    "new_seal_number": new_seal,
                    "reason": (payload.reason or "").strip() or None,
                    "witness_user_id": str(witness.id) if witness else None,
                },
            )
        )
        await db.commit()

    return FacilityEkitRead(
        id=ekit_id,
        org_id=org_id,
        facility_id=fac_id,
        station_id=UUID(str(row[3])) if row[3] else None,
        cart_id=UUID(str(row[4])) if row[4] else None,
        name=row[5],
        kit_type=row[6],
        pharmacy_name=row[7],
        current_seal_number=new_seal,
        last_seal_changed_at=now,
        last_seal_changed_by=ctx.user_id,
        is_active=True,
        created_at=row[10],
        updated_at=now,
    )


@router.post("/ekits/{ekit_id}/pull-dose", response_model=PullEkitDoseResponse)
async def pull_ekit_dose(
    ekit_id: UUID,
    payload: PullEkitDoseRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Pull an emergency dose from a named E-Kit for a resident, updating balance, seal #, and audit logs."""
    _require_clinical_vault_access(ctx)

    ek_res = await db.execute(
        text(
            """
            SELECT id, org_id, facility_id, cart_id, name, kit_type, current_seal_number, is_active
            FROM core_emar.facility_ekits
            WHERE id = :eid
            """
        ),
        {"eid": ekit_id},
    )
    ek_row = ek_res.first()
    if not ek_row or not bool(ek_row[7]):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active E-Kit not found")

    org_id = UUID(str(ek_row[1]))
    fac_id = UUID(str(ek_row[2]))
    ekit_cart_id = UUID(str(ek_row[3])) if ek_row[3] else None
    ekit_name = str(ek_row[4])
    ekit_type = str(ek_row[5] or "controlled").lower()
    old_seal = ek_row[6]

    await _require_ekits_enabled(db, fac_id)

    card_res = await db.execute(
        text(
            """
            SELECT id, cart_id, ekit_id, medication_name, dea_schedule, current_balance, initial_quantity, status
            FROM core_emar.controlled_inventory_cards
            WHERE id = :cid
            """
        ),
        {"cid": payload.card_id},
    )
    c_row = card_res.first()
    if not c_row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Controlled card not found")
    if str(c_row[2] or "") != str(ekit_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Selected inventory card does not belong to this E-Kit.",
        )
    if str(c_row[7]) != "active":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot pull from card with status '{c_row[7]}'.",
        )

    dea_schedule = str(c_row[4] or "").upper()
    is_controlled = ekit_type in ("controlled", "mixed") or dea_schedule in VALID_DEA_SCHEDULES
    witness: Optional[User] = None
    if is_controlled:
        witness = await _verify_witness_shift_pin(
            db,
            ctx,
            witness_user_id=payload.witness_user_id,
            witness_email=payload.witness_email,
            witness_pin=payload.witness_pin or "",
        )
    elif payload.witness_pin or payload.witness_user_id or payload.witness_email:
        witness = await _verify_witness_shift_pin(
            db,
            ctx,
            witness_user_id=payload.witness_user_id,
            witness_email=payload.witness_email,
            witness_pin=payload.witness_pin or "",
        )

    prev_bal = Decimal(str(c_row[5]))
    init_qty = Decimal(str(c_row[6] or prev_bal))
    qty = Decimal(str(round(payload.quantity, 2)))
    if qty > prev_bal:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot pull {float(qty)} from balance {float(prev_bal)} (would result in negative balance).",
        )

    new_bal = prev_bal - qty
    new_status = "depleted" if new_bal == Decimal("0") else "active"
    needs_restock = new_bal < init_qty
    new_seal = payload.new_seal_number.strip()
    now = datetime.now(timezone.utc)
    resolved_cart_id = UUID(str(c_row[1])) if c_row[1] else ekit_cart_id

    note_parts = [
        f"E-Kit emergency pull from {ekit_name} for resident {payload.resident_id}",
        f"Seal {old_seal or 'none'} -> {new_seal}",
    ]
    if needs_restock:
        note_parts.append("Pharmacy restock needed")
    if (payload.notes or "").strip():
        note_parts.append((payload.notes or "").strip())
    combined_note = " · ".join(note_parts)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(fac_id),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text(
                """
                UPDATE core_emar.controlled_inventory_cards
                SET current_balance = :new_bal,
                    status = :new_status,
                    updated_at = :now
                WHERE id = :cid
                """
            ),
            {"new_bal": new_bal, "new_status": new_status, "now": now, "cid": payload.card_id},
        )
        await db.execute(
            text(
                """
                UPDATE core_emar.facility_ekits
                SET current_seal_number = :new_seal,
                    last_seal_changed_at = :now,
                    last_seal_changed_by = :uid,
                    updated_at = :now
                WHERE id = :eid
                """
            ),
            {"new_seal": new_seal, "now": now, "uid": ctx.user_id, "eid": ekit_id},
        )

        if resolved_cart_id is not None:
            await db.execute(
                text(
                    """
                    INSERT INTO core_emar.controlled_count_ledger (
                        id, org_id, facility_id, cart_id, card_id, event_type,
                        previous_balance, delta, new_balance,
                        primary_user_id, witness_user_id, mar_administration_id,
                        notes, created_at
                    )
                    VALUES (
                        :lid, :org_id, :fac_id, :cart_id, :card_id, 'administered',
                        :prev_bal, :delta, :new_bal,
                        :primary_uid, :witness_uid, :mar_admin_id,
                        :notes, :now
                    )
                    """
                ),
                {
                    "lid": uuid4(),
                    "org_id": org_id,
                    "fac_id": fac_id,
                    "cart_id": resolved_cart_id,
                    "card_id": payload.card_id,
                    "prev_bal": prev_bal,
                    "delta": -qty,
                    "new_bal": new_bal,
                    "primary_uid": ctx.user_id,
                    "witness_uid": witness.id if witness else None,
                    "mar_admin_id": payload.mar_administration_id,
                    "notes": combined_note,
                    "now": now,
                },
            )

        db.add(
            LedgerEntry(
                event_type="ekit_dose_pulled",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=org_id,
                facility_id=fac_id,
                source_channel=ctx.source_channel,
                table_name="core_emar.facility_ekits",
                record_id=ekit_id,
                operation="UPDATE",
                new_values={
                    "ekit_id": str(ekit_id),
                    "ekit_name": ekit_name,
                    "card_id": str(payload.card_id),
                    "medication_name": str(c_row[3]),
                    "resident_id": str(payload.resident_id),
                    "quantity_pulled": float(qty),
                    "previous_balance": float(prev_bal),
                    "new_balance": float(new_bal),
                    "old_seal_number": old_seal,
                    "new_seal_number": new_seal,
                    "needs_restock": needs_restock,
                    "witness_user_id": str(witness.id) if witness else None,
                    "notes": (payload.notes or "").strip() or None,
                },
            )
        )
        await db.commit()

    return PullEkitDoseResponse(
        ekit_id=ekit_id,
        card_id=payload.card_id,
        resident_id=payload.resident_id,
        quantity_pulled=float(qty),
        previous_balance=float(prev_bal),
        new_balance=float(new_bal),
        card_status=new_status,
        old_seal_number=old_seal,
        new_seal_number=new_seal,
        needs_restock=needs_restock,
        witness_user_id=witness.id if witness else None,
        pulled_at=now,
    )


@router.get("/ekits/{ekit_id}/log", response_model=List[EkitLogEntryRead])
async def get_ekit_activity_log(
    ekit_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Chronological E-Kit Activity & Seal Log (pulls + seal replacements) for a named E-Kit."""
    _require_clinical_vault_access(ctx)
    ek_res = await db.execute(
        text("SELECT facility_id FROM core_emar.facility_ekits WHERE id = :eid"),
        {"eid": ekit_id},
    )
    ek_row = ek_res.first()
    if not ek_row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="E-Kit not found")
    if ek_row[0] is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="E-Kit is not assigned to a facility",
        )
    fac_id = UUID(str(ek_row[0]))
    await _require_ekits_enabled(db, fac_id)

    res = await db.execute(
        text(
            """
            SELECT
                al.id,
                al.event_type,
                al.actor_id,
                u1.full_name AS actor_name,
                al.new_values,
                al.created_at
            FROM core_audit.ledger al
            LEFT JOIN core_auth.users u1 ON u1.id = al.actor_id
            WHERE al.table_name = 'core_emar.facility_ekits'
              AND al.record_id = :eid
              AND al.event_type IN ('ekit_dose_pulled', 'ekit_seal_replaced')
            ORDER BY al.created_at DESC
            LIMIT 100
            """
        ),
        {"eid": ekit_id},
    )
    rows = res.all()

    user_ids: set[str] = set()
    resident_ids: set[str] = set()
    for r in rows:
        nv = r[4] if isinstance(r[4], dict) else {}
        if nv.get("witness_user_id"):
            user_ids.add(str(nv["witness_user_id"]))
        if nv.get("resident_id"):
            resident_ids.add(str(nv["resident_id"]))

    user_map: dict[str, str] = {}
    if user_ids:
        try:
            u_res = await db.execute(
                text("SELECT id, full_name FROM core_auth.users WHERE id = ANY(CAST(:ids AS uuid[]))"),
                {"ids": list(user_ids)},
            )
            for ur in u_res.all():
                user_map[str(ur[0])] = str(ur[1])
        except Exception:
            pass

    res_map: dict[str, str] = {}
    if resident_ids:
        try:
            r_res = await db.execute(
                text("SELECT id, first_name, last_name FROM core_census.residents WHERE id = ANY(CAST(:ids AS uuid[]))"),
                {"ids": list(resident_ids)},
            )
            for rr in r_res.all():
                res_map[str(rr[0])] = f"{rr[1] or ''} {rr[2] or ''}".strip()
        except Exception:
            pass

    entries: List[EkitLogEntryRead] = []
    for r in rows:
        nv = r[4] if isinstance(r[4], dict) else {}
        wit_id = str(nv["witness_user_id"]) if nv.get("witness_user_id") else None
        res_id = str(nv["resident_id"]) if nv.get("resident_id") else None
        card_id_str = str(nv["card_id"]) if nv.get("card_id") else None
        entries.append(
            EkitLogEntryRead(
                id=UUID(str(r[0])),
                ekit_id=ekit_id,
                event_type=str(r[1]),
                actor_id=UUID(str(r[2])) if r[2] else None,
                actor_name=str(r[3]) if r[3] else None,
                witness_user_id=UUID(wit_id) if wit_id else None,
                witness_name=user_map.get(wit_id) if wit_id else None,
                card_id=UUID(card_id_str) if card_id_str else None,
                medication_name=nv.get("medication_name"),
                resident_id=UUID(res_id) if res_id else None,
                resident_name=res_map.get(res_id) if res_id else None,
                quantity_pulled=float(nv["quantity_pulled"]) if nv.get("quantity_pulled") is not None else None,
                new_balance=float(nv["new_balance"]) if nv.get("new_balance") is not None else None,
                old_seal_number=nv.get("old_seal_number"),
                new_seal_number=nv.get("new_seal_number"),
                needs_restock=bool(nv.get("needs_restock", False)),
                notes=nv.get("notes") or nv.get("reason"),
                created_at=r[5],
            )
        )
    return entries


# ---------------------------------------------------------------------------
# Intelligent Shift-Change Readiness (Today Hub & Cart Check-Out Interlock)
# ---------------------------------------------------------------------------


@router.get("/shift-readiness", response_model=ShiftReadinessRead)
async def get_shift_readiness(
    facility_id: Optional[UUID] = Query(default=None),
    now_override: Optional[datetime] = Query(default=None, include_in_schema=False),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Compute whether the signed-in clinician should be prompted to run a shift-change narcotic count."""
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, facility_id)
    enable_vault, enable_ekits = await _get_facility_vault_flags(db, fac_id)

    if not enable_vault:
        return ShiftReadinessRead(enabled=False, enable_ekits=enable_ekits)

    now = now_override or datetime.now(timezone.utc)

    # 1. Find the clinician's currently checked-out cart in this facility
    cart_res = await db.execute(
        text(
            """
            SELECT id, name, assigned_shift_at
            FROM core_org.med_carts
            WHERE facility_id = :fac_id
              AND assigned_nurse_user_id = :uid
              AND is_active = TRUE
            ORDER BY assigned_shift_at DESC NULLS LAST
            LIMIT 1
            """
        ),
        {"fac_id": fac_id, "uid": ctx.user_id},
    )
    cart_row = cart_res.first()
    if not cart_row:
        return ShiftReadinessRead(enabled=True, enable_ekits=enable_ekits)

    cart_id = UUID(str(cart_row[0]))
    cart_name = str(cart_row[1])
    assigned_shift_at = cart_row[2] or (now - timedelta(hours=8))

    # 2. Count active controlled cards on this cart
    card_count_res = await db.execute(
        text(
            """
            SELECT COUNT(*)
            FROM core_emar.controlled_inventory_cards
            WHERE facility_id = :fac_id
              AND cart_id = :cart_id
              AND status = 'active'
            """
        ),
        {"fac_id": fac_id, "cart_id": cart_id},
    )
    active_card_count = int(card_count_res.scalar() or 0)

    # 3. Check if a shift count was already completed on this cart during the current shift
    sc_res = await db.execute(
        text(
            """
            SELECT COUNT(*)
            FROM core_emar.controlled_shift_counts
            WHERE facility_id = :fac_id
              AND cart_id = :cart_id
              AND completed_at >= :since_ts
            """
        ),
        {"fac_id": fac_id, "cart_id": cart_id, "since_ts": assigned_shift_at},
    )
    completed_this_shift = int(sc_res.scalar() or 0) > 0

    # 4. Resolve active shift template in the facility's stored IANA timezone
    fac_tz_name = "America/Denver"
    try:
        tz_res = await db.execute(
            text("SELECT timezone FROM core_org.facilities WHERE id = :fac_id"),
            {"fac_id": fac_id},
        )
        tz_val = tz_res.scalar()
        if tz_val:
            fac_tz_name = str(tz_val).strip()
    except Exception:
        fac_tz_name = "America/Denver"
    try:
        fac_tz = ZoneInfo(fac_tz_name)
    except (ZoneInfoNotFoundError, Exception):
        fac_tz = timezone.utc

    now_local = now.astimezone(fac_tz)
    shift_label = "Current Shift"
    shift_ends_at: Optional[datetime] = None
    minutes_until_end: Optional[int] = None
    try:
        st_res = await db.execute(
            text(
                """
                SELECT name, start_time, end_time, crosses_midnight
                FROM core_org.shift_templates
                WHERE org_id = :org_id
                  AND (facility_id = :fac_id OR facility_id IS NULL)
                  AND is_active = TRUE
                ORDER BY CASE WHEN facility_id = :fac_id THEN 0 ELSE 1 END, display_order ASC
                """
            ),
            {"org_id": ctx.org_id, "fac_id": fac_id},
        )
        templates = st_res.all()
        now_t = now_local.time()
        for t_row in templates:
            t_name, t_start, t_end, crosses = t_row[0], t_row[1], t_row[2], bool(t_row[3])
            in_shift = (now_t >= t_start or now_t < t_end) if crosses else (t_start <= now_t < t_end)
            if in_shift:
                shift_label = str(t_name)
                end_dt_local = datetime.combine(now_local.date(), t_end, tzinfo=fac_tz)
                if crosses and now_t >= t_start:
                    end_dt_local += timedelta(days=1)
                shift_ends_at = end_dt_local.astimezone(timezone.utc)
                minutes_until_end = int((end_dt_local - now_local).total_seconds() // 60)
                break
    except Exception:
        pass

    # 5. Count remaining due scheduled meds on this cart for the current shift window
    remaining_meds = 0
    try:
        rem_res = await db.execute(
            text(
                """
                SELECT COUNT(*)
                FROM core_emar.medication_orders mo
                JOIN core_census.residents r ON r.id = mo.resident_id
                WHERE mo.facility_id = :fac_id
                  AND r.med_cart_id = :cart_id
                  AND mo.status = 'active'
                  AND COALESCE(mo.is_prn, FALSE) = FALSE
                  AND NOT EXISTS (
                      SELECT 1
                      FROM core_emar.med_administrations ma
                      WHERE ma.order_id = mo.id
                        AND ma.administered_at >= :since_ts
                        AND ma.status IN ('given', 'held', 'refused')
                  )
                """
            ),
            {"fac_id": fac_id, "cart_id": cart_id, "since_ts": assigned_shift_at},
        )
        remaining_meds = int(rem_res.scalar() or 0)
    except Exception:
        remaining_meds = 0

    should_prompt = False
    prompt_reason: Optional[str] = None
    if enable_vault and active_card_count >= 1 and not completed_this_shift:
        if minutes_until_end is not None and minutes_until_end <= 0:
            should_prompt = True
            prompt_reason = "shift_overdue"
        elif minutes_until_end is not None and minutes_until_end <= 45:
            should_prompt = True
            prompt_reason = "shift_ending_soon"
        elif remaining_meds == 0:
            should_prompt = True
            prompt_reason = "med_pass_complete"

    return ShiftReadinessRead(
        enabled=True,
        enable_ekits=enable_ekits,
        checked_out_cart_id=cart_id,
        checked_out_cart_name=cart_name,
        active_controlled_card_count=active_card_count,
        shift_label=shift_label,
        shift_ends_at=shift_ends_at,
        minutes_until_shift_end=minutes_until_end,
        remaining_scheduled_meds_on_cart=remaining_meds,
        shift_count_completed_this_shift=completed_this_shift,
        should_prompt_shift_count=should_prompt,
        prompt_reason=prompt_reason,
    )
