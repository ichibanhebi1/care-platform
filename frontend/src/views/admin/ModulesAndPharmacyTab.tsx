import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  CreditCard,
  Globe2,
  Link2,
  Loader2,
  Pill,
  Plus,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  fetchFacilityPharmacies,
  fetchPlatformOrganizations,
  formatFriendlyApiError,
  linkPharmacyToFacility,
  unlinkPharmacyFromFacility,
  updateFacilityModules,
  type FacilityPharmacyLinkRead,
  type PlatformOrganizationRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';
import {
  PHARMACY_TRANSPORTS,
  type CommunityModuleLicenses,
  type PharmacyTransportId,
} from '../../data/corporate';

const MODULE_CARDS: Array<{
  key: keyof CommunityModuleLicenses;
  title: string;
  hierarchy: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    key: 'ehrEmar',
    title: 'EHR & eMAR',
    hierarchy: 'EHR › eMAR · Care Plans · Assessments · Vitals · Block Notes',
    desc: 'Primary clinical record with nested eMAR med-pass, BP hold guards, controlled counts, and state rulebooks.',
    icon: Activity,
  },
  {
    key: 'propertyMaintenance',
    title: 'Property & Maintenance',
    hierarchy: 'Property › Maintenance & Work Orders · Assets · Preventive Schedule',
    desc: 'Room assets, preventive life-safety checks, and universal cross-module room tickets.',
    icon: Wrench,
  },
  {
    key: 'billingAcuity',
    title: 'Billing & Acuity Rates',
    hierarchy: 'Billing › Resident Rate Ledger · Acuity Rate Proposals · SOX Ledger',
    desc: 'Monthly recurring resident billing and automated care-level rate proposals from Census & Care Plans.',
    icon: CreditCard,
  },
  {
    key: 'pharmacyInventory',
    title: 'Pharmacy & Narcotics Inventory',
    hierarchy: 'Pharmacy › Cycle-Fill · STAT Queue · Blister-Pack OCR · C-II Vault',
    desc: 'Internal pharmacy coordination workspace, STAT blister requests, and vision-ocr intake staging.',
    icon: Pill,
  },
];

export const ModulesAndPharmacyTab: React.FC = () => {
  const {
    activeCommunity,
    activeProperty,
    activePropertyId,
    assignedProperties,
    isActiveOrgCorporation,
    isClinicalOrg,
    platformOrganizations,
    standaloneCommunities,
    setAdminActiveTab,
    refreshAssignedProperties,
    getApiClientContext,
    featureFlags,
    toggleFeatureFlag,
    updateCommunityModules,
    applyEhrEmarOnlyPreset,
    updateCommunityPharmacyRouting,
    auditLedger,
    pushToast,
  } = useSymphony();
  const { profile: liveProfile, orgId: liveOrgId, enteredOrgName, isPlatformStaff, isInPlatformRootOrg } = useLiveAuth();

  const roleLower = (liveProfile?.active_role ?? '').toLowerCase();
  const isReadOnlyRole =
    roleLower === 'corp_billing' ||
    (!isPlatformStaff &&
      !['corp_admin', 'org_admin', 'super_admin', 'facility_admin', 'executive_director', 'platform_super_admin'].includes(
        roleLower
      ));
  const isCorpHqMode = isActiveOrgCorporation && activeProperty === null;
  const activeOrgRecord = liveOrgId
    ? platformOrganizations.find((o) => o.id === liveOrgId) ?? null
    : null;
  const activeOrgLabel = activeOrgRecord
    ? `${activeOrgRecord.name}${activeOrgRecord.corp_code ? ` (${activeOrgRecord.corp_code})` : ''}`
    : enteredOrgName || 'Corporate Organization';
  const communityDisplayName = activeProperty
    ? `${activeProperty.name}${activeProperty.fac_code ? ` (${activeProperty.fac_code})` : ''}`
    : activeOrgLabel;

  const resolvedFacilityId =
    activePropertyId && activePropertyId !== 'all' ? activePropertyId : activeProperty?.id ?? '';

  const [linkedPharmacies, setLinkedPharmacies] = useState<FacilityPharmacyLinkRead[]>([]);
  const [availablePharmacies, setAvailablePharmacies] = useState<PlatformOrganizationRead[]>([]);
  const [selectedPharmOrgId, setSelectedPharmOrgId] = useState('');
  const [pharmacySourceCode, setPharmacySourceCode] = useState('');
  const [loadingPharmLinks, setLoadingPharmLinks] = useState(false);
  const [savingPharmLink, setSavingPharmLink] = useState(false);

  const loadFacilityPharmacies = useCallback(async () => {
    if (!resolvedFacilityId) {
      setLinkedPharmacies([]);
      return;
    }
    setLoadingPharmLinks(true);
    try {
      const ctx = getApiClientContext();
      const [linksRes, orgsRes] = await Promise.all([
        fetchFacilityPharmacies(resolvedFacilityId, ctx),
        fetchPlatformOrganizations(ctx).catch(() => ({
          data: [] as PlatformOrganizationRead[],
          source: 'fallback' as const,
        })),
      ]);
      setLinkedPharmacies(linksRes.data);
      setAvailablePharmacies(
        orgsRes.data.filter((o) => o.org_type === 'pharmacy' || o.org_type === 'ltc_pharmacy')
      );
    } catch {
      setLinkedPharmacies([]);
    } finally {
      setLoadingPharmLinks(false);
    }
  }, [resolvedFacilityId, getApiClientContext]);

  useEffect(() => {
    void loadFacilityPharmacies();
  }, [loadFacilityPharmacies]);

  const handleLinkPharmacy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedFacilityId || !selectedPharmOrgId) return;
    setSavingPharmLink(true);
    try {
      const res = await linkPharmacyToFacility(
        resolvedFacilityId,
        {
          pharmacy_org_id: selectedPharmOrgId,
          pharmacy_source_code: pharmacySourceCode.trim() || null,
        },
        getApiClientContext()
      );
      setLinkedPharmacies((prev) => [
        ...prev.filter((l) => l.pharmacy_org_id !== res.data.pharmacy_org_id),
        res.data,
      ]);
      setSelectedPharmOrgId('');
      setPharmacySourceCode('');
      pushToast({
        title: `Linked ${res.data.pharmacy_name}`,
        detail: `Bound to ${communityDisplayName} (FAC-scoped)`,
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to link pharmacy',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setSavingPharmLink(false);
    }
  };

  const handleUnlinkPharmacy = async (pharmacyOrgId: string) => {
    if (!resolvedFacilityId) return;
    try {
      await unlinkPharmacyFromFacility(resolvedFacilityId, pharmacyOrgId, getApiClientContext());
      setLinkedPharmacies((prev) => prev.filter((l) => l.pharmacy_org_id !== pharmacyOrgId));
      pushToast({
        title: 'Pharmacy unlinked',
        detail: `Removed from ${communityDisplayName}.`,
        tone: 'amber',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to unlink pharmacy',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    }
  };

  const [connectorState, setConnectorState] = useState<Record<string, boolean>>({
    frameworkLtc: true,
    qs1RedSail: false,
    pioneerRx: false,
    mirthHl7: true,
    aiStagingHitl: true,
  });

  const toggleConnector = (key: string, label: string) => {
    setConnectorState((prev) => {
      const nextVal = !prev[key];
      pushToast({
        title: `${label} ${nextVal ? 'enabled' : 'paused'}`,
        detail: `${activeCommunity.name} · Integration connector state updated`,
        tone: nextVal ? 'matcha' : 'amber',
      });
      return { ...prev, [key]: nextVal };
    });
  };

  const refillAuditEntries = auditLedger.filter(
    (a) => a.eventType === 'PHARMACY_REFILL_REQUEST'
  );

  return (
    <div className="space-y-5">
      {isReadOnlyRole && (
        <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          Read-only module view ({roleLower || 'restricted role'}). Contact a Corporate Admin or Symphony Platform Staff to modify community modules.
        </div>
      )}

      {isInPlatformRootOrg ? (
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-widest text-indigo-300">
                <Globe2 className="h-3.5 w-3.5" />
                Symphony Orchestrator · SYM-00000
              </div>
              <h2 className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                Platform Fleet Integration &amp; Module Health Overview
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Read-only readiness across all active customer organizations. Live pharmacy interfaces (QS/1, PioneerRx, FrameworkLTC) and module toggles are configured per community (<span className="font-mono">FAC ID</span>) or Corporate HQ.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[10px] font-semibold text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              Read-Only Fleet View
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-indigo-400/25 bg-indigo-500/[0.06] p-4">
              <div className="text-[11px] font-medium text-indigo-200">Active Customer Corporations</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                {platformOrganizations.length}
              </div>
              <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">CORP IDs under management</div>
            </div>
            <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.06] p-4">
              <div className="text-[11px] font-medium text-emerald-200">Independent Communities</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                {standaloneCommunities.length}
              </div>
              <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">Standalone FAC IDs (no CORP ID)</div>
            </div>
            <div className="rounded-xl border border-sky-400/25 bg-sky-500/[0.06] p-4">
              <div className="text-[11px] font-medium text-sky-200">AI &amp; Interop Guardrail</div>
              <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                Governed HITL Staging
              </div>
              <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                HL7 v2.5.1 · FHIR R4 · NCPDP SCRIPT
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 text-xs text-[var(--text-secondary)]">
            <div className="font-semibold text-[var(--text-primary)] mb-1">
              Where to Configure Live Interfaces
            </div>
            Use the top-left org switcher to enter a specific Corporation HQ (<span className="font-mono">CORP ID</span>) for its portfolio module matrix, or expand any Corporation / Independent Community to enter a specific <span className="font-mono">FAC ID</span> for live pharmacy bindings and HL7/Mirth settings.
          </div>
        </section>
      ) : isCorpHqMode ? (
        <>
          {/* Corporate HQ: Portfolio Module Matrix */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Corporate Portfolio Module Matrix · {activeOrgLabel}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Contract-level entitlements are managed by Symphony Platform Staff (SYM-00000). Authorized Corporate Admins can toggle licensed modules per community below.
                </p>
              </div>
              {isPlatformStaff && (
                <span className="rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                  Contract Entitlements: {isClinicalOrg ? 'Clinical + Property Suite' : 'Property & Billing Suite'}
                </span>
              )}
            </div>

            {assignedProperties.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-6 text-center space-y-3">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  No Facilities Added Under {activeOrgLabel} Yet
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] max-w-md mx-auto">
                  Licensed Contract Entitlements: {isClinicalOrg ? 'EHR & eMAR, Pharmacy & Narcotics, Property & Maintenance, Billing & Acuity' : 'Property & Maintenance, Resident Billing'}. Add your first community to configure per-building modules.
                </p>
                {!isReadOnlyRole && (
                  <button
                    type="button"
                    onClick={() => setAdminActiveTab('communities-properties')}
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add First Facility
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    <tr>
                      <th className="px-4 py-2.5">Community / Property</th>
                      <th className="px-3 py-2.5 text-center">EHR &amp; eMAR</th>
                      <th className="px-3 py-2.5 text-center">Property &amp; Maint.</th>
                      <th className="px-3 py-2.5 text-center">Billing &amp; Acuity</th>
                      <th className="px-3 py-2.5 text-center">Pharmacy &amp; Narcotics</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {assignedProperties.map((prop) => (
                      <tr key={prop.id} className="hover:bg-[var(--bg-subtle)]/40">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-[var(--text-primary)]">{prop.name}</div>
                          <div className="font-mono text-[10px] text-[var(--text-muted)]">
                            {prop.fac_code ?? prop.id} · {prop.property_type}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <button
                            type="button"
                            disabled={isReadOnlyRole || !isClinicalOrg}
                            onClick={() => {
                              void updateFacilityModules(
                                prop.id,
                                { clinical_enabled: !prop.clinical_enabled },
                                getApiClientContext()
                              )
                                .then(() => refreshAssignedProperties())
                                .catch((err) =>
                                  pushToast({
                                    title: 'Module update blocked',
                                    detail: formatFriendlyApiError(err),
                                    tone: 'coral',
                                  })
                                );
                            }}
                            className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold cursor-pointer disabled:opacity-50 ${
                              prop.clinical_enabled
                                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/30'
                                : 'bg-slate-500/15 text-slate-400 border border-white/10'
                            }`}
                          >
                            {prop.clinical_enabled ? 'Enabled' : 'Disabled'}
                          </button>
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono text-[10px] text-emerald-300">
                          Enabled
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono text-[10px] text-emerald-300">
                          Enabled
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono text-[10px]">
                          {prop.clinical_enabled ? (
                            <span className="text-emerald-300">Enabled</span>
                          ) : (
                            <span className="text-slate-500">N/A</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Corporate HQ: Read-Only Portfolio Pharmacy Interface Health Summary */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Portfolio Pharmacy Interface Health (Read-Only Summary)
              </h3>
              <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                FAC-Scoped Setup
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              HL7 / NCPDP / Mirth Connect feeds and pharmacy bindings are configured inside each individual community (FAC ID). Select a community from the top switcher to manage live pharmacy transports.
            </p>
          </section>
        </>
      ) : (
        <>
          {/* Per-Community Module Licensing Toggles */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Module Licensing &amp; Clear Hierarchy · {communityDisplayName}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Enable or disable modules for this community. Disabling Billing or Property cleanly hides
                  them across the Left Rail, Command Palette, Today triggers, and Ticket routing.
                </p>
              </div>
              {!isReadOnlyRole && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => applyEhrEmarOnlyPreset(activeCommunity.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-warm)]/50 bg-[var(--accent-warm-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-warm)] hover:opacity-90 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Apply EHR/eMAR-Only Preset
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateCommunityModules(activeCommunity.id, {
                        ehrEmar: true,
                        propertyMaintenance: true,
                        billingAcuity: true,
                        pharmacyInventory: true,
                      })
                    }
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    Enable Full Suite
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {MODULE_CARDS.map((mod) => {
                const Icon = mod.icon;
                const enabled =
                  mod.key === 'ehrEmar' && activeProperty
                    ? activeProperty.clinical_enabled
                    : activeCommunity.modules[mod.key];
                return (
                  <div
                    key={mod.key}
                    className={`rounded-2xl border p-4 transition ${
                      enabled
                        ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 opacity-80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--accent-primary)]">
                          <Icon className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-semibold text-[var(--text-primary)]">
                            {mod.title}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--accent-primary)] mt-0.5">
                            {mod.hierarchy}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isReadOnlyRole}
                        onClick={() => {
                          if (activeProperty && mod.key === 'ehrEmar') {
                            void updateFacilityModules(
                              activeProperty.id,
                              { clinical_enabled: !enabled, modules: { [mod.key]: !enabled } },
                              getApiClientContext()
                            )
                              .then(() => refreshAssignedProperties())
                              .catch((err) =>
                                pushToast({
                                  title: 'Module update blocked',
                                  detail: formatFriendlyApiError(err),
                                  tone: 'coral',
                                })
                              );
                          }
                          updateCommunityModules(activeCommunity.id, { [mod.key]: !enabled });
                        }}
                        style={{
                          backgroundColor: enabled ? 'var(--accent-success)' : 'var(--border-strong)',
                        }}
                        className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45"
                        aria-label={`Toggle ${mod.title}`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                            enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                    <p className="mt-2.5 text-xs text-[var(--text-secondary)] leading-relaxed">
                      {mod.desc}
                    </p>
                    {mod.key === 'pharmacyInventory' &&
                      activeProperty &&
                      activeProperty.clinical_enabled !== false && (
                        <div className="mt-3 space-y-2 border-t border-[var(--border-subtle)]/70 pt-3">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div>
                              <div className="font-semibold text-[var(--text-primary)]">
                                Controlled Inventory &amp; Shift Counts
                              </div>
                              <div className="text-[10px] text-[var(--text-muted)]">
                                DEA C-II–V vault, witness Shift PIN sign-off &amp; shift-change counts
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={isReadOnlyRole}
                              onClick={() => {
                                const nextVal = !(activeProperty.enable_controlled_inventory_count !== false);
                                void updateFacilityModules(
                                  activeProperty.id,
                                  { enable_controlled_inventory_count: nextVal },
                                  getApiClientContext()
                                )
                                  .then(() => refreshAssignedProperties())
                                  .then(() =>
                                    pushToast({
                                      title: `Controlled Inventory ${nextVal ? 'Enabled' : 'Disabled'}`,
                                      detail: `${activeProperty.name} · Vault & Today prompts updated immediately.`,
                                      tone: nextVal ? 'matcha' : 'amber',
                                    })
                                  )
                                  .catch((err) =>
                                    pushToast({
                                      title: 'Vault toggle blocked',
                                      detail: formatFriendlyApiError(err),
                                      tone: 'coral',
                                    })
                                  );
                              }}
                              style={{
                                backgroundColor:
                                  activeProperty.enable_controlled_inventory_count !== false
                                    ? 'var(--accent-success)'
                                    : 'var(--border-strong)',
                              }}
                              className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45"
                              aria-label="Toggle Controlled Inventory & Shift Counts"
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                  activeProperty.enable_controlled_inventory_count !== false
                                    ? 'translate-x-4.5'
                                    : 'translate-x-0.5'
                                }`}
                              />
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div>
                              <div className="font-semibold text-[var(--text-primary)]">
                                Emergency Medication Kits (E-Kits)
                              </div>
                              <div className="text-[10px] text-[var(--text-muted)]">
                                Floor/station E-Kit stock &amp; tamper-evident breakaway seal tracking
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={
                                isReadOnlyRole ||
                                activeProperty.enable_controlled_inventory_count === false
                              }
                              onClick={() => {
                                const nextVal = !Boolean(activeProperty.enable_ekits);
                                void updateFacilityModules(
                                  activeProperty.id,
                                  { enable_ekits: nextVal },
                                  getApiClientContext()
                                )
                                  .then(() => refreshAssignedProperties())
                                  .then(() =>
                                    pushToast({
                                      title: `Emergency Kits (E-Kits) ${nextVal ? 'Enabled' : 'Disabled'}`,
                                      detail: `${activeProperty.name} · E-Kit options updated immediately.`,
                                      tone: nextVal ? 'matcha' : 'amber',
                                    })
                                  )
                                  .catch((err) =>
                                    pushToast({
                                      title: 'E-Kit toggle blocked',
                                      detail: formatFriendlyApiError(err),
                                      tone: 'coral',
                                    })
                                  );
                              }}
                              style={{
                                backgroundColor: activeProperty.enable_ekits
                                  ? 'var(--accent-success)'
                                  : 'var(--border-strong)',
                              }}
                              className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45"
                              aria-label="Toggle Emergency Medication Kits (E-Kits)"
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                  activeProperty.enable_ekits ? 'translate-x-4.5' : 'translate-x-0.5'
                                }`}
                              />
                            </button>
                          </div>
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          </section>

      {/* Pharmacy Interfaces, HL7 / Mirth Connect, FHIR API & AI Staging Toggles */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Pharmacy Interfaces, HL7 / Mirth Connect, FHIR R4 &amp; AI Staging
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Configure LTC dispensing interfaces (FrameworkLTC, QS/1, PioneerRx), Mirth Connect
              HL7 v2.5.1 feeds, FHIR R4 API endpoints, and mandatory HITL AI staging guardrails.
            </p>
          </div>
          <span
            style={{
              backgroundColor: 'var(--accent-primary-soft)',
              color: 'var(--accent-primary)',
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-2.5 py-1 font-mono text-[10.5px] font-semibold"
          >
            <Radio className="h-3.5 w-3.5" />
            Governed Staging Queue
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {[
            {
              key: 'frameworkLtc',
              label: 'FrameworkLTC / FrameworkECM',
              badge: 'HL7 + NCPDP',
              desc: 'Bi-directional LTC dispensing sync for cycle-fill manifests, STAT orders, and refill receipts.',
              icon: Pill,
              active: connectorState.frameworkLtc,
              onToggle: () => toggleConnector('frameworkLtc', 'FrameworkLTC / FrameworkECM'),
            },
            {
              key: 'qs1RedSail',
              label: 'QS/1 (RedSail) Interface',
              badge: 'NCPDP SCRIPT',
              desc: 'Direct e-prescribing and blister-pack order feed for RedSail QS/1 partner pharmacies.',
              icon: Pill,
              active: connectorState.qs1RedSail,
              onToggle: () => toggleConnector('qs1RedSail', 'QS/1 (RedSail) Interface'),
            },
            {
              key: 'pioneerRx',
              label: 'PioneerRx Connector',
              badge: 'HL7 OMP^O09',
              desc: 'Real-time order ingestion, RxChangeResponse handling, and lot-level stock reconciliation.',
              icon: Pill,
              active: connectorState.pioneerRx,
              onToggle: () => toggleConnector('pioneerRx', 'PioneerRx Connector'),
            },
            {
              key: 'mirthHl7',
              label: 'HL7 v2.5.1 / Mirth Connect',
              badge: 'OMP^O09 · RDE^O11',
              desc: 'SHA-256 hashed Mirth Connect channel with external_message_id idempotency deduplication.',
              icon: Radio,
              active: connectorState.mirthHl7,
              onToggle: () => toggleConnector('mirthHl7', 'HL7 v2.5.1 / Mirth Connect'),
            },
            {
              key: 'fhirApi',
              label: 'FHIR R4 & SMART on FHIR API',
              badge: 'ENABLE_FHIR_API',
              desc: 'Standards-based Patient, Observation, MedicationRequest & wearable telemetry endpoints.',
              icon: Globe2,
              active: featureFlags.ENABLE_FHIR_API,
              onToggle: () => toggleFeatureFlag('ENABLE_FHIR_API'),
            },
            {
              key: 'aiStaging',
              label: 'AI Staging Queue (Mandatory HITL)',
              badge: 'core_ai.staging_queue',
              desc: 'Routes blister-pack OCR & Kno2 referrals into licensed clinician sign-off before chart write.',
              icon: Cpu,
              active: connectorState.aiStagingHitl,
              onToggle: () => toggleConnector('aiStagingHitl', 'AI Staging Queue (HITL)'),
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.key}
                className={`rounded-xl border p-3.5 transition ${
                  item.active
                    ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)]/50'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 opacity-80'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {item.label}
                      </div>
                      <div className="font-mono text-[9.5px] text-[var(--accent-warm)]">
                        {item.badge}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={item.onToggle}
                    style={{
                      backgroundColor: item.active
                        ? 'var(--accent-success)'
                        : 'var(--border-strong)',
                    }}
                    className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer"
                    aria-label={`Toggle ${item.label}`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        item.active ? 'translate-x-4.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
                <p className="mt-2 text-[11px] leading-snug text-[var(--text-secondary)]">
                  {item.desc}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Pharmacy & Refill Routing Settings */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Pharmacy &amp; eMAR Refill Transport Routing
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Select the active refill dispatch channel used by the <strong>Request Refill</strong>{' '}
              button on every eMAR medication row.
            </p>
          </div>
          <span
            style={{
              backgroundColor: 'var(--accent-success-soft)',
              color: 'var(--accent-success)',
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-2.5 py-1 font-mono text-[10.5px] font-semibold"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            TLS 1.3 + Audit Receipt
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {(Object.keys(PHARMACY_TRANSPORTS) as PharmacyTransportId[]).map((tid) => {
            const meta = PHARMACY_TRANSPORTS[tid];
            const isSelected = activeCommunity.pharmacyRouting.transport === tid;
            return (
              <button
                key={tid}
                type="button"
                onClick={() =>
                  updateCommunityPharmacyRouting(activeCommunity.id, { transport: tid })
                }
                className={`rounded-xl border p-3.5 text-left transition cursor-pointer ${
                  isSelected
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    {meta.label}
                  </span>
                  {isSelected && (
                    <CheckCircle2 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                  )}
                </div>
                <div className="mt-1 font-mono text-[9.5px] text-[var(--accent-warm)]">
                  {meta.protocolBadge}
                </div>
                <p className="mt-1.5 text-[11px] text-[var(--text-secondary)] leading-snug">
                  {meta.description}
                </p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              Primary LTC Pharmacy Partner
            </label>
            <input
              type="text"
              value={activeCommunity.pharmacyRouting.partnerName}
              onChange={(e) =>
                updateCommunityPharmacyRouting(activeCommunity.id, {
                  partnerName: e.target.value,
                })
              }
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              Transport Endpoint / eFax Number
            </label>
            <input
              type="text"
              value={activeCommunity.pharmacyRouting.endpointOrFax}
              onChange={(e) =>
                updateCommunityPharmacyRouting(activeCommunity.id, {
                  endpointOrFax: e.target.value,
                })
              }
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        {/* Live Refill Audit Receipts */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
              <Send className="h-3.5 w-3.5 text-[var(--accent-success)]" />
              Recent eMAR Refill Transmission Receipts ({refillAuditEntries.length})
            </span>
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              core_audit.ledger
            </span>
          </div>
          {refillAuditEntries.length === 0 ? (
            <p className="text-[11px] text-[var(--text-secondary)]">
              No refills dispatched yet in this session — click <strong>Request Refill</strong> on
              any medication row inside <strong>EHR › eMAR</strong> to test live routing.
            </p>
          ) : (
            <div className="space-y-1.5">
              {refillAuditEntries.slice(0, 4).map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-[11px]"
                >
                  <span className="text-[var(--text-primary)]">{entry.summary}</span>
                  <span className="font-mono text-[10px] text-[var(--accent-success)] tabular-nums">
                    {entry.timestamp} · {entry.selfHash}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* FAC-Scoped Pharmacy Links Manager (available to standalone communities & single-facility admins) */}
      {resolvedFacilityId && (
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <Link2 className="h-4 w-4 text-[var(--accent-primary)]" />
                Bound Pharmacies (FAC-Scoped) · {activeProperty?.name ?? activeCommunity.name}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Bind or unbind LTC pharmacy accounts directly to this community&apos;s FAC ID.
                Pharmacies only see residents explicitly assigned to them at this facility.
              </p>
            </div>
            <span className="rounded-md border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-300">
              {linkedPharmacies.length} linked
            </span>
          </div>

          {loadingPharmLinks ? (
            <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading bound pharmacies…
            </div>
          ) : linkedPharmacies.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-muted)]">
              No pharmacy accounts bound to this facility yet.
            </div>
          ) : (
            <div className="space-y-2">
              {linkedPharmacies.map((link) => (
                <div
                  key={link.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3.5 py-2.5 text-xs"
                >
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      {link.pharmacy_name}
                      {link.corp_code && (
                        <span className="ml-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {link.corp_code}
                        </span>
                      )}
                    </div>
                    {link.pharmacy_source_code && (
                      <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                        HL7 Source: {link.pharmacy_source_code}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleUnlinkPharmacy(link.pharmacy_org_id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    Unlink
                  </button>
                </div>
              ))}
            </div>
          )}

          {availablePharmacies.length > 0 && (
            <form
              onSubmit={(e) => void handleLinkPharmacy(e)}
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-12 pt-1"
            >
              <div className="sm:col-span-6">
                <select
                  value={selectedPharmOrgId}
                  onChange={(e) => setSelectedPharmOrgId(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  <option value="">Select pharmacy account to bind…</option>
                  {availablePharmacies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.corp_code || p.account_number})
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-4">
                <input
                  type="text"
                  value={pharmacySourceCode}
                  onChange={(e) => setPharmacySourceCode(e.target.value)}
                  placeholder="HL7 source code (optional)"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={!selectedPharmOrgId || savingPharmLink}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {savingPharmLink ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  Bind
                </button>
              </div>
            </form>
          )}
        </section>
      )}
        </>
      )}
    </div>
  );
};
