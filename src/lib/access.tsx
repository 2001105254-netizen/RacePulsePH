import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { getSharedRacesSnapshot, subscribeSharedRaces } from './racesStore';
import { subscribeUserAccess } from './userAccessStore';
import { auth, signOutUser } from '../firebase';
import { Race, UserProfile } from '../types';
import { defaults } from './accessPolicy';
import { getAppCheckHeaders } from './botProtection';
import { resolveCloudFunctionBaseUrl } from './devFunctionsProxy';
import { trackLoadingPromise } from './loadingProgress';
import { boundedFetch, parseRetryAfterSeconds } from './resilientFetch';
import catalog from './access-presets.json';
type AccessState = { overrides?: Record<string, boolean>; permissions?: Record<string, boolean>; scope?: string; raceIds?: string[]; status?: string; revision?: number };
type AccessContextValue = { can: (key: string) => boolean; inScope: (race: Race) => boolean; authority: boolean; ready: boolean; suspended: boolean; state: AccessState; version: string };
const denied: AccessContextValue = { can: () => false, inScope: () => false, authority: false, ready: false, suspended: false, state: {}, version: '' };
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
export function AccessProvider({ profile, children, onLoadState }: { profile: UserProfile; children: React.ReactNode; onLoadState?: (state: 'loading' | 'ready' | 'error') => void }) {
  const [state, setState] = useState<AccessState>({}), [ready, setReady] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    setReady(false);
    setError('');
    if (import.meta.env.DEV && profile.uid.startsWith('e2e-')) {
      setState({
        status: 'active',
        permissions: defaults(profile.role),
        scope: 'all',
      });
      setReady(true);
      return;
    }
    let active = true;
    let settled = false;
    let sessionRequested = false;
    let syncedMissingPerms = false;
    const watchdogTimer = window.setTimeout(() => {
      if (active && !settled) {
        setError('Could not load your account access settings in time. Check your connection and try again.');
        setReady(false);
      }
    }, 12000);

    const unsubscribe = subscribeUserAccess(profile.uid, (snap) => {
      if (!active) return;
      if (snap.error) {
        settled = true;
        window.clearTimeout(watchdogTimer);
        setError(snap.error || 'Could not load your account access settings.');
        setReady(false);
        return;
      }
      if (!snap.hasSnapshot) return;
      const data = (snap.data || {}) as AccessState;
      setState(data);
      if (!snap.exists) {
        setReady(false);
        if (!sessionRequested) {
          sessionRequested = true;
          void accessCommand('session', {}).catch((e) => {
            if (!active) return;
            settled = true;
            window.clearTimeout(watchdogTimer);
            setError(e instanceof Error && e.message ? e.message : 'Could not load your account access settings.');
          });
        }
        return;
      }
      settled = true;
      window.clearTimeout(watchdogTimer);
      setError('');
      setReady(true);
      if (!syncedMissingPerms) {
        const expectedKeys = Object.keys(defaults(profile.role));
        const perms = data.permissions;
        if (!perms || expectedKeys.some((key) => typeof perms[key] !== 'boolean')) {
          syncedMissingPerms = true;
          void accessCommand('session', {}).catch(() => {});
        }
      }
    });

    return () => {
      active = false;
      window.clearTimeout(watchdogTimer);
      unsubscribe();
    };
  }, [profile.uid, profile.role]);
  // Report after commit so a successful signal includes the mounted workspace.
  useEffect(() => { onLoadState?.(error ? 'error' : ready ? 'ready' : 'loading'); }, [error, ready, onLoadState]);
  const value = useMemo<AccessContextValue>(() => {
    const active = ready && state.status !== 'suspended';
    // Super Admin is the platform owner. Legacy custom denies must not leave
    // that account unable to repair a race or its uploaded assets.
    const permissions = profile.role === 'superadmin'
      ? defaults(profile.role)
      : { ...defaults(profile.role), ...(state.overrides || {}) };
    const dependencies = catalog.dependencies as Record<string, string[]>;
    const can = (key: string) => active && permissions[key] === true && (key.startsWith('personal.') || profile.role !== 'organizer' || profile.approved) && (dependencies[key] || []).every((dep: string) => permissions[dep] === true);
    // A Super Admin is the platform owner. Older access documents may still
    // contain a selected or owned-only scope from before the role was changed;
    // that must never hide races or lock the Super Admin out of Race Setup.
    const scope = profile.role === 'superadmin' ? 'all' : (state.scope || (profile.role === 'admin' ? 'all' : 'owned-assigned'));
    return { ready, suspended: state.status === 'suspended', can, authority: active && profile.role === 'superadmin', state, version: `${profile.uid}:${profile.role}:${profile.approved}:${state.revision || 0}`,
      inScope: race => active && (scope === 'all' || (scope === 'selected' && (state.raceIds || []).includes(race.id)) || (scope === 'owned-assigned' && (race.createdBy === profile.uid || (race.organizerIds || []).includes(profile.uid)))) };
  }, [profile, state, ready]);
  if (error) {
    return (
      <main id="main-content" tabIndex={-1} className="flex-grow flex flex-col items-center justify-center gap-4 px-4 py-20 text-center focus:outline-none">
        <p role="alert" className="max-w-md text-sm font-semibold text-red-700 dark:text-red-400">
          {error}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-11 rounded-xl bg-red-700 hover:bg-red-600 px-5 py-3 text-sm font-semibold text-white transition-colors"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={() => { void signOutUser(); }}
            className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] px-4 py-3 text-sm font-semibold text-[var(--text-primary)] transition-colors"
          >
            Sign out
          </button>
        </div>
      </main>
    );
  }
  return (
    <Context.Provider value={value}>
      {ready ? (
        children
      ) : (
        <div role="status" className="min-h-[40vh] flex items-center justify-center p-8 text-center text-sm text-[var(--text-secondary)]">
          Loading access…
        </div>
      )}
    </Context.Provider>
  );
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
  const path = url.split('?')[0];
  if (path.startsWith('/api/rfid-events')) return '/api/rfid-events';
  if (path.startsWith('/api/bridge/spool')) return '/api/bridge/spool';
  if (path.startsWith('/api/chip-reads')) return '/api/chip-reads';
  if (path.startsWith('/api/orders')) return '/api/orders';
  if (path.startsWith('/api/wave-starts')) return '/api/wave-starts';
  if (path.startsWith('/api/lan-session')) return '/api/lan-session';
  return '/api/lan';
}

let fetchTrackSeq = 0;

function shouldTrackForegroundFetch(url: string, init: RequestInit): boolean {
  const pathOnly = url.split('?')[0];
  if (
    pathOnly === '/api/bridge/spool/summary'
    || pathOnly === '/api/bridge/spool/events'
    || pathOnly === '/api/bridge/bind-race'
    || pathOnly === '/api/bridge/race-summary'
    || pathOnly === '/api/rfid-events'
    || pathOnly === '/api/rfid-events/stream'
    || pathOnly === '/api/rfid-test-events/stream'
    || pathOnly === '/api/health'
    || pathOnly === '/api/readyz'
  ) {
    return false;
  }
  const method = (init.method || 'GET').toUpperCase();
  if (
    method === 'GET'
    && (pathOnly === '/api/wave-starts' || pathOnly === '/api/wave-timing-settings')
  ) {
    return false;
  }
  return true;
}

export async function authenticatedFetch(url: string, init: RequestInit = {}) {
  const runFetch = async () => {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in to continue.');
    const isLanApi = url.startsWith('/api/');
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

  if (!shouldTrackForegroundFetch(url, init)) {
    return runFetch();
  }
  fetchTrackSeq += 1;
  return trackLoadingPromise(`fetch:${fetchTrackSeq}`, runFetch(), {
    label: 'Syncing with server',
  });
}
export async function accessCommand(path: string, body: object) {
  const url = resolveCloudFunctionBaseUrl({
    configuredUrl: import.meta.env.VITE_ACCESS_API_URL as string | undefined,
    defaultUrl: 'https://asia-southeast1-racepulseph.cloudfunctions.net/accessApi',
    functionName: 'accessApi',
  });
  const response = await authenticatedFetch(`${url}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
