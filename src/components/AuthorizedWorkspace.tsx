import { lazy, Suspense, useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { LayoutGroup } from 'motion/react';
import { signOutUser } from '../firebase';
import { useAccess } from '../lib/access';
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
import { ViewLoadingSkeleton, type NavDirection } from './ui/MotionPrimitives';

const loadAdminDashboard = () => import('./AdminDashboard');
const loadRunnerDashboard = () => import('./RunnerDashboard');
const loadSocialsDashboard = () => import('./SocialsDashboard');

const AdminDashboard = lazy(loadAdminDashboard);
const RunnerDashboard = lazy(loadRunnerDashboard);
const SocialsDashboard = lazy(loadSocialsDashboard);

const prefetchedModes = new Set<WorkspaceMode>();

function prefetchWorkspaceMode(mode: WorkspaceMode) {
  if (prefetchedModes.has(mode)) return;
  prefetchedModes.add(mode);
  const loader =
    mode === 'operations'
      ? loadAdminDashboard
      : mode === 'socials'
        ? loadSocialsDashboard
        : loadRunnerDashboard;
  void loader().catch(() => {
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
  const availableModes = resolveAvailableWorkspaceModes({
    operations,
    can: access.can,
  });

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
    if (availableModes.length < 2 || typeof window === 'undefined') return undefined;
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

    if (typeof ric === 'function') {
      const handle = ric(warmPeers, { timeout: 900 });
      return () => cancelRic?.(handle);
    }
    const timer = window.setTimeout(warmPeers, 500);
    return () => window.clearTimeout(timer);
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

  const workspaceSwitch: WorkspaceSwitchProps | undefined =
    availableModes.length >= 2
      ? {
          current: workspace,
          available: availableModes,
          onSelect: (next) => {
            void selectWorkspace(next);
          },
          onPreload: prefetchWorkspaceMode,
          pendingMode: isSwitchingWorkspace ? pendingMode : null,
          transitionKey: `${access.version}:${workspace}`,
          direction: workspaceDirection,
          animateContent: transitionSeq > 0,
        }
      : undefined;
  const pendingApprovalNotice = profile.role === 'organizer' && !profile.approved;

  return (
    <LayoutGroup id="racepulse-workspace-shell">
      <Suspense fallback={<ViewLoadingSkeleton label="Loading workspace" />}>
        {workspace === 'operations' ? (
          <AdminDashboard
            profile={profile}
            workspaceSwitch={workspaceSwitch}
            pendingApprovalNotice={pendingApprovalNotice}
          />
        ) : workspace === 'socials' ? (
          <SocialsDashboard
            profile={profile}
            workspaceSwitch={workspaceSwitch}
            pendingApprovalNotice={pendingApprovalNotice}
            onOpenPersonalTarget={availableModes.includes('personal') ? openPersonalTarget : undefined}
          />
        ) : (
          <RunnerDashboard
            profile={profile}
            initialRaceId={raceId}
            onInitialRaceHandled={onRaceHandled}
            initialPersonalIntent={personalIntent}
            onPersonalIntentHandled={() => setPersonalIntent(null)}
            onOpenSocials={
              availableModes.includes('socials')
                ? () => {
                    void selectWorkspace('socials');
                  }
                : undefined
            }
            registerBeforeSwitchGuard={registerBeforeSwitchGuard}
            workspaceSwitch={workspaceSwitch}
            pendingApprovalNotice={pendingApprovalNotice}
          />
        )}
      </Suspense>
    </LayoutGroup>
  );
}
