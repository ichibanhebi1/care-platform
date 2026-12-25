import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Building2,
  Check,
  Copy,
  KeyRound,
  Phone,
  Power,
  RotateCcw,
  Save,
  ShieldAlert,
  UserRound,
  X,
} from 'lucide-react';
import {
  formatFriendlyApiError,
  type StaffProfileUpdatePayload,
  type UserWithGeo,
} from '../../api';
import type { RoleDefinition } from '../../types';

export interface StaffDrawerProperty {
  id: string;
  name: string;
  fac_code?: string | null;
}

const SHORTCODE_TO_ROLE_KEY: Record<string, string> = {
  corp: 'org_admin',
  admin: 'facility_admin',
  rn: 'rn',
  lpn: 'lpn',
  qma: 'med_aide',
  cna: 'cna',
  cpht: 'pharmacy_tech',
  rph: 'rph',
  prop: 'maintenance',
  bill: 'billing',
  vend: 'maintenance',
  don: 'director_nursing',
};

const ROLE_KEY_LABELS: Record<string, string> = {
  org_admin: 'Corporate Portfolio Admin (CORP)',
  facility_admin: 'Executive Director (ADMIN)',
  director_nursing: 'Director of Nursing (DON)',
  rn: 'Registered Nurse (RN)',
  lpn: 'Licensed Practical Nurse (LPN)',
  np: 'Nurse Practitioner (NP)',
  pa: 'Physician Assistant (PA)',
  md: 'Physician (MD)',
  do: 'Physician (DO)',
  rph: 'Pharmacist (RPH)',
  cna: 'Certified Nursing Assistant (CNA)',
  med_aide: 'Medication Aide (QMA)',
  caregiver: 'Caregiver',
  pharmacy_tech: 'Pharmacy Technician (CPhT)',
  billing: 'Billing Specialist (BILL)',
  maintenance: 'Maintenance / Facilities (PROP)',
  super_admin: 'Super Admin',
};

function roleKeyFromRole(role: RoleDefinition): string {
  const code = role.shortCode.toLowerCase();
  return SHORTCODE_TO_ROLE_KEY[code] ?? code;
}

function roleLabelForKey(roleKey: string, roles: RoleDefinition[]): string {
  const matched = roles.find((r) => roleKeyFromRole(r) === roleKey);
  if (matched) return `${matched.name} (${matched.shortCode})`;
  return ROLE_KEY_LABELS[roleKey] ?? roleKey.replace(/_/g, ' ');
}

interface StaffProfileDrawerProps {
  open: boolean;
  staff: UserWithGeo | null;
  roles: RoleDefinition[];
  properties: StaffDrawerProperty[];
  isSelf: boolean;
  canEdit: boolean;
  onClose: () => void;
  onSave: (payload: StaffProfileUpdatePayload) => Promise<void>;
  onResetPassword: () => Promise<{ temporary_password: string; email: string }>;
  onToggleActive: (next: boolean) => Promise<void>;
}

const inputClass =
  'w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/40';

const labelClass = 'mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]';

export const StaffProfileDrawer: React.FC<StaffProfileDrawerProps> = ({
  open,
  staff,
  roles,
  properties,
  isSelf,
  canEdit,
  onClose,
  onSave,
  onResetPassword,
  onToggleActive,
}) => {
  const [fullName, setFullName] = useState('');
  const [titleCredential, setTitleCredential] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [emergencyName, setEmergencyName] = useState('');
  const [emergencyRelationship, setEmergencyRelationship] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [facilityIds, setFacilityIds] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const [tempPassword, setTempPassword] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !staff) return;
    setFullName(staff.full_name ?? '');
    setTitleCredential(staff.title_credential ?? '');
    setPhone(staff.phone ?? '');
    setAddress(staff.address ?? '');
    setEmergencyName(staff.emergency_contact_name ?? '');
    setEmergencyRelationship(staff.emergency_contact_relationship ?? '');
    setEmergencyPhone(staff.emergency_contact_phone ?? '');
    setRoleKey(staff.role ?? (staff.facility_ids.length ? 'rn' : 'org_admin'));
    setFacilityIds(staff.facility_ids ?? []);
    setIsActive(Boolean(staff.is_active));
    setConfirmDeactivate(false);
    setTempPassword(null);
    setCopied(false);
    setError(null);
  }, [open, staff]);

  const roleOptions = useMemo(() => {
    const seen = new Map<string, string>();
    if (staff?.role) {
      seen.set(staff.role, roleLabelForKey(staff.role, roles));
    }
    for (const r of roles) {
      const key = roleKeyFromRole(r);
      if (!seen.has(key)) {
        seen.set(key, `${r.name} (${r.shortCode})`);
      }
    }
    if (!seen.has('org_admin')) {
      seen.set('org_admin', ROLE_KEY_LABELS.org_admin);
    }
    return Array.from(seen.entries()).map(([value, label]) => ({ value, label }));
  }, [roles, staff?.role]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !staff) return null;

  const initials = (staff.full_name || 'Staff')
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || saving) return;
    if (!fullName.trim()) {
      setError('Full name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload: StaffProfileUpdatePayload = {
        full_name: fullName.trim(),
        title_credential: titleCredential.trim() || null,
        phone: phone.trim() || null,
        address: address.trim() || null,
        emergency_contact_name: emergencyName.trim() || null,
        emergency_contact_relationship: emergencyRelationship.trim() || null,
        emergency_contact_phone: emergencyPhone.trim() || null,
        facility_ids: facilityIds,
      };
      if (!isSelf) {
        payload.role_key = roleKey || null;
      }
      await onSave(payload);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to save staff profile.'));
    } finally {
      setSaving(false);
    }
  };

  const handleResetPassword = async () => {
    if (!canEdit || resetting) return;
    setResetting(true);
    setError(null);
    try {
      const res = await onResetPassword();
      setTempPassword({ email: res.email, password: res.temporary_password });
      setCopied(false);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to reset password.'));
    } finally {
      setResetting(false);
    }
  };

  const handleToggleActive = async () => {
    if (!canEdit || toggling) return;
    if (isActive && !confirmDeactivate) {
      setConfirmDeactivate(true);
      return;
    }
    setToggling(true);
    setError(null);
    const next = !isActive;
    try {
      await onToggleActive(next);
      setIsActive(next);
      setConfirmDeactivate(false);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to update account status.'));
    } finally {
      setToggling(false);
    }
  };

  const copyTempPassword = async () => {
    if (!tempPassword) return;
    try {
      await navigator.clipboard?.writeText(`Email: ${tempPassword.email}\nTemporary Password: ${tempPassword.password}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex justify-end bg-[var(--bg-scrim)] backdrop-blur-sm"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Edit Staff Member"
        onClick={(e) => e.stopPropagation()}
        className="relative z-10 flex h-full w-full max-w-lg flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-sm font-bold text-[var(--accent-primary)]">
              {initials}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">Edit Staff Member</h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    isActive
                      ? 'border-[var(--accent-success)]/35 bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                      : 'border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                  }`}
                >
                  {isActive ? 'Active' : 'Deactivated'}
                </span>
              </div>
              <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                {staff.email}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit staff drawer"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
            {error && (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] px-3 py-2.5 text-xs text-[var(--accent-danger)]">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <section className="space-y-3">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <UserRound className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                Profile
              </div>
              <div>
                <label className={labelClass} htmlFor="staff-drawer-full-name">Full Name</label>
                <input
                  id="staff-drawer-full-name"
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  disabled={!canEdit}
                  className={inputClass}
                  placeholder="e.g., Jordan Patel"
                  required
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="staff-drawer-title">Title / Credential</label>
                <input
                  id="staff-drawer-title"
                  type="text"
                  value={titleCredential}
                  onChange={(e) => setTitleCredential(e.target.value)}
                  disabled={!canEdit}
                  className={inputClass}
                  placeholder="e.g., RN Supervisor, BSN"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass} htmlFor="staff-drawer-phone">Phone</label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      id="staff-drawer-phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      disabled={!canEdit}
                      className={`${inputClass} pl-8`}
                      placeholder="(208) 555-0100"
                    />
                  </div>
                </div>
                <div>
                  <label className={labelClass} htmlFor="staff-drawer-address">Address</label>
                  <input
                    id="staff-drawer-address"
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    disabled={!canEdit}
                    className={inputClass}
                    placeholder="Street, City, State ZIP"
                  />
                </div>
              </div>
            </section>

            <section className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Emergency Contact
              </div>
              <div>
                <label className={labelClass} htmlFor="staff-drawer-emergency-name">Contact Name</label>
                <input
                  id="staff-drawer-emergency-name"
                  type="text"
                  value={emergencyName}
                  onChange={(e) => setEmergencyName(e.target.value)}
                  disabled={!canEdit}
                  className={inputClass}
                  placeholder="Full name"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass} htmlFor="staff-drawer-emergency-rel">Relationship</label>
                  <input
                    id="staff-drawer-emergency-rel"
                    type="text"
                    value={emergencyRelationship}
                    onChange={(e) => setEmergencyRelationship(e.target.value)}
                    disabled={!canEdit}
                    className={inputClass}
                    placeholder="Spouse, sibling, friend"
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="staff-drawer-emergency-phone">Phone</label>
                  <input
                    id="staff-drawer-emergency-phone"
                    type="tel"
                    value={emergencyPhone}
                    onChange={(e) => setEmergencyPhone(e.target.value)}
                    disabled={!canEdit}
                    className={inputClass}
                    placeholder="(208) 555-0199"
                  />
                </div>
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <Building2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                Role / Station Scope
              </div>
              <div>
                <label className={labelClass} htmlFor="staff-drawer-role">Role</label>
                <select
                  id="staff-drawer-role"
                  value={roleKey}
                  onChange={(e) => setRoleKey(e.target.value)}
                  disabled={!canEdit || isSelf}
                  className={`${inputClass} disabled:opacity-60`}
                >
                  {roleOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {isSelf && (
                  <p className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                    Your own role can&apos;t be changed here (SOX segregation of duties).
                  </p>
                )}
              </div>
              <div>
                <div className={labelClass}>Assigned Communities / Stations</div>
                {properties.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-3 text-xs text-[var(--text-muted)]">
                    No communities in this organization yet — this staff member will be scoped as All Communities · CORP.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {properties.map((p) => {
                      const checked = facilityIds.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
                            checked
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                          } ${!canEdit ? 'cursor-not-allowed opacity-60' : ''}`}
                        >
                          <span className="min-w-0 truncate">
                            {p.name}
                            {p.fac_code ? <span className="ml-1 font-mono text-[10px] text-[var(--text-muted)]">{p.fac_code}</span> : null}
                          </span>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!canEdit}
                            onChange={() =>
                              setFacilityIds((prev) =>
                                prev.includes(p.id) ? prev.filter((id) => id !== p.id) : [...prev, p.id]
                              )
                            }
                            className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
                {facilityIds.length === 0 && (
                  <p className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                    No community role selected → <strong>All Communities · CORP</strong> (org-wide corporate staff).
                  </p>
                )}
              </div>
            </section>

            <section className="space-y-3 rounded-2xl border border-[var(--border-subtle)] p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Account Actions
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">Password</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Issue a one-time temporary password that must be changed at next login.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!canEdit || resetting}
                  onClick={() => void handleResetPassword()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] disabled:opacity-50 cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {resetting ? 'Resetting…' : 'Reset Password'}
                </button>
              </div>
              {tempPassword && (
                <div className="rounded-xl border border-[var(--accent-success)]/40 bg-[var(--accent-success-soft)] p-3">
                  <div className="text-[11px] font-semibold text-[var(--accent-success)]">
                    Temporary password issued for {tempPassword.email}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]">
                      {tempPassword.password}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyTempPassword()}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] cursor-pointer"
                    >
                      {copied ? <Check className="h-3.5 w-3.5 text-[var(--accent-success)]" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}
              <div className="border-t border-[var(--border-subtle)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="max-w-[260px]">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {isActive ? 'Deactivate Account' : 'Reactivate Account'}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {isActive
                        ? 'Blocks sign-in while preserving all audit and eMAR history. Nothing is hard-deleted.'
                        : 'Restores sign-in access with the same roles and full history.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!canEdit || toggling || isSelf}
                    onClick={() => void handleToggleActive()}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50 cursor-pointer ${
                      isActive
                        ? confirmDeactivate
                          ? 'border-[var(--accent-danger)] bg-[var(--accent-danger)] text-white'
                          : 'border-[var(--accent-danger)]/40 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                        : 'border-[var(--accent-success)]/40 bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                    }`}
                  >
                    {isActive ? (
                      confirmDeactivate ? <ShieldAlert className="h-3.5 w-3.5" /> : <Power className="h-3.5 w-3.5" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" />
                    )}
                    {toggling
                      ? 'Updating…'
                      : isActive
                        ? confirmDeactivate
                          ? 'Confirm Deactivate'
                          : 'Deactivate Account'
                        : 'Reactivate Account'}
                  </button>
                </div>
                {isSelf && (
                  <p className="mt-2 text-[10.5px] text-[var(--text-muted)]">
                    You can&apos;t deactivate your own account.
                  </p>
                )}
              </div>
            </section>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canEdit || saving}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </form>
      </aside>
    </div>,
    document.body
  );
};
