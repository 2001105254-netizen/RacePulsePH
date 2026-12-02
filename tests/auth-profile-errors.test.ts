import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as authErrors from '../src/lib/authProfileErrors.ts';
const { mapProfileCreationError } = authErrors;

test('mapProfileCreationError maps permission-denied to an actionable non-em-dash message', () => {
  const err = Object.assign(new Error('Missing or insufficient permissions.'), {
    code: 'permission-denied',
    name: 'FirebaseError',
  });
  const msg = mapProfileCreationError(err);
  assert.equal(msg.includes('—'), false);
  assert.match(msg, /access permissions/i);
  assert.match(msg, /events@racepulseph\.com/);
  assert.match(msg, /sign out|different account/i);
});

test('mapProfileCreationError maps transient Firestore codes to a retryable connection message', () => {
  for (const code of ['unavailable', 'deadline-exceeded', 'aborted']) {
    const err = Object.assign(new Error(`Firestore ${code}`), { code });
    assert.equal(
      mapProfileCreationError(err),
      'Could not save your profile right now. Check your connection and try again.',
    );
  }
});

test('mapProfileCreationError preserves domain validation Error messages', () => {
  const err = new Error('That username is already taken. Please choose another one.');
  assert.equal(mapProfileCreationError(err), 'That username is already taken. Please choose another one.');
});

test('mapProfileCreationError strips leading Firebase: prefix on unknown errors', () => {
  const err = Object.assign(new Error('Firebase: Quota exceeded.'), { code: 'resource-exhausted' });
  assert.equal(mapProfileCreationError(err), 'Quota exceeded.');
});

test('mapProfileCreationError falls back cleanly for non-error or empty values', () => {
  assert.equal(mapProfileCreationError(null), 'Failed to finish setting up your account.');
  assert.equal(mapProfileCreationError(undefined), 'Failed to finish setting up your account.');
  assert.equal(mapProfileCreationError(''), 'Failed to finish setting up your account.');
  assert.equal(mapProfileCreationError(new Error('')), 'Failed to finish setting up your account.');
});

test('mapGoogleSignInError maps common Google popup and network codes without em dashes', () => {
  const mapGoogle = (authErrors as Record<string, any>).mapGoogleSignInError;
  assert.equal(typeof mapGoogle, 'function', 'mapGoogleSignInError must be exported');

  for (const code of ['auth/popup-closed-by-user', 'auth/cancelled-popup-request']) {
    const msg = mapGoogle(Object.assign(new Error('Firebase: popup closed'), { code }));
    assert.equal(msg, 'Google sign-in was cancelled.');
    assert.equal(msg.includes('—'), false);
  }

  const blocked = mapGoogle(Object.assign(new Error('Firebase: popup blocked'), { code: 'auth/popup-blocked' }));
  assert.equal(blocked, 'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.');
  assert.equal(blocked.includes('—'), false);

  const differentCred = mapGoogle(
    Object.assign(new Error('Firebase: account exists'), { code: 'auth/account-exists-with-different-credential' }),
  );
  assert.match(differentCred, /different sign-in method|email and password/i);
  assert.equal(differentCred.includes('—'), false);

  const netErr = mapGoogle(Object.assign(new Error('Firebase: network failed'), { code: 'auth/network-request-failed' }));
  assert.equal(netErr, 'Could not reach Google Sign-In. Check your connection and try again.');
  assert.equal(netErr.includes('—'), false);

  const unknown = mapGoogle(Object.assign(new Error('Firebase: Something specific happened.'), { code: 'auth/internal-error' }));
  assert.equal(unknown, 'Something specific happened.');

  assert.equal(mapGoogle(null), 'Failed to sign in with Google.');
  assert.equal(mapGoogle(new Error('')), 'Failed to sign in with Google.');
});
