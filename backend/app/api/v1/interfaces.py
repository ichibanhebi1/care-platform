# backend/app/api/v1/interfaces.py
# Symphony (care-platform) - Inbound HL7 v2.5.1 / NCPDP SCRIPT Pharmacy Interface

import hashlib
import re
from datetime import datetime, date, timezone
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, or_
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import require_any_role, require_clinical_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import User, UserFacilityRole
from backend.app.models.clinical_emar import (
    Medication,
    MedicationOrder,
    InboundInterfaceMessage,
)
from backend.app.models.mod_org_census import Resident
from backend.app.models.core_auth import User as AuthUser
from backend.app.schemas.interfaces import (
    InterfaceMessageCreate,
    InterfaceMessageRead,
    InterfaceParseResult,
    InterfaceMessageDedupResponse,
)

router = APIRouter(prefix="/api/v1/interfaces", tags=["interfaces"])

# Roles permitted to submit inbound pharmacy interface messages
INTERFACE_ROLES = ["super_admin", "org_admin", "facility_admin", "pharmacy_tech", "rph", "platform_super_admin"]

# Roles permitted to read the inbound pharmacy interface feed (GET /messages).
# Clinical floor roles plus admin/platform roles so platform_super_admin (and
# authorized admin/clinical roles) can load Interfaces (HL7 / NCPDP) without a 403.
INTERFACE_FEED_ROLES = [
    "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver", "director_nursing",
    "platform_super_admin", "super_admin", "org_admin", "facility_admin",
]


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


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# HL7 v2.5.1 Parser
# ---------------------------------------------------------------------------

def _parse_hl7(raw: str) -> dict[str, Any]:
    """Parse a minimal HL7 v2.5.1 message into a structured dict.

    Segments handled: MSH, PID, ORC, RXO, RXE.
    Message types: OMP^O09 (pharmacy order), RDE^O11 (pharmacy detail).
    """
    segments = [seg.strip() for seg in raw.split("\n") if seg.strip()]
    parsed: dict[str, Any] = {
        "segments": [],
        "msh": {},
        "pid": {},
        "orc": {},
        "rxo": {},
        "rxe": {},
        "message_type": "",
        "external_message_id": "",
        "sending_pharmacy_name": None,
        "sending_pharmacy_ncpdp_id": None,
    }

    for seg in segments:
        fields = seg.split("|")
        seg_name = fields[0]
        parsed["segments"].append(seg_name)

        if seg_name == "MSH":
            # MSH|^~\&|SendingApp|SendingFac|ReceivingApp|ReceivingFac|DT|Sec|MSG|MSG_ID|P|V|CID
            # fields[0]=MSH, [1]=encoding, [2]=sending_app, [3]=sending_facility,
            # [4]=receiving_app, [5]=receiving_facility, [6]=datetime, [7]=security,
            # [8]=message_type, [9]=message_control_id, [10]=processing_id, [11]=version_id
            parsed["msh"] = {
                "encoding_chars": fields[1] if len(fields) > 1 else "^~\\&",
                "sending_app": fields[2] if len(fields) > 2 else None,
                "sending_facility": fields[3] if len(fields) > 3 else None,
                "receiving_app": fields[4] if len(fields) > 4 else None,
                "receiving_facility": fields[5] if len(fields) > 5 else None,
                "datetime": fields[6] if len(fields) > 6 else None,
                "security": fields[7] if len(fields) > 7 else None,
                "message_type": fields[8] if len(fields) > 8 else None,
                "message_control_id": fields[9] if len(fields) > 9 else None,
                "processing_id": fields[10] if len(fields) > 10 else None,
                "version_id": fields[11] if len(fields) > 11 else None,
            }
            parsed["message_type"] = parsed["msh"].get("message_type", "")
            parsed["external_message_id"] = parsed["msh"].get("message_control_id", "")
            parsed["sending_pharmacy_name"] = parsed["msh"].get("sending_facility")

        elif seg_name == "PID":
            # PID|1|PID|MRN|...|LastName^FirstName|...
            parsed["pid"] = {
                "set_id": fields[1] if len(fields) > 1 else None,
                "patient_id_list": fields[2] if len(fields) > 2 else None,
                "mrn": fields[3] if len(fields) > 3 else None,
                "patient_name": fields[5] if len(fields) > 5 else None,
                "dob": fields[7] if len(fields) > 7 else None,
                "sex": fields[8] if len(fields) > 8 else None,
            }

        elif seg_name == "ORC":
            # ORC|OrderCtrl|PlacerOrderNum|FillerOrderNum|...
            parsed["orc"] = {
                "order_control": fields[1] if len(fields) > 1 else None,
                "placer_order_number": fields[2] if len(fields) > 2 else None,
                "filler_order_number": fields[3] if len(fields) > 3 else None,
                "order_status": fields[5] if len(fields) > 5 else None,
            }

        elif seg_name == "RXO":
            # RXO|1|RowID|...|RequestedGive|...|MedName|Strength|DosageForm|...|Route
            # fields[0]=RXO, [1]=row_id, [5]=requested_give, [7]=medication_name,
            # [9]=dosage_form, [12]=route
            parsed["rxo"] = {
                "row_id": fields[1] if len(fields) > 1 else None,
                "requested_give": fields[5] if len(fields) > 5 else None,
                "medication_name": fields[7] if len(fields) > 7 else None,
                "strength": fields[9] if len(fields) > 9 else None,
                "dosage_form": fields[10] if len(fields) > 10 else None,
                "route": fields[12] if len(fields) > 12 else None,
            }

        elif seg_name == "RXE":
            # RXE|1|DispenseQuantity|...|Refills|...
            parsed["rxe"] = {
                "row_id": fields[1] if len(fields) > 1 else None,
                "dispense_quantity": fields[2] if len(fields) > 2 else None,
                "refills": fields[6] if len(fields) > 6 else None,
            }

    return parsed


def _hl7_to_order_actions(parsed: dict[str, Any]) -> list[dict[str, Any]]:
    """Convert parsed HL7 into order create/update/discontinue actions."""
    actions: list[dict[str, Any]] = []
    orc = parsed.get("orc", {})
    rxo = parsed.get("rxo", {})
    order_control = orc.get("order_control", "NW")

    if order_control in ("NW", "OK", "SC"):
        actions.append({
            "action": "create_or_update",
            "external_order_id": orc.get("placer_order_number") or parsed.get("external_message_id", ""),
            "medication_name": rxo.get("medication_name"),
            "dose": rxo.get("requested_give"),
            "route": rxo.get("route"),
            "frequency": parsed.get("rxe", {}).get("refills"),
        })
    elif order_control in ("CA", "DC"):
        actions.append({
            "action": "discontinue",
            "external_order_id": orc.get("placer_order_number") or parsed.get("external_message_id", ""),
            "reason": "Pharmacy order cancelled/discontinued via HL7",
        })

    return actions


# ---------------------------------------------------------------------------
# NCPDP SCRIPT Parser
# ---------------------------------------------------------------------------

def _parse_ncpdp(raw: str) -> dict[str, Any]:
    """Parse a minimal NCPDP SCRIPT message into a structured dict.

    Message types: NewRx, RxChangeResponse, CancelRx.
    Expects a simplified key=value or XML-ish payload for testability.
    """
    parsed: dict[str, Any] = {
        "segments": [],
        "message_type": "",
        "external_message_id": "",
        "sending_pharmacy_name": None,
        "sending_pharmacy_ncpdp_id": None,
        "patient": {},
        "prescriber": {},
        "medication": {},
        "actions": [],
    }

    # Try NCPDP SCRIPT XML-ish tags first
    mtype = re.search(r"<MessageType>([^<]+)</MessageType>", raw)
    if mtype:
        parsed["message_type"] = mtype.group(1)
        mid = re.search(r"<MessageID>([^<]+)</MessageID>", raw)
        parsed["external_message_id"] = mid.group(1) if mid else ""
        sname = re.search(r"<SenderName>([^<]+)</SenderName>", raw)
        parsed["sending_pharmacy_name"] = sname.group(1) if sname else None
        sncpdp = re.search(r"<SenderNCPdpID>([^<]+)</SenderNCPdpID>", raw)
        parsed["sending_pharmacy_ncpdp_id"] = sncpdp.group(1) if sncpdp else None
        med_name = re.search(r"<MedicationName>([^<]+)</MedicationName>", raw)
        if med_name:
            parsed["medication"]["name"] = med_name.group(1)
        dose = re.search(r"<Dose>([^<]+)</Dose>", raw)
        if dose:
            parsed["medication"]["dose"] = dose.group(1)
        parsed["segments"].append("MESSAGE")
        return parsed

    # Fallback: simplified key=value lines
    for line in raw.split("\n"):
        line = line.strip()
        if "=" in line:
            k, v = line.split("=", 1)
            parsed["segments"].append(k.upper())
            kl = k.lower()
            if kl == "message_type":
                parsed["message_type"] = v
            elif kl == "message_id":
                parsed["external_message_id"] = v
            elif kl == "pharmacy_name":
                parsed["sending_pharmacy_name"] = v
            elif kl == "pharmacy_ncpdp_id":
                parsed["sending_pharmacy_ncpdp_id"] = v
            elif kl == "medication_name":
                parsed["medication"]["name"] = v
            elif kl == "dose":
                parsed["medication"]["dose"] = v
            elif kl == "action":
                parsed["actions"].append(v)

    return parsed


def _ncpdp_to_order_actions(parsed: dict[str, Any]) -> list[dict[str, Any]]:
    """Convert parsed NCPDP into order actions."""
    actions: list[dict[str, Any]] = []
    mtype = parsed.get("message_type", "").upper()
    med = parsed.get("medication", {})

    if mtype == "NEWRX":
        actions.append({
            "action": "create_or_update",
            "external_order_id": parsed.get("external_message_id", ""),
            "medication_name": med.get("name"),
            "dose": med.get("dose"),
        })
    elif mtype == "RXCHG":
        actions.append({
            "action": "update",
            "external_order_id": parsed.get("external_message_id", ""),
            "medication_name": med.get("name"),
            "dose": med.get("dose"),
        })
    elif mtype == "CANRX" or mtype == "CANCELRX":
        actions.append({
            "action": "discontinue",
            "external_order_id": parsed.get("external_message_id", ""),
            "reason": "Prescription cancelled via NCPDP CancelRx",
        })

    return actions


# ---------------------------------------------------------------------------
# Interface endpoints
# ---------------------------------------------------------------------------

@router.post("/hl7", response_model=InterfaceMessageRead)
async def receive_hl7(
    payload: InterfaceMessageCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(INTERFACE_ROLES),
):
    """Receive and parse an inbound HL7 v2.5.1 message (OMP^O09 / RDE^O11).

    Idempotent: replaying the same (facility_id, source_channel, external_message_id)
    returns `duplicate_ignored` without mutating orders.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    raw_payload = payload.raw_payload
    raw_hash = _sha256(raw_payload)
    parsed = _parse_hl7(raw_payload)
    external_message_id = parsed.get("external_message_id") or payload.external_message_id

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel="hl7_interface",
    ):
        # Idempotency check
        existing = await db.execute(
            select(InboundInterfaceMessage).where(
                InboundInterfaceMessage.facility_id == facility_id,
                InboundInterfaceMessage.source_channel == "hl7_interface",
                InboundInterfaceMessage.external_message_id == external_message_id,
            )
        )
        if existing.scalar_one_or_none():
            return InterfaceMessageRead(
                id=uuid4(),
                facility_id=facility_id,
                source_channel="hl7_interface",
                message_type=parsed.get("message_type", ""),
                external_message_id=external_message_id,
                sending_pharmacy_name=parsed.get("sending_pharmacy_name"),
                sending_pharmacy_ncpdp_id=parsed.get("sending_pharmacy_ncpdp_id"),
                raw_payload_hash=raw_hash,
                parsed_summary_jsonb=parsed,
                processing_status="duplicate_ignored",
                error_detail=None,
                created_at=datetime.now(timezone.utc),
            )

        # Apply order actions (pharmacy-driven creates/updates/discontinuations)
        order_actions = _hl7_to_order_actions(parsed)
        for action in order_actions:
            if action["action"] == "create_or_update":
                # Look up resident (placeholder: in production match by MRN from PID)
                resident = await db.execute(
                    select(Resident).where(Resident.facility_id == facility_id).limit(1)
                )
                resident_row = resident.scalar_one_or_none()
                if not resident_row:
                    continue

                med = await db.execute(
                    select(Medication).where(
                        Medication.facility_id == facility_id,
                        Medication.name == action.get("medication_name"),
                        Medication.is_active == True,  # noqa: E712
                    )
                )
                med_row = med.scalar_one_or_none()
                if not med_row:
                    med_row = Medication(
                        id=uuid4(),
                        facility_id=facility_id,
                        name=action.get("medication_name") or "Unmapped Pharmacy Medication",
                        rxcui=None,
                        dea_schedule="Legend",
                        hold_parameters={},
                        is_active=True,
                    )
                    db.add(med_row)
                    await db.flush()

                order = MedicationOrder(
                    id=uuid4(),
                    org_id=UUID(org_id_raw),
                    facility_id=facility_id,
                    resident_id=resident_row.id,
                    medication_id=med_row.id,
                    prescriber_id=UUID(user_id_raw),
                    dose=action.get("dose", "1 tablet"),
                    route=action.get("route", "PO"),
                    frequency=action.get("frequency", "DAILY"),
                    start_date=date.today(),
                    is_active=True,
                )
                db.add(order)

            elif action["action"] == "discontinue":
                # Discontinue matching active orders for this facility
                disc_query = select(MedicationOrder).where(
                    MedicationOrder.facility_id == facility_id,
                    MedicationOrder.is_active == True,  # noqa: E712
                )
                med_name = action.get("medication_name")
                if med_name:
                    disc_query = disc_query.join(Medication).where(
                        Medication.name == med_name,
                        Medication.is_active == True,  # noqa: E712
                    )
                disc_result = await db.execute(disc_query)
                for disc_order in disc_result.scalars().all():
                    disc_order.is_active = False
                    disc_order.end_date = date.today()
                await db.flush()

        # Log the interface message
        msg = InboundInterfaceMessage(
            id=uuid4(),
            facility_id=facility_id,
            source_channel="hl7_interface",
            message_type=parsed.get("message_type", ""),
            external_message_id=external_message_id,
            sending_pharmacy_name=parsed.get("sending_pharmacy_name"),
            sending_pharmacy_ncpdp_id=parsed.get("sending_pharmacy_ncpdp_id"),
            raw_payload_hash=raw_hash,
            parsed_summary_jsonb=parsed,
            processing_status="processed",
            error_detail=None,
            created_at=datetime.now(timezone.utc),
        )
        db.add(msg)
        await db.commit()
        await db.refresh(msg)

        return InterfaceMessageRead(
            id=msg.id,
            facility_id=msg.facility_id,
            source_channel=msg.source_channel,
            message_type=msg.message_type,
            external_message_id=msg.external_message_id,
            sending_pharmacy_name=msg.sending_pharmacy_name,
            sending_pharmacy_ncpdp_id=msg.sending_pharmacy_ncpdp_id,
            raw_payload_hash=msg.raw_payload_hash,
            parsed_summary_jsonb=msg.parsed_summary_jsonb,
            processing_status=msg.processing_status,
            error_detail=msg.error_detail,
            created_at=msg.created_at,
        )


@router.post("/ncpdp", response_model=InterfaceMessageRead)
async def receive_ncpdp(
    payload: InterfaceMessageCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(INTERFACE_ROLES),
):
    """Receive and parse an inbound NCPDP SCRIPT message (NewRx / RxChangeResponse / CancelRx).

    Idempotent: replaying the same (facility_id, source_channel, external_message_id)
    returns `duplicate_ignored` without mutating orders.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    raw_payload = payload.raw_payload
    raw_hash = _sha256(raw_payload)
    parsed = _parse_ncpdp(raw_payload)
    external_message_id = parsed.get("external_message_id") or payload.external_message_id

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel="ncpdp_interface",
    ):
        # Idempotency check
        existing = await db.execute(
            select(InboundInterfaceMessage).where(
                InboundInterfaceMessage.facility_id == facility_id,
                InboundInterfaceMessage.source_channel == "ncpdp_interface",
                InboundInterfaceMessage.external_message_id == external_message_id,
            )
        )
        if existing.scalar_one_or_none():
            return InterfaceMessageRead(
                id=uuid4(),
                facility_id=facility_id,
                source_channel="ncpdp_interface",
                message_type=parsed.get("message_type", ""),
                external_message_id=external_message_id,
                sending_pharmacy_name=parsed.get("sending_pharmacy_name"),
                sending_pharmacy_ncpdp_id=parsed.get("sending_pharmacy_ncpdp_id"),
                raw_payload_hash=raw_hash,
                parsed_summary_jsonb=parsed,
                processing_status="duplicate_ignored",
                error_detail=None,
                created_at=datetime.now(timezone.utc),
            )

        order_actions = _ncpdp_to_order_actions(parsed)
        for action in order_actions:
            if action["action"] in ("create_or_update", "update"):
                resident = await db.execute(
                    select(Resident).where(Resident.facility_id == facility_id).limit(1)
                )
                resident_row = resident.scalar_one_or_none()
                if not resident_row:
                    continue

                med = await db.execute(
                    select(Medication).where(
                        Medication.facility_id == facility_id,
                        Medication.name == action.get("medication_name"),
                        Medication.is_active == True,  # noqa: E712
                    )
                )
                med_row = med.scalar_one_or_none()
                if not med_row:
                    med_row = Medication(
                        id=uuid4(),
                        facility_id=facility_id,
                        name=action.get("medication_name") or "Unmapped Pharmacy Medication",
                        rxcui=None,
                        dea_schedule="Legend",
                        hold_parameters={},
                        is_active=True,
                    )
                    db.add(med_row)
                    await db.flush()

                order = MedicationOrder(
                    id=uuid4(),
                    org_id=UUID(org_id_raw),
                    facility_id=facility_id,
                    resident_id=resident_row.id,
                    medication_id=med_row.id,
                    prescriber_id=UUID(user_id_raw),
                    dose=action.get("dose", "1 tablet"),
                    route="PO",
                    frequency="DAILY",
                    start_date=date.today(),
                    is_active=True,
                )
                db.add(order)

            elif action["action"] == "discontinue":
                disc_query = select(MedicationOrder).where(
                    MedicationOrder.facility_id == facility_id,
                    MedicationOrder.is_active == True,  # noqa: E712
                )
                med_name = action.get("medication_name")
                if med_name:
                    disc_query = disc_query.join(Medication).where(
                        Medication.name == med_name,
                        Medication.is_active == True,  # noqa: E712
                    )
                disc_result = await db.execute(disc_query)
                for disc_order in disc_result.scalars().all():
                    disc_order.is_active = False
                    disc_order.end_date = date.today()
                await db.flush()

        msg = InboundInterfaceMessage(
            id=uuid4(),
            facility_id=facility_id,
            source_channel="ncpdp_interface",
            message_type=parsed.get("message_type", ""),
            external_message_id=external_message_id,
            sending_pharmacy_name=parsed.get("sending_pharmacy_name"),
            sending_pharmacy_ncpdp_id=parsed.get("sending_pharmacy_ncpdp_id"),
            raw_payload_hash=raw_hash,
            parsed_summary_jsonb=parsed,
            processing_status="processed",
            error_detail=None,
            created_at=datetime.now(timezone.utc),
        )
        db.add(msg)
        await db.commit()
        await db.refresh(msg)

        return InterfaceMessageRead(
            id=msg.id,
            facility_id=msg.facility_id,
            source_channel=msg.source_channel,
            message_type=msg.message_type,
            external_message_id=msg.external_message_id,
            sending_pharmacy_name=msg.sending_pharmacy_name,
            sending_pharmacy_ncpdp_id=msg.sending_pharmacy_ncpdp_id,
            raw_payload_hash=msg.raw_payload_hash,
            parsed_summary_jsonb=msg.parsed_summary_jsonb,
            processing_status=msg.processing_status,
            error_detail=msg.error_detail,
            created_at=msg.created_at,
        )


@router.get("/messages", response_model=list[InterfaceMessageRead])
async def list_interface_messages(
    source_channel: str | None = Query(None, description="Filter by 'hl7_interface' | 'ncpdp_interface'"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(INTERFACE_FEED_ROLES),
):
    """List inbound interface messages for the tenant's facility."""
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
        query = select(InboundInterfaceMessage).where(
            InboundInterfaceMessage.facility_id == facility_id
        )
        if source_channel:
            query = query.where(InboundInterfaceMessage.source_channel == source_channel)
        query = query.order_by(InboundInterfaceMessage.created_at.desc())
        result = await db.execute(query)
        return result.scalars().all()
