import React from 'react';
import {
  ArrowRight,
  BedDouble,
  CheckCircle2,
  CreditCard,
  Lock,
  Pill,
  Plus,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { StatusChipBadge } from '../components/StatusChipBadge';
import { useSymphony } from '../context/SymphonyContext';
import { CARE_LEVEL_PRESETS } from '../data/residents';
import { formatClinicalDate, formatClinicalTime } from '../i18n';
import type { CareLevel } from '../types';

export const CensusView: React.FC = () => {
  const { residents, openResidentChart, updateResidentCareLevel, openTicketModal, t } =
    useSymphony();

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
            mod_org_census · Domain Anchor
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            {t.nav.census} &amp; Acuity Overrides
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Updating a resident&apos;s care level automatically queues a cross-module Billing rate
            proposal.
          </p>
        </div>

        <div className="flex gap-2 tabular-nums">
          {(['IL', 'AL', 'MC', 'SNF'] as CareLevel[]).map((lvl) => (
            <div
              key={lvl}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-center"
            >
              <div className="font-mono text-[10.5px] font-semibold text-[var(--accent-primary)]">
                {lvl}
              </div>
              <div className="text-sm font-bold text-[var(--text-primary)]">
                {CARE_LEVEL_PRESETS[lvl].residentCount}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <tr>
              <th className="px-4 py-3">Synthetic Resident</th>
              <th className="px-4 py-3">Wing / Room</th>
              <th className="px-4 py-3">Care Level &amp; Acuity Trigger</th>
              <th className="px-4 py-3">Status Chips</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {residents.map((r) => (
              <tr key={r.id} className="hover:bg-[var(--bg-subtle)]/50">
                <td className="px-4 py-3">
                  <div className="font-semibold text-[var(--text-primary)]">{r.displayName}</div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {r.primaryDiagnosis}
                  </div>
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-[var(--text-secondary)]">
                  {r.room} · {r.wing}
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <select
                      value={r.acuityOverride ?? r.careLevel}
                      onChange={(e) => updateResidentCareLevel(r.id, e.target.value as CareLevel)}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)]"
                    >
                      <option value="IL">IL ($4,250/mo)</option>
                      <option value="AL">AL ($6,450/mo)</option>
                      <option value="MC">MC ($8,200/mo)</option>
                      <option value="SNF">SNF ($11,400/mo)</option>
                    </select>
                    {r.acuityOverride && (
                      <span
                        style={{
                          backgroundColor: 'var(--accent-warm-soft)',
                          color: 'var(--accent-warm)',
                        }}
                        className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] font-semibold"
                      >
                        Rate Proposal Queued
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1">
                    {r.chips.map((c, i) => (
                      <StatusChipBadge key={i} chip={c} compact />
                    ))}
                  </div>
                </td>
                <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() =>
                      openTicketModal({
                        defaultModule: 'property',
                        linkedResidentId: r.id,
                        linkedRoom: r.room,
                      })
                    }
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    + Room Ticket
                  </button>
                  <button
                    type="button"
                    onClick={() => openResidentChart(r.id, 'emar')}
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 cursor-pointer"
                  >
                    {t.today.chartBtn} <ArrowRight className="h-3 w-3" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const PharmacyView: React.FC = () => {
  const {
    tickets,
    advanceTicketStatus,
    stagingItems,
    openStagingItem,
    openTicketModal,
    locale,
    use24hClock,
    t,
  } = useSymphony();

  const pharmTickets = tickets.filter((tk) => tk.targetModule === 'pharmacy');
  const blisterItems = stagingItems.filter((s) => s.intent === 'vision-ocr');

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-[var(--accent-primary)]">
            <Pill className="h-3.5 w-3.5" />
            mod_pharmacy · Cycle-Fill, STAT &amp; Blister-Pack Intake
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            {t.nav.pharmacy} Dispensing &amp; Optical Staging
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Blister-pack OCR always lands in core_ai.staging_queue pending licensed clinician
            sign-off.
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            openTicketModal({
              defaultModule: 'pharmacy',
              prefillTitle: 'STAT blister pack request',
            })
          }
          style={{ backgroundColor: 'var(--accent-primary)' }}
          className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          New STAT / Refill Ticket
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Blister-Pack Optical Intake (vision-ocr)
            </h2>
            <span
              style={{
                backgroundColor: 'var(--accent-warm-soft)',
                color: 'var(--accent-warm)',
              }}
              className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
            >
              HITL Governed
            </span>
          </div>
          {blisterItems.map((item) => (
            <div
              key={item.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 flex items-center justify-between gap-3"
            >
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">{item.title}</div>
                <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                  {item.residentId} · Confidence {(item.confidence * 100).toFixed(1)}% · Status:{' '}
                  <strong>{item.status}</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openStagingItem(item.id)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Inspect
              </button>
            </div>
          ))}
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Active Pharmacy Queue &amp; eMAR Flags
            </h2>
            <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
              {pharmTickets.length} tickets
            </span>
          </div>
          {pharmTickets.map((tk) => (
            <div
              key={tk.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 flex items-start justify-between gap-3"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-semibold text-[var(--accent-primary)]">
                    {tk.id}
                  </span>
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    {tk.title}
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--text-secondary)]">{tk.description}</p>
                <div className="mt-1.5 text-[10.5px] text-[var(--text-muted)]">
                  {tk.linkedResidentId ? `${tk.linkedResidentId} · ` : ''}
                  {tk.linkedMedName ? `Med: ${tk.linkedMedName} · ` : ''}
                  Raised by {tk.createdBy} at{' '}
                  {formatClinicalTime(tk.createdAt, locale, use24hClock)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => advanceTicketStatus(tk.id)}
                style={{
                  backgroundColor:
                    tk.status === 'Resolved'
                      ? 'var(--accent-success-soft)'
                      : 'var(--accent-warm-soft)',
                  color:
                    tk.status === 'Resolved' ? 'var(--accent-success)' : 'var(--accent-warm)',
                }}
                className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
              >
                {tk.status}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const PropertyView: React.FC = () => {
  const { tickets, advanceTicketStatus, openTicketModal, locale, use24hClock, t } = useSymphony();
  const propTickets = tickets.filter((tk) => tk.targetModule === 'property');

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-[var(--accent-warm)]">
            <Wrench className="h-3.5 w-3.5" />
            mod_property · Work Orders, Assets &amp; Preventive Maintenance
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            {t.nav.property} › Maintenance &amp; Work Orders
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Room tickets raised from nursing charts via universal + Ticket appear here instantly.
          </p>
        </div>

        <button
          type="button"
          onClick={() => openTicketModal({ defaultModule: 'property' })}
          style={{ backgroundColor: 'var(--accent-primary)' }}
          className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          New Work Order
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Live Work Orders ({propTickets.length})
          </h2>
          {propTickets.map((tk) => (
            <div
              key={tk.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 flex items-start justify-between gap-3"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] font-semibold text-[var(--accent-primary)]">
                    {tk.id}
                  </span>
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    {tk.title}
                  </span>
                  {tk.linkedRoom && (
                    <span className="rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                      Room {tk.linkedRoom}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">{tk.description}</p>
                <div className="mt-1.5 text-[10.5px] text-[var(--text-muted)]">
                  Priority: {tk.priority} · Created by {tk.createdBy} at{' '}
                  {formatClinicalTime(tk.createdAt, locale, use24hClock)}
                  {tk.linkedResidentId ? ` · Linked ${tk.linkedResidentId}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => advanceTicketStatus(tk.id)}
                style={{
                  backgroundColor:
                    tk.status === 'Resolved'
                      ? 'var(--accent-success-soft)'
                      : tk.status === 'In Progress'
                        ? 'var(--accent-primary-soft)'
                        : 'var(--accent-warm-soft)',
                  color:
                    tk.status === 'Resolved'
                      ? 'var(--accent-success)'
                      : tk.status === 'In Progress'
                        ? 'var(--accent-primary)'
                        : 'var(--accent-warm)',
                }}
                className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold cursor-pointer"
              >
                {tk.status}
              </button>
            </div>
          ))}
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Preventive Maintenance Schedule
          </h2>
          {[
            { asset: 'Backup Generator #1 (Oak Pavilion)', due: 'Weekly Load Test · Fri 14:00' },
            { asset: 'Maple Wing WanderGuard Door Loop', due: 'Battery Verification · Today' },
            {
              asset: 'Cedar Sanctuary Water Temp Mixing Valve',
              due: `Monthly Scald Audit · ${formatClinicalDate('2026-12-15', locale)}`,
            },
          ].map((pm) => (
            <div
              key={pm.asset}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)]">{pm.asset}</span>
                <CheckCircle2 className="h-4 w-4 text-[var(--accent-success)] shrink-0" />
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-secondary)]">{pm.due}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const BillingView: React.FC = () => {
  const { residents, billingProposals, decideBillingProposal, locale, t } = useSymphony();

  const totalMonthlyUsd = residents.reduce((sum, r) => sum + r.monthlyRateUsd, 0);

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-[var(--accent-primary)]">
            <CreditCard className="h-3.5 w-3.5" />
            mod_billing · SOX Append-Only Financial Ledger
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            {t.nav.billing} &amp; Acuity Rate Proposals
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Care-level updates from Census or Assessments surface here for financial review.
            Reversals require reason code + distinct approver.
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-2.5 text-right tabular-nums">
          <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
            Synthetic Cohort MRR
          </div>
          <div className="text-xl font-bold text-[var(--text-primary)]">
            ${totalMonthlyUsd.toLocaleString()}{' '}
            <span className="text-xs font-normal text-[var(--text-muted)]">/ mo</span>
          </div>
        </div>
      </div>

      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Acuity-Triggered Care-Level Rate Proposals
          </h2>
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
            <Lock className="h-3.5 w-3.5 text-[var(--accent-success)]" />
            SOX Append-Only Ledger Guard
          </span>
        </div>

        <div className="space-y-2.5">
          {billingProposals.map((p) => (
            <div
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-[var(--accent-primary)]">
                    {p.residentId}
                  </span>
                  <span className="rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums">
                    {p.currentLevel} (${p.currentRateUsd.toLocaleString()}) → {p.proposedLevel} ($
                    {p.proposedRateUsd.toLocaleString()}/mo)
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    Effective {formatClinicalDate(p.effectiveDate, locale)}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">{p.triggerReason}</p>
              </div>

              <div className="flex items-center gap-2">
                {p.status === 'Pending Review' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => decideBillingProposal(p.id, 'Deferred')}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] cursor-pointer"
                    >
                      Defer
                    </button>
                    <button
                      type="button"
                      onClick={() => decideBillingProposal(p.id, 'Approved')}
                      style={{ backgroundColor: 'var(--accent-success)' }}
                      className="rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                    >
                      Approve Rate Tier
                    </button>
                  </>
                ) : (
                  <span
                    style={{
                      backgroundColor:
                        p.status === 'Approved' ? 'var(--accent-success-soft)' : 'var(--bg-card)',
                      color:
                        p.status === 'Approved' ? 'var(--accent-success)' : 'var(--text-secondary)',
                    }}
                    className="rounded-full border border-[var(--border-subtle)] px-3 py-1 text-xs font-semibold"
                  >
                    {p.status} {p.approvedBy ? `· ${p.approvedBy}` : ''}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <table className="w-full text-left text-xs tabular-nums">
          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <tr>
              <th className="px-4 py-3">Resident ID</th>
              <th className="px-4 py-3">Room</th>
              <th className="px-4 py-3">Active Tier</th>
              <th className="px-4 py-3 text-right">Monthly Rate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {residents.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-3 font-mono font-semibold text-[var(--text-primary)]">
                  {r.id}
                </td>
                <td className="px-4 py-3 text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1">
                    <BedDouble className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    {r.room}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <span
                    style={{
                      backgroundColor: 'var(--accent-primary-soft)',
                      color: 'var(--accent-primary)',
                    }}
                    className="rounded border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[11px] font-semibold"
                  >
                    {r.careLevel}
                  </span>
                </td>
                <td className="px-4 py-3 text-right font-semibold text-[var(--text-primary)]">
                  ${r.monthlyRateUsd.toLocaleString()}.00
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
};
