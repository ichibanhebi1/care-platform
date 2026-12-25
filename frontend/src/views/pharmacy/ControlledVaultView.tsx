import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BriefcaseMedical,
  CheckCircle2,
  ClipboardCheck,
  Droplets,
  History,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Syringe,
  Tag,
  X,
} from 'lucide-react';
import {
  createFacilityEkit,
  fetchControlledCardLedger,
  fetchControlledCards,
  fetchControlledDiscrepancies,
  fetchEkitLog,
  fetchFacilityEkits,
  formatFriendlyApiError,
  pullEkitDose,
  receiveControlledCard,
  recordControlledWaste,
  replaceEkitSeal,
  resolveControlledDiscrepancy,
  submitControlledShiftCount,
  type ControlledCardRead,
  type ControlledDiscrepancyRead,
  type ControlledLedgerEntryRead,
  type DeaSchedule,
  type EkitLogEntryRead,
  type FacilityEkitRead,
  type MedCartRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';

const RESOLVER_ROLES = new Set([
  'director_nursing',
  'don',
  'facility_admin',
  'executive_director',
  'corp_admin',
  'org_admin',
  'super_admin',
  'platform_super_admin',
]);

function scheduleBadgeClass(sched: string): string {
  if (sched === 'II') {
    return 'border-rose-400/40 bg-rose-500/15 text-rose-200';
  }
  return 'border-violet-400/40 bg-violet-500/15 text-violet-200';
}

export const ControlledVaultView: React.FC = () => {
  const {
    activeProperty,
    activeFacilityId,
    isActiveFacilityClinical,
    isControlledVaultEnabled,
    isEkitsEnabled,
    pendingShiftCountCartId,
    setPendingShiftCountCartId,
    stationsAndCarts,
    residents,
    getApiClientContext,
    pushToast,
    setActiveWorkspace,
    setSelectedResidentId,
  } = useSymphony();
  const { profile, isPlatformStaff, isInPlatformRootOrg, facilityId: liveFacilityId } = useLiveAuth();

  const effectiveFacilityId = activeProperty?.id ?? activeFacilityId ?? liveFacilityId ?? null;
  const roleLower = (profile?.platform_role || profile?.active_role || '').toLowerCase();
  const canResolveDiscrepancies = RESOLVER_ROLES.has(roleLower);

  const allCarts = useMemo<MedCartRead[]>(() => {
    if (!stationsAndCarts) return [];
    const fromStations = stationsAndCarts.stations.flatMap((s) => s.carts ?? []);
    return [...fromStations, ...(stationsAndCarts.unassigned_carts ?? [])];
  }, [stationsAndCarts]);

  const [selectedCartId, setSelectedCartId] = useState<string>('ALL');
  const [activeTab, setActiveTab] = useState<'cards' | 'discrepancies' | 'ekits'>('cards');
  const [cards, setCards] = useState<ControlledCardRead[]>([]);
  const [discrepancies, setDiscrepancies] = useState<ControlledDiscrepancyRead[]>([]);
  const [ekits, setEkits] = useState<FacilityEkitRead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Default to the nurse's currently checked-out cart if any
  useEffect(() => {
    if (allCarts.length === 0) return;
    if (selectedCartId !== 'ALL' && allCarts.some((c) => c.id === selectedCartId)) return;
    const myCart = allCarts.find((c) => c.assigned_nurse_user_id === profile?.id);
    if (myCart) {
      setSelectedCartId(myCart.id);
    } else if (allCarts.length > 0 && selectedCartId === 'ALL') {
      const firstControlled = allCarts.find((c) => c.is_controlled_equipped) ?? allCarts[0];
      setSelectedCartId(firstControlled.id);
    }
  }, [allCarts, profile?.id, selectedCartId]);

  const loadVault = useCallback(async () => {
    if (!effectiveFacilityId || !isControlledVaultEnabled) return;
    setLoading(true);
    setError(null);
    try {
      const ctx = getApiClientContext();
      const [cardsRes, discRes, ekitsRes] = await Promise.all([
        fetchControlledCards({ facility_id: effectiveFacilityId }, ctx),
        fetchControlledDiscrepancies({ facility_id: effectiveFacilityId }, ctx),
        isEkitsEnabled
          ? fetchFacilityEkits({ facility_id: effectiveFacilityId }, ctx).catch(() => ({
              data: [] as FacilityEkitRead[],
            }))
          : Promise.resolve({ data: [] as FacilityEkitRead[] }),
      ]);
      setCards(cardsRes.data);
      setDiscrepancies(discRes.data);
      setEkits(ekitsRes.data);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load Controlled Substances Vault.'));
    } finally {
      setLoading(false);
    }
  }, [effectiveFacilityId, getApiClientContext, isControlledVaultEnabled, isEkitsEnabled]);

  useEffect(() => {
    if (!isEkitsEnabled && activeTab === 'ekits') {
      setActiveTab('cards');
    }
  }, [isEkitsEnabled, activeTab]);

  useEffect(() => {
    void loadVault();
  }, [loadVault]);

  // Receive Card Modal state
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [recCartId, setRecCartId] = useState('');
  const [recTarget, setRecTarget] = useState<'resident' | 'ekit'>('resident');
  const [recEkitId, setRecEkitId] = useState('');
  const [recResidentId, setRecResidentId] = useState('');

  // Named E-Kit creation & seal replacement state
  const [showAddEkit, setShowAddEkit] = useState(false);
  const [ekitName, setEkitName] = useState('');
  const [ekitStationId, setEkitStationId] = useState('');
  const [ekitPharmacy, setEkitPharmacy] = useState('');
  const [ekitSeal, setEkitSeal] = useState('');
  const [savingEkit, setSavingEkit] = useState(false);
  const [sealTargetEkit, setSealTargetEkit] = useState<FacilityEkitRead | null>(null);
  const [newSealNumber, setNewSealNumber] = useState('');
  const [sealReason, setSealReason] = useState('');
  const [savingSeal, setSavingSeal] = useState(false);

  // E-Kit Emergency Pull Modal state
  const [pullTargetEkit, setPullTargetEkit] = useState<FacilityEkitRead | null>(null);
  const [pullCardId, setPullCardId] = useState('');
  const [pullResidentId, setPullResidentId] = useState('');
  const [pullQty, setPullQty] = useState('1');
  const [pullNewSeal, setPullNewSeal] = useState('');
  const [pullWitnessEmail, setPullWitnessEmail] = useState('');
  const [pullWitnessPin, setPullWitnessPin] = useState('');
  const [pullNotes, setPullNotes] = useState('');
  const [pullSubmitting, setPullSubmitting] = useState(false);

  // E-Kit Activity & Seal Log Drawer state
  const [logTargetEkit, setLogTargetEkit] = useState<FacilityEkitRead | null>(null);
  const [ekitLogEntries, setEkitLogEntries] = useState<EkitLogEntryRead[]>([]);
  const [loadingEkitLog, setLoadingEkitLog] = useState(false);

  const openEkitLog = async (ek: FacilityEkitRead) => {
    setLogTargetEkit(ek);
    setLoadingEkitLog(true);
    try {
      const res = await fetchEkitLog(ek.id, getApiClientContext());
      setEkitLogEntries(res.data);
    } catch (err) {
      pushToast({ title: 'Unable to load E-Kit log', detail: formatFriendlyApiError(err), tone: 'coral' });
      setEkitLogEntries([]);
    } finally {
      setLoadingEkitLog(false);
    }
  };

  const handlePullEkitDose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pullTargetEkit || !pullCardId || !pullResidentId || !pullNewSeal.trim()) return;
    setPullSubmitting(true);
    try {
      const res = await pullEkitDose(
        pullTargetEkit.id,
        {
          card_id: pullCardId,
          resident_id: pullResidentId,
          quantity: Number(pullQty) || 1,
          new_seal_number: pullNewSeal.trim(),
          witness_email: pullWitnessEmail.trim() || null,
          witness_pin: pullWitnessPin.trim() || null,
          notes: pullNotes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Emergency Dose Pulled',
        detail: `${res.data.quantity_pulled} unit(s) pulled · New Seal #${res.data.new_seal_number}${res.data.needs_restock ? ' · Restock Needed' : ''}`,
        tone: res.data.needs_restock ? 'amber' : 'matcha',
      });
      setPullTargetEkit(null);
      setPullCardId('');
      setPullResidentId('');
      setPullQty('1');
      setPullNewSeal('');
      setPullWitnessEmail('');
      setPullWitnessPin('');
      setPullNotes('');
      await loadVault();
    } catch (err) {
      pushToast({ title: 'Unable to pull dose', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setPullSubmitting(false);
    }
  };
  const [recMedName, setRecMedName] = useState('');
  const [recStrength, setRecStrength] = useState('');
  const [recForm] = useState('Tablet (Blister Pack)');
  const [recSchedule, setRecSchedule] = useState<DeaSchedule>('II');
  const [recRx, setRecRx] = useState('');
  const [recLot, setRecLot] = useState('');
  const [recExp, setRecExp] = useState('');
  const [recQty, setRecQty] = useState('30');
  const [recUnit, setRecUnit] = useState('tablet');
  const [recWitnessEmail, setRecWitnessEmail] = useState('');
  const [recWitnessPin, setRecWitnessPin] = useState('');
  const [recSubmitting, setRecSubmitting] = useState(false);

  // Waste Modal state
  const [wasteCard, setWasteCard] = useState<ControlledCardRead | null>(null);
  const [wasteQty, setWasteQty] = useState('1');
  const [wasteReason, setWasteReason] = useState('');
  const [wasteWitnessEmail, setWasteWitnessEmail] = useState('');
  const [wasteWitnessPin, setWasteWitnessPin] = useState('');
  const [wasteSubmitting, setWasteSubmitting] = useState(false);

  // Shift-Change Count Drawer state
  const [shiftCountOpen, setShiftCountOpen] = useState(false);
  const [shiftLabel, setShiftLabel] = useState('Day → Evening Shift Change');
  const [countedMap, setCountedMap] = useState<Record<string, string>>({});
  const [countNoteMap, setCountNoteMap] = useState<Record<string, string>>({});
  const [shiftWitnessEmail, setShiftWitnessEmail] = useState('');
  const [shiftWitnessPin, setShiftWitnessPin] = useState('');
  const [shiftSubmitting, setShiftSubmitting] = useState(false);

  // Ledger Drawer state
  const [ledgerCard, setLedgerCard] = useState<ControlledCardRead | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<ControlledLedgerEntryRead[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  // Resolve Discrepancy Modal state
  const [resolvingDisc, setResolvingDisc] = useState<ControlledDiscrepancyRead | null>(null);
  const [resNote, setResNote] = useState('');
  const [resAdjustBalance, setResAdjustBalance] = useState(false);
  const [resAdjustedQty, setResAdjustedQty] = useState('');
  const [resWitnessEmail, setResWitnessEmail] = useState('');
  const [resWitnessPin, setResWitnessPin] = useState('');
  const [resSubmitting, setResSubmitting] = useState(false);

  // Auto-open Shift-Change Count drawer when launched from Today Hub or Cart Check-Out Interlock
  useEffect(() => {
    if (!pendingShiftCountCartId || loading) return;
    const targetCart =
      pendingShiftCountCartId !== '__AUTO__'
        ? pendingShiftCountCartId
        : allCarts.find((c) => c.assigned_nurse_user_id === profile?.id)?.id ?? allCarts[0]?.id;
    if (targetCart) {
      setSelectedCartId(targetCart);
      const cartCards = cards.filter((c) => c.cart_id === targetCart && c.status === 'active');
      const initial: Record<string, string> = {};
      cartCards.forEach((c) => {
        initial[c.id] = String(c.current_balance);
      });
      setCountedMap(initial);
      setCountNoteMap({});
      setShiftWitnessEmail('');
      setShiftWitnessPin('');
      setShiftCountOpen(true);
    }
    setPendingShiftCountCartId(null);
  }, [pendingShiftCountCartId, loading, allCarts, cards, profile?.id, setPendingShiftCountCartId]);

  // Strict clinical community & toggle gate
  if (isInPlatformRootOrg || !activeProperty || !isActiveFacilityClinical || !isControlledVaultEnabled) {
    return (
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center space-y-2">
        <Lock className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
        <div className="text-sm font-semibold text-[var(--text-primary)]">
          {!isControlledVaultEnabled
            ? 'Controlled Inventory & Shift Counts Is Disabled for This Community'
            : 'Controlled Substances Vault Requires an Active Clinical Community'}
        </div>
        <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
          {!isControlledVaultEnabled
            ? 'Enable Controlled Inventory & Shift Counts under Admin & Security → Modules & Integrations → Pharmacy & Narcotics Inventory.'
            : 'Select a clinical community (FAC ID) with eMAR or Pharmacy enabled from the top switcher to manage DEA Schedule II–V control cards and shift counts.'}
        </p>
      </div>
    );
  }

  const visibleCards =
    selectedCartId === 'ALL' ? cards : cards.filter((c) => c.cart_id === selectedCartId);
  const activeCartCards = visibleCards.filter((c) => c.status === 'active');
  const visibleDiscrepancies =
    selectedCartId === 'ALL'
      ? discrepancies
      : discrepancies.filter((d) => d.cart_id === selectedCartId);
  const openDiscrepancies = discrepancies.filter((d) => d.status !== 'resolved');

  const openReceiveModal = () => {
    setRecCartId(selectedCartId !== 'ALL' ? selectedCartId : allCarts[0]?.id ?? '');
    setRecTarget('resident');
    setRecEkitId(ekits[0]?.id ?? '');
    setRecResidentId('');
    setRecMedName('');
    setRecStrength('');
    setRecRx('');
    setRecLot('');
    setRecExp('');
    setRecQty('30');
    setRecUnit('tablet');
    setRecWitnessEmail('');
    setRecWitnessPin('');
    setReceiveOpen(true);
  };

  const openResidentChart = (residentId: string | null | undefined, residentName: string | null | undefined) => {
    if (!residentId) return;
    setSelectedResidentId(residentId);
    setActiveWorkspace('ehr');
    pushToast({ title: 'Opening Chart', detail: residentName ?? 'Resident', tone: 'indigo' });
  };

  const handleCreateEkit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ekitName.trim() || !effectiveFacilityId) return;
    setSavingEkit(true);
    try {
      await createFacilityEkit(
        {
          facility_id: effectiveFacilityId,
          station_id: ekitStationId || null,
          name: ekitName.trim(),
          kit_type: 'controlled',
          pharmacy_name: ekitPharmacy.trim() || null,
          current_seal_number: ekitSeal.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Emergency Kit Created',
        detail: `${ekitName.trim()} is ready for controlled E-Kit stock.`,
        tone: 'matcha',
      });
      setEkitName('');
      setEkitStationId('');
      setEkitPharmacy('');
      setEkitSeal('');
      setShowAddEkit(false);
      await loadVault();
    } catch (err) {
      pushToast({ title: 'Unable to create E-Kit', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setSavingEkit(false);
    }
  };

  const handleReplaceSeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sealTargetEkit || !newSealNumber.trim()) return;
    setSavingSeal(true);
    try {
      await replaceEkitSeal(
        sealTargetEkit.id,
        { new_seal_number: newSealNumber.trim(), reason: sealReason.trim() || null },
        getApiClientContext()
      );
      pushToast({
        title: 'Breakaway Seal Updated',
        detail: `${sealTargetEkit.name} → Seal #${newSealNumber.trim()} logged to audit ledger.`,
        tone: 'matcha',
      });
      setSealTargetEkit(null);
      setNewSealNumber('');
      setSealReason('');
      await loadVault();
    } catch (err) {
      pushToast({ title: 'Unable to replace seal', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setSavingSeal(false);
    }
  };

  const handleReceiveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recMedName.trim() || !recWitnessEmail.trim() || !recWitnessPin.trim()) return;
    if (recTarget === 'resident' && !recCartId) return;
    if (recTarget === 'ekit' && !recEkitId) return;
    setRecSubmitting(true);
    try {
      await receiveControlledCard(
        {
          facility_id: effectiveFacilityId,
          cart_id: recTarget === 'ekit' ? recCartId || null : recCartId,
          assignment_target: recTarget,
          ekit_id: recTarget === 'ekit' ? recEkitId : null,
          resident_id: recTarget === 'ekit' ? null : recResidentId || null,
          is_emergency_kit: recTarget === 'ekit',
          medication_name: recMedName.trim(),
          strength: recStrength.trim() || null,
          dosage_form: recForm.trim() || null,
          dea_schedule: recSchedule,
          rx_number: recRx.trim() || null,
          lot_number: recLot.trim() || null,
          expires_on: recExp || null,
          initial_quantity: Number(recQty),
          unit: recUnit.trim() || 'tablet',
          witness_email: recWitnessEmail.trim(),
          witness_pin: recWitnessPin.trim(),
        },
        getApiClientContext()
      );
      pushToast({
        title: `Received C-${recSchedule} Card`,
        detail: `${recMedName.trim()} (${recQty} ${recUnit}) logged with dual-nurse verification.`,
        tone: 'matcha',
      });
      setReceiveOpen(false);
      await loadVault();
    } catch (err) {
      pushToast({
        title: 'Unable to receive controlled card',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setRecSubmitting(false);
    }
  };

  const handleWasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wasteCard || !wasteReason.trim() || !wasteWitnessEmail.trim() || !wasteWitnessPin.trim()) return;
    setWasteSubmitting(true);
    try {
      const res = await recordControlledWaste(
        wasteCard.id,
        {
          quantity_wasted: Number(wasteQty),
          reason: wasteReason.trim(),
          witness_email: wasteWitnessEmail.trim(),
          witness_pin: wasteWitnessPin.trim(),
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Controlled Waste Recorded',
        detail: `${wasteCard.medication_name} · New balance: ${res.data.current_balance} ${res.data.unit}${res.data.status === 'depleted' ? ' (Depleted)' : ''}`,
        tone: 'amber',
      });
      setWasteCard(null);
      await loadVault();
    } catch (err) {
      pushToast({
        title: 'Waste logging blocked',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setWasteSubmitting(false);
    }
  };

  const openShiftCountDrawer = () => {
    const initial: Record<string, string> = {};
    activeCartCards.forEach((c) => {
      initial[c.id] = String(c.current_balance);
    });
    setCountedMap(initial);
    setCountNoteMap({});
    setShiftWitnessEmail('');
    setShiftWitnessPin('');
    setShiftCountOpen(true);
  };

  const handleShiftCountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetCartId = selectedCartId !== 'ALL' ? selectedCartId : activeCartCards[0]?.cart_id;
    if (!targetCartId || activeCartCards.length === 0) return;
    setShiftSubmitting(true);
    try {
      const res = await submitControlledShiftCount(
        {
          facility_id: effectiveFacilityId,
          cart_id: targetCartId,
          shift_label: shiftLabel.trim() || 'Shift Change Count',
          counts: activeCartCards.map((c) => ({
            card_id: c.id,
            counted_qty: Number(countedMap[c.id] ?? c.current_balance),
            note: countNoteMap[c.id]?.trim() || null,
          })),
          witness_email: shiftWitnessEmail.trim(),
          witness_pin: shiftWitnessPin.trim(),
        },
        getApiClientContext()
      );
      pushToast({
        title:
          res.data.discrepancy_count > 0
            ? `Shift Count Flagged ${res.data.discrepancy_count} Variance(s)`
            : 'Shift Count Balanced',
        detail:
          res.data.discrepancy_count > 0
            ? 'Open discrepancy ticket(s) created for DON / Admin investigation.'
            : `All ${res.data.total_cards_counted} controlled cards verified with dual-nurse sign-off.`,
        tone: res.data.discrepancy_count > 0 ? 'coral' : 'matcha',
      });
      setShiftCountOpen(false);
      if (res.data.discrepancy_count > 0) setActiveTab('discrepancies');
      await loadVault();
    } catch (err) {
      pushToast({
        title: 'Shift count failed',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setShiftSubmitting(false);
    }
  };

  const openLedgerDrawer = async (card: ControlledCardRead) => {
    setLedgerCard(card);
    setLedgerLoading(true);
    try {
      const res = await fetchControlledCardLedger(card.id, getApiClientContext());
      setLedgerEntries(res.data);
    } catch {
      setLedgerEntries([]);
    } finally {
      setLedgerLoading(false);
    }
  };

  const handleResolveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvingDisc || !resNote.trim()) return;
    setResSubmitting(true);
    try {
      await resolveControlledDiscrepancy(
        resolvingDisc.id,
        {
          resolution_note: resNote.trim(),
          adjust_balance: resAdjustBalance,
          adjusted_balance: resAdjustBalance && resAdjustedQty !== '' ? Number(resAdjustedQty) : null,
          witness_email: resAdjustBalance ? resWitnessEmail.trim() : null,
          witness_pin: resAdjustBalance ? resWitnessPin.trim() : null,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Discrepancy Resolved',
        detail: 'Resolution logged immutably to controlled count ledger and core_audit.',
        tone: 'matcha',
      });
      setResolvingDisc(null);
      await loadVault();
    } catch (err) {
      pushToast({
        title: 'Unable to resolve discrepancy',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setResSubmitting(false);
    }
  };

  const mismatchCountInDrawer = activeCartCards.filter(
    (c) => Number(countedMap[c.id] ?? c.current_balance) !== c.current_balance
  ).length;

  return (
    <div className="space-y-4">
      {/* Header + Actions */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Controlled Substances &amp; C-II Narcotics Vault · {activeProperty.name}
            </h2>
            {openDiscrepancies.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200">
                <ShieldAlert className="h-3 w-3" />
                {openDiscrepancies.length} Open Discrepanc{openDiscrepancies.length === 1 ? 'y' : 'ies'}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Cart-scoped DEA Schedule II–V running inventory with mandatory dual-nurse Witness Shift PIN sign-off and append-only audit ledger.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadVault()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={openReceiveModal}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            Receive Controlled Card
          </button>
          <button
            type="button"
            disabled={activeCartCards.length === 0 || selectedCartId === 'ALL'}
            onClick={openShiftCountDrawer}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
            title={selectedCartId === 'ALL' ? 'Select a specific cart to run shift-change count' : undefined}
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            Start Shift-Change Count
          </button>
        </div>
      </div>

      {/* Cart Selector Pill Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedCartId('ALL')}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
            selectedCartId === 'ALL'
              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          All Carts
          <span className="rounded-full bg-white/10 px-1.5 py-px font-mono text-[10px]">
            {cards.filter((c) => c.status === 'active').length}
          </span>
        </button>
        {allCarts.map((cart) => {
          const cartActiveCount = cards.filter((c) => c.cart_id === cart.id && c.status === 'active').length;
          const cartDiscCount = discrepancies.filter((d) => d.cart_id === cart.id && d.status !== 'resolved').length;
          const isSelected = selectedCartId === cart.id;
          return (
            <button
              key={cart.id}
              type="button"
              onClick={() => setSelectedCartId(cart.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                isSelected
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span>{cart.name}</span>
              <span className="rounded-full bg-white/10 px-1.5 py-px font-mono text-[10px]">
                {cartActiveCount}
              </span>
              {cartDiscCount > 0 && (
                <span className="rounded-full bg-rose-500/25 px-1.5 py-px font-mono text-[10px] text-rose-200">
                  {cartDiscCount} !
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Sub-view Switcher: Control Cards vs Discrepancy Investigation */}
      <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('cards')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
            activeTab === 'cards'
              ? 'bg-[var(--accent-primary)] text-white'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          Active Control Cards ({visibleCards.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('discrepancies')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
            activeTab === 'discrepancies'
              ? 'bg-rose-600 text-white'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          Discrepancy Investigation ({visibleDiscrepancies.filter((d) => d.status !== 'resolved').length})
        </button>
        {isEkitsEnabled && (
          <button
            type="button"
            onClick={() => setActiveTab('ekits')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
              activeTab === 'ekits'
                ? 'bg-amber-600 text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <BriefcaseMedical className="h-3.5 w-3.5" />
            E-Kits ({ekits.length})
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* TAB A: Active Control Cards Table */}
      {activeTab === 'cards' && (
        <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <tr>
                <th className="px-4 py-3">Resident / E-Kit</th>
                <th className="px-4 py-3">Medication &amp; Strength</th>
                <th className="px-4 py-3">Schedule</th>
                <th className="px-4 py-3">Rx # / Lot / Exp</th>
                <th className="px-4 py-3 text-right">Live Balance</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && visibleCards.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-[var(--text-muted)]">
                    <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
                    Loading controlled substance inventory…
                  </td>
                </tr>
              ) : visibleCards.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-[var(--text-muted)]">
                    No controlled substance cards on this cart yet. Click{' '}
                    <strong>Receive Controlled Card</strong> to check in stock with dual-nurse verification.
                  </td>
                </tr>
              ) : (
                visibleCards.map((card) => (
                  <tr key={card.id} className="hover:bg-[var(--bg-subtle)]/40">
                    <td className="px-4 py-3">
                      {card.is_emergency_kit ? (
                        <div className="space-y-0.5">
                          <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-amber-200">
                            E-KIT{card.ekit_name ? ` · ${card.ekit_name}` : ''}
                          </span>
                          {card.ekit_seal_number && (
                            <div className="font-mono text-[10px] text-amber-300/80">
                              Seal #{card.ekit_seal_number}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="font-semibold text-[var(--text-primary)] cursor-pointer" onClick={() => openResidentChart(card.resident_id, card.resident_name)}>
                          {card.resident_name || 'Assigned Resident'}
                        </div>
                      )}
                      {card.cart_name && (
                        <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">{card.cart_name}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[var(--text-primary)]">
                        {card.medication_name} {card.strength ? `· ${card.strength}` : ''}
                      </div>
                      <div className="text-[10.5px] text-[var(--text-muted)]">
                        {card.dosage_form || card.unit} · Status:{' '}
                        <span className="capitalize">{card.status}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${scheduleBadgeClass(
                          card.dea_schedule
                        )}`}
                      >
                        C-{card.dea_schedule}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-secondary)]">
                      <div className="cursor-pointer" onClick={() => openResidentChart(card.resident_id, card.resident_name)}>{card.rx_number || '—'}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {[card.lot_number, card.expires_on ? `Exp ${card.expires_on}` : null]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        {card.current_balance}{' '}
                        <span className="text-[10.5px] font-normal text-[var(--text-muted)]">
                          {card.unit}
                        </span>
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        of {card.initial_quantity} initial
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={card.status !== 'active' || card.current_balance <= 0}
                          onClick={() => {
                            setWasteCard(card);
                            setWasteQty('1');
                            setWasteReason('');
                            setWasteWitnessEmail('');
                            setWasteWitnessPin('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-40 cursor-pointer"
                        >
                          <Droplets className="h-3 w-3" />
                          Log Waste
                        </button>
                        <button
                          type="button"
                          onClick={() => void openLedgerDrawer(card)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
                        >
                          <History className="h-3 w-3" />
                          Count Ledger
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB B: Discrepancy Investigation */}
      {activeTab === 'discrepancies' && (
        <div className="space-y-3">
          {visibleDiscrepancies.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center space-y-1.5">
              <CheckCircle2 className="mx-auto h-6 w-6 text-emerald-400" />
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Zero Controlled Discrepancies on Record
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                All shift-change controlled counts are balanced.
              </p>
            </div>
          ) : (
            visibleDiscrepancies.map((d) => (
              <div
                key={d.id}
                className={`rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
                  d.status === 'resolved'
                    ? 'border-[var(--border-subtle)] bg-[var(--bg-card)] opacity-80'
                    : 'border-rose-400/40 bg-rose-500/[0.06]'
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                        d.status === 'resolved'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-rose-500/25 text-rose-200'
                      }`}
                    >
                      {d.status}
                    </span>
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {d.medication_name || 'Controlled Card'}
                      {d.dea_schedule ? ` (C-${d.dea_schedule})` : ''}
                    </span>
                    {d.cart_name && (
                      <span className="text-[11px] text-[var(--text-muted)]">· {d.cart_name}</span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                    Expected: <strong>{d.expected_qty}</strong> · Counted:{' '}
                    <strong>{d.counted_qty}</strong> · Variance:{' '}
                    <strong className={d.variance < 0 ? 'text-rose-300' : 'text-amber-300'}>
                      {d.variance > 0 ? `+${d.variance}` : d.variance}
                    </strong>
                  </div>
                  {d.resolution_note && (
                    <div className="text-[11px] text-emerald-300">
                      Resolution: {d.resolution_note}
                    </div>
                  )}
                </div>

                {d.status !== 'resolved' && (
                  <button
                    type="button"
                    disabled={!canResolveDiscrepancies && !isPlatformStaff}
                    onClick={() => {
                      setResolvingDisc(d);
                      setResNote('');
                      setResAdjustBalance(false);
                      setResAdjustedQty(String(d.counted_qty));
                      setResWitnessEmail('');
                      setResWitnessPin('');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-40 cursor-pointer"
                    title={
                      !canResolveDiscrepancies
                        ? 'DON, Facility Admin, or Corporate Admin required'
                        : undefined
                    }
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Resolve as DON / Admin
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB C: Named Floor / Station E-Kits */}
      {activeTab === 'ekits' && isEkitsEnabled && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[var(--text-secondary)]">
              Track tamper-evident breakaway seal numbers and floor/station assignments for emergency medication boxes.
            </div>
            {(canResolveDiscrepancies || isPlatformStaff) && (
              <button
                type="button"
                onClick={() => setShowAddEkit((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add E-Kit
              </button>
            )}
          </div>

          {showAddEkit && (
            <form
              onSubmit={(e) => void handleCreateEkit(e)}
              className="rounded-2xl border border-amber-400/35 bg-[var(--bg-card)] p-4 space-y-3"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">E-Kit Name</label>
                  <input
                    type="text"
                    required
                    value={ekitName}
                    onChange={(e) => setEkitName(e.target.value)}
                    placeholder="e.g., 2nd Floor Maple AL E-Kit"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Location / Station</label>
                  <select
                    value={ekitStationId}
                    onChange={(e) => setEkitStationId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="">Central Med Room (Facility-Wide)</option>
                    {(stationsAndCarts?.stations ?? []).map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Partner Pharmacy</label>
                  <input
                    type="text"
                    value={ekitPharmacy}
                    onChange={(e) => setEkitPharmacy(e.target.value)}
                    placeholder="e.g., Omnicare LTC"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Initial Breakaway Seal #</label>
                  <input
                    type="text"
                    value={ekitSeal}
                    onChange={(e) => setEkitSeal(e.target.value)}
                    placeholder="e.g., SEAL-482910"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddEkit(false)}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEkit}
                  className="rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
                >
                  {savingEkit ? 'Saving…' : 'Create E-Kit'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {ekits.map((ek) => (
              <div
                key={ek.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 flex items-start justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <BriefcaseMedical className="h-4 w-4 text-amber-400 shrink-0" />
                    <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                      {ek.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {ek.station_name || 'Central Med Room (Facility-Wide)'} · {ek.active_card_count} active card
                    {ek.active_card_count === 1 ? '' : 's'}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
                    <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 font-mono text-amber-200">
                      <Tag className="h-3 w-3" />
                      {ek.current_seal_number ? `Seal #${ek.current_seal_number}` : 'Unsealed'}
                    </span>
                    {ek.pharmacy_name && (
                      <span className="text-[var(--text-muted)]">{ek.pharmacy_name}</span>
                    )}
                  </div>
                </div>
                <div className="flex flex-col gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const ekCards = cards.filter((c) => c.ekit_id === ek.id && c.status === 'active');
                      setPullTargetEkit(ek);
                      setPullCardId(ekCards[0]?.id ?? '');
                      setPullResidentId(residents[0]?.id ?? '');
                      setPullQty('1');
                      setPullNewSeal('');
                      setPullWitnessEmail('');
                      setPullWitnessPin('');
                      setPullNotes('');
                    }}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                  >
                    <Syringe className="h-3 w-3" />
                    Pull Dose for Resident
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSealTargetEkit(ek);
                      setNewSealNumber('');
                      setSealReason('');
                    }}
                    className="rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                  >
                    Replace Seal #
                  </button>
                  <button
                    type="button"
                    onClick={() => void openEkitLog(ek)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <ScrollText className="h-3 w-3" />
                    Pull &amp; Seal Log
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pull Dose for Resident Modal */}
      {pullTargetEkit && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setPullTargetEkit(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handlePullEkitDose(e)}
            className="w-full max-w-md rounded-2xl border border-emerald-400/35 bg-[var(--bg-card)] p-5 shadow-2xl space-y-3.5"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Pull Emergency Dose from E-Kit</h3>
                <p className="text-[11px] text-slate-400">
                  {pullTargetEkit.name} · Current Seal:{' '}
                  <strong className="font-mono text-amber-200">{pullTargetEkit.current_seal_number || 'Unsealed'}</strong>
                </p>
              </div>
              <button type="button" onClick={() => setPullTargetEkit(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">E-Kit Medication Card</label>
                <select
                  required
                  value={pullCardId}
                  onChange={(e) => setPullCardId(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                >
                  <option value="">Select active card…</option>
                  {cards
                    .filter((c) => c.ekit_id === pullTargetEkit.id && c.status === 'active')
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.medication_name} {c.strength || ''} · DEA {c.dea_schedule} (Bal: {c.current_balance} {c.unit})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Resident</label>
                <select
                  required
                  value={pullResidentId}
                  onChange={(e) => setPullResidentId(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                >
                  <option value="">Select resident…</option>
                  {residents.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.displayName} ({r.room})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-300">Quantity Pulled</label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.5"
                    required
                    value={pullQty}
                    onChange={(e) => setPullQty(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-300">New Breakaway Seal #</label>
                  <input
                    type="text"
                    required
                    value={pullNewSeal}
                    onChange={(e) => setPullNewSeal(e.target.value)}
                    placeholder="SEAL-NEW-01"
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-300">Witness Email</label>
                  <input
                    type="email"
                    required
                    value={pullWitnessEmail}
                    onChange={(e) => setPullWitnessEmail(e.target.value)}
                    placeholder="witness@community.org"
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-300">Witness Shift PIN</label>
                  <input
                    type="password"
                    required
                    value={pullWitnessPin}
                    onChange={(e) => setPullWitnessPin(e.target.value)}
                    placeholder="4–6 digits"
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Notes (Optional)</label>
                <input
                  type="text"
                  value={pullNotes}
                  onChange={(e) => setPullNotes(e.target.value)}
                  placeholder="Clinical reason or pharmacy restock ticket…"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPullTargetEkit(null)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={pullSubmitting}
                className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
              >
                {pullSubmitting ? 'Recording…' : 'Confirm Pull & Reseal'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* E-Kit Pull & Seal Log Drawer */}
      {logTargetEkit && (
        <div
          className="fixed inset-0 z-[100] flex justify-end bg-black/70 backdrop-blur-sm"
          onClick={() => setLogTargetEkit(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="h-full w-full max-w-lg overflow-y-auto border-l border-white/15 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between border-b border-white/10 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <ScrollText className="h-4 w-4 text-amber-400" />
                  E-Kit Pull &amp; Seal Log
                </h3>
                <p className="text-[11px] text-slate-400">
                  {logTargetEkit.name} · Current Seal:{' '}
                  <strong className="font-mono text-amber-200">{logTargetEkit.current_seal_number || 'Unsealed'}</strong>
                </p>
              </div>
              <button type="button" onClick={() => setLogTargetEkit(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {loadingEkitLog ? (
              <div className="py-10 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading E-Kit activity log…
              </div>
            ) : ekitLogEntries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/15 p-6 text-center text-xs text-slate-400">
                No emergency pulls or seal changes recorded for this E-Kit yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {ekitLogEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-white/10 bg-[var(--bg-input)] p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          entry.event_type === 'ekit_dose_pulled'
                            ? 'bg-emerald-500/20 text-emerald-200'
                            : 'bg-amber-500/20 text-amber-200'
                        }`}
                      >
                        {entry.event_type === 'ekit_dose_pulled' ? 'Emergency Pull' : 'Seal Replaced'}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {new Date(entry.created_at).toLocaleString()}
                      </span>
                    </div>
                    {entry.medication_name && (
                      <div className="font-semibold text-white">
                        {entry.medication_name}
                        {entry.quantity_pulled != null ? ` · -${entry.quantity_pulled} (Bal: ${entry.new_balance ?? '—'})` : ''}
                      </div>
                    )}
                    {entry.resident_name && (
                      <div className="text-[11px] text-slate-300">Resident: {entry.resident_name}</div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-[10.5px] font-mono text-amber-200">
                      <span>
                        Seal: {entry.old_seal_number || 'None'} → {entry.new_seal_number || '—'}
                      </span>
                      {entry.needs_restock && (
                        <span className="rounded bg-rose-500/25 px-1.5 py-0.5 text-[9.5px] font-sans font-semibold text-rose-200">
                          Restock Needed
                        </span>
                      )}
                    </div>
                    <div className="text-[10.5px] text-slate-400">
                      By: {entry.actor_name || 'Staff'}
                      {entry.witness_name ? ` · Witness: ${entry.witness_name}` : ''}
                    </div>
                    {entry.notes && <div className="text-[10.5px] text-slate-300 italic">{entry.notes}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Replace E-Kit Seal Modal */}
      {sealTargetEkit && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setSealTargetEkit(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleReplaceSeal(e)}
            className="w-full max-w-md rounded-2xl border border-amber-400/35 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Replace E-Kit Breakaway Seal</h3>
                <p className="text-[11px] text-slate-400">
                  {sealTargetEkit.name} · Current Seal:{' '}
                  <strong className="font-mono text-amber-200">
                    {sealTargetEkit.current_seal_number || 'None'}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSealTargetEkit(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">New Breakaway Seal Number</label>
                <input
                  type="text"
                  required
                  value={newSealNumber}
                  onChange={(e) => setNewSealNumber(e.target.value)}
                  placeholder="e.g., SEAL-591024"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Reason (Optional)</label>
                <input
                  type="text"
                  value={sealReason}
                  onChange={(e) => setSealReason(e.target.value)}
                  placeholder="e.g., Restocked after STAT pain dose"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSealTargetEkit(null)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSeal}
                className="rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
              >
                {savingSeal ? 'Updating…' : 'Record New Seal'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Receive Controlled Card Modal */}
      {receiveOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setReceiveOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleReceiveSubmit(e)}
            className="w-full max-w-lg rounded-2xl border border-emerald-400/35 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Receive Controlled Substance Card</h3>
                <p className="text-[11px] text-slate-400">
                  Requires dual-nurse verification with a second user’s Argon2id Shift PIN.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiveOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Med Cart</label>
                <select
                  required
                  value={recCartId}
                  onChange={(e) => setRecCartId(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                >
                  {allCarts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">DEA Schedule</label>
                <select
                  value={recSchedule}
                  onChange={(e) => setRecSchedule(e.target.value as DeaSchedule)}
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                >
                  <option value="II">Schedule II (C-II)</option>
                  <option value="III">Schedule III (C-III)</option>
                  <option value="IV">Schedule IV (C-IV)</option>
                  <option value="V">Schedule V (C-V)</option>
                </select>
              </div>

              {isEkitsEnabled && (
                <div className="sm:col-span-2 grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-1">
                  <button
                    type="button"
                    onClick={() => setRecTarget('resident')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                      recTarget === 'resident'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Resident Supply
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecTarget('ekit')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                      recTarget === 'ekit'
                        ? 'bg-amber-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Assign to E-Kit
                  </button>
                </div>
              )}

              {recTarget === 'ekit' && isEkitsEnabled ? (
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-slate-300">Target E-Kit</label>
                  <select
                    required
                    value={recEkitId}
                    onChange={(e) => setRecEkitId(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                  >
                    <option value="">Select active E-Kit…</option>
                    {ekits.map((ek) => (
                      <option key={ek.id} value={ek.id}>
                        {ek.name} · {ek.station_name || 'Central Med Room'}
                        {ek.current_seal_number ? ` · Seal #${ek.current_seal_number}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-slate-300">Resident</label>
                  <select
                    required
                    value={recResidentId}
                    onChange={(e) => setRecResidentId(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                  >
                    <option value="">Select resident…</option>
                    {residents.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.displayName} ({r.room})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Medication Name</label>
                <input
                  type="text"
                  required
                  value={recMedName}
                  onChange={(e) => setRecMedName(e.target.value)}
                  placeholder="e.g., Oxycodone HCl"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Strength</label>
                <input
                  type="text"
                  value={recStrength}
                  onChange={(e) => setRecStrength(e.target.value)}
                  placeholder="e.g., 5 mg"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Initial Quantity</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={recQty}
                  onChange={(e) => setRecQty(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Unit / Form</label>
                <input
                  type="text"
                  value={recUnit}
                  onChange={(e) => setRecUnit(e.target.value)}
                  placeholder="tablet, mL, patch"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Rx Number</label>
                <input
                  type="text"
                  value={recRx}
                  onChange={(e) => setRecRx(e.target.value)}
                  placeholder="RX-C2-..."
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Lot / Expiration</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={recLot}
                    onChange={(e) => setRecLot(e.target.value)}
                    placeholder="Lot #"
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-2 py-2 font-mono text-xs text-white"
                  />
                  <input
                    type="date"
                    value={recExp}
                    onChange={(e) => setRecExp(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-2 py-2 text-xs text-white"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-amber-400/30 bg-amber-500/[0.06] p-3 space-y-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
                <KeyRound className="h-3.5 w-3.5" />
                Second-Nurse Witness Sign-Off (Segregation of Duties)
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="email"
                  required
                  value={recWitnessEmail}
                  onChange={(e) => setRecWitnessEmail(e.target.value)}
                  placeholder="Witness email"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  value={recWitnessPin}
                  onChange={(e) => setRecWitnessPin(e.target.value)}
                  placeholder="Witness 4–6 digit Shift PIN"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReceiveOpen(false)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={recSubmitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
              >
                {recSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Receive &amp; Co-Sign
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Waste Modal */}
      {wasteCard && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setWasteCard(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleWasteSubmit(e)}
            className="w-full max-w-md rounded-2xl border border-amber-400/35 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Log Witnessed Waste / Destruction</h3>
                <p className="text-[11px] text-slate-400">
                  {wasteCard.medication_name} · Current balance:{' '}
                  <strong>
                    {wasteCard.current_balance} {wasteCard.unit}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWasteCard(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Quantity Wasted</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={wasteCard.current_balance}
                  required
                  value={wasteQty}
                  onChange={(e) => setWasteQty(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Reason</label>
                <input
                  type="text"
                  required
                  value={wasteReason}
                  onChange={(e) => setWasteReason(e.target.value)}
                  placeholder="e.g., Partial dose wasted, dropped tablet, resident refused"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="email"
                  required
                  value={wasteWitnessEmail}
                  onChange={(e) => setWasteWitnessEmail(e.target.value)}
                  placeholder="Witness email"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  value={wasteWitnessPin}
                  onChange={(e) => setWasteWitnessPin(e.target.value)}
                  placeholder="Witness Shift PIN"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setWasteCard(null)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={wasteSubmitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
              >
                {wasteSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Record Waste
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Shift-Change Count Drawer */}
      {shiftCountOpen && (
        <div
          className="fixed inset-0 z-[100] flex justify-end bg-black/70 backdrop-blur-sm"
          onClick={() => setShiftCountOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleShiftCountSubmit(e)}
            className="flex h-full w-full max-w-xl flex-col border-l border-white/10 bg-[var(--bg-card)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
              <div>
                <h3 className="text-sm font-semibold text-white">Shift-Change Controlled Cart Count</h3>
                <p className="text-[11px] text-slate-400">
                  Verify every active card on this cart. Any variance flags an open discrepancy automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShiftCountOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Shift Label</label>
                <input
                  type="text"
                  required
                  value={shiftLabel}
                  onChange={(e) => setShiftLabel(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>

              {activeCartCards.map((card) => {
                const countedVal = Number(countedMap[card.id] ?? card.current_balance);
                const variance = Number((countedVal - card.current_balance).toFixed(2));
                const isMismatch = variance !== 0;
                return (
                  <div
                    key={card.id}
                    className={`rounded-xl border p-3 space-y-2 ${
                      isMismatch
                        ? 'border-rose-400/50 bg-rose-500/10'
                        : 'border-white/10 bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {card.medication_name} {card.strength ?? ''}{' '}
                          <span className="font-mono text-[10px] text-rose-300">
                            (C-{card.dea_schedule})
                          </span>
                        </div>
                        <div className="text-[10.5px] text-slate-400">
                          {card.is_emergency_kit ? 'E-Kit' : card.resident_name || 'Resident'} · Expected:{' '}
                          <strong className="font-mono text-slate-200">
                            {card.current_balance} {card.unit}
                          </strong>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={countedMap[card.id] ?? String(card.current_balance)}
                          onChange={(e) =>
                            setCountedMap((prev) => ({ ...prev, [card.id]: e.target.value }))
                          }
                          className="w-24 rounded-lg border border-white/15 bg-[var(--bg-input)] px-2.5 py-1.5 text-right font-mono text-xs text-white"
                        />
                        {isMismatch ? (
                          <span className="rounded-full bg-rose-500/25 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-200">
                            {variance > 0 ? `+${variance}` : variance}
                          </span>
                        ) : (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        )}
                      </div>
                    </div>
                    {isMismatch && (
                      <input
                        type="text"
                        value={countNoteMap[card.id] ?? ''}
                        onChange={(e) =>
                          setCountNoteMap((prev) => ({ ...prev, [card.id]: e.target.value }))
                        }
                        placeholder="Discrepancy note (optional)…"
                        className="w-full rounded-lg border border-rose-400/30 bg-[var(--bg-input)] px-2.5 py-1.5 text-[11px] text-white"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-200 flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5" />
                  Incoming Nurse Witness Sign-Off
                </span>
                {mismatchCountInDrawer > 0 && (
                  <span className="font-mono text-[11px] font-semibold text-rose-300">
                    {mismatchCountInDrawer} Variance(s) Detected
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="email"
                  required
                  value={shiftWitnessEmail}
                  onChange={(e) => setShiftWitnessEmail(e.target.value)}
                  placeholder="Incoming nurse email"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  value={shiftWitnessPin}
                  onChange={(e) => setShiftWitnessPin(e.target.value)}
                  placeholder="Witness Shift PIN"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShiftCountOpen(false)}
                  className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={shiftSubmitting}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer ${
                    mismatchCountInDrawer > 0
                      ? 'bg-rose-600 hover:bg-rose-500'
                      : 'bg-emerald-600 hover:bg-emerald-500'
                  }`}
                >
                  {shiftSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {mismatchCountInDrawer > 0
                    ? 'Submit & Flag Discrepancy'
                    : 'Complete Balanced Count'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Running Count Ledger Drawer */}
      {ledgerCard && (
        <div
          className="fixed inset-0 z-[100] flex justify-end bg-black/70 backdrop-blur-sm"
          onClick={() => setLedgerCard(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-lg flex-col border-l border-white/10 bg-[var(--bg-card)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Append-Only Count Ledger · {ledgerCard.medication_name}
                </h3>
                <p className="text-[11px] text-slate-400">
                  C-{ledgerCard.dea_schedule} · Current Balance: {ledgerCard.current_balance}{' '}
                  {ledgerCard.unit}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLedgerCard(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
              {ledgerLoading ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
                  Loading ledger…
                </div>
              ) : ledgerEntries.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">No ledger entries found.</div>
              ) : (
                ledgerEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10.5px] font-semibold uppercase text-indigo-300">
                        {entry.event_type.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {new Date(entry.created_at).toLocaleString()}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-200">
                      {entry.previous_balance} → <strong>{entry.new_balance}</strong> (
                      {entry.delta >= 0 ? `+${entry.delta}` : entry.delta})
                    </div>
                    {entry.notes && <div className="text-[11px] text-slate-300">{entry.notes}</div>}
                    <div className="text-[10px] text-slate-500">
                      Primary: {entry.primary_user_name || entry.primary_user_id}
                      {entry.witness_user_id
                        ? ` · Witness: ${entry.witness_user_name || entry.witness_user_id}`
                        : ''}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Resolve Discrepancy Modal (DON / Admin) */}
      {resolvingDisc && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setResolvingDisc(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleResolveSubmit(e)}
            className="w-full max-w-md rounded-2xl border border-rose-400/35 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Resolve Controlled Discrepancy</h3>
                <p className="text-[11px] text-slate-400">
                  {resolvingDisc.medication_name} · Expected {resolvingDisc.expected_qty} vs Counted{' '}
                  {resolvingDisc.counted_qty}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResolvingDisc(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">
                  Investigation &amp; Resolution Note (Mandatory)
                </label>
                <textarea
                  required
                  rows={3}
                  value={resNote}
                  onChange={(e) => setResNote(e.target.value)}
                  placeholder="Document root cause, chart audit findings, and corrective action…"
                  className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={resAdjustBalance}
                  onChange={(e) => setResAdjustBalance(e.target.checked)}
                  className="accent-amber-400"
                />
                Adjust live card balance (requires second witness Shift PIN)
              </label>
              {resAdjustBalance && (
                <div className="space-y-2 rounded-xl border border-amber-400/30 bg-amber-500/[0.06] p-3">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={resAdjustedQty}
                    onChange={(e) => setResAdjustedQty(e.target.value)}
                    placeholder="New live balance"
                    className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                  />
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="email"
                      required
                      value={resWitnessEmail}
                      onChange={(e) => setResWitnessEmail(e.target.value)}
                      placeholder="Witness email"
                      className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                    />
                    <input
                      type="password"
                      inputMode="numeric"
                      required
                      value={resWitnessPin}
                      onChange={(e) => setResWitnessPin(e.target.value)}
                      placeholder="Witness Shift PIN"
                      className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white"
                    />
                  </div>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolvingDisc(null)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resSubmitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
              >
                {resSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Mark Resolved
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
