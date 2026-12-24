import React, { useCallback, useEffect, useState } from 'react';
import { safeRandomUUID } from '../../utils/uuid';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Download,
  FileText,
  Printer,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  downloadCsvFile,
  fetchControlledSubstanceReport,
  fetchExceptionReport,
  fetchMissedVariancesReport,
  fetchMonthlyMarReport,
  fetchPrnEffectivenessReport,
  fetchVitalsReport,
  formatFriendlyApiError,
  recordEmarAdministration,
  type ControlledSubstanceReportRead,
  type EmarAdminStatus,
  type ExceptionReportRead,
  type MissedVarianceRow,
  type MissedVariancesReportRead,
  type MonthlyMarReportRead,
  type PrnEffectivenessReportRead,
  type ResidentRead,
  type VitalsReportRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import { SearchableResidentCombobox } from '../../components/SearchableResidentCombobox';

type ReportTabId = 'monthly-mar' | 'exceptions' | 'prn' | 'controlled' | 'vitals' | 'missed-variances';

interface EmarReportsPanelProps {
  facilityId: string;
  residents: ResidentRead[];
}

function isoDateOffset(daysOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

function cellCodeStyle(code: string): string {
  switch (code) {
    case 'G':
      return 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200';
    case 'PRN':
      return 'border-sky-500/35 bg-sky-500/15 text-sky-200';
    case 'H':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-200';
    case 'R':
      return 'border-rose-500/40 bg-rose-500/15 text-rose-200';
    case 'M':
    case 'L':
      return 'border-slate-500/40 bg-slate-500/20 text-slate-200';
    default:
      return 'border-white/10 bg-white/[0.04] text-[var(--text-secondary)]';
  }
}

export const EmarReportsPanel: React.FC<EmarReportsPanelProps> = ({
  facilityId,
  residents,
}) => {
  const { getApiClientContext, activeStaff, pushToast, stationsAndCarts } = useSymphony();
  const { profile: liveProfile } = useLiveAuth();
  const now = new Date();

  const [reportTab, setReportTab] = useState<ReportTabId>('monthly-mar');
  const [year, setYear] = useState<number>(now.getFullYear());
  const [month, setMonth] = useState<number>(now.getMonth() + 1);
  const [startDate, setStartDate] = useState<string>(() => isoDateOffset(-30));
  const [endDate, setEndDate] = useState<string>(() => isoDateOffset(0));
  const [residentId, setResidentId] = useState<string>('');
  const [selectedCartFilter, setSelectedCartFilter] = useState<string>('');
  const [varianceType, setVarianceType] = useState<'all' | 'hole' | 'missed' | 'timing_variance'>('all');

  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [monthlyMar, setMonthlyMar] = useState<MonthlyMarReportRead | null>(null);
  const [exceptions, setExceptions] = useState<ExceptionReportRead | null>(null);
  const [prnReport, setPrnReport] = useState<PrnEffectivenessReportRead | null>(null);
  const [controlledReport, setControlledReport] = useState<ControlledSubstanceReportRead | null>(null);
  const [vitalsReport, setVitalsReport] = useState<VitalsReportRead | null>(null);
  const [missedReport, setMissedReport] = useState<MissedVariancesReportRead | null>(null);

  // Inline Late Entry resolution state for open MAR holes (Admin / DON only)
  const [resolvingHole, setResolvingHole] = useState<MissedVarianceRow | null>(null);
  const [lateStatus, setLateStatus] = useState<EmarAdminStatus>('missed');
  const [lateReasonCode, setLateReasonCode] = useState<string>('Charting omission');
  const [lateReason, setLateReason] = useState<string>('Charting omission');
  const [resolvingBusy, setResolvingBusy] = useState<boolean>(false);

  // Interactive Monthly MAR cell detail popover state
  const [marDetailOpen, setMarDetailOpen] = useState(false);
  const [marDetailLoading, setMarDetailLoading] = useState(false);
  const [marDetail, setMarDetail] = useState<Record<string, unknown> | null>(null);
  const [marDetailFallback, setMarDetailFallback] = useState<{ status: string; initials: string; name: string; notes?: string | null; hold?: string | null } | null>(null);

  const canResolveVariances = (() => {
    const role = String(liveProfile?.platform_role || liveProfile?.active_role || '').trim().toLowerCase();
    return [
      'platform_super_admin',
      'corp_admin',
      'org_admin',
      'super_admin',
      'executive_director',
      'don',
      'director_nursing',
      'clinical_director',
    ].includes(role);
  })();

  const openMarCellDetail = async (cell: { id?: string; administration_id?: string; status: string; initials: string; administered_by_name: string; notes?: string | null; hold_reason?: string | null }) => {
    const adminId = cell.administration_id || cell.id;
    setMarDetailFallback({
      status: cell.status,
      initials: cell.initials,
      name: cell.administered_by_name,
      notes: cell.notes,
      hold: cell.hold_reason,
    });
    setMarDetail(null);
    setMarDetailOpen(true);
    if (!adminId) return;
    setMarDetailLoading(true);
    try {
      const ctx = getApiClientContext();
      const headers: Record<string, string> = {};
      if (ctx.authToken) headers.Authorization = `Bearer ${ctx.authToken}`;
      const res = await fetch(`/api/v1/emar/administrations/${encodeURIComponent(adminId)}`, { headers });
      if (res.ok) {
        setMarDetail((await res.json()) as Record<string, unknown>);
      }
    } catch {
      // fall back cleanly to cell summary metadata
    } finally {
      setMarDetailLoading(false);
    }
  };

  const loadReport = useCallback(async () => {
    const ctx = getApiClientContext();
    if (!ctx?.authToken) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const resFilter = residentId || null;
      if (reportTab === 'monthly-mar') {
        const r = await fetchMonthlyMarReport(
          { year, month, resident_id: resFilter, facility_id: facilityId },
          ctx
        );
        setMonthlyMar(r.data);
      } else if (reportTab === 'exceptions') {
        const r = await fetchExceptionReport(
          { start_date: startDate, end_date: endDate, resident_id: resFilter, facility_id: facilityId },
          ctx
        );
        setExceptions(r.data);
      } else if (reportTab === 'prn') {
        const r = await fetchPrnEffectivenessReport(
          { start_date: startDate, end_date: endDate, resident_id: resFilter, facility_id: facilityId },
          ctx
        );
        setPrnReport(r.data);
      } else if (reportTab === 'controlled') {
        const r = await fetchControlledSubstanceReport(
          { start_date: startDate, end_date: endDate, resident_id: resFilter, facility_id: facilityId },
          ctx
        );
        setControlledReport(r.data);
      } else if (reportTab === 'vitals') {
        const r = await fetchVitalsReport(
          { start_date: startDate, end_date: endDate, resident_id: resFilter, facility_id: facilityId },
          ctx
        );
        setVitalsReport(r.data);
      } else if (reportTab === 'missed-variances') {
        const isStation = selectedCartFilter.startsWith('station:');
        const isCart = selectedCartFilter.startsWith('cart:');
        const r = await fetchMissedVariancesReport(
          {
            start_date: startDate,
            end_date: endDate,
            resident_id: resFilter,
            med_cart_id: isCart ? selectedCartFilter.slice(5) : null,
            station_id: isStation ? selectedCartFilter.slice(8) : null,
            variance_type: varianceType,
            facility_id: facilityId,
          },
          ctx
        );
        setMissedReport(r.data);
      }
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err, 'Unable to load clinical report.'));
    } finally {
      setLoading(false);
    }
  }, [reportTab, year, month, startDate, endDate, residentId, selectedCartFilter, varianceType, facilityId, getApiClientContext]);

  const handleResolveHole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvingHole || !lateReason.trim()) return;
    setResolvingBusy(true);
    try {
      const scheduledIso = `${resolvingHole.scheduled_date}T${resolvingHole.scheduled_time}:00Z`;
      await recordEmarAdministration(
        {
          order_id: resolvingHole.order_id,
          order_part_id: resolvingHole.order_part_id ?? null,
          scheduled_time: scheduledIso,
          idempotency_key: safeRandomUUID(),
          status: lateStatus,
          is_late_entry: true,
          late_entry_reason: lateReason.trim(),
          notes: `Late Entry resolution: ${lateReason.trim()}`,
          administered_by: liveProfile?.id ?? '00000000-0000-0000-0000-000000000001',
          administered_by_name: liveProfile?.full_name ?? activeStaff.name,
          client_recorded_at: new Date().toISOString(),
          offline_recorded: false,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'MAR hole resolved (Late Entry)',
        detail: `${resolvingHole.resident_name} · ${resolvingHole.medication_name} (${lateStatus})`,
        tone: 'matcha',
      });
      setResolvingHole(null);
      setLateReason('');
      await loadReport();
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err, 'Unable to record Late Entry.'));
    } finally {
      setResolvingBusy(false);
    }
  };

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const handleExportCsv = () => {
    if (reportTab === 'monthly-mar' && monthlyMar) {
      const days = Array.from({ length: monthlyMar.days_in_month }, (_, i) => i + 1);
      const headers = ['Resident', 'MRN', 'Medication', 'Strength', 'Time', ...days.map((d) => `Day ${d}`)];
      const rows = monthlyMar.rows.map((r) => [
        r.resident_name,
        r.resident_mrn ?? '',
        r.medication_name,
        r.strength ?? '',
        r.scheduled_time,
        ...days.map((d) => {
          const cell = r.cells[String(d)];
          return cell ? `${cell.code} (${cell.initials})` : '';
        }),
      ]);
      downloadCsvFile(`monthly-mar-${year}-${String(month).padStart(2, '0')}.csv`, headers, rows);
    } else if (reportTab === 'exceptions' && exceptions) {
      downloadCsvFile(
        `emar-exceptions-${startDate}-to-${endDate}.csv`,
        ['Timestamp', 'Resident', 'MRN', 'Medication', 'Status', 'Hold Tripped', 'Override', 'Override Reason', 'Clinician', 'Notes'],
        exceptions.items.map((i) => [
          i.administered_at,
          i.resident_name,
          i.resident_mrn ?? '',
          `${i.medication_name} ${i.strength ?? ''}`.trim(),
          i.status,
          i.hold_rule_tripped ? 'Yes' : 'No',
          i.hold_rule_overridden ? 'Yes' : 'No',
          i.hold_override_reason ?? '',
          i.administered_by_name,
          i.notes ?? '',
        ])
      );
    } else if (reportTab === 'prn' && prnReport) {
      downloadCsvFile(
        `prn-effectiveness-${startDate}-to-${endDate}.csv`,
        ['Administered At', 'Resident', 'MRN', 'Medication', 'Indication', 'Baseline', 'Follow-Up Due', 'Follow-Up At', 'Outcome', 'Follow-Up Score', 'Overdue', 'Note'],
        prnReport.items.map((i) => [
          i.administered_at,
          i.resident_name,
          i.resident_mrn ?? '',
          i.medication_name,
          i.prn_reason ?? '',
          i.prn_baseline_score ?? '',
          i.prn_followup_due_at ?? '',
          i.prn_followup_at ?? '',
          i.prn_followup_outcome ?? 'pending',
          i.prn_followup_score ?? '',
          i.is_overdue ? 'Yes' : 'No',
          i.prn_followup_note ?? '',
        ])
      );
    } else if (reportTab === 'controlled' && controlledReport) {
      downloadCsvFile(
        `controlled-substances-${startDate}-to-${endDate}.csv`,
        ['Timestamp', 'Resident', 'MRN', 'Medication', 'DEA', 'Rx #', 'Dose', 'Administered By', 'Witness', 'Witnessed At', 'Waste Qty', 'Waste Reason'],
        controlledReport.administrations.map((i) => [
          i.administered_at,
          i.resident_name,
          i.resident_mrn ?? '',
          i.medication_name,
          i.dea_schedule ?? '',
          i.rx_number ?? '',
          i.dose_given ?? '',
          i.administered_by_name,
          i.witness_name ?? '',
          i.witnessed_at ?? '',
          i.waste_quantity ?? '',
          i.waste_reason ?? '',
        ])
      );
      } else if (reportTab === 'vitals' && vitalsReport) {
      downloadCsvFile(
        `vitals-report-${startDate}-to-${endDate}.csv`,
        ['Recorded At', 'Resident', 'MRN', 'Vital', 'Code', 'Value', 'Unit', 'Composite BP', 'Medication', 'Notes'],
        vitalsReport.items.map((i) => [
          i.recorded_at,
          i.resident_name,
          i.resident_mrn ?? '',
          i.vital_name,
          i.vital_code,
          i.value_numeric ?? i.value_text ?? '',
          i.unit ?? '',
          i.bp_display ?? '',
          i.medication_name ?? '',
          i.notes ?? '',
        ])
      );
    } else if (reportTab === 'missed-variances' && missedReport) {
      downloadCsvFile(
        `missed-variances-${startDate}-to-${endDate}.csv`,
        ['Variance Type', 'Date', 'Scheduled Time', 'Resident', 'MRN', 'Medication', 'Rx #', 'Administered At', 'Minutes Variance', 'Clinician', 'Reason'],
        missedReport.rows.map((r) => [
          r.variance_type,
          r.scheduled_date,
          r.scheduled_time,
          r.resident_name,
          r.mrn ?? '',
          r.medication_name,
          r.rx_number ?? '',
          r.administered_at ?? '',
          r.minutes_variance ?? '',
          r.clinician_name ?? '',
          r.reason ?? '',
        ])
      );
    }
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4">
      {/* Report Switcher + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'monthly-mar', label: 'Monthly MAR Grid', icon: Calendar },
              { id: 'exceptions', label: 'Exceptions & Hold Overrides', icon: AlertTriangle },
              { id: 'prn', label: 'PRN Effectiveness', icon: Sparkles },
              { id: 'controlled', label: 'Controlled & Waste', icon: ShieldAlert },
              { id: 'vitals', label: 'Vitals Report', icon: Activity },
              { id: 'missed-variances', label: 'Missed Meds / Variances', icon: AlertTriangle },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = reportTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setReportTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  active
                    ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100'
                    : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={() => void loadReport()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-white cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-white cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-end gap-3 border-t border-white/[0.06] pt-3 text-xs print:hidden">
        <div>
          <label className="block text-[10.5px] text-[var(--text-muted)] mb-1">Resident</label>
          <SearchableResidentCombobox
            value={residentId}
            onChange={setResidentId}
            allLabel="All Residents"
            options={residents.map((r) => ({
              id: r.id,
              label: `${r.first_name} ${r.last_name}`.trim(),
              sublabel: r.mrn ?? undefined,
              searchText: `${r.first_name} ${r.last_name} ${r.preferred_name ?? ''} ${r.mrn ?? ''}`,
            }))}
          />
        </div>

        {reportTab === 'monthly-mar' ? (
          <>
            <div>
              <label className="block text-[10.5px] text-[var(--text-muted)] mb-1">Month</label>
              <select
                value={month}
                onChange={(e) => setMonth(Number(e.target.value))}
                className="rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs text-white"
              >
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>
                    {new Date(2026, m - 1, 1).toLocaleString('en-US', { month: 'long' })}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10.5px] text-[var(--text-muted)] mb-1">Year</label>
              <input
                type="number"
                min={2020}
                max={2100}
                value={year}
                onChange={(e) => setYear(Number(e.target.value))}
                className="w-24 rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs tabular-nums text-white"
              />
            </div>
          </>
        ) : (
          <>
            <div>
              <label className="block text-[10.5px] text-[var(--text-muted)] mb-1">Range Presets</label>
              <div className="inline-flex rounded-lg border border-white/10 bg-[#121826] p-0.5 text-[11px] gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setStartDate(isoDateOffset(-30));
                    setEndDate(isoDateOffset(0));
                  }}
                  className="rounded px-2 py-1 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
                >
                  Last 30d
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStartDate(isoDateOffset(-90));
                    setEndDate(isoDateOffset(0));
                  }}
                  className="rounded px-2 py-1 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
                >
                  Last 90d
                </button>
                <span className="rounded px-2 py-1 text-indigo-200/80">Custom</span>
              </div>
            </div>
            <div>
              <label className="block text-[10.5px] text-[var(--text-muted)] mb-1">Start Date</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs tabular-nums text-white"
              />
            </div>
            <div>
              <label className="block text-[10.5px] text-[var(--text-muted)] mb-1">End Date</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs tabular-nums text-white"
              />
            </div>
          </>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* 1. MONTHLY MAR GRID */}
      {reportTab === 'monthly-mar' && monthlyMar && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
            <span className="font-semibold text-white">Legend:</span>
            <span><strong className="text-emerald-300">G</strong> Given</span>
            <span><strong className="text-amber-300">H</strong> Held</span>
            <span><strong className="text-rose-300">R</strong> Refused</span>
            <span><strong className="text-slate-300">M</strong> Missed</span>
            <span><strong className="text-sky-300">PRN</strong> PRN Given</span>
          </div>
          {monthlyMar.rows.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No active medication orders for this period.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-white/10">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-white/10 bg-white/[0.02] text-[10px] uppercase text-[var(--text-muted)]">
                    <th className="sticky left-0 z-10 bg-[var(--bg-card)] text-[var(--text-primary)] border-r border-[var(--border-subtle)] px-3 py-2 font-medium min-w-[140px]">Resident</th>
                    <th className="px-2 py-2 font-medium min-w-[160px]">Medication</th>
                    <th className="px-2 py-2 font-medium">Time</th>
                    {Array.from({ length: monthlyMar.days_in_month }, (_, i) => i + 1).map((d) => (
                      <th key={d} className="px-1.5 py-2 text-center font-mono">{d}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {monthlyMar.rows.map((r) => (
                    <tr key={`${r.order_id}-${r.scheduled_time}`} className="hover:bg-white/[0.015]">
                      <td className="sticky left-0 z-10 bg-[var(--bg-card)] text-[var(--text-primary)] border-r border-[var(--border-subtle)] px-3 py-2 font-medium">
                        <div>{r.resident_name}</div>
                        <div className="font-mono text-[9.5px] text-[var(--text-muted)]">{r.resident_mrn}</div>
                      </td>
                      <td className="px-2 py-2 text-[var(--text-secondary)]">
                        <div className="font-medium text-white">{r.medication_name} {r.strength}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">{r.dosage} · {r.route}</div>
                      </td>
                      <td className="px-2 py-2 font-mono text-[10.5px] text-indigo-200">{r.scheduled_time}</td>
                      {Array.from({ length: monthlyMar.days_in_month }, (_, i) => i + 1).map((d) => {
                        const cell = r.cells[String(d)];
                        if (!cell) {
                          return <td key={d} className="px-1 py-1.5 text-center text-white/15">·</td>;
                        }
                        const tip = [
                          `${cell.status.toUpperCase()} by ${cell.administered_by_name}`,
                          cell.hold_reason ? `Hold/Override: ${cell.hold_reason}` : '',
                          cell.notes ? `Note: ${cell.notes}` : '',
                        ]
                          .filter(Boolean)
                          .join(' | ');
                        return (
                          <td key={d} className="px-1 py-1.5 text-center" title={tip}>
                            <button
                              type="button"
                              onClick={() => void openMarCellDetail(cell as unknown as { id?: string; administration_id?: string; status: string; initials: string; administered_by_name: string; notes?: string | null; hold_reason?: string | null })}
                              className={`inline-block rounded border px-1 py-0.5 font-mono text-[9.5px] font-semibold transition hover:scale-105 hover:border-white/60 cursor-pointer ${cellCodeStyle(cell.code)}`}
                            >
                              {cell.code}
                              <span className="block text-[8px] opacity-80">{cell.initials}</span>
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 2. EXCEPTIONS & HOLD OVERRIDES */}
      {reportTab === 'exceptions' && exceptions && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-6 text-xs">
            {[
              { label: 'Total Exceptions', val: exceptions.total, cls: 'text-white' },
              { label: 'Held', val: exceptions.held, cls: 'text-amber-300' },
              { label: 'Missed', val: exceptions.missed, cls: 'text-slate-200' },
              { label: 'Refused', val: exceptions.refused, cls: 'text-rose-300' },
              { label: 'Hold Rule Tripped', val: exceptions.hold_rule_tripped_count, cls: 'text-amber-200' },
              { label: 'Hold Overridden', val: exceptions.hold_rule_overridden_count, cls: 'text-rose-200' },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-white/10 bg-white/[0.02] p-2.5">
                <div className="text-[10px] text-[var(--text-muted)]">{k.label}</div>
                <div className={`text-lg font-semibold tabular-nums ${k.cls}`}>{k.val}</div>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.02] text-[10.5px] uppercase text-[var(--text-muted)]">
                  <th className="px-3 py-2">When</th>
                  <th className="px-3 py-2">Resident</th>
                  <th className="px-3 py-2">Medication</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Hold Rule / Override</th>
                  <th className="px-3 py-2">Clinician</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {exceptions.items.map((item) => (
                  <tr key={item.administration_id}>
                    <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                      {new Date(item.administered_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-white">{item.resident_name}</td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">
                      {item.medication_name} {item.strength}
                    </td>
                    <td className="px-3 py-2 uppercase font-semibold text-amber-200">{item.status}</td>
                    <td className="px-3 py-2 space-y-0.5">
                      {item.hold_rule_overridden && (
                        <span className="inline-block rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200 mr-1.5">
                          HOLD OVERRIDDEN
                        </span>
                      )}
                      {item.hold_rule_tripped && !item.hold_rule_overridden && (
                        <span className="inline-block rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 mr-1.5">
                          HOLD RULE TRIPPED
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        {item.hold_override_reason || item.hold_rule_reason || item.notes || '—'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{item.administered_by_name}</td>
                  </tr>
                ))}
                {exceptions.items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-[var(--text-muted)]">
                      No exceptions or hold-rule overrides in this date range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. PRN EFFECTIVENESS */}
      {reportTab === 'prn' && prnReport && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 text-xs">
            {[
              { label: 'Total PRN', val: prnReport.total_prn, cls: 'text-white' },
              { label: 'Completed Follow-Ups', val: prnReport.completed_count, cls: 'text-emerald-300' },
              { label: 'Overdue Follow-Ups', val: prnReport.overdue_count, cls: 'text-rose-300' },
              { label: 'Compliance Rate', val: `${prnReport.compliance_rate_pct}%`, cls: 'text-indigo-200' },
              { label: 'Effective / Partial / Ineff', val: `${prnReport.outcome_counts.effective ?? 0} / ${prnReport.outcome_counts.partially_effective ?? 0} / ${prnReport.outcome_counts.ineffective ?? 0}`, cls: 'text-sky-200' },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-white/10 bg-white/[0.02] p-2.5">
                <div className="text-[10px] text-[var(--text-muted)]">{k.label}</div>
                <div className={`text-base font-semibold tabular-nums ${k.cls}`}>{k.val}</div>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.02] text-[10.5px] uppercase text-[var(--text-muted)]">
                  <th className="px-3 py-2">Administered</th>
                  <th className="px-3 py-2">Resident</th>
                  <th className="px-3 py-2">Medication</th>
                  <th className="px-3 py-2">Indication &amp; Baseline</th>
                  <th className="px-3 py-2">Follow-Up Outcome</th>
                  <th className="px-3 py-2">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {prnReport.items.map((item) => (
                  <tr key={item.administration_id}>
                    <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                      {new Date(item.administered_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-white">{item.resident_name}</td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{item.medication_name}</td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">
                      {item.prn_reason ?? '—'}
                      {item.prn_baseline_score !== null && item.prn_baseline_score !== undefined
                        ? ` (Base ${item.prn_baseline_score}/10)`
                        : ''}
                    </td>
                    <td className="px-3 py-2">
                      {item.prn_followup_at ? (
                        <span className="rounded border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-200">
                          {(item.prn_followup_outcome ?? 'completed').replace('_', ' ')}
                          {item.prn_followup_score !== null && item.prn_followup_score !== undefined
                            ? ` · ${item.prn_followup_score}/10`
                            : ''}
                        </span>
                      ) : item.is_overdue ? (
                        <span className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-rose-200">
                          Overdue
                        </span>
                      ) : (
                        <span className="rounded border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10.5px] text-amber-200">
                          Pending
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{item.prn_followup_note ?? '—'}</td>
                  </tr>
                ))}
                {prnReport.items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-[var(--text-muted)]">
                      No PRN administrations in this date range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. CONTROLLED SUBSTANCE & WASTE */}
      {reportTab === 'controlled' && controlledReport && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
            {[
              { label: 'Controlled Doses', val: controlledReport.total_controlled_doses, cls: 'text-white' },
              { label: 'Witness Co-Signed', val: controlledReport.witnessed_count, cls: 'text-emerald-300' },
              { label: 'Waste Events', val: controlledReport.waste_events_count, cls: 'text-amber-300' },
              { label: 'Count Discrepancies', val: controlledReport.discrepancy_count, cls: 'text-rose-300' },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-white/10 bg-white/[0.02] p-2.5">
                <div className="text-[10px] text-[var(--text-muted)]">{k.label}</div>
                <div className={`text-lg font-semibold tabular-nums ${k.cls}`}>{k.val}</div>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.02] text-[10.5px] uppercase text-[var(--text-muted)]">
                  <th className="px-3 py-2">When</th>
                  <th className="px-3 py-2">Resident</th>
                  <th className="px-3 py-2">Medication / DEA</th>
                  <th className="px-3 py-2">Administered By</th>
                  <th className="px-3 py-2">Witness Co-Sign</th>
                  <th className="px-3 py-2">Partial Waste</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {controlledReport.administrations.map((item) => (
                  <tr key={item.administration_id}>
                    <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                      {new Date(item.administered_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-white">{item.resident_name}</td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">
                      <span className="font-medium text-white">{item.medication_name}</span>{' '}
                      {item.dea_schedule && (
                        <span className="rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] text-rose-200">
                          {item.dea_schedule}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{item.administered_by_name}</td>
                    <td className="px-3 py-2 text-emerald-200">
                      {item.witness_name ?? '—'}
                      {item.witnessed_at && (
                        <span className="block text-[10px] text-[var(--text-muted)]">
                          {new Date(item.witnessed_at).toLocaleTimeString()}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-amber-200">
                      {item.waste_quantity ? `${item.waste_quantity} — ${item.waste_reason ?? ''}` : '—'}
                    </td>
                  </tr>
                ))}
                {controlledReport.administrations.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-[var(--text-muted)]">
                      No controlled-substance administrations in this date range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. VITALS REPORT */}
      {reportTab === 'vitals' && vitalsReport && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <FileText className="h-3.5 w-3.5 text-indigo-400" />
            <span>{vitalsReport.total_readings} persisted vital reading(s)</span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.02] text-[10.5px] uppercase text-[var(--text-muted)]">
                  <th className="px-3 py-2">Recorded</th>
                  <th className="px-3 py-2">Resident</th>
                  <th className="px-3 py-2">Vital</th>
                  <th className="px-3 py-2">Value</th>
                  <th className="px-3 py-2">Linked Medication</th>
                  <th className="px-3 py-2">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {vitalsReport.items.map((item) => (
                  <tr key={item.reading_id}>
                    <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                      {new Date(item.recorded_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-white">{item.resident_name}</td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">
                      {item.vital_name}{' '}
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">({item.vital_code})</span>
                    </td>
                    <td className="px-3 py-2 font-mono font-semibold text-indigo-200">
                      {item.bp_display
                        ? `${item.bp_display} (BP)`
                        : `${item.value_numeric ?? item.value_text ?? '—'} ${item.unit ?? ''}`.trim()}
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{item.medication_name ?? '—'}</td>
                    <td className="px-3 py-2 text-[var(--text-muted)]">{item.notes ?? '—'}</td>
                  </tr>
                ))}
                  {vitalsReport.items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-[var(--text-muted)]">
                      No persisted vital readings in this date range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 6. MISSED MEDS & VARIANCES (MAR HOLES) */}
      {reportTab === 'missed-variances' && missedReport && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
            {[
              { label: 'Open MAR Holes', val: missedReport.summary.open_mar_holes, cls: 'text-rose-300' },
              { label: 'Documented Missed', val: missedReport.summary.documented_missed, cls: 'text-amber-300' },
              { label: 'Timing Variances', val: missedReport.summary.timing_variances, cls: 'text-sky-200' },
              { label: 'MAR Completion Rate', val: `${missedReport.summary.completion_rate_pct}%`, cls: 'text-emerald-300' },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-white/10 bg-white/[0.02] p-2.5">
                <div className="text-[10px] text-[var(--text-muted)]">{k.label}</div>
                <div className={`text-lg font-semibold tabular-nums ${k.cls}`}>{k.val}</div>
              </div>
            ))}
          </div>

          {/* Variance Type + Station/Cart Filter Pills */}
          <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All Variances' },
                  { id: 'hole', label: 'MAR Holes Only' },
                  { id: 'missed', label: 'Missed' },
                  { id: 'timing_variance', label: 'Timing Variances' },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setVarianceType(pill.id)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    varianceType === pill.id
                      ? 'border-rose-400/50 bg-rose-500/20 text-rose-200'
                      : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-white'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            {stationsAndCarts &&
              (stationsAndCarts.stations.length > 0 ||
                stationsAndCarts.unassigned_carts.length > 0) && (
                <select
                  value={selectedCartFilter}
                  onChange={(e) => setSelectedCartFilter(e.target.value)}
                  className="rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1 text-[11px] text-slate-200"
                >
                  <option value="">All Stations &amp; Carts</option>
                  {stationsAndCarts.stations.map((st) => (
                    <optgroup key={st.id} label={`${st.name} (${st.care_level})`}>
                      <option value={`station:${st.id}`}>All of {st.name}</option>
                      {st.carts.map((c) => (
                        <option key={c.id} value={`cart:${c.id}`}>
                          ↳ {c.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                  {stationsAndCarts.unassigned_carts.map((c) => (
                    <option key={c.id} value={`cart:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
          </div>

          {/* Inline Late Entry Resolution Form */}
          {resolvingHole && (
            <form
              onSubmit={(e) => void handleResolveHole(e)}
              className="rounded-xl border border-amber-400/40 bg-amber-500/[0.08] p-3.5 space-y-2.5 text-xs"
            >
              <div className="font-semibold text-amber-200">
                Resolve MAR Hole (Late Entry) — {resolvingHole.resident_name} ·{' '}
                {resolvingHole.medication_name} ({resolvingHole.scheduled_date} {resolvingHole.scheduled_time})
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={lateStatus}
                  onChange={(e) => setLateStatus(e.target.value as EmarAdminStatus)}
                  className="rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="missed">Missed</option>
                  <option value="given">Given (Late Charting)</option>
                  <option value="held">Held</option>
                  <option value="refused">Refused</option>
                </select>
                <select
                  value={lateReasonCode}
                  onChange={(e) => {
                    setLateReasonCode(e.target.value);
                    if (e.target.value !== 'Other') setLateReason(e.target.value);
                    else setLateReason('');
                  }}
                  className="rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="Charting omission">Charting omission</option>
                  <option value="Resident away / appointment">Resident away / appointment</option>
                  <option value="Medication unavailable / awaiting pharmacy">Medication unavailable / awaiting pharmacy</option>
                  <option value="Other">Other (explain below)</option>
                </select>
                <input
                  type="text"
                  required={lateReasonCode === 'Other'}
                  value={lateReason}
                  onChange={(e) => setLateReason(e.target.value)}
                  placeholder={lateReasonCode === 'Other' ? 'Required explanation note for Other...' : 'Optional clinical note...'}
                  className="flex-1 min-w-[220px] rounded-lg border border-white/10 bg-[#121826] px-3 py-1.5 text-xs text-white"
                />
                <button
                  type="submit"
                  disabled={resolvingBusy || (lateReasonCode === 'Other' ? !lateReason.trim() : false)}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
                >
                  {resolvingBusy ? 'Saving…' : 'Save Late Entry'}
                </button>
                <button
                  type="button"
                  onClick={() => setResolvingHole(null)}
                  className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.02] text-[10.5px] uppercase text-[var(--text-muted)]">
                  <th className="px-3 py-2">Scheduled</th>
                  <th className="px-3 py-2">Resident</th>
                  <th className="px-3 py-2">Medication / Rx</th>
                  <th className="px-3 py-2">Variance</th>
                  <th className="px-3 py-2">Reason / Clinician</th>
                  <th className="px-3 py-2 text-right print:hidden">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {missedReport.rows.map((r, idx) => (
                  <tr key={`${r.order_id}-${r.scheduled_date}-${r.scheduled_time}-${idx}`}>
                    <td className="px-3 py-2 font-mono tabular-nums text-[var(--text-secondary)]">
                      {r.scheduled_date} · {r.scheduled_time}
                    </td>
                    <td className="px-3 py-2 text-white">
                      <div>{r.resident_name}</div>
                      {r.mrn && <div className="font-mono text-[10px] text-[var(--text-muted)]">{r.mrn}</div>}
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">
                      <span className="font-medium text-white">{r.medication_name}</span>
                      {r.rx_number && (
                        <span className="ml-1.5 font-mono text-[10px] text-indigo-300">{r.rx_number}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {r.variance_type === 'mar_hole' ? (
                        <span className="rounded-full border border-rose-500/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
                          MAR Hole (Uncharted)
                        </span>
                      ) : r.variance_type === 'documented_missed' ? (
                        <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                          Documented Missed
                        </span>
                      ) : (
                        <span className="rounded-full border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                          {r.variance_type.toUpperCase()} ({r.minutes_variance}m)
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                      <div>{r.reason ?? '—'}</div>
                      {r.clinician_name && (
                        <div className="text-[10px] text-[var(--text-muted)]">{r.clinician_name}</div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right print:hidden">
                      {r.variance_type === 'mar_hole' && (
                        canResolveVariances ? (
                          <button
                            type="button"
                            onClick={() => {
                              setResolvingHole(r);
                              setLateStatus('missed');
                              setLateReasonCode('Charting omission');
                              setLateReason('Charting omission');
                            }}
                            className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                          >
                            Resolve Hole (Late Entry)
                          </button>
                        ) : (
                          <span className="inline-block rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] text-[var(--text-muted)]">
                            Admin / DON resolution required
                          </span>
                        )
                      )}
                    </td>
                  </tr>
                ))}
                {missedReport.rows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-[var(--text-muted)]">
                      No open MAR holes or missed/timing variances in this date range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Interactive Monthly MAR Cell Detail Popover */}
      {marDetailOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setMarDetailOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0F1522] p-5 text-xs text-slate-200 shadow-2xl space-y-3"
          >
            <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-2.5">
              <div>
                <h3 className="text-sm font-semibold text-white">Administration Record</h3>
                <p className="text-[11px] text-slate-400">
                  Status: <strong className="uppercase text-emerald-300">{String(marDetail?.status ?? marDetailFallback?.status ?? '—')}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMarDetailOpen(false)}
                className="rounded-lg border border-white/10 px-2 py-1 text-[11px] text-slate-300 hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>
            {marDetailLoading ? (
              <div className="py-4 text-center text-slate-400">Loading administration record…</div>
            ) : (
              <dl className="space-y-1.5">
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-400">Administered By</dt>
                  <dd className="font-medium text-white text-right">
                    {String(marDetail?.administered_by_name ?? marDetailFallback?.name ?? '—')}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-400">Timestamp</dt>
                  <dd className="font-mono text-right">
                    {marDetail?.administered_at ? new Date(String(marDetail.administered_at)).toLocaleString() : '—'}
                  </dd>
                </div>
                {marDetail?.dose_given != null && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-400">Dose Given</dt>
                    <dd className="font-mono text-right">{String(marDetail.dose_given)}</dd>
                  </div>
                )}
                {marDetail?.witness_name != null && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-400">2nd Witness</dt>
                    <dd className="text-right text-amber-200">{String(marDetail.witness_name)}</dd>
                  </div>
                )}
                {marDetail?.waste_quantity != null && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-400">Waste / Disposal</dt>
                    <dd className="text-right text-rose-200">
                      {String(marDetail.waste_quantity)} {marDetail.waste_reason ? `(${String(marDetail.waste_reason)})` : ''}
                    </dd>
                  </div>
                )}
                {marDetail?.prn_followup_note != null && (
                  <div className="rounded-lg border border-sky-400/25 bg-sky-500/10 p-2 text-sky-200">
                    <strong>PRN Follow-up:</strong> {String(marDetail.prn_followup_note)}
                  </div>
                )}
                {(marDetail?.notes || marDetailFallback?.notes) && (
                  <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2 text-slate-200">
                    <strong>Notes:</strong> {String(marDetail?.notes ?? marDetailFallback?.notes)}
                  </div>
                )}
                {(marDetail?.hold_override_reason || marDetailFallback?.hold) && (
                  <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-2 text-amber-200">
                    <strong>Hold / Override:</strong> {String(marDetail?.hold_override_reason ?? marDetailFallback?.hold)}
                  </div>
                )}
              </dl>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
