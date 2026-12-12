import React, { useState, useEffect, useCallback, Suspense, lazy } from 'react';
import { onIdTokenChanged, User } from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { AnimatePresence, LazyMotion, LayoutGroup, MotionConfig, m } from 'motion/react';
import { auth, db, signOutUser } from './firebase';
import { warmSharedLiveResults } from './lib/liveResultsStore';
import { getSharedRacesSnapshot, warmSharedRaces } from './lib/racesStore';
import {
  isValidRaceDocId,
  resolveDeepLinkRegistrationRedirect,
  shouldHoldForPendingRedirect,
} from './lib/raceRegistration';
import { clearUserAccessCache, warmUserAccess } from './lib/userAccessStore';
import { clearSharedRaceDataCache } from './lib/raceDataStore';
import { runSessionCleanup } from './lib/sessionCleanup';
import ErrorBoundary from './components/ui/ErrorBoundary';
import CookieConsentBanner from './components/CookieConsentBanner';
import { LEGAL_CONFIG, LEGAL_DOCUMENTS, type LegalDocKey } from './lib/legalConfig';
import {
  canRenderOptimisticGuestLanding,
  guestScreenFromLocation,
  isClientNavigationClick,
  isImmediateGuestRoute,
  isPublicUtilityScreen,
  normalizedPathname,
  pathForGuestScreen,
  registrationRaceIdFromUrl,
  resolveNextProfileOnAuthTokenChange,
  resolveSignedInViewPriority,
  resolveStartupPreloadTarget,
  utilityViewFromPath,
  type GuestScreen,
  type SignedInUtilityView,
  type Theme,
} from './lib/appRouting';
import { exitAndroidApp, subscribeAndroidBackButton, syncAndroidSystemBars } from './lib/capacitorAndroid';
import { matchRouteLocation } from './lib/routes/routing';
import { WorkspaceHeaderProvider, useWorkspaceHeader } from './lib/workspaceHeader';
import { type Race, UserProfile } from './types';
import { Sun, Moon, LogIn, UserPlus, ArrowLeft, ChevronUp, Compass, Menu, Check } from 'lucide-react';
import { EMIL_EASE, KINETIC_SPRING, ViewLoadingSkeleton, type NavDirection } from './components/ui/MotionPrimitives';
import TopPulseLoadingBar from './components/ui/TopPulseLoadingBar';
import { useTrackLoadingTask } from './lib/loadingProgress';
import { PulseDivider, RedTribalPatternBackdrop } from './components/ui/KineticTelemetry';

const loadMotionFeatures = () => import('./lib/motionFeatures').then((mod) => mod.default);

// Lazy-load signed-in workspaces and authentication screens so public landing
// visitors do not download admin/operator consoles, QR scanners, or spreadsheet libraries.
const loadPublicRaceLanding = () => import('./components/PublicRaceLanding');
const loadAuthorizedSessionModules = () =>
  Promise.all([import('./lib/AccessProvider'), import('./components/AuthorizedWorkspace')]);
const preloadRunnerDashboard = () => import('./components/RunnerDashboard');
const preloadAdminDashboard = () => import('./components/AdminDashboard');
const preloadSocialsDashboard = () => import('./components/SocialsDashboard');

function readSignedInHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem('racepulse_signed_in_hint') === '1';
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined') {
  try {
    const preloadTarget = resolveStartupPreloadTarget({
      pathname: normalizedPathname(),
      guestScreen: guestScreenFromLocation(),
      hasSignedInHint: window.localStorage.getItem('racepulse_signed_in_hint') === '1',
      workspaceHint: window.localStorage.getItem('racepulse_workspace_hint'),
    });
    if (preloadTarget === 'landing') {
      void loadPublicRaceLanding().catch(() => {});
    } else if (preloadTarget) {
      void loadAuthorizedSessionModules().catch(() => {});
      if (preloadTarget === 'admin') {
        void preloadAdminDashboard().catch(() => {});
      } else if (preloadTarget === 'socials') {
        void preloadSocialsDashboard().catch(() => {});
      } else {
        void preloadRunnerDashboard().catch(() => {});
      }
    }
  } catch {
    // Ignore storage access errors during startup prefetch.
  }
}
const PublicRaceLanding = lazy(loadPublicRaceLanding);
const AuthGate = lazy(() => import('./components/AuthGate'));
const PublicLegalPage = lazy(() =>
  import('./components/PublicInfoPages').then((mod) => ({ default: mod.PublicLegalPage }))
);
const PublicNotFoundView = lazy(() =>
  import('./components/PublicInfoPages').then((mod) => ({ default: mod.PublicNotFoundView }))
);
const UnsubscribePage = lazy(() => import('./components/UnsubscribePage'));

const AuthorizedSession = lazy(async () => {
  const [{ AccessProvider }, { default: AuthorizedWorkspace }] = await loadAuthorizedSessionModules();
  return {
    default: function LazyAuthorizedSession({
      profile,
      raceId,
      onRaceHandled,
    }: {
      profile: UserProfile;
      raceId: string | null;
      onRaceHandled: () => void;
    }) {
      return (
        <AccessProvider key={profile.uid} profile={profile}>
          <AuthorizedWorkspace profile={profile} raceId={raceId} onRaceHandled={onRaceHandled} />
        </AccessProvider>
      );
    },
  };
});
const EmailVerificationScreen = lazy(() =>
  import('./components/AccountSecurity').then((mod) => ({ default: mod.EmailVerificationScreen }))
);
const RouteExplorerPage = lazy(() => import('./components/routes/RouteExplorerPage'));
const RouteExplorerAuthWrapper = lazy(async () => {
  const [{ AccessProvider }, { useAccess }, { default: RouteExplorer }] = await Promise.all([
    import('./lib/AccessProvider'),
    import('./lib/access'),
    import('./components/routes/RouteExplorerPage'),
  ]);
  return {
    default: function LazyAuthorizedRouteExplorer({
      profile,
      match,
      theme,
      onNavigateUrl,
      onBackHome,
    }: {
      profile: UserProfile;
      match: Exclude<ReturnType<typeof matchRouteLocation>, null>;
      theme: 'light' | 'dark';
      onNavigateUrl: (url: string) => void;
      onBackHome: () => void;
    }) {
      function InnerExplorer() {
        const { can } = useAccess();
        const canEditRoutes =
          can('routes.view') &&
          (can('routes.create') ||
            can('routes.edit') ||
            can('routes.publish') ||
            can('routes.assign') ||
            can('routes.archive'));
        return (
          <RouteExplorer
            match={match}
            theme={theme}
            canEditRoutes={canEditRoutes}
            onNavigateUrl={onNavigateUrl}
            onBackHome={onBackHome}
          />
        );
      }
      return (
        <AccessProvider key={profile.uid} profile={profile}>
          <InnerExplorer />
        </AccessProvider>
      );
    },
  };
});
const RouteStudioWrapper = lazy(async () => {
  const [{ AccessProvider }, { useAccess }, { default: RouteStudioPanel }] = await Promise.all([
    import('./lib/AccessProvider'),
    import('./lib/access'),
    import('./components/routes/RouteStudioPanel'),
  ]);
  return {
    default: function LazyRouteStudio({
      profile,
      theme,
      presetId,
      onNavigateUrl,
      onBackHome,
    }: {
      profile: UserProfile;
      theme: 'light' | 'dark';
      presetId?: string;
      onNavigateUrl: (url: string) => void;
      onBackHome: () => void;
    }) {
      function GuardedStudio() {
        const { can } = useAccess();
        if (
          !can('routes.view') ||
          (!can('routes.create') && !can('routes.edit') && !can('routes.publish') && !can('routes.assign') && !can('routes.archive'))
        ) {
          return (
            <main id="main-content" tabIndex={-1} className="mx-auto max-w-xl px-4 py-16 text-center space-y-4">
              <h1 className="text-2xl font-semibold text-[var(--text-primary)]">Route Studio access restricted</h1>
              <p className="text-sm text-[var(--text-secondary)]">Your account does not have Route Studio editing permission. View published courses in Route Explorer instead.</p>
              <button
                type="button"
                onClick={() => onNavigateUrl('/routes')}
                className="min-h-11 rounded-xl bg-red-700 px-4 text-xs font-semibold text-white hover:bg-red-600"
              >
                Open Route Explorer
              </button>
            </main>
          );
        }
        return (
          <main
            id="main-content"
            tabIndex={-1}
            className="w-full min-h-0 flex-1 flex flex-col lg:overflow-hidden focus:outline-none"
          >
            <RouteStudioPanel
              profile={profile}
              theme={theme}
              initialPresetId={presetId}
              onNavigateUrl={onNavigateUrl}
              onBackHome={onBackHome}
            />
          </main>
        );
      }
      return (
        <AccessProvider key={profile.uid} profile={profile}>
          <GuardedStudio />
        </AccessProvider>
      );
    },
  };
});

function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('racepulse_theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('racepulse_theme', theme);
    syncAndroidSystemBars(theme);
  }, [theme]);

  return { theme, toggleTheme: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) };
}

const LANDING_NAV_SECTIONS = [
  { id: 'podium-highlights', label: 'Highlights' },
  { id: 'upcoming-races', label: 'Upcoming' },
  { id: 'official-bibs', label: 'Official Bibs' },
  { id: 'age-stats', label: 'Age Stats' },
] as const;

function getE2eProfile(): UserProfile | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  try {
    const raw =
      window.sessionStorage.getItem('racepulse_e2e_profile') ||
      window.localStorage.getItem('racepulse_e2e_profile');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.uid && parsed?.role) return parsed as UserProfile;
    }
  } catch {
    // ignore
  }
  return null;
}

export default function App() {
  return (
    <WorkspaceHeaderProvider>
      <AppContent />
    </WorkspaceHeaderProvider>
  );
}

function AppContent() {
  const { theme, toggleTheme } = useTheme();
  const headerCtx = useWorkspaceHeader();
  const setLeftSlotEl = headerCtx?.setLeftSlotEl;
  const setRightSlotEl = headerCtx?.setRightSlotEl;
  const desktopLocked = Boolean(headerCtx?.desktopLocked);
  const splitViewportLocked = Boolean(headerCtx?.splitViewportLocked);
  useEffect(() => {
    if (desktopLocked || splitViewportLocked) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [desktopLocked, splitViewportLocked]);
  const [authUser, setAuthUser] = useState<User | null | undefined>(() => {
    const e2e = getE2eProfile();
    if (e2e) {
      return {
        uid: e2e.uid,
        email: e2e.email || 'admin@racepulse.ph',
        displayName: e2e.displayName || 'Patrick Josh Añedez',
        emailVerified: true,
      } as unknown as User;
    }
    return undefined;
  }); // undefined = still checking session
  const [profile, setProfile] = useState<UserProfile | null | undefined>(() => {
    const e2e = getE2eProfile();
    return e2e || undefined;
  });
  const [profileError, setProfileError] = useState(false);
  const [authError, setAuthError] = useState(false);
  const [emailVerified, setEmailVerified] = useState(() => Boolean(getE2eProfile()));
  const [guestScreen, setGuestScreen] = useState<GuestScreen>(() => guestScreenFromLocation());
  const [signedInUtilityView, setSignedInUtilityView] = useState<SignedInUtilityView>(() =>
    utilityViewFromPath(normalizedPathname())
  );
  const [navDirection, setNavDirection] = useState<NavDirection>('forward');
  const wasSignedInRef = React.useRef<boolean | null>(null);
  const authUidRef = React.useRef<string | null>(authUser?.uid ?? null);
  authUidRef.current = authUser?.uid ?? null;
  const emailVerifiedRef = React.useRef<boolean>(emailVerified);
  emailVerifiedRef.current = emailVerified;
  const [currentPathname, setCurrentPathname] = useState<string>(() => window.location.pathname);
  const [currentSearch, setCurrentSearch] = useState<string>(() => window.location.search);
  const routeMatch = React.useMemo(
    () => matchRouteLocation(currentPathname, currentSearch),
    [currentPathname, currentSearch],
  );
  const [activeRaceTitle, setActiveRaceTitle] = useState<string | null>(null);
  const [pendingRaceId, setPendingRaceId] = useState<string | null>(() => registrationRaceIdFromUrl());
  const [resolvedRedirectRaceId, setResolvedRedirectRaceId] = useState<string | null>(() => {
    const initialId = registrationRaceIdFromUrl();
    if (!initialId) return null;
    const cached = getSharedRacesSnapshot().races.find((race) => race.id === initialId);
    if (cached && !resolveDeepLinkRegistrationRedirect(cached)) return initialId;
    return null;
  });
  const [runnerSignupIntent, setRunnerSignupIntent] = useState(() => !!registrationRaceIdFromUrl());
  const activeUtilityForRedirect = Boolean(signedInUtilityView) || isPublicUtilityScreen(guestScreen);

  useEffect(() => {
    if (!pendingRaceId || activeUtilityForRedirect) return;
    if (!isValidRaceDocId(pendingRaceId)) {
      setResolvedRedirectRaceId(pendingRaceId);
      return;
    }
    const cached = getSharedRacesSnapshot().races.find((race) => race.id === pendingRaceId);
    if (cached) {
      const redirectUrl = resolveDeepLinkRegistrationRedirect(cached);
      if (redirectUrl) {
        window.location.replace(redirectUrl);
        return;
      }
      setResolvedRedirectRaceId(pendingRaceId);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const snap = await getDoc(doc(db, 'races', pendingRaceId));
        if (cancelled) return;
        if (snap.exists()) {
          const race = { ...(snap.data() as Race), id: snap.id };
          const redirectUrl = resolveDeepLinkRegistrationRedirect(race);
          if (redirectUrl) {
            window.location.replace(redirectUrl);
            return;
          }
        }
      } catch {
        // Keep standard RacePulsePH flow when offline or race lookup fails.
      }
      if (!cancelled) {
        setResolvedRedirectRaceId(pendingRaceId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeUtilityForRedirect, pendingRaceId]);
  const guestScreenRef = React.useRef<GuestScreen>(guestScreen);
  guestScreenRef.current = guestScreen;
  const pendingRaceIdRef = React.useRef<string | null>(pendingRaceId);
  pendingRaceIdRef.current = pendingRaceId;
  const runnerSignupIntentRef = React.useRef<boolean>(runnerSignupIntent);
  runnerSignupIntentRef.current = runnerSignupIntent;
  const legalReturnRef = React.useRef<{
    screen: 'landing' | 'login' | 'signup';
    raceId: string | null;
    lockRunner: boolean;
  } | null>(null);
  const [legalReturnOrigin, setLegalReturnOrigin] = useState<'landing' | 'login' | 'signup' | null>(null);
  const [activeLandingSection, setActiveLandingSection] = useState<string>('podium-highlights');
  const [landingNavTier, setLandingNavTier] = useState<'compact' | 'medium' | 'wide'>('compact');
  const [landingMenuOpen, setLandingMenuOpen] = useState(false);
  const headerRef = React.useRef<HTMLElement>(null);
  const headerInnerRef = React.useRef<HTMLDivElement>(null);
  const headerLeftRef = React.useRef<HTMLDivElement>(null);
  const headerRightRef = React.useRef<HTMLDivElement>(null);
  const sectionsPopoverRef = React.useRef<HTMLUListElement>(null);
  const supportsNativePopover = React.useMemo(
    () => typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover'),
    [],
  );

  const isLandingGuest = !authUser && guestScreen === 'landing' && !routeMatch;

  const closeLandingMenu = useCallback(() => {
    setLandingMenuOpen(false);
    const popEl = sectionsPopoverRef.current as (HTMLUListElement & { hidePopover?: () => void }) | null;
    if (supportsNativePopover && popEl && typeof popEl.hidePopover === 'function') {
      try {
        if (popEl.matches(':popover-open')) {
          popEl.hidePopover();
        }
      } catch {
        // Safe no-op when popover is already closed or removed in wide mode
      }
    }
  }, [supportsNativePopover]);

  React.useLayoutEffect(() => {
    const headerEl = headerRef.current;
    const innerEl = headerInnerRef.current;
    const leftEl = headerLeftRef.current;
    const rightEl = headerRightRef.current;
    const popEl = sectionsPopoverRef.current as (HTMLUListElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    }) | null;

    if (!isLandingGuest || !headerEl || !innerEl || !leftEl || !rightEl || !popEl) {
      if (headerEl) {
        headerEl.removeAttribute('data-nav-tier');
        headerEl.removeAttribute('data-nav-measuring');
      }
      return;
    }

    let rafId = 0;
    let lastWidth = -1;

    const measureTier = (force = false) => {
      const currentWidth = innerEl.clientWidth;
      if (!force && currentWidth === lastWidth && innerEl.scrollWidth <= currentWidth) return;
      lastWidth = currentWidth;

      const wasNativeOpen = supportsNativePopover && popEl.matches(':popover-open');
      headerEl.setAttribute('data-nav-measuring', 'true');

      if (supportsNativePopover) {
        if (wasNativeOpen && typeof popEl.hidePopover === 'function') {
          try {
            popEl.hidePopover();
          } catch {
            // Safe no-op
          }
        }
        popEl.removeAttribute('popover');
      }

      const style = window.getComputedStyle(innerEl);
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      const colGap = parseFloat(style.columnGap) || 8;
      const available = innerEl.clientWidth - padLeft - padRight;

      const fitsCurrentLayout = () => {
        const leftW = Math.max(leftEl.getBoundingClientRect().width, leftEl.scrollWidth);
        const rightW = Math.max(rightEl.getBoundingClientRect().width, rightEl.scrollWidth);
        const required = leftW + colGap + rightW;
        return required <= available - 1 && innerEl.scrollWidth <= innerEl.clientWidth;
      };

      headerEl.setAttribute('data-nav-tier', 'wide');
      let nextTier: 'compact' | 'medium' | 'wide' = 'compact';
      if (fitsCurrentLayout()) {
        nextTier = 'wide';
      } else {
        if (supportsNativePopover) {
          popEl.setAttribute('popover', 'auto');
        }
        headerEl.setAttribute('data-nav-tier', 'medium');
        nextTier = fitsCurrentLayout() ? 'medium' : 'compact';
      }

      headerEl.setAttribute('data-nav-tier', nextTier);
      if (nextTier === 'wide') {
        if (supportsNativePopover) popEl.removeAttribute('popover');
        setLandingMenuOpen(false);
      } else {
        if (supportsNativePopover) {
          popEl.setAttribute('popover', 'auto');
          if (wasNativeOpen && typeof popEl.showPopover === 'function') {
            try {
              popEl.showPopover();
            } catch {
              // Safe no-op
            }
          }
        }
      }

      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        headerEl.removeAttribute('data-nav-measuring');
      });

      setLandingNavTier((prev) => (prev === nextTier ? prev : nextTier));
    };

    measureTier(true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measureTier(false));
      ro.observe(innerEl);
    }
    const onResize = () => measureTier(true);
    window.addEventListener('resize', onResize, { passive: true });
    let cancelled = false;
    document.fonts?.ready?.then(() => {
      if (!cancelled) measureTier(true);
    });

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [isLandingGuest, supportsNativePopover]);

  useEffect(() => {
    const popEl = sectionsPopoverRef.current;
    if (!isLandingGuest || !popEl) return;

    if (supportsNativePopover) {
      const onToggle = (event: Event) => {
        const nextOpen = (event as Event & { newState?: string }).newState === 'open';
        setLandingMenuOpen(nextOpen);
      };
      popEl.addEventListener('toggle', onToggle);
      return () => popEl.removeEventListener('toggle', onToggle);
    }

    if (!landingMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLandingMenuOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !headerRef.current?.contains(target)) {
        setLandingMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [isLandingGuest, supportsNativePopover, landingMenuOpen]);

  useEffect(() => {
    if (authUser || guestScreen !== 'landing') return;
    const sectionIds = LANDING_NAV_SECTIONS.map((s) => s.id);

    const resolveFromViewport = () => {
      let current: string = sectionIds[0];
      for (const id of sectionIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= 180) {
          current = id;
        }
      }
      setActiveLandingSection(current);
    };

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const visible = entries.find((entry) => entry.isIntersecting);
          if (visible?.target?.id) {
            setActiveLandingSection(visible.target.id);
          }
        },
        { rootMargin: '-18% 0px -62% 0px', threshold: 0 },
      );
      for (const id of sectionIds) {
        const el = document.getElementById(id);
        if (el) observer.observe(el);
      }
    }

    const onScrollEnd = () => resolveFromViewport();
    window.addEventListener('scrollend', onScrollEnd, { passive: true });
    window.addEventListener('scroll', onScrollEnd, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener('scrollend', onScrollEnd);
      window.removeEventListener('scroll', onScrollEnd);
    };
  }, [authUser, guestScreen, activeRaceTitle]);

  const handleLandingSectionClick = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>, sectionId: string) => {
      window.dispatchEvent(new CustomEvent('racepulse:activate-landing-section', { detail: sectionId }));
      const targetEl = document.getElementById(sectionId);
      if (!targetEl) return;
      event.preventDefault();
      setActiveLandingSection(sectionId);
      closeLandingMenu();

      const reduceMotion =
        typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      targetEl.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      targetEl.focus({ preventScroll: true });
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${sectionId}`);
    },
    [closeLandingMenu],
  );

  const navigateGuest = useCallback(
    (
      next: Exclude<GuestScreen, 'not-found'>,
      options?: { raceId?: string | null; lockRunner?: boolean; preserveScroll?: boolean; direction?: NavDirection }
    ) => {
      if (isPublicUtilityScreen(next)) {
        const currentScreen = guestScreenRef.current;
        if (currentScreen === 'landing' || currentScreen === 'login' || currentScreen === 'signup') {
          legalReturnRef.current = {
            screen: currentScreen,
            raceId: pendingRaceIdRef.current,
            lockRunner: runnerSignupIntentRef.current,
          };
          setLegalReturnOrigin(currentScreen);
        }
      } else {
        legalReturnRef.current = null;
        setLegalReturnOrigin(null);
      }

      const targetPath = pathForGuestScreen(next);
      const url = new URL(window.location.href);
      url.pathname = targetPath;
      if (next !== 'landing') url.searchParams.delete('race');
      if (next !== 'signup' || !options?.raceId) url.searchParams.delete('register');
      if (options?.raceId && next === 'signup') url.searchParams.set('register', options.raceId);
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
        window.history.pushState({}, '', nextUrl);
      }
      setNavDirection(options?.direction ?? 'forward');
      setCurrentPathname(url.pathname);
      setCurrentSearch(url.search);
      setPendingRaceId(options?.raceId ?? null);
      setRunnerSignupIntent(Boolean(options?.lockRunner));
      if (next !== 'landing') setActiveRaceTitle(null);
      setGuestScreen(next);
      if (!options?.preserveScroll) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    []
  );

  const closeGuestUtility = useCallback(() => {
    const target = legalReturnRef.current;
    if (target) {
      navigateGuest(target.screen, {
        raceId: target.raceId,
        lockRunner: target.lockRunner,
        direction: 'back',
      });
      return;
    }
    navigateGuest('landing', { direction: 'back' });
  }, [navigateGuest]);

  const navigateUrl = useCallback((targetUrl: string) => {
    const resolved = new URL(targetUrl, window.location.origin);
    if (resolved.origin !== window.location.origin) return;
    const nextPath = resolved.pathname;
    const nextSearch = resolved.search;
    const full = `${nextPath}${nextSearch}${resolved.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== full) {
      window.history.pushState({}, '', full);
    }
    setNavDirection('forward');
    setCurrentPathname(nextPath);
    setCurrentSearch(nextSearch);
    setSignedInUtilityView(null);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const closeSignedInUtility = useCallback(() => {
    setSignedInUtilityView(null);
    const url = new URL(window.location.href);
    url.pathname = '/';
    const raceId = pendingRaceIdRef.current;
    url.search = raceId ? `?register=${encodeURIComponent(raceId)}` : '';
    const nextUrl = `${url.pathname}${url.search}`;
    window.history.pushState({}, '', nextUrl);
    setCurrentPathname(url.pathname);
    setCurrentSearch(url.search);
    setNavDirection('back');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const openUtilityView = useCallback(
    (next: Exclude<SignedInUtilityView, null>) => {
      if (!authUser) {
        navigateGuest(next);
        return;
      }
      const targetPath = pathForGuestScreen(next);
      const url = new URL(window.location.href);
      url.pathname = targetPath;
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
        window.history.pushState({}, '', nextUrl);
      }
      setNavDirection('forward');
      setCurrentPathname(url.pathname);
      setCurrentSearch(url.search);
      setSignedInUtilityView(next);
      window.scrollTo({ top: 0, behavior: 'auto' });
    },
    [authUser, navigateGuest]
  );

  useEffect(() => {
    const onOpenLegalEvent = (event: Event) => {
      const detail = (event as CustomEvent<LegalDocKey | 'unsubscribe'>).detail;
      if (detail) openUtilityView(detail);
    };
    window.addEventListener('racepulse:open-legal', onOpenLegalEvent);
    return () => window.removeEventListener('racepulse:open-legal', onOpenLegalEvent);
  }, [openUtilityView]);

  useEffect(() => {
    const onPopState = () => {
      setNavDirection('back');
      setCurrentPathname(window.location.pathname);
      setCurrentSearch(window.location.search);
      setSignedInUtilityView(utilityViewFromPath(normalizedPathname()));
      if (!authUser) {
        const regId = registrationRaceIdFromUrl();
        setPendingRaceId(regId);
        setRunnerSignupIntent(!!regId);
        setGuestScreen(guestScreenFromLocation());
      }
    };
    const onNavigateEvent = (event: Event) => {
      const target = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (target) navigateUrl(target);
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('racepulse:navigate', onNavigateEvent);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('racepulse:navigate', onNavigateEvent);
    };
  }, [authUser, navigateUrl]);

  // Route Android hardware back presses through active overlays/modals first,
  // then inner console tabs or guest history before exiting cleanly.
  useEffect(() => {
    return subscribeAndroidBackButton((canGoBack) => {
      if (authUser && signedInUtilityView) {
        closeSignedInUtility();
        return;
      }
      if (routeMatch) {
        setNavDirection('back');
        if (canGoBack && window.history.length > 1) {
          window.history.back();
        } else {
          navigateUrl('/');
        }
        return;
      }
      if (!authUser) {
        if (isPublicUtilityScreen(guestScreen)) {
          setNavDirection('back');
          closeGuestUtility();
          return;
        }
        if (guestScreen !== 'landing') {
          setNavDirection('back');
          if (canGoBack && window.history.length > 1) {
            window.history.back();
          } else {
            navigateGuest('landing', { direction: 'back' });
          }
          return;
        }
        exitAndroidApp();
        return;
      }

      const backEvent = new CustomEvent('racepulse:back', {
        cancelable: true,
        detail: { hardware: true },
      });
      window.dispatchEvent(backEvent);
      if (!backEvent.defaultPrevented) {
        exitAndroidApp();
      }
    });
  }, [authUser, closeGuestUtility, closeSignedInUtility, guestScreen, navigateGuest, navigateUrl, routeMatch, signedInUtilityView]);

  // Dashboard navigation lives in React state, so browser history is not a
  // safe back action. Each signed-in console listens for this event and goes
  // to its own home screen instead.
  const handleBack = () => {
    setNavDirection('back');
    if (authUser && signedInUtilityView) {
      closeSignedInUtility();
      return;
    }
    if (routeMatch) {
      navigateUrl('/');
      return;
    }
    if (!authUser) {
      if (isPublicUtilityScreen(guestScreen)) {
        closeGuestUtility();
        return;
      }
      navigateGuest('landing', { direction: 'back' });
      return;
    }
    window.dispatchEvent(new Event('racepulse:back'));
  };

  const [hasSignedInHint, setHasSignedInHint] = useState<boolean>(() => readSignedInHint());

  useEffect(() => {
    if (!routeMatch && guestScreen === 'landing') {
      warmSharedRaces();
      if (!hasSignedInHint) {
        warmSharedLiveResults();
      }
    }
    // Warm public catalog snapshots once at initial landing mount without re-running on route shifts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Watchdog: if onIdTokenChanged fails to settle within 12s, surface retry UI instead of trapping or dropping session.
    const initialAuthTimer = window.setTimeout(() => {
      setAuthError((prev) => (authUser === undefined ? true : prev));
    }, 12000);

    const unsubscribe = onIdTokenChanged(
      auth,
      (user) => {
        window.clearTimeout(initialAuthTimer);
        const prevUid = authUidRef.current;
        const prevEmailVerified = emailVerifiedRef.current;
        const nextUid = user?.uid ?? null;
        const nextEmailVerified = Boolean(user?.emailVerified);
        const authIdentityChanged = prevUid !== nextUid || prevEmailVerified !== nextEmailVerified;
        authUidRef.current = nextUid;
        emailVerifiedRef.current = nextEmailVerified;
        const wasSignedIn = wasSignedInRef.current;
        wasSignedInRef.current = Boolean(user);
        if (wasSignedIn === false && user) setNavDirection('forward');
        else if (wasSignedIn === true && !user) setNavDirection('back');
        setAuthError(false);
        if (authIdentityChanged || !user) {
          setProfileError(false);
        }
        setAuthUser(user);
        setEmailVerified(nextEmailVerified);
        if (user) {
          setHasSignedInHint(true);
          if (typeof window !== 'undefined') {
            try { window.localStorage.setItem('racepulse_signed_in_hint', '1'); } catch { /* ignore */ }
          }
          if (nextEmailVerified) {
            warmUserAccess(user.uid);
            warmSharedRaces();
            void loadAuthorizedSessionModules().catch(() => {});
          }
          setProfile((current) =>
            resolveNextProfileOnAuthTokenChange({
              previousUid: prevUid,
              previousEmailVerified: prevEmailVerified,
              nextUid: user.uid,
              nextEmailVerified,
              currentProfile: current,
            })
          );
          const p = normalizedPathname();
          if (p === '/login' || p === '/signin' || p === '/register' || p === '/signup') {
            const url = new URL(window.location.href);
            url.pathname = '/';
            window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
            setCurrentPathname('/');
          } else {
            const util = utilityViewFromPath(p);
            if (util) setSignedInUtilityView(util);
          }
        }
        if (!user) {
          const e2e = import.meta.env.DEV ? getE2eProfile() : null;
          if (e2e) {
            authUidRef.current = e2e.uid;
            emailVerifiedRef.current = true;
            setAuthUser({
              uid: e2e.uid,
              email: e2e.email || 'admin@racepulse.ph',
              displayName: e2e.displayName || 'Patrick Josh Añedez',
              emailVerified: true,
            } as unknown as User);
            setEmailVerified(true);
            setProfile(e2e);
            return;
          }
          setHasSignedInHint(false);
          if (typeof window !== 'undefined') {
            try {
              window.localStorage.removeItem('racepulse_signed_in_hint');
              window.localStorage.removeItem('racepulse_workspace_hint');
            } catch { /* ignore */ }
          }
          const registrationRaceId = registrationRaceIdFromUrl();
          clearUserAccessCache();
          clearSharedRaceDataCache();
          runSessionCleanup();
          setProfile(null);
          setGuestScreen(guestScreenFromLocation());
          setPendingRaceId(registrationRaceId);
          setRunnerSignupIntent(!!registrationRaceId);
        }
      },
      (err) => {
        window.clearTimeout(initialAuthTimer);
        console.warn('Session failed to load:', err.message);
        setAuthError(true);
      }
    );
    return () => {
      window.clearTimeout(initialAuthTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV || typeof window === 'undefined') return;
    try {
      const raw =
        window.sessionStorage.getItem('racepulse_e2e_profile') ||
        window.localStorage.getItem('racepulse_e2e_profile');
      if (raw && !authUser) {
        const parsed = JSON.parse(raw);
        if (parsed?.uid && parsed?.role) {
          setAuthUser({
            uid: parsed.uid,
            email: parsed.email || 'admin@racepulse.ph',
            displayName: parsed.displayName || 'Patrick Josh Añedez',
            emailVerified: true,
          } as unknown as User);
          setEmailVerified(true);
          setProfile(parsed as UserProfile);
        }
      }
    } catch {
      // ignore
    }
  }, [authUser]);

  useEffect(() => {
    if (!authUser) {
      setProfile(null);
      return;
    }
    if (import.meta.env.DEV && authUser.uid.startsWith('e2e-')) {
      return;
    }
    // Unverified accounts cannot have a Firestore profile yet.
    if (!emailVerified) {
      setProfile(null);
      setProfileError(false);
      return;
    }

    setProfile((current) => (current?.uid === authUser.uid ? current : undefined));
    setProfileError(false);

    let resolved = false;
    // Non-destructive watchdog: surface a retry screen on network stalls instead of mutating profile to null.
    const fallbackTimer = window.setTimeout(() => {
      if (!resolved) {
        setProfileError(true);
      }
    }, 12000);

    const unsubscribe = onSnapshot(
      doc(db, 'users', authUser.uid),
      (docSnap) => {
        resolved = true;
        window.clearTimeout(fallbackTimer);
        setProfileError(false);
        const nextProfile = docSnap.exists() ? (docSnap.data() as UserProfile) : null;
        if (nextProfile?.role === 'runner') {
          try { window.localStorage.setItem('racepulse_workspace_hint', 'runner'); } catch { /* ignore */ }
          void preloadRunnerDashboard().catch(() => {});
        } else if (
          nextProfile?.role === 'admin' ||
          nextProfile?.role === 'superadmin' ||
          nextProfile?.role === 'organizer'
        ) {
          try { window.localStorage.setItem('racepulse_workspace_hint', 'admin'); } catch { /* ignore */ }
          void preloadAdminDashboard().catch(() => {});
        }
        setProfile(nextProfile);
      },
      (err) => {
        resolved = true;
        window.clearTimeout(fallbackTimer);
        console.warn('User profile listener failed:', err.message);
        setProfileError(true);
      }
    );
    return () => {
      resolved = true;
      window.clearTimeout(fallbackTimer);
      unsubscribe();
    };
  }, [authUser?.uid, emailVerified]);

  const [cookiePreferencesNonce, setCookiePreferencesNonce] = useState(0);

  useEffect(() => {
    let title = 'RacePulsePH | Philippine Race Timing, Bib Lookup, and Finisher Results';
    let description =
      'Find verified Philippine road runs and trail races, look up runner bibs and checkpoint split times live, and download official finisher certificates.';

    const activeUtility = signedInUtilityView || (!authUser ? guestScreen : null);
    const legalDocMeta = activeUtility
      ? LEGAL_DOCUMENTS.find((entry) => entry.key === activeUtility)
      : undefined;

    if (routeMatch?.kind === 'route-studio') {
      title = 'Route Studio | RacePulsePH';
      description = 'Design, validate, annotate, and publish RacePulsePH race courses and checkpoints.';
    } else if (routeMatch) {
      title = 'Route Explorer | RacePulsePH';
      description = 'Explore official Philippine race course maps, elevation profiles, aid stations, and landmark photos.';
    } else if (legalDocMeta) {
      title = legalDocMeta.title;
      description = legalDocMeta.description;
    } else if (activeUtility === 'unsubscribe') {
      title = 'Email Preferences & Unsubscribe | RacePulsePH';
      description = 'Opt out of RacePulsePH promotional and announcement emails with one click without signing in.';
    } else if (authUser && profile) {
      title = 'Workspace | RacePulsePH';
    } else if (guestScreen === 'landing' && activeRaceTitle) {
      title = `${activeRaceTitle} | Live Timing and Results | RacePulsePH`;
      description = `Check live checkpoint splits, official finisher rankings, and downloadable certificates for ${activeRaceTitle} on RacePulsePH.`;
    } else if (guestScreen === 'login') {
      title = 'Sign In | RacePulsePH';
      description =
        'Sign in to your RacePulsePH runner or organizer account to manage entries, view QR bibs, and access live timing tools.';
    } else if (guestScreen === 'signup') {
      title = 'Create Account | RacePulsePH';
      description =
        'Create a RacePulsePH account to register for upcoming Philippine runs, claim wave bibs, and download verified finisher certificates.';
    } else if (guestScreen === 'not-found') {
      title = 'Page Not Found (404) | RacePulsePH';
      description = 'The requested RacePulsePH route does not exist. Return to the Philippine race directory or sign in.';
    }

    document.title = title;
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute('content', description);
  }, [authUser, profile, guestScreen, activeRaceTitle, signedInUtilityView]);

  const isImmediateGuest = isImmediateGuestRoute(guestScreen);
  const optimisticGuestLanding = canRenderOptimisticGuestLanding({
    guestScreen,
    hasSignedInHint,
    hasPendingRaceId: Boolean(pendingRaceId),
  });
  const holdingPendingRedirect = !activeUtilityForRedirect && shouldHoldForPendingRedirect(pendingRaceId, resolvedRedirectRaceId);
  const authPending = !authError && !isImmediateGuest && !optimisticGuestLanding && authUser === undefined;
  const profilePending = Boolean(!profileError && authUser && emailVerified && profile === undefined);
  useTrackLoadingTask(holdingPendingRedirect && !authError && !profileError, 'app:redirect', 'Checking event registration');
  useTrackLoadingTask(authPending, 'app:auth', 'Checking session');
  useTrackLoadingTask(profilePending, 'app:profile', 'Loading account profile');
  const stillLoading = authPending || profilePending || holdingPendingRedirect;

  const suspenseFallback = <ViewLoadingSkeleton label="Loading RacePulsePH view" />;
  const signedInPriority = resolveSignedInViewPriority({
    hasAuthUser: Boolean(authUser),
    emailVerified,
    hasProfile: Boolean(profile),
    signedInUtilityView,
  });

  let content: React.ReactNode;
  if (authError || (profileError && authUser)) {
    content = (
      <main id="main-content" tabIndex={-1} className="flex-grow flex flex-col items-center justify-center gap-4 px-4 py-20 text-center focus:outline-none">
        <p role="alert">{authError ? 'Could not check your session.' : 'Could not load your account.'} Please try again.</p>
        <button onClick={() => window.location.reload()} className="min-h-11 rounded-xl bg-red-700 hover:bg-red-600 px-5 py-3 font-semibold text-white">
          Try again
        </button>
        {authUser && (
          <button onClick={() => signOutUser()} className="min-h-11 px-4 text-sm text-[var(--text-secondary)]">
            Sign out
          </button>
        )}
      </main>
    );
  } else if (signedInPriority === 'utility' && signedInUtilityView) {
    content = (
      <main id="main-content" tabIndex={-1} className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 py-4 sm:py-6 flex-grow focus:outline-none">
        <Suspense fallback={suspenseFallback}>
          {signedInUtilityView === 'unsubscribe' ? (
            <UnsubscribePage onBack={closeSignedInUtility} />
          ) : (
            <PublicLegalPage
              doc={signedInUtilityView}
              onBack={closeSignedInUtility}
              onSwitchDoc={(nextDoc) => openUtilityView(nextDoc)}
              onOpenAuth={closeSignedInUtility}
              authActionLabel={profile ? 'Return to workspace' : 'Return to registration'}
              onOpenCookiePreferences={() => setCookiePreferencesNonce((n) => n + 1)}
              onOpenUnsubscribe={() => openUtilityView('unsubscribe')}
            />
          )}
        </Suspense>
      </main>
    );
  } else if (holdingPendingRedirect) {
    content = (
      <main id="main-content" tabIndex={-1} className="flex-grow focus:outline-none">
        {suspenseFallback}
      </main>
    );
  } else if (authUser && !emailVerified) {
    content = (
      <main id="main-content" tabIndex={-1} className="flex-grow flex flex-col focus:outline-none">
        <Suspense fallback={suspenseFallback}>
          <EmailVerificationScreen key={authUser.uid} user={authUser} onVerified={() => setEmailVerified(true)} />
        </Suspense>
      </main>
    );
  } else if (routeMatch && routeMatch.kind !== 'route-studio') {
    content = (
      <Suspense fallback={suspenseFallback}>
        {authUser && profile ? (
          <ErrorBoundary title="Route Explorer encountered an error">
            <RouteExplorerAuthWrapper
              profile={profile}
              match={routeMatch}
              theme={theme}
              onNavigateUrl={navigateUrl}
              onBackHome={() => navigateUrl('/')}
            />
          </ErrorBoundary>
        ) : (
          <ErrorBoundary title="Route Explorer encountered an error">
            <RouteExplorerPage
              match={routeMatch}
              theme={theme}
              canEditRoutes={false}
              onNavigateUrl={navigateUrl}
              onBackHome={() => navigateUrl('/')}
            />
          </ErrorBoundary>
        )}
      </Suspense>
    );
  } else if (stillLoading) {
    content = (
      <main id="main-content" tabIndex={-1} className="flex-grow focus:outline-none">
        {suspenseFallback}
      </main>
    );
  } else if (routeMatch && routeMatch.kind === 'route-studio') {
    if (authUser && profile) {
      content = (
        <ErrorBoundary title="Route Studio encountered an error">
          <Suspense fallback={suspenseFallback}>
            <RouteStudioWrapper
              profile={profile}
              theme={theme}
              presetId={routeMatch.presetId}
              onNavigateUrl={navigateUrl}
              onBackHome={() => navigateUrl('/')}
            />
          </Suspense>
        </ErrorBoundary>
      );
    } else {
      content = (
        <main id="main-content" tabIndex={-1} className="mx-auto flex-grow max-w-lg px-4 py-16 text-center space-y-4">
          <h1 className="text-2xl sm:text-3xl font-semibold text-[var(--text-primary)]">
            Sign in to open Route Studio
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Route Studio is reserved for authorized race organizers and RacePulsePH admins.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => navigateGuest('login')}
              className="min-h-11 rounded-xl bg-red-700 px-5 text-xs font-semibold text-white hover:bg-red-600"
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => navigateUrl('/routes')}
              className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--text-primary)]"
            >
              Browse public courses
            </button>
          </div>
        </main>
      );
    }
  } else if (!authUser || !profile) {
    if (authUser) {
      content = (
        <main id="main-content" tabIndex={-1} className="flex-grow flex flex-col focus:outline-none">
          <Suspense fallback={suspenseFallback}>
            <AuthGate
              authUser={authUser}
              onOpenLegal={(docView) => openUtilityView(docView)}
              signupRoleLocked={runnerSignupIntent}
            />
          </Suspense>
        </main>
      );
    } else if (guestScreen === 'landing') {
      content = (
        <Suspense fallback={suspenseFallback}>
          <PublicRaceLanding
            revealed
            onActiveRaceTitle={setActiveRaceTitle}
            onRegister={(raceId) => {
              navigateGuest('signup', { raceId: raceId || null, lockRunner: true });
            }}
          />
        </Suspense>
      );
    } else if (
      guestScreen === 'privacy' ||
      guestScreen === 'terms' ||
      guestScreen === 'refund' ||
      guestScreen === 'cookies'
    ) {
      content = (
        <main id="main-content" tabIndex={-1} className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 py-4 sm:py-6 flex-grow focus:outline-none">
          <Suspense fallback={suspenseFallback}>
            <PublicLegalPage
              doc={guestScreen}
              onBack={closeGuestUtility}
              onSwitchDoc={(nextDoc) => navigateGuest(nextDoc)}
              onOpenAuth={() => (legalReturnOrigin === 'signup' ? closeGuestUtility() : navigateGuest('login'))}
              authActionLabel={legalReturnOrigin === 'signup' ? 'Return to create account' : undefined}
              onOpenCookiePreferences={() => setCookiePreferencesNonce((n) => n + 1)}
              onOpenUnsubscribe={() => navigateGuest('unsubscribe')}
            />
          </Suspense>
        </main>
      );
    } else if (guestScreen === 'unsubscribe') {
      content = (
        <main id="main-content" tabIndex={-1} className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 py-4 sm:py-6 flex-grow focus:outline-none">
          <Suspense fallback={suspenseFallback}>
            <UnsubscribePage onBack={closeGuestUtility} />
          </Suspense>
        </main>
      );
    } else if (guestScreen === 'not-found') {
      content = (
        <main id="main-content" tabIndex={-1} className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 py-4 sm:py-6 flex-grow flex items-center justify-center focus:outline-none">
          <Suspense fallback={suspenseFallback}>
            <PublicNotFoundView
              pathname={currentPathname}
              onGoHome={() => navigateGuest('landing')}
              onGoLogin={() => navigateGuest('login')}
            />
          </Suspense>
        </main>
      );
    } else {
      content = (
        <main id="main-content" tabIndex={-1} className="flex-grow flex flex-col focus:outline-none">
          <Suspense fallback={suspenseFallback}>
            <AuthGate
              initialMode={guestScreen}
              onBackToRaces={() => navigateGuest('landing')}
              onModeChange={(nextMode) => navigateGuest(nextMode, { preserveScroll: true })}
              onOpenLegal={(docView) => navigateGuest(docView)}
              signupRoleLocked={runnerSignupIntent}
            />
          </Suspense>
        </main>
      );
    }
  } else {
    content = (
      <ErrorBoundary title="Workspace encountered an unexpected error">
        <Suspense fallback={<main id="main-content" tabIndex={-1} className="flex-grow focus:outline-none">{suspenseFallback}</main>}>
          <AuthorizedSession
            profile={profile}
            raceId={pendingRaceId}
            onRaceHandled={() => {
              setPendingRaceId(null);
              const url = new URL(window.location.href);
              url.searchParams.delete('register');
              window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
            }}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const showBackButton = (!authUser && guestScreen !== 'landing') || Boolean(signedInUtilityView) || Boolean(routeMatch);
  const isWorkspaceShell = Boolean(authUser && profile && !authError && !profileError && !signedInUtilityView && !routeMatch);
  const isRouteWorkspace =
    Boolean(routeMatch) &&
    !(routeMatch?.kind === 'route-studio' && (!authUser || !profile)) &&
    !authError &&
    !(profileError && authUser) &&
    !signedInUtilityView;
  const usesWorkspaceHeaderSlots = isWorkspaceShell || isRouteWorkspace;
  const viewKey =
    authUser && signedInUtilityView
      ? `utility-${signedInUtilityView}`
      : routeMatch
        ? `route-${routeMatch.kind}`
        : authUser
          ? !emailVerified
            ? 'verify-email'
            : profile
              ? 'workspace'
              : 'auth-setup'
          : guestScreen === 'login' || guestScreen === 'signup'
            ? 'auth-portal'
            : guestScreen;

  return (
    <LazyMotion features={loadMotionFeatures}>
      <MotionConfig reducedMotion="user">
        <div
          id="app_root"
          className={`min-h-svh min-h-dvh bg-[var(--surface-page)] text-[var(--text-primary)] flex flex-col ${!authUser && guestScreen === 'landing' ? 'public-entry-shell' : ''} ${
            desktopLocked && !signedInUtilityView ? 'lg:h-svh lg:h-dvh lg:overflow-hidden' : ''
          } ${
            splitViewportLocked && !signedInUtilityView ? 'h-svh h-dvh overflow-hidden' : ''
          }`}
        >
          <a href="#main-content" className="skip-link">
            Skip to main content
          </a>
          <TopPulseLoadingBar />

          {/* Global Navigation - persistent charcoal brand bar on desktop; flows naturally on phone & short landscape screens */}
          <header
            ref={headerRef}
            data-landing-nav={isLandingGuest ? 'true' : undefined}
            data-nav-tier={isLandingGuest ? landingNavTier : undefined}
            className={`relative z-40 brand-nav shrink-0 ${isRouteWorkspace ? 'sticky top-0' : ''}`}
          >
            <div
              ref={headerInnerRef}
              className={`${
                isRouteWorkspace
                  ? 'w-full pl-[max(0.75rem,var(--rp-safe-left))] pr-[max(0.75rem,var(--rp-safe-right))] sm:px-4 min-h-[48px] py-[2px] lg:h-[52px] lg:min-h-[52px] lg:py-1'
                  : isWorkspaceShell
                    ? 'w-full pl-[max(0.75rem,var(--rp-safe-left))] pr-[max(0.75rem,var(--rp-safe-right))] sm:px-4 xl:px-6 min-h-[48px] py-[2px] min-[600px]:min-h-[56px] min-[600px]:py-1 lg:min-h-[64px] lg:py-[8px]'
                    : 'w-full max-w-[1600px] mx-auto pl-[max(0.75rem,var(--rp-safe-left))] pr-[max(0.75rem,var(--rp-safe-right))] sm:pl-[max(1.5rem,var(--rp-safe-left))] sm:pr-[max(1.5rem,var(--rp-safe-right))] min-h-[64px] py-[8px]'
              } landing-header-row min-w-0 flex items-center justify-between gap-[8px] sm:gap-[12px]`}
            >
              <div
                ref={headerLeftRef}
                className={`flex items-center gap-[8px] ${usesWorkspaceHeaderSlots ? 'min-w-0 flex-1' : 'shrink-0'}`}
              >
                {showBackButton && (
                  <button
                    type="button"
                    onClick={handleBack}
                    title="Back"
                    aria-label="Go back"
                    className="w-[44px] h-[44px] shrink-0 rounded-xl border border-white/15 bg-white/10 flex items-center justify-center text-white/90 hover:text-red-400 hover:border-red-500/50 transition-colors duration-150 motion-safe:active:scale-95"
                  >
                    <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => (!authUser ? navigateGuest('landing') : handleBack())}
                  className={`flex items-center justify-center gap-[8px] min-w-[44px] shrink-0 min-h-[44px] rounded-xl p-[4px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
                    isLandingGuest
                      ? 'landing-brand-btn'
                      : 'min-[560px]:justify-start min-[560px]:px-[8px]'
                  }`}
                  aria-label="RacePulsePH home"
                >
                  <div className="w-[36px] h-[36px] rounded-[10px] border border-white/15 bg-transparent flex items-center justify-center p-[4px] transition-colors shrink-0">
                    <img
                      src="/assets/racepulse-mark-192.png"
                      alt="RacePulsePH"
                      width={28}
                      height={28}
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <span
                    className={`brand-wordmark min-w-0 truncate font-display font-semibold text-sm tracking-tight uppercase text-white ${
                      isLandingGuest ? 'inline' : 'hidden min-[560px]:inline'
                    }`}
                  >
                    RacePulse<span className="text-red-500">PH</span>
                  </span>
                </button>

                {/* Workspace context slot (renders on desktop and mobile when portal provided) */}
                {usesWorkspaceHeaderSlots && (
                  <div
                    ref={setLeftSlotEl}
                    id="workspace_header_left_slot"
                    className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden"
                  />
                )}
              </div>

              <div
                ref={headerRightRef}
                className={`flex items-center justify-end gap-[8px] ${
                  usesWorkspaceHeaderSlots ? 'min-w-0 shrink-0' : isLandingGuest ? 'shrink-0' : 'shrink-0 max-w-full'
                }`}
              >
                {usesWorkspaceHeaderSlots && (
                  <div
                    ref={setRightSlotEl}
                    id="workspace_header_right_slot"
                    className="flex items-center gap-1 lg:gap-[8px] min-w-0 overflow-x-auto racepulse-horizontal-scroll"
                  />
                )}
                {isLandingGuest && (
                  <nav aria-label="Primary" className="landing-primary-nav flex items-center gap-[8px]">
                    <button
                      type="button"
                      popoverTarget={supportsNativePopover ? 'landing-sections-popover' : undefined}
                      popoverTargetAction={supportsNativePopover ? 'toggle' : undefined}
                      aria-controls="landing-sections-popover"
                      aria-expanded={landingMenuOpen}
                      onClick={!supportsNativePopover ? () => setLandingMenuOpen((open) => !open) : undefined}
                      className="landing-menu-trigger min-h-[44px] px-[12px] rounded-xl border border-white/15 bg-white/10 text-xs font-semibold text-white hover:border-red-500/50 hover:text-red-400 transition-colors duration-150 inline-flex items-center justify-center gap-[6px] motion-safe:active:scale-[0.98] whitespace-nowrap shrink-0"
                    >
                      <span className="landing-trigger-compact inline-flex items-center gap-[6px]">
                        <Menu className="w-4 h-4 shrink-0 text-red-400" aria-hidden="true" />
                        <span>Menu</span>
                      </span>
                      <span className="landing-trigger-medium inline-flex items-center gap-[6px]">
                        <Compass className="w-4 h-4 shrink-0 text-red-400" aria-hidden="true" />
                        <span>Sections</span>
                      </span>
                    </button>

                    <LayoutGroup id="landing-navbar-pills">
                      <ul
                        id="landing-sections-popover"
                        ref={sectionsPopoverRef}
                        className={`landing-sections-popover ${!supportsNativePopover && landingMenuOpen ? 'is-fallback-open' : ''}`}
                      >
                        <li className="landing-menu-header px-3 py-1.5 text-xs font-semibold text-zinc-300" role="presentation">
                          Explore page sections
                        </li>
                        {LANDING_NAV_SECTIONS.map((section) => {
                          const isActive = activeLandingSection === section.id;
                          return (
                            <li key={section.id}>
                              <a
                                href={`#${section.id}`}
                                onClick={(event) => handleLandingSectionClick(event, section.id)}
                                aria-current={isActive ? 'location' : undefined}
                                className={`landing-nav-link ${isActive ? 'target-current' : ''}`}
                              >
                                {isActive && landingNavTier === 'wide' && (
                                  <m.span
                                    layoutId="landing-navbar-active-pill"
                                    transition={KINETIC_SPRING}
                                    aria-hidden="true"
                                    className="landing-nav-pill pointer-events-none absolute inset-0 rounded-xl bg-red-700 border border-red-500/40"
                                  />
                                )}
                                <span className="relative z-10">{section.label}</span>
                                {isActive && (
                                  <Check className="landing-nav-check relative z-10 w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                )}
                              </a>
                            </li>
                          );
                        })}
                        <li>
                          <a
                            href="/routes"
                            onClick={(event) => {
                              event.preventDefault();
                              closeLandingMenu();
                              navigateUrl('/routes');
                            }}
                            className="landing-nav-link"
                          >
                            <span className="relative z-10">Routes</span>
                          </a>
                        </li>
                        <li className="landing-menu-register-item mt-1.5 pt-2 border-t border-white/10">
                          <a
                            href="/register"
                            onMouseEnter={() => {
                              void import('./components/AuthGate');
                            }}
                            onFocus={() => {
                              void import('./components/AuthGate');
                            }}
                            onClick={(event) => {
                              event.preventDefault();
                              closeLandingMenu();
                              navigateGuest('signup');
                            }}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold border border-red-500/25 flex items-center justify-center gap-2 transition-colors"
                          >
                            <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>Register</span>
                          </a>
                        </li>
                      </ul>
                    </LayoutGroup>

                    <button
                      type="button"
                      onMouseEnter={() => {
                        void import('./components/AuthGate');
                      }}
                      onFocus={() => {
                        void import('./components/AuthGate');
                      }}
                      onClick={() => navigateGuest('login')}
                      className="header-login-btn min-h-[44px] px-[12px] sm:px-[16px] rounded-xl border border-white/15 bg-white/10 text-xs font-semibold text-white hover:border-red-500/50 hover:text-red-400 transition-colors duration-150 inline-flex items-center justify-center gap-[6px] sm:gap-[8px] motion-safe:active:scale-[0.98] whitespace-nowrap shrink-0"
                    >
                      <LogIn className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Log in</span>
                    </button>
                    <button
                      type="button"
                      onMouseEnter={() => {
                        void import('./components/AuthGate');
                      }}
                      onFocus={() => {
                        void import('./components/AuthGate');
                      }}
                      onClick={() => navigateGuest('signup')}
                      className="header-register-btn min-h-[44px] px-[12px] sm:px-[16px] rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold border border-red-500/40 transition-colors duration-150 inline-flex items-center justify-center gap-[6px] sm:gap-[8px] motion-safe:active:scale-[0.98] whitespace-nowrap shrink-0"
                    >
                      <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Register</span>
                    </button>
                  </nav>
                )}
                <button
                  type="button"
                  onClick={toggleTheme}
                  title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  className="header-theme-btn w-[44px] h-[44px] shrink-0 rounded-xl border border-white/15 bg-white/10 text-white/90 hover:text-red-400 hover:border-red-500/50 transition-colors duration-150 flex items-center justify-center motion-safe:active:scale-95 overflow-hidden"
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {theme === 'dark' ? (
                      <m.span
                        key="sun"
                        initial={{ opacity: 0, rotate: -35, scale: 0.8 }}
                        animate={{ opacity: 1, rotate: 0, scale: 1 }}
                        exit={{ opacity: 0, rotate: 35, scale: 0.8 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        className="flex items-center justify-center"
                      >
                        <Sun className="w-5 h-5" aria-hidden="true" />
                      </m.span>
                    ) : (
                      <m.span
                        key="moon"
                        initial={{ opacity: 0, rotate: 35, scale: 0.8 }}
                        animate={{ opacity: 1, rotate: 0, scale: 1 }}
                        exit={{ opacity: 0, rotate: -35, scale: 0.8 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        className="flex items-center justify-center"
                      >
                        <Moon className="w-5 h-5" aria-hidden="true" />
                      </m.span>
                    )}
                  </AnimatePresence>
                </button>
              </div>
            </div>
            {isLandingGuest && (
              <PulseDivider surface="nav" className="absolute inset-x-0 bottom-[-1px] z-10" />
            )}
          </header>

          <CookieConsentBanner
            preferencesRequestNonce={cookiePreferencesNonce}
            floating={desktopLocked || splitViewportLocked}
            onOpenCookiePolicy={() => openUtilityView('cookies')}
          />

          <div className={`relative flex-grow flex flex-col overflow-x-clip ${desktopLocked && !signedInUtilityView ? 'lg:min-h-0 lg:overflow-hidden' : ''} ${splitViewportLocked && !signedInUtilityView ? 'min-h-0 overflow-hidden' : ''}`}>
            {isLandingGuest && <RedTribalPatternBackdrop variant="landing" />}
            <m.div
              key={viewKey}
              initial={{ opacity: 0, x: navDirection === 'forward' ? 14 : -14 }}
              animate={{
                opacity: 1,
                x: 0,
                transitionEnd: { transform: 'none' },
              }}
              transition={{ duration: 0.16, ease: EMIL_EASE }}
              className={`relative ${isLandingGuest ? 'z-10' : ''} w-full flex-grow flex flex-col ${desktopLocked && !signedInUtilityView ? 'lg:min-h-0 lg:overflow-hidden' : ''} ${splitViewportLocked && !signedInUtilityView ? 'min-h-0 overflow-hidden' : ''}`}
            >
              {content}
            </m.div>
          </div>

          {/* Global Footer: verifiable business identity, 4 required legal routes, consent controls, and email unsubscribe */}
          <footer className={`border-t border-[var(--border-default)] bg-[var(--surface-card)] mt-auto text-xs text-[var(--text-secondary)] ${isWorkspaceShell ? 'pb-[calc(7.5rem+var(--rp-safe-bottom))] min-[600px]:pb-6 lg:pb-0' : 'pb-[calc(1rem+var(--rp-safe-bottom))] md:pb-[var(--rp-safe-bottom)]'} ${desktopLocked && !signedInUtilityView ? 'lg:hidden' : ''} ${splitViewportLocked && !signedInUtilityView ? 'hidden' : ''}`}>
            <div className={`${isWorkspaceShell ? 'w-full pl-[max(1rem,var(--rp-safe-left))] pr-[max(1rem,var(--rp-safe-right))] sm:pl-[max(1.5rem,var(--rp-safe-left))] sm:pr-[max(1.5rem,var(--rp-safe-right))]' : 'w-full max-w-[1600px] mx-auto pl-[max(1rem,var(--rp-safe-left))] pr-[max(1rem,var(--rp-safe-right))] sm:pl-[max(1.5rem,var(--rp-safe-left))] sm:pr-[max(1.5rem,var(--rp-safe-right))]'} py-4 space-y-3`}>
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1 text-center lg:text-left">
                  <p className="text-[var(--text-primary)] font-semibold">
                    &copy; {new Date().getFullYear()} {LEGAL_CONFIG.companyName}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    {LEGAL_CONFIG.businessAddress} &bull; {LEGAL_CONFIG.jurisdiction} &bull; Happy running ka Racepulse!
                  </p>
                </div>

                <nav aria-label="Legal and compliance links" className="flex flex-wrap items-center justify-center lg:justify-end gap-x-4 gap-y-2">
                  <a
                    href="/privacy-policy"
                    onClick={(e) => {
                      if (!isClientNavigationClick(e)) return;
                      e.preventDefault();
                      openUtilityView('privacy');
                    }}
                    className="min-h-11 px-2 inline-flex items-center font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition-colors"
                  >
                    Privacy Policy
                  </a>
                  <a
                    href="/terms-of-service"
                    onClick={(e) => {
                      if (!isClientNavigationClick(e)) return;
                      e.preventDefault();
                      openUtilityView('terms');
                    }}
                    className="min-h-11 px-2 inline-flex items-center font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition-colors"
                  >
                    Terms of Service
                  </a>
                  <a
                    href="/refund-policy"
                    onClick={(e) => {
                      if (!isClientNavigationClick(e)) return;
                      e.preventDefault();
                      openUtilityView('refund');
                    }}
                    className="min-h-11 px-2 inline-flex items-center font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition-colors"
                  >
                    Refund Policy
                  </a>
                  <a
                    href="/cookie-policy"
                    onClick={(e) => {
                      if (!isClientNavigationClick(e)) return;
                      e.preventDefault();
                      openUtilityView('cookies');
                    }}
                    className="min-h-11 px-2 inline-flex items-center font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition-colors"
                  >
                    Cookie Policy
                  </a>
                  <button
                    type="button"
                    onClick={() => setCookiePreferencesNonce((n) => n + 1)}
                    className="min-h-11 px-2 font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition-colors"
                  >
                    Cookie Preferences
                  </button>
                  <a
                    href="/unsubscribe"
                    onClick={(e) => {
                      if (!isClientNavigationClick(e)) return;
                      e.preventDefault();
                      openUtilityView('unsubscribe');
                    }}
                    className="min-h-11 px-2 inline-flex items-center font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition-colors"
                  >
                    Unsubscribe
                  </a>
                  <a
                    href={`mailto:${LEGAL_CONFIG.supportEmail}`}
                    className="min-h-11 px-2 inline-flex items-center font-mono break-all text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition-colors"
                  >
                    {LEGAL_CONFIG.supportEmail}
                  </a>
                    <button
                      type="button"
                      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                      className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 hover:text-red-700 dark:hover:text-red-400 transition-colors flex items-center gap-2"
                    >
                      <span>Back to top</span>
                      <ChevronUp className="w-4 h-4" aria-hidden="true" />
                    </button>
                </nav>
              </div>
            </div>
          </footer>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
