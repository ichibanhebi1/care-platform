import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  authLock,
  authLogin,
  authLogout,
  authMe,
  authUnlockPin,
  exitPlatformOrganization,
  fetchCurrentShiftForUser,
  requestPasskeyOptions,
  shiftCheckin,
  shiftCheckout,
  SYMPHONY_ROOT_ORG_ID,
  SymphonyApiError,
  type AuthLoginRequest,
  type AuthLoginResponse,
  type EnterOrgResponse,
  type PasskeyOptionsResponse,
  type ShiftCheckinResponse,
  type UserProfileRead,
} from '../../api';

const STORAGE_KEY = 'symphony_live_auth_v1';

interface PersistedLiveAuth {
  accessToken: string;
  refreshToken: string;
  facilityId: string | null;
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

export { writePersistedAuth };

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
  hasShiftPin: boolean;
  pinSetupModalOpen: boolean;
  setPinSetupModalOpen: (open: boolean, lockAfterSave?: boolean) => void;
  saveMyShiftPin: (newPin: string, confirmPin?: string) => Promise<void>;
  hydrating: boolean;
  isPlatformStaff: boolean;
  platformRole: string | null;
  isPlatformSuperAdmin: boolean;
  isInPlatformRootOrg: boolean;
  enteredOrgName: string | null;
  signInModalOpen: boolean;
  setSignInModalOpen: (open: boolean) => void;
  login: (payload: AuthLoginRequest) => Promise<{
    login: AuthLoginResponse;
    profile: UserProfileRead;
  }>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<UserProfileRead | null>;
  applyEnteredOrgSession: (res: EnterOrgResponse, orgName: string) => Promise<void>;
  exitEnteredOrgSession: () => Promise<void>;
  checkInShift: (shiftLabel: string, stationZone?: string) => Promise<ShiftCheckinResponse>;
  checkOutShift: () => Promise<void>;
  lockTerminal: () => Promise<void>;
  unlockWithPin: (pin: string) => Promise<void>;
  requestPasskey: () => Promise<PasskeyOptionsResponse>;
  // Session setters — used by signInAsStaff to store a JWT after passkey/PIN/SSO sign-in
  setAccessToken: (token: string | null) => void;
  setRefreshToken: (token: string | null) => void;
  setFacilityId: (id: string | null) => void;
  setOrgId: (id: string | null) => void;
  setPermissions: (perms: string[]) => void;
  setProfile: (prof: UserProfileRead | null) => void;
}

const LiveAuthContext = createContext<LiveAuthContextValue | null>(null);

export const LiveAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initial = useMemo(() => readPersistedAuth(), []);

  const [accessToken, setAccessToken] = useState<string | null>(initial?.accessToken ?? null);
  const [refreshToken, setRefreshToken] = useState<string | null>(initial?.refreshToken ?? null);
  const [facilityId, setFacilityId] = useState<string | null>(initial?.facilityId ?? null);
  const [orgId, setOrgId] = useState<string | null>(initial?.orgId ?? null);
  const [localLocked, setLocalLocked] = useState<boolean>(false);
  const [pinSetupModalOpen, setPinSetupModalOpenState] = useState<boolean>(false);
  const [lockAfterPinSave, setLockAfterPinSave] = useState<boolean>(false);

  const setPinSetupModalOpen = useCallback((open: boolean, lockAfterSave = false) => {
    setPinSetupModalOpenState(open);
    setLockAfterPinSave(open ? lockAfterSave : false);
  }, []);
  const [permissions, setPermissions] = useState<string[]>(initial?.permissions ?? []);
  const [activeShift, setActiveShift] = useState<ShiftCheckinResponse | null>(
    initial?.activeShift ?? null
  );
  const [profile, setProfile] = useState<UserProfileRead | null>(null);
  const [hydrating, setHydrating] = useState<boolean>(Boolean(initial?.accessToken));
  const [signInModalOpen, setSignInModalOpen] = useState(false);
  const [platformReturnAuth, setPlatformReturnAuth] = useState<PersistedLiveAuth | null>(null);
  const [enteredOrgName, setEnteredOrgName] = useState<string | null>(null);

  const clearSessionState = useCallback(() => {
    writePersistedAuth(null);
    setAccessToken(null);
    setRefreshToken(null);
    setFacilityId(null);
    setOrgId(null);
    setPermissions([]);
    setActiveShift(null);
    setProfile(null);
    setPlatformReturnAuth(null);
    setEnteredOrgName(null);
    setLocalLocked(false);
    setPinSetupModalOpenState(false);
    setLockAfterPinSave(false);
  }, []);

  // Automatically clear expired live JWT sessions when any API client reports 401 Token has expired
  useEffect(() => {
    const onSessionExpired = () => {
      if (getLiveAccessToken()) {
        clearSessionState();
      }
    };
    window.addEventListener('symphony:session-expired', onSessionExpired);
    return () => window.removeEventListener('symphony:session-expired', onSessionExpired);
  }, [clearSessionState]);

  const hydrateCurrentShift = useCallback(
    async (
      token: string,
      user: UserProfileRead,
      facId: string | null
    ): Promise<ShiftCheckinResponse | null> => {
      try {
        const shift = await fetchCurrentShiftForUser(user.id, facId, { authToken: token });
        setActiveShift(shift);
        return shift;
      } catch {
        return null;
      }
    },
    []
  );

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
        const shift = await hydrateCurrentShift(
          token,
          res.user,
          facilityId ?? res.user.default_facility_id ?? res.user.facilities?.[0] ?? null
        );
        const currentStored = readPersistedAuth();
        if (currentStored && currentStored.accessToken === token) {
          writePersistedAuth({ ...currentStored, activeShift: shift });
        }
        return res.user;
      } catch (err) {
        if (err instanceof SymphonyApiError && err.status === 401) {
          clearSessionState();
        }
        return null;
      }
    },
    [accessToken, clearSessionState, facilityId, hydrateCurrentShift]
  );

  // Hydrate /api/v1/auth/me + active shift immediately on mount when a stored bearer token exists
  useEffect(() => {
    if (!initial?.accessToken) {
      setHydrating(false);
      return;
    }
    let cancelled = false;
    void authMe({ authToken: initial.accessToken })
      .then(async (res) => {
        if (cancelled) return;
        setProfile(res.user);
        const shift = await fetchCurrentShiftForUser(
          res.user.id,
          initial.facilityId ?? res.user.default_facility_id ?? res.user.facilities?.[0] ?? null,
          { authToken: initial.accessToken }
        );
        if (!cancelled) {
          setActiveShift(shift);
          writePersistedAuth({ ...initial, activeShift: shift });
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
    const hydratedShift = loginRes.facility_id
      ? await fetchCurrentShiftForUser(meRes.user.id, loginRes.facility_id, {
          authToken: loginRes.access_token,
        })
      : null;

    const persisted: PersistedLiveAuth = {
      accessToken: loginRes.access_token,
      refreshToken: loginRes.refresh_token,
      facilityId: loginRes.facility_id ?? null,
      orgId: loginRes.org_id,
      userId: loginRes.user_id,
      role: loginRes.role,
      permissions: loginRes.permissions,
      activeShift: hydratedShift,
    };
    writePersistedAuth(persisted);
    setAccessToken(loginRes.access_token);
    setRefreshToken(loginRes.refresh_token);
    setFacilityId(loginRes.facility_id ?? null);
    setOrgId(loginRes.org_id);
    setPermissions(loginRes.permissions);
    setActiveShift(hydratedShift);
    setProfile(meRes.user);
    setPlatformReturnAuth(null);
    setEnteredOrgName(null);
    setSignInModalOpen(false);

    return { login: loginRes, profile: meRes.user };
  }, []);

  const applyEnteredOrgSession = useCallback(
    async (res: EnterOrgResponse, orgName: string) => {
      const prev = readPersistedAuth();
      if (prev && !platformReturnAuth) {
        setPlatformReturnAuth(prev);
      }
      const effectivePerms =
        res.effective_permissions && res.effective_permissions.length > 0
          ? res.effective_permissions
          : ['*'];
      const nextPersisted: PersistedLiveAuth = {
        accessToken: res.access_token,
        refreshToken: res.refresh_token,
        facilityId: res.facility_id ?? null,
        orgId: res.org_id,
        userId: profile?.id ?? prev?.userId ?? '',
        role: res.role,
        permissions: effectivePerms,
        activeShift: null,
      };
      writePersistedAuth(nextPersisted);
      setAccessToken(res.access_token);
      setRefreshToken(res.refresh_token);
      setFacilityId(res.facility_id ?? null);
      setOrgId(res.org_id);
      setPermissions(effectivePerms);
      setActiveShift(null);
      setEnteredOrgName(orgName);

      try {
        const meRes = await authMe({ authToken: res.access_token });
        setProfile({
          ...meRes.user,
          is_platform_staff: true,
          platform_role: meRes.user.platform_role ?? profile?.platform_role ?? res.role,
        });
        if (res.facility_id) {
          const shift = await fetchCurrentShiftForUser(meRes.user.id, res.facility_id, {
            authToken: res.access_token,
          });
          setActiveShift(shift);
          writePersistedAuth({ ...nextPersisted, activeShift: shift });
        }
      } catch {
        // Standalone preview fallback keeps current profile with updated orgId/facilityId
      }
    },
    [platformReturnAuth, profile]
  );

  const exitEnteredOrgSession = useCallback(async () => {
    // Prefer server-side return-to-root so returning to Symphony Sanctuary works cleanly
    // even across page reloads where in-memory platformReturnAuth is not present.
    if (accessToken) {
      try {
        const res = await exitPlatformOrganization({ authToken: accessToken });
        const rootPerms =
          res.data.effective_permissions && res.data.effective_permissions.length > 0
            ? res.data.effective_permissions
            : ['*'];
        const nextPersisted: PersistedLiveAuth = {
          accessToken: res.data.access_token,
          refreshToken: res.data.refresh_token,
          facilityId: null,
          orgId: res.data.org_id || SYMPHONY_ROOT_ORG_ID,
          userId: profile?.id ?? platformReturnAuth?.userId ?? '',
          role: res.data.role,
          permissions: rootPerms,
          activeShift: null,
        };
        writePersistedAuth(nextPersisted);
        setAccessToken(res.data.access_token);
        setRefreshToken(res.data.refresh_token);
        setFacilityId(null);
        setOrgId(nextPersisted.orgId);
        setPermissions(rootPerms);
        setActiveShift(null);
        setEnteredOrgName(null);
        setPlatformReturnAuth(null);
        try {
          const meRes = await authMe({ authToken: res.data.access_token });
          setProfile({
            ...meRes.user,
            is_platform_staff: true,
            platform_role: meRes.user.platform_role ?? profile?.platform_role ?? res.data.role,
          });
        } catch {
          // keep existing profile
        }
        return;
      } catch {
        // fall through to cached return auth if network unavailable
      }
    }

    if (!platformReturnAuth) {
      setFacilityId(null);
      setOrgId(SYMPHONY_ROOT_ORG_ID);
      setEnteredOrgName(null);
      return;
    }
    writePersistedAuth(platformReturnAuth);
    setAccessToken(platformReturnAuth.accessToken);
    setRefreshToken(platformReturnAuth.refreshToken);
    setFacilityId(platformReturnAuth.facilityId);
    setOrgId(platformReturnAuth.orgId);
    setPermissions(platformReturnAuth.permissions);
    setActiveShift(platformReturnAuth.activeShift);
    setEnteredOrgName(null);
    setPlatformReturnAuth(null);
    try {
      const meRes = await authMe({ authToken: platformReturnAuth.accessToken });
      setProfile(meRes.user);
    } catch {
      // keep existing profile
    }
  }, [accessToken, platformReturnAuth, profile]);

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

  const hasShiftPin = useMemo(
    () =>
      Boolean(
        (profile as (UserProfileRead & { has_shift_pin?: boolean }) | null)?.has_shift_pin ??
          profile?.pin_registered
      ),
    [profile]
  );

  const lockTerminal = useCallback(async () => {
    if (!accessToken) {
      throw new SymphonyApiError(401, 'Live authentication required to lock terminal.');
    }
    if (!hasShiftPin) {
      setPinSetupModalOpen(true, true);
      return;
    }
    await authLock({ source_channel: 'api' }, { authToken: accessToken });
    setLocalLocked(true);
    setProfile((prev) => (prev ? { ...prev, is_locked: true } : prev));
    await refreshMe(accessToken);
  }, [accessToken, hasShiftPin, refreshMe, setPinSetupModalOpen]);

  const saveMyShiftPin = useCallback(
    async (newPin: string, confirmPin?: string) => {
      if (!accessToken) {
        throw new SymphonyApiError(401, 'Live authentication required to set Shift PIN.');
      }
      const { updateMyShiftPin } = await import('../../api');
      await updateMyShiftPin(
        { new_pin: newPin, confirm_pin: confirmPin ?? newPin },
        { authToken: accessToken }
      );
      setProfile((prev) =>
        prev
          ? ({
              ...prev,
              pin_registered: true,
              has_shift_pin: true,
            } as UserProfileRead)
          : prev
      );
      const shouldLock = lockAfterPinSave;
      setPinSetupModalOpenState(false);
      setLockAfterPinSave(false);
      await refreshMe(accessToken);
      if (shouldLock) {
        await authLock({ source_channel: 'api' }, { authToken: accessToken });
        setLocalLocked(true);
        setProfile((prev) => (prev ? { ...prev, is_locked: true } : prev));
      }
    },
    [accessToken, lockAfterPinSave, refreshMe]
  );

  const unlockWithPin = useCallback(
    async (pin: string) => {
      if (!accessToken) {
        throw new SymphonyApiError(401, 'Live authentication required to unlock terminal.');
      }
      await authUnlockPin({ pin }, { authToken: accessToken });
      setLocalLocked(false);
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

  const isPlatformStaff = useMemo(() => {
    if (!profile) return false;
    if (profile.is_platform_staff) return true;
    if (profile.platform_role) return true;
    const roleNorm = (profile.active_role ?? '').toLowerCase();
    if (roleNorm === 'platform_super_admin' || roleNorm === 'platform_impl' || roleNorm === 'platform_support') {
      return true;
    }
    return profile.email.toLowerCase().endsWith('@symphony.io');
  }, [profile]);

  const platformRole = useMemo(() => {
    if (!profile) return null;
    if (profile.platform_role) return profile.platform_role;
    const roleNorm = (profile.active_role ?? '').toLowerCase();
    if (roleNorm === 'platform_super_admin' || roleNorm === 'platform_impl' || roleNorm === 'platform_support') {
      return roleNorm;
    }
    if (
      profile.email.toLowerCase() === 'peter@symphony.io' ||
      profile.email.toLowerCase() === 'peter@symphony.ai'
    ) {
      return 'platform_super_admin';
    }
    return isPlatformStaff ? 'platform_support' : null;
  }, [isPlatformStaff, profile]);

  const isPlatformSuperAdmin = platformRole === 'platform_super_admin';

  const isInPlatformRootOrg = useMemo(
    () =>
      Boolean(
        isPlatformStaff &&
          !enteredOrgName &&
          (!orgId || orgId === SYMPHONY_ROOT_ORG_ID)
      ),
    [isPlatformStaff, enteredOrgName, orgId]
  );

  const value = useMemo<LiveAuthContextValue>(
    () => ({
      accessToken,
      profile,
      facilityId,
      orgId,
      permissions,
      activeShift,
      isLiveAuthenticated: Boolean(accessToken && profile),
      isLocked: Boolean(profile?.is_locked || localLocked),
      hasShiftPin,
      pinSetupModalOpen,
      setPinSetupModalOpen,
      saveMyShiftPin,
      hydrating,
      isPlatformStaff,
      platformRole,
      isPlatformSuperAdmin,
      isInPlatformRootOrg,
      enteredOrgName,
      signInModalOpen,
      setSignInModalOpen,
      login,
      logout,
      refreshMe,
      applyEnteredOrgSession,
      exitEnteredOrgSession,
      checkInShift,
      checkOutShift,
      lockTerminal,
      unlockWithPin,
      requestPasskey,
      setAccessToken,
      setRefreshToken,
      setFacilityId,
      setOrgId,
      setPermissions,
      setProfile,
    }),
    [
      accessToken,
      profile,
      facilityId,
      orgId,
      permissions,
      activeShift,
      localLocked,
      hasShiftPin,
      pinSetupModalOpen,
      setPinSetupModalOpen,
      saveMyShiftPin,
      hydrating,
      isPlatformStaff,
      platformRole,
      isPlatformSuperAdmin,
      isInPlatformRootOrg,
      enteredOrgName,
      signInModalOpen,
      login,
      logout,
      refreshMe,
      applyEnteredOrgSession,
      exitEnteredOrgSession,
      checkInShift,
      checkOutShift,
      lockTerminal,
      unlockWithPin,
      requestPasskey,
      setAccessToken,
      setRefreshToken,
      setFacilityId,
      setOrgId,
      setPermissions,
      setProfile,
    ]
  );

  return <LiveAuthContext.Provider value={value}>{children}</LiveAuthContext.Provider>;
};

export function useLiveAuth(): LiveAuthContextValue {
  const ctx = useContext(LiveAuthContext);
  if (!ctx) throw new Error('useLiveAuth must be used inside LiveAuthProvider');
  return ctx;
}
