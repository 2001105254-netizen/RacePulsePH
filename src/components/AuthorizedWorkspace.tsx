import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { LayoutGroup } from 'motion/react';
import { signOutUser } from '../firebase';
import { useAccess } from '../lib/access';
import { shouldSkipBackgroundPrefetch, type NetworkConnectionHint } from '../lib/appRouting';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { usePresenceHeartbeat } from '../lib/telemetry/client';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import {
  resolveAvailableWorkspaceModes,
  resolveDefaultWorkspaceMode,
  resolveEffectiveWorkspaceMode,
  resolveWorkspaceDirection,
  resolveWorkspacePresenceMode,
  type PersonalNavigationIntent,
  type WorkspaceMode,
} from '../lib/workspaceModes';
import { UserProfile } from '../types';
import type { WorkspaceSwitchProps } from './DesktopSidebar';
import ErrorBoundary from './ui/ErrorBoundary';
import { ViewLoadingSkeleton, type NavDirection } from './ui/MotionPrimitives';

const adminLazy = lazyWithRetry(() => import('./AdminDashboard'));
const runnerLazy = lazyWithRetry(() => import('./RunnerDashboard'));
const socialsLazy = lazyWithRetry(() => import('./SocialsDashboard'));

const AdminDashboard = adminLazy.Component;
const RunnerDashboard = runnerLazy.Component;
const SocialsDashboard = socialsLazy.Component;

const WORKSPACE_LABELS: Record<WorkspaceMode, string> = {
  operations: 'Operations',
  personal: 'My Participation',
  socials: 'Socials',
};

const prefetchedModes = new Set<WorkspaceMode>();

function prefetchWorkspaceMode(mode: WorkspaceMode) {
  if (prefetchedModes.has(mode)) return;
  prefetchedModes.add(mode);
  const handle =
    mode === 'operations'
      ? adminLazy
      : mode === 'socials'
        ? socialsLazy
        : runnerLazy;
  void handle.preload().catch(() => {
    prefetchedModes.delete(mode);
  });
}

const OPERATION_ACTIONS = [
  'race.view',
  'race.create',
  'race.artwork',
  'routes.view',
  'bibs.studio',
  'timing.view',
  'roster.view',
  'engraving.view',
  'users.view',
  'hub.manage',
  'hub.publish',
  'highlights.view',
] as const;

export default function AuthorizedWorkspace({
  profile,
  raceId,
  onRaceHandled,
}: {
  profile: UserProfile;
  raceId: string | null;
  onRaceHandled: () => void;
}) {
  const access = useAccess();
  const operations = access.authority || OPERATION_ACTIONS.some(access.can);
  const availableModes = useMemo(
    () =>
      resolveAvailableWorkspaceModes({
        operations,
        can: access.can,
      }),
    [operations, access.can],
  );

  const hasPaymentReturn =
    typeof window !== 'undefined' && Boolean(new URLSearchParams(window.location.search).get('payment'));
  const defaultMode = resolveDefaultWorkspaceMode({
    available: availableModes,
    hasRaceDeepLink: Boolean(raceId),
    hasPaymentReturn,
  });

  const [selected, setSelected] = useState<WorkspaceMode>(() => defaultMode ?? 'personal');
  const [workspaceDirection, setWorkspaceDirection] = useState<NavDirection>('forward');
  const [personalIntent, setPersonalIntent] = useState<PersonalNavigationIntent | null>(null);
  const [pendingMode, setPendingMode] = useState<WorkspaceMode | null>(null);
  const [transitionSeq, setTransitionSeq] = useState(0);
  const [isSwitchingWorkspace, startWorkspaceTransition] = useTransition();
  const intentSeqRef = useRef(0);
  const beforeSwitchGuardRef = useRef<(() => Promise<boolean>) | null>(null);
  const switchInFlightRef = useRef(false);
  const headerCtx = useWorkspaceHeader();
  const setDesktopLocked = headerCtx?.setDesktopLocked;
  const setSplitViewportLocked = headerCtx?.setSplitViewportLocked;

  const workspace = resolveEffectiveWorkspaceMode(selected, availableModes, defaultMode);
  const availableKey = availableModes.join(',');

  useEffect(() => {
    if (!isSwitchingWorkspace) {
      setPendingMode(null);
    }
  }, [isSwitchingWorkspace]);

  useEffect(() => {
    return () => {
      setDesktopLocked?.(false);
      setSplitViewportLocked?.(false);
    };
  }, [setDesktopLocked, setSplitViewportLocked]);

  useEffect(() => {
    if (!workspace || typeof window === 'undefined') return;
    try {
      const hint = workspace === 'operations' ? 'admin' : workspace === 'socials' ? 'socials' : 'runner';
      window.localStorage.setItem('racepulse_workspace_hint', hint);
    } catch {
      // Ignore storage restrictions.
    }
  }, [workspace]);

  useEffect(() => {
    if (availableModes.length < 2 || typeof window === 'undefined') return undefined;
    const navConn = (navigator as Navigator & { connection?: NetworkConnectionHint }).connection;
    if (shouldSkipBackgroundPrefetch(navConn)) return undefined;

    const warmPeers = () => {
      availableModes.forEach((mode) => {
        if (mode !== workspace) {
          prefetchWorkspaceMode(mode);
        }
      });
    };
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    }).requestIdleCallback;
    const cancelRic = (window as Window & {
      cancelIdleCallback?: (handle: number) => void;
    }).cancelIdleCallback;

    // Wait for initial active-workspace hydration to settle before background-warming peer workspaces.
    let idleHandle: number | null = null;
    const settleTimer = window.setTimeout(() => {
      if (typeof ric === 'function') {
        idleHandle = ric(warmPeers, { timeout: 3000 });
      } else {
        warmPeers();
      }
    }, 2500);
    return () => {
      window.clearTimeout(settleTimer);
      if (idleHandle !== null) cancelRic?.(idleHandle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableKey, workspace]);

  useEffect(() => {
    if (!raceId || !availableModes.includes('personal') || workspace === 'personal') return;
    prefetchWorkspaceMode('personal');
    startWorkspaceTransition(() => {
      if (workspace) {
        setWorkspaceDirection(resolveWorkspaceDirection(workspace, 'personal'));
      }
      setTransitionSeq((prev) => prev + 1);
      setSelected('personal');
    });
  }, [raceId, availableModes, workspace]);

  const registerBeforeSwitchGuard = useCallback((guard: (() => Promise<boolean>) | null) => {
    beforeSwitchGuardRef.current = guard;
  }, []);

  const selectWorkspace = useCallback(
    async (next: WorkspaceMode): Promise<boolean> => {
      if (!workspace || next === workspace || !availableModes.includes(next) || switchInFlightRef.current) {
        return false;
      }
      switchInFlightRef.current = true;
      try {
        if (beforeSwitchGuardRef.current) {
          const allowed = await beforeSwitchGuardRef.current();
          if (!allowed) return false;
        }
        prefetchWorkspaceMode(next);
        setPendingMode(next);
        startWorkspaceTransition(() => {
          setWorkspaceDirection(resolveWorkspaceDirection(workspace, next));
          setTransitionSeq((prev) => prev + 1);
          setSelected(next);
        });
        return true;
      } finally {
        switchInFlightRef.current = false;
      }
    },
    [availableModes, workspace],
  );

  const openPersonalTarget = useCallback(
    (intent: Omit<PersonalNavigationIntent, 'nonce'>) => {
      if (!availableModes.includes('personal')) return;
      setPersonalIntent({ ...intent, nonce: ++intentSeqRef.current });
      void selectWorkspace('personal');
    },
    [availableModes, selectWorkspace],
  );

  const handlePersonalIntentHandled = useCallback(() => {
    setPersonalIntent(null);
  }, []);

  const handleOpenSocials = useCallback(() => {
    void selectWorkspace('socials');
  }, [selectWorkspace]);

  const handleReturnToOperations = useCallback(() => {
    void selectWorkspace('operations');
  }, [selectWorkspace]);

  const handleWorkspaceSwitchSelect = useCallback(
    (next: WorkspaceMode) => {
      void selectWorkspace(next);
    },
    [selectWorkspace],
  );

  const hasPersonal = availableModes.includes('personal');
  const hasSocials = availableModes.includes('socials');
  const hasOperations = availableModes.includes('operations');

  const workspaceSwitch = useMemo<WorkspaceSwitchProps | undefined>(() => {
    if (!workspace || availableModes.length < 2) return undefined;
    return {
      current: workspace,
      available: availableModes,
      onSelect: handleWorkspaceSwitchSelect,
      onPreload: prefetchWorkspaceMode,
      pendingMode: isSwitchingWorkspace ? pendingMode : null,
      transitionKey: `${access.version}:${workspace}`,
      direction: workspaceDirection,
      animateContent: transitionSeq > 0,
    };
  }, [
    access.version,
    availableModes,
    handleWorkspaceSwitchSelect,
    isSwitchingWorkspace,
    pendingMode,
    transitionSeq,
    workspace,
    workspaceDirection,
  ]);

  usePresenceHeartbeat(
    profile,
    workspace ? resolveWorkspacePresenceMode(workspace) : 'personal',
    access.ready && !access.suspended && Boolean(workspace),
  );

  if (access.suspended || !workspace) {
    return (
      <div className="p-8 text-center space-y-4">
        <p>Your account currently has no active access. Contact a Super Admin.</p>
        <button
          type="button"
          onClick={() => signOutUser()}
          className="min-h-11 px-4 py-2 rounded-xl border border-[var(--border-default)] font-semibold text-sm text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
        >
          Sign out
        </button>
      </div>
    );
  }

  const pendingApprovalNotice = profile.role === 'organizer' && !profile.approved;
  const fallbackWorkspace = availableModes.find((mode) => mode !== workspace);
  const activeWorkspaceLabel = WORKSPACE_LABELS[workspace];
  const resetActiveLazy = () => {
    if (workspace === 'operations') adminLazy.reset();
    else if (workspace === 'socials') socialsLazy.reset();
    else runnerLazy.reset();
  };

  return (
    <LayoutGroup id="racepulse-workspace-shell">
      <ErrorBoundary
        resetKey={`${access.version}:${workspace}`}
        title={`${activeWorkspaceLabel} encountered an unexpected error`}
        onReset={resetActiveLazy}
        secondaryActionLabel={
          fallbackWorkspace ? `Switch to ${WORKSPACE_LABELS[fallbackWorkspace]}` : undefined
        }
        onSecondaryAction={
          fallbackWorkspace
            ? () => {
                void selectWorkspace(fallbackWorkspace);
              }
            : undefined
        }
      >
        <Suspense fallback={<ViewLoadingSkeleton label={`Loading ${activeWorkspaceLabel.toLowerCase()}`} />}>
          {workspace === 'operations' ? (
            <AdminDashboard
              profile={profile}
              workspaceSwitch={workspaceSwitch}
              pendingApprovalNotice={pendingApprovalNotice}
              onOpenPersonalTarget={hasPersonal ? openPersonalTarget : undefined}
            />
          ) : workspace === 'socials' ? (
            <SocialsDashboard
              profile={profile}
              workspaceSwitch={workspaceSwitch}
              pendingApprovalNotice={pendingApprovalNotice}
              onOpenPersonalTarget={hasPersonal ? openPersonalTarget : undefined}
            />
          ) : (
            <RunnerDashboard
              profile={profile}
              initialRaceId={raceId}
              onInitialRaceHandled={onRaceHandled}
              initialPersonalIntent={personalIntent}
              onPersonalIntentHandled={handlePersonalIntentHandled}
              onOpenSocials={hasSocials ? handleOpenSocials : undefined}
              onReturnToOperations={hasOperations ? handleReturnToOperations : undefined}
              registerBeforeSwitchGuard={registerBeforeSwitchGuard}
              workspaceSwitch={workspaceSwitch}
              pendingApprovalNotice={pendingApprovalNotice}
            />
          )}
        </Suspense>
      </ErrorBoundary>
    </LayoutGroup>
  );
}
