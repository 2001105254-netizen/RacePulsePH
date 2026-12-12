import { createContext, useContext, useEffect, useState } from 'react';
import { getSharedRacesSnapshot, subscribeSharedRaces } from './racesStore';
import { auth } from '../firebase';
import { Race, UserRole } from '../types';
import { getAppCheckHeaders } from './botProtection';
import { resolveCloudFunctionBaseUrl } from './devFunctionsProxy';
import { trackForegroundPromise } from './loadingProgress';
import { boundedFetch, parseRetryAfterSeconds } from './resilientFetch';
import { isTrustedLanApiUrl } from './runs/offlineRaceContext';

export type AccessState = {
  overrides?: Record<string, boolean>;
  permissions?: Record<string, boolean>;
  scope?: string;
  raceIds?: string[];
  status?: string;
  revision?: number;
};

export type AccessContextValue = {
  can: (key: string) => boolean;
  inScope: (race: Race) => boolean;
  authority: boolean;
  role?: UserRole | null;
  ready: boolean;
  suspended: boolean;
  state: AccessState;
  version: string;
};

const denied: AccessContextValue = {
  can: () => false,
  inScope: () => false,
  authority: false,
  role: null,
  ready: false,
  suspended: false,
  state: {},
  version: '',
};

const Context = createContext(denied);
export const AccessContext = Context;
export const useAccess = () => useContext(Context);

export interface ScopedRacesState {
  races: Race[];
  loading: boolean;
  error: string | null;
}

export function useScopedRacesState(enabled = true): ScopedRacesState {
  const { inScope, version } = useAccess();
  const [state, setState] = useState<ScopedRacesState>(() => {
    if (!enabled) return { races: [], loading: false, error: null };
    const snap = getSharedRacesSnapshot();
    if (snap.error) return { races: [], loading: false, error: snap.error };
    if (snap.loaded) return { races: snap.races.filter(inScope), loading: false, error: null };
    return { races: [], loading: true, error: null };
  });
  useEffect(() => {
    if (!enabled) {
      setState({ races: [], loading: false, error: null });
      return;
    }
    setState(prev => ({ races: prev.races, loading: prev.races.length === 0, error: null }));
    return subscribeSharedRaces((rawList, loaded, err) => {
      if (err) {
        setState({
          races: [],
          loading: false,
          error: err || 'Unable to load race events.',
        });
        return;
      }
      if (!loaded) return;
      setState({
        races: rawList.filter(inScope),
        loading: false,
        error: null,
      });
    });
  }, [enabled, inScope, version]);
  return state;
}

export function useScopedRaces(enabled = true) {
  return useScopedRacesState(enabled).races;
}

const LAN_LEASE_STORAGE_PREFIX = 'racepulse_lan_lease_v1:';

function readStoredLanLease(uid: string): string {
  if (!uid || typeof sessionStorage === 'undefined') return '';
  try {
    return sessionStorage.getItem(`${LAN_LEASE_STORAGE_PREFIX}${uid}`) || '';
  } catch {
    return '';
  }
}

function writeStoredLanLease(uid: string, token: string): void {
  if (!uid || !token || typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(`${LAN_LEASE_STORAGE_PREFIX}${uid}`, token);
  } catch {
    // Ignore storage limits in restricted browsers.
  }
}

export function clearStoredLanLease(uid?: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (uid) {
      sessionStorage.removeItem(`${LAN_LEASE_STORAGE_PREFIX}${uid}`);
    } else {
      for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(LAN_LEASE_STORAGE_PREFIX)) sessionStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage errors.
  }
}

function resolveLanCircuitKey(url: string): string {
  const path = url.startsWith('/api/')
    ? url.split('?')[0]
    : (() => {
        try {
          return new URL(url).pathname;
        } catch {
          return url.split('?')[0];
        }
      })();
  if (path.startsWith('/api/rfid-events')) return '/api/rfid-events';
  if (path.startsWith('/api/bridge/spool')) return '/api/bridge/spool';
  if (path.startsWith('/api/chip-reads')) return '/api/chip-reads';
  if (path.startsWith('/api/orders')) return '/api/orders';
  if (path.startsWith('/api/wave-starts')) return '/api/wave-starts';
  if (path.startsWith('/api/live-positions')) return '/api/live-positions';
  if (path.startsWith('/api/lan-session')) return '/api/lan-session';
  return '/api/lan';
}

let fetchTrackSeq = 0;

// Background polling, telemetry, and sync must not restart global view loading.
export async function authenticatedFetch(url: string, init: RequestInit = {}, foregroundLabel?: string) {
  const runFetch = async () => {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in to continue.');
    const isLanApi = isTrustedLanApiUrl(url);
    const storedLease = isLanApi ? readStoredLanLease(user.uid) : '';

    let token = '';
    let tokenError: unknown = null;
    let appCheckHeaders: Record<string, string> = {};
    const [tokenRes, appCheckRes] = await Promise.allSettled([
      user.getIdToken(),
      getAppCheckHeaders(),
    ]);
    if (tokenRes.status === 'fulfilled') {
      token = tokenRes.value;
    } else {
      tokenError = tokenRes.reason;
    }
    if (appCheckRes.status === 'fulfilled') {
      appCheckHeaders = appCheckRes.value;
    }

    if (!token && (!isLanApi || !storedLease)) {
      throw (tokenError instanceof Error ? tokenError : new Error('Sign in to continue.'));
    }

    const headers: Record<string, string> = {
      ...appCheckHeaders,
      ...Object.fromEntries(new Headers(init.headers)),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(isLanApi && storedLease ? { 'X-RacePulse-Lan-Lease': storedLease } : {}),
    };

    const response = await boundedFetch(
      url,
      {
        ...init,
        headers,
      },
      {
        maxRetries: 0,
        timeoutMs: 15_000,
        circuitKey: isLanApi ? resolveLanCircuitKey(url) : undefined,
      },
    );

    if (isLanApi) {
      const refreshedLease = response.headers.get('X-RacePulse-Lan-Lease');
      if (refreshedLease) {
        writeStoredLanLease(user.uid, refreshedLease);
      } else if (response.status === 401 || response.status === 403) {
        clearStoredLanLease(user.uid);
      }
    }
    return response;
  };

  if (foregroundLabel) fetchTrackSeq += 1;
  return trackForegroundPromise(`fetch:${fetchTrackSeq}`, runFetch(), foregroundLabel);
}

export async function accessCommand(path: string, body: object) {
  const url = resolveCloudFunctionBaseUrl({
    configuredUrl: import.meta.env.VITE_ACCESS_API_URL as string | undefined,
    defaultUrl: 'https://asia-southeast1-racepulseph.cloudfunctions.net/accessApi',
    functionName: 'accessApi',
  });
  const foregroundLabel = ['save', 'restore', 'remove', 'history'].includes(path) ? 'Updating access settings' : undefined;
  const response = await authenticatedFetch(`${url}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, foregroundLabel);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const retryAfter = parseRetryAfterSeconds(response, result);
    if (response.status === 429 && retryAfter > 0) {
      throw new Error(result.error || `Too many requests. Please wait ${retryAfter}s and try again.`);
    }
    throw new Error(result.error || 'Access request failed.');
  }
  return result;
}
