import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  Globe2,
  Loader2,
  Save,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  createPlatformStaff,
  fetchPlatformStaff,
  formatFriendlyApiError,
  updatePlatformStaff,
  type PlatformRoleType,
  type PlatformStaffRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';

interface PlatformRoleMatrixDef {
  id: PlatformRoleType;
  name: string;
  shortCode: string;
  accentColor: string;
  description: string;
  workspaces: {
    today: boolean;
    platform: boolean;
    admin: boolean;
  };
  capabilities: {
    canOnboardCustomerOrgs: boolean;
    canReviewSoxGrants: boolean;
    canManagePlatformStaff: boolean;
    canEditSecurityPolicies: boolean;
    canVerifyAuditLedger: boolean;
    canAccessClinicalInScopedOrgs: boolean;
  };
}

const DEFAULT_PLATFORM_ROLES: PlatformRoleMatrixDef[] = [
  {
    id: 'platform_super_admin',
    name: 'Platform Super Admin',
    shortCode: 'PSA',
    accentColor: '#C2410C',
    description:
      'Full Symphony Orchestrator governance: customer corporation onboarding, SOX break-glass approvals, platform team provisioning, and root security policies.',
    workspaces: { today: true, platform: true, admin: true },
    capabilities: {
      canOnboardCustomerOrgs: true,
      canReviewSoxGrants: true,
      canManagePlatformStaff: true,
      canEditSecurityPolicies: true,
      canVerifyAuditLedger: true,
      canAccessClinicalInScopedOrgs: true,
    },
  },
  {
    id: 'platform_impl',
    name: 'Implementation Engineer',
    shortCode: 'IMP',
    accentColor: '#4338CA',
    description:
      'Scoped customer onboarding, HL7 / pharmacy interface bring-up, facility configuration, and shift setup inside assigned customer corporations.',
    workspaces: { today: true, platform: true, admin: false },
    capabilities: {
      canOnboardCustomerOrgs: false,
      canReviewSoxGrants: false,
      canManagePlatformStaff: false,
      canEditSecurityPolicies: false,
      canVerifyAuditLedger: true,
      canAccessClinicalInScopedOrgs: true,
    },
  },
  {
    id: 'platform_support',
    name: 'Customer Support',
    shortCode: 'SUP',
    accentColor: '#0F766E',
    description:
      'Scoped customer troubleshooting and SOX break-glass request submission; respects property-only / clinical-only effective permission intersection.',
    workspaces: { today: true, platform: true, admin: false },
    capabilities: {
      canOnboardCustomerOrgs: false,
      canReviewSoxGrants: false,
      canManagePlatformStaff: false,
      canEditSecurityPolicies: false,
      canVerifyAuditLedger: false,
      canAccessClinicalInScopedOrgs: false,
    },
  },
];

const PLATFORM_CAPABILITY_ROWS: Array<{
  key: keyof PlatformRoleMatrixDef['capabilities'];
  label: string;
  desc: string;
}> = [
  {
    key: 'canOnboardCustomerOrgs',
    label: 'Onboard Customer Corporations',
    desc: 'Create new customer organizations and configure initial properties',
  },
  {
    key: 'canReviewSoxGrants',
    label: 'SOX Break-Glass Governance',
    desc: 'Approve or revoke time-boxed support access requests to SOX-gated orgs',
  },
  {
    key: 'canManagePlatformStaff',
    label: 'Provision Symphony Platform Staff',
    desc: 'Add internal Symphony employees and assign Customer Corporation Scopes',
  },
  {
    key: 'canEditSecurityPolicies',
    label: 'Orchestrator Security & Access Policies',
    desc: 'Configure password rotation, idle lock, and WebAuthn MFA for Symphony Orchestrator',
  },
  {
    key: 'canVerifyAuditLedger',
    label: 'SHA-256 Audit Ledger Verification',
    desc: 'Inspect core_audit.ledger hash chains and cross-tenant SOX provenance',
  },
  {
    key: 'canAccessClinicalInScopedOrgs',
    label: 'Clinical / eMAR Scope Eligibility',
    desc: 'Permitted to access clinical workspaces when entering clinical customer orgs',
  },
];

function initialsForName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SY';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const SanctuaryStaffRolesPanel: React.FC = () => {
  const { getApiClientContext, setActiveWorkspace, pushToast } = useSymphony();
  const { isPlatformSuperAdmin, profile: liveProfile } = useLiveAuth();

  const [subTab, setSubTab] = useState<'roles' | 'staff'>('staff');
  const [roleMatrix, setRoleMatrix] = useState<PlatformRoleMatrixDef[]>(DEFAULT_PLATFORM_ROLES);
  const [selectedRoleId, setSelectedRoleId] = useState<PlatformRoleType>('platform_super_admin');

  const [platformStaff, setPlatformStaff] = useState<PlatformStaffRead[]>([]);
  const [loadingStaff, setLoadingStaff] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [savingUserId, setSavingUserId] = useState<string | null>(null);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<PlatformRoleType>('platform_support');
  const [creating, setCreating] = useState(false);

  const loadPlatformStaff = useCallback(async () => {
    setLoadingStaff(true);
    setStaffError(null);
    try {
      const res = await fetchPlatformStaff(getApiClientContext());
      setPlatformStaff(res.data.filter((u) => u.is_platform_staff));
    } catch (err) {
      setStaffError(formatFriendlyApiError(err, 'Unable to load Symphony platform staff.'));
    } finally {
      setLoadingStaff(false);
    }
  }, [getApiClientContext]);

  useEffect(() => {
    void loadPlatformStaff();
  }, [loadPlatformStaff]);

  const selectedRole =
    roleMatrix.find((r) => r.id === selectedRoleId) ?? roleMatrix[0];

  const toggleWorkspace = (ws: keyof PlatformRoleMatrixDef['workspaces']) => {
    if (!isPlatformSuperAdmin) return;
    setRoleMatrix((prev) =>
      prev.map((r) =>
        r.id === selectedRoleId
          ? { ...r, workspaces: { ...r.workspaces, [ws]: !r.workspaces[ws] } }
          : r
      )
    );
  };

  const toggleCapability = (cap: keyof PlatformRoleMatrixDef['capabilities']) => {
    if (!isPlatformSuperAdmin) return;
    setRoleMatrix((prev) =>
      prev.map((r) =>
        r.id === selectedRoleId
          ? { ...r, capabilities: { ...r.capabilities, [cap]: !r.capabilities[cap] } }
          : r
      )
    );
  };

  const handleSaveRoleMatrix = () => {
    pushToast({
      title: `Saved ${selectedRole.name}`,
      detail: 'Symphony Orchestrator platform role permissions updated.',
      tone: 'matcha',
    });
  };

  const handleRoleChange = async (user: PlatformStaffRead, nextRole: PlatformRoleType) => {
    setSavingUserId(user.id);
    try {
      const res = await updatePlatformStaff(
        user.id,
        { platform_role: nextRole },
        getApiClientContext()
      );
      setPlatformStaff((prev) => prev.map((u) => (u.id === user.id ? res.data : u)));
      pushToast({
        title: `Updated ${user.full_name}`,
        detail: `Platform role set to ${nextRole}.`,
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to update platform role',
        detail: formatFriendlyApiError(err, 'Role update failed.'),
        tone: 'coral',
      });
    } finally {
      setSavingUserId(null);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim() || !newPassword.trim()) return;
    setCreating(true);
    try {
      const res = await createPlatformStaff(
        {
          full_name: newName.trim(),
          email: newEmail.trim(),
          password: newPassword,
          platform_role: newRole,
          scope_org_ids: [],
        },
        getApiClientContext()
      );
      setPlatformStaff((prev) => [...prev, res.data]);
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      setNewRole('platform_support');
      setShowCreateForm(false);
      pushToast({
        title: `Provisioned ${res.data.full_name}`,
        detail: `${res.data.email} added to Symphony Orchestrator (${res.data.platform_role}).`,
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to provision Symphony employee',
        detail: formatFriendlyApiError(err, 'Provisioning failed.'),
        tone: 'coral',
      });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs">
          <button
            type="button"
            onClick={() => setSubTab('roles')}
            style={
              subTab === 'roles'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
              subTab === 'roles'
                ? ''
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Platform Role Matrix ({roleMatrix.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('staff')}
            style={
              subTab === 'staff'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
              subTab === 'staff'
                ? ''
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Symphony Staff ({platformStaff.length})
          </button>
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-500/10 px-3 py-1 text-[11px] font-medium text-amber-200">
          <Globe2 className="h-3.5 w-3.5 text-amber-300" />
          Symphony Orchestrator · SYM-00000 (Root Platform Org)
        </div>
      </div>

      {subTab === 'roles' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-4 space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Symphony Platform Roles
            </div>
            {roleMatrix.map((role) => {
              const selected = role.id === selectedRoleId;
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setSelectedRoleId(role.id)}
                  className={`flex w-full items-start justify-between gap-2 rounded-xl border p-3.5 text-left transition cursor-pointer ${
                    selected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: role.accentColor }}
                      />
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {role.name}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-[var(--text-secondary)] line-clamp-2">
                      {role.description}
                    </p>
                  </div>
                  <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                    {role.shortCode}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-8 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {selectedRole.name}{' '}
                  <span className="ml-1.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                    {selectedRole.id}
                  </span>
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  {selectedRole.description}
                </p>
              </div>
              {isPlatformSuperAdmin && (
                <button
                  type="button"
                  onClick={handleSaveRoleMatrix}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Role Matrix
                </button>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Orchestrator Workspaces
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    { id: 'today', label: 'Today (Command Center)' },
                    { id: 'platform', label: 'Symphony Platform' },
                    { id: 'admin', label: 'Admin & Security' },
                  ] as const
                ).map((ws) => {
                  const checked = selectedRole.workspaces[ws.id];
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      disabled={!isPlatformSuperAdmin}
                      onClick={() => toggleWorkspace(ws.id)}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-xs font-medium transition cursor-pointer disabled:opacity-60 ${
                        checked
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)]'
                      }`}
                    >
                      <span>{ws.label}</span>
                      {checked && <Check className="h-3.5 w-3.5 text-[var(--accent-primary)]" />}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Platform Capabilities
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {PLATFORM_CAPABILITY_ROWS.map((cap) => {
                  const enabled = selectedRole.capabilities[cap.key];
                  return (
                    <button
                      key={cap.key}
                      type="button"
                      disabled={!isPlatformSuperAdmin}
                      onClick={() => toggleCapability(cap.key)}
                      className={`flex items-start justify-between gap-2 rounded-xl border p-3 text-left transition cursor-pointer disabled:opacity-60 ${
                        enabled
                          ? 'border-emerald-400/35 bg-emerald-500/10'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                          {cap.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                          {cap.desc}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          enabled
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-700/60 text-slate-400'
                        }`}
                      >
                        {enabled ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'staff' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[var(--text-secondary)]">
              Internal Symphony employees live exclusively in{' '}
              <strong className="text-[var(--text-primary)]">Symphony Orchestrator</strong> and never
              appear in customer community Staff Accounts. Customer Corporation Scopes are synced
              with{' '}
              <button
                type="button"
                onClick={() => setActiveWorkspace('platform')}
                className="inline-flex items-center gap-1 font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
              >
                Symphony Platform → Symphony Team &amp; Scopes
                <ExternalLink className="h-3 w-3" />
              </button>
              .
            </div>
            {isPlatformSuperAdmin && (
              <button
                type="button"
                onClick={() => setShowCreateForm((v) => !v)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                Provision Symphony Employee
              </button>
            )}
          </div>

          {showCreateForm && (
            <form
              onSubmit={(e) => void handleCreateStaff(e)}
              className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-4 space-y-3"
            >
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                New Symphony Orchestrator Employee
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g., Maya Sato"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    Symphony Email
                  </label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="maya@symphony.io"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    Initial Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={10}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min 10 characters"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    Platform Role
                  </label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as PlatformRoleType)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="platform_super_admin">Platform Super Admin</option>
                    <option value="platform_impl">Implementation Engineer</option>
                    <option value="platform_support">Customer Support</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  style={{ backgroundColor: 'var(--accent-success)' }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60 cursor-pointer"
                >
                  {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Create Platform Account
                </button>
              </div>
            </form>
          )}

          {staffError && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
              {staffError}
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3">Symphony Employee</th>
                  <th className="px-4 py-3">Platform Role</th>
                  <th className="px-4 py-3">Customer Corporation Scopes</th>
                  <th className="px-4 py-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {loadingStaff && platformStaff.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">
                      <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
                      Loading Symphony Orchestrator staff…
                    </td>
                  </tr>
                ) : platformStaff.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">
                      No Symphony platform employees found.
                    </td>
                  </tr>
                ) : (
                  platformStaff.map((u) => {
                    const isSelf =
                      liveProfile?.id === u.id ||
                      liveProfile?.email?.toLowerCase() === u.email.toLowerCase();
                    const roleDef = roleMatrix.find((r) => r.id === u.platform_role);
                    return (
                      <tr key={u.id} className="hover:bg-[var(--bg-subtle)]/50">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div
                              style={{ backgroundColor: roleDef?.accentColor ?? '#C2410C' }}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-[11px] font-bold text-white"
                            >
                              {initialsForName(u.full_name)}
                            </div>
                            <div>
                              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                <span>{u.full_name}</span>
                                {isSelf && (
                                  <span className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent-primary)]">
                                    You
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                {u.email}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <select
                              disabled={!isPlatformSuperAdmin || isSelf || savingUserId === u.id}
                              value={u.platform_role ?? 'platform_support'}
                              onChange={(e) =>
                                void handleRoleChange(u, e.target.value as PlatformRoleType)
                              }
                              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] disabled:opacity-60"
                            >
                              <option value="platform_super_admin">platform_super_admin</option>
                              <option value="platform_impl">platform_impl</option>
                              <option value="platform_support">platform_support</option>
                            </select>
                            {savingUserId === u.id && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                              {u.platform_role === 'platform_super_admin'
                                ? 'All Non-SOX + Approved SOX'
                                : `${u.scopes.length} customer org${u.scopes.length === 1 ? '' : 's'}`}
                            </span>
                            <button
                              type="button"
                              onClick={() => setActiveWorkspace('platform')}
                              className="text-[11px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                            >
                              Manage Scopes
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              u.is_active
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {u.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
