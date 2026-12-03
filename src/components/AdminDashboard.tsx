import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { collection, doc, getDoc, getDocs, onSnapshot, query, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { useAccess, accessCommand } from '../lib/access';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import {
  ADMIN_NAV_ITEM_META,
  ADMIN_TAB_ORDER,
  buildPermittedAdminNavGroups,
  partitionAdminMobileNav,
  type AdminTab,
} from '../lib/adminNav';
import { db } from '../firebase';
import { RunnerProfile, UserProfile } from '../types';
import WorkspaceShell from './WorkspaceShell';
import type { WorkspaceNavItem } from './BottomNav';
import type { WorkspaceSwitchProps } from './DesktopSidebar';
import AccountPrivacyModal from './AccountPrivacyModal';
import DialogSurface from './ui/DialogSurface';
import { useFeedback } from './ui/FeedbackProvider';
import { AnimatedMetricValue, AnimatedTabView, ViewLoadingSkeleton, resolveTabDirection, type NavDirection } from './ui/MotionPrimitives';
import type { TimingLaunchRequest } from './TimingConsole';
import type { RaceSetupLaunchRequest } from './RaceSetupPanel';
import type { LiveBroadcastLaunchRequest } from './LiveBroadcastPanel';
import type { EngravingLaunchRequest } from './OperatorDashboard';
import {
  Award, Building2, CalendarDays, Timer, Tv, Flag, LayoutGrid, MapPinned, Medal, UserCog, Users, CheckCircle, X, XCircle, ShieldAlert, ShieldCheck, Search, Trash2, Printer, Sparkles, Sliders,
} from 'lucide-react';

const LiveBroadcastPanel = lazy(() => import('./LiveBroadcastPanel'));
const MyRaceEventsPanel = lazy(() => import('./MyRaceEventsPanel'));
const OperatorDashboard = lazy(() => import('./OperatorDashboard'));
const TimingConsole = lazy(() => import('./TimingConsole'));
const RaceSetupPanel = lazy(() => import('./RaceSetupPanel'));
const RouteStudioPanel = lazy(() => import('./routes/RouteStudioPanel'));
const AccessPanel = lazy(() => import('./AccessPanel'));
const BibStudioPanel = lazy(() => import('./BibStudioPanel'));
const HighlightsStudioPanel = lazy(() => import('./HighlightsStudioPanel'));
const BadgeStudioPanel = lazy(() => import('./admin/BadgeStudioPanel'));
const ClubStudioPanel = lazy(() => import('./admin/ClubStudioPanel'));
const ModerationQueuePanel = lazy(() => import('./admin/ModerationQueuePanel'));

interface AdminDashboardProps {
  profile: UserProfile;
  workspaceSwitch?: WorkspaceSwitchProps;
  pendingApprovalNotice?: boolean;
}

export default function AdminDashboard({ profile, workspaceSwitch, pendingApprovalNotice }: AdminDashboardProps) {
  const { can, authority: isSuperAdmin } = useAccess();
  const [tab, setTab] = useState<AdminTab>('events');
  const [tabDirection, setTabDirection] = useState<NavDirection>('forward');
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [showAccountPrivacy, setShowAccountPrivacy] = useState(false);
  const [accessTargetUid, setAccessTargetUid] = useState<string | null>(null);
  const launchSeqRef = useRef(0);
  const [timingLaunch, setTimingLaunch] = useState<TimingLaunchRequest | null>(null);
  const [setupLaunch, setSetupLaunch] = useState<RaceSetupLaunchRequest | null>(null);
  const [hubLaunch, setHubLaunch] = useState<LiveBroadcastLaunchRequest | null>(null);
  const [engravingLaunch, setEngravingLaunch] = useState<EngravingLaunchRequest | null>(null);

  const selectTab = (next: AdminTab, explicitDirection?: NavDirection) => {
    setTabDirection(explicitDirection ?? resolveTabDirection(ADMIN_TAB_ORDER, tabRefOrCurrent(activeRef.current), next));
    setTab(next);
  };
  const tabRefOrCurrent = (current: AdminTab) => current;

  const nextNonce = () => {
    launchSeqRef.current += 1;
    return launchSeqRef.current;
  };
  const openRaceTiming = (raceId: string, mode: 'record' | 'roster' = 'record') => {
    localStorage.setItem('racepulse_active_race', raceId);
    setTimingLaunch({ raceId, mode, nonce: nextNonce() });
    selectTab('timing');
  };
  const openRaceEngraving = (raceId: string) => {
    localStorage.setItem('racepulse_engraving_race', raceId);
    setEngravingLaunch({ raceId, nonce: nextNonce() });
    selectTab('engraving');
  };
  const openRaceSetup = (raceId?: string) => {
    setSetupLaunch(
      raceId
        ? { mode: 'edit', raceId, nonce: nextNonce() }
        : { mode: 'create', nonce: nextNonce() },
    );
    selectTab('race');
  };
  const openRaceHub = (raceId: string) => {
    setHubLaunch({ raceId, nonce: nextNonce() });
    selectTab('hub');
  };
  const openUserAccess = (uid: string) => {
    setAccessTargetUid(uid);
    selectTab('access');
  };
  const allowed: Record<AdminTab, boolean> = { engraving: can('engraving.view'), timing: can('timing.view') || can('roster.view') || can('payment.confirm'), race: can('race.view') || can('race.create'), routes: can('routes.view'), bibstudio: can('bibs.studio'), highlights: can('highlights.view'), badges: can('badges.view'), clubs: can('clubs.view'), moderation: can('moderation.manage'), organizers: can('users.view'), runners: can('users.view'), access: isSuperAdmin, events: can('race.view'), hub: can('hub.manage') || can('hub.publish') };
  const firstAllowedTab: AdminTab = ADMIN_TAB_ORDER.find(key => allowed[key]) || 'events';
  const active = allowed[tab] ? tab : firstAllowedTab;
  const homeTab: AdminTab = allowed.events ? 'events' : firstAllowedTab;
  const activeRef = useRef(active);
  const homeTabRef = useRef(homeTab);
  activeRef.current = active;
  homeTabRef.current = homeTab;

  useEffect(() => {
    const goHome = (event: Event) => {
      const isHardware = (event as CustomEvent<{ hardware?: boolean }>).detail?.hardware === true;
      if (isHardware) {
        if (event.defaultPrevented || activeRef.current === homeTabRef.current) return;
        event.preventDefault();
      }
      setTabDirection('back');
      setTab(homeTabRef.current);
    };
    window.addEventListener('racepulse:back', goHome);
    return () => window.removeEventListener('racepulse:back', goHome);
  }, []);

  const spaceTitle = isSuperAdmin
    ? 'Super Admin Console'
    : profile.role === 'admin'
      ? 'Admin Console'
      : profile.role === 'organizer'
        ? 'Organizer Console'
        : 'Operations';

  const adminTabIcons: Record<AdminTab, React.ReactNode> = {
    events: <CalendarDays className="w-4 h-4" />,
    timing: <Timer className="w-4 h-4" />,
    hub: <Tv className="w-4 h-4" />,
    engraving: <Award className="w-4 h-4" />,
    race: <Flag className="w-4 h-4" />,
    routes: <MapPinned className="w-4 h-4" />,
    bibstudio: <Printer className="w-4 h-4" />,
    highlights: <Sparkles className="w-4 h-4" />,
    badges: <Medal className="w-4 h-4" />,
    clubs: <Building2 className="w-4 h-4" />,
    moderation: <ShieldAlert className="w-4 h-4" />,
    organizers: <UserCog className="w-4 h-4" />,
    runners: <Users className="w-4 h-4" />,
    access: <ShieldCheck className="w-4 h-4" />,
  };

  const permittedGroups = useMemo(() => buildPermittedAdminNavGroups(allowed), [
    allowed.events,
    allowed.timing,
    allowed.hub,
    allowed.engraving,
    allowed.race,
    allowed.routes,
    allowed.bibstudio,
    allowed.highlights,
    allowed.badges,
    allowed.clubs,
    allowed.moderation,
    allowed.organizers,
    allowed.runners,
    allowed.access,
  ]);

  const desktopNavItems: WorkspaceNavItem[] = permittedGroups.flatMap((group) =>
    group.items.map((item) => ({
      key: item.key,
      icon: adminTabIcons[item.key],
      label: item.label,
      shortLabel: item.shortLabel,
      group: group.label,
      groupId: group.id,
      groupDefaultCollapsed: group.defaultCollapsed,
      active: active === item.key,
      onClick: () => selectTab(item.key),
    })),
  );

  const permittedTabs = permittedGroups.flatMap((group) => group.items.map((item) => item.key));
  const { primary: mobilePrimaryTabs, overflow: mobileOverflowTabs } = partitionAdminMobileNav(permittedTabs, 4);

  const mobileNavItems: WorkspaceNavItem[] = [
    ...mobilePrimaryTabs.map((key) => {
      const meta = ADMIN_NAV_ITEM_META[key];
      return {
        key: meta.key,
        icon: adminTabIcons[meta.key],
        label: meta.label,
        shortLabel: meta.shortLabel,
        active: active === meta.key,
        onClick: () => selectTab(meta.key),
      };
    }),
    ...(mobileOverflowTabs.length > 0
      ? [
          {
            key: 'more',
            icon: <LayoutGrid className="w-4 h-4" />,
            label: 'More modules',
            shortLabel: 'More',
            active: mobileOverflowTabs.includes(active) || moreSheetOpen,
            onClick: () => setMoreSheetOpen(true),
          },
        ]
      : []),
  ];

  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia('(min-width: 1024px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mql.matches);
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, []);

  const headerCtx = useWorkspaceHeader();
  const isLocked = active === 'engraving' || active === 'events' || active === 'hub' || active === 'timing' || active === 'routes';
  const isRouteViewportLocked = active === 'routes';
  const activePanelOwnsH1 =
    active === 'events' ||
    active === 'hub' ||
    active === 'highlights' ||
    active === 'engraving' ||
    active === 'routes' ||
    active === 'organizers' ||
    active === 'runners';

  const activeTitle = ADMIN_NAV_ITEM_META[active]?.label || spaceTitle;
  const avatarInitial = (profile.nickname || profile.displayName || 'R').trim().charAt(0).toUpperCase() || 'R';

  const mobileHeaderLeftMarkup = (
    <div className="flex items-center gap-2 min-w-0 flex-1">
      <span className="h-4 w-px bg-white/15 shrink-0" aria-hidden="true" />
      {activePanelOwnsH1 ? (
        <span className="font-display font-semibold text-sm sm:text-base text-white truncate">
          {activeTitle}
        </span>
      ) : (
        <h1 className="font-display font-semibold text-sm sm:text-base text-white truncate">
          {activeTitle}
        </h1>
      )}
      <span className="hidden min-[440px]:inline text-xs font-medium text-zinc-300 truncate">
        {spaceTitle}
      </span>
    </div>
  );

  const mobileHeaderRightMarkup = (
    <div className="flex items-center gap-1 shrink-0">
      <button
        type="button"
        onClick={() => setShowAccountPrivacy(true)}
        aria-label="Open profile and account settings"
        title="Profile and Account Settings"
        className="min-w-[44px] min-h-[44px] rounded-full inline-flex items-center justify-center hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
      >
        <span
          className="w-8 h-8 rounded-full overflow-hidden border border-white/25 bg-red-700 text-white text-xs font-semibold flex items-center justify-center"
          aria-hidden="true"
        >
          {profile.photoURL ? (
            <img src={profile.photoURL} alt="" width={32} height={32} className="w-full h-full object-cover" />
          ) : (
            avatarInitial
          )}
        </span>
      </button>
    </div>
  );

  const fallbackMobileHeader =
    !isDesktop && active !== 'timing' && !headerCtx?.leftSlotEl ? (
      <header className="shrink-0 h-12 px-3 sm:px-4 border-b border-[var(--border-default)] bg-[var(--surface-card)] flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-baseline gap-2">
          {activePanelOwnsH1 ? (
            <span className="font-display font-semibold text-base text-[var(--text-primary)] truncate">
              {activeTitle}
            </span>
          ) : (
            <h1 className="font-display font-semibold text-base text-[var(--text-primary)] truncate">
              {activeTitle}
            </h1>
          )}
          <span className="text-xs font-medium text-[var(--text-secondary)] truncate">{spaceTitle}</span>
        </div>
        <button
          type="button"
          onClick={() => setShowAccountPrivacy(true)}
          aria-label="Open profile and account settings"
          title="Profile and Account Settings"
          className="min-w-[44px] min-h-[44px] rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-hover)] shrink-0"
        >
          <span
            className="w-8 h-8 rounded-full overflow-hidden border border-[var(--border-default)] bg-red-700 text-white text-xs font-semibold flex items-center justify-center"
            aria-hidden="true"
          >
            {profile.photoURL ? (
              <img src={profile.photoURL} alt="" width={32} height={32} className="w-full h-full object-cover" />
            ) : (
              avatarInitial
            )}
          </span>
        </button>
      </header>
    ) : null;

  return (
    <WorkspaceShell
      spaceTitle={spaceTitle}
      navLabel="Operations navigation"
      items={mobileNavItems}
      desktopItems={desktopNavItems}
      collapsibleGroups
      groupStorageKey="racepulse_admin_sidebar_groups_v1"
      profile={profile}
      workspaceSwitch={workspaceSwitch}
      pendingApprovalNotice={pendingApprovalNotice}
      maxWidthClass={active === 'routes' ? 'max-w-none' : 'max-w-[1800px]'}
      desktopLocked
      splitLocked
      mobileBreakpoint="md600"
      bottomNavVariant="docked"
      compactGutters
      onOpenProfile={() => setShowAccountPrivacy(true)}
    >
      {/* Portal active operations module + profile trigger into the persistent header bar on < lg viewports */}
      {!isDesktop && active !== 'timing' && headerCtx?.leftSlotEl
        ? createPortal(mobileHeaderLeftMarkup, headerCtx.leftSlotEl)
        : null}
      {!isDesktop && headerCtx?.rightSlotEl
        ? createPortal(mobileHeaderRightMarkup, headerCtx.rightSlotEl)
        : null}

      {!activePanelOwnsH1 && (isDesktop || active === 'timing') && (
        <h1 className="sr-only">{activeTitle}</h1>
      )}

      {isRouteViewportLocked && fallbackMobileHeader}

      <AnimatedTabView
        tabKey={active}
        direction={tabDirection}
        className="flex-1 min-h-0 flex flex-col"
        contentClassName={
          isRouteViewportLocked
            ? 'flex-1 min-h-0 flex flex-col overflow-hidden'
            : isLocked
              ? 'flex-1 min-h-0 overflow-y-auto overscroll-y-contain rp-runner-scroll lg:flex lg:flex-col lg:overflow-hidden'
              : 'flex-1 min-h-0 overflow-y-auto overscroll-y-contain rp-runner-scroll px-3 sm:px-4 py-3 sm:py-4'
        }
      >
        {!isRouteViewportLocked && fallbackMobileHeader}
        <Suspense fallback={<ViewLoadingSkeleton label="Loading module" compact />}>
          {active === 'engraving' && <OperatorDashboard launchRequest={engravingLaunch} />}
          {active === 'timing' && <TimingConsole uid={profile.uid} canSeeAllRaces launchRequest={timingLaunch} />}
          {active === 'race' && <RaceSetupPanel uid={profile.uid} canSeeAllRaces canDeleteRaces={isSuperAdmin} launchRequest={setupLaunch} />}
          {active === 'routes' && (
            <RouteStudioPanel
              profile={profile}
              onNavigateUrl={(url) => window.dispatchEvent(new CustomEvent('racepulse:navigate', { detail: { url } }))}
            />
          )}
          {active === 'bibstudio' && <BibStudioPanel />}
          {active === 'highlights' && <HighlightsStudioPanel profile={profile} />}
          {active === 'badges' && <BadgeStudioPanel profile={profile} />}
          {active === 'clubs' && <ClubStudioPanel profile={profile} />}
          {active === 'moderation' && <ModerationQueuePanel profile={profile} />}
          {active === 'events' && (
            <MyRaceEventsPanel
              uid={profile.uid}
              onManageRace={(id) => openRaceTiming(id, 'record')}
              onOpenTiming={(id) => openRaceTiming(id, 'record')}
              onOpenRunners={(id) => openRaceTiming(id, 'roster')}
              onOpenEngraving={openRaceEngraving}
              onOpenSetup={(id) => openRaceSetup(id)}
              onOpenLiveHub={openRaceHub}
              onCreateEvent={() => openRaceSetup()}
            />
          )}
          {active === 'hub' && <LiveBroadcastPanel uid={profile.uid} launchRequest={hubLaunch} />}
          {active === 'organizers' && <OrganizersPanel canManageAccounts={isSuperAdmin} currentUserId={profile.uid} onManageAccess={isSuperAdmin ? openUserAccess : undefined} />}
          {active === 'runners' && <RunnersPanel canManageAccounts={isSuperAdmin} currentUserId={profile.uid} onManageAccess={isSuperAdmin ? openUserAccess : undefined} />}
          {active === 'access' && (
            <AccessPanel
              currentUserId={profile.uid}
              initialSelectedUid={accessTargetUid}
              onInitialSelectedHandled={() => setAccessTargetUid(null)}
            />
          )}
        </Suspense>
      </AnimatedTabView>

      {showAccountPrivacy && <AccountPrivacyModal profile={profile} onClose={() => setShowAccountPrivacy(false)} />}

      {moreSheetOpen && (
        <DialogSurface
          variant="sheet"
          dismissOnBackdropClick
          titleId="admin-more-modules-title"
          onRequestClose={() => setMoreSheetOpen(false)}
          bodyClassName="max-h-[75dvh] overflow-y-auto overscroll-y-contain p-4 space-y-4"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <div>
              <h2
                id="admin-more-modules-title"
                className="font-display font-semibold text-base text-[var(--text-primary)]"
              >
                Operations Modules
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Switch between race-day controls, studios, and access management.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMoreSheetOpen(false)}
              aria-label="Close operations modules sheet"
              className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-4">
            {permittedGroups.map((group) => (
              <section key={group.id} aria-label={group.label} className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] px-1">
                  {group.label}
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {group.items.map((item) => {
                    const isActive = active === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => {
                          selectTab(item.key);
                          setMoreSheetOpen(false);
                        }}
                        aria-current={isActive ? 'page' : undefined}
                        className={`min-h-11 px-3 py-2 rounded-xl border text-left text-xs font-semibold flex items-center gap-2.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                          isActive
                            ? 'border-red-600 bg-red-700 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="shrink-0" aria-hidden="true">
                          {adminTabIcons[item.key]}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </DialogSurface>
      )}
    </WorkspaceShell>
  );
}


// ========== ORGANIZER APPROVALS ==========

async function removeAppAccount(user: UserProfile): Promise<void> {
  const access = (await getDoc(doc(db, 'userAccess', user.uid))).data();
  await accessCommand('remove', { uid: user.uid, revision: access?.revision || 0, requestId: crypto.randomUUID() });
}

export function OrganizersPanel({
  canManageAccounts,
  currentUserId,
  onManageAccess,
  fixtureUsers,
}: {
  canManageAccounts: boolean;
  currentUserId: string;
  onManageAccess?: (uid: string) => void;
  fixtureUsers?: UserProfile[];
}) {
  const { confirm, notify } = useFeedback();
  const [users, setUsers] = useState<UserProfile[]>(() => (fixtureUsers ? fixtureUsers.filter((user) => !user.accessRemoved) : []));

  useEffect(() => {
    if (fixtureUsers) {
      setUsers(fixtureUsers.filter((user) => !user.accessRemoved));
      return;
    }
    const unsubscribe = onSnapshot(collection(db, 'users'), (snapshot) => {
      const list: UserProfile[] = [];
      snapshot.forEach((docSnap) => list.push(docSnap.data() as UserProfile));
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setUsers(list.filter(user => !user.accessRemoved));
    }, (err) => console.warn('Users listener failed:', err.message));
    return () => unsubscribe();
  }, [fixtureUsers]);

  const pending = users.filter((u) => u.role === 'organizer' && !u.approved);
  const approvedOrganizers = users.filter((u) => u.role === 'organizer' && u.approved);
  const admins = users.filter((u) => u.role === 'admin');
  const superAdmins = users.filter((u) => u.role === 'superadmin');

  const setApproved = async (user: UserProfile, approved: boolean) => {
    try {
      const access = (await getDoc(doc(db, 'userAccess', user.uid))).data() || { scope: 'owned-assigned', raceIds: [], status: 'active', overrides: {}, revision: 0 };
      await accessCommand('save', { ...access, role: 'organizer', approved, uid: user.uid, requestId: crypto.randomUUID() });
      notify({
        tone: 'success',
        title: approved ? 'Organizer approved' : 'Organizer approval revoked',
        message: approved ? `${user.displayName} can now run operational event tasks.` : `${user.displayName}'s operational organizer tools are paused.`,
      });
    } catch (err: any) {
      notify({
        tone: 'error',
        title: 'Could not update approval',
        message: err?.message || 'Please try again.',
      });
    }
  };

  const deleteAccount = async (user: UserProfile) => {
    if (user.uid === currentUserId) return;
    const confirmed = await confirm({
      title: `Remove ${user.displayName}'s account?`,
      message: 'This suspends app access and blocks this login from recreating an app account. You can restore it later from Access history.',
      confirmLabel: 'Remove access',
      cancelLabel: 'Keep account',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await removeAppAccount(user);
      notify({
        tone: 'success',
        title: 'Account removed',
        message: `${user.displayName} no longer has active app access.`,
      });
    } catch (err: any) {
      notify({
        tone: 'error',
        title: 'Could not remove account',
        message: err?.message || 'Please try again.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="sr-only">Organizers</h1>
      <div className="glass-panel p-3 sm:p-5">
        <h2 className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)] flex items-center gap-2 mb-3">
          <UserCog className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Pending Organizer Approvals
        </h2>
        {pending.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)]">No pending requests.</p>
        ) : (
          <div className="space-y-2">
            {pending.map((u) => (
              <div key={u.uid} className="glass-inset px-3 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{u.displayName}</p>
                  <p className="text-xs text-[var(--text-secondary)] truncate">{u.email}</p>
                </div>
                {(onManageAccess || canManageAccounts) && (
                  <div className="w-full sm:w-auto min-w-0 flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] sm:pt-0 sm:border-t-0 sm:shrink-0">
                    {onManageAccess && (
                      <button
                        type="button"
                        onClick={() => onManageAccess(u.uid)}
                        className="flex-1 sm:flex-initial min-h-11 text-xs font-semibold uppercase tracking-wider px-3 py-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-500/50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <Sliders className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Manage access</span>
                      </button>
                    )}
                    {canManageAccounts && (
                      <button
                        type="button"
                        onClick={() => void setApproved(u, true)}
                        className="flex-1 sm:flex-initial min-h-11 text-xs font-semibold uppercase tracking-wider px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
                      >
                        <CheckCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Approve</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="glass-panel p-3 sm:p-5">
        <h3 className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)] mb-3">Active Organizers</h3>
        {approvedOrganizers.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)]">No approved organizers yet.</p>
        ) : (
          <div className="space-y-2">
            {approvedOrganizers.map((u) => (
              <div key={u.uid} className="glass-inset px-3 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{u.displayName}</p>
                  <p className="text-xs text-[var(--text-secondary)] truncate">{u.email}</p>
                </div>
                {(onManageAccess || canManageAccounts) && (
                  <div className="w-full sm:w-auto min-w-0 flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] sm:pt-0 sm:border-t-0 sm:shrink-0">
                    {onManageAccess && (
                      <button
                        type="button"
                        onClick={() => onManageAccess(u.uid)}
                        className="flex-1 sm:flex-initial min-h-11 text-xs font-semibold uppercase tracking-wider px-3 py-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-500/50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <Sliders className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Manage access</span>
                      </button>
                    )}
                    {canManageAccounts && (
                      <>
                        <button
                          type="button"
                          onClick={() => void setApproved(u, false)}
                          className="flex-1 sm:flex-initial min-h-11 text-xs font-semibold uppercase tracking-wider px-3 py-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                        >
                          <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Revoke</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteAccount(u)}
                          aria-label={`Remove organizer account ${u.displayName}`}
                          className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--border-default)] sm:border-transparent bg-[var(--surface-card)] sm:bg-transparent text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 transition shrink-0"
                          title="Remove organizer account"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="glass-panel p-3 sm:p-5">
        <h3 className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)] flex items-center gap-2 mb-3">
          <ShieldCheck className="w-4 h-4 text-amber-700 dark:text-amber-300" aria-hidden="true" /> Admins
        </h3>
        <div className="space-y-2">
          {admins.length === 0 && <p className="text-xs text-[var(--text-secondary)]">No admins yet.</p>}
          {admins.map((u) => (
            <div key={u.uid} className="glass-inset px-3 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{u.displayName}</p>
                <p className="text-xs text-[var(--text-secondary)] truncate">{u.email}</p>
              </div>
              {onManageAccess && (
                <button
                  type="button"
                  onClick={() => onManageAccess(u.uid)}
                  className="w-full sm:w-auto min-h-11 text-xs font-semibold uppercase tracking-wider px-3 py-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-500/50 inline-flex items-center justify-center gap-1.5 sm:shrink-0 transition-colors"
                >
                  <Sliders className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Manage access</span>
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="glass-panel p-3 sm:p-5">
        <h3 className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)] flex items-center gap-2 mb-3">
          <ShieldCheck className="w-4 h-4 text-amber-700 dark:text-amber-300" aria-hidden="true" /> Super Admins
        </h3>
        <div className="space-y-2">
          {superAdmins.length === 0 && <p className="text-xs text-[var(--text-secondary)]">No super admins yet.</p>}
          {superAdmins.map((u) => (
            <div key={u.uid} className="glass-inset px-3 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{u.displayName}{u.uid === currentUserId ? ' (You)' : ''}</p>
                <p className="text-xs text-[var(--text-secondary)] truncate">{u.email}</p>
              </div>
              {onManageAccess && (
                <button
                  type="button"
                  onClick={() => onManageAccess(u.uid)}
                  className="w-full sm:w-auto min-h-11 text-xs font-semibold uppercase tracking-wider px-3 py-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-500/50 inline-flex items-center justify-center gap-1.5 sm:shrink-0 transition-colors"
                >
                  <Sliders className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Manage access</span>
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ========== RUNNERS DIRECTORY ==========

export function RunnersPanel({
  canManageAccounts,
  currentUserId,
  onManageAccess,
  fixtureUsers,
  fixtureRegistrationCounts,
}: {
  canManageAccounts: boolean;
  currentUserId: string;
  onManageAccess?: (uid: string) => void;
  fixtureUsers?: UserProfile[];
  fixtureRegistrationCounts?: Record<string, number>;
}) {
  const { confirm, notify } = useFeedback();
  const [users, setUsers] = useState<UserProfile[]>(() => (fixtureUsers ? fixtureUsers.filter((user) => !user.accessRemoved) : []));
  const [usersLoaded, setUsersLoaded] = useState(Boolean(fixtureUsers));
  const [registrationCounts, setRegistrationCounts] = useState<Record<string, number>>(() => fixtureRegistrationCounts || {});
  const [registrationsLoaded, setRegistrationsLoaded] = useState(Boolean(fixtureRegistrationCounts));
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (fixtureUsers) {
      setUsers(fixtureUsers.filter((user) => !user.accessRemoved));
      setUsersLoaded(true);
      return;
    }
    const unsubscribe = onSnapshot(collection(db, 'users'), (snapshot) => {
      const list: UserProfile[] = [];
      snapshot.forEach((docSnap) => list.push(docSnap.data() as UserProfile));
      setUsers(list.filter(user => !user.accessRemoved));
      setUsersLoaded(true);
    }, (err) => {
      console.warn('Users listener failed:', err.message);
      setUsersLoaded(true);
    });
    return () => unsubscribe();
  }, [fixtureUsers]);

  // Registration count per uid across every race - the real "who's actually
  // using the app" signal, not just who created an account.
  useEffect(() => {
    if (fixtureRegistrationCounts) {
      setRegistrationCounts(fixtureRegistrationCounts);
      setRegistrationsLoaded(true);
      return;
    }
    const unsubscribe = onSnapshot(collection(db, 'runners'), (snapshot) => {
      const counts: Record<string, number> = {};
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as RunnerProfile;
        counts[data.uid] = (counts[data.uid] || 0) + 1;
      });
      setRegistrationCounts(counts);
      setRegistrationsLoaded(true);
    }, (err) => {
      console.warn('Runner registrations listener failed:', err.message);
      setRegistrationsLoaded(true);
    });
    return () => unsubscribe();
  }, [fixtureRegistrationCounts]);

  const allRunners = useMemo(
    () => users.filter((u) => u.role === 'runner').sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [users]
  );

  const filteredRunners = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return allRunners;
    return allRunners.filter((u) =>
      u.displayName.toLowerCase().includes(term)
      || u.email.toLowerCase().includes(term)
      || (u.nickname || '').toLowerCase().includes(term)
    );
  }, [allRunners, search]);

  const activeRunnerCount = allRunners.filter((u) => registrationCounts[u.uid]).length;

  const deleteAccount = async (user: UserProfile) => {
    if (user.uid === currentUserId) return;
    const confirmed = await confirm({
      title: `Remove ${user.displayName}'s runner account?`,
      message: 'This suspends app access and blocks this login from recreating an app account. You can restore it later from Access history.',
      confirmLabel: 'Remove access',
      cancelLabel: 'Keep account',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await removeAppAccount(user);
      notify({
        tone: 'success',
        title: 'Runner removed',
        message: `${user.displayName}'s app access was removed.`,
      });
    } catch (err: any) {
      notify({
        tone: 'error',
        title: 'Could not remove runner',
        message: err?.message || 'Please try again.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="sr-only">Runners Directory</h1>
      <div className="grid grid-cols-2 gap-4">
        <div className="glass-panel p-5 text-center">
          <p className="text-3xl font-semibold font-display text-[var(--text-primary)]">
            <AnimatedMetricValue
              value={allRunners.length}
              loading={!usersLoaded}
              skeletonWidthClass="w-16"
              skeletonHeightClass="h-8"
            />
          </p>
          <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)] mt-1">Total Runner Accounts</p>
        </div>
        <div className="glass-panel p-5 text-center">
          <p className="text-3xl font-semibold font-display text-red-700 dark:text-red-400">
            <AnimatedMetricValue
              value={activeRunnerCount}
              loading={!usersLoaded || !registrationsLoaded}
              skeletonWidthClass="w-16"
              skeletonHeightClass="h-8"
            />
          </p>
          <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)] mt-1">Registered for a Race</p>
        </div>
      </div>

      <div className="glass-panel p-3 sm:p-5">
        <h2 className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)] flex items-center gap-2 mb-3">
          <Users className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> All Runners
        </h2>
        {allRunners.length > 0 && (
          <div className="relative mb-3">
            <label htmlFor="admin-runner-search" className="sr-only">
              Search runners by name or email
            </label>
            <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              id="admin-runner-search"
              type="search"
              placeholder="Search by name or email"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full min-h-11 glass-inset pl-9 pr-4 py-2 text-xs font-semibold tracking-wide text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50"
            />
          </div>
        )}

        {allRunners.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)]">No runner accounts yet.</p>
        ) : filteredRunners.length === 0 ? (
          <div className="space-y-2 py-2">
            <p className="text-xs text-[var(--text-secondary)]">No runners match "{search}".</p>
            <button
              type="button"
              onClick={() => setSearch('')}
              className="min-h-11 px-4 rounded-xl border border-[var(--border-control)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)]"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="space-y-2 max-h-[32rem] overflow-y-auto">
            {filteredRunners.map((u) => {
              const count = registrationCounts[u.uid] || 0;
              return (
                <div
                  key={u.uid}
                  className="glass-inset px-3 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-center gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-full overflow-hidden bg-[var(--surface-card)] border border-[var(--border-default)] flex items-center justify-center text-red-700 dark:text-red-400 font-semibold text-xs shrink-0">
                      {u.photoURL ? (
                        <img src={u.photoURL} alt="" width={36} height={36} className="w-full h-full object-cover" />
                      ) : (
                        (u.nickname || u.displayName || '?').charAt(0).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{u.nickname || u.displayName}</p>
                      <p className="text-xs text-[var(--text-secondary)] truncate">{u.email}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] sm:pt-0 sm:border-t-0 sm:contents">
                    <span
                      className={`text-xs font-semibold uppercase tracking-wide px-3 py-1 rounded-full shrink-0 tabular-nums whitespace-nowrap ${
                        count > 0
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25'
                          : 'bg-[var(--surface-card)] text-[var(--text-secondary)] border border-[var(--border-default)]'
                      }`}
                    >
                      {count > 0 ? `${count} race${count > 1 ? 's' : ''}` : 'No races yet'}
                    </span>
                    {(onManageAccess || canManageAccounts) && (
                      <div className="flex items-center gap-2 ml-auto sm:ml-0 shrink-0">
                        {onManageAccess && (
                          <button
                            type="button"
                            onClick={() => onManageAccess(u.uid)}
                            className="min-h-11 text-xs font-semibold uppercase tracking-wider px-3 py-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-500/50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                          >
                            <Sliders className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Manage access</span>
                          </button>
                        )}
                        {canManageAccounts && (
                          <button
                            type="button"
                            onClick={() => void deleteAccount(u)}
                            aria-label={`Remove runner account ${u.displayName}`}
                            className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--border-default)] sm:border-transparent bg-[var(--surface-card)] sm:bg-transparent text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 transition shrink-0"
                            title="Remove runner account"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
