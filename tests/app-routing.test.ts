import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as appRouting from '../src/lib/appRouting.ts';

test('utility routes win over ?register query param on guest screen resolution', () => {
  const cases: Array<[string, string]> = [
    ['/cookie-policy', 'cookies'],
    ['/cookies', 'cookies'],
    ['/privacy-policy', 'privacy'],
    ['/terms-of-service', 'terms'],
    ['/refund-policy', 'refund'],
    ['/unsubscribe', 'unsubscribe'],
  ];

  for (const [pathname, expected] of cases) {
    assert.equal(
      appRouting.guestScreenFromLocation(pathname, '?register=race-1'),
      expected,
      `Expected ${pathname}?register=race-1 to resolve to ${expected}`,
    );
  }
});

test('?register query param opens signup from root and /register routes', () => {
  assert.equal(appRouting.guestScreenFromLocation('/register', '?register=race-1'), 'signup');
  assert.equal(appRouting.guestScreenFromLocation('/', '?register=race-1'), 'signup');
});

test('isPublicUtilityScreen identifies legal and unsubscribe screens only', () => {
  const isUtility = (appRouting as Record<string, any>).isPublicUtilityScreen;
  assert.equal(typeof isUtility, 'function', 'isPublicUtilityScreen must be exported');

  for (const screen of ['privacy', 'terms', 'refund', 'cookies', 'unsubscribe']) {
    assert.equal(isUtility(screen), true, `Expected ${screen} to be a utility screen`);
  }
  for (const screen of ['landing', 'login', 'signup', 'not-found']) {
    assert.equal(isUtility(screen), false, `Expected ${screen} not to be a utility screen`);
  }
});

test('isImmediateGuestRoute bypasses session loading block for auth and utility routes', () => {
  const isImmediate = (appRouting as Record<string, any>).isImmediateGuestRoute;
  assert.equal(typeof isImmediate, 'function', 'isImmediateGuestRoute must be exported');

  for (const screen of ['login', 'signup', 'privacy', 'terms', 'refund', 'cookies', 'unsubscribe']) {
    assert.equal(isImmediate(screen), true, `Expected ${screen} to render immediately without waiting on session`);
  }
  for (const screen of ['landing', 'not-found']) {
    assert.equal(isImmediate(screen), false, `Expected ${screen} not to be an immediate guest route`);
  }
});

test('resolveSignedInViewPriority prioritizes utility views even during verification or profile setup', () => {
  const resolvePriority = (appRouting as Record<string, any>).resolveSignedInViewPriority;
  assert.equal(typeof resolvePriority, 'function', 'resolveSignedInViewPriority must be exported');

  assert.equal(
    resolvePriority({ hasAuthUser: true, emailVerified: false, hasProfile: false, signedInUtilityView: 'cookies' }),
    'utility',
  );
  assert.equal(
    resolvePriority({ hasAuthUser: true, emailVerified: true, hasProfile: false, signedInUtilityView: 'privacy' }),
    'utility',
  );
  assert.equal(
    resolvePriority({ hasAuthUser: true, emailVerified: true, hasProfile: true, signedInUtilityView: 'terms' }),
    'utility',
  );
  assert.equal(
    resolvePriority({ hasAuthUser: true, emailVerified: false, hasProfile: false, signedInUtilityView: null }),
    'verify-email',
  );
  assert.equal(
    resolvePriority({ hasAuthUser: true, emailVerified: true, hasProfile: false, signedInUtilityView: null }),
    'complete-profile',
  );
  assert.equal(
    resolvePriority({ hasAuthUser: true, emailVerified: true, hasProfile: true, signedInUtilityView: null }),
    'workspace',
  );
  assert.equal(
    resolvePriority({ hasAuthUser: false, emailVerified: false, hasProfile: false, signedInUtilityView: 'cookies' }),
    'guest',
  );
});

test('isClientNavigationClick only intercepts unmodified primary clicks', () => {
  const isClientClick = (appRouting as Record<string, any>).isClientNavigationClick;
  assert.equal(typeof isClientClick, 'function', 'isClientNavigationClick must be exported');

  assert.equal(
    isClientClick({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }),
    true,
  );
  assert.equal(
    isClientClick({ defaultPrevented: true, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }),
    false,
  );
  assert.equal(
    isClientClick({ defaultPrevented: false, button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }),
    false,
  );
  assert.equal(
    isClientClick({ defaultPrevented: false, button: 0, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }),
    false,
  );
  assert.equal(
    isClientClick({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }),
    false,
  );
  assert.equal(
    isClientClick({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: true, altKey: false }),
    false,
  );
  assert.equal(
    isClientClick({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }),
    false,
  );
});

test('resolveNextProfileOnAuthTokenChange preserves null/loaded profile on same-user token refresh', () => {
  const resolveProfile = (appRouting as Record<string, any>).resolveNextProfileOnAuthTokenChange;
  assert.equal(typeof resolveProfile, 'function', 'resolveNextProfileOnAuthTokenChange must be exported');

  // Initial boot -> verified user waits for Firestore snapshot
  assert.equal(
    resolveProfile({
      previousUid: null,
      previousEmailVerified: false,
      nextUid: 'u1',
      nextEmailVerified: true,
      currentProfile: undefined,
    }),
    undefined,
  );

  // Initial boot -> unverified user has no Firestore profile yet
  assert.equal(
    resolveProfile({
      previousUid: null,
      previousEmailVerified: false,
      nextUid: 'u1',
      nextEmailVerified: false,
      currentProfile: undefined,
    }),
    null,
  );

  // Same verified user on CompleteProfileForm (currentProfile === null) must NOT reset to undefined on getIdToken(true)
  assert.equal(
    resolveProfile({
      previousUid: 'u1',
      previousEmailVerified: true,
      nextUid: 'u1',
      nextEmailVerified: true,
      currentProfile: null,
    }),
    null,
  );

  // Same verified user with loaded profile preserves the profile object
  const loadedProfile = { uid: 'u1', role: 'runner' };
  assert.equal(
    resolveProfile({
      previousUid: 'u1',
      previousEmailVerified: true,
      nextUid: 'u1',
      nextEmailVerified: true,
      currentProfile: loadedProfile,
    }),
    loadedProfile,
  );

  // Same user transitioning from unverified to verified resets to undefined so App waits for snapshot
  assert.equal(
    resolveProfile({
      previousUid: 'u1',
      previousEmailVerified: false,
      nextUid: 'u1',
      nextEmailVerified: true,
      currentProfile: null,
    }),
    undefined,
  );

  // Switching to a different user resets previous user's profile to undefined
  assert.equal(
    resolveProfile({
      previousUid: 'u1',
      previousEmailVerified: true,
      nextUid: 'u2',
      nextEmailVerified: true,
      currentProfile: loadedProfile,
    }),
    undefined,
  );

  // Signing out clears profile to null
  assert.equal(
    resolveProfile({
      previousUid: 'u1',
      previousEmailVerified: true,
      nextUid: null,
      nextEmailVerified: false,
      currentProfile: loadedProfile,
    }),
    null,
  );

  // Verified user whose nextEmailVerified becomes false clears profile to null
  assert.equal(
    resolveProfile({
      previousUid: 'u1',
      previousEmailVerified: true,
      nextUid: 'u1',
      nextEmailVerified: false,
      currentProfile: loadedProfile,
    }),
    null,
  );

  // Pre-populated profile matching nextUid (e.g. dev E2E) when previousUid is null preserves currentProfile
  assert.equal(
    resolveProfile({
      previousUid: null,
      previousEmailVerified: false,
      nextUid: 'u1',
      nextEmailVerified: true,
      currentProfile: loadedProfile,
    }),
    loadedProfile,
  );
});
