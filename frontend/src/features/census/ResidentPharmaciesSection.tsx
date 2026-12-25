import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Link2, Loader2, Plus, Star, Trash2 } from 'lucide-react';
import {
  assignPharmacyToResident,
  fetchFacilityPharmacies,
  fetchResidentPharmacies,
  formatFriendlyApiError,
  removePharmacyFromResident,
  type FacilityPharmacyLinkRead,
  type ResidentPharmacyLinkRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

interface ResidentPharmaciesSectionProps {
  residentId: string;
  facilityId: string;
}

export const ResidentPharmaciesSection: React.FC<ResidentPharmaciesSectionProps> = ({
  residentId,
  facilityId,
}) => {
  const { getApiClientContext, pushToast } = useSymphony();

  const [assigned, setAssigned] = useState<ResidentPharmacyLinkRead[]>([]);
  const [facilityPharmacies, setFacilityPharmacies] = useState<FacilityPharmacyLinkRead[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedPharmacyOrgId, setSelectedPharmacyOrgId] = useState('');
  const [markPrimary, setMarkPrimary] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const ctx = getApiClientContext();
      const [resPharms, facPharms] = await Promise.all([
        fetchResidentPharmacies(residentId, ctx).catch(() => ({ data: [] as ResidentPharmacyLinkRead[] })),
        fetchFacilityPharmacies(facilityId, ctx).catch(() => ({ data: [] as FacilityPharmacyLinkRead[] })),
      ]);
      setAssigned(resPharms.data);
      setFacilityPharmacies(facPharms.data);
    } finally {
      setLoading(false);
    }
  }, [residentId, facilityId, getApiClientContext]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPharmacyOrgId) return;
    setSaving(true);
    try {
      const res = await assignPharmacyToResident(
        residentId,
        { pharmacy_org_id: selectedPharmacyOrgId, is_primary: markPrimary },
        getApiClientContext()
      );
      setAssigned((prev) => {
        const next = prev
          .filter((p) => p.pharmacy_org_id !== res.data.pharmacy_org_id)
          .map((p) => (markPrimary ? { ...p, is_primary: false } : p));
        return [res.data, ...next];
      });
      setSelectedPharmacyOrgId('');
      setMarkPrimary(false);
      pushToast({
        title: `Assigned ${res.data.pharmacy_name}`,
        detail: res.data.is_primary ? 'Set as primary pharmacy for resident' : 'Pharmacy granted access to resident',
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to assign pharmacy',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (pharmacyOrgId: string) => {
    try {
      await removePharmacyFromResident(residentId, pharmacyOrgId, getApiClientContext());
      setAssigned((prev) => prev.filter((p) => p.pharmacy_org_id !== pharmacyOrgId));
      pushToast({
        title: 'Pharmacy removed',
        detail: 'Pharmacy no longer has access to this resident.',
        tone: 'amber',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to remove pharmacy',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    }
  };

  const unassignedOptions = facilityPharmacies.filter(
    (fp) => !assigned.some((a) => a.pharmacy_org_id === fp.pharmacy_org_id)
  );

  return (
    <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
          <Building2 className="h-3.5 w-3.5 text-indigo-300" />
          Assigned Pharmacies ({assigned.length})
        </div>
        <span className="text-[10.5px] text-slate-500">
          Multi-pharmacy · Auto-linked on order match
        </span>
      </div>

      {loading ? (
        <div className="py-3 text-center text-xs text-slate-500">
          <Loader2 className="mx-auto h-4 w-4 animate-spin" />
        </div>
      ) : assigned.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 px-3 py-3 text-center text-xs text-slate-500">
          No pharmacies assigned yet. Assign one below or link an inbound pharmacy order.
        </div>
      ) : (
        <div className="space-y-1.5">
          {assigned.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.025] px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <Link2 className="h-3.5 w-3.5 text-indigo-300 shrink-0" />
                <span className="font-semibold text-slate-100 truncate">{p.pharmacy_name}</span>
                {p.corp_code && (
                  <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    {p.corp_code}
                  </span>
                )}
                {p.is_primary && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                    <Star className="h-2.5 w-2.5" />
                    Primary
                  </span>
                )}
                <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-indigo-300">
                  {p.assignment_source === 'auto_order_match' ? 'Auto-Linked' : 'Manual'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleRemove(p.pharmacy_org_id)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/15 cursor-pointer shrink-0"
              >
                <Trash2 className="h-3 w-3" />
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      {unassignedOptions.length > 0 && (
        <form onSubmit={(e) => void handleAssign(e)} className="flex flex-wrap items-center gap-2 pt-1">
          <select
            value={selectedPharmacyOrgId}
            onChange={(e) => setSelectedPharmacyOrgId(e.target.value)}
            className="min-w-[180px] flex-1 rounded-lg border border-white/10 bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">Assign facility pharmacy…</option>
            {unassignedOptions.map((fp) => (
              <option key={fp.pharmacy_org_id} value={fp.pharmacy_org_id}>
                {fp.pharmacy_name} {fp.corp_code ? `(${fp.corp_code})` : ''}
              </option>
            ))}
          </select>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={markPrimary}
              onChange={(e) => setMarkPrimary(e.target.checked)}
              className="h-3.5 w-3.5 accent-indigo-500"
            />
            Primary
          </label>
          <button
            type="submit"
            disabled={saving || !selectedPharmacyOrgId}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
            Assign
          </button>
        </form>
      )}
    </section>
  );
};
