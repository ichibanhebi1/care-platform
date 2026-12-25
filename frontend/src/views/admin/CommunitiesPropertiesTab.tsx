import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  ArrowRightLeft,
  Building2,
  Link2,
  Loader2,
  MapPin,
  Plus,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  assignFacilityToCorp,
  detachFacilityToStandalone,
  fetchFacilityPharmacies,
  fetchOrgFacilities,
  fetchPlatformOrganizations,
  formatFriendlyApiError,
  linkPharmacyToFacility,
  unlinkPharmacyFromFacility,
  type FacilityPharmacyLinkRead,
  type OrgFacilityRead,
  type PlatformOrganizationRead,
  type PropertyRead,
} from '../../api';
import { AddPropertyModal, ArchivePropertyModal } from '../../features/census/CensusActionModals';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';
import { InviteCommunityPanel } from '../../features/platform/CorpAffiliationPanel';

interface CommunitiesPropertiesTabProps {
  orgId: string;
  orgName?: string | null;
  corpCode?: string | null;
  onFacilityCreated?: (fac: OrgFacilityRead) => void;
}


function facilityToPropertyRead(fac: OrgFacilityRead): PropertyRead {
  return {
    id: fac.id,
    org_id: fac.org_id,
    name: fac.name,
    fac_code: fac.fac_code ?? null,
    property_type: fac.property_type,
    clinical_enabled: fac.clinical_enabled,
    address_line1: fac.address_line1 ?? null,
    address_line2: null,
    city: fac.city ?? null,
    state: fac.state ?? null,
    postal_code: fac.zip_code ?? null,
    phone: fac.phone ?? null,
    email: fac.email ?? null,
    timezone: fac.timezone || 'America/Denver',
    is_active: fac.is_active,
    created_at: fac.created_at ?? '',
    updated_at: fac.created_at ?? '',
  };
}

export const CommunitiesPropertiesTab: React.FC<CommunitiesPropertiesTabProps> = ({
  orgId,
  orgName,
  corpCode,
  onFacilityCreated,
}) => {
  const {
    getApiClientContext,
    platformOrganizations,
    refreshAssignedProperties,
    refreshPlatformOrganizations,
    refreshStandaloneCommunities,
    pushToast,
  } = useSymphony();
  const { isPlatformStaff, profile: liveProfile } = useLiveAuth();
  const canTransferOrDetach =
    isPlatformStaff ||
    ['corp_admin', 'org_admin', 'super_admin', 'platform_super_admin'].includes(
      (liveProfile?.active_role ?? '').toLowerCase()
    );

  const [facilities, setFacilities] = useState<OrgFacilityRead[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [addPropertyOpen, setAddPropertyOpen] = useState(false);
  const [archivePropertyFac, setArchivePropertyFac] = useState<OrgFacilityRead | null>(null);

  // Per-facility pharmacy linking state
  const [managingPharmFac, setManagingPharmFac] = useState<OrgFacilityRead | null>(null);
  const [linkedPharmacies, setLinkedPharmacies] = useState<FacilityPharmacyLinkRead[]>([]);
  const [availablePharmacies, setAvailablePharmacies] = useState<PlatformOrganizationRead[]>([]);
  const [selectedPharmOrgId, setSelectedPharmOrgId] = useState('');
  const [pharmacySourceCode, setPharmacySourceCode] = useState('');
  const [loadingPharm, setLoadingPharm] = useState(false);
  const [savingPharm, setSavingPharm] = useState(false);

  // Transfer Corp / Detach to Independent modal state
  const [transferringFac, setTransferringFac] = useState<OrgFacilityRead | null>(null);
  const [targetCorpId, setTargetCorpId] = useState('');
  const [lifecycleNote, setLifecycleNote] = useState('');
  const [detachingFac, setDetachingFac] = useState<OrgFacilityRead | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);

  const otherCorps = platformOrganizations.filter(
    (o) => o.is_corporation !== false && o.id !== orgId
  );

  const handleConfirmTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferringFac || !targetCorpId) return;
    setLifecycleBusy(true);
    try {
      const res = await assignFacilityToCorp(
        transferringFac.id,
        { corp_id: targetCorpId, reason_note: lifecycleNote.trim() || null },
        getApiClientContext()
      );
      setFacilities((prev) => prev.filter((f) => f.id !== transferringFac.id));
      await Promise.all([
        refreshAssignedProperties(),
        refreshPlatformOrganizations(),
        refreshStandaloneCommunities(),
      ]);
      pushToast({
        title: `Transferred ${res.data.name}`,
        detail: `${res.data.fac_code ?? 'FAC ID'} → ${res.data.target_corp_name} (${res.data.corp_code ?? 'CORP'})`,
        tone: 'matcha',
      });
      setTransferringFac(null);
      setLifecycleNote('');
    } catch (err) {
      pushToast({
        title: 'Unable to transfer community',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setLifecycleBusy(false);
    }
  };

  const handleConfirmDetach = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detachingFac) return;
    setLifecycleBusy(true);
    try {
      const res = await detachFacilityToStandalone(
        detachingFac.id,
        lifecycleNote.trim() || null,
        getApiClientContext()
      );
      setFacilities((prev) => prev.filter((f) => f.id !== detachingFac.id));
      await Promise.all([
        refreshAssignedProperties(),
        refreshPlatformOrganizations(),
        refreshStandaloneCommunities(),
      ]);
      pushToast({
        title: `Detached ${res.data.name}`,
        detail: `${res.data.fac_code ?? 'FAC ID'} is now an Independent Community (no CORP ID).`,
        tone: 'amber',
      });
      setDetachingFac(null);
      setLifecycleNote('');
    } catch (err) {
      pushToast({
        title: 'Unable to detach community',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setLifecycleBusy(false);
    }
  };

  const loadFacilities = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOrgFacilities(orgId, getApiClientContext());
      setFacilities(res.data);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load communities & properties.'));
    } finally {
      setLoading(false);
    }
  }, [orgId, getApiClientContext]);

  useEffect(() => {
    void loadFacilities();
  }, [loadFacilities]);

  const openPharmacyManager = async (fac: OrgFacilityRead) => {
    setManagingPharmFac(fac);
    setLoadingPharm(true);
    setSelectedPharmOrgId('');
    setPharmacySourceCode('');
    try {
      const ctx = getApiClientContext();
      const [linksRes, orgsRes] = await Promise.all([
        fetchFacilityPharmacies(fac.id, ctx),
        fetchPlatformOrganizations(ctx).catch(() => ({ data: [] as PlatformOrganizationRead[], source: 'fallback' as const })),
      ]);
      setLinkedPharmacies(linksRes.data);
      setAvailablePharmacies(
        orgsRes.data.filter((o) => o.org_type === 'pharmacy' || o.org_type === 'ltc_pharmacy')
      );
    } catch (err) {
      pushToast({
        title: 'Unable to load facility pharmacies',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setLoadingPharm(false);
    }
  };

  const handleLinkPharmacy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managingPharmFac || !selectedPharmOrgId) return;
    setSavingPharm(true);
    try {
      const res = await linkPharmacyToFacility(
        managingPharmFac.id,
        {
          pharmacy_org_id: selectedPharmOrgId,
          pharmacy_source_code: pharmacySourceCode.trim() || null,
        },
        getApiClientContext()
      );
      setLinkedPharmacies((prev) => {
        const filtered = prev.filter((l) => l.pharmacy_org_id !== res.data.pharmacy_org_id);
        return [...filtered, res.data];
      });
      setSelectedPharmOrgId('');
      setPharmacySourceCode('');
      pushToast({
        title: `Linked ${res.data.pharmacy_name}`,
        detail: `Bound to ${managingPharmFac.fac_code ?? managingPharmFac.name} (FAC-scoped only)`,
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to link pharmacy',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setSavingPharm(false);
    }
  };

  const handleUnlinkPharmacy = async (pharmacyOrgId: string) => {
    if (!managingPharmFac) return;
    try {
      await unlinkPharmacyFromFacility(managingPharmFac.id, pharmacyOrgId, getApiClientContext());
      setLinkedPharmacies((prev) => prev.filter((l) => l.pharmacy_org_id !== pharmacyOrgId));
      pushToast({
        title: 'Pharmacy unlinked',
        detail: `Removed from ${managingPharmFac.fac_code ?? managingPharmFac.name}.`,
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {orgName ? `${orgName} — Communities & Properties` : 'Communities & Properties'}
            </h3>
            {corpCode && (
              <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-200">
                {corpCode}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Manage all Communities &amp; Properties (FAC IDs) under this Corporation. Pharmacies and
            community staff bind strictly at the FAC ID level.
          </p>
        </div>

        {canTransferOrDetach && (
          <button
            type="button"
            onClick={() => setAddPropertyOpen(true)}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Property
          </button>
        )}
      </div>

      <InviteCommunityPanel onTransferred={() => void loadFacilities()} />

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <tr>
              <th className="px-4 py-3">Community / Property</th>
              <th className="px-4 py-3">FAC ID</th>
              <th className="px-4 py-3">Mode</th>
              <th className="px-4 py-3">Location</th>
              <th className="px-4 py-3 text-right">Pharmacy Links</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {loading && facilities.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                  <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
                  Loading facilities…
                </td>
              </tr>
            ) : facilities.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                  No communities or properties added yet. Click <strong>Add Property</strong> to create the first FAC ID.
                </td>
              </tr>
            ) : (
              facilities.map((fac) => (
                <tr key={fac.id} className="hover:bg-[var(--bg-subtle)]/50">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <Building2 className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                      <span>{fac.name}</span>
                    </div>
                    <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                      {fac.property_type.replace(/_/g, ' ')}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded-md border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-200">
                      {fac.fac_code ?? 'FAC-PENDING'}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                        fac.clinical_enabled
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-indigo-500/15 text-indigo-300'
                      }`}
                    >
                      {fac.clinical_enabled ? 'Clinical + Property' : 'Residential'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-[var(--text-secondary)] space-y-1">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-[var(--text-muted)]" />
                      {[fac.city, fac.state].filter(Boolean).join(', ') || '—'}
                    </span>
                    <div>
                      <select
                        value={fac.timezone || 'America/Denver'}
                        onChange={(e) => {
                          const nextTz = e.target.value;
                          const ctx = getApiClientContext();
                          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                          if (ctx.authToken) headers.Authorization = `Bearer ${ctx.authToken}`;
                          void fetch(`/api/v1/facilities/${encodeURIComponent(fac.id)}/modules`, {
                            method: 'PATCH',
                            headers,
                            body: JSON.stringify({ timezone: nextTz }),
                          })
                            .then((r) => {
                              if (!r.ok) throw new Error(`HTTP ${r.status}`);
                              setFacilities((prev) =>
                                prev.map((f) => (f.id === fac.id ? { ...f, timezone: nextTz } : f))
                              );
                              void refreshAssignedProperties();
                              pushToast({
                                title: 'Timezone Updated',
                                detail: `${fac.name} → ${nextTz}`,
                                tone: 'matcha',
                              });
                            })
                            .catch((err) =>
                              pushToast({
                                title: 'Unable to update timezone',
                                detail: formatFriendlyApiError(err),
                                tone: 'coral',
                              })
                            );
                        }}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                        title="Facility IANA Timezone"
                      >
                        <option value="America/Boise">America/Boise (MT)</option>
                        <option value="America/Denver">America/Denver (MT)</option>
                        <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
                        <option value="America/Phoenix">America/Phoenix (MST)</option>
                        <option value="America/Chicago">America/Chicago (CT)</option>
                        <option value="America/New_York">America/New_York (ET)</option>
                        <option value="America/Anchorage">America/Anchorage (AKT)</option>
                        <option value="Pacific/Honolulu">Pacific/Honolulu (HST)</option>
                      </select>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => void openPharmacyManager(fac)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
                      >
                        <Link2 className="h-3 w-3 text-indigo-300" />
                        Pharmacies
                      </button>
                      {isPlatformStaff && otherCorps.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setTransferringFac(fac);
                            setTargetCorpId(otherCorps[0]?.id ?? '');
                            setLifecycleNote('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-200 hover:bg-indigo-500/20 cursor-pointer"
                          title="Transfer facility to another corporation"
                        >
                          <ArrowRightLeft className="h-3 w-3" />
                          Transfer Corp
                        </button>
                      )}
                      {canTransferOrDetach && (
                        <button
                          type="button"
                          onClick={() => setArchivePropertyFac(fac)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                          title="Archive Property"
                        >
                          <Archive className="h-3 w-3" />
                          Archive Property
                        </button>
                      )}
                      {canTransferOrDetach && (
                        <button
                          type="button"
                          onClick={() => {
                            setDetachingFac(fac);
                            setLifecycleNote('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                          title="Detach into an Independent Community (no CORP ID)"
                        >
                          <Unlink className="h-3 w-3" />
                          Detach
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {managingPharmFac && (
        <div className="rounded-2xl border border-[var(--accent-primary)]/35 bg-[var(--bg-card)] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <span>Linked Pharmacies — {managingPharmFac.name}</span>
                {managingPharmFac.fac_code && (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    {managingPharmFac.fac_code}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Pharmacy accounts linked here can only access residents explicitly assigned to them inside this FAC ID.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setManagingPharmFac(null)}
              className="rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={(e) => void handleLinkPharmacy(e)} className="flex flex-wrap items-end gap-2">
            <div className="min-w-[220px] flex-1">
              <label className="mb-1 block text-[10.5px] text-[var(--text-secondary)]">
                Pharmacy Account
              </label>
              <select
                required
                value={selectedPharmOrgId}
                onChange={(e) => setSelectedPharmOrgId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              >
                <option value="">Select pharmacy account…</option>
                {availablePharmacies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.corp_code ?? p.account_number ?? 'PHARM'})
                  </option>
                ))}
              </select>
            </div>
            <div className="w-48">
              <label className="mb-1 block text-[10.5px] text-[var(--text-secondary)]">
                HL7 / Source Code (optional)
              </label>
              <input
                type="text"
                value={pharmacySourceCode}
                onChange={(e) => setPharmacySourceCode(e.target.value)}
                placeholder="e.g., FrameworkLTC"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </div>
            <button
              type="submit"
              disabled={savingPharm || !selectedPharmOrgId}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
            >
              {savingPharm ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Link to FAC
            </button>
          </form>

          {loadingPharm ? (
            <div className="py-3 text-center text-xs text-[var(--text-muted)]">Loading linked pharmacies…</div>
          ) : linkedPharmacies.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-3 text-center text-xs text-[var(--text-muted)]">
              No pharmacies linked to this FAC ID yet.
            </div>
          ) : (
            <div className="space-y-1.5">
              {linkedPharmacies.map((l) => (
                <div
                  key={l.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">{l.pharmacy_name}</span>
                    {l.corp_code && (
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        {l.corp_code}
                      </span>
                    )}
                    {l.pharmacy_source_code && (
                      <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                        HL7: {l.pharmacy_source_code}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleUnlinkPharmacy(l.pharmacy_org_id)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    Unlink
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Transfer to Another Corporation Modal */}
      {transferringFac && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--bg-scrim)] p-4 backdrop-blur-sm"
          onClick={() => setTransferringFac(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleConfirmTransfer(e)}
            className="w-full max-w-md rounded-2xl border border-[var(--accent-primary)]/35 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                  <ArrowRightLeft className="h-4 w-4 text-indigo-400" />
                  Transfer to Another Corporation
                </h3>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  Move <strong className="text-[var(--text-primary)]">{transferringFac.name}</strong> ({transferringFac.fac_code}) and all facility-scoped residents, orders, staff, and stations to a new CORP ID. Facility AI overrides reset cleanly to the target Corp default.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferringFac(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  Target Corporation
                </label>
                <select
                  required
                  value={targetCorpId}
                  onChange={(e) => setTargetCorpId(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  {otherCorps.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.corp_code || c.account_number})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  Reason / Audit Note (Optional)
                </label>
                <input
                  type="text"
                  value={lifecycleNote}
                  onChange={(e) => setLifecycleNote(e.target.value)}
                  placeholder="e.g., Acquisition or portfolio realignment"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTransferringFac(null)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={lifecycleBusy || !targetCorpId}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
              >
                {lifecycleBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm Transfer
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Detach to Independent Community Modal */}
      {detachingFac && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--bg-scrim)] p-4 backdrop-blur-sm"
          onClick={() => setDetachingFac(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleConfirmDetach(e)}
            className="w-full max-w-md rounded-2xl border border-[var(--accent-warm)]/35 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                  <Unlink className="h-4 w-4 text-amber-400" />
                  Detach to Independent Community
                </h3>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  Provisions a fresh standalone tenant container (no CORP ID) for{' '}
                  <strong className="text-[var(--text-primary)]">{detachingFac.name}</strong> ({detachingFac.fac_code}). All residents, orders, staff, and carts move cleanly and it will appear under <strong>Independent Communities</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetachingFac(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                Reason / Audit Note (Optional)
              </label>
              <input
                type="text"
                value={lifecycleNote}
                onChange={(e) => setLifecycleNote(e.target.value)}
                placeholder="e.g., Spun off as standalone operator"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDetachingFac(null)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={lifecycleBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
              >
                {lifecycleBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Detach Community
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Add Property Modal (resident toolbar removed; lifecycle lives at corp/org level) */}
      <AddPropertyModal
        open={addPropertyOpen}
        onClose={() => setAddPropertyOpen(false)}
        onCreated={(prop) => {
          setFacilities((prev) =>
            prev.some((f) => f.id === prop.id)
              ? prev
              : [
                  ...prev,
                  {
                    id: prop.id,
                    org_id: prop.org_id,
                    name: prop.name,
                    fac_code: prop.fac_code,
                    property_type: prop.property_type,
                    clinical_enabled: prop.clinical_enabled,
                    address_line1: prop.address_line1,
                    city: prop.city,
                    state: prop.state,
                    zip_code: prop.postal_code,
                    phone: prop.phone,
                    email: prop.email,
                    timezone: prop.timezone,
                    is_active: prop.is_active,
                    created_at: prop.created_at,
                  },
                ]
          );
          onFacilityCreated?.({
            id: prop.id,
            org_id: prop.org_id,
            name: prop.name,
            fac_code: prop.fac_code,
            property_type: prop.property_type,
            clinical_enabled: prop.clinical_enabled,
            address_line1: prop.address_line1,
            city: prop.city,
            state: prop.state,
            zip_code: prop.postal_code,
            phone: prop.phone,
            email: prop.email,
            timezone: prop.timezone,
            is_active: prop.is_active,
            created_at: prop.created_at,
          });
          void refreshAssignedProperties();
        }}
      />

      <ArchivePropertyModal
        open={Boolean(archivePropertyFac)}
        property={archivePropertyFac ? facilityToPropertyRead(archivePropertyFac) : null}
        onClose={() => setArchivePropertyFac(null)}
        onArchived={(archivedId) => {
          setFacilities((prev) => prev.filter((f) => f.id !== archivedId));
          void refreshAssignedProperties();
        }}
      />
    </div>
  );
};