import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, User } from 'lucide-react';
import {
  fetchCensusResidents,
  fetchVitalDefinitions,
  fetchVitalReadings,
  formatFriendlyApiError,
  type ResidentRead,
  type VitalDefinitionRead,
  type VitalReadingRead,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';

interface VitalsReportsViewProps {
  facilityId: string;
}

/**
 * Resident Vitals Reports / vitals history.
 *
 * Fetches GET /emar/vital-readings joined with GET /emar/vital-definitions so
 * every reading — including custom vitals created via CustomVitalsModal —
 * renders with its name, unit, value, and timestamp.
 */
export function VitalsReportsView({
  facilityId,
}: VitalsReportsViewProps) {
  const { getApiClientContext } = useSymphony();
  const [residents, setResidents] = useState<ResidentRead[]>([]);
  const [definitions, setDefinitions] = useState<VitalDefinitionRead[]>([]);
  const [readings, setReadings] = useState<VitalReadingRead[]>([]);
  const [selectedResidentId, setSelectedResidentId] = useState<string>('');
  const [residentSearch, setResidentSearch] = useState<string>('');
  const [comboboxOpen, setComboboxOpen] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [dataSource, setDataSource] = useState<'live' | 'fallback'>('live');

  const ctx = getApiClientContext();

  useEffect(() => {
    if (!ctx?.authToken) return;
    let cancelled = false;
    fetchCensusResidents({ facility_id: facilityId }, ctx)
      .then((res) => {
        if (!cancelled) setResidents(res.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setResidents([]);
      });
    fetchVitalDefinitions(ctx)
      .then((res) => {
        if (!cancelled) setDefinitions(res.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setDefinitions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [ctx, facilityId]);

  const loadReadings = useCallback(async () => {
    if (!ctx?.authToken || !selectedResidentId) {
      setReadings([]);
      return;
    }
    setError(null);
    try {
      const res = await fetchVitalReadings(selectedResidentId, ctx);
      if (res.source === 'fallback') setDataSource('fallback');
      setReadings(res.data ?? []);
    } catch (err) {
      setError(formatFriendlyApiError(err));
      setReadings([]);
    } finally {
    }
  }, [ctx, selectedResidentId]);

  useEffect(() => {
    void loadReadings();
  }, [loadReadings]);

  const byDef = useMemo(() => {
    const m = new Map<string, VitalDefinitionRead>();
    definitions.forEach((d) => m.set(d.id, d));
    return m;
  }, [definitions]);

  const joined = useMemo(() => {
    return readings.map((r) => {
      const def = byDef.get(r.vital_definition_id);
      return {
        ...r,
        definition: def,
      };
    });
  }, [readings, byDef]);

  const filteredResidents = residents.filter((r) => {
    const q = residentSearch.toLowerCase().trim();
    if (!q) return true;
    const hay = `${r.first_name} ${r.last_name} ${r.mrn} ${r.preferred_name ?? ''}`.toLowerCase();
    return hay.includes(q);
  });

  const formatValue = (r: VitalReadingRead & { definition?: VitalDefinitionRead }) => {
    if (r.value_numeric != null) return r.value_numeric.toString();
    return r.value_text ?? '—';
  };

  const formatUnit = (r: VitalReadingRead & { definition?: VitalDefinitionRead }) => {
    return r.definition?.unit || r.unit || '';
  };

  const formatLabel = (r: VitalReadingRead & { definition?: VitalDefinitionRead }) => {
    return r.definition?.name || r.definition?.code || 'Vital';
  };

  const formatTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-5 py-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <Activity className="h-4 w-4 text-indigo-400" />
            Vitals Reports
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Vital-sign reading history per resident, joined with the
            vital-definitions catalog. Custom vitals appear automatically.
          </p>
        </div>
        {dataSource === 'fallback' && (
          <span className="rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
            Offline preview
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Resident selector */}
      <div className="rounded-xl border border-white/10 bg-[var(--bg-card)] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-[11px] font-medium text-[var(--text-secondary)] shrink-0">
            Resident
          </label>
          <div className="relative w-full sm:w-80">
            <input
              value={residentSearch}
              onChange={(e) => {
                setResidentSearch(e.target.value);
                setComboboxOpen(true);
              }}
              onFocus={() => setComboboxOpen(true)}
              placeholder="Choose a resident…"
              className="w-full rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
            />
            {comboboxOpen && (
              <div className="absolute z-[50] w-full mt-1 rounded-xl border border-white/20 bg-[var(--bg-input)] shadow-xl max-h-60 overflow-y-auto">
                {filteredResidents.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-[var(--text-muted)]">No matching residents</div>
                ) : (
                  filteredResidents.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedResidentId(r.id);
                        setResidentSearch(`${r.first_name} ${r.last_name} · ${r.mrn}`);
                        setComboboxOpen(false);
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-white hover:bg-white/[0.05] border-b border-white/5 last:border-b-0"
                    >
                      {r.preferred_name ? (
                        <>
                          <span className="text-amber-200 font-semibold">
                            &ldquo;{r.preferred_name}&rdquo;
                          </span>{' '}
                          {r.first_name} {r.last_name}
                        </>
                      ) : (
                        <>{r.first_name} {r.last_name}</>
                      )}
                      <span className="ml-1 text-[9px] text-[var(--text-muted)] font-mono">
                        · {r.mrn}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          {selectedResidentId && (
            <button
              type="button"
              onClick={() => {
                setSelectedResidentId('');
                setResidentSearch('');
                setComboboxOpen(false);
              }}
              className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-white"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Readings table */}
      {!selectedResidentId ? (
        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-16 text-center">
          <User className="mx-auto h-8 w-8 text-[var(--text-muted)] opacity-60" />
          <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">
            Select a resident to view vitals history
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-white/10 overflow-hidden">
          <div className="border-b border-white/10 bg-[var(--bg-input)]/50 px-5 py-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider">
                Readings
              </h3>
              <span className="text-[10px] text-[var(--text-muted)]">
                {joined.length} reading(s)
              </span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[10px]">
              <thead>
                <tr className="border-b border-white/10 text-[var(--text-muted)] uppercase tracking-wider">
                  <th className="px-5 py-3 w-48">Vital</th>
                  <th className="px-5 py-3 text-center w-24">Value</th>
                  <th className="px-5 py-3 text-center w-20">Unit</th>
                  <th className="px-5 py-3">Recorded</th>
                  <th className="px-5 py-3 w-32">Order</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {joined.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-[var(--text-muted)]">
                      No vital readings recorded for this resident yet.
                    </td>
                  </tr>
                ) : (
                  joined
                    .slice()
                    .sort((a, b) => {
                      const da = new Date(a.recorded_at).getTime();
                      const db = new Date(b.recorded_at).getTime();
                      return db - da;
                    })
                    .map((r) => (
                      <tr key={r.id} className="hover:bg-white/[0.02]">
                        <td className="px-5 py-3">
                          <div className="font-medium text-white">{formatLabel(r)}</div>
                          <div className="text-[9px] text-[var(--text-muted)]">
                            {r.definition?.code ?? ''}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-center tabular-nums text-white">
                          {formatValue(r)}
                        </td>
                        <td className="px-5 py-3 text-center text-[var(--text-secondary)]">
                          {formatUnit(r)}
                        </td>
                        <td className="px-5 py-3 text-[var(--text-muted)]">
                          {formatTime(r.recorded_at)}
                        </td>
                        <td className="px-5 py-3 text-[var(--text-muted)] text-[9px]">
                          {r.order_id ?? '—'}
                        </td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
