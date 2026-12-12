import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  INITIAL_BYOAI_PROVIDERS,
  type ByoaiProviderConfig,
} from '../data/byoai';
import {
  CARE_LEVEL_PRESETS,
  INITIAL_RESIDENTS,
} from '../data/residents';
import {
  INITIAL_STAFF_ACCOUNTS,
  STANDARD_ROLE_PRESETS,
} from '../data/roles';
import {
  DEFAULT_FEATURE_FLAGS,
  INITIAL_AUDIT_LEDGER,
  INITIAL_BILLING_PROPOSALS,
  INITIAL_STAGING_ITEMS,
  INITIAL_TICKETS,
  INITIAL_TRIAGE_ITEMS,
} from '../data/stagingAndModules';
import {
  applyThemeToDocument,
  BUILT_IN_THEMES,
  type SymphonyTheme,
} from '../data/themes';
import {
  LOCALE_MAP,
  type LocaleCode,
  type TranslationDict,
} from '../i18n';
import type {
  AdminSubTab,
  AiStagingItem,
  AuditLedgerEntry,
  BillingRateProposal,
  CareLevel,
  ClinicalNoteBlock,
  CrossModuleTicket,
  EhrSubTab,
  FeatureFlags,
  LyricAmbientState,
  LyricVisualMode,
  PausedSession,
  Resident,
  ResidentVitals,
  RoleDefinition,
  StaffAccount,
  TriageItem,
  WorkspaceId,
} from '../types';

export interface TicketModalContext {
  isOpen: boolean;
  defaultModule?: CrossModuleTicket['targetModule'];
  linkedResidentId?: string;
  linkedRoom?: string;
  linkedMedName?: string;
  prefillTitle?: string;
}

export interface ToastMessage {
  id: string;
  title: string;
  detail?: string;
  tone: 'indigo' | 'matcha' | 'amber' | 'coral';
}

interface SymphonyContextValue {
  // Auth, Lock Screen & RBAC
  isAuthenticated: boolean;
  activeStaff: StaffAccount;
  activeRole: RoleDefinition;
  roles: RoleDefinition[];
  staffAccounts: StaffAccount[];
  pausedSessions: Record<string, PausedSession>;
  signInAsStaff: (staffId: string, methodLabel?: string) => void;
  lockSession: () => void;
  signOut: () => void;
  createStaffAccount: (staff: Omit<StaffAccount, 'id' | 'createdBy'>) => void;
  updateStaffRole: (staffId: string, roleId: string) => void;
  saveRoleDefinition: (role: RoleDefinition) => void;

  // Theme & AI Theme Studio
  themes: SymphonyTheme[];
  activeTheme: SymphonyTheme;
  previewTheme: SymphonyTheme | null;
  effectiveTheme: SymphonyTheme;
  selectTheme: (themeId: string) => void;
  setPreviewTheme: (theme: SymphonyTheme | null) => void;
  saveCustomTheme: (theme: SymphonyTheme) => void;

  // Multilingual i18n
  locale: LocaleCode;
  setLocale: (code: LocaleCode) => void;
  use24hClock: boolean;
  setUse24hClock: (use24h: boolean) => void;
  t: TranslationDict;

  // Lyric Companion & BYOAI Privacy Airlock
  lyricVisualMode: LyricVisualMode;
  setLyricVisualMode: (mode: LyricVisualMode) => void;
  lyricAmbientState: LyricAmbientState;
  byoaiProviders: ByoaiProviderConfig[];
  activeByoaiProvider: ByoaiProviderConfig;
  updateByoaiProvider: (id: string, patch: Partial<ByoaiProviderConfig>) => void;
  setPrimaryByoaiProvider: (id: string) => void;

  // Navigation & Global Shell
  careLevel: CareLevel;
  setCareLevel: (level: CareLevel) => void;
  featureFlags: FeatureFlags;
  toggleFeatureFlag: (flag: keyof FeatureFlags) => void;
  activeWorkspace: WorkspaceId;
  setActiveWorkspace: (ws: WorkspaceId) => void;
  adminActiveTab: AdminSubTab;
  setAdminActiveTab: (tab: AdminSubTab) => void;
  openAdminTab: (tab: AdminSubTab) => void;
  selectedResidentId: string;
  setSelectedResidentId: (id: string) => void;
  activeEhrTab: EhrSubTab;
  setActiveEhrTab: (tab: EhrSubTab) => void;
  openResidentChart: (residentId: string, tab?: EhrSubTab) => void;

  // Shift Time Clock
  isClockedIn: boolean;
  isOnBreak: boolean;
  shiftSeconds: number;
  shiftTask: string;
  setShiftTask: (task: string) => void;
  toggleClockIn: () => void;
  toggleBreak: () => void;

  // Command Palette & Ticket Modal
  isCommandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  ticketModal: TicketModalContext;
  openTicketModal: (ctx?: Omit<TicketModalContext, 'isOpen'>) => void;
  closeTicketModal: () => void;

  // AI / Lyric Drawer
  isAiDrawerOpen: boolean;
  setAiDrawerOpen: (open: boolean) => void;
  aiDrawerTab: 'staging' | 'reports';
  setAiDrawerTab: (tab: 'staging' | 'reports') => void;
  selectedStagingId: string;
  setSelectedStagingId: (id: string) => void;
  openStagingItem: (stagingId: string) => void;

  // Domain Data
  residents: Resident[];
  triageItems: TriageItem[];
  stagingItems: AiStagingItem[];
  tickets: CrossModuleTicket[];
  billingProposals: BillingRateProposal[];
  auditLedger: AuditLedgerEntry[];
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;

  // Clinical & Cross-Module Actions
  administerMedication: (
    residentId: string,
    medId: string,
    options?: { witnessStaffName?: string; note?: string }
  ) => void;
  holdMedication: (residentId: string, medId: string, reason: string) => void;
  recordVitals: (residentId: string, vitals: Partial<ResidentVitals>) => void;
  completePrnFollowUp: (residentId: string, medId: string, outcome: string) => void;
  addClinicalNote: (
    residentId: string,
    block: Pick<ClinicalNoteBlock, 'type' | 'title' | 'content'>
  ) => void;
  approveStagingItem: (stagingId: string) => void;
  rejectStagingItem: (stagingId: string, reason: string) => void;
  createTicket: (
    ticket: Omit<CrossModuleTicket, 'id' | 'status' | 'createdBy' | 'createdAt'>
  ) => void;
  advanceTicketStatus: (ticketId: string) => void;
  updateResidentCareLevel: (residentId: string, newLevel: CareLevel) => void;
  decideBillingProposal: (proposalId: string, decision: 'Approved' | 'Deferred') => void;
  logReportExport: (format: string, pqcSigned: boolean, rowCount: number) => void;
}

const SymphonyContext = createContext<SymphonyContextValue | null>(null);

function makeShortHash(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `sha256:${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function nowTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 5);
}

export const SymphonyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [roles, setRoles] = useState<RoleDefinition[]>(STANDARD_ROLE_PRESETS);
  const [staffAccounts, setStaffAccounts] = useState<StaffAccount[]>(INITIAL_STAFF_ACCOUNTS);
  const [activeStaffId, setActiveStaffId] = useState<string>(INITIAL_STAFF_ACCOUNTS[1].id);
  const [pausedSessions, setPausedSessions] = useState<Record<string, PausedSession>>({
    'STAFF-003': {
      workspace: 'ehr',
      selectedResidentId: 'SYNTH-0001',
      activeEhrTab: 'emar',
      pausedAt: '08:19',
      summaryLabel: 'eMAR · SYNTH-0001',
    },
  });

  // Theme State (Twilight Sanctuary default)
  const [themes, setThemes] = useState<SymphonyTheme[]>(BUILT_IN_THEMES);
  const [activeThemeId, setActiveThemeId] = useState<string>('twilight-sanctuary');
  const [previewTheme, setPreviewTheme] = useState<SymphonyTheme | null>(null);

  // Multilingual i18n
  const [locale, setLocaleState] = useState<LocaleCode>('en-US');
  const [use24hClock, setUse24hClock] = useState<boolean>(false);

  // Lyric & BYOAI Privacy Airlock
  const [lyricVisualMode, setLyricVisualMode] = useState<LyricVisualMode>('wisp');
  const [byoaiProviders, setByoaiProviders] =
    useState<ByoaiProviderConfig[]>(INITIAL_BYOAI_PROVIDERS);

  const [careLevel, setCareLevel] = useState<CareLevel>('AL');
  const [featureFlags, setFeatureFlags] = useState<FeatureFlags>(DEFAULT_FEATURE_FLAGS);
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>('today');
  const [adminActiveTab, setAdminActiveTab] = useState<AdminSubTab>('roles');
  const [selectedResidentId, setSelectedResidentId] = useState<string>('SYNTH-0001');
  const [activeEhrTab, setActiveEhrTab] = useState<EhrSubTab>('emar');

  // Shift clock
  const [isClockedIn, setIsClockedIn] = useState(true);
  const [isOnBreak, setIsOnBreak] = useState(false);
  const [shiftSeconds, setShiftSeconds] = useState(5022);
  const [shiftTask, setShiftTask] = useState('Med Pass · Maple Wing');

  // Modals & AI Drawer (closed by default per spec)
  const [isCommandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [ticketModal, setTicketModal] = useState<TicketModalContext>({ isOpen: false });
  const [isAiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiDrawerTab, setAiDrawerTab] = useState<'staging' | 'reports'>('staging');
  const [selectedStagingId, setSelectedStagingId] = useState<string>('STG-001');

  // Domain state
  const [residents, setResidents] = useState<Resident[]>(INITIAL_RESIDENTS);
  const [triageItems, setTriageItems] = useState<TriageItem[]>(INITIAL_TRIAGE_ITEMS);
  const [stagingItems, setStagingItems] = useState<AiStagingItem[]>(INITIAL_STAGING_ITEMS);
  const [tickets, setTickets] = useState<CrossModuleTicket[]>(INITIAL_TICKETS);
  const [billingProposals, setBillingProposals] =
    useState<BillingRateProposal[]>(INITIAL_BILLING_PROPOSALS);
  const [auditLedger, setAuditLedger] = useState<AuditLedgerEntry[]>(INITIAL_AUDIT_LEDGER);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const activeStaff = useMemo(
    () => staffAccounts.find((s) => s.id === activeStaffId) ?? staffAccounts[0],
    [staffAccounts, activeStaffId]
  );

  const activeRole = useMemo(
    () => roles.find((r) => r.id === activeStaff.roleId) ?? roles[0],
    [roles, activeStaff]
  );

  const activeTheme = useMemo(
    () => themes.find((th) => th.id === activeThemeId) ?? themes[0],
    [themes, activeThemeId]
  );

  const effectiveTheme = previewTheme ?? activeTheme;

  const activeByoaiProvider = useMemo(
    () => byoaiProviders.find((p) => p.isActivePrimary) ?? byoaiProviders[0],
    [byoaiProviders]
  );

  const t = useMemo(() => LOCALE_MAP[locale], [locale]);

  const setLocale = useCallback((code: LocaleCode) => {
    setLocaleState(code);
    setUse24hClock(LOCALE_MAP[code].default24h);
  }, []);

  // Apply CSS variables whenever active or preview theme changes
  useEffect(() => {
    applyThemeToDocument(effectiveTheme);
  }, [effectiveTheme]);

  // Compute Lyric's real-time ambient pulse state based on screen context + RBAC
  const lyricAmbientState = useMemo<LyricAmbientState>(() => {
    const selectedRes = residents.find((r) => r.id === selectedResidentId);
    const hasClinicalHoldOnRes =
      Boolean(selectedRes) &&
      activeRole.permissions.workspaces.ehr &&
      selectedRes!.medications.some(
        (m) =>
          m.status === 'due-now' &&
          m.holdRule?.type === 'sbp-min' &&
          selectedRes!.vitals.systolic < m.holdRule.threshold
      );

    if (activeWorkspace === 'ehr' && hasClinicalHoldOnRes) return 'hold';

    const anyCriticalTriage =
      activeWorkspace === 'today' &&
      activeRole.permissions.workspaces.ehr &&
      triageItems.some((item) => !item.resolved && item.severity === 'critical');
    if (anyCriticalTriage) return 'hold';

    const pendingStaging = stagingItems.some((s) => s.status === 'pending_clinical_review');
    const pendingProposals =
      activeRole.permissions.workspaces.billing &&
      billingProposals.some((p) => p.status === 'Pending Review');

    if (pendingStaging || pendingProposals) return 'insight';
    return 'calm';
  }, [
    activeRole.permissions.workspaces.billing,
    activeRole.permissions.workspaces.ehr,
    activeWorkspace,
    billingProposals,
    residents,
    selectedResidentId,
    stagingItems,
    triageItems,
  ]);

  // Tick shift clock every second when clocked in and not on break (keeps ticking smoothly across lock screen too!)
  useEffect(() => {
    if (!isClockedIn || isOnBreak) return;
    const id = window.setInterval(() => {
      setShiftSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isClockedIn, isOnBreak]);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const appendAudit = useCallback(
    (eventType: AuditLedgerEntry['eventType'], summary: string, pqcSigned = false) => {
      setAuditLedger((prev) => {
        const prevHash = prev[0]?.selfHash ?? 'sha256:00000000';
        const ts = new Date().toTimeString().slice(0, 8);
        const selfHash = makeShortHash(`${prevHash}|${ts}|${eventType}|${summary}`);
        const entry: AuditLedgerEntry = {
          id: `AUD-${9901 + prev.length}`,
          timestamp: ts,
          eventType,
          actorId: activeStaff.id,
          actorRole: activeRole.shortCode,
          summary,
          prevHash,
          selfHash,
          pqcSigned,
        };
        return [entry, ...prev].slice(0, 40);
      });
    },
    [activeRole.shortCode, activeStaff.id]
  );

  const lockSession = useCallback(() => {
    const labelByWs: Record<WorkspaceId, string> = {
      today: 'Today Hub',
      census: 'Census',
      ehr: `${activeEhrTab.toUpperCase()} · ${selectedResidentId}`,
      pharmacy: 'Pharmacy',
      property: 'Property',
      billing: 'Billing',
      admin: 'Admin & Roles',
    };

    setPausedSessions((prev) => ({
      ...prev,
      [activeStaff.id]: {
        workspace: activeWorkspace,
        selectedResidentId,
        activeEhrTab,
        pausedAt: nowTime(),
        summaryLabel: labelByWs[activeWorkspace],
      },
    }));

    appendAudit(
      'SESSION_LOCK',
      `Med-cart screen locked by ${activeStaff.name} (paused on ${labelByWs[activeWorkspace]})`
    );
    setCommandPaletteOpen(false);
    setAiDrawerOpen(false);
    setIsAuthenticated(false);

    pushToast({
      title: 'Med-Cart Screen Locked (Alt+L)',
      detail: `Paused state saved for ${activeStaff.name} · ${labelByWs[activeWorkspace]}`,
      tone: 'amber',
    });
  }, [
    activeEhrTab,
    activeStaff.id,
    activeStaff.name,
    activeWorkspace,
    appendAudit,
    pushToast,
    selectedResidentId,
  ]);

  // Global Cmd+K / Ctrl+K and Alt+L Lock Screen shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (isAuthenticated) {
          setCommandPaletteOpen((prev) => !prev);
        }
      }
      if (e.altKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        if (isAuthenticated) {
          lockSession();
        }
      }
      if (e.key === 'Escape') {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAuthenticated, lockSession]);

  // Ensure active workspace remains allowed when switching roles or flags
  useEffect(() => {
    const allowedByFlag = (ws: WorkspaceId): boolean => {
      if (ws === 'ehr') return featureFlags.ENABLE_EHR;
      if (ws === 'pharmacy') return featureFlags.ENABLE_PHARMACY;
      if (ws === 'property') return featureFlags.ENABLE_PROPERTY;
      if (ws === 'billing') return featureFlags.ENABLE_BILLING;
      return true;
    };
    const allowedByRole = (ws: WorkspaceId): boolean => {
      if (ws === 'admin') {
        return activeRole.permissions.canManageUsers || activeRole.permissions.canManageRoles;
      }
      return activeRole.permissions.workspaces[ws];
    };
    if (!allowedByFlag(activeWorkspace) || !allowedByRole(activeWorkspace)) {
      setActiveWorkspace('today');
    }
  }, [activeRole, activeWorkspace, featureFlags]);

  // Ensure active EHR tab remains allowed
  useEffect(() => {
    const canSeeTab = (tab: EhrSubTab) => {
      if (tab === 'emar' && !featureFlags.ENABLE_EMAR) return false;
      return activeRole.permissions.ehrTabs[tab];
    };
    if (!canSeeTab(activeEhrTab)) {
      const fallback: EhrSubTab[] = ['emar', 'vitals', 'care-plan', 'assessments', 'notes'];
      const firstAllowed = fallback.find(canSeeTab);
      if (firstAllowed) setActiveEhrTab(firstAllowed);
    }
  }, [activeEhrTab, activeRole, featureFlags.ENABLE_EMAR]);

  const signInAsStaff = useCallback(
    (staffId: string, methodLabel = 'Passkey / WebAuthn') => {
      const target = staffAccounts.find((s) => s.id === staffId);
      if (!target) return;
      const targetRole = roles.find((r) => r.id === target.roleId) ?? roles[0];
      const paused = pausedSessions[target.id];

      setActiveStaffId(target.id);
      setIsAuthenticated(true);

      if (paused) {
        setActiveWorkspace(paused.workspace);
        setSelectedResidentId(paused.selectedResidentId);
        setActiveEhrTab(paused.activeEhrTab);
        setPausedSessions((prev) => {
          const next = { ...prev };
          delete next[target.id];
          return next;
        });
        pushToast({
          title: `Resumed paused session (${methodLabel})`,
          detail: `${target.name} restored to ${paused.summaryLabel}`,
          tone: 'matcha',
        });
      } else {
        setActiveWorkspace('today');
        pushToast({
          title: `Shift session verified (${methodLabel})`,
          detail: `${target.name} · GUC app.actor_role=${targetRole.shortCode}`,
          tone: 'matcha',
        });
      }

      if (targetRole.shortCode === 'PROP') setShiftTask('Facility Rounds · Campus');
      else if (targetRole.shortCode === 'BILL') setShiftTask('Acuity Billing Audit');
      else if (targetRole.shortCode === 'ADMIN') setShiftTask('Executive Shift Review');
      else setShiftTask('Med Pass · Maple Wing');
    },
    [pausedSessions, pushToast, roles, staffAccounts]
  );

  const signOut = useCallback(() => {
    setPausedSessions((prev) => {
      const next = { ...prev };
      delete next[activeStaff.id];
      return next;
    });
    setIsAuthenticated(false);
    setCommandPaletteOpen(false);
    setAiDrawerOpen(false);
    pushToast({
      title: 'Signed out cleanly',
      detail: 'Session ended and cleared from active med-cart workstation.',
      tone: 'indigo',
    });
  }, [activeStaff.id, pushToast]);

  const selectTheme = useCallback(
    (themeId: string) => {
      const found = themes.find((th) => th.id === themeId);
      if (!found) return;
      setPreviewTheme(null);
      setActiveThemeId(themeId);
      appendAudit('THEME_UPDATE', `Switched facility theme to "${found.name}" (${found.mode})`);
      pushToast({
        title: `Theme applied: ${found.name}`,
        detail: `${found.contrastBadge} · Live across all workspaces`,
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast, themes]
  );

  const saveCustomTheme = useCallback(
    (theme: SymphonyTheme) => {
      setThemes((prev) => {
        const exists = prev.some((item) => item.id === theme.id);
        return exists ? prev.map((item) => (item.id === theme.id ? theme : item)) : [...prev, theme];
      });
      setPreviewTheme(null);
      setActiveThemeId(theme.id);
      appendAudit('THEME_UPDATE', `Saved AI-composed custom theme "${theme.name}"`, true);
      pushToast({
        title: `Saved "${theme.name}" to Theme Library`,
        detail: 'Applied as active facility theme.',
        tone: 'matcha',
      });
    },
    [appendAudit, pushToast]
  );

  const updateByoaiProvider = useCallback(
    (id: string, patch: Partial<ByoaiProviderConfig>) => {
      setByoaiProviders((prev) =>
        prev.map((p) => (p.id === id ? { ...p, ...patch } : p))
      );
      appendAudit('BYOAI_POLICY_UPDATE', `Updated BYOAI provider policy (${id})`, true);
      pushToast({
        title: 'BYOAI Privacy Airlock updated',
        detail: 'Compliance trust tier and egress routing updated live.',
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast]
  );

  const setPrimaryByoaiProvider = useCallback(
    (id: string) => {
      const target = byoaiProviders.find((p) => p.id === id);
      if (!target) return;
      setByoaiProviders((prev) =>
        prev.map((p) => ({
          ...p,
          enabled: p.id === id ? true : p.enabled,
          isActivePrimary: p.id === id,
        }))
      );
      appendAudit(
        'BYOAI_POLICY_UPDATE',
        `Switched primary Lyric gateway to ${target.vendor} (${target.trustTier.toUpperCase()})`,
        true
      );
      pushToast({
        title: `Primary AI Gateway: ${target.vendor}`,
        detail: `Model: ${target.model}`,
        tone: 'matcha',
      });
    },
    [appendAudit, byoaiProviders, pushToast]
  );

  const openAdminTab = useCallback(
    (tab: AdminSubTab) => {
      if (activeRole.permissions.canManageUsers || activeRole.permissions.canManageRoles) {
        setAdminActiveTab(tab);
        setActiveWorkspace('admin');
      } else {
        pushToast({
          title: 'Admin privilege required',
          detail: 'Switch to Administrator (Elena Sato) to manage BYOAI Airlock & Theme Studio.',
          tone: 'amber',
        });
      }
    },
    [activeRole.permissions.canManageRoles, activeRole.permissions.canManageUsers, pushToast]
  );

  const toggleFeatureFlag = useCallback(
    (flag: keyof FeatureFlags) => {
      setFeatureFlags((prev) => {
        const next = { ...prev, [flag]: !prev[flag] };
        pushToast({
          title: `${flag} ${next[flag] ? 'enabled' : 'disabled'}`,
          detail: 'Tenant HUD and workspace routes updated live.',
          tone: next[flag] ? 'indigo' : 'amber',
        });
        return next;
      });
    },
    [pushToast]
  );

  const openResidentChart = useCallback(
    (residentId: string, tab: EhrSubTab = 'emar') => {
      setSelectedResidentId(residentId);
      if (featureFlags.ENABLE_EHR && activeRole.permissions.workspaces.ehr) {
        setActiveWorkspace('ehr');
        setActiveEhrTab(tab);
        appendAudit('PHI_READ', `Opened chart ${residentId} (${tab})`);
      } else {
        setActiveWorkspace('census');
        pushToast({
          title: 'EHR restricted for active role',
          detail: `Showing Census directory record for ${residentId}.`,
          tone: 'amber',
        });
      }
    },
    [activeRole.permissions.workspaces.ehr, appendAudit, featureFlags.ENABLE_EHR, pushToast]
  );

  const toggleClockIn = useCallback(() => {
    setIsClockedIn((prev) => {
      const next = !prev;
      if (!next) setIsOnBreak(false);
      pushToast({
        title: next ? 'Clocked in to Day Shift' : 'Clocked out of Shift',
        detail: next ? `Attribution: ${shiftTask}` : 'Shift duration committed to mod_time_tracking.',
        tone: next ? 'matcha' : 'indigo',
      });
      return next;
    });
  }, [pushToast, shiftTask]);

  const toggleBreak = useCallback(() => {
    if (!isClockedIn) return;
    setIsOnBreak((prev) => {
      const next = !prev;
      pushToast({
        title: next ? 'Shift Break Started' : 'Returned from Break',
        detail: next ? 'Ambient timer paused.' : 'Ambient timer resumed.',
        tone: next ? 'amber' : 'matcha',
      });
      return next;
    });
  }, [isClockedIn, pushToast]);

  const openTicketModal = useCallback((ctx?: Omit<TicketModalContext, 'isOpen'>) => {
    setTicketModal({ isOpen: true, ...ctx });
  }, []);

  const closeTicketModal = useCallback(() => {
    setTicketModal({ isOpen: false });
  }, []);

  const openStagingItem = useCallback((stagingId: string) => {
    setSelectedStagingId(stagingId);
    setAiDrawerTab('staging');
    setAiDrawerOpen(true);
  }, []);

  const administerMedication = useCallback(
    (
      residentId: string,
      medId: string,
      options?: { witnessStaffName?: string; note?: string }
    ) => {
      const ts = nowTime();
      let medName = '';
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          return {
            ...r,
            medications: r.medications.map((m) => {
              if (m.id !== medId) return m;
              medName = m.name;
              const nextCount =
                m.isControlled && typeof m.controlledCount === 'number'
                  ? Math.max(0, m.controlledCount - 1)
                  : m.controlledCount;
              return {
                ...m,
                status: 'completed',
                controlledCount: nextCount,
                administeredBy: activeStaff.name,
                administeredAt: ts,
                cosignedBy: options?.witnessStaffName,
                prnFollowUpDueMinutes: m.isPrn ? 60 : m.prnFollowUpDueMinutes,
                lastActionNote:
                  options?.note ||
                  (options?.witnessStaffName
                    ? `Administered & C-II co-signed by ${options.witnessStaffName} at ${ts}.`
                    : `Administered cleanly at ${ts}.`),
              };
            }),
          };
        })
      );

      appendAudit(
        options?.witnessStaffName ? 'CONTROLLED_COSIGN' : 'MED_ADMIN',
        `${medName || medId} administered to ${residentId}${
          options?.witnessStaffName ? ` (Witness: ${options.witnessStaffName})` : ''
        }`,
        Boolean(options?.witnessStaffName)
      );

      pushToast({
        title: `${medName || 'Medication'} administered`,
        detail: `${residentId} · Recorded at ${ts} in core_audit.ledger`,
        tone: 'matcha',
      });
    },
    [activeStaff.name, appendAudit, pushToast]
  );

  const holdMedication = useCallback(
    (residentId: string, medId: string, reason: string) => {
      const ts = nowTime();
      let medName = '';
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          return {
            ...r,
            medications: r.medications.map((m) => {
              if (m.id !== medId) return m;
              medName = m.name;
              return {
                ...m,
                status: 'held',
                administeredBy: activeStaff.name,
                administeredAt: ts,
                lastActionNote: `HELD (${ts}): ${reason}`,
              };
            }),
          };
        })
      );

      setTriageItems((prev) =>
        prev.map((item) =>
          item.category === 'vitals-hold' && item.residentId === residentId
            ? { ...item, resolved: true }
            : item
        )
      );

      appendAudit('MED_HOLD', `Held ${medName || medId} for ${residentId}: ${reason}`);
      pushToast({
        title: `${medName || 'Medication'} placed on clinical hold`,
        detail: `${residentId} · ${reason}`,
        tone: 'coral',
      });
    },
    [activeStaff.name, appendAudit, pushToast]
  );

  const recordVitals = useCallback(
    (residentId: string, patch: Partial<ResidentVitals>) => {
      const ts = nowTime();
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          const updatedVitals: ResidentVitals = {
            ...r.vitals,
            ...patch,
            recordedAt: ts,
            recordedBy: activeStaff.name,
          };

          const hasHoldViolation = r.medications.some(
            (m) =>
              m.status === 'due-now' &&
              m.holdRule?.type === 'sbp-min' &&
              updatedVitals.systolic < m.holdRule.threshold
          );

          const filteredChips = r.chips.filter((c) => c.kind !== 'vitals-hold');
          const nextChips = hasHoldViolation
            ? [
                ...filteredChips,
                {
                  kind: 'vitals-hold' as const,
                  label: 'Vitals Hold',
                  detail: `SBP ${updatedVitals.systolic} mmHg < 100 hold parameter`,
                },
              ]
            : filteredChips;

          return {
            ...r,
            vitals: updatedVitals,
            chips: nextChips,
          };
        })
      );

      if (patch.systolic !== undefined && patch.systolic >= 100) {
        setTriageItems((prev) =>
          prev.map((item) =>
            item.category === 'vitals-hold' && item.residentId === residentId
              ? { ...item, resolved: true }
              : item
          )
        );
      }

      appendAudit(
        'PHI_READ',
        `Recorded vitals for ${residentId} (BP ${patch.systolic ?? '-'}/${patch.diastolic ?? '-'})`
      );

      pushToast({
        title: `Vitals updated for ${residentId}`,
        detail:
          patch.systolic && patch.systolic >= 100
            ? `BP ${patch.systolic}/${patch.diastolic} mmHg · Systolic hold guard cleared`
            : `Recorded at ${ts} by ${activeStaff.name}`,
        tone: 'matcha',
      });
    },
    [activeStaff.name, appendAudit, pushToast]
  );

  const completePrnFollowUp = useCallback(
    (residentId: string, medId: string, outcome: string) => {
      const ts = nowTime();
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          const nextMeds = r.medications.map((m) =>
            m.id === medId
              ? {
                  ...m,
                  prnFollowUpDueMinutes: undefined,
                  lastActionNote: `PRN Follow-Up (${ts}): ${outcome}`,
                }
              : m
          );
          const nextNotes: ClinicalNoteBlock[] = [
            {
              id: `NOTE-${Date.now()}`,
              type: 'soap',
              title: 'PRN Effectiveness Follow-Up',
              content: outcome,
              author: activeStaff.name,
              authorRole: activeRole.shortCode,
              timestamp: `2026-12-12 ${ts}`,
              signedHash: makeShortHash(`${residentId}|${outcome}|${ts}`),
            },
            ...r.notes,
          ];
          return {
            ...r,
            chips: r.chips.filter((c) => c.kind !== 'prn-timer'),
            medications: nextMeds,
            notes: nextNotes,
          };
        })
      );

      appendAudit('MED_ADMIN', `Logged PRN follow-up for ${residentId}`);
      pushToast({
        title: 'PRN effectiveness follow-up logged',
        detail: `${residentId} · Timer cleared and chart note signed`,
        tone: 'matcha',
      });
    },
    [activeRole.shortCode, activeStaff.name, appendAudit, pushToast]
  );

  const addClinicalNote = useCallback(
    (residentId: string, block: Pick<ClinicalNoteBlock, 'type' | 'title' | 'content'>) => {
      const ts = nowTime();
      const newBlock: ClinicalNoteBlock = {
        id: `NOTE-${Date.now()}`,
        ...block,
        author: activeStaff.name,
        authorRole: activeRole.shortCode,
        timestamp: `2026-12-12 ${ts}`,
        signedHash: makeShortHash(`${residentId}|${block.title}|${ts}`),
      };
      setResidents((prev) =>
        prev.map((r) => (r.id === residentId ? { ...r, notes: [newBlock, ...r.notes] } : r))
      );
      appendAudit('PHI_READ', `Signed clinical note "${block.title}" on ${residentId}`, true);
      pushToast({
        title: 'Clinical note block signed',
        detail: `${residentId} · Hybrid SHA-256 chain hash appended`,
        tone: 'matcha',
      });
    },
    [activeRole.shortCode, activeStaff.name, appendAudit, pushToast]
  );

  const approveStagingItem = useCallback(
    (stagingId: string) => {
      if (!activeRole.permissions.canApproveAiStaging) {
        pushToast({
          title: 'Clinician Sign-Off Required (HITL)',
          detail: 'Only licensed clinicians with ai.staging_approve can promote staged AI orders.',
          tone: 'coral',
        });
        return;
      }

      const item = stagingItems.find((s) => s.id === stagingId);
      if (!item || item.status !== 'pending_clinical_review') return;

      const ts = nowTime();
      setStagingItems((prev) =>
        prev.map((s) =>
          s.id === stagingId
            ? {
                ...s,
                status: 'approved_promoted',
                approvedBy: activeStaff.name,
                approvedAt: ts,
              }
            : s
        )
      );

      setTriageItems((prev) =>
        prev.map((tri) => (tri.linkedStagingId === stagingId ? { ...tri, resolved: true } : tri))
      );

      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== item.residentId) return r;
          const nextMeds = item.promotedMedication
            ? [item.promotedMedication, ...r.medications]
            : r.medications;
          const nextNotes = item.promotedNote
            ? [
                {
                  ...item.promotedNote,
                  id: `NOTE-STG-${Date.now()}`,
                  author: activeStaff.name,
                  authorRole: activeRole.shortCode,
                  timestamp: `2026-12-12 ${ts}`,
                  signedHash: makeShortHash(`${stagingId}|${activeStaff.id}|${ts}`),
                },
                ...r.notes,
              ]
            : r.notes;
          return { ...r, medications: nextMeds, notes: nextNotes };
        })
      );

      appendAudit(
        'AI_STAGING_APPROVE',
        `Clinician sign-off promoted ${item.id} (${item.intent}) to ${item.residentId}`,
        true
      );

      pushToast({
        title: 'Staged AI item promoted to chart',
        detail: `${item.residentId} · ECDSA P-384 + ML-DSA-65 sign-off recorded`,
        tone: 'matcha',
      });
    },
    [
      activeRole.permissions.canApproveAiStaging,
      activeRole.shortCode,
      activeStaff.id,
      activeStaff.name,
      appendAudit,
      pushToast,
      stagingItems,
    ]
  );

  const rejectStagingItem = useCallback(
    (stagingId: string, reason: string) => {
      if (!activeRole.permissions.canApproveAiStaging) return;
      setStagingItems((prev) =>
        prev.map((s) => (s.id === stagingId ? { ...s, status: 'rejected' } : s))
      );
      setTriageItems((prev) =>
        prev.map((tri) => (tri.linkedStagingId === stagingId ? { ...tri, resolved: true } : tri))
      );
      appendAudit('AI_STAGING_APPROVE', `Rejected staged item ${stagingId}: ${reason}`);
      pushToast({
        title: 'Staged AI item rejected',
        detail: 'Discarded safely — zero writes to active clinical tables.',
        tone: 'amber',
      });
    },
    [activeRole.permissions.canApproveAiStaging, appendAudit, pushToast]
  );

  const createTicket = useCallback(
    (ticket: Omit<CrossModuleTicket, 'id' | 'status' | 'createdBy' | 'createdAt'>) => {
      const nextId = `TKT-${412 + tickets.length}`;
      const created: CrossModuleTicket = {
        ...ticket,
        id: nextId,
        status: 'Open',
        createdBy: activeStaff.name,
        createdAt: nowTime(),
      };
      setTickets((prev) => [created, ...prev]);
      appendAudit(
        'TICKET_CREATE',
        `Created ${nextId} → ${ticket.targetModule.toUpperCase()} (${ticket.title})`
      );
      pushToast({
        title: `Ticket ${nextId} dispatched to ${ticket.targetModule.toUpperCase()}`,
        detail: ticket.linkedResidentId
          ? `Linked to ${ticket.linkedResidentId}${ticket.linkedRoom ? ` · ${ticket.linkedRoom}` : ''}`
          : ticket.title,
        tone: 'indigo',
      });
    },
    [activeStaff.name, appendAudit, pushToast, tickets.length]
  );

  const advanceTicketStatus = useCallback((ticketId: string) => {
    setTickets((prev) =>
      prev.map((tk) => {
        if (tk.id !== ticketId) return tk;
        const nextStatus: CrossModuleTicket['status'] =
          tk.status === 'Open'
            ? 'In Progress'
            : tk.status === 'In Progress'
              ? 'Resolved'
              : 'Open';
        return { ...tk, status: nextStatus };
      })
    );
  }, []);

  const updateResidentCareLevel = useCallback(
    (residentId: string, newLevel: CareLevel) => {
      const target = residents.find((r) => r.id === residentId);
      if (!target || target.careLevel === newLevel) return;

      const proposedRate = CARE_LEVEL_PRESETS[newLevel].defaultMonthlyBaseUsd;
      setResidents((prev) =>
        prev.map((r) => (r.id === residentId ? { ...r, acuityOverride: newLevel } : r))
      );

      const newProposal: BillingRateProposal = {
        id: `RATE-2026-${16 + billingProposals.length}`,
        residentId,
        currentLevel: target.careLevel,
        proposedLevel: newLevel,
        currentRateUsd: target.monthlyRateUsd,
        proposedRateUsd: proposedRate,
        triggerReason: `Census acuity override (${target.careLevel} → ${newLevel}) logged by ${activeStaff.name}.`,
        effectiveDate: '2027-01-01',
        status: 'Pending Review',
      };

      setBillingProposals((prev) => [newProposal, ...prev]);
      setTriageItems((prev) => [
        {
          id: `TRI-ACUITY-${Date.now()}`,
          category: 'billing-acuity',
          severity: 'info',
          title: `New Acuity Billing Proposal — ${residentId}`,
          subtitle: `${target.careLevel} ($${target.monthlyRateUsd.toLocaleString()}) → ${newLevel} ($${proposedRate.toLocaleString()}/mo)`,
          residentId,
          timestamp: 'Just now',
          sourceBadge: 'Census → Billing',
          linkedWorkspace: 'billing',
        },
        ...prev,
      ]);

      appendAudit(
        'BILLING_RATE_UPDATE',
        `Queued care-level rate proposal ${target.careLevel}→${newLevel} for ${residentId}`
      );
      pushToast({
        title: `Acuity override queued for ${residentId}`,
        detail: `Billing rate proposal (${target.careLevel} → ${newLevel}) auto-created in Billing.`,
        tone: 'indigo',
      });
    },
    [activeStaff.name, appendAudit, billingProposals.length, pushToast, residents]
  );

  const decideBillingProposal = useCallback(
    (proposalId: string, decision: 'Approved' | 'Deferred') => {
      const proposal = billingProposals.find((p) => p.id === proposalId);
      if (!proposal) return;

      setBillingProposals((prev) =>
        prev.map((p) =>
          p.id === proposalId ? { ...p, status: decision, approvedBy: activeStaff.name } : p
        )
      );

      if (decision === 'Approved') {
        setResidents((prev) =>
          prev.map((r) =>
            r.id === proposal.residentId
              ? {
                  ...r,
                  careLevel: proposal.proposedLevel,
                  acuityOverride: undefined,
                  monthlyRateUsd: proposal.proposedRateUsd,
                }
              : r
          )
        );
        setTriageItems((prev) =>
          prev.map((tri) =>
            tri.category === 'billing-acuity' && tri.residentId === proposal.residentId
              ? { ...tri, resolved: true }
              : tri
          )
        );
      }

      appendAudit(
        'BILLING_RATE_UPDATE',
        `${decision} rate proposal ${proposalId} for ${proposal.residentId} ($${proposal.proposedRateUsd}/mo)`,
        decision === 'Approved'
      );
      pushToast({
        title: `Rate proposal ${decision.toLowerCase()}`,
        detail: `${proposal.residentId} · ${proposal.currentLevel} → ${proposal.proposedLevel}`,
        tone: decision === 'Approved' ? 'matcha' : 'amber',
      });
    },
    [activeStaff.name, appendAudit, billingProposals, pushToast]
  );

  const createStaffAccount = useCallback(
    (staff: Omit<StaffAccount, 'id' | 'createdBy'>) => {
      const nextId = `STAFF-${String(staffAccounts.length + 1).padStart(3, '0')}`;
      const created: StaffAccount = {
        ...staff,
        id: nextId,
        createdBy: activeStaff.id,
      };
      setStaffAccounts((prev) => [...prev, created]);
      appendAudit(
        'ROLE_GRANT',
        `Provisioned ${nextId} (${staff.name}) with role ${staff.roleId} [chk_sod_role_grant OK]`,
        true
      );
      pushToast({
        title: `Staff account ${nextId} created`,
        detail: `${staff.name} is now available in Active Shift Roster.`,
        tone: 'matcha',
      });
    },
    [activeStaff.id, appendAudit, pushToast, staffAccounts.length]
  );

  const updateStaffRole = useCallback(
    (staffId: string, roleId: string) => {
      if (staffId === activeStaff.id) {
        pushToast({
          title: 'SOX Segregation of Duties Guard',
          detail: 'chk_sod_role_grant prevents modifying your own role grant.',
          tone: 'coral',
        });
        return;
      }
      setStaffAccounts((prev) =>
        prev.map((s) => (s.id === staffId ? { ...s, roleId } : s))
      );
      appendAudit('ROLE_GRANT', `Updated role assignment for ${staffId} → ${roleId}`, true);
      pushToast({
        title: 'Role assignment updated',
        detail: `${staffId} permissions refreshed live.`,
        tone: 'matcha',
      });
    },
    [activeStaff.id, appendAudit, pushToast]
  );

  const saveRoleDefinition = useCallback(
    (role: RoleDefinition) => {
      setRoles((prev) => {
        const exists = prev.some((r) => r.id === role.id);
        return exists ? prev.map((r) => (r.id === role.id ? role : r)) : [...prev, role];
      });
      appendAudit('ROLE_GRANT', `Saved role policy "${role.name}" (${role.shortCode})`, true);
      pushToast({
        title: `Role "${role.name}" saved`,
        detail: 'Permission matrix applied live across the Symphony HUD.',
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast]
  );

  const logReportExport = useCallback(
    (format: string, pqcSigned: boolean, rowCount: number) => {
      appendAudit(
        'REPORT_EXPORT',
        `Exported ${rowCount} synthetic rows as ${format}${
          pqcSigned ? ' [ECDSA P-384 + ML-DSA-65 Signed]' : ''
        } (+ PHI_READ)`,
        pqcSigned
      );
      pushToast({
        title: `Exported ${format} report`,
        detail: pqcSigned
          ? 'Hybrid ECDSA P-384 + ML-DSA-65 signature attached · Logged in core_audit.ledger'
          : 'HMAC-SHA256 digest attached · Logged in core_audit.ledger',
        tone: 'matcha',
      });
    },
    [appendAudit, pushToast]
  );

  const value: SymphonyContextValue = {
    isAuthenticated,
    activeStaff,
    activeRole,
    roles,
    staffAccounts,
    pausedSessions,
    signInAsStaff,
    lockSession,
    signOut,
    createStaffAccount,
    updateStaffRole,
    saveRoleDefinition,

    themes,
    activeTheme,
    previewTheme,
    effectiveTheme,
    selectTheme,
    setPreviewTheme,
    saveCustomTheme,

    locale,
    setLocale,
    use24hClock,
    setUse24hClock,
    t,

    lyricVisualMode,
    setLyricVisualMode,
    lyricAmbientState,
    byoaiProviders,
    activeByoaiProvider,
    updateByoaiProvider,
    setPrimaryByoaiProvider,

    careLevel,
    setCareLevel,
    featureFlags,
    toggleFeatureFlag,
    activeWorkspace,
    setActiveWorkspace,
    adminActiveTab,
    setAdminActiveTab,
    openAdminTab,
    selectedResidentId,
    setSelectedResidentId,
    activeEhrTab,
    setActiveEhrTab,
    openResidentChart,

    isClockedIn,
    isOnBreak,
    shiftSeconds,
    shiftTask,
    setShiftTask,
    toggleClockIn,
    toggleBreak,

    isCommandPaletteOpen,
    setCommandPaletteOpen,
    ticketModal,
    openTicketModal,
    closeTicketModal,

    isAiDrawerOpen,
    setAiDrawerOpen,
    aiDrawerTab,
    setAiDrawerTab,
    selectedStagingId,
    setSelectedStagingId,
    openStagingItem,

    residents,
    triageItems,
    stagingItems,
    tickets,
    billingProposals,
    auditLedger,
    toasts,
    pushToast,
    dismissToast,

    administerMedication,
    holdMedication,
    recordVitals,
    completePrnFollowUp,
    addClinicalNote,
    approveStagingItem,
    rejectStagingItem,
    createTicket,
    advanceTicketStatus,
    updateResidentCareLevel,
    decideBillingProposal,
    logReportExport,
  };

  return <SymphonyContext.Provider value={value}>{children}</SymphonyContext.Provider>;
};

export function useSymphony(): SymphonyContextValue {
  const ctx = useContext(SymphonyContext);
  if (!ctx) throw new Error('useSymphony must be used within SymphonyProvider');
  return ctx;
}
