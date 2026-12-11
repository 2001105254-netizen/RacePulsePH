import type { LegalDocKey } from './legalConfig';
import { isValidRaceDocId } from './raceRegistration';
import { matchRouteLocation } from './routes/routing';

export type Theme = 'light' | 'dark';
export type GuestScreen = 'landing' | 'login' | 'signup' | LegalDocKey | 'unsubscribe' | 'not-found';
export type SignedInUtilityView = LegalDocKey | 'unsubscribe' | null;

export function normalizedPathname(pathname = typeof window !== 'undefined' ? window.location.pathname : '/'): string {
  const raw = pathname.toLowerCase();
  if (raw.length > 1 && raw.endsWith('/')) return raw.slice(0, -1);
  return raw || '/';
}

/**
 * Event registration QR codes use ?register={raceId}. Keep this intentionally
 * small and local: race IDs are public identifiers, and the actual race is
 * still loaded/validated from Firestore before a runner can submit.
 */
export function registrationRaceIdFromUrl(search = typeof window !== 'undefined' ? window.location.search : ''): string | null {
  const raceId = new URLSearchParams(search).get('register')?.trim();
  return isValidRaceDocId(raceId) ? raceId : null;
}

export function utilityViewFromPath(path: string): SignedInUtilityView {
  if (path === '/privacy' || path === '/privacy-policy') return 'privacy';
  if (path === '/terms' || path === '/terms-of-service' || path === '/terms-of-use') return 'terms';
  if (path === '/refund-policy' || path === '/refund') return 'refund';
  if (path === '/cookie-policy' || path === '/cookies') return 'cookies';
  if (path === '/unsubscribe') return 'unsubscribe';
  return null;
}

export type SignedInViewPriority = 'utility' | 'verify-email' | 'complete-profile' | 'workspace' | 'guest';

export interface ClientNavigationClickEvent {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function isPublicUtilityScreen(screen: GuestScreen): screen is Exclude<SignedInUtilityView, null> {
  return (
    screen === 'privacy' ||
    screen === 'terms' ||
    screen === 'refund' ||
    screen === 'cookies' ||
    screen === 'unsubscribe'
  );
}

export function isImmediateGuestRoute(screen: GuestScreen): boolean {
  return screen === 'login' || screen === 'signup' || isPublicUtilityScreen(screen);
}

export type StartupWorkspaceHint = 'runner' | 'admin' | 'socials';
export type StartupPreloadTarget = 'landing' | StartupWorkspaceHint | null;

/**
 * Allows signed-out visitors on `/` to paint the public landing page immediately
 * without blocking behind Firebase Auth hydration, while keeping signed-in sessions
 * and `?register=` redirect links gated to prevent UI flash.
 */
export function canRenderOptimisticGuestLanding(params: {
  guestScreen: GuestScreen;
  hasSignedInHint: boolean;
  hasPendingRaceId: boolean;
}): boolean {
  return (
    params.guestScreen === 'landing' &&
    !params.hasSignedInHint &&
    !params.hasPendingRaceId
  );
}

/**
 * Predicts the first lazy chunk to speculatively preload at module boot so
 * both guest landing and returning signed-in workspaces collapse serial waterfalls.
 */
export function resolveStartupPreloadTarget(params: {
  pathname: string;
  guestScreen: GuestScreen;
  hasSignedInHint: boolean;
  workspaceHint: string | null | undefined;
}): StartupPreloadTarget {
  const path = normalizedPathname(params.pathname);
  if (path !== '/' && path !== '/index.html') return null;
  if (!params.hasSignedInHint) {
    return params.guestScreen === 'landing' ? 'landing' : null;
  }
  if (params.workspaceHint === 'admin') return 'admin';
  if (params.workspaceHint === 'socials') return 'socials';
  return 'runner';
}

export interface NetworkConnectionHint {
  saveData?: boolean;
  effectiveType?: string;
}

/**
 * Skips speculative off-critical-path background prefetching when the user enables
 * Save-Data or is on a severely constrained 2G link.
 */
export function shouldSkipBackgroundPrefetch(connection?: NetworkConnectionHint | null): boolean {
  if (!connection) return false;
  if (connection.saveData === true) return true;
  const eff = String(connection.effectiveType || '').toLowerCase();
  return eff === 'slow-2g' || eff === '2g';
}

export function resolveSignedInViewPriority(params: {
  hasAuthUser: boolean;
  emailVerified: boolean;
  hasProfile: boolean;
  signedInUtilityView: SignedInUtilityView;
}): SignedInViewPriority {
  if (!params.hasAuthUser) return 'guest';
  if (params.signedInUtilityView !== null) return 'utility';
  if (!params.emailVerified) return 'verify-email';
  if (!params.hasProfile) return 'complete-profile';
  return 'workspace';
}

export function isClientNavigationClick(event: ClientNavigationClickEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function guestScreenFromLocation(
  pathname = typeof window !== 'undefined' ? window.location.pathname : '/',
  search = typeof window !== 'undefined' ? window.location.search : '',
): GuestScreen {
  const path = normalizedPathname(pathname);
  const utility = utilityViewFromPath(path);
  if (utility) return utility;
  if (registrationRaceIdFromUrl(search)) return 'signup';
  if (matchRouteLocation(pathname, search)) return 'landing';
  if (path === '/' || path === '/index.html') return 'landing';
  if (path === '/login' || path === '/signin') return 'login';
  if (path === '/register' || path === '/signup') return 'signup';
  return 'not-found';
}

export function pathForGuestScreen(screen: GuestScreen): string {
  switch (screen) {
    case 'login':
      return '/login';
    case 'signup':
      return '/register';
    case 'privacy':
      return '/privacy-policy';
    case 'terms':
      return '/terms-of-service';
    case 'refund':
      return '/refund-policy';
    case 'cookies':
      return '/cookie-policy';
    case 'unsubscribe':
      return '/unsubscribe';
    default:
      return '/';
  }
}

/**
 * Preserves an already-settled profile (including `null` while completing signup)
 * across same-user ID token refreshes so `onIdTokenChanged` does not re-lock the UI
 * behind a loading skeleton.
 */
export function resolveNextProfileOnAuthTokenChange<T extends { uid: string }>(params: {
  previousUid: string | null;
  previousEmailVerified: boolean;
  nextUid: string | null;
  nextEmailVerified: boolean;
  currentProfile: T | null | undefined;
}): T | null | undefined {
  if (!params.nextUid || !params.nextEmailVerified) return null;
  if (params.previousUid !== params.nextUid || !params.previousEmailVerified) {
    return params.currentProfile?.uid === params.nextUid ? params.currentProfile : undefined;
  }
  return params.currentProfile;
}
