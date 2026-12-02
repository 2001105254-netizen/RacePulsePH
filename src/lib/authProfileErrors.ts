function readErrorParts(error: unknown): { code: string; message: string } {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : '';
  return { code, message: rawMessage.replace(/^Firebase:\s*/i, '').trim() };
}

/**
 * Maps Firestore and domain errors thrown during account profile creation into
 * clear, actionable user-facing messages.
 */
export function mapProfileCreationError(error: unknown): string {
  const { code, message } = readErrorParts(error);

  if (code === 'permission-denied') {
    return 'Account setup was blocked by access permissions. If this email was previously removed by an administrator, contact events@racepulseph.com or sign out and use a different account.';
  }
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'aborted') {
    return 'Could not save your profile right now. Check your connection and try again.';
  }

  return message || 'Failed to finish setting up your account.';
}

/**
 * Maps Firebase Auth Google popup/sign-in errors into concise, user-safe messages.
 */
export function mapGoogleSignInError(error: unknown): string {
  const { code, message } = readErrorParts(error);

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google sign-in was cancelled.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'An account already exists with this email using email and password. Sign in with your password instead.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Could not reach Google Sign-In. Check your connection and try again.';
  }

  return message || 'Failed to sign in with Google.';
}
