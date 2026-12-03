import { Capacitor } from '@capacitor/core';
import { detectClientPlatform } from './formatters';
import type { TelemetryWorkspace } from './types';

const CLIENT_ERROR_COOLDOWN_MS = 60 * 1000;
const MAX_ERRORS_PER_SESSION = 5;

const BENIGN_ERROR_PATTERNS = [
  /ResizeObserver loop/i,
  /Script error\.?$/i,
  /Non-Error promise rejection/i,
  /ERR_BLOCKED_BY_CLIENT/i,
  /contentscript\.js/i,
];

/**
 * Strips emails, Bearer/JWT tokens, query strings, and long token-like secrets before reporting.
 */
export function redactClientErrorMessage(raw: unknown, maxLen = 240): string {
  const text = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  const sanitized = text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b/g, '[jwt-redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email-redacted]')
    .replace(/\?[^\s#)\]]+/g, '?[redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[token-redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitized.slice(0, Math.max(1, maxLen));
}

export function sanitizeErrorRoute(pathname: unknown): string {
  const text = typeof pathname === 'string' ? pathname.trim() : '';
  const clean = text.split(/[?#]/)[0] || '/';
  return clean.slice(0, 120) || '/';
}

export function shouldIgnoreRuntimeError(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) return true;
  return BENIGN_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function createClientErrorThrottle(
  cooldownMs = CLIENT_ERROR_COOLDOWN_MS,
  maxPerSession = MAX_ERRORS_PER_SESSION,
) {
  const lastSeenByKey = new Map<string, number>();
  let totalSent = 0;

  return {
    canSend(key: string, nowMs = Date.now()): boolean {
      if (totalSent >= maxPerSession) return false;
      const prev = lastSeenByKey.get(key);
      if (typeof prev === 'number' && nowMs - prev < cooldownMs) {
        return false;
      }
      lastSeenByKey.set(key, nowMs);
      totalSent += 1;
      return true;
    },
    reset(): void {
      lastSeenByKey.clear();
      totalSent = 0;
    },
  };
}

const sessionThrottle = createClientErrorThrottle();
let listenersInstalled = false;

function extractErrorDetails(error: unknown): { errorName: string; message: string } {
  if (error instanceof Error) {
    return {
      errorName: redactClientErrorMessage(error.name || 'Error', 64) || 'Error',
      message: redactClientErrorMessage(error.message || error.name || 'Runtime error', 240),
    };
  }
  const msg = redactClientErrorMessage(error, 240);
  return {
    errorName: 'RuntimeError',
    message: msg || 'Unknown runtime error',
  };
}

export async function reportClientError(input: {
  boundary: string;
  error: unknown;
  workspace?: TelemetryWorkspace;
}): Promise<void> {
  try {
    if (typeof window === 'undefined') return;
    const { errorName, message } = extractErrorDetails(input.error);
    if (shouldIgnoreRuntimeError(message)) return;

    const route = sanitizeErrorRoute(window.location?.pathname || '/');
    const boundary = redactClientErrorMessage(input.boundary || 'ErrorBoundary', 64) || 'ErrorBoundary';
    const throttleKey = `${boundary}|${errorName}|${route}`;
    if (!sessionThrottle.canSend(throttleKey)) return;

    const [{ auth }, { accessCommand }] = await Promise.all([
      import('../../firebase'),
      import('../access'),
    ]);

    const currentUser = auth.currentUser;
    if (!currentUser || (import.meta.env.DEV && currentUser.uid.startsWith('e2e-'))) {
      return;
    }

    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const platform = detectClientPlatform(ua, Capacitor.isNativePlatform(), Capacitor.getPlatform());
    const workspace: TelemetryWorkspace = input.workspace || 'personal';

    await accessCommand('telemetry/client-error', {
      platform,
      workspace,
      boundary,
      errorName,
      message,
      route,
    });
  } catch {
    // Error reporting must never cascade into a second exception.
  }
}

export function installGlobalErrorListeners(): void {
  if (typeof window === 'undefined' || listenersInstalled) return;
  listenersInstalled = true;

  window.addEventListener('error', (event: ErrorEvent) => {
    const err = event.error || event.message;
    void reportClientError({ boundary: 'window.onerror', error: err });
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    void reportClientError({ boundary: 'window.unhandledrejection', error: event.reason });
  });
}
