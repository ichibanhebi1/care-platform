# backend/app/schemas/residents.py
# Symphony (care-platform) - Resident / unit / room-bed read schemas

from datetime import date
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class ResidentRead(BaseModel):
    id: UUID
    mrn: str
    first_name: str
    last_name: str
    preferred_name: str | None = None
    date_of_birth: date
    sex: str | None = None
    primary_language: str
    facility_id: str
    unit_id: str | None = None
    room_bed_id: str | None = None
    is_active: bool
    admission_date: date | None = None

    model_config = ConfigDict(from_attributes=True)


class UnitRead(BaseModel):
    id: UUID
    name: str
    code: str
    unit_type: str
    floor: int | None = None
    capacity: int | None = None

    model_config = ConfigDict(from_attributes=True)


class RoomBedRead(BaseModel):
    id: UUID
    room_number: str
    bed_label: str | None = None
    bed_type: str
    is_occupied: bool
    features: dict

    model_config = ConfigDict(from_attributes=True)
