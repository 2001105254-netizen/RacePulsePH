import React, { useEffect, useMemo, useState } from 'react';
import { subscribeUserAccess } from './userAccessStore';
import { signOutUser } from '../firebase';
import { UserProfile } from '../types';
import { defaults } from './accessPolicy';
import catalog from './access-presets.json';
import { AccessContext, AccessContextValue, AccessState, accessCommand } from './access';

export function AccessProvider({
  profile,
  children,
  onLoadState,
}: {
  profile: UserProfile;
  children: React.ReactNode;
  onLoadState?: (state: 'loading' | 'ready' | 'error') => void;
}) {
  const [state, setState] = useState<AccessState>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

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
  useEffect(() => {
    onLoadState?.(error ? 'error' : ready ? 'ready' : 'loading');
  }, [error, ready, onLoadState]);

  const value = useMemo<AccessContextValue>(() => {
    const active = ready && state.status !== 'suspended';
    // Super Admin is the platform owner. Legacy custom denies must not leave
    // that account unable to repair a race or its uploaded assets.
    const permissions = profile.role === 'superadmin'
      ? defaults(profile.role)
      : { ...defaults(profile.role), ...(state.overrides || {}) };
    const dependencies = catalog.dependencies as Record<string, string[]>;
    const can = (key: string) =>
      active &&
      permissions[key] === true &&
      (key.startsWith('personal.') || profile.role !== 'organizer' || profile.approved) &&
      (dependencies[key] || []).every((dep: string) => permissions[dep] === true);
    // A Super Admin is the platform owner. Older access documents may still
    // contain a selected or owned-only scope from before the role was changed;
    // that must never hide races or lock the Super Admin out of Race Setup.
    const scope = profile.role === 'superadmin' ? 'all' : (state.scope || (profile.role === 'admin' ? 'all' : 'owned-assigned'));
    return {
      ready,
      suspended: state.status === 'suspended',
      can,
      authority: active && profile.role === 'superadmin',
      role: active ? profile.role : null,
      state,
      version: `${profile.uid}:${profile.role}:${profile.approved}:${state.revision || 0}`,
      inScope: (race) =>
        active &&
        (scope === 'all' ||
          (scope === 'selected' && (state.raceIds || []).includes(race.id)) ||
          (scope === 'owned-assigned' && (race.createdBy === profile.uid || (race.organizerIds || []).includes(profile.uid)))),
    };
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
    <AccessContext.Provider value={value}>
      {ready ? (
        children
      ) : (
        <div role="status" className="min-h-[40vh] flex items-center justify-center p-8 text-center text-sm text-[var(--text-secondary)]">
          Loading access…
        </div>
      )}
    </AccessContext.Provider>
  );
}
