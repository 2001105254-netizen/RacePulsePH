import type { StorageLike } from './runCrashRecovery';

export const MAX_MESH_HOPS = 6;
export const MAX_CARRIED_BEACONS = 500;
export const MAX_BEACON_TTL_MS = 24 * 60 * 60 * 1000;
export const MESH_BEACON_SIG_LEN = 22;

const MULE_BUFFER_PREFIX = 'rp_mesh_mule_buffer_v1:';
const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export type MeshOriginSource = 'phone-gps' | 'watch-gps';

export interface UnsignedMeshBeacon {
  v: 1;
  raceId: string;
  publicationId: string;
  bibNumber: string;
  lat: number;
  lon: number;
  accuracyM: number;
  fixAtMs: number;
  onCourse: boolean;
  chainageM?: number;
  lastCheckpointId?: string;
  shareLive: boolean;
  hopCount: number;
  originSource: MeshOriginSource;
}

export interface SignedMeshBeacon extends UnsignedMeshBeacon {
  sig: string;
}

export interface CarriedMeshBeaconEntry {
  key: string;
  beacon: SignedMeshBeacon;
  receivedAtMs: number;
  cloudUploaded: boolean;
  lanUploaded: boolean;
}

function normalizeBibKey(bib: string): string {
  return String(bib || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-');
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
    if (typeof atob === 'function') {
      const binary = atob(padded);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(padded, 'base64'));
  } catch {
    return null;
  }
}

/**
 * Canonical signing string matching `functions/mesh-beacon-crypto.js`.
 * Excludes `hopCount` so passing carrier phones can increment hops without
 * invalidating the originating runner's cryptographic signature.
 */
export function canonicalMeshBeaconString(beacon: Omit<UnsignedMeshBeacon, 'hopCount'>): string {
  const latE6 = Math.round(Number(beacon.lat) * 1e6);
  const lonE6 = Math.round(Number(beacon.lon) * 1e6);
  const acc = Math.round(Number(beacon.accuracyM));
  const fixAtMs = Math.round(Number(beacon.fixAtMs));
  const onCourse = beacon.onCourse === false ? '0' : '1';
  const chainageM =
    typeof beacon.chainageM === 'number' && Number.isFinite(beacon.chainageM) && beacon.chainageM >= 0
      ? String(Math.round(beacon.chainageM))
      : '';
  const lastCp = typeof beacon.lastCheckpointId === 'string' ? beacon.lastCheckpointId.trim() : '';
  const shareLive = beacon.shareLive === true ? '1' : '0';
  const originSource = beacon.originSource === 'watch-gps' ? 'watch-gps' : 'phone-gps';
  return [
    '1',
    beacon.raceId.trim(),
    beacon.publicationId.trim(),
    normalizeBibKey(beacon.bibNumber),
    String(latE6),
    String(lonE6),
    String(acc),
    String(fixAtMs),
    onCourse,
    chainageM,
    lastCp,
    shareLive,
    originSource,
  ].join('|');
}

export async function signMeshBeaconPayload(
  beacon: Omit<UnsignedMeshBeacon, 'hopCount'>,
  beaconKey: string,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto Subtle API is required to sign mesh beacons.');
  }
  const encoder = new TextEncoder();
  const cryptoKey = await subtle.importKey(
    'raw',
    encoder.encode(beaconKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await subtle.sign('HMAC', cryptoKey, encoder.encode(canonicalMeshBeaconString(beacon)));
  return toBase64Url(new Uint8Array(mac)).slice(0, MESH_BEACON_SIG_LEN);
}

export async function createSignedMeshBeacon(
  input: Omit<UnsignedMeshBeacon, 'v' | 'hopCount'> & { hopCount?: number },
  beaconKey: string,
): Promise<SignedMeshBeacon> {
  const base: UnsignedMeshBeacon = {
    v: 1,
    raceId: input.raceId.trim(),
    publicationId: input.publicationId.trim(),
    bibNumber: input.bibNumber.trim(),
    lat: Number(input.lat.toFixed(6)),
    lon: Number(input.lon.toFixed(6)),
    accuracyM: Math.max(1, Math.round(input.accuracyM)),
    fixAtMs: Math.round(input.fixAtMs),
    onCourse: input.onCourse !== false,
    ...(typeof input.chainageM === 'number' && Number.isFinite(input.chainageM) && input.chainageM >= 0
      ? { chainageM: Math.round(input.chainageM) }
      : {}),
    ...(input.lastCheckpointId?.trim() ? { lastCheckpointId: input.lastCheckpointId.trim() } : {}),
    shareLive: input.shareLive === true,
    hopCount: Math.max(0, Math.min(MAX_MESH_HOPS, Math.round(input.hopCount ?? 0))),
    originSource: input.originSource === 'watch-gps' ? 'watch-gps' : 'phone-gps',
  };
  const sig = await signMeshBeaconPayload(base, beaconKey);
  return { ...base, sig };
}

/**
 * Compact wire encoding for BLE Extended Advertising / GATT / Wi-Fi Direct Nearby payloads.
 */
export function encodeMeshBeacon(beacon: SignedMeshBeacon): string {
  const compact = [
    beacon.v,
    beacon.raceId,
    beacon.publicationId,
    beacon.bibNumber,
    Math.round(beacon.lat * 1e6),
    Math.round(beacon.lon * 1e6),
    Math.round(beacon.accuracyM),
    Math.round(beacon.fixAtMs),
    beacon.onCourse ? 1 : 0,
    beacon.chainageM !== undefined ? Math.round(beacon.chainageM) : '',
    beacon.lastCheckpointId || '',
    beacon.shareLive ? 1 : 0,
    beacon.hopCount,
    beacon.originSource === 'watch-gps' ? 'w' : 'p',
    beacon.sig,
  ].join('\t');
  return toBase64Url(new TextEncoder().encode(compact));
}

export function decodeMeshBeacon(wire: string): SignedMeshBeacon | null {
  if (typeof wire !== 'string' || !wire.trim() || wire.length > 512) return null;
  const bytes = fromBase64Url(wire.trim());
  if (!bytes) return null;
  const text = new TextDecoder().decode(bytes);
  const parts = text.split('\t');
  if (parts.length !== 15) return null;
  const [vStr, raceId, publicationId, bibNumber, latE6Str, lonE6Str, accStr, fixMsStr, onCourseStr, chainageStr, lastCp, shareLiveStr, hopStr, originCode, sig] = parts;
  const v = Number(vStr);
  const lat = Number(latE6Str) / 1e6;
  const lon = Number(lonE6Str) / 1e6;
  const accuracyM = Number(accStr);
  const fixAtMs = Number(fixMsStr);
  const hopCount = Number(hopStr);
  const chainageM = chainageStr === '' ? undefined : Number(chainageStr);

  if (
    v !== 1
    || !VALID_ID_RE.test(raceId)
    || !VALID_ID_RE.test(publicationId)
    || !bibNumber.trim()
    || bibNumber.length > 32
    || !Number.isFinite(lat)
    || Math.abs(lat) > 90
    || !Number.isFinite(lon)
    || Math.abs(lon) > 180
    || !Number.isFinite(accuracyM)
    || accuracyM <= 0
    || accuracyM > 65
    || !Number.isFinite(fixAtMs)
    || !Number.isInteger(hopCount)
    || hopCount < 0
    || hopCount > MAX_MESH_HOPS
    || sig.length !== MESH_BEACON_SIG_LEN
  ) {
    return null;
  }

  return {
    v: 1,
    raceId,
    publicationId,
    bibNumber,
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    accuracyM: Math.round(accuracyM),
    fixAtMs: Math.round(fixAtMs),
    onCourse: onCourseStr === '1',
    ...(chainageM !== undefined && Number.isFinite(chainageM) && chainageM >= 0 ? { chainageM: Math.round(chainageM) } : {}),
    ...(lastCp && VALID_ID_RE.test(lastCp) ? { lastCheckpointId: lastCp } : {}),
    shareLive: shareLiveStr === '1',
    hopCount,
    originSource: originCode === 'w' ? 'watch-gps' : 'phone-gps',
    sig,
  };
}

/**
 * ElastiCast / smartwatch battery-adaptive broadcast interval (Li et al. INFOCOM 2023;
 * Hochreiter ECSA-12 2025). Bursts every 5s when off-course for rapid marshal discovery,
 * throttles to 30s on low battery or smartwatch power-save mode, and defaults to 15s on-course.
 */
export function computeAdaptiveBeaconIntervalMs(options: {
  onCourse?: boolean;
  batteryPct?: number | null;
  watchBatterySaver?: boolean;
}): number {
  if (options.onCourse === false) return 5_000;
  if (options.watchBatterySaver === true) return 30_000;
  if (typeof options.batteryPct === 'number' && Number.isFinite(options.batteryPct) && options.batteryPct <= 20) {
    return 30_000;
  }
  return 15_000;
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

function beaconEntryKey(beacon: SignedMeshBeacon): string {
  return `${beacon.raceId}::${normalizeBibKey(beacon.bibNumber)}::${beacon.fixAtMs}`;
}

export function loadMeshMuleBuffer(
  carrierUid: string,
  storage?: StorageLike | null,
): CarriedMeshBeaconEntry[] {
  const store = resolveStorage(storage);
  if (!store || !carrierUid) return [];
  try {
    const raw = store.getItem(`${MULE_BUFFER_PREFIX}${carrierUid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CarriedMeshBeaconEntry[]) : [];
  } catch {
    return [];
  }
}

function saveMeshMuleBuffer(
  carrierUid: string,
  entries: CarriedMeshBeaconEntry[],
  storage?: StorageLike | null,
): void {
  const store = resolveStorage(storage);
  if (!store || !carrierUid) return;
  try {
    if (entries.length === 0) {
      store.removeItem(`${MULE_BUFFER_PREFIX}${carrierUid}`);
    } else {
      store.setItem(`${MULE_BUFFER_PREFIX}${carrierUid}`, JSON.stringify(entries.slice(-MAX_CARRIED_BEACONS)));
    }
  } catch {
    // Best-effort offline mule buffer persistence
  }
}

/**
 * Stores a peer runner's signed beacon in the carrier's local store-carry-and-forward
 * buffer (TeamPhone 2017 / LifeLink 2026), incrementing hop count and deduplicating.
 */
export function ingestPeerMeshBeacon(
  carrierUid: string,
  beacon: SignedMeshBeacon,
  nowMs: number,
  storage?: StorageLike | null,
): { accepted: boolean; carriedCount: number; reason?: string } {
  if (!carrierUid || !beacon || beacon.shareLive !== true) {
    return { accepted: false, carriedCount: loadMeshMuleBuffer(carrierUid, storage).length, reason: 'consent_required' };
  }
  if (beacon.hopCount >= MAX_MESH_HOPS) {
    return { accepted: false, carriedCount: loadMeshMuleBuffer(carrierUid, storage).length, reason: 'hop_limit' };
  }
  if (!Number.isFinite(beacon.fixAtMs) || beacon.fixAtMs > nowMs + 5_000 || beacon.fixAtMs < nowMs - MAX_BEACON_TTL_MS) {
    return { accepted: false, carriedCount: loadMeshMuleBuffer(carrierUid, storage).length, reason: 'expired' };
  }

  const existing = loadMeshMuleBuffer(carrierUid, storage).filter(
    (entry) => nowMs - entry.beacon.fixAtMs <= MAX_BEACON_TTL_MS,
  );
  const key = beaconEntryKey(beacon);
  if (existing.some((entry) => entry.key === key)) {
    return { accepted: false, carriedCount: existing.length, reason: 'duplicate' };
  }

  const forwarded: SignedMeshBeacon = {
    ...beacon,
    hopCount: beacon.hopCount + 1,
  };
  const next: CarriedMeshBeaconEntry[] = [
    ...existing,
    {
      key,
      beacon: forwarded,
      receivedAtMs: nowMs,
      cloudUploaded: false,
      lanUploaded: false,
    },
  ];

  // Keep at most 24 beacons per runner so one dense pack never evicts solitary back-of-pack runners
  const perRunnerCount = new Map<string, number>();
  const prunedReversed: CarriedMeshBeaconEntry[] = [];
  for (let i = next.length - 1; i >= 0; i -= 1) {
    const entry = next[i];
    const runnerKey = `${entry.beacon.raceId}::${normalizeBibKey(entry.beacon.bibNumber)}`;
    const count = perRunnerCount.get(runnerKey) ?? 0;
    if (count < 24) {
      perRunnerCount.set(runnerKey, count + 1);
      prunedReversed.push(entry);
    }
  }
  const bounded = prunedReversed.reverse().slice(-MAX_CARRIED_BEACONS);
  saveMeshMuleBuffer(carrierUid, bounded, storage);
  return { accepted: true, carriedCount: bounded.length };
}

export function selectPendingRelayBeacons(
  carrierUid: string,
  channel: 'cloud' | 'lan',
  nowMs: number,
  storage?: StorageLike | null,
  limit = 100,
): CarriedMeshBeaconEntry[] {
  return loadMeshMuleBuffer(carrierUid, storage)
    .filter((entry) => {
      if (nowMs - entry.beacon.fixAtMs > MAX_BEACON_TTL_MS) return false;
      return channel === 'cloud' ? !entry.cloudUploaded : !entry.lanUploaded;
    })
    .sort((a, b) => a.beacon.fixAtMs - b.beacon.fixAtMs)
    .slice(0, limit);
}

export function markRelayBeaconsUploaded(
  carrierUid: string,
  channel: 'cloud' | 'lan',
  keys: ReadonlyArray<string>,
  storage?: StorageLike | null,
): number {
  if (!keys.length) return 0;
  const keySet = new Set(keys);
  const current = loadMeshMuleBuffer(carrierUid, storage);
  const updated = current
    .map((entry) => {
      if (!keySet.has(entry.key)) return entry;
      return channel === 'cloud'
        ? { ...entry, cloudUploaded: true }
        : { ...entry, lanUploaded: true };
    })
    // Once cloud has acknowledged a relayed beacon, drop it from local mule storage
    .filter((entry) => !entry.cloudUploaded);
  saveMeshMuleBuffer(carrierUid, updated, storage);
  return updated.length;
}

/**
 * Selects up to `limit` distinct carried peer beacons eligible for multi-hop BLE
 * re-advertising (Phone B -> Phone C) while offline. Keeps only the newest fix per
 * peer runner, excludes the carrier's own bib, enforces hopCount < MAX_MESH_HOPS,
 * and prioritizes off-course runners first, then fewest hops, then freshest fix.
 */
export function selectCarriedBeaconsForRebroadcast(
  carrierUid: string,
  nowMs: number,
  options?: {
    excludeBibNumber?: string;
    storage?: StorageLike | null;
    limit?: number;
  },
): SignedMeshBeacon[] {
  const limit = Math.max(1, Math.min(24, options?.limit ?? 8));
  const excludeBib = options?.excludeBibNumber ? normalizeBibKey(options.excludeBibNumber) : '';
  const entries = loadMeshMuleBuffer(carrierUid, options?.storage);
  const latestByRunner = new Map<string, SignedMeshBeacon>();

  for (const entry of entries) {
    const b = entry.beacon;
    if (entry.cloudUploaded) continue;
    if (b.shareLive !== true) continue;
    if (b.hopCount >= MAX_MESH_HOPS) continue;
    if (nowMs - b.fixAtMs > MAX_BEACON_TTL_MS) continue;
    const normBib = normalizeBibKey(b.bibNumber);
    if (excludeBib && normBib === excludeBib) continue;
    const runnerKey = `${b.raceId}::${normBib}`;
    const existing = latestByRunner.get(runnerKey);
    if (!existing || b.fixAtMs > existing.fixAtMs) {
      latestByRunner.set(runnerKey, b);
    }
  }

  return Array.from(latestByRunner.values())
    .sort((a, b) => {
      // Off-course runners get top relay priority (safety-first ElastiCast scheduling)
      if (a.onCourse !== b.onCourse) return a.onCourse ? 1 : -1;
      if (a.hopCount !== b.hopCount) return a.hopCount - b.hopCount;
      return b.fixAtMs - a.fixAtMs;
    })
    .slice(0, limit);
}
