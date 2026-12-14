# backend/app/schemas/interfaces.py
# Symphony (care-platform) - HL7/NCPDP Pharmacy Interface Schemas

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class InterfaceMessageCreate(BaseModel):
    """Inbound pharmacy interface message submission (HL7 v2.5.1 / NCPDP SCRIPT)."""
    source_channel: str = Field(
        ...,
        description="Source channel: 'hl7_interface' | 'ncpdp_interface'",
    )
    message_type: str = Field(
        ...,
        description="Message type: 'OMP^O09' | 'RDE^O11' | 'NEWRX' | 'RXCHG' | 'CANRX'",
    )
    external_message_id: str = Field(
        ...,
        min_length=1,
        description="HL7 MSH-10 control ID or NCPDP Message ID (used for idempotency)",
    )
    sending_pharmacy_name: str | None = Field(None, description="Sending pharmacy name")
    sending_pharmacy_ncpdp_id: str | None = Field(None, description="Sending pharmacy NCPDP ID")
    raw_payload: str = Field(..., min_length=1, description="Raw HL7/NCPDP message payload")


class InterfaceMessageRead(BaseModel):
    """Inbound interface message read response."""
    id: UUID
    facility_id: UUID
    source_channel: str
    message_type: str
    external_message_id: str
    sending_pharmacy_name: str | None = None
    sending_pharmacy_ncpdp_id: str | None = None
    raw_payload_hash: str
    parsed_summary_jsonb: dict
    processing_status: str
    error_detail: str | None = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class InterfaceParseResult(BaseModel):
    """Result of parsing an inbound pharmacy message."""
    message_type: str
    external_message_id: str
    sending_pharmacy_name: str | None = None
    sending_pharmacy_ncpdp_id: str | None = None
    parsed_summary: dict[str, Any]
    order_actions: list[dict[str, Any]]


class InterfaceMessageDedupResponse(BaseModel):
    """Idempotency response for duplicate interface messages."""
    external_message_id: str
    processing_status: str
    duplicate: bool
    message: str

    model_config = ConfigDict(from_attributes=True)
