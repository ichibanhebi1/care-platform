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
  createCensusResident,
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-scrim)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-[var(--text-primary)]">{t.censusHud.addPropertyTitle}</h2>
              <p className="text-xs text-[var(--text-secondary)]">{t.censusHud.addPropertySubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] p-3 text-xs text-[var(--accent-danger)]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--accent-danger)]" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.propertyNameLabel}
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Meadowbrook Residence or Oakwood Flats"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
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
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            >
              {PROPERTY_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Street Address + Live Autocomplete */}
          <div className="relative">
            <div className="mb-1.5 flex items-center justify-between">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                {t.censusHud.streetAddressLabel}
              </label>
              {loadingSuggestions && (
                <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-secondary)]">
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-300" />
                  {t.censusHud.searchingAddresses}
                </span>
              )}
            </div>
            <div className="relative">
              <MapPin className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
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
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] py-2.5 pl-9 pr-3.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>

            {showSuggestions && suggestions.length > 0 && (
              <div
                role="listbox"
                className="absolute left-0 right-0 top-full z-20 mt-1.5 max-h-52 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-1 shadow-2xl"
              >
                {suggestions.map((s, idx) => (
                  <button
                    key={`${s.label}-${idx}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectSuggestion(s);
                    }}
                    className="flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-xs text-[var(--text-primary)] transition hover:bg-[var(--accent-primary-soft)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-300" />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--text-primary)]">
                        {s.address_line1 || s.label}
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-secondary)]">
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
              <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                {t.censusHud.cityLabel}
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Boise"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div className="col-span-3">
              <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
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
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs uppercase text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div className="col-span-4">
              <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                {t.censusHud.postalCodeLabel}
              </label>
              <input
                type="text"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
                placeholder="83702"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.timezoneLabel}
            </label>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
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
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !name.trim()}
            className="rounded-xl bg-[var(--accent-primary)] px-5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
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
  canCreateResident: boolean;
  targetBed: BedRead | null;
  availableBeds: BedRead[];
  unassignedOccupants: ResidentRead[];
  onClose: () => void;
  onCompleted: () => void;
}

// Must match the roles accepted by POST /api/v1/census/residents (CENSUS_ADMIN_ROLES
// plus clinical floor roles). corp_admin, executive_director, and platform_impl are
// intentionally excluded by the backend.
export const CENSUS_CREATE_RESIDENT_ROLES = [
  'super_admin',
  'org_admin',
  'facility_admin',
  'director_nursing',
  'platform_super_admin',
  'rn',
  'lpn',
  'np',
  'pa',
  'md',
  'do',
  'rph',
  'cna',
  'med_aide',
  'caregiver',
  'pharmacy_tech',
  'maintenance',
] as const;

type AdmitMode = 'existing' | 'new';

function suggestResidentMrn(): string {
  const suffix = Math.floor(1000 + Math.random() * 9000);
  return `MRN-${new Date().getFullYear()}-${suffix}`;
}

function formatDobInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

function parseDobToIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parts = trimmed.split('/');
  if (parts.length !== 3) return null;
  const [mm, dd, yyyy] = parts.map((part) => part.trim());
  if (!/^\d{1,2}$/.test(mm) || !/^\d{1,2}$/.test(dd) || !/^\d{4}$/.test(yyyy)) return null;
  const iso = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

export const MoveInAdmitModal: React.FC<MoveInAdmitModalProps> = ({
  open,
  facilityId,
  clinicalEnabled,
  canCreateResident,
  targetBed,
  availableBeds,
  unassignedOccupants,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [mode, setMode] = useState<AdmitMode>('existing');
  const [residentId, setResidentId] = useState(unassignedOccupants[0]?.id ?? '');
  const [bedId, setBedId] = useState(targetBed?.id ?? availableBeds[0]?.id ?? '');
  const [customMrn, setCustomMrn] = useState('');
  const [customAccountNumber, setCustomAccountNumber] = useState('');
  const [newMrn, setNewMrn] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [gender, setGender] = useState('');
  const [preferredName, setPreferredName] = useState('');
  const [reason, setReason] = useState(
    clinicalEnabled ? 'New clinical admission' : 'Residential lease inception'
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setMode(canCreateResident && unassignedOccupants.length === 0 ? 'new' : 'existing');
    setResidentId(unassignedOccupants[0]?.id ?? '');
    setBedId(targetBed?.id ?? availableBeds[0]?.id ?? '');
    setCustomMrn('');
    setCustomAccountNumber('');
    setNewMrn(suggestResidentMrn());
    setFirstName('');
    setLastName('');
    setDateOfBirth('');
    setGender('');
    setPreferredName('');
    setReason(clinicalEnabled ? 'New clinical admission' : 'Residential lease inception');
    setNotes('');
    setError(null);
  }, [open, targetBed, availableBeds, unassignedOccupants, clinicalEnabled, canCreateResident]);

  if (!open) return null;

  const title = clinicalEnabled ? t.censusHud.actionAdmit : t.censusHud.actionMoveIn;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'new') {
      if (!canCreateResident) return;
      const trimmedMrn = newMrn.trim();
      const trimmedFirst = firstName.trim();
      const trimmedLast = lastName.trim();
      const dobIso = parseDobToIso(dateOfBirth);
      if (!trimmedFirst || !trimmedLast || !trimmedMrn || !dobIso) {
        setError(
          'First name, last name, date of birth (MM/DD/YYYY), and MRN are required.'
        );
        return;
      }
      if (!bedId) {
        setError('Select a bed before creating the resident.');
        return;
      }
      setSubmitting(true);
      try {
        // Single call: creates the profile, occupies the bed, and logs move_in/A01.
        // Never follow with /adt/admit — that would double-log the A01 event.
        const res = await createCensusResident(
          {
            mrn: trimmedMrn,
            first_name: trimmedFirst,
            last_name: trimmedLast,
            preferred_name: preferredName.trim() || null,
            date_of_birth: dobIso,
            gender: gender || undefined,
            facility_id: facilityId,
            current_bed_id: bedId,
            status: 'active',
            reason: reason.trim() || undefined,
            notes: notes.trim() || undefined,
          },
          getApiClientContext()
        );
        if (!res.data) {
          setError('Unable to create resident profile.');
          return;
        }
        pushToast({
          title,
          detail: clinicalEnabled
            ? `${trimmedFirst} ${trimmedLast} admitted · ADT^A01 logged`
            : `${trimmedFirst} ${trimmedLast} moved in`,
          tone: 'matcha',
        });
        onCompleted();
        onClose();
      } catch (err) {
        setError(formatFriendlyApiError(err, 'Unable to create resident profile.'));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!residentId) {
      setError(
        clinicalEnabled
          ? 'Select an existing resident or switch to New resident.'
          : 'Select an existing tenant or switch to New resident.'
      );
      return;
    }
    if (!bedId) {
      setError(clinicalEnabled ? 'Select a target bed.' : 'Select a target unit.');
      return;
    }
    setSubmitting(true);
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-scrim)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--accent-success)]/35 bg-[var(--accent-success-soft)] text-[var(--accent-success)]">
              <UserPlus className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-[var(--text-primary)]">{title}</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {clinicalEnabled
                  ? t.censusHud.admitSubtitle
                  : t.censusHud.moveInSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] p-3 text-xs text-[var(--accent-danger)]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--accent-danger)]" />
            <span>{error}</span>
          </div>
        )}

        {canCreateResident && (
          <div
            role="tablist"
            aria-label="Admission mode"
            className="flex flex-nowrap items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'existing'}
              onClick={() => {
                setMode('existing');
                setError(null);
              }}
              style={
                mode === 'existing'
                  ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                  : undefined
              }
              className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 font-semibold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] ${
                mode === 'existing'
                  ? ''
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
              }`}
            >
              Existing resident
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'new'}
              onClick={() => {
                setMode('new');
                setError(null);
              }}
              style={
                mode === 'new'
                  ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                  : undefined
              }
              className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 font-semibold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] ${
                mode === 'new'
                  ? ''
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
              }`}
            >
              New resident
            </button>
          </div>
        )}

        <div className="space-y-4">
          {mode === 'existing' ? (
            <>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                  {clinicalEnabled ? t.censusHud.selectResidentLabel : t.censusHud.selectTenantLabel}
                </label>
                <select
                  value={residentId}
                  onChange={(e) => setResidentId(e.target.value)}
                  className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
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

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    {clinicalEnabled ? t.censusHud.residentIdLabel : t.censusHud.tenantIdLabel}{' '}
                    <span className="font-normal text-[var(--text-muted)]">({t.common.optional})</span>
                  </label>
                  <input
                    type="text"
                    value={customMrn}
                    onChange={(e) => setCustomMrn(e.target.value)}
                    placeholder={clinicalEnabled ? 'RES-10001' : 'TEN-10001'}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                  <p className="mt-1 text-[10.5px] text-[var(--text-muted)]">{t.censusHud.autoGeneratedHint}</p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    {t.censusHud.accountNumberLabel}{' '}
                    <span className="font-normal text-[var(--text-muted)]">({t.common.optional})</span>
                  </label>
                  <input
                    type="text"
                    value={customAccountNumber}
                    onChange={(e) => setCustomAccountNumber(e.target.value)}
                    placeholder="ACCT-100001"
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                  <p className="mt-1 text-[10.5px] text-[var(--text-muted)]">{t.censusHud.autoGeneratedHint}</p>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    First name
                  </label>
                  <input
                    type="text"
                    required
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    Last name
                  </label>
                  <input
                    type="text"
                    required
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    Date of birth
                  </label>
                  <input
                    type="text"
                    required
                    inputMode="numeric"
                    maxLength={10}
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(formatDobInput(e.target.value))}
                    placeholder="MM/DD/YYYY"
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                  <p className="mt-1 text-[10.5px] text-[var(--text-muted)]">MM/DD/YYYY</p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    MRN
                  </label>
                  <input
                    type="text"
                    required
                    value={newMrn}
                    onChange={(e) => setNewMrn(e.target.value)}
                    placeholder="e.g. MRN-2026-1234"
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                  <p className="mt-1 text-[10.5px] text-[var(--text-muted)]">Auto-suggested; editable.</p>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    Preferred name{' '}
                    <span className="font-normal text-[var(--text-muted)]">({t.common.optional})</span>
                  </label>
                  <input
                    type="text"
                    value={preferredName}
                    onChange={(e) => setPreferredName(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    Gender{' '}
                    <span className="font-normal text-[var(--text-muted)]">({t.common.optional})</span>
                  </label>
                  <select
                    value={gender}
                    onChange={(e) => setGender(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="">Select gender</option>
                    <option value="M">Male</option>
                    <option value="F">Female</option>
                    <option value="O">Other</option>
                    <option value="U">Unknown</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {clinicalEnabled ? t.censusHud.targetBedLabel : t.censusHud.targetUnitLabel}
            </label>
            <select
              required
              value={bedId}
              onChange={(e) => setBedId(e.target.value)}
              className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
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
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !bedId}
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--accent-success)] px-5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {submitting
              ? t.common.loading
              : mode === 'new'
                ? `${title} · New resident`
                : title}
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-scrim)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-400/20 bg-indigo-500/15 text-indigo-300">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-[var(--text-primary)]">{title}</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {occupant.first_name} {occupant.last_name} ·{' '}
                {currentBed ? formatUnitLabel(currentBed) : 'Unassigned'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] p-3 text-xs text-[var(--accent-danger)]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--accent-danger)]" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {clinicalEnabled ? t.censusHud.targetBedLabel : t.censusHud.targetUnitLabel}
            </label>
            <select
              required
              value={toBedId}
              onChange={(e) => setToBedId(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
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
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !toBedId}
            className="rounded-xl bg-[var(--accent-primary)] px-5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-scrim)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--accent-warm)]/35 bg-[var(--accent-warm-soft)] text-[var(--accent-warm)]">
              <LogOut className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-[var(--text-primary)]">{title}</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {occupant.first_name} {occupant.last_name} ({occupant.mrn})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] p-3 text-xs text-[var(--accent-danger)]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--accent-danger)]" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          {clinicalEnabled && (
            <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-3 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  {t.censusHud.hospitalLoaToggle}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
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
                className="h-4 w-4 accent-[var(--accent-warm)]"
              />
            </label>
          )}

          {clinicalEnabled && (
            <div className="space-y-2 rounded-xl border border-[var(--accent-warm)]/35 bg-[var(--accent-warm-soft)] px-4 py-3">
              <div className="flex items-start gap-2 text-[11px] text-[var(--accent-warm)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-warm)]" />
                <span>{t.medPass.dischargeActiveMedsWarning}</span>
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    {t.medPass.discontinueOrdersToggle}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">{t.medPass.discontinueOrdersHint}</div>
                </div>
                <input
                  type="checkbox"
                  checked={discontinueOrders}
                  disabled={hospitalOrLoa}
                  onChange={(e) => setDiscontinueOrders(e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent-warm)]"
                />
              </label>
            </div>
          )}

          <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-[var(--text-primary)]">
                {t.censusHud.makeReadyTurnToggle}
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                {t.censusHud.makeReadyTurnHint}
              </div>
            </div>
            <input
              type="checkbox"
              checked={requireMakeReady}
              onChange={(e) => setRequireMakeReady(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-warm)]"
            />
          </label>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-[var(--accent-warm)] px-5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-scrim)] p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]">
              <Archive className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-[var(--text-primary)]">
                {t.censusHud.archivePropertyTitle}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">{t.censusHud.archivePropertySubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 space-y-1">
          <div className="text-sm font-semibold text-[var(--text-primary)]">{property.name}</div>
          {addressSummary && <div className="text-xs text-[var(--text-secondary)]">{addressSummary}</div>}
        </div>

        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
          {t.censusHud.archivePropertyConfirmMsg}
        </p>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] p-3 text-xs text-[var(--accent-danger)]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--accent-danger)]" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-danger)] bg-[var(--accent-danger)] px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Archive className="h-3.5 w-3.5" />
            {submitting ? t.common.loading : t.censusHud.archivePropertyConfirmBtn}
          </button>
        </div>
      </div>
    </div>
  );
};