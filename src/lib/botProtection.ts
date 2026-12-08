import type { FirebaseApp } from 'firebase/app';
import type { AppCheck } from 'firebase/app-check';

const APP_CHECK_TIMEOUT_MS = 2000;
const APP_CHECK_FAILURE_COOLDOWN_MS = 60_000;

let appCheckInstance: AppCheck | null = null;
let appCheckInitPromise: Promise<AppCheck | null> | null = null;
let getTokenFn: ((appCheck: AppCheck, forceRefresh?: boolean) => Promise<{ token: string }>) | null = null;
let appCheckInitialized = false;
let appCheckCooldownUntilMs = 0;

export function computeAppCheckCooldownUntil(nowMs = Date.now()): number {
  return nowMs + APP_CHECK_FAILURE_COOLDOWN_MS;
}

export function isAppCheckCooldownActive(cooldownUntilMs: number, nowMs = Date.now()): boolean {
  return cooldownUntilMs > 0 && nowMs < cooldownUntilMs;
}

export function initFirebaseAppCheck(app: FirebaseApp): AppCheck | null {
  if (appCheckInitialized || typeof window === 'undefined') {
    return appCheckInstance;
  }
  appCheckInitialized = true;

  const siteKey = String(import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY || '').trim();
  if (!siteKey) {
    return null;
  }

  if (import.meta.env.DEV) {
    const debugToken = String(import.meta.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN || '').trim();
    if (debugToken) {
      (self as unknown as Record<string, unknown>).FIREBASE_APP_CHECK_DEBUG_TOKEN =
        debugToken === 'true' ? true : debugToken;
    }
  }

  const providerKind = String(import.meta.env.VITE_FIREBASE_APP_CHECK_PROVIDER || 'enterprise')
    .trim()
    .toLowerCase();

  appCheckInitPromise = import('firebase/app-check')
    .then(({ getToken, initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider }) => {
      const provider =
        providerKind === 'v3'
          ? new ReCaptchaV3Provider(siteKey)
          : new ReCaptchaEnterpriseProvider(siteKey);
      const instance = initializeAppCheck(app, {
        provider,
        isTokenAutoRefreshEnabled: true,
      });
      appCheckInstance = instance;
      getTokenFn = getToken;
      return instance;
    })
    .catch((err) => {
      console.warn('Firebase App Check initialization skipped:', err);
      appCheckInstance = null;
      getTokenFn = null;
      return null;
    });

  return appCheckInstance;
}

export function isAppCheckConfigured(): boolean {
  return Boolean(appCheckInstance || appCheckInitPromise);
}

/**
 * Retrieves the `X-Firebase-AppCheck` header with a short timeout and failure
 * cooldown so blocked attestation scripts never stall interactive API calls.
 */
export async function getAppCheckHeaders(): Promise<Record<string, string>> {
  if (!appCheckInstance && !appCheckInitPromise) return {};
  if (isAppCheckCooldownActive(appCheckCooldownUntilMs)) return {};

  try {
    let timedOut = false;
    const tokenPromise = (async () => {
      const instance = appCheckInstance ?? (appCheckInitPromise ? await appCheckInitPromise : null);
      if (!instance || !getTokenFn) return null;
      return getTokenFn(instance, false);
    })();

    const result = await Promise.race([
      tokenPromise,
      new Promise<null>((resolve) =>
        globalThis.setTimeout(() => {
          timedOut = true;
          resolve(null);
        }, APP_CHECK_TIMEOUT_MS),
      ),
    ]);
    if (result && typeof result.token === 'string' && result.token) {
      appCheckCooldownUntilMs = 0;
      return { 'X-Firebase-AppCheck': result.token };
    }
    if (timedOut) {
      appCheckCooldownUntilMs = computeAppCheckCooldownUntil();
    }
  } catch {
    appCheckCooldownUntilMs = computeAppCheckCooldownUntil();
  }
  return {};
}

export function isTurnstileConfigured(): boolean {
  return Boolean(String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim());
}

export function getTurnstileSiteKey(): string {
  return String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
}

export interface HumanFormSignals {
  _hp: string;
  _ft: number;
  turnstileToken?: string;
}

export function buildHumanFormSignals(
  honeypotValue: string,
  mountedAtMs: number,
  turnstileToken?: string,
): HumanFormSignals {
  return {
    _hp: honeypotValue,
    _ft: Math.max(0, Date.now() - mountedAtMs),
    ...(turnstileToken ? { turnstileToken } : {}),
  };
}
