export type CareLevel = 'IL' | 'AL' | 'MC' | 'SNF';

export type WorkspaceId =
  | 'today'
  | 'census'
  | 'ehr'
  | 'emar'
  | 'pharmacy'
  | 'property'
  | 'billing'
  | 'admin'
  | 'audit'
  | 'vitals-reports'
  | 'platform'
  | 'crm';

export type EhrSubTab = 'emar' | 'care-plan' | 'assessments' | 'vitals' | 'notes';

export type LockScreenRosterScope =
  | 'all_staff'
  | 'clinical_peers'
  | 'department_only'
  | 'self_only';

export type StaffDepartment =
  | 'executive'
  | 'clinical'
  | 'property'
  | 'billing'
  | 'pharmacy'
  | 'vendor';

export type AuthScreenMode = 'signed-out' | 'locked';

export type FeatureFlags = {
  ENABLE_EHR: boolean;
  ENABLE_EMAR: boolean;
  ENABLE_PHARMACY: boolean;
  ENABLE_PROPERTY: boolean;
  ENABLE_BILLING: boolean;
  ENABLE_TICKETING: boolean;
  ENABLE_TIME_TRACKING: boolean;
  ENABLE_FHIR_API: boolean;
  ENABLE_WEBHOOKS: boolean;
};

export type RolePermissions = {
  workspaces: Record<Exclude<WorkspaceId, 'audit' | 'platform' | 'emar'>, boolean> & {
    audit?: boolean;
    platform?: boolean;
    emar?: boolean;
  };
  ehrTabs: Record<EhrSubTab, boolean>;
  lockScreenRosterScope: LockScreenRosterScope;
  canAdministerMeds: boolean;
  canCosignControlled: boolean;
  canApproveAiStaging: boolean;
  canExportCrossModuleReports: boolean;
  canManageUsers: boolean;
  canManageRoles: boolean;
  canManageCorporatePortfolio?: boolean;
  canViewFinancials: boolean;
  canViewClinicalNarratives: boolean;
};

export interface RoleDefinition {
  id: string;
  name: string;
  shortCode: string;
  isPreset: boolean;
  isLicensedClinician: boolean;
  description: string;
  accentColor: string;
  permissions: RolePermissions;
}

export interface StaffAccount {
  id: string;
  name: string;
  email: string;
  credential: string;
  roleId: string;
  department: StaffDepartment;
  assignedCommunityId: string;
  isCorporateAdmin?: boolean;
  /** Empty array = All Floors / Nursing Stations */
  floorStationIds: string[];
  wingAssignment: string;
  passkeyEnrolled: boolean;
  pinCode: string;
  avatarInitials: string;
  quickPreviewOrder?: number;
  createdBy: string;
  assignedFacilityIds?: string[];
  geoPolicy?: {
    geo_restriction_enabled: boolean;
    geo_enforcement_mode: 'enforce' | 'audit_only';
    geo_allowed_countries: string[];
    geo_allowed_states: string[];
    geo_allowed_cidrs: string[];
    geo_allow_private_lan: boolean;
  };
}

export type StatusChipKind = 'allergy' | 'fall-risk' | 'vitals-hold' | 'prn-timer';

export interface StatusChip {
  kind: StatusChipKind;
  label: string;
  detail: string;
}

export interface ResidentVitals {
  systolic: number;
  diastolic: number;
  heartRate: number;
  spo2: number;
  tempF: number;
  respiratoryRate: number;
  weightLbs: number;
  recordedAt: string;
  recordedBy: string;
  wearableFlag?: {
    source: 'Apple Watch · HealthKit' | 'Pixel Watch · Health Connect';
    alert: string;
    bpmPeak: number;
    timestamp: string;
  };
}

export type MedStatus = 'due-now' | 'upcoming' | 'completed' | 'held';
export type ControlledSchedule = 'C-II' | 'C-III' | 'C-IV' | 'C-V';

export interface MedicationOrder {
  id: string;
  rxcui?: string;
  name: string;
  dosage: string;
  route: string;
  frequency: string;
  scheduledTime: string;
  status: MedStatus;
  isControlled?: boolean;
  controlledSchedule?: ControlledSchedule;
  controlledCount?: number;
  controlledOverride?: {
    id?: string;
    classification: ControlledSchedule | 'Non-Controlled';
    stateCode: string;
    reason: string;
    signedBy: string;
    witnessBy?: string;
    expiresAt?: string | null;
    timestamp: string;
  };
  refillReceipt?: {
    id: string;
    transportLabel: string;
    sentAt: string;
    requestedBy: string;
  };
  isPrn?: boolean;
  prnFollowUpDueMinutes?: number;
  holdRule?: {
    type: 'sbp-min' | 'hr-min';
    threshold: number;
    label: string;
  };
  lastActionNote?: string;
  administeredBy?: string;
  administeredAt?: string;
  cosignedBy?: string;
  inventoryDecremented?: boolean;
  inventoryLotLabel?: string;
  overrideApplied?: boolean;
  wasRefused?: boolean;
}

export interface CarePlanGoal {
  id: string;
  domain: string;
  goal: string;
  interventions: string[];
  status: 'On Track' | 'Needs Review' | 'Acuity Escalated';
  lastReviewed: string;
}

export interface ClinicalAssessment {
  id: string;
  name: string;
  score: string;
  riskTier: 'Low' | 'Moderate' | 'High';
  completedAt: string;
  assessor: string;
  summary: string;
}

export interface ClinicalNoteBlock {
  id: string;
  type: 'soap' | 'handoff' | 'incident' | 'physician' | 'wearable';
  title: string;
  content: string;
  author: string;
  authorRole: string;
  timestamp: string;
  signedHash: string;
}

export interface Resident {
  id: string; // SYNTH-0001 .. SYNTH-0006
  displayName: string;
  building: string;
  wing: string;
  floor: string;
  nursingStation: string;
  floorStationId: string;
  room: string;
  careLevel: CareLevel;
  acuityOverride?: CareLevel;
  age: number;
  codeStatus: 'Full Code' | 'DNR / Comfort' | 'DNR / Limited';
  allergies: string[];
  primaryDiagnosis: string;
  attendingProvider: string;
  monthlyRateUsd: number;
  chips: StatusChip[];
  vitals: ResidentVitals;
  medications: MedicationOrder[];
  carePlan: CarePlanGoal[];
  assessments: ClinicalAssessment[];
  notes: ClinicalNoteBlock[];
}

export interface TriageItem {
  id: string;
  category: 'ai-staging' | 'vitals-hold' | 'kno2-ccd' | 'wearable' | 'billing-acuity';
  severity: 'critical' | 'review' | 'info';
  title: string;
  subtitle: string;
  residentId: string;
  timestamp: string;
  sourceBadge: string;
  linkedStagingId?: string;
  linkedWorkspace: WorkspaceId;
  resolved?: boolean;
}

export interface AiStagingItem {
  id: string;
  intent: 'vision-ocr' | 'fast-extract' | 'deep-reasoning';
  privacyTier: 'Local/Edge · Zero Egress' | 'BAA-Covered Private';
  sourceChannel: string;
  residentId: string;
  title: string;
  receivedAt: string;
  confidence: number;
  status: 'pending_clinical_review' | 'approved_promoted' | 'rejected';
  rawSourceLabel: string;
  rawSourceContent: string;
  structuredKind: 'medication' | 'care-plan' | 'wearable-observation';
  structuredFields: Array<{ label: string; value: string; flag?: string }>;
  promotedMedication?: MedicationOrder;
  promotedNote?: Omit<ClinicalNoteBlock, 'id' | 'timestamp' | 'signedHash'>;
  approvedBy?: string;
  approvedAt?: string;
}

export interface CrossModuleTicket {
  id: string;
  /** UUID of the persisted core_ops.tickets row when sourced from the live API. */
  backendId?: string;
  title: string;
  description: string;
  targetModule: 'property' | 'pharmacy' | 'ehr' | 'billing' | 'platform_support';
  priority: 'Routine' | 'Priority' | 'Urgent';
  status: 'Open' | 'In Progress' | 'Resolved';
  linkedResidentId?: string;
  linkedRoom?: string;
  linkedMedName?: string;
  createdBy: string;
  createdAt: string;
}

export interface BillingRateProposal {
  id: string;
  residentId: string;
  currentLevel: CareLevel;
  proposedLevel: CareLevel;
  currentRateUsd: number;
  proposedRateUsd: number;
  triggerReason: string;
  effectiveDate: string;
  status: 'Pending Review' | 'Approved' | 'Deferred';
  approvedBy?: string;
}

export interface AuditLedgerEntry {
  id: string;
  timestamp: string;
  eventType:
    | 'PHI_READ'
    | 'MED_ADMIN'
    | 'MED_HOLD'
    | 'CONTROLLED_COSIGN'
    | 'CONTROLLED_STATUS_OVERRIDE'
    | 'STATE_RULE_ADOPT'
    | 'PHARMACY_REFILL_REQUEST'
    | 'CORPORATE_TEMPLATE_SYNC'
    | 'MODULE_LICENSE_UPDATE'
    | 'AI_STAGING_APPROVE'
    | 'REPORT_EXPORT'
    | 'ROLE_GRANT'
    | 'TICKET_CREATE'
    | 'BILLING_RATE_UPDATE'
    | 'SESSION_LOCK'
    | 'THEME_UPDATE'
    | 'THEME_DELETE'
    | 'BYOAI_POLICY_UPDATE';
  actorId: string;
  actorRole: string;
  summary: string;
  prevHash: string;
  selfHash: string;
  pqcSigned?: boolean;
}

export interface PausedSession {
  workspace: WorkspaceId;
  selectedResidentId: string;
  activeEhrTab: EhrSubTab;
  pausedAt: string;
  summaryLabel: string;
}

export type AdminSubTab =
  | 'user-settings'
  | 'audit-ledger'
  | 'staff-roles'
  | 'communities-properties'
  | 'shifts-pass-windows'
  | 'stations-carts'
  | 'wings-beds'
  | 'clinical-libraries'
  | 'modules-integrations'
  | 'ai-models'
  | 'agentic-governance'
  | 'regulatory-log'
  | 'security-policies'
  | 'facility-settings'
  | 'roles'
  | 'staff'
  | 'corporate'
  | 'modules'
  | 'appearance'
  | 'byoai';
export type LyricVisualMode = 'wisp' | 'glyph';
export type LyricAmbientState =
  | 'calm'
  | 'insight'
  | 'hold'
  | 'thinking'
  | 'fallback'
  | 'working'
  | 'alert'
  | 'urgent';
export type LyricContextMode =
  | 'idle'
  | 'search'
  | 'pharmacist'
  | 'nurse'
  | 'agent';
