# backend/app/models/__init__.py
# Symphony (care-platform) - SQLAlchemy 2.0 models (milestone additions)

from .core_audit import LedgerEntry
from .core_ai import RegulatoryUpdate
from .core_auth import User, UserFacilityRole, Session
from .core_iam import RolePreset, CustomRole, UserCustomRole
from .clinical_emar import (
    Medication,
    MedicationOrder,
    Administration,
    VitalSigns,
    ControlledOverride,
    FacilityInventory,
    CycleFillBatch,
    CycleFillItem,
    NarcoticShiftCount,
    NarcoticWasteEvent,
    InboundInterfaceMessage,
    DiversionAlert,
)
from .core_org import Organization, Facility, Building, StateRulebook, SecurityPolicy
from .core_settings import OrgAISettings
from .ops import OpsTicket
from .compliance import RegulatoryChange, RegulatoryAttestation
from .census import Wing, Bed, OccupancyEvent
from .emar import PharmacyResidentLink, InboundPharmacyOrder, EmarMedicationOrder, MedAdministration, MedicationOrderPart, RelatedMedication, VitalDefinition, VitalReading
# Resident is imported directly from backend.app.models.census to avoid
# name collision with mod_org_census.Resident

__all__ = [
    # core_audit additions
    "LedgerEntry",
    # core_ai
    "RegulatoryUpdate",
    # core_auth
    "User",
    "UserFacilityRole",
    "Session",
    # core_iam
    "RolePreset",
    "CustomRole",
    "UserCustomRole",
    # clinical_emar
    "Medication",
    "MedicationOrder",
    "Administration",
    "VitalSigns",
    "ControlledOverride",
    "FacilityInventory",
    "CycleFillBatch",
    "CycleFillItem",
    "NarcoticShiftCount",
    "NarcoticWasteEvent",
    "InboundInterfaceMessage",
    "DiversionAlert",
    # core_org
    "Organization",
    "Facility",
    "Building",
    "StateRulebook",
    "SecurityPolicy",
    # core_ops
    "OpsTicket",
    # core_compliance
    "RegulatoryChange",
    "RegulatoryAttestation",
    # core_census
    "Wing",
    "Bed",
    "OccupancyEvent",
    # core_emar
    "PharmacyResidentLink",
    "InboundPharmacyOrder",
    "EmarMedicationOrder",
    "MedAdministration",
    "MedicationOrderPart",
    "RelatedMedication",
    "VitalDefinition",
    "VitalReading",
]