# backend/app/schemas/tickets.py
# Symphony (care-platform) — Persistent operations ticket schemas

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


TicketTargetModule = Literal["property", "pharmacy", "platform_support"]
TicketPriority = Literal["Routine", "Priority", "Urgent"]
TicketStatus = Literal["open", "in_progress", "resolved"]


class TicketCreate(BaseModel):
    org_id: Optional[UUID] = None
    facility_id: Optional[UUID] = None
    target_module: TicketTargetModule = "property"
    title: str = Field(..., min_length=1, max_length=240)
    description: str = Field(default="", max_length=4000)
    priority: TicketPriority = "Priority"
    linked_entity_type: Optional[str] = Field(default=None, max_length=60)
    linked_entity_id: Optional[str] = Field(default=None, max_length=240)


class TicketUpdate(BaseModel):
    status: Optional[TicketStatus] = None
    assigned_to: Optional[UUID] = None
    priority: Optional[TicketPriority] = None
    title: Optional[str] = Field(default=None, min_length=1, max_length=240)
    description: Optional[str] = Field(default=None, max_length=4000)
    # Explicit reopen flag: resolved tickets cannot silently cycle back to open.
    reopen: bool = Field(
        default=False,
        description="Explicitly reopen a resolved ticket when changing status.",
    )


class TicketRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    ticket_code: str
    org_id: UUID
    facility_id: Optional[UUID] = None
    target_module: TicketTargetModule
    title: str
    description: str
    priority: TicketPriority
    status: TicketStatus
    linked_entity_type: Optional[str] = None
    linked_entity_id: Optional[str] = None
    created_by: Optional[UUID] = None
    created_by_name: str = ""
    assigned_to: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime
