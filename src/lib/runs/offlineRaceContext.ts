import type { Race, RunnerProfile } from '../../types';
import type { StorageLike } from './runCrashRecovery';

const OFFLINE_RACE_CONTEXT_PREFIX = 'rp_offline_race_ctx_v1:';
const LAN_RELAY_URL_KEY = 'rp_lan_relay_url_v1';

const PRIVATE_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local)$/i;

export interface OfflineRaceContext {
  race: Race;
  registration: RunnerProfile;
  publicationId?: string;
  lanRelayUrl?: string;
  beaconKey?: string;
  savedAt: string;
}

function resolveStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) return override;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes an on-site LAN relay base URL.
 * Rejects public domains, credentials, and non-HTTP(S) schemes so runner auth
 * tokens and LAN leases can never be exfiltrated to untrusted hosts.
 */
export function sanitizePrivateLanRelayUrl(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (!PRIVATE_HOST_RE.test(parsed.hostname)) return null;
  return `${parsed.protocol}//${parsed.host}`;
}

export function isTrustedLanApiUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  if (url.startsWith('/api/')) return true;
  try {
    const parsed = new URL(url);
    return (
      sanitizePrivateLanRelayUrl(parsed.origin) !== null
      && parsed.pathname.startsWith('/api/')
    );
  } catch {
    return false;
  }
}

export function loadConfiguredLanRelayUrl(storage?: StorageLike | null): string | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    return sanitizePrivateLanRelayUrl(store.getItem(LAN_RELAY_URL_KEY));
  } catch {
    return null;
  }
}

export function saveConfiguredLanRelayUrl(
  rawUrl: string | null | undefined,
  storage?: StorageLike | null,
): string | null {
  const store = resolveStorage(storage);
  const sanitized = sanitizePrivateLanRelayUrl(rawUrl);
  if (!store) return sanitized;
  try {
    if (!sanitized) {
      store.removeItem(LAN_RELAY_URL_KEY);
    } else {
      store.setItem(LAN_RELAY_URL_KEY, sanitized);
    }
  } catch {
    // Best-effort local persistence
  }
  return sanitized;
}

function buildContextKey(uid: string, raceId: string, distanceLabel: string): string {
  const normDistance = distanceLabel.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_');
  return `${OFFLINE_RACE_CONTEXT_PREFIX}${uid}:${raceId}:${normDistance}`;
}

export function saveOfflineRaceContext(
  uid: string,
  input: {
    race: Race;
    registration: RunnerProfile;
    publicationId?: string;
    lanRelayUrl?: string | null;
    beaconKey?: string | null;
  },
  storage?: StorageLike | null,
): OfflineRaceContext | null {
  if (!uid || !input.race?.id || !input.registration?.bibNumber || !input.registration?.distance) {
    return null;
  }
  const lanRelayUrl = sanitizePrivateLanRelayUrl(input.lanRelayUrl) ?? undefined;
  const prior = loadOfflineRaceContext(uid, input.race.id, input.registration.distance, storage);
  const beaconKey =
    typeof input.beaconKey === 'string' && input.beaconKey.trim().length >= 16
      ? input.beaconKey.trim()
      : prior?.beaconKey;
  const entry: OfflineRaceContext = {
    race: {
      id: input.race.id,
      name: input.race.name,
      date: input.race.date,
      createdBy: input.race.createdBy,
      createdAt: input.race.createdAt,
      distances: input.race.distances || [],
      checkpoints: input.race.checkpoints || [],
      ageCategories: input.race.ageCategories || [],
      inclusions: input.race.inclusions || [],
      ...(input.race.gunStartTime ? { gunStartTime: input.race.gunStartTime } : {}),
      ...(input.race.waveStartTimes ? { waveStartTimes: input.race.waveStartTimes } : {}),
      ...(input.race.completedAt ? { completedAt: input.race.completedAt } : {}),
      ...(input.race.liveBroadcastEnabled !== undefined
        ? { liveBroadcastEnabled: input.race.liveBroadcastEnabled }
        : {}),
    },
    registration: {
      ...input.registration,
    },
    ...(input.publicationId ? { publicationId: input.publicationId } : {}),
    ...(lanRelayUrl ? { lanRelayUrl } : {}),
    ...(beaconKey ? { beaconKey } : {}),
    savedAt: new Date().toISOString(),
  };

  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(
        buildContextKey(uid, input.race.id, input.registration.distance),
        JSON.stringify(entry),
      );
    } catch {
      // Best-effort offline cache
    }
  }
  return entry;
}

export function loadOfflineRaceContext(
  uid: string,
  raceId: string,
  distanceLabel: string,
  storage?: StorageLike | null,
): OfflineRaceContext | null {
  const store = resolveStorage(storage);
  if (!store || !uid || !raceId || !distanceLabel) return null;
  try {
    const raw = store.getItem(buildContextKey(uid, raceId, distanceLabel));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineRaceContext>;
    if (
      !parsed
      || typeof parsed !== 'object'
      || !parsed.race?.id
      || parsed.race.id !== raceId
      || !parsed.registration?.bibNumber
    ) {
      return null;
    }
    const lanRelayUrl = sanitizePrivateLanRelayUrl(parsed.lanRelayUrl) ?? undefined;
    const beaconKey =
      typeof parsed.beaconKey === 'string' && parsed.beaconKey.trim().length >= 16
        ? parsed.beaconKey.trim()
        : undefined;
    return {
      race: parsed.race,
      registration: parsed.registration,
      ...(typeof parsed.publicationId === 'string' ? { publicationId: parsed.publicationId } : {}),
      ...(lanRelayUrl ? { lanRelayUrl } : {}),
      ...(beaconKey ? { beaconKey } : {}),
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}
