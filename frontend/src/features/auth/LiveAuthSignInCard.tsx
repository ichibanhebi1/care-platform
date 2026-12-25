import React, { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { SymphonyApiError } from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from './LiveAuthContext';

export const SEEDED_DEV_PERSONAS = [
  {
    key: 'platform' as const,
    shortTag: 'Platform',
    roleHint: 'platform_super_admin',
    email: 'peter@symphony.io',
    password:
      import.meta.env.VITE_DEV_PLATFORM_ADMIN_PASSWORD ??
      import.meta.env.VITE_DEV_DON_PASSWORD ??
      '',
  },
  {
    key: 'don' as const,
    shortTag: 'DON',
    roleHint: 'director_nursing',
    email: 'don@willowbrook.test',
    password: import.meta.env.VITE_DEV_DON_PASSWORD ?? '',
  },
  {
    key: 'rph' as const,
    shortTag: 'RPh',
    roleHint: 'rph',
    email: 'rph@willowbrook.test',
    password: import.meta.env.VITE_DEV_RPH_PASSWORD ?? '',
  },
  {
    key: 'rn' as const,
    shortTag: 'RN',
    roleHint: 'rn',
    email: 'rn@willowbrook.test',
    password: import.meta.env.VITE_DEV_RN_PASSWORD ?? '',
  },
];

interface LiveAuthSignInCardProps {
  onSuccess?: () => void;
  compact?: boolean;
}

export const LiveAuthSignInCard: React.FC<LiveAuthSignInCardProps> = ({
  onSuccess,
  compact = false,
}) => {
  const { login } = useLiveAuth();
  const { syncLiveProfileToShell, pushToast, t } = useSymphony();

  const isDevPrefill = import.meta.env.VITE_DEV_LOGIN_PREFILL === 'true';
  const [email, setEmail] = useState<string>(() => (isDevPrefill ? 'peter@symphony.io' : ''));
  const [password, setPassword] = useState<string>(() =>
    isDevPrefill ? (import.meta.env.VITE_DEV_PLATFORM_ADMIN_PASSWORD ?? import.meta.env.VITE_DEV_DON_PASSWORD ?? '') : ''
  );
  const [facilityId, setFacilityId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ status: number; detail: string } | null>(null);

  const applyPersona = (persona: (typeof SEEDED_DEV_PERSONAS)[number]) => {
    setEmail(persona.email);
    setPassword(persona.password);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { profile } = await login({
        email: email.trim(),
        password,
        source_channel: 'api',
        facility_id: facilityId.trim() ? facilityId.trim() : null,
      });
      syncLiveProfileToShell(profile);
      pushToast({
        title: `${t.authLive.liveSessionBadge}: ${profile.full_name ?? profile.email}`,
        detail: `${profile.active_role ?? 'staff'} · ${profile.staff_category ?? 'clinical'}`,
        tone: 'matcha',
      });
      onSuccess?.();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setError({ status: err.status, detail: err.detail });
      } else {
        setError({
          status: 500,
          detail: err instanceof Error ? err.message : 'Unable to complete login.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const personaLabel = (key: 'platform' | 'don' | 'rph' | 'rn') => {
    if (key === 'platform') return 'Platform Admin';
    if (key === 'don') return t.authLive.personaDon;
    if (key === 'rph') return t.authLive.personaRph;
    return t.authLive.personaRn;
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className={compact ? 'space-y-3.5' : 'space-y-4'}
    >
      <div>
        <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-0.5 text-[10.5px] font-semibold text-emerald-300">
          <ShieldCheck className="h-3 w-3" />
          {t.authLive.liveSessionBadge}
        </div>
        <h2 className="mt-2 font-serif text-xl text-slate-50">{t.authLive.signInTitle}</h2>
        <p className="mt-0.5 text-xs text-slate-400">{t.authLive.signInSubtitle}</p>
      </div>

      {/* Seeded Development Personas Quick-Fill */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-amber-300/90">
          <Sparkles className="h-3 w-3" />
          {t.authLive.seededPersonasLabel}
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {SEEDED_DEV_PERSONAS.map((p) => {
            const active = email.trim().toLowerCase() === p.email;
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => applyPersona(p)}
                className={`rounded-xl border px-2.5 py-2 text-left overflow-hidden min-w-0 transition cursor-pointer ${
                  active
                    ? 'border-indigo-400/70 bg-indigo-500/20 text-white'
                    : 'border-slate-700/80 bg-[var(--bg-input)]/80 text-slate-300 hover:border-slate-500'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5 min-w-0">
                  <span className="font-mono text-[11px] font-bold text-indigo-300 shrink-0">
                    {p.shortTag}
                  </span>
                  <span className="font-mono text-[9.5px] text-slate-400 truncate min-w-0 overflow-hidden">
                    {p.roleHint}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[10.5px] text-slate-300">
                  {personaLabel(p.key)}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
          <div>
            <div className="font-semibold">
              {error.status > 0 ? `HTTP ${error.status}` : 'Connection Error'}
            </div>
            <p className="mt-0.5 text-rose-200/90">{error.detail}</p>
          </div>
        </div>
      )}

      {/* Email / Password / Optional Facility UUID */}
      <div className="space-y-2.5">
        <div>
          <label className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
            <Mail className="h-3 w-3 text-indigo-400" />
            {t.authLive.emailLabel}
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-xl border border-slate-700/80 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
            <Lock className="h-3 w-3 text-indigo-400" />
            {t.authLive.passwordLabel}
          </label>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-xl border border-slate-700/80 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
            <Building2 className="h-3 w-3 text-slate-400" />
            {t.authLive.facilityIdLabel}
          </label>
          <input
            type="text"
            value={facilityId}
            onChange={(e) => setFacilityId(e.target.value)}
            placeholder={t.authLive.facilityIdPlaceholder}
            className="w-full rounded-xl border border-slate-700/80 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-500 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-950/50 transition hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
      >
        <KeyRound className="h-4 w-4" />
        {submitting ? t.authLive.signingInBtn : t.authLive.signInBtn}
      </button>
    </form>
  );
};

export const LiveAuthSignInModal: React.FC = () => {
  const { signInModalOpen, setSignInModalOpen } = useLiveAuth();

  if (!signInModalOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={() => setSignInModalOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-lg rounded-2xl border border-slate-700/80 bg-[var(--bg-input)] p-6 shadow-2xl"
      >
        <button
          type="button"
          onClick={() => setSignInModalOpen(false)}
          aria-label="Close live sign-in modal"
          className="absolute right-4 top-4 rounded-lg border border-slate-700 bg-[var(--bg-input)] p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
        <LiveAuthSignInCard onSuccess={() => setSignInModalOpen(false)} />
      </div>
    </div>
  );
};
