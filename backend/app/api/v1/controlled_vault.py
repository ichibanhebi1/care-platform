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

from datetime import date, datetime, timezone
from decimal import Decimal
from typing import List, Optional
from uuid import UUID, uuid4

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
    "director_nursing",
    "don",
    "facility_admin",
    "executive_director",
    "corp_admin",
    "org_admin",
    "super_admin",
    "platform_super_admin",
}


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------


class ControlledCardRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    cart_id: UUID
    cart_name: Optional[str] = None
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
    cart_id: UUID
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
    resolution_note: str = Field(..., min_length=3, max_length=1000)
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
    status_filter: Optional[str] = Query(default=None, alias="status"),
    dea_schedule: Optional[str] = Query(default=None),
    resident_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List controlled substance inventory cards for the active facility (FAC ID)."""
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, facility_id)

    clauses = ["c.facility_id = :fac_id"]
    params: dict = {"fac_id": fac_id}
    if cart_id is not None:
        clauses.append("c.cart_id = :cart_id")
        params["cart_id"] = cart_id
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
                cart_id=UUID(str(row[3])),
                cart_name=row[4],
                resident_id=UUID(str(row[5])) if row[5] else None,
                resident_name=row[6],
                order_id=UUID(str(row[7])) if row[7] else None,
                medication_name=row[8],
                strength=row[9],
                dosage_form=row[10],
                dea_schedule=row[11],
                rx_number=row[12],
                lot_number=row[13],
                expires_on=row[14],
                initial_quantity=float(row[15]),
                current_balance=float(row[16]),
                unit=row[17],
                is_emergency_kit=bool(row[18]),
                status=row[19],
                received_at=row[20],
                received_by=UUID(str(row[21])),
                witnessed_by=UUID(str(row[22])),
                latest_ledger_at=row[23],
            )
        )
    return items


@router.post("/cards/receive", response_model=ControlledCardRead, status_code=status.HTTP_201_CREATED)
async def receive_controlled_card(
    payload: ReceiveControlledCardRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Receive a new controlled substance control card onto a med cart with dual-nurse Shift PIN sign-off."""
    _require_clinical_vault_access(ctx)
    fac_id = _resolve_facility_id(ctx, payload.facility_id)

    sched = payload.dea_schedule.strip().upper()
    if sched not in VALID_DEA_SCHEDULES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid DEA schedule '{sched}'. Must be one of II, III, IV, V.",
        )
    if payload.resident_id is None and not payload.is_emergency_kit:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A resident_id is required unless is_emergency_kit is TRUE.",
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
                    id, org_id, facility_id, cart_id, resident_id, order_id,
                    medication_name, strength, dosage_form, dea_schedule,
                    rx_number, lot_number, expires_on,
                    initial_quantity, current_balance, unit, is_emergency_kit,
                    status, received_at, received_by, witnessed_by, created_at, updated_at
                )
                VALUES (
                    :id, :org_id, :fac_id, :cart_id, :resident_id, :order_id,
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
                "cart_id": payload.cart_id,
                "resident_id": payload.resident_id,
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
                "is_ekit": payload.is_emergency_kit,
                "now": now,
                "received_by": ctx.user_id,
                "witnessed_by": witness.id,
            },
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
                "cart_id": payload.cart_id,
                "card_id": card_id,
                "qty": qty,
                "primary_uid": ctx.user_id,
                "witness_uid": witness.id,
                "notes": (payload.notes or "").strip() or "Controlled card received into cart vault",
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
                    "cart_id": str(payload.cart_id),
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
        cart_id=payload.cart_id,
        resident_id=payload.resident_id,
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
        is_emergency_kit=payload.is_emergency_kit,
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

    note = payload.resolution_note.strip()
    if not note:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A resolution_note is required.",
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
