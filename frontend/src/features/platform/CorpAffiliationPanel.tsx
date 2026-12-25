import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Link2,
  Loader2,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  approveAffiliationRequest,
  cancelAffiliationRequest,
  createCommunityAffiliationRequest,
  createCorpAffiliationInvite,
  declineAffiliationRequest,
  fetchAffiliationRequests,
  formatFriendlyApiError,
  type AffiliationRequestListRead,
  type AffiliationRequestRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';

function formatExpiryCountdown(expiresIso: string): string {
  const diffMs = new Date(expiresIso).getTime() - Date.now();
  if (Number.isNaN(diffMs) || diffMs <= 0) return 'Expired';
  const hours = Math.ceil(diffMs / 3600000);
  if (hours >= 48) return `Expires in ${Math.ceil(hours / 24)}d`;
  return `Expires in ${hours}h`;
}

// ============================================================================
// Approve & Transfer Confirmation Modal (Shift PIN + Optional Review Note)
// ============================================================================

const ApproveAffiliationModal: React.FC<{
  request: AffiliationRequestRead | null;
  onClose: () => void;
  onApproved: () => void;
}> = ({ request, onClose, onApproved }) => {
  const {
    getApiClientContext,
    refreshAssignedProperties,
    refreshPlatformOrganizations,
    refreshStandaloneCommunities,
    refreshFacilityShiftConfig,
    pushToast,
  } = useSymphony();
  const { hasShiftPin, setPinSetupModalOpen } = useLiveAuth();

  const [shiftPin, setShiftPin] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (request) {
      setShiftPin('');
      setReviewNote('');
      setError(null);
    }
  }, [request]);

  if (!request) return null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shiftPin.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await approveAffiliationRequest(
        request.id,
        { shift_pin: shiftPin.trim(), review_note: reviewNote.trim() || null },
        getApiClientContext()
      );
      pushToast({
        title: `Affiliation Approved: ${request.facility_name}`,
        detail: `${res.data.fac_code ?? 'FAC ID'} → ${res.data.corp_code ?? request.target_corp_code} · Atomic transfer complete`,
        tone: 'matcha',
      });
      await Promise.all([
        refreshAssignedProperties(),
        refreshPlatformOrganizations(),
        refreshStandaloneCommunities(),
        refreshFacilityShiftConfig(),
      ]);
      onApproved();
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to approve affiliation request.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleConfirm(e)}
        className="w-full max-w-lg rounded-2xl border border-emerald-400/30 bg-[var(--bg-card)] p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 font-serif text-xl text-slate-50">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              Approve &amp; Transfer Community
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Move <strong className="text-slate-100">{request.facility_name}</strong> (
              <span className="font-mono text-emerald-300">{request.fac_code}</span>) under{' '}
              <strong className="text-slate-100">{request.target_corp_name}</strong> (
              <span className="font-mono text-indigo-300">{request.target_corp_code}</span>).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl border border-white/10 bg-[var(--bg-input)] p-3 text-xs space-y-1">
          <div className="font-semibold text-slate-200">Pre-Transfer Impact Summary</div>
          <div className="font-mono text-[11px] text-slate-300">
            {request.resident_count} residents · {request.active_order_count} active orders ·{' '}
            {request.facility_staff_count} staff
          </div>
          <div className="text-[11px] text-amber-200/90">{request.policy_handoff_summary}</div>
        </div>

        {!hasShiftPin && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/12 p-3 text-xs text-amber-200">
            <span>You haven&apos;t set a Shift PIN yet. Set one now to sign off on this transfer.</span>
            <button
              type="button"
              onClick={() => setPinSetupModalOpen(true, false)}
              className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer"
            >
              Set Shift PIN Now
            </button>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Your Shift PIN (Required for Dual-Party Sign-Off)
            </label>
            <input
              type="password"
              required
              autoComplete="off"
              value={shiftPin}
              onChange={(e) => setShiftPin(e.target.value)}
              placeholder="Enter Shift PIN"
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Approval Note (Optional)
            </label>
            <input
              type="text"
              value={reviewNote}
              onChange={(e) => setReviewNote(e.target.value)}
              placeholder="e.g., Acquisition finalized; BAA active"
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || !shiftPin.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Approve &amp; Transfer
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 1. Today Hub Actionable Approval Cards (Corporate & Standalone Today Views)
// ============================================================================

export const CorpAffiliationApprovalsBanner: React.FC = () => {
  const { getApiClientContext, pushToast } = useSymphony();
  const { accessToken } = useLiveAuth();

  const [incoming, setIncoming] = useState<AffiliationRequestRead[]>([]);
  const [approvingReq, setApprovingReq] = useState<AffiliationRequestRead | null>(null);
  const [decliningId, setDecliningId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken) return;
    try {
      const res = await fetchAffiliationRequests(getApiClientContext());
      setIncoming(res.data.incoming_approvals ?? []);
    } catch {
      setIncoming([]);
    }
  }, [accessToken, getApiClientContext]);

  useEffect(() => {
    void load();
  }, [load]);

  if (incoming.length === 0) return null;

  const handleDecline = async (req: AffiliationRequestRead) => {
    setDecliningId(req.id);
    try {
      await declineAffiliationRequest(req.id, {}, getApiClientContext());
      setIncoming((prev) => prev.filter((item) => item.id !== req.id));
      pushToast({
        title: 'Affiliation request declined',
        detail: `${req.facility_name} remains unchanged.`,
        tone: 'amber',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to decline request',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setDecliningId(null);
    }
  };

  return (
    <section className="mx-auto max-w-7xl px-4 pt-4 sm:px-6">
      <div className="rounded-2xl border border-indigo-400/35 bg-indigo-500/[0.08] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-300">
            <Link2 className="h-4 w-4" />
            Corporate Affiliation Approvals ({incoming.length})
          </div>
          <span className="text-[11px] text-slate-400">
            Two-sided Shift PIN sign-off required before any facility data transfers
          </span>
        </div>

        <div className="space-y-2.5">
          {incoming.map((req) => (
            <div
              key={req.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[var(--bg-card)] p-3.5"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-200">
                    {req.direction === 'community_request'
                      ? 'Community Request to Join'
                      : 'Corporate Affiliation Invite'}
                  </span>
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    {req.facility_name} ({req.fac_code}) → {req.target_corp_name} ({req.target_corp_code})
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] text-amber-300">
                    <Clock className="h-3 w-3" />
                    {formatExpiryCountdown(req.expires_at)}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Requested by <strong>{req.requested_by_name || 'Administrator'}</strong>
                  {req.request_note ? ` · "${req.request_note}"` : ''}
                </div>
                <div className="font-mono text-[10.5px] text-slate-400">
                  {req.resident_count} residents · {req.active_order_count} active orders ·{' '}
                  {req.facility_staff_count} staff · {req.policy_handoff_summary}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={decliningId === req.id}
                  onClick={() => void handleDecline(req)}
                  className="inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => setApprovingReq(req)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve &amp; Transfer
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <ApproveAffiliationModal
        request={approvingReq}
        onClose={() => setApprovingReq(null)}
        onApproved={() => void load()}
      />
    </section>
  );
};

// ============================================================================
// 2. Standalone Community -> Facility Settings: "Join a Corporation" Card
// ============================================================================

export const JoinCorporationCard: React.FC = () => {
  const { activeProperty, activePropertyId, getApiClientContext, pushToast } = useSymphony();
  const { hasShiftPin, setPinSetupModalOpen } = useLiveAuth();
  const resolvedFacilityId =
    activePropertyId && activePropertyId !== 'all' ? activePropertyId : activeProperty?.id ?? null;

  const [data, setData] = useState<AffiliationRequestListRead>({
    incoming_approvals: [],
    outgoing_requests: [],
    history: [],
  });
  const [corpCode, setCorpCode] = useState('');
  const [requestNote, setRequestNote] = useState('');
  const [shiftPin, setShiftPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [approvingReq, setApprovingReq] = useState<AffiliationRequestRead | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchAffiliationRequests(getApiClientContext());
      setData(res.data);
    } catch {
      // ignore offline preview
    }
  }, [getApiClientContext]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRequestJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!corpCode.trim() || !shiftPin.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await createCommunityAffiliationRequest(
        {
          corp_code: corpCode.trim().toUpperCase(),
          request_note: requestNote.trim() || null,
          shift_pin: shiftPin.trim(),
          facility_id: resolvedFacilityId,
        },
        getApiClientContext()
      );
      setCorpCode('');
      setRequestNote('');
      setShiftPin('');
      pushToast({
        title: 'Affiliation request sent',
        detail: 'Waiting for the target Corporation Admin to approve.',
        tone: 'matcha',
      });
      await load();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to submit join request.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (reqId: string) => {
    try {
      await cancelAffiliationRequest(reqId, getApiClientContext());
      pushToast({ title: 'Affiliation request withdrawn', detail: 'No data moved · Logged to audit ledger.', tone: 'amber' });
      await load();
    } catch (err) {
      setError(formatFriendlyApiError(err));
    }
  };

  const handleDecline = async (reqId: string) => {
    try {
      await declineAffiliationRequest(reqId, {}, getApiClientContext());
      pushToast({ title: 'Corporate invite declined', detail: 'Community remains standalone.', tone: 'amber' });
      await load();
    } catch (err) {
      setError(formatFriendlyApiError(err));
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Building2 className="h-4 w-4 text-[var(--accent-primary)]" />
          Join a Corporation (Blind CORP ID Handshake)
        </h3>
        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
          Enter the exact <span className="font-mono">CORP ID</span> provided by your parent
          corporation. A Corporate Admin must approve with their Shift PIN before any residents,
          orders, or staff transfer.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Incoming Corporate Invites */}
      {data.incoming_approvals.map((req) => (
        <div
          key={req.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-400/30 bg-emerald-500/[0.06] p-3.5 text-xs"
        >
          <div>
            <div className="font-semibold text-[var(--text-primary)]">
              Invite from {req.target_corp_name} ({req.target_corp_code})
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              {req.request_note || req.policy_handoff_summary} · {formatExpiryCountdown(req.expires_at)}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDecline(req.id)}
              className="rounded-lg border border-rose-500/30 px-2.5 py-1 text-rose-300 hover:bg-rose-500/10 cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => setApprovingReq(req)}
              className="rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-500 cursor-pointer"
            >
              Accept &amp; Transfer
            </button>
          </div>
        </div>
      ))}

      {/* Active Outgoing Requests */}
      {data.outgoing_requests.map((req) => (
        <div
          key={req.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-500/[0.06] p-3.5 text-xs"
        >
          <div>
            <div className="font-semibold text-[var(--text-primary)]">
              Pending Request → {req.target_corp_name} ({req.target_corp_code})
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Awaiting Corporate Admin approval · {formatExpiryCountdown(req.expires_at)}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCancel(req.id)}
            className="rounded-lg border border-white/15 px-2.5 py-1 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            Withdraw Request
          </button>
        </div>
      ))}

      {!hasShiftPin && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <span>You need a 4–6 digit Shift PIN before requesting corporate affiliation.</span>
          <button
            type="button"
            onClick={() => setPinSetupModalOpen(true, false)}
            className="rounded-lg bg-amber-500/25 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/35 cursor-pointer"
          >
            Set Shift PIN Now
          </button>
        </div>
      )}

      <form onSubmit={(e) => void handleRequestJoin(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="sm:col-span-3">
          <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
            Target CORP ID
          </label>
          <input
            type="text"
            required
            value={corpCode}
            onChange={(e) => setCorpCode(e.target.value.toUpperCase())}
            placeholder="CORP-10004"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
          />
        </div>
        <div className="sm:col-span-4">
          <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
            Note (Optional)
          </label>
          <input
            type="text"
            value={requestNote}
            onChange={(e) => setRequestNote(e.target.value)}
            placeholder="Joining corporate group"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
            Shift PIN
          </label>
          <input
            type="password"
            required
            autoComplete="off"
            value={shiftPin}
            onChange={(e) => setShiftPin(e.target.value)}
            placeholder="PIN"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
          />
        </div>
        <div className="sm:col-span-3 flex items-end">
          <button
            type="submit"
            disabled={submitting || !corpCode.trim() || !shiftPin.trim()}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            Request to Join Corporation
          </button>
        </div>
      </form>

      <ApproveAffiliationModal
        request={approvingReq}
        onClose={() => setApprovingReq(null)}
        onApproved={() => void load()}
      />
    </section>
  );
};

// ============================================================================
// 3. Corporation -> Communities & Properties: "Invite Existing Community (FAC ID)"
// ============================================================================

export const InviteCommunityPanel: React.FC<{ onTransferred?: () => void }> = ({
  onTransferred,
}) => {
  const { getApiClientContext, pushToast } = useSymphony();
  const { hasShiftPin, setPinSetupModalOpen } = useLiveAuth();
  const [open, setOpen] = useState(false);
  const [facCode, setFacCode] = useState('');
  const [requestNote, setRequestNote] = useState('');
  const [shiftPin, setShiftPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AffiliationRequestListRead>({
    incoming_approvals: [],
    outgoing_requests: [],
    history: [],
  });
  const [approvingReq, setApprovingReq] = useState<AffiliationRequestRead | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchAffiliationRequests(getApiClientContext());
      setData(res.data);
    } catch {
      // ignore offline
    }
  }, [getApiClientContext]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!facCode.trim() || !shiftPin.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await createCorpAffiliationInvite(
        {
          fac_code: facCode.trim().toUpperCase(),
          request_note: requestNote.trim() || null,
          shift_pin: shiftPin.trim(),
        },
        getApiClientContext()
      );
      setFacCode('');
      setRequestNote('');
      setShiftPin('');
      setOpen(false);
      pushToast({
        title: 'Affiliation invite sent',
        detail: 'Waiting for the standalone Community Admin to approve.',
        tone: 'matcha',
      });
      await load();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to send affiliation invite.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (reqId: string) => {
    try {
      await cancelAffiliationRequest(reqId, getApiClientContext());
      pushToast({ title: 'Invite withdrawn', detail: 'No data moved · Logged to audit ledger.', tone: 'amber' });
      await load();
    } catch (err) {
      setError(formatFriendlyApiError(err));
    }
  };

  const handleDecline = async (reqId: string) => {
    try {
      await declineAffiliationRequest(reqId, {}, getApiClientContext());
      pushToast({ title: 'Community request declined', detail: 'No data moved.', tone: 'amber' });
      await load();
    } catch (err) {
      setError(formatFriendlyApiError(err));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/12 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/20 cursor-pointer"
        >
          <Link2 className="h-3.5 w-3.5" />
          Invite Existing Community (FAC ID)
        </button>
      </div>

      {open && (
        <form
          onSubmit={(e) => void handleSendInvite(e)}
          className="rounded-2xl border border-indigo-400/35 bg-[var(--bg-card)] p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Send Corporate Affiliation Invite (Blind FAC ID Entry)
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {!hasShiftPin && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/12 p-3 text-xs text-amber-200">
            <span>You haven&apos;t set a Shift PIN yet. Set one now to sign off on this transfer.</span>
            <button
              type="button"
              onClick={() => setPinSetupModalOpen(true, false)}
              className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer"
            >
              Set Shift PIN Now
            </button>
          </div>
        )}

        {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-3">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                Community FAC ID
              </label>
              <input
                type="text"
                required
                value={facCode}
                onChange={(e) => setFacCode(e.target.value.toUpperCase())}
                placeholder="FAC-10001"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                Invite Note (Optional)
              </label>
              <input
                type="text"
                value={requestNote}
                onChange={(e) => setRequestNote(e.target.value)}
                placeholder="Onboarding into corporate portfolio"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                Shift PIN
              </label>
              <input
                type="password"
                required
                autoComplete="off"
                value={shiftPin}
                onChange={(e) => setShiftPin(e.target.value)}
                placeholder="PIN"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="sm:col-span-3 flex items-end">
              <button
                type="submit"
                disabled={submitting || !facCode.trim() || !shiftPin.trim()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                Send Affiliation Invite
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Pending Incoming Requests & Outgoing Invites */}
      {(data.incoming_approvals.length > 0 || data.outgoing_requests.length > 0) && (
        <div className="space-y-2">
          {data.incoming_approvals.map((req) => (
            <div
              key={req.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/[0.06] px-3.5 py-2.5 text-xs"
            >
              <div>
                <span className="font-semibold text-[var(--text-primary)]">
                  Incoming Request: {req.facility_name} ({req.fac_code})
                </span>
                <span className="ml-2 text-[11px] text-[var(--text-secondary)]">
                  {req.resident_count} residents · {req.facility_staff_count} staff ·{' '}
                  {formatExpiryCountdown(req.expires_at)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDecline(req.id)}
                  className="rounded-lg border border-rose-500/30 px-2.5 py-1 text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => setApprovingReq(req)}
                  className="rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                >
                  Approve &amp; Transfer
                </button>
              </div>
            </div>
          ))}
          {data.outgoing_requests.map((req) => (
            <div
              key={req.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/[0.06] px-3.5 py-2.5 text-xs"
            >
              <div>
                <span className="font-semibold text-[var(--text-primary)]">
                  Outgoing Invite: {req.facility_name} ({req.fac_code})
                </span>
                <span className="ml-2 text-[11px] text-[var(--text-secondary)]">
                  Awaiting Community Admin approval · {formatExpiryCountdown(req.expires_at)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCancel(req.id)}
                className="rounded-lg border border-white/15 px-2.5 py-1 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Withdraw
              </button>
            </div>
          ))}
        </div>
      )}

      <ApproveAffiliationModal
        request={approvingReq}
        onClose={() => setApprovingReq(null)}
        onApproved={() => {
          void load();
          onTransferred?.();
        }}
      />
    </div>
  );
};
