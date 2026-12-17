import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  Building2,
  Loader2,
  LogOut,
  MapPin,
  UserPlus,
  X,
} from 'lucide-react';
import {
  adtAdmit,
  adtDischarge,
  adtTransfer,
  archiveProperty,
  createProperty,
  fetchAddressAutocomplete,
  formatFriendlyApiError,
  type AddressSuggestion,
  type BedRead,
  type PropertyRead,
  type PropertyType,
  type ResidentRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

const US_STATE_NAME_TO_CODE: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  'district of columbia': 'DC',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
};

function normalizeUsStateCode(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 2) return trimmed.toUpperCase();
  return US_STATE_NAME_TO_CODE[trimmed.toLowerCase()] ?? trimmed.slice(0, 2).toUpperCase();
}

function inferTimezoneFromState(stateCode: string, fallbackTz?: string): string {
  const code = stateCode.toUpperCase();
  const pacific = new Set(['CA', 'NV', 'OR', 'WA']);
  const mountain = new Set(['CO', 'ID', 'MT', 'NM', 'UT', 'WY']);
  const central = new Set([
    'AL',
    'AR',
    'IA',
    'IL',
    'KS',
    'LA',
    'MN',
    'MO',
    'MS',
    'ND',
    'NE',
    'OK',
    'SD',
    'TN',
    'TX',
    'WI',
  ]);
  const eastern = new Set([
    'CT',
    'DC',
    'DE',
    'FL',
    'GA',
    'IN',
    'KY',
    'MA',
    'MD',
    'ME',
    'MI',
    'NC',
    'NH',
    'NJ',
    'NY',
    'OH',
    'PA',
    'RI',
    'SC',
    'VA',
    'VT',
    'WV',
  ]);
  if (code === 'AZ') return 'America/Phoenix';
  if (code === 'AK') return 'America/Anchorage';
  if (code === 'HI') return 'Pacific/Honolulu';
  if (pacific.has(code)) return 'America/Los_Angeles';
  if (mountain.has(code)) return 'America/Denver';
  if (central.has(code)) return 'America/Chicago';
  if (eastern.has(code)) return 'America/New_York';
  return fallbackTz || 'America/Denver';
}

function formatUnitLabel(bed: BedRead): string {
  return bed.bed_label ? `${bed.room_number}-${bed.bed_label}` : bed.room_number;
}

// ============================================================================
// 1. + Add Property Modal (5–6 essential fields)
// ============================================================================

interface AddPropertyModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (prop: PropertyRead) => void;
}

const PROPERTY_TYPE_OPTIONS: Array<{ value: PropertyType; label: string; clinicalDefault: boolean }> =
  [
    { value: 'assisted_living', label: 'Assisted Living (Clinical + Property)', clinicalDefault: true },
    { value: 'memory_care', label: 'Memory Care (Clinical + Property)', clinicalDefault: true },
    { value: 'skilled_nursing', label: 'Skilled Nursing / SNF (Clinical)', clinicalDefault: true },
    { value: 'ccrc', label: 'CCRC Campus (Clinical + Property)', clinicalDefault: true },
    { value: 'independent_living', label: 'Independent Living (Residential)', clinicalDefault: false },
    { value: 'multifamily', label: 'Multifamily Apartments (Residential Only)', clinicalDefault: false },
    { value: 'residential_portfolio', label: 'Residential Portfolio (Residential Only)', clinicalDefault: false },
  ];

export const AddPropertyModal: React.FC<AddPropertyModalProps> = ({
  open,
  onClose,
  onCreated,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [name, setName] = useState('');
  const [propertyType, setPropertyType] = useState<PropertyType>('assisted_living');
  const [clinicalEnabled, setClinicalEnabled] = useState(true);
  const [addressLine1, setAddressLine1] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('ID');
  const [postalCode, setPostalCode] = useState('');
  const [timezone, setTimezone] = useState('America/Denver');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live address autocomplete state
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const skipNextAutocompleteRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setSuggestions([]);
      setShowSuggestions(false);
      setError(null);
      return;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (skipNextAutocompleteRef.current) {
      skipNextAutocompleteRef.current = false;
      return;
    }
    const query = addressLine1.trim();
    if (query.length < 3) {
      setSuggestions([]);
      setShowSuggestions(false);
      setLoadingSuggestions(false);
      return;
    }

    let cancelled = false;
    setLoadingSuggestions(true);
    const timer = window.setTimeout(async () => {
      try {
        const results = await fetchAddressAutocomplete(query, getApiClientContext());
        if (!cancelled) {
          setSuggestions(results);
          setShowSuggestions(results.length > 0);
        }
      } catch {
        if (!cancelled) {
          setSuggestions([]);
          setShowSuggestions(false);
        }
      } finally {
        if (!cancelled) {
          setLoadingSuggestions(false);
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addressLine1, open, getApiClientContext]);

  if (!open) return null;

  const handleSelectSuggestion = (item: AddressSuggestion) => {
    skipNextAutocompleteRef.current = true;
    const normalizedState = item.state ? normalizeUsStateCode(item.state) : state;
    setAddressLine1(item.address_line1 || item.label);
    if (item.city) setCity(item.city);
    if (normalizedState) setState(normalizedState);
    if (item.postal_code) setPostalCode(item.postal_code);
    setTimezone(inferTimezoneFromState(normalizedState, item.timezone));
    setSuggestions([]);
    setShowSuggestions(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createProperty(
        {
          name: name.trim(),
          property_type: propertyType,
          clinical_enabled: clinicalEnabled,
          address_line1: addressLine1.trim() || null,
          city: city.trim() || null,
          state: state.trim().toUpperCase() || null,
          postal_code: postalCode.trim() || null,
          timezone,
        },
        getApiClientContext()
      );
      pushToast({
        title: `${t.censusHud.addPropertyBtn}: ${res.data.name}`,
        detail: res.data.clinical_enabled
          ? t.censusHud.clinicalModeBadge
          : t.censusHud.residentialModeBadge,
        tone: 'matcha',
      });
      setName('');
      setAddressLine1('');
      setCity('');
      setPostalCode('');
      setSuggestions([]);
      setShowSuggestions(false);
      onCreated(res.data);
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to create property.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-indigo-500/15 text-indigo-300">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{t.censusHud.addPropertyTitle}</h2>
              <p className="text-xs text-slate-400">{t.censusHud.addPropertySubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.propertyNameLabel}
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Meadowbrook Residence or Oakwood Flats"
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.propertyTypeLabel}
            </label>
            <select
              value={propertyType}
              onChange={(e) => {
                const next = e.target.value as PropertyType;
                setPropertyType(next);
                const opt = PROPERTY_TYPE_OPTIONS.find((o) => o.value === next);
                if (opt) setClinicalEnabled(opt.clinicalDefault);
              }}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              {PROPERTY_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B0F17]/70 px-4 py-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-slate-100">
                {t.censusHud.clinicalEnabledToggle}
              </div>
              <div className="text-[11px] text-slate-400">
                {t.censusHud.clinicalEnabledHint}
              </div>
            </div>
            <input
              type="checkbox"
              checked={clinicalEnabled}
              onChange={(e) => setClinicalEnabled(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>

          {/* Street Address + Live Autocomplete */}
          <div className="relative">
            <div className="mb-1.5 flex items-center justify-between">
              <label className="block text-xs font-medium text-slate-300">
                {t.censusHud.streetAddressLabel}
              </label>
              {loadingSuggestions && (
                <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-400">
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-300" />
                  {t.censusHud.searchingAddresses}
                </span>
              )}
            </div>
            <div className="relative">
              <MapPin className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={addressLine1}
                onChange={(e) => setAddressLine1(e.target.value)}
                onFocus={() => {
                  if (suggestions.length > 0) setShowSuggestions(true);
                }}
                onBlur={() => {
                  window.setTimeout(() => setShowSuggestions(false), 150);
                }}
                placeholder={t.censusHud.streetAddressPlaceholder}
                autoComplete="off"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] py-2.5 pl-9 pr-3.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
              />
            </div>

            {showSuggestions && suggestions.length > 0 && (
              <div
                role="listbox"
                className="absolute left-0 right-0 top-full z-20 mt-1.5 max-h-52 overflow-y-auto rounded-xl border border-white/10 bg-[#0B0F17] p-1 shadow-2xl"
              >
                {suggestions.map((s, idx) => (
                  <button
                    key={`${s.label}-${idx}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectSuggestion(s);
                    }}
                    className="flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-xs text-slate-200 transition hover:bg-indigo-500/15 hover:text-white cursor-pointer"
                  >
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-300" />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-100">
                        {s.address_line1 || s.label}
                      </div>
                      <div className="truncate text-[11px] text-slate-400">
                        {[s.city, s.state, s.postal_code].filter(Boolean).join(', ') || s.label}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-5">
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t.censusHud.cityLabel}
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Boise"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div className="col-span-3">
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t.censusHud.stateLabel}
              </label>
              <input
                type="text"
                maxLength={2}
                value={state}
                onChange={(e) => {
                  const next = e.target.value.toUpperCase();
                  setState(next);
                  if (next.length === 2) {
                    setTimezone(inferTimezoneFromState(next, timezone));
                  }
                }}
                placeholder="ID"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs uppercase text-slate-100 focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div className="col-span-4">
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t.censusHud.postalCodeLabel}
              </label>
              <input
                type="text"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
                placeholder="83702"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 tabular-nums focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.timezoneLabel}
            </label>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              <option value="America/New_York">Eastern (America/New_York)</option>
              <option value="America/Chicago">Central (America/Chicago)</option>
              <option value="America/Denver">Mountain (America/Denver)</option>
              <option value="America/Phoenix">Arizona (America/Phoenix)</option>
              <option value="America/Los_Angeles">Pacific (America/Los_Angeles)</option>
              <option value="America/Anchorage">Alaska (America/Anchorage)</option>
              <option value="Pacific/Honolulu">Hawaii (Pacific/Honolulu)</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !name.trim()}
            className="rounded-xl bg-indigo-500 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : t.censusHud.createPropertyBtn}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 2. 30-Second Guided Move-In / Admit (A01) Modal
// ============================================================================

interface MoveInAdmitModalProps {
  open: boolean;
  facilityId: string;
  clinicalEnabled: boolean;
  targetBed: BedRead | null;
  availableBeds: BedRead[];
  unassignedOccupants: ResidentRead[];
  onClose: () => void;
  onCompleted: () => void;
}

export const MoveInAdmitModal: React.FC<MoveInAdmitModalProps> = ({
  open,
  facilityId,
  clinicalEnabled,
  targetBed,
  availableBeds,
  unassignedOccupants,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [residentId, setResidentId] = useState(unassignedOccupants[0]?.id ?? '');
  const [bedId, setBedId] = useState(targetBed?.id ?? availableBeds[0]?.id ?? '');
  const [customMrn, setCustomMrn] = useState('');
  const [customAccountNumber, setCustomAccountNumber] = useState('');
  const [reason, setReason] = useState(
    clinicalEnabled ? 'New clinical admission' : 'Residential lease inception'
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setResidentId(unassignedOccupants[0]?.id ?? '');
    setBedId(targetBed?.id ?? availableBeds[0]?.id ?? '');
    setCustomMrn('');
    setCustomAccountNumber('');
    setReason(clinicalEnabled ? 'New clinical admission' : 'Residential lease inception');
    setNotes('');
    setError(null);
  }, [open, targetBed, availableBeds, unassignedOccupants, clinicalEnabled]);

  if (!open) return null;

  const title = clinicalEnabled ? t.censusHud.actionAdmit : t.censusHud.actionMoveIn;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!residentId) return;
    setSubmitting(true);
    setError(null);
    try {
      await adtAdmit(
        {
          resident_id: residentId,
          facility_id: facilityId,
          bed_id: bedId || null,
          mrn: customMrn.trim() || null,
          account_number: customAccountNumber.trim() || null,
          reason: reason.trim() || null,
          notes: notes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title,
        detail: clinicalEnabled ? 'Occupancy updated · ADT^A01 logged' : 'Tenant moved into unit',
        tone: 'matcha',
      });
      onCompleted();
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to complete move-in.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/15 text-emerald-300">
              <UserPlus className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{title}</h2>
              <p className="text-xs text-slate-400">
                {clinicalEnabled
                  ? t.censusHud.admitSubtitle
                  : t.censusHud.moveInSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {clinicalEnabled ? t.censusHud.selectResidentLabel : t.censusHud.selectTenantLabel}
            </label>
            <select
              required
              value={residentId}
              onChange={(e) => setResidentId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            >
              {unassignedOccupants.length === 0 ? (
                <option value="">{t.censusHud.noUnassignedOccupants}</option>
              ) : (
                unassignedOccupants.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.first_name} {r.last_name} ({r.mrn})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {clinicalEnabled ? t.censusHud.targetBedLabel : t.censusHud.targetUnitLabel}
            </label>
            <select
              required
              value={bedId}
              onChange={(e) => setBedId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            >
              {availableBeds.map((b) => (
                <option key={b.id} value={b.id}>
                  {formatUnitLabel(b)} · {b.unit_type}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {clinicalEnabled ? t.censusHud.residentIdLabel : t.censusHud.tenantIdLabel}{' '}
                <span className="font-normal text-slate-500">({t.common.optional})</span>
              </label>
              <input
                type="text"
                value={customMrn}
                onChange={(e) => setCustomMrn(e.target.value)}
                placeholder={clinicalEnabled ? 'RES-10001' : 'TEN-10001'}
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500"
              />
              <p className="mt-1 text-[10.5px] text-slate-500">{t.censusHud.autoGeneratedHint}</p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t.censusHud.accountNumberLabel}{' '}
                <span className="font-normal text-slate-500">({t.common.optional})</span>
              </label>
              <input
                type="text"
                value={customAccountNumber}
                onChange={(e) => setCustomAccountNumber(e.target.value)}
                placeholder="ACCT-100001"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500"
              />
              <p className="mt-1 text-[10.5px] text-slate-500">{t.censusHud.autoGeneratedHint}</p>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-100"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !residentId || !bedId}
            className="rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : title}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 3. 30-Second Guided Transfer Modal (Bed Transfer A02 / Unit Transfer)
// ============================================================================

interface TransferModalProps {
  open: boolean;
  occupant: ResidentRead | null;
  currentBed: BedRead | null;
  availableBeds: BedRead[];
  clinicalEnabled: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

export const TransferModal: React.FC<TransferModalProps> = ({
  open,
  occupant,
  currentBed,
  availableBeds,
  clinicalEnabled,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [toBedId, setToBedId] = useState(availableBeds[0]?.id ?? '');
  const [reason, setReason] = useState(
    clinicalEnabled ? 'Care acuity / room preference' : 'Unit upgrade / lease transfer'
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setToBedId(availableBeds[0]?.id ?? '');
    setReason(clinicalEnabled ? 'Care acuity / room preference' : 'Unit upgrade / lease transfer');
    setNotes('');
    setError(null);
  }, [open, availableBeds, clinicalEnabled]);

  if (!open || !occupant) return null;

  const title = clinicalEnabled ? t.censusHud.actionTransferClinical : t.censusHud.actionTransferResidential;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toBedId) return;
    setSubmitting(true);
    setError(null);
    try {
      await adtTransfer(
        {
          resident_id: occupant.id,
          from_bed_id: currentBed?.id ?? occupant.current_bed_id ?? null,
          to_bed_id: toBedId,
          reason: reason.trim() || null,
          notes: notes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title,
        detail: `${occupant.first_name} ${occupant.last_name}`,
        tone: 'indigo',
      });
      onCompleted();
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to complete transfer.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-400/20 bg-indigo-500/15 text-indigo-300">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{title}</h2>
              <p className="text-xs text-slate-400">
                {occupant.first_name} {occupant.last_name} ·{' '}
                {currentBed ? formatUnitLabel(currentBed) : 'Unassigned'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {clinicalEnabled ? t.censusHud.targetBedLabel : t.censusHud.targetUnitLabel}
            </label>
            <select
              required
              value={toBedId}
              onChange={(e) => setToBedId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            >
              {availableBeds.length === 0 ? (
                <option value="">{t.censusHud.noAvailableUnits}</option>
              ) : (
                availableBeds.map((b) => (
                  <option key={b.id} value={b.id}>
                    {formatUnitLabel(b)} · {b.unit_type}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-100"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !toBedId}
            className="rounded-xl bg-indigo-500 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : title}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 4. 30-Second Guided Move-Out / Discharge (A03/A04) Modal
// ============================================================================

interface DischargeMoveOutModalProps {
  open: boolean;
  occupant: ResidentRead | null;
  facilityId: string;
  clinicalEnabled: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

export const DischargeMoveOutModal: React.FC<DischargeMoveOutModalProps> = ({
  open,
  occupant,
  facilityId,
  clinicalEnabled,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [requireMakeReady, setRequireMakeReady] = useState(true);
  const [discontinueOrders, setDiscontinueOrders] = useState(true);
  const [hospitalOrLoa, setHospitalOrLoa] = useState(false);
  const [reason, setReason] = useState(
    clinicalEnabled ? 'Planned discharge / transition' : 'End of lease term'
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setRequireMakeReady(true);
    setDiscontinueOrders(true);
    setHospitalOrLoa(false);
    setReason(clinicalEnabled ? 'Planned discharge / transition' : 'End of lease term');
    setNotes('');
    setError(null);
  }, [open, clinicalEnabled]);

  if (!open || !occupant) return null;

  const title = clinicalEnabled
    ? t.censusHud.actionDischargeClinical
    : t.censusHud.actionMoveOutResidential;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await adtDischarge(
        {
          resident_id: occupant.id,
          facility_id: facilityId,
          require_make_ready: requireMakeReady,
          hospital_or_loa: clinicalEnabled ? hospitalOrLoa : false,
          ...(clinicalEnabled
            ? { discontinue_orders: hospitalOrLoa ? false : discontinueOrders }
            : {}),
          reason: reason.trim() || null,
          notes: notes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title,
        detail: requireMakeReady
          ? t.censusHud.unitQueuedMakeReadyToast
          : `${occupant.first_name} ${occupant.last_name}`,
        tone: 'amber',
      });
      onCompleted();
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to complete move-out.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-500/15 text-amber-300">
              <LogOut className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{title}</h2>
              <p className="text-xs text-slate-400">
                {occupant.first_name} {occupant.last_name} ({occupant.mrn})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          {clinicalEnabled && (
            <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B0F17]/70 px-4 py-3 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-100">
                  {t.censusHud.hospitalLoaToggle}
                </div>
                <div className="text-[11px] text-slate-400">
                  {t.censusHud.hospitalLoaHint}
                </div>
              </div>
              <input
                type="checkbox"
                checked={hospitalOrLoa}
                onChange={(e) => {
                  setHospitalOrLoa(e.target.checked);
                  setDiscontinueOrders(!e.target.checked);
                }}
                className="h-4 w-4 accent-amber-500"
              />
            </label>
          )}

          {clinicalEnabled && (
            <div className="space-y-2 rounded-xl border border-amber-400/25 bg-amber-500/[0.06] px-4 py-3">
              <div className="flex items-start gap-2 text-[11px] text-amber-100">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span>{t.medPass.dischargeActiveMedsWarning}</span>
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-slate-100">
                    {t.medPass.discontinueOrdersToggle}
                  </div>
                  <div className="text-[11px] text-slate-400">{t.medPass.discontinueOrdersHint}</div>
                </div>
                <input
                  type="checkbox"
                  checked={discontinueOrders}
                  disabled={hospitalOrLoa}
                  onChange={(e) => setDiscontinueOrders(e.target.checked)}
                  className="h-4 w-4 accent-amber-500"
                />
              </label>
            </div>
          )}

          <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B0F17]/70 px-4 py-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-slate-100">
                {t.censusHud.makeReadyTurnToggle}
              </div>
              <div className="text-[11px] text-slate-400">
                {t.censusHud.makeReadyTurnHint}
              </div>
            </div>
            <input
              type="checkbox"
              checked={requireMakeReady}
              onChange={(e) => setRequireMakeReady(e.target.checked)}
              className="h-4 w-4 accent-amber-500"
            />
          </label>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-100"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : title}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 5. Archive Property Confirmation Modal
// ============================================================================

interface ArchivePropertyModalProps {
  open: boolean;
  property: PropertyRead | null;
  onClose: () => void;
  onArchived: (propertyId: string) => void;
}

export const ArchivePropertyModal: React.FC<ArchivePropertyModalProps> = ({
  open,
  property,
  onClose,
  onArchived,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  if (!open || !property) return null;

  const addressSummary = [
    property.address_line1,
    property.city,
    property.state,
    property.postal_code,
  ]
    .filter(Boolean)
    .join(', ');

  const handleConfirm = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await archiveProperty(property.id, getApiClientContext());
      pushToast({
        title: t.censusHud.propertyArchivedToast,
        detail: property.name,
        tone: 'amber',
      });
      onArchived(property.id);
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to archive property.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-rose-500/25 bg-rose-500/10 text-rose-300">
              <Archive className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">
                {t.censusHud.archivePropertyTitle}
              </h2>
              <p className="text-xs text-slate-400">{t.censusHud.archivePropertySubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#0B0F17]/75 p-4 space-y-1">
          <div className="text-sm font-semibold text-slate-100">{property.name}</div>
          {addressSummary && <div className="text-xs text-slate-400">{addressSummary}</div>}
        </div>

        <p className="text-xs leading-relaxed text-slate-300">
          {t.censusHud.archivePropertyConfirmMsg}
        </p>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
          >
            <Archive className="h-3.5 w-3.5" />
            {submitting ? t.common.loading : t.censusHud.archivePropertyConfirmBtn}
          </button>
        </div>
      </div>
    </div>
  );
};
