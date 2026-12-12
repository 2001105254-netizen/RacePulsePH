import { Race, RunnerProfile } from '../types';
import { safeExternalUrl } from './liveBroadcast';

export const MAX_REGISTRATION_REDIRECT_URL_LENGTH = 2048;

const RACE_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export const RACE_SETUP_OPERATIONAL_KEYS = [
  'gunStartTime',
  'waveStartTimes',
  'waveTimingSettings',
  'completedAt',
  'liveBroadcastEnabled',
  'livestreamUrl',
  'routeMapUrl',
  'finishReviewWindowMs',
  'disqualifiedBibs',
  'podiumIneligibleBibs',
  'gearPenalties',
  'femaleOverallRankOverrides',
  'id',
  'createdBy',
  'createdAt',
] as const;

export const RUNNER_SELF_EDITABLE_KEYS = [
  'fullName',
  'firstName',
  'middleInitial',
  'lastName',
  'gender',
  'age',
  'shirtSize',
  'emergencyContactName',
  'emergencyContactPhone',
  'entryCategory',
  'teamName',
  'teamMembers',
  'distance',
] as const;

export const PAYMENT_CONFIG_PATCH_KEYS = [
  'onlinePaymentEnabled',
  'paymentFeeMode',
  'manualPaymentEnabled',
  'manualPaymentInstructions',
  'manualPaymentQrImage',
  'distances',
] as const;

export type RegistrationRedirectValidationResult =
  | { ok: true; normalizedUrl: string }
  | { ok: false; error: string };

// RacePulsePH operates in Philippine time. A race remains open throughout its
// listed closing date unless an organizer explicitly closes it earlier.
export function philippineDate(today = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(today);
}

export function isValidRaceDocId(raceId: string | null | undefined): raceId is string {
  return typeof raceId === 'string' && RACE_DOC_ID_PATTERN.test(raceId);
}

export function isRaceRegistrationOpen(race: Race, today = philippineDate()): boolean {
  if (race.completedAt) return false;
  if (race.isMysteryRace === true) return false;
  if (race.registrationOpen === false) return false;
  return (race.registrationCloseDate || race.date) >= today;
}

export function safeRegistrationRedirectUrl(rawUrl?: string): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_REGISTRATION_REDIRECT_URL_LENGTH) return undefined;
  if (/\s/.test(trimmed)) return undefined;
  const safe = safeExternalUrl(trimmed);
  if (!safe || safe.length > MAX_REGISTRATION_REDIRECT_URL_LENGTH) return undefined;
  return safe;
}

export function validateRegistrationRedirectConfig(
  enabled: boolean,
  rawUrl?: string,
): RegistrationRedirectValidationResult {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    if (enabled) {
      return {
        ok: false,
        error: 'Enter a valid http:// or https:// redirection link when external registration redirection is enabled.',
      };
    }
    return { ok: true, normalizedUrl: '' };
  }
  if (trimmed.length > MAX_REGISTRATION_REDIRECT_URL_LENGTH) {
    return {
      ok: false,
      error: `Redirection link must be ${MAX_REGISTRATION_REDIRECT_URL_LENGTH} characters or fewer.`,
    };
  }
  if (/\s/.test(trimmed)) {
    return {
      ok: false,
      error: 'Redirection link cannot contain spaces.',
    };
  }
  const normalizedUrl = safeRegistrationRedirectUrl(trimmed);
  if (!normalizedUrl) {
    return {
      ok: false,
      error: 'Redirection link must be a valid http:// or https:// URL.',
    };
  }
  return { ok: true, normalizedUrl };
}

export function getRaceRegistrationRedirectUrl(
  race: Race | null | undefined,
  today = philippineDate(),
): string | undefined {
  if (!race) return undefined;
  if (!isRaceRegistrationOpen(race, today)) return undefined;
  if (race.registrationRedirectEnabled !== true) return undefined;
  return safeRegistrationRedirectUrl(race.registrationRedirectUrl);
}

export function resolveDeepLinkRegistrationRedirect(
  race: Race | null | undefined,
  today = philippineDate(),
): string | undefined {
  return getRaceRegistrationRedirectUrl(race, today);
}

export function shouldHoldForPendingRedirect(
  pendingRaceId: string | null,
  resolvedRaceId: string | null,
): boolean {
  return Boolean(pendingRaceId && resolvedRaceId !== pendingRaceId);
}

export function openExternalRegistrationUrl(
  rawUrl: string,
  win: Pick<Window, 'open' | 'location'> | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  const safeUrl = safeRegistrationRedirectUrl(rawUrl);
  if (!safeUrl || !win) return false;
  // Open an empty tab without noopener/noreferrer in windowFeatures so real browsers
  // return the child WindowProxy (WHATWG HTML mandates returning null when noopener is
  // in features), sever opener immediately to prevent tabnapping, then navigate.
  // Fall back to same-tab assign only when the popup is genuinely blocked (null).
  const opened = win.open('', '_blank');
  if (opened) {
    try {
      opened.opener = null;
    } catch {
      // Some strict WebViews expose a read-only opener.
    }
    opened.location.replace(safeUrl);
    return true;
  }
  win.location.assign(safeUrl);
  return true;
}

export function buildRaceSetupUpdatePatch<TDelete>(
  existing: Race,
  record: Race,
  options: {
    operationalKeys: readonly string[];
    canConfigurePayments: boolean;
    deleteSentinel: TDelete;
  },
): Record<string, unknown> {
  const skipped = new Set<string>(options.operationalKeys);
  if (!options.canConfigurePayments) {
    for (const key of PAYMENT_CONFIG_PATCH_KEYS) {
      skipped.add(key);
    }
  }
  const existingMap = existing as unknown as Record<string, unknown>;
  const recordMap = record as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(existingMap), ...Object.keys(recordMap)])) {
    if (!skipped.has(key) && JSON.stringify(existingMap[key]) !== JSON.stringify(recordMap[key])) {
      patch[key] = recordMap[key] === undefined ? options.deleteSentinel : recordMap[key];
    }
  }
  return patch;
}

export function buildRunnerProfileUpdatePatch(
  existing: RunnerProfile,
  next: RunnerProfile,
): Partial<RunnerProfile> {
  const existingMap = existing as unknown as Record<string, unknown>;
  const nextMap = next as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of RUNNER_SELF_EDITABLE_KEYS) {
    const nextVal = nextMap[key];
    if (nextVal !== undefined && JSON.stringify(existingMap[key]) !== JSON.stringify(nextVal)) {
      patch[key] = nextVal;
    }
  }
  return patch as Partial<RunnerProfile>;
}
