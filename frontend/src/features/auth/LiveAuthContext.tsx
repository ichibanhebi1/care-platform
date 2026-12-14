import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  authLock,
  authLogin,
  authLogout,
  authMe,
  authUnlockPin,
  requestPasskeyOptions,
  shiftCheckin,
  shiftCheckout,
  SymphonyApiError,
  type AuthLoginRequest,
  type AuthLoginResponse,
  type PasskeyOptionsResponse,
  type ShiftCheckinResponse,
  type UserProfileRead,
} from '../../api';

const STORAGE_KEY = 'symphony_live_auth_v1';

interface PersistedLiveAuth {
  accessToken: string;
  refreshToken: string;
  facilityId: string;
  orgId: string;
  userId: string;
  role: string;
  permissions: string[];
  activeShift: ShiftCheckinResponse | null;
}

let inMemoryAccessToken: string | null = null;

function readPersistedAuth(): PersistedLiveAuth | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedLiveAuth;
    if (parsed?.accessToken) {
      inMemoryAccessToken = parsed.accessToken;
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writePersistedAuth(data: PersistedLiveAuth | null): void {
  inMemoryAccessToken = data?.accessToken ?? null;
  try {
    if (!data) {
      sessionStorage.removeItem(STORAGE_KEY);
    } else {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    }
  } catch {
    // ignore storage errors
  }
}

export function getLiveAccessToken(): string | null {
  if (inMemoryAccessToken) return inMemoryAccessToken;
  return readPersistedAuth()?.accessToken ?? null;
}

export interface LiveAuthContextValue {
  accessToken: string | null;
  profile: UserProfileRead | null;
  facilityId: string | null;
  orgId: string | null;
  permissions: string[];
  activeShift: ShiftCheckinResponse | null;
  isLiveAuthenticated: boolean;
  isLocked: boolean;
  hydrating: boolean;
  signInModalOpen: boolean;
  setSignInModalOpen: (open: boolean) => void;
  login: (payload: AuthLoginRequest) => Promise<{
    login: AuthLoginResponse;
    profile: UserProfileRead;
  }>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<UserProfileRead | null>;
  checkInShift: (shiftLabel: string, stationZone?: string) => Promise<ShiftCheckinResponse>;
  checkOutShift: () => Promise<void>;
  lockTerminal: () => Promise<void>;
  unlockWithPin: (pin: string) => Promise<void>;
  requestPasskey: () => Promise<PasskeyOptionsResponse>;
}

const LiveAuthContext = createContext<LiveAuthContextValue | null>(null);

export const LiveAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initial = useMemo(() => readPersistedAuth(), []);

  const [accessToken, setAccessToken] = useState<string | null>(initial?.accessToken ?? null);
  const [refreshToken, setRefreshToken] = useState<string | null>(initial?.refreshToken ?? null);
  const [facilityId, setFacilityId] = useState<string | null>(initial?.facilityId ?? null);
  const [orgId, setOrgId] = useState<string | null>(initial?.orgId ?? null);
  const [permissions, setPermissions] = useState<string[]>(initial?.permissions ?? []);
  const [activeShift, setActiveShift] = useState<ShiftCheckinResponse | null>(
    initial?.activeShift ?? null
  );
  const [profile, setProfile] = useState<UserProfileRead | null>(null);
  const [hydrating, setHydrating] = useState<boolean>(Boolean(initial?.accessToken));
  const [signInModalOpen, setSignInModalOpen] = useState(false);

  const clearSessionState = useCallback(() => {
    writePersistedAuth(null);
    setAccessToken(null);
    setRefreshToken(null);
    setFacilityId(null);
    setOrgId(null);
    setPermissions([]);
    setActiveShift(null);
    setProfile(null);
  }, []);

  const refreshMe = useCallback(
    async (overrideToken?: string): Promise<UserProfileRead | null> => {
      const token = overrideToken ?? accessToken;
      if (!token) {
        setProfile(null);
        return null;
      }
      try {
        const res = await authMe({ authToken: token });
        setProfile(res.user);
        return res.user;
      } catch (err) {
        if (err instanceof SymphonyApiError && err.status === 401) {
          clearSessionState();
        }
        return null;
      }
    },
    [accessToken, clearSessionState]
  );

  // Hydrate /api/v1/auth/me on mount when a stored bearer token exists
  useEffect(() => {
    if (!initial?.accessToken) {
      setHydrating(false);
      return;
    }
    let cancelled = false;
    void authMe({ authToken: initial.accessToken })
      .then((res) => {
        if (!cancelled) {
          setProfile(res.user);
        }
      })
      .catch((err) => {
        if (!cancelled && err instanceof SymphonyApiError && err.status === 401) {
          clearSessionState();
        }
      })
      .finally(() => {
        if (!cancelled) setHydrating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initial, clearSessionState]);

  const login = useCallback(async (payload: AuthLoginRequest) => {
    const loginRes = await authLogin(payload);
    const meRes = await authMe({ authToken: loginRes.access_token });

    const persisted: PersistedLiveAuth = {
      accessToken: loginRes.access_token,
      refreshToken: loginRes.refresh_token,
      facilityId: loginRes.facility_id,
      orgId: loginRes.org_id,
      userId: loginRes.user_id,
      role: loginRes.role,
      permissions: loginRes.permissions,
      activeShift: null,
    };
    writePersistedAuth(persisted);
    setAccessToken(loginRes.access_token);
    setRefreshToken(loginRes.refresh_token);
    setFacilityId(loginRes.facility_id);
    setOrgId(loginRes.org_id);
    setPermissions(loginRes.permissions);
    setActiveShift(null);
    setProfile(meRes.user);
    setSignInModalOpen(false);

    return { login: loginRes, profile: meRes.user };
  }, []);

  const logout = useCallback(async () => {
    const token = accessToken;
    if (token) {
      try {
        await authLogout({ source_channel: 'api' }, { authToken: token });
      } catch {
        // Proceed with local session teardown even if server session already expired
      }
    }
    clearSessionState();
  }, [accessToken, clearSessionState]);

  const checkInShift = useCallback(
    async (shiftLabel: string, stationZone?: string): Promise<ShiftCheckinResponse> => {
      if (!accessToken) {
        throw new SymphonyApiError(401, 'Live authentication required for shift check-in.');
      }
      const targetFacility =
        facilityId ?? profile?.default_facility_id ?? profile?.facilities?.[0];
      if (!targetFacility) {
        throw new SymphonyApiError(400, 'No facility ID associated with active user profile.');
      }
      const res = await shiftCheckin(
        {
          facility_id: targetFacility,
          shift_label: shiftLabel.trim() || 'Day Shift',
          station_zone: stationZone?.trim() ? stationZone.trim() : null,
        },
        { authToken: accessToken }
      );
      setActiveShift(res);
      writePersistedAuth({
        accessToken,
        refreshToken: refreshToken ?? '',
        facilityId: targetFacility,
        orgId: orgId ?? profile?.org_id ?? '',
        userId: profile?.id ?? res.user_id,
        role: res.active_role,
        permissions,
        activeShift: res,
      });
      await refreshMe(accessToken);
      return res;
    },
    [accessToken, facilityId, orgId, permissions, profile, refreshMe, refreshToken]
  );

  const checkOutShift = useCallback(async () => {
    if (!accessToken) {
      throw new SymphonyApiError(401, 'Live authentication required for shift check-out.');
    }
    await shiftCheckout({ source_channel: 'api' }, { authToken: accessToken });
    setActiveShift(null);
    if (facilityId && orgId && profile) {
      writePersistedAuth({
        accessToken,
        refreshToken: refreshToken ?? '',
        facilityId,
        orgId,
        userId: profile.id,
        role: profile.active_role ?? '',
        permissions,
        activeShift: null,
      });
    }
    await refreshMe(accessToken);
  }, [accessToken, facilityId, orgId, permissions, profile, refreshMe, refreshToken]);

  const lockTerminal = useCallback(async () => {
    if (!accessToken) {
      throw new SymphonyApiError(401, 'Live authentication required to lock terminal.');
    }
    await authLock({ source_channel: 'api' }, { authToken: accessToken });
    setProfile((prev) => (prev ? { ...prev, is_locked: true } : prev));
    await refreshMe(accessToken);
  }, [accessToken, refreshMe]);

  const unlockWithPin = useCallback(
    async (pin: string) => {
      if (!accessToken) {
        throw new SymphonyApiError(401, 'Live authentication required to unlock terminal.');
      }
      await authUnlockPin({ pin }, { authToken: accessToken });
      setProfile((prev) => (prev ? { ...prev, is_locked: false } : prev));
      await refreshMe(accessToken);
    },
    [accessToken, refreshMe]
  );

  const requestPasskey = useCallback(async (): Promise<PasskeyOptionsResponse> => {
    if (!accessToken) {
      throw new SymphonyApiError(401, 'Live authentication required for passkey options.');
    }
    return requestPasskeyOptions(
      { user_id: profile?.id ?? null },
      { authToken: accessToken }
    );
  }, [accessToken, profile]);

  const value = useMemo<LiveAuthContextValue>(
    () => ({
      accessToken,
      profile,
      facilityId,
      orgId,
      permissions,
      activeShift,
      isLiveAuthenticated: Boolean(accessToken && profile),
      isLocked: Boolean(profile?.is_locked),
      hydrating,
      signInModalOpen,
      setSignInModalOpen,
      login,
      logout,
      refreshMe,
      checkInShift,
      checkOutShift,
      lockTerminal,
      unlockWithPin,
      requestPasskey,
    }),
    [
      accessToken,
      profile,
      facilityId,
      orgId,
      permissions,
      activeShift,
      hydrating,
      signInModalOpen,
      login,
      logout,
      refreshMe,
      checkInShift,
      checkOutShift,
      lockTerminal,
      unlockWithPin,
      requestPasskey,
    ]
  );

  return <LiveAuthContext.Provider value={value}>{children}</LiveAuthContext.Provider>;
};

export function useLiveAuth(): LiveAuthContextValue {
  const ctx = useContext(LiveAuthContext);
  if (!ctx) throw new Error('useLiveAuth must be used inside LiveAuthProvider');
  return ctx;
}
