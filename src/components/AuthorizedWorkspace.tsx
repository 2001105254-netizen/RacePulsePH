import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { signOutUser } from '../firebase';
import { useAccess } from '../lib/access';
import { usePresenceHeartbeat } from '../lib/telemetry/client';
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
import { AnimatedTabView, ViewLoadingSkeleton, type NavDirection } from './ui/MotionPrimitives';

const AdminDashboard = lazy(() => import('./AdminDashboard'));
const RunnerDashboard = lazy(() => import('./RunnerDashboard'));
const SocialsDashboard = lazy(() => import('./SocialsDashboard'));

const OPERATION_ACTIONS = [
  'race.view',
  'race.create',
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
  const intentSeqRef = useRef(0);
  const beforeSwitchGuardRef = useRef<(() => Promise<boolean>) | null>(null);
  const switchInFlightRef = useRef(false);

  const workspace = resolveEffectiveWorkspaceMode(selected, availableModes, defaultMode);

  useEffect(() => {
    if (!raceId || !availableModes.includes('personal') || workspace === 'personal') return;
    if (workspace) {
      setWorkspaceDirection(resolveWorkspaceDirection(workspace, 'personal'));
    }
    setSelected('personal');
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
        setWorkspaceDirection(resolveWorkspaceDirection(workspace, next));
        setSelected(next);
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
        }
      : undefined;
  const pendingApprovalNotice = profile.role === 'organizer' && !profile.approved;

  return (
    <AnimatedTabView
      tabKey={`${access.version}:${workspace}`}
      direction={workspaceDirection}
      className="flex-grow flex flex-col min-h-0"
    >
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
    </AnimatedTabView>
  );
}
