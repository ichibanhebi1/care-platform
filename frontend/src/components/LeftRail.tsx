import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BedDouble,
  ClipboardCheck,
  Globe2,
  Heart,
  Pill,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  Wrench,
} from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import type { FeatureFlags, WorkspaceId } from '../types';

const FLAG_LIST: Array<{ key: keyof FeatureFlags; label: string }> = [
  { key: 'ENABLE_EHR', label: 'EHR Charts' },
  { key: 'ENABLE_EMAR', label: 'eMAR Med Pass' },
  { key: 'ENABLE_PHARMACY', label: 'Pharmacy' },
  { key: 'ENABLE_PROPERTY', label: 'Property' },
  { key: 'ENABLE_BILLING', label: 'Billing' },
  { key: 'ENABLE_TICKETING', label: 'Universal Tickets' },
  { key: 'ENABLE_TIME_TRACKING', label: 'Shift Time Clock' },
  { key: 'ENABLE_FHIR_API', label: 'FHIR R4 / Interop' },
  { key: 'ENABLE_WEBHOOKS', label: 'Signed Webhooks' },
];

export const LeftRail: React.FC = () => {
  const {
    activeWorkspace,
    setActiveWorkspace,
    activeRole,
    activeProperty,
    isActiveOrgCorporation,
    featureFlags,
    toggleFeatureFlag,
    triageItems,
    tickets,
    billingProposals,
    isActivePropertyClinical,
    t,
  } = useSymphony();
  const { isPlatformStaff, enteredOrgName, orgId, permissions: livePermissions } = useLiveAuth();
  const isInPlatformRootOrg = Boolean(
    isPlatformStaff &&
      !enteredOrgName &&
      (!orgId || orgId === '00000000-0000-0000-0000-000000000001')
  );
  const hasClinicalEffectivePerm =
    !isPlatformStaff ||
    livePermissions.includes('*') ||
    livePermissions.some(
      (p) =>
        p.startsWith('medications.') ||
        p.startsWith('administrations.') ||
        p.startsWith('vitals.') ||
        p.startsWith('care_plans.')
    );

  const [flagsOpen, setFlagsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setFlagsOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  const navItems: Array<{
    id: WorkspaceId;
    label: string;
    subtitle: string;
    icon: React.FC<{ className?: string }>;
    flag?: keyof FeatureFlags;
    clinicalOnly?: boolean;
    platformOnly?: boolean;
  }> = [
    {
      id: 'today',
      label: isInPlatformRootOrg
        ? t.nav.today
        : isActivePropertyClinical
          ? t.nav.today
          : t.platformHud.residentialHomeNav,
      subtitle: isInPlatformRootOrg
        ? 'Platform Command Center'
        : isActivePropertyClinical
          ? t.emarHub.todayNavSub
          : t.platformHud.residentialHomeSub,
      icon: Sun,
    },
    {
      id: 'census',
      label: isActivePropertyClinical ? t.emarHub.residentsNavLabel : t.platformHud.unitsTenantsNav,
      subtitle: isActivePropertyClinical ? t.emarHub.residentsNavSub : t.platformHud.unitsTenantsSub,
      icon: BedDouble,
    },
    {
      id: 'ehr',
      label: t.emarHub.ehrAssessmentsNavLabel,
      subtitle: t.emarHub.ehrAssessmentsNavSub,
      icon: Activity,
      flag: 'ENABLE_EHR',
      clinicalOnly: true,
    },
    {
      id: 'vitals-reports',
      label: 'Vitals Reports',
      subtitle: 'Resident vital-sign history',
      icon: Heart,
      clinicalOnly: true,
    },
    {
      id: 'emar',
      label: t.emarHub.navLabel,
      subtitle: t.emarHub.navSub,
      icon: ClipboardCheck,
      flag: 'ENABLE_EMAR',
      clinicalOnly: true,
    },
    {
      id: 'pharmacy',
      label: t.emarHub.pharmacyVaultNavLabel,
      subtitle: t.emarHub.pharmacyVaultNavSub,
      icon: Pill,
      flag: 'ENABLE_PHARMACY',
      clinicalOnly: true,
    },
    {
      id: 'property',
      label: isActivePropertyClinical
        ? t.emarHub.maintenanceTicketsNavLabel
        : t.platformHud.maintenanceTurnsNav,
      subtitle: isActivePropertyClinical
        ? t.emarHub.operationsNavSub
        : t.platformHud.maintenanceTurnsSub,
      icon: Wrench,
      flag: 'ENABLE_PROPERTY',
    },
    { id: 'admin', label: t.nav.admin, subtitle: t.nav.adminSub, icon: Shield },
    {
      id: 'crm',
      label: t.nav.crm,
      subtitle: t.nav.crmSub,
      icon: Users,
    },
    {
      id: 'platform',
      label: t.platformHud.navLabel,
      subtitle: t.platformHud.navSub,
      icon: Globe2,
      platformOnly: true,
    },
  ];

  const openTriageCount = isActivePropertyClinical
    ? triageItems.filter((item) => !item.resolved).length
    : 0;
  const openPropertyCount = tickets.filter(
    (tk) => tk.targetModule === 'property' && tk.status !== 'Resolved'
  ).length;
  const openPharmacyCount = isActivePropertyClinical
    ? tickets.filter((tk) => tk.targetModule === 'pharmacy' && tk.status !== 'Resolved').length
    : 0;
  const pendingBillingCount = isActivePropertyClinical
    ? billingProposals.filter((p) => p.status === 'Pending Review').length
    : 0;

  const badgeFor = (id: WorkspaceId): number => {
    if (isInPlatformRootOrg) return 0;
    if (id === 'today') return openTriageCount;
    if (id === 'property') return openPropertyCount;
    if (id === 'pharmacy') return openPharmacyCount;
    if (id === 'billing') return pendingBillingCount;
    return 0;
  };

  const visibleNavItems = navItems.filter((item) => {
    // Inside Symphony Root Org with no customer org selected: show ONLY Today, Symphony Platform, and Admin & Security
    if (isInPlatformRootOrg) {
      return item.id === 'today' || item.id === 'platform' || item.id === 'admin';
    }
    // Corporate HQ Mode (Corporation with no specific facility selected):
    // Show ONLY Corporate workspaces (Today, Corporate Reports, Admin & Security) — hide building-level workspaces.
    if (isActiveOrgCorporation && activeProperty === null) {
      return item.id === 'today' || item.id === 'vitals-reports' || item.id === 'admin';
    }
    if (item.platformOnly) return isPlatformStaff;
    if (item.clinicalOnly && (!isActivePropertyClinical || !hasClinicalEffectivePerm)) return false;
    if (item.flag && !featureFlags[item.flag]) return false;
    if (item.id === 'admin') {
      // Admin & Security stays visible for ALL authenticated roles (internal sub-tabs are role-filtered)
      return true;
    }
    if (!isActivePropertyClinical && (item.id === 'today' || item.id === 'census' || item.id === 'property')) {
      return true;
    }
    if (item.id === 'emar') {
      return Boolean(
        activeRole.permissions.workspaces.emar ?? activeRole.permissions.workspaces.ehr
      );
    }
    if (item.id === 'crm') {
      // CRM & Move-In: admin / admissions (RN) / corporate roles, plus platform staff.
      return Boolean(activeRole.permissions.workspaces.crm || isPlatformStaff);
    }
    return Boolean(
      activeRole.permissions.workspaces[
        item.id as Exclude<WorkspaceId, 'audit' | 'platform' | 'emar'>
      ]
    );
  });

  return (
    <aside className="group/rail relative z-20 flex w-16 hover:w-56 shrink-0 flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-elevated)] transition-all duration-200 ease-out">
      {/* Brand Mark + Nav */}
      <div className="flex flex-col py-3">
        <div className="mb-3 flex items-center gap-3 px-4 overflow-hidden">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/30 bg-[var(--accent-primary-soft)] text-[var(--accent-warm)] shadow-sm">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="opacity-0 group-hover/rail:opacity-100 transition-opacity duration-150 whitespace-nowrap">
            <div className="font-serif text-lg leading-none text-[var(--text-primary)]">
              Symphony
            </div>
            <div className="text-[10px] text-[var(--text-muted)] font-mono">
              {isInPlatformRootOrg ? 'ORCHESTRATOR HUD' : 'SANCTUARY HUD'}
            </div>
          </div>
        </div>

        {/* Workspace Navigation */}
        <nav className="flex flex-col gap-1 px-2" aria-label="Primary Workspaces">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeWorkspace === item.id;
            const count = badgeFor(item.id);
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                onClick={() => setActiveWorkspace(item.id)}
                className={`relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition cursor-pointer overflow-hidden ${
                  isActive
                    ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isActive && (
                  <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-[var(--accent-primary)]" />
                )}
                <div className="relative shrink-0">
                  <Icon className="h-5 w-5" />
                  {count > 0 && (
                    <span
                      style={{ backgroundColor: 'var(--accent-warm)' }}
                      className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[9.5px] font-bold text-slate-950 tabular-nums group-hover/rail:opacity-0 transition-opacity"
                    >
                      {count}
                    </span>
                  )}
                </div>
                <div className="flex flex-1 items-center justify-between opacity-0 group-hover/rail:opacity-100 transition-opacity duration-150 whitespace-nowrap min-w-0">
                  <div className="min-w-0">
                    <div className="text-xs leading-tight truncate">{item.label}</div>
                    <div className="text-[10px] font-normal text-[var(--text-muted)] truncate">
                      {item.subtitle}
                    </div>
                  </div>
                  {count > 0 && (
                    <span
                      style={{
                        backgroundColor: 'var(--accent-warm-soft)',
                        color: 'var(--accent-warm)',
                      }}
                      className="ml-2 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
                    >
                      {count}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Discreet Feature Flags Preview Popover */}
      <div ref={popoverRef} className="relative border-t border-[var(--border-subtle)] p-2">
        <button
          type="button"
          onClick={() => setFlagsOpen((o) => !o)}
          className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition cursor-pointer overflow-hidden ${
            flagsOpen
              ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
          }`}
          title="Feature Flags Preview"
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" />
          <div className="opacity-0 group-hover/rail:opacity-100 transition-opacity duration-150 whitespace-nowrap">
            <div className="text-[11px] font-medium">Feature Flags</div>
            <div className="text-[9.5px] text-[var(--text-muted)]">Live tenant toggles</div>
          </div>
        </button>

        {flagsOpen && (
          <div className="absolute bottom-14 left-3 z-50 w-72 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Feature Flags Preview
                </div>
                <div className="text-[10.5px] text-[var(--text-secondary)]">
                  Canonical AGENTS.md env toggles
                </div>
              </div>
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                LIVE
              </span>
            </div>

            <div className="mt-2.5 space-y-1.5">
              {FLAG_LIST.map(({ key, label }) => {
                const enabled = featureFlags[key];
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleFeatureFlag(key)}
                    className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-medium text-[var(--text-primary)]">{label}</div>
                      <div className="font-mono text-[9.5px] text-[var(--text-muted)]">{key}</div>
                    </div>
                    <span
                      style={{
                        backgroundColor: enabled
                          ? 'var(--accent-primary)'
                          : 'var(--border-strong)',
                      }}
                      className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                          enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
