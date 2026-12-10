import { formatEngravingDistance, formatEngravingTime, normalizeEngravingBib } from './src/lib/engraving';
import { DEV_FUNCTIONS_PROXY_PREFIX, resolveDevProxyUpstreamUrl } from './src/lib/devFunctionsProxyCore';
import { resolveWaveTimingSettings } from './src/lib/rfidAutoArm';
import { validateScanSequence } from './src/lib/scanSequenceValidator';
import { normalizeUploadedImageBuffer } from './src/lib/serverImageNormalizer';
import { filterScopedSpoolEvents } from './src/lib/spoolScope';
import type { LiveRunnerPresence, SequenceAnomalyCode, WaveTimingSettings } from './src/types';
import express from "express";
import path from "path";
import fs from "fs";
import crypto from 'crypto';
import zlib from 'zlib';
import { promisify } from 'util';
import * as lanPolicy from './functions/lan-policy.js';
import * as meshBeaconCrypto from './functions/mesh-beacon-crypto.js';
import * as requestGuard from './functions/request-guard.js';

const gzipAsync = promisify(zlib.gzip);

interface EngravingOrder {
  id: string;
  runnerName: string;
  bibNumber: string;
  distance: string;
  finishingTime: string;
  status: 'queued' | 'inprogress' | 'ready' | 'completed';
  createdAt: string;
  updatedAt: string;
  rank?: string;
  customInscription?: string;
  ownerUid?: string;
}

interface ChipRead {
  bridgeEventId?: string;
  antenna?: number;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;

  id: string;
  raceId: string;
  bibNumber: string;
  chipId?: string;
  checkpointId: string;
  timestamp: string;
  source: 'manual' | 'rfid-bridge';
  recordedBy: string;
  createdAt: string;
}

// A raw EPC sighting sent by the Windows RFID bridge.  It deliberately does
// not contain a race, bib, or user ID: the authenticated Timing Console owns
// that matching and persists the final checkpoint result.
interface RfidBridgeEvent {
  bridgeEventId?: string;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;
  peakRssi?: number;
  hitCount?: number;
  entryAntenna?: number;
  peakAntenna?: number;
  exitAntenna?: number;
  crossingMethod?: string;
  firstSeenDeltaMs?: number;
  readerId?: string;

  raceId?: string;
  id: string;
  epc: string;
  antenna: number;
  timestamp: string;
  receivedAt: string;
  receivedAtMs?: number;
  serverSeq?: number;
}

interface BridgeRaceWaveClock {
  label: string;
  state: string;
  elapsedLabel: string;
}

interface BridgeRaceSummaryCounts {
  registered: number;
  checkedIn: number;
  started: number;
  onCourse: number;
  finished: number;
  flagged: number;
}

interface BridgeRaceSummary {
  raceId: string;
  raceName?: string;
  status?: string;
  activeCheckpoint?: string;
  operatorLabel?: string;
  readerProfile?: 'start' | 'finish';
  waveTimingSettings?: Record<string, WaveTimingSettings>;
  waveClocks?: BridgeRaceWaveClock[];
  counts?: BridgeRaceSummaryCounts;
  updatedAt?: string;
}

interface RfidTestChipEvent {
  epc: string;
  antenna: number;
  zone: string;
  rssi: number;
  phase?: number;
  frequency?: number;
  isTestChip: true;
  isLockedTestChip?: boolean;
  timestamp: string;
}

const PORT = Number(process.env.PORT || 3000);
const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_ORDER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const FORBIDDEN_IDS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'toLocaleString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
]);
const VALID_ORDER_STATUSES = new Set(['queued', 'inprogress', 'ready', 'completed']);

const MAX_LOCAL_ORDERS = 25_000;
const MAX_LOCAL_CHIP_READS = 100_000;
const MAX_RFID_EVENTS = 250_000;
const MAX_LOCAL_LIVE_POSITIONS = 10_000;
const MAX_LIVE_GPS_ACCURACY_M = 65;
const MAX_LIVE_TRAIL_POINTS = 500;
const MAX_LIVE_BACKFILL_AGE_MS = 48 * 60 * 60 * 1000;
const PRIVATE_LAN_ORIGIN_RE = /^https?:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://racepulseph.web.app',
  'https://racepulseph.firebaseapp.com',
  'https://localhost',
  'capacitor://localhost',
]);

function isValidRecordId(value: unknown, maxLen = 128): value is string {
  if (typeof value !== 'string' || FORBIDDEN_IDS.has(value)) return false;
  return maxLen <= 64 ? VALID_ORDER_ID_RE.test(value) : VALID_ID_RE.test(value);
}

function ownRecord<T>(store: Record<string, T>, id: unknown): T | undefined {
  return typeof id === 'string' && Object.hasOwn(store, id) ? store[id] : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripPrototypeKeys<T extends Record<string, unknown>>(obj: T): T {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!FORBIDDEN_IDS.has(key)) {
      safe[key] = value;
    }
  }
  return safe as T;
}

function sanitizeLog(value: unknown): string {
  return String(value ?? '').replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, 128);
}

function parseAllowedOrigins(): Set<string> {
  const set = new Set(DEFAULT_ALLOWED_ORIGINS);
  for (const item of (process.env.RACEPULSE_ALLOWED_ORIGINS || '').split(',')) {
    const trimmed = item.trim();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

function isAllowedCorsOrigin(origin: string, extraOrigins: Set<string>): boolean {
  return extraOrigins.has(origin) || PRIVATE_LAN_ORIGIN_RE.test(origin);
}

function loadJsonStore<T>(filePath: string, label: string): Record<string, T> {
  const result: Record<string, T> = {};
  try {
    if (!fs.existsSync(filePath)) return result;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return result;
    for (const [key, value] of Object.entries(parsed)) {
      if (isValidRecordId(key) && isPlainRecord(value)) {
        result[key] = stripPrototypeKeys(value) as T;
      }
    }
    console.log(`${label} Loaded ${Object.keys(result).length} records from storage.`);
  } catch (e) {
    console.warn(`${label} Failed to parse local store file, running with fresh store:`, e);
  }
  return result;
}
// Timing Station.exe runs the local server from Program Files, which Windows
// intentionally protects from normal writes.  The desktop wrapper supplies a
// user-writable RACEPULSE_DATA_DIR; the normal developer workflow keeps using
// the repository root with no configuration change.
const DATA_DIRECTORY = process.env.RACEPULSE_DATA_DIR || process.cwd();
try {
  fs.mkdirSync(DATA_DIRECTORY, { recursive: true });
} catch (error) {
  console.warn("[Local Server DB] Could not create data directory:", error);
}
const DB_FILE = path.join(DATA_DIRECTORY, "local_orders.json");
const CHIP_READS_DB_FILE = path.join(DATA_DIRECTORY, "local_chip_reads.json");
const CHIP_READS_WAL_FILE = path.join(DATA_DIRECTORY, "local_chip_reads.ndjson");
const RFID_EVENTS_DB_FILE = path.join(DATA_DIRECTORY, "local_rfid_events.json");
const RFID_EVENTS_WAL_FILE = path.join(DATA_DIRECTORY, "local_rfid_events.ndjson");
const WAVE_STARTS_DB_FILE = path.join(DATA_DIRECTORY, "local_wave_starts.json");
const WAVE_TIMING_SETTINGS_DB_FILE = path.join(DATA_DIRECTORY, "local_wave_timing_settings.json");
const WAVE_TIMING_SETTINGS_WAL_FILE = path.join(DATA_DIRECTORY, "local_wave_timing_settings.ndjson");
const LIVE_POSITIONS_DB_FILE = path.join(DATA_DIRECTORY, "local_live_positions.json");
const LIVE_POSITIONS_WAL_FILE = path.join(DATA_DIRECTORY, "local_live_positions.ndjson");
const MESH_REGISTRY_DB_FILE = path.join(DATA_DIRECTORY, "local_mesh_registry.json");
const BRIDGE_RACE_BINDING_FILE = path.join(DATA_DIRECTORY, "bridge_race_binding.json");
const SPOOL_TRANSFER_ACK_FILE = path.join(DATA_DIRECTORY, "spool_transfer_ack.json");
const LAN_LEASE_KEY_FILE = path.join(DATA_DIRECTORY, ".lan_lease.key");
const LAN_BEACON_KEY_FILE = path.join(DATA_DIRECTORY, ".lan_beacon.key");

function loadOrCreateLanLeaseSecret(): Buffer {
  const configured = (process.env.RACEPULSE_LAN_LEASE_SECRET || '').trim();
  if (configured.length >= 32) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  try {
    if (fs.existsSync(LAN_LEASE_KEY_FILE)) {
      const hex = fs.readFileSync(LAN_LEASE_KEY_FILE, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
  } catch {
    // Fall through to generate a fresh local lease key.
  }
  const secret = crypto.randomBytes(32);
  try {
    fs.writeFileSync(LAN_LEASE_KEY_FILE, secret.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Process-local secret remains valid for this run even on read-only fallback dirs.
  }
  return secret;
}

const LAN_LEASE_SECRET = loadOrCreateLanLeaseSecret();

function loadOrCreateLanBeaconSecret(): Buffer {
  const configured = (process.env.RACEPULSE_BEACON_SECRET || '').trim();
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  try {
    if (fs.existsSync(LAN_BEACON_KEY_FILE)) {
      const hex = fs.readFileSync(LAN_BEACON_KEY_FILE, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
  } catch {
    // Generate fresh local beacon signing key.
  }
  const secret = crypto.randomBytes(32);
  try {
    fs.writeFileSync(LAN_BEACON_KEY_FILE, secret.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Process-local key still valid if disk is read-only.
  }
  return secret;
}
const LAN_BEACON_SECRET = loadOrCreateLanBeaconSecret();
const OFFLINE_SESSION_GRACE_MS = Math.max(0, Number(process.env.RACEPULSE_OFFLINE_SESSION_GRACE_MS ?? 12 * 60 * 60 * 1000) || 0);

// Load initial orders from a local JSON db file (handles on-site server restarts)
let orders: Record<string, EngravingOrder> = loadJsonStore<EngravingOrder>(DB_FILE, "[Local Server DB Orders]");

function writeJsonAtomicSync(filePath: string, serialized: string): void {
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpFile, serialized, "utf-8");
  try {
    fs.renameSync(tmpFile, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // Ignore cleanup error if temp file was already removed
    }
    throw err;
  }
}

const TRANSIENT_FS_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

async function writeSerializedAtomicAsync(filePath: string, serialized: string): Promise<void> {
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.promises.writeFile(tmpFile, serialized, 'utf-8');
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await fs.promises.rename(tmpFile, filePath);
        return;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code || '';
        if (!TRANSIENT_FS_ERROR_CODES.has(code) || attempt === 4) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
      }
    }
  } catch (err) {
    try {
      await fs.promises.unlink(tmpFile);
    } catch {
      // Ignore cleanup error if temp file was never created or already removed
    }
    throw err;
  }
}

function createAsyncMutex(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(() => fn());
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

const withOrdersLock = createAsyncMutex();
const withChipReadsLock = createAsyncMutex();
const withRfidEventsLock = createAsyncMutex();
const withWaveStartsLock = createAsyncMutex();
const withWaveTimingSettingsLock = createAsyncMutex();
const withTestRunsLock = createAsyncMutex();
const withSpoolAckLock = createAsyncMutex();
const withLivePositionsLock = createAsyncMutex();

let livePositions: Record<string, LiveRunnerPresence> = loadJsonStore<LiveRunnerPresence>(
  LIVE_POSITIONS_DB_FILE,
  "[Local Server DB LivePositions]",
);
let livePositionsVersion = 1;
interface MeshRunnerRegistryEntry {
  uid: string;
  raceId: string;
  bibNumber: string;
  displayName?: string;
  distance?: string;
}
const meshRunnerRegistry: Record<string, MeshRunnerRegistryEntry> = loadJsonStore<MeshRunnerRegistryEntry>(
  MESH_REGISTRY_DB_FILE,
  "[Local Server DB MeshRegistry]",
);
const persistMeshRegistry = createSerializedStorePersister(
  MESH_REGISTRY_DB_FILE,
  () => meshRunnerRegistry,
  false,
);

if (fs.existsSync(LIVE_POSITIONS_WAL_FILE)) {
  try {
    const walRaw = fs.readFileSync(LIVE_POSITIONS_WAL_FILE, 'utf8');
    let replayedOps = 0;
    for (const line of walRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (
          isPlainRecord(parsed)
          && parsed.op === 'upsert'
          && isPlainRecord(parsed.record)
          && isValidRecordId(parsed.record.id, 128)
        ) {
          livePositions[parsed.record.id] = stripPrototypeKeys(parsed.record) as unknown as LiveRunnerPresence;
          replayedOps += 1;
        }
      } catch {
        // Ignore truncated trailing WAL line after unexpected power loss
      }
    }
    if (replayedOps > 0) {
      livePositionsVersion += 1;
      console.log(`[Local Server WAL LivePositions] Replayed ${replayedOps} live position operations.`);
    }
  } catch (err) {
    console.warn('[Local Server WAL LivePositions] Failed to replay WAL:', err);
  }
}

const persistLivePositions = createSerializedStorePersister(
  LIVE_POSITIONS_DB_FILE,
  () => livePositions,
  false,
);
async function appendLivePositionWalLocked(record: LiveRunnerPresence): Promise<void> {
  await fs.promises.appendFile(LIVE_POSITIONS_WAL_FILE, `${JSON.stringify({ op: 'upsert', record })}\n`, 'utf8');
  await persistLivePositions();
}

function normalizeLiveBibKey(bib: string): string {
  return bib.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '-');
}

function mergeLanTimedTrail(
  previous: Array<{ lat: number; lon: number; fixAt?: string }> | undefined,
  samples: Array<{ lat: number; lon: number; fixAt: string }>,
): Array<{ lat: number; lon: number; fixAt?: string }> {
  const original = Array.isArray(previous) ? previous : [];
  const legacy = original.filter((point) => !point.fixAt);
  const timed = new Map<number, { lat: number; lon: number; fixAt?: string }>(
    original
      .filter((point) => point.fixAt && Number.isFinite(Date.parse(point.fixAt)))
      .map((point) => [Date.parse(point.fixAt!), point]),
  );
  for (const sample of samples) {
    const ms = Date.parse(sample.fixAt);
    if (Number.isFinite(ms)) {
      timed.set(ms, { lat: sample.lat, lon: sample.lon, fixAt: sample.fixAt });
    }
  }
  const merged = [
    ...legacy,
    ...Array.from(timed.entries())
      .sort(([a], [b]) => a - b)
      .map(([, point]) => point),
  ];
  if (merged.length <= MAX_LIVE_TRAIL_POINTS) return merged;
  const older = merged.slice(0, -250);
  return [
    ...Array.from({ length: 250 }, (_, index) => older[Math.floor((index * (older.length - 1)) / 249)]),
    ...merged.slice(-250),
  ];
}

interface RaceSpoolAckEntry {
  raceId: string;
  ackedSpoolIds: string[];
  ackedWalMaxSeq: number;
  transferredCount: number;
  lastSnapshotSignature?: string;
  transferredAt: string;
}

const spoolTransferAckByRace: Record<string, RaceSpoolAckEntry> = loadJsonStore<RaceSpoolAckEntry>(
  SPOOL_TRANSFER_ACK_FILE,
  "[Local Server DB SpoolAck]",
);
const spoolAckIdSets = new Map<string, Set<string>>();
for (const [raceId, entry] of Object.entries(spoolTransferAckByRace)) {
  const ids = Array.isArray(entry.ackedSpoolIds)
    ? entry.ackedSpoolIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  spoolAckIdSets.set(raceId, new Set(ids));
}
const persistSpoolTransferAck = createSerializedStorePersister(
  SPOOL_TRANSFER_ACK_FILE,
  () => spoolTransferAckByRace,
  false,
);

let waveStarts: Record<string, Record<string, string>> = loadJsonStore<Record<string, string>>(WAVE_STARTS_DB_FILE, "[Local Server DB WaveStarts]");
const persistWaveStarts = createSerializedStorePersister(WAVE_STARTS_DB_FILE, () => waveStarts, true);
async function saveWaveStartsDB(): Promise<void> {
  await persistWaveStarts();
}

let waveTimingSettingsStore: Record<string, Record<string, WaveTimingSettings>> = loadJsonStore<Record<string, WaveTimingSettings>>(WAVE_TIMING_SETTINGS_DB_FILE, "[Local Server DB WaveTimingSettings]");

type WaveTimingSettingsWalEntry = {
  raceId: string;
  waveKey: string;
  settings: WaveTimingSettings;
};

if (fs.existsSync(WAVE_TIMING_SETTINGS_WAL_FILE)) {
  try {
    const walRaw = fs.readFileSync(WAVE_TIMING_SETTINGS_WAL_FILE, 'utf8');
    let replayedOps = 0;
    for (const line of walRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (!isPlainRecord(parsed) || !isValidRecordId(parsed.raceId, 128) || typeof parsed.waveKey !== 'string' || !parsed.waveKey.trim() || !isPlainRecord(parsed.settings)) continue;
        const raceId = parsed.raceId;
        const waveKey = parsed.waveKey.trim();
        if (FORBIDDEN_IDS.has(waveKey)) continue;
        const existingRaceMap = waveTimingSettingsStore[raceId] || {};
        existingRaceMap[waveKey] = resolveWaveTimingSettings({ waveTimingSettings: { [waveKey]: parsed.settings as unknown as WaveTimingSettings } }, waveKey);
        waveTimingSettingsStore[raceId] = existingRaceMap;
        replayedOps += 1;
      } catch {
        // Ignore truncated trailing WAL line
      }
    }
    if (replayedOps > 0) {
      console.log(`[Local Server WAL WaveTimingSettings] Replayed ${replayedOps} settings operations.`);
    }
  } catch (err) {
    console.warn('[Local Server WAL WaveTimingSettings] Failed to replay WAL:', err);
  }
}

const persistWaveTimingSettings = createSerializedStorePersister(WAVE_TIMING_SETTINGS_DB_FILE, () => waveTimingSettingsStore, true);
async function saveWaveTimingSettingsDB(): Promise<void> {
  await persistWaveTimingSettings();
}
async function appendWaveTimingSettingsWalLocked(entry: WaveTimingSettingsWalEntry): Promise<void> {
  await fs.promises.appendFile(WAVE_TIMING_SETTINGS_WAL_FILE, `${JSON.stringify(entry)}\n`, 'utf8');
  await saveWaveTimingSettingsDB();
}

function createSerializedStorePersister(
  filePath: string,
  getData: () => unknown,
  pretty = false,
): () => Promise<void> {
  let queue: Promise<void> = Promise.resolve();
  return () => {
    const serialized = pretty ? JSON.stringify(getData(), null, 2) : JSON.stringify(getData());
    const next = queue.then(() => writeSerializedAtomicAsync(filePath, serialized));
    queue = next.catch(() => undefined);
    return next;
  };
}

const persistOrders = createSerializedStorePersister(DB_FILE, () => orders, true);
async function saveDB(): Promise<void> {
  try {
    await persistOrders();
  } catch (err) {
    console.error("[Local Server DB] Write failed:", err);
    throw err;
  }
}

// Load initial chip reads (timing checkpoint scans - manual today, RFID bridge later)
let chipReads: Record<string, ChipRead> = loadJsonStore<ChipRead>(CHIP_READS_DB_FILE, "[Local Server DB ChipReads]");

type ChipReadWalEntry =
  | { op: 'upsert'; record: ChipRead }
  | { op: 'delete'; id: string }
  | { op: 'reset' };

if (fs.existsSync(CHIP_READS_WAL_FILE)) {
  try {
    const walRaw = fs.readFileSync(CHIP_READS_WAL_FILE, 'utf8');
    let replayedOps = 0;
    for (const line of walRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (!isPlainRecord(parsed)) continue;
        if (parsed.op === 'reset') {
          chipReads = {};
          replayedOps += 1;
        } else if (parsed.op === 'delete' && isValidRecordId(parsed.id)) {
          delete chipReads[parsed.id];
          replayedOps += 1;
        } else if (parsed.op === 'upsert' && isPlainRecord(parsed.record) && isValidRecordId(parsed.record.id)) {
          chipReads[parsed.record.id] = stripPrototypeKeys(parsed.record) as unknown as ChipRead;
          replayedOps += 1;
        }
      } catch {
        // Ignore partial trailing WAL line after an unexpected power loss.
      }
    }
    if (replayedOps > 0) {
      console.log(`[Local Server DB ChipReads] Replayed ${replayedOps} WAL operation(s).`);
    }
  } catch (err) {
    console.warn("[Local Server DB ChipReads] Failed reading WAL:", err);
  }
}

let chipReadCount = Object.keys(chipReads).length;
let chipReadsVersion = 1;
const persistChipReads = createSerializedStorePersister(CHIP_READS_DB_FILE, () => chipReads, false);
let chipReadWalUncompactedCount = 0;
let chipReadCompactTimer: NodeJS.Timeout | null = null;
let chipReadCompactionInFlight = false;

function saveChipReadsDBNowSync(): void {
  if (chipReadCompactTimer) {
    clearTimeout(chipReadCompactTimer);
    chipReadCompactTimer = null;
  }
  try {
    writeJsonAtomicSync(CHIP_READS_DB_FILE, JSON.stringify(chipReads));
    if (fs.existsSync(CHIP_READS_WAL_FILE)) {
      fs.writeFileSync(CHIP_READS_WAL_FILE, '', 'utf8');
    }
    chipReadWalUncompactedCount = 0;
  } catch (err) {
    console.error("[Local Server DB] Chip reads shutdown write failed:", err);
  }
}

async function compactChipReadsStore(): Promise<void> {
  if (chipReadCompactionInFlight) return;
  chipReadCompactionInFlight = true;
  try {
    await withChipReadsLock(async () => {
      if (chipReadWalUncompactedCount === 0) return;
      await persistChipReads();
      await fs.promises.writeFile(CHIP_READS_WAL_FILE, '', 'utf8');
      chipReadWalUncompactedCount = 0;
    });
  } catch (err) {
    console.error("[Local Server DB] Chip reads compaction failed:", err);
  } finally {
    chipReadCompactionInFlight = false;
  }
}

async function appendChipReadsWalLocked(entries: ChipReadWalEntry[]): Promise<void> {
  if (entries.length === 0) return;
  try {
    const st = await fs.promises.stat(CHIP_READS_DB_FILE);
    if (st.isDirectory()) {
      throw new Error('Chip reads DB path is a directory, not a file.');
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }
  const payload = entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
  await fs.promises.appendFile(CHIP_READS_WAL_FILE, payload, 'utf8');
  chipReadWalUncompactedCount += entries.length;
  if (chipReadWalUncompactedCount >= 1000) {
    void compactChipReadsStore();
  } else if (!chipReadCompactTimer) {
    chipReadCompactTimer = setTimeout(() => {
      chipReadCompactTimer = null;
      void compactChipReadsStore();
    }, 30_000);
    chipReadCompactTimer.unref?.();
  }
}

// Keep a small, durable hand-off queue between the Windows reader process and
// the signed-in browser.  Events are pruned regularly so old race-day traffic
// cannot be replayed on a later race.
let rfidEvents: Record<string, RfidBridgeEvent> = loadJsonStore<RfidBridgeEvent>(RFID_EVENTS_DB_FILE, "[RFID Bridge]");
if (fs.existsSync(RFID_EVENTS_WAL_FILE)) {
  try {
    const walRaw = fs.readFileSync(RFID_EVENTS_WAL_FILE, 'utf8');
    let recoveredFromWal = 0;
    for (const line of walRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (isPlainRecord(parsed) && isValidRecordId(parsed.id)) {
          rfidEvents[parsed.id] = stripPrototypeKeys(parsed) as unknown as RfidBridgeEvent;
          recoveredFromWal += 1;
        }
      } catch {
        // Ignore partial trailing WAL line after an unexpected power loss.
      }
    }
    if (recoveredFromWal > 0) {
      console.log(`[RFID Bridge] Replayed ${recoveredFromWal} event(s) from WAL.`);
    }
  } catch (err) {
    console.warn("[RFID Bridge] Failed reading WAL:", err);
  }
}

let nextRfidServerSeq = 1;
for (const event of Object.values(rfidEvents)) {
  if (typeof event.receivedAtMs !== 'number' || !Number.isFinite(event.receivedAtMs)) {
    const parsed = Date.parse(event.receivedAt);
    event.receivedAtMs = Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof event.serverSeq === 'number' && Number.isSafeInteger(event.serverSeq) && event.serverSeq >= nextRfidServerSeq) {
    nextRfidServerSeq = event.serverSeq + 1;
  }
}
for (const event of Object.values(rfidEvents)) {
  if (typeof event.serverSeq !== 'number' || !Number.isSafeInteger(event.serverSeq) || event.serverSeq <= 0) {
    event.serverSeq = nextRfidServerSeq;
    nextRfidServerSeq += 1;
  }
}

function eventReceivedMs(event: RfidBridgeEvent): number {
  if (typeof event.receivedAtMs === 'number' && Number.isFinite(event.receivedAtMs)) {
    return event.receivedAtMs;
  }
  const parsed = Date.parse(event.receivedAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

let rfidEventsOrdered: RfidBridgeEvent[] = Object.values(rfidEvents)
  .sort((a, b) => (a.serverSeq ?? 0) - (b.serverSeq ?? 0) || eventReceivedMs(a) - eventReceivedMs(b) || a.id.localeCompare(b.id));
let rfidEventCount = rfidEventsOrdered.length;

function lowerBoundRfidAfterSeq(ordered: RfidBridgeEvent[], afterSeq: number): number {
  let lo = 0;
  let hi = ordered.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((ordered[mid].serverSeq ?? 0) <= afterSeq) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

const RFID_PRUNE_INTERVAL_MS = 30_000;
let lastRfidPruneAtMs = 0;

function pruneRfidEvents(force = false): void {
  const now = Date.now();
  if (!force && now - lastRfidPruneAtMs < RFID_PRUNE_INTERVAL_MS) {
    return;
  }
  lastRfidPruneAtMs = now;
  const oldestAllowed = now - 12 * 60 * 60 * 1000;
  let prunedAny = false;
  for (const [id, event] of Object.entries(rfidEvents)) {
    const ms = eventReceivedMs(event);
    if (ms <= 0 || ms < oldestAllowed) {
      delete rfidEvents[id];
      prunedAny = true;
    }
  }
  if (prunedAny) {
    rfidEventsOrdered = rfidEventsOrdered.filter((ev) => Object.hasOwn(rfidEvents, ev.id));
    rfidEventCount = rfidEventsOrdered.length;
  }
}

function evictOldestRfidEventsLocked(requiredFreeSlots: number): void {
  const excess = rfidEventCount + requiredFreeSlots - MAX_RFID_EVENTS;
  if (excess <= 0) return;
  let removed = 0;
  let cutIndex = 0;
  while (cutIndex < rfidEventsOrdered.length && removed < excess) {
    const ev = rfidEventsOrdered[cutIndex];
    cutIndex += 1;
    if (Object.hasOwn(rfidEvents, ev.id)) {
      delete rfidEvents[ev.id];
      removed += 1;
    }
  }
  if (cutIndex > 0) {
    rfidEventsOrdered.splice(0, cutIndex);
    rfidEventCount = Math.max(0, rfidEventCount - removed);
  }
}

const persistRfidEvents = createSerializedStorePersister(RFID_EVENTS_DB_FILE, () => rfidEvents, false);
let rfidWalUncompactedCount = 0;
let rfidCompactTimer: NodeJS.Timeout | null = null;
let rfidCompactionInFlight = false;

function saveRfidEventsDBNowSync(): void {
  if (rfidCompactTimer) {
    clearTimeout(rfidCompactTimer);
    rfidCompactTimer = null;
  }
  try {
    pruneRfidEvents(true);
    writeJsonAtomicSync(RFID_EVENTS_DB_FILE, JSON.stringify(rfidEvents));
    if (fs.existsSync(RFID_EVENTS_WAL_FILE)) {
      fs.writeFileSync(RFID_EVENTS_WAL_FILE, '', 'utf8');
    }
    rfidWalUncompactedCount = 0;
  } catch (err) {
    console.error("[RFID Bridge] Event queue shutdown write failed:", err);
  }
}

function appendRfidEventsWalLocked(newEvents: RfidBridgeEvent[]): Promise<void> {
  if (newEvents.length === 0) return Promise.resolve();
  const payload = newEvents.map((ev) => JSON.stringify(ev)).join('\n') + '\n';
  return fs.promises.appendFile(RFID_EVENTS_WAL_FILE, payload, 'utf8').then(() => {
    rfidWalUncompactedCount += newEvents.length;
    if (rfidWalUncompactedCount >= 25_000) {
      void compactRfidEventsStore();
    } else if (!rfidCompactTimer) {
      rfidCompactTimer = setTimeout(() => {
        rfidCompactTimer = null;
        void compactRfidEventsStore();
      }, 30_000);
      rfidCompactTimer.unref?.();
    }
  });
}

async function compactRfidEventsStore(): Promise<void> {
  if (rfidCompactionInFlight) return;
  rfidCompactionInFlight = true;
  try {
    await withRfidEventsLock(async () => {
      if (rfidWalUncompactedCount === 0) return;
      pruneRfidEvents(true);
      await persistRfidEvents();
      await fs.promises.writeFile(RFID_EVENTS_WAL_FILE, '', 'utf8');
      rfidWalUncompactedCount = 0;
    });
  } catch (err) {
    console.error("[RFID Bridge] Event queue compaction failed:", err);
  } finally {
    rfidCompactionInFlight = false;
  }
}

const SESSION_CACHE_TTL_MS = Math.max(0, Number(process.env.RACEPULSE_SESSION_CACHE_MS ?? 5000) || 0);
const UPSTREAM_OUTAGE_WINDOW_MS = 15_000;
let lastUpstreamOutageAtMs = 0;
const sessionCache = new Map<string, { expiresAt: number; session: Record<string, unknown> }>();
const offlineSessionGraceCache = new Map<string, { expiresAt: number; session: Record<string, unknown> }>();
const revokedUids = new Map<string, number>();
const sessionInFlight = new Map<string, Promise<{ status: number; ok: boolean; session?: Record<string, unknown>; authMode?: 'online' | 'offline-lease'; leaseToken?: string }>>();

function isUidRevoked(uid: unknown): boolean {
  if (typeof uid !== 'string' || !uid) return true;
  const revokedAt = revokedUids.get(uid);
  if (!revokedAt) return false;
  if (Date.now() - revokedAt > OFFLINE_SESSION_GRACE_MS) {
    revokedUids.delete(uid);
    return false;
  }
  return true;
}

function signLanLease(session: Record<string, unknown>): { token: string; expiresAt: number } | null {
  if (OFFLINE_SESSION_GRACE_MS <= 0 || typeof session.uid !== 'string' || !session.uid) return null;
  const nowMs = Date.now();
  const exp = nowMs + OFFLINE_SESSION_GRACE_MS;
  const claims = {
    uid: session.uid,
    permissions: isPlainRecord(session.permissions) ? session.permissions : {},
    scope: typeof session.scope === 'string' ? session.scope : 'owned-assigned',
    allowedRaceIds: Array.isArray(session.allowedRaceIds) ? session.allowedRaceIds : [],
    authority: session.authority === true,
    ownSplits: Array.isArray(session.ownSplits) ? session.ownSplits : undefined,
    iat: nowMs,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', LAN_LEASE_SECRET).update(payloadB64).digest('base64url');
  return { token: `${payloadB64}.${sigB64}`, expiresAt: exp };
}

function verifyLanLease(token: string | undefined): Record<string, unknown> | null {
  if (!token || typeof token !== 'string' || OFFLINE_SESSION_GRACE_MS <= 0) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64 || payloadB64.length > 16384) return null;
  const expectedSig = crypto.createHmac('sha256', LAN_LEASE_SECRET).update(payloadB64).digest('base64url');
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.byteLength !== b.byteLength || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as unknown;
    if (!isPlainRecord(parsed) || typeof parsed.uid !== 'string' || !parsed.uid) return null;
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp) || parsed.exp <= Date.now()) return null;
    const iat = typeof parsed.iat === 'number' ? parsed.iat : 0;
    const revokedAt = revokedUids.get(parsed.uid);
    if (revokedAt && iat <= revokedAt) return null;
    return stripPrototypeKeys(parsed);
  } catch {
    return null;
  }
}

function evictSessionsForBearerAndLease(bearerHash: string | null, leaseSession: Record<string, unknown> | null, sessionFromGrace: Record<string, unknown> | null): void {
  if (bearerHash) {
    offlineSessionGraceCache.delete(bearerHash);
  }
  const uidsToRevoke = new Set<string>();
  if (typeof leaseSession?.uid === 'string') uidsToRevoke.add(leaseSession.uid);
  if (typeof sessionFromGrace?.uid === 'string') uidsToRevoke.add(sessionFromGrace.uid);
  if (uidsToRevoke.size > 0) {
    const nowMs = Date.now();
    for (const uid of uidsToRevoke) {
      revokedUids.set(uid, nowMs);
    }
    for (const [k, v] of sessionCache) {
      if (typeof v.session?.uid === 'string' && uidsToRevoke.has(v.session.uid)) sessionCache.delete(k);
    }
    for (const [k, v] of offlineSessionGraceCache) {
      if (typeof v.session?.uid === 'string' && uidsToRevoke.has(v.session.uid)) offlineSessionGraceCache.delete(k);
    }
  }
}

async function resolveAccessSession(
  endpoint: string,
  bearer: string | undefined,
  scanningRaceId?: string,
  lanLeaseToken?: string,
) {
  const bearerHash = bearer ? crypto.createHash('sha256').update(bearer).digest('hex') : null;
  const key = bearer ? crypto.createHash('sha256').update(`${bearer}|${scanningRaceId || ''}`).digest('hex') : null;
  const parsedLease = verifyLanLease(lanLeaseToken);

  if (key && SESSION_CACHE_TTL_MS > 0) {
    const cached = sessionCache.get(key);
    if (cached && cached.expiresAt > Date.now() && !isUidRevoked(cached.session.uid)) {
      const minted = signLanLease(cached.session);
      return { status: 200, ok: true, session: cached.session, authMode: 'online' as const, leaseToken: minted?.token };
    }
    if (cached) sessionCache.delete(key);
  }

  if (!bearer) {
    if (!parsedLease || isUidRevoked(parsedLease.uid)) {
      return { status: 401, ok: false };
    }
    const nowMs = Date.now();
    if (nowMs - lastUpstreamOutageAtMs <= UPSTREAM_OUTAGE_WINDOW_MS) {
      return { status: 200, ok: true, session: parsedLease, authMode: 'offline-lease' as const };
    }
    // Probe upstream reachability before trusting an offline-only LAN lease so a
    // revoked actor cannot skip online ID-token revocation by omitting Bearer.
    try {
      const probe = await fetch(`${endpoint}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(2500),
      });
      if (probe.status < 500) {
        lastUpstreamOutageAtMs = 0;
        return { status: 401, ok: false };
      }
      lastUpstreamOutageAtMs = Date.now();
      return { status: 200, ok: true, session: parsedLease, authMode: 'offline-lease' as const };
    } catch {
      lastUpstreamOutageAtMs = Date.now();
      return { status: 200, ok: true, session: parsedLease, authMode: 'offline-lease' as const };
    }
  }

  const existingFlight = key ? sessionInFlight.get(key) : undefined;
  if (existingFlight) return existingFlight;

  const promise = (async () => {
    let upstreamStatus = 0;
    try {
      const response = await fetch(`${endpoint}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: bearer },
        body: JSON.stringify(scanningRaceId ? { scanningRaceId } : {}),
        signal: AbortSignal.timeout(4500),
      });
      upstreamStatus = response.status;
      if (response.status < 500) {
        lastUpstreamOutageAtMs = 0;
      } else {
        lastUpstreamOutageAtMs = Date.now();
      }
      if (response.ok) {
        const session = (await response.json()) as Record<string, unknown>;
        if (typeof session.uid === 'string') {
          revokedUids.delete(session.uid);
        }
        const nowMs = Date.now();
        if (key && SESSION_CACHE_TTL_MS > 0) {
          if (sessionCache.size > 2000) {
            for (const [k, v] of sessionCache) {
              if (v.expiresAt <= nowMs) sessionCache.delete(k);
            }
            if (sessionCache.size > 2000) sessionCache.clear();
          }
          sessionCache.set(key, { expiresAt: nowMs + SESSION_CACHE_TTL_MS, session });
        }
        if (bearerHash && OFFLINE_SESSION_GRACE_MS > 0) {
          if (offlineSessionGraceCache.size > 2000) {
            for (const [k, v] of offlineSessionGraceCache) {
              if (v.expiresAt <= nowMs) offlineSessionGraceCache.delete(k);
            }
            if (offlineSessionGraceCache.size > 2000) offlineSessionGraceCache.clear();
          }
          offlineSessionGraceCache.set(bearerHash, { expiresAt: nowMs + OFFLINE_SESSION_GRACE_MS, session });
        }
        const minted = signLanLease(session);
        return { status: 200, ok: true, session, authMode: 'online' as const, leaseToken: minted?.token };
      }
      if (response.status === 401 || response.status === 403) {
        const prevGrace = bearerHash ? offlineSessionGraceCache.get(bearerHash)?.session || null : null;
        evictSessionsForBearerAndLease(bearerHash, parsedLease, prevGrace);
        return { status: response.status, ok: false };
      }
    } catch {
      upstreamStatus = 503;
      lastUpstreamOutageAtMs = Date.now();
    }

    // Upstream cloud authorization unreachable or 5xx: fall back to previously verified LAN grace/lease.
    if (bearerHash && OFFLINE_SESSION_GRACE_MS > 0) {
      const grace = offlineSessionGraceCache.get(bearerHash);
      if (grace && grace.expiresAt > Date.now() && !isUidRevoked(grace.session.uid)) {
        const minted = signLanLease(grace.session);
        return { status: 200, ok: true, session: grace.session, authMode: 'offline-lease' as const, leaseToken: minted?.token };
      }
    }
    if (parsedLease) {
      return { status: 200, ok: true, session: parsedLease, authMode: 'offline-lease' as const };
    }
    return { status: upstreamStatus >= 500 ? 503 : (upstreamStatus || 503), ok: false };
  })().finally(() => {
    if (key) sessionInFlight.delete(key);
  });

  if (key) sessionInFlight.set(key, promise);
  return promise;
}

async function startServer() {
  const app = express();
  const allowedOrigins = parseAllowedOrigins();
  const lanLimiter = requestGuard.createMemoryLimiter({ maxEntries: 10_000 });
  const bridgeHmacVerifier = requestGuard.createBridgeHmacVerifier();
  if (process.env.RACEPULSE_TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
  }
  app.disable("x-powered-by");

  const clientIpOf = (req: express.Request) => requestGuard.normalizeIpBucket(req.ip || req.socket.remoteAddress || 'unknown');
  const sendRateLimitExceeded = (res: express.Response, retryAfter: number, message: string) => {
    res.setHeader('Retry-After', String(Math.max(1, retryAfter)));
    return res.status(429).json({ error: message, retryAfter: Math.max(1, retryAfter) });
  };

  // Correlation ID & structured API access log (no secrets/tokens/bodies)
  app.use((req, res, next) => {
    const incomingId = req.get('X-Request-Id');
    const requestId = incomingId && /^[a-zA-Z0-9._:-]{4,64}$/.test(incomingId) ? incomingId : crypto.randomUUID();
    const startedAt = Date.now();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=(self), payment=(self), usb=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    res.setHeader("X-XSS-Protection", "0");
    if (req.secure) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    }
    if (req.path.startsWith("/api")) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
      res.on('finish', () => {
        if (req.path === '/api/health' && res.statusCode < 400) return;
        console.log(JSON.stringify({
          ts: new Date().toISOString(),
          level: res.statusCode >= 500 ? 'error' : 'info',
          requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Date.now() - startedAt,
        }));
      });
    }
    next();
  });

  // Asynchronous gzip compression for JSON API payloads > 1 KiB
  app.use('/api', (req, res, next) => {
    const acceptEncoding = String(req.get('Accept-Encoding') || '');
    if (!/\bgzip\b/i.test(acceptEncoding)) {
      next();
      return;
    }
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      const json = JSON.stringify(body);
      if (json === undefined) {
        return origJson(body);
      }
      const payload = Buffer.from(json, 'utf-8');
      if (payload.byteLength < 1024 || res.headersSent || res.writableEnded || res.destroyed) {
        if (!res.headersSent && !res.writableEnded && !res.destroyed) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.send(payload);
        }
        return origJson(body);
      }
      void gzipAsync(payload)
        .then((compressed) => {
          if (res.headersSent || res.writableEnded || res.destroyed) return;
          res.setHeader('Content-Encoding', 'gzip');
          res.vary('Accept-Encoding');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.send(compressed);
        })
        .catch(() => {
          if (!res.headersSent && !res.writableEnded && !res.destroyed) origJson(body);
        });
      return res;
    }) as express.Response['json'];
    next();
  });

  // Global per-IP flood guard (protects SPA & static routes from tight request storms)
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS') {
      next();
      return;
    }
    const isBridgePost = (req.path === '/api/rfid-events' || req.path === '/api/rfid-events/batch') && req.method === 'POST';
    const ip = clientIpOf(req);
    const globalKey = isBridgePost ? `global_bridge:${ip}` : `global:${ip}`;
    const limitCheck = lanLimiter.consume(globalKey, {
      limit: isBridgePost ? 10_000 : 3_000,
      windowMs: 60 * 1000,
      penaltyMultiplier: 1.5,
    });
    if (!limitCheck.allowed) {
      if (req.path.startsWith('/api')) {
        sendRateLimitExceeded(res, limitCheck.retryAfter, 'Too many requests. Please slow down briefly.');
        return;
      }
      res.setHeader('Retry-After', String(Math.max(1, limitCheck.retryAfter)));
      res.status(429).send('Too many requests. Please retry shortly.');
      return;
    }
    next();
  });

  // Allow bounded JSON payloads and preserve rawBody for HMAC verification.
  // Skip /_dev-functions/communityApi/* in non-production so GPS track uploads up to 2.5 MB
  // are parsed by the dev-proxy body parser without relaxing the 64kb LAN cap.
  const defaultJsonParser = express.json({
    limit: "64kb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  });
  const batchJsonParser = express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  });
  const mediaNormalizeJsonParser = express.json({
    limit: "7mb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  });
  const spoolJsonParser = express.json({
    limit: "512kb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  });
  app.use((req, res, next) => {
    if (req.path.startsWith(`${DEV_FUNCTIONS_PROXY_PREFIX}/communityApi/`)) {
      next();
      return;
    }
    if (req.path === '/api/media/normalize') {
      mediaNormalizeJsonParser(req, res, next);
      return;
    }
    if (
      req.path === '/api/bridge/spool/summary'
      || req.path === '/api/bridge/spool/events'
      || req.path === '/api/bridge/spool/ack'
    ) {
      spoolJsonParser(req, res, next);
      return;
    }
    if (req.path === '/api/rfid-events/batch' || req.path === '/api/chip-reads/batch') {
      batchJsonParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });

  // Scoped CORS Headers (hosted domains, Capacitor localhost, and private RFC1918 LAN terminals)
  app.use((req, res, next) => {
    const origin = req.get("Origin");
    if (origin) {
      if (!isAllowedCorsOrigin(origin, allowedOrigins)) {
        if (req.method === "OPTIONS") {
          res.sendStatus(403);
          return;
        }
        if ((req.path.startsWith('/api') || req.path.startsWith(`${DEV_FUNCTIONS_PROXY_PREFIX}/`)) && req.method !== 'GET' && req.method !== 'HEAD') {
          requestGuard.logSecurityEvent({
            event: 'lan_cors_origin_rejected',
            decision: 'deny',
            route: req.path,
            requestId: String(res.locals.requestId || ''),
            status: 403,
            code: 'cors_origin_denied',
            ipBucket: clientIpOf(req),
          });
          res.status(403).json({ error: 'Origin is not allowed.' });
          return;
        }
        next();
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.vary("Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-RacePulse-Bridge-Key, X-RacePulse-Bridge-Timestamp, X-RacePulse-Bridge-Nonce, X-RacePulse-Bridge-Signature, X-RacePulse-Lan-Lease, X-RacePulse-Test-Mode, X-Firebase-AppCheck, X-Turnstile-Token, Idempotency-Key, X-Request-Id");
      res.setHeader("Access-Control-Expose-Headers", "Retry-After, X-Request-Id, X-RacePulse-Lan-Lease, X-RacePulse-Auth-Mode");
    }
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  const sanitizeBridgeText = (value: unknown, maxLen: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim().slice(0, maxLen);
    return trimmed ? trimmed : undefined;
  };
  const sanitizeBridgeCount = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.min(1_000_000, Math.floor(n)) : 0;
  };
  const sanitizeBridgeSummaryInput = (raceId: string, raw: Record<string, unknown>): BridgeRaceSummary => {
    const allowedStatus = new Set(['setup', 'upcoming', 'armed', 'live', 'completed']);
    const rawStatus = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : '';
    const waveClocks: BridgeRaceWaveClock[] = [];
    if (Array.isArray(raw.waveClocks)) {
      for (const item of raw.waveClocks.slice(0, 16)) {
        if (!isPlainRecord(item)) continue;
        const label = sanitizeBridgeText(item.label, 48);
        if (!label) continue;
        waveClocks.push({
          label,
          state: sanitizeBridgeText(item.state, 24) || 'standby',
          elapsedLabel: sanitizeBridgeText(item.elapsedLabel, 24) || '00:00:00',
        });
      }
    }
    let counts: BridgeRaceSummaryCounts | undefined;
    if (isPlainRecord(raw.counts)) {
      counts = {
        registered: sanitizeBridgeCount(raw.counts.registered),
        checkedIn: sanitizeBridgeCount(raw.counts.checkedIn),
        started: sanitizeBridgeCount(raw.counts.started),
        onCourse: sanitizeBridgeCount(raw.counts.onCourse),
        finished: sanitizeBridgeCount(raw.counts.finished),
        flagged: sanitizeBridgeCount(raw.counts.flagged),
      };
    }
    const rawReaderProfile = typeof raw.readerProfile === 'string' ? raw.readerProfile.trim().toLowerCase() : '';
    const readerProfile = rawReaderProfile === 'start' || rawReaderProfile === 'finish' ? rawReaderProfile : undefined;
    let waveTimingSettings: Record<string, WaveTimingSettings> | undefined;
    if (isPlainRecord(raw.waveTimingSettings)) {
      const cleaned: Record<string, WaveTimingSettings> = {};
      for (const [k, v] of Object.entries(raw.waveTimingSettings).slice(0, 32)) {
        const key = k.trim().slice(0, 80);
        if (!key || FORBIDDEN_IDS.has(key) || !isPlainRecord(v)) continue;
        cleaned[key] = resolveWaveTimingSettings({ waveTimingSettings: { [key]: v as unknown as WaveTimingSettings } }, key);
      }
      if (Object.keys(cleaned).length > 0) waveTimingSettings = cleaned;
    }
    return {
      raceId,
      ...(sanitizeBridgeText(raw.raceName, 160) ? { raceName: sanitizeBridgeText(raw.raceName, 160) } : {}),
      ...(allowedStatus.has(rawStatus) ? { status: rawStatus } : {}),
      ...(sanitizeBridgeText(raw.activeCheckpoint, 80) ? { activeCheckpoint: sanitizeBridgeText(raw.activeCheckpoint, 80) } : {}),
      ...(sanitizeBridgeText(raw.operatorLabel, 80) ? { operatorLabel: sanitizeBridgeText(raw.operatorLabel, 80) } : {}),
      ...(readerProfile ? { readerProfile } : {}),
      ...(waveTimingSettings ? { waveTimingSettings } : {}),
      ...(waveClocks.length > 0 ? { waveClocks } : {}),
      ...(counts ? { counts } : {}),
      updatedAt: new Date().toISOString(),
    };
  };

  const bridgeBindingFingerprint = (summary: BridgeRaceSummary): string => {
    const { updatedAt: _ignoredUpdatedAt, ...stableFields } = summary;
    return JSON.stringify(stableFields);
  };

  let runtimeBridgeRaceId = '';
  let runtimeBridgeSummary: BridgeRaceSummary | null = null;
  let lastPersistedBridgeBindingFingerprint = '';
  if (!process.env.RACEPULSE_BRIDGE_RACE_ID && fs.existsSync(BRIDGE_RACE_BINDING_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(BRIDGE_RACE_BINDING_FILE, 'utf8')) as Record<string, unknown>;
      if (isPlainRecord(saved) && isValidRecordId(saved.raceId, 128)) {
        runtimeBridgeRaceId = saved.raceId;
        runtimeBridgeSummary = sanitizeBridgeSummaryInput(saved.raceId, saved);
        if (typeof saved.updatedAt === 'string') runtimeBridgeSummary.updatedAt = saved.updatedAt;
        lastPersistedBridgeBindingFingerprint = bridgeBindingFingerprint(runtimeBridgeSummary);
      }
    } catch {
      // Ignore corrupt persisted race binding and wait for Timing Console bind.
    }
  }
  const persistBridgeBindingIfChanged = (summary: BridgeRaceSummary) => {
    if (process.env.RACEPULSE_BRIDGE_RACE_ID) return;
    const nextFingerprint = bridgeBindingFingerprint(summary);
    if (nextFingerprint === lastPersistedBridgeBindingFingerprint && fs.existsSync(BRIDGE_RACE_BINDING_FILE)) {
      return;
    }
    try {
      writeJsonAtomicSync(BRIDGE_RACE_BINDING_FILE, JSON.stringify(summary));
      lastPersistedBridgeBindingFingerprint = nextFingerprint;
    } catch {
      // Non-fatal: in-memory race binding still succeeds.
    }
  };
  const getEffectiveBridgeRaceId = () => (process.env.RACEPULSE_BRIDGE_RACE_ID || runtimeBridgeRaceId || '').trim();
  const getEffectiveBridgeSummary = (): BridgeRaceSummary => {
    const effectiveId = getEffectiveBridgeRaceId();
    if (runtimeBridgeSummary && runtimeBridgeSummary.raceId === effectiveId) {
      return runtimeBridgeSummary;
    }
    return {
      raceId: effectiveId,
      ...(effectiveId ? { status: 'setup' } : {}),
    };
  };

  const verifyBridgeKeyOrHmac = (req: express.Request): { ok: boolean; reason: string } => {
    const expected = process.env.RACEPULSE_BRIDGE_KEY || '';
    const requireHmac = process.env.RACEPULSE_BRIDGE_REQUIRE_HMAC === 'true';
    const hasHmacHeader = Boolean(req.get('X-RacePulse-Bridge-Signature'));
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? (req.method === 'GET' ? '' : JSON.stringify(req.body));
    if (hasHmacHeader || (requireHmac && req.method !== 'GET')) {
      const hmacRes = bridgeHmacVerifier.verify({
        secret: expected,
        rawBody,
        timestampHeader: req.get('X-RacePulse-Bridge-Timestamp'),
        nonceHeader: req.get('X-RacePulse-Bridge-Nonce'),
        signatureHeader: req.get('X-RacePulse-Bridge-Signature'),
      });
      return { ok: Boolean(hmacRes.ok), reason: hmacRes.reason || 'invalid_signature' };
    }
    const supplied = req.get('X-RacePulse-Bridge-Key') || '';
    const expectedBuf = Buffer.from(expected, 'utf8');
    const suppliedBuf = Buffer.from(supplied, 'utf8');
    const ok = expectedBuf.byteLength >= 32
      && suppliedBuf.byteLength === expectedBuf.byteLength
      && crypto.timingSafeEqual(suppliedBuf, expectedBuf);
    return { ok, reason: expectedBuf.byteLength < 32 ? 'bridge_unconfigured' : 'invalid_bridge_key' };
  };

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      service: 'racepulse-lan-hub',
      bridgeKeyLoaded: (process.env.RACEPULSE_BRIDGE_KEY || '').length >= 32,
      bridgeConfigured: Boolean((process.env.RACEPULSE_BRIDGE_KEY || '').length >= 32 && getEffectiveBridgeRaceId()),
      bridgeRaceId: getEffectiveBridgeRaceId() || undefined,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/readyz', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const probe = path.join(DATA_DIRECTORY, `.readyz.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      await fs.promises.writeFile(probe, 'ok', 'utf-8');
      await fs.promises.unlink(probe);
      res.json({ ready: true, service: 'racepulse-lan-hub', timestamp: new Date().toISOString() });
    } catch {
      res.status(503).json({ ready: false, error: 'Local persistence directory is not writable.' });
    }
  });

  app.get('/api/routes/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      service: 'racepulse-routes',
      engine: 'racepulse-geo-ph',
      fallbackEngine: 'ph-archipelago-grid',
      terrainModel: 'racepulse-ph-30m',
      imageryLayer: 'racepulse-ph-sat',
      coverage: 'Philippines',
      bounds: { west: 115.6, south: 4.1, east: 127.8, north: 21.6 },
      maxGpxBytes: 50 * 1024 * 1024,
      maxGpxPoints: 100000,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/tiles/manifest', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      country: 'Philippines',
      islandGroups: ['Luzon', 'Visayas', 'Mindanao'],
      bounds: { west: 115.6, south: 4.1, east: 127.8, north: 21.6 },
      terrainModel: 'racepulse-ph-30m',
      imageryLayer: 'racepulse-ph-sat',
      attribution: 'RacePulsePH Philippines Map',
      pilotCourses: [
        {
          id: 'cebu-highlands-trail-2026_21k',
          islandGroup: 'Visayas',
          province: 'Cebu',
          gpxFixture: '/fixtures/cebu-highlands-21k.gpx',
          zoomRange: 'z=12..16',
        },
        {
          id: 'bukidnon-kitanglad-trail-2026_32k',
          islandGroup: 'Mindanao',
          province: 'Bukidnon',
          gpxFixture: '/fixtures/bukidnon-kitanglad-32k.gpx',
          zoomRange: 'z=12..16',
        },
      ],
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api', async (req, res, next) => {
    const cleanSubpath = req.path.replace(/\/+$/, '') || '/';
    const route = '/api' + (cleanSubpath === '/' ? '' : cleanSubpath);
    const clientIp = clientIpOf(req);
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      if (!isPlainRecord(req.body)) {
        return res.status(400).json({ error: 'Expected a JSON object body.' });
      }
      try {
        req.body = requestGuard.stripPrototypePollution(req.body);
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid JSON payload.' });
      }
    }
    if ((route === '/api/rfid-events' || route === '/api/rfid-events/batch' || route === '/api/rfid-test-events') && req.method === 'POST') {
      const activeBridgeRace = getEffectiveBridgeRaceId();
      const verified = verifyBridgeKeyOrHmac(req);
      if (!verified.ok) {
        requestGuard.logSecurityEvent({
          event: 'rfid_bridge_rejected',
          decision: 'deny',
          route,
          requestId: String(res.locals.requestId || ''),
          status: 401,
          code: verified.reason,
          ipBucket: clientIpOf(req),
        });
        const badBridge = lanLimiter.consume(`bad_bridge:${clientIp}`, { limit: 15, windowMs: 5 * 60 * 1000, penaltyMultiplier: 2 });
        if (!badBridge.allowed) {
          return sendRateLimitExceeded(res, badBridge.retryAfter, 'Too many failed bridge authentication attempts.');
        }
        return res.status(401).json({ error: 'Bridge pairing is required.', code: verified.reason });
      }
      if (route !== '/api/rfid-test-events' && !activeBridgeRace) {
        return res.status(409).json({
          error: 'No active race is bound yet. Open a race in the Timing Console or enter Active Race ID in Timing Station.',
          code: 'bridge_race_unset',
        });
      }
      return next();
    }
    if (route === '/api/bridge/race-summary' && req.method === 'GET' && (req.get('X-RacePulse-Bridge-Key') || req.get('X-RacePulse-Bridge-Signature'))) {
      const verified = verifyBridgeKeyOrHmac(req);
      if (!verified.ok) {
        return res.status(401).json({ error: 'Bridge pairing is required.', code: verified.reason });
      }
      return next();
    }

    const isTimingWrite = (route === '/api/chip-reads' || route === '/api/chip-reads/batch' || route === '/api/wave-starts') && req.method === 'POST';
    const apiBucket = (
      route === '/api/rfid-events'
      || route === '/api/rfid-events/stream'
      || route === '/api/rfid-test-events/stream'
      || route === '/api/bridge/race-summary'
      || route === '/api/bridge/spool/summary'
      || route === '/api/bridge/spool/events'
    )
      ? 'rfid_get'
      : isTimingWrite
        ? 'timing_write'
        : req.method === 'GET'
          ? 'api_read'
          : 'api_write';
    const apiLimit = apiBucket === 'rfid_get' ? 600 : apiBucket === 'timing_write' ? 3000 : req.method === 'GET' ? 600 : 300;
    const rateRes = lanLimiter.consume(`${apiBucket}:${clientIp}`, {
      limit: apiLimit,
      windowMs: 60 * 1000,
      penaltyMultiplier: 1.5,
    });
    if (!rateRes.allowed) {
      return sendRateLimitExceeded(res, rateRes.retryAfter, 'Too many race-day API requests. Retrying after backoff.');
    }

    try {
      const rawBearer = req.get('Authorization');
      const bearer = rawBearer?.startsWith('Bearer ') ? rawBearer : undefined;
      const lanLeaseHeader = req.get('X-RacePulse-Lan-Lease');
      if (!bearer && !lanLeaseHeader) {
        const badBearer = lanLimiter.consume(`bad_auth:${clientIp}`, { limit: 30, windowMs: 5 * 60 * 1000, penaltyMultiplier: 2 });
        if (!badBearer.allowed) {
          return sendRateLimitExceeded(res, badBearer.retryAfter, 'Too many unauthenticated requests. Please wait.');
        }
        return res.status(401).json({ error: 'Sign in to use race-day services.' });
      }
      let endpoint: string;
      try {
        endpoint = requestGuard.validateTrustedEndpointUrl(
          process.env.RACEPULSE_ACCESS_API_URL || 'https://asia-southeast1-racepulseph.cloudfunctions.net/accessApi',
        );
      } catch {
        requestGuard.logSecurityEvent({
          event: 'untrusted_access_endpoint',
          decision: 'deny',
          route,
          requestId: String(res.locals.requestId || ''),
          status: 503,
          code: 'untrusted_endpoint',
        });
        return res.status(503).json({ error: 'Authorization endpoint configuration is invalid.' });
      }
      const scanningRaceId = route === '/api/chip-reads' && req.method === 'POST' && typeof req.body?.raceId === 'string'
        ? req.body.raceId
        : route === '/api/chip-reads/batch' && req.method === 'POST' && Array.isArray(req.body?.chipReads) && typeof req.body.chipReads[0]?.raceId === 'string'
          ? req.body.chipReads[0].raceId
          : undefined;
      const authResult = await resolveAccessSession(endpoint, bearer, scanningRaceId, lanLeaseHeader);
      if (!authResult.ok || !authResult.session) {
        if (authResult.status === 401 || authResult.status === 403) {
          const badAuth = lanLimiter.consume(`bad_auth:${clientIp}`, { limit: 30, windowMs: 5 * 60 * 1000, penaltyMultiplier: 2 });
          if (!badAuth.allowed) {
            return sendRateLimitExceeded(res, badAuth.retryAfter, 'Too many rejected authorization attempts. Please wait.');
          }
        }
        return res.status(authResult.status).json({ error: 'Current authorization could not be confirmed. Work remains queued.' });
      }
      const session = authResult.session;
      const resolvedAuthMode = authResult.authMode || 'online';
      res.setHeader('X-RacePulse-Auth-Mode', resolvedAuthMode);
      if (authResult.leaseToken) {
        res.setHeader('X-RacePulse-Lan-Lease', authResult.leaseToken);
      }

      const id = route.split('/').at(-1);
      const bodyId = typeof req.body?.id === 'string' ? req.body.id : undefined;
      if (req.method !== 'GET' && !route.endsWith('/reset')) {
        const candidateId = req.method === 'DELETE' ? id : bodyId;
        const maxIdLen = route.startsWith('/api/orders') ? 64 : 128;
        if (candidateId !== undefined && !isValidRecordId(candidateId, maxIdLen)) {
          return res.status(400).json({ error: 'Invalid record identifier.' });
        }
      }

      if (route === '/api/chip-reads/batch' && req.method === 'POST') {
        const batch = req.body?.chipReads;
        if (!Array.isArray(batch) || batch.length === 0 || batch.length > 250) {
          return res.status(400).json({ error: 'Expected chipReads array with 1 to 250 items.' });
        }
        for (const item of batch) {
          if (!isPlainRecord(item) || !isValidRecordId(item.id, 128)) {
            return res.status(400).json({ error: 'Invalid chip read record in batch.' });
          }
          const existingItem = ownRecord(chipReads, item.id);
          if (!lanPolicy.authorize(session, 'POST', route, item, existingItem)) {
            return res.status(403).json({ error: 'This action is disabled for your account or race.' });
          }
        }
        res.locals.accessSession = session;
        res.locals.authMode = resolvedAuthMode;
        return next();
      }

      const queryRaceId = typeof req.query.raceId === 'string' ? req.query.raceId : undefined;
      const bodyRaceId = typeof req.body?.raceId === 'string' ? req.body.raceId : undefined;
      const existing = route.startsWith('/api/orders')
        ? ownRecord(orders, id) || ownRecord(orders, bodyId)
        : route === '/api/wave-starts'
          ? ownRecord(waveStarts, queryRaceId || bodyRaceId)
          : route === '/api/wave-timing-settings'
            ? ownRecord(waveTimingSettingsStore, queryRaceId || bodyRaceId)
            : (route.startsWith('/api/test-runs/') || route === '/api/media/normalize' || route.startsWith('/api/live-positions'))
              ? undefined
              : ownRecord(chipReads, id) || ownRecord(chipReads, bodyId);
      if (!lanPolicy.authorize(session, req.method, route, { ...(isPlainRecord(req.body) ? req.body : {}), raceId: queryRaceId || req.body?.raceId }, existing)) return res.status(403).json({ error: 'This action is disabled for your account or race.' });
      res.locals.accessSession = session;
      res.locals.authMode = resolvedAuthMode;
      next();
    } catch { return res.status(503).json({ error: 'Authorization is unavailable. Captured scans remain queued.' }); }
  });

  app.post('/api/lan-session', (req, res) => {
    if (res.locals.authMode !== 'online') {
      res.status(503).json({ error: 'Online verification is required to issue or renew a LAN lease.' });
      return;
    }
    const session = res.locals.accessSession as Record<string, unknown>;
    const minted = signLanLease(session);
    if (!minted) {
      res.status(503).json({ error: 'Offline LAN lease is unavailable.' });
      return;
    }
    res.setHeader('X-RacePulse-Lan-Lease', minted.token);
    res.json({ leaseToken: minted.token, expiresAt: minted.expiresAt, uid: session.uid });
  });

  app.post('/api/bridge/bind-race', (req, res) => {
    const raceId = typeof req.body?.raceId === 'string' ? req.body.raceId.trim() : '';
    if (!isValidRecordId(raceId, 128)) {
      res.status(400).json({ error: 'Valid raceId is required.' });
      return;
    }
    const nextSummary = sanitizeBridgeSummaryInput(raceId, isPlainRecord(req.body) ? req.body : {});
    if (runtimeBridgeSummary && runtimeBridgeSummary.raceId === raceId) {
      // Preserve previously synced rich fields if a minimal { raceId } bind fires later.
      runtimeBridgeSummary = {
        ...runtimeBridgeSummary,
        ...nextSummary,
      };
    } else {
      runtimeBridgeSummary = nextSummary;
    }
    if (!process.env.RACEPULSE_BRIDGE_RACE_ID) {
      runtimeBridgeRaceId = raceId;
      persistBridgeBindingIfChanged(runtimeBridgeSummary);
    }
    res.json({
      success: true,
      bridgeRaceId: getEffectiveBridgeRaceId(),
      bridgeConfigured: (process.env.RACEPULSE_BRIDGE_KEY || '').length >= 32,
    });
  });

  app.get('/api/bridge/race-summary', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const summary = getEffectiveBridgeSummary();
    res.json({
      ...summary,
      bridgeConfigured: (process.env.RACEPULSE_BRIDGE_KEY || '').length >= 32 && Boolean(summary.raceId),
      localRfidEventsCount: rfidEventCount,
      localChipReadsCount: chipReadCount,
    });
  });

  // ========== READ-ONLY TIMING STATION SPOOL TRANSFER ==========
  // Lets Timing Console transfer queued scans directly from this Windows Timing
  // Station's local spool.ndjson / dead-letter.ndjson without connecting the
  // VF-787P reader and without ever deleting, compacting, or mutating spool files.
  const BRIDGE_SPOOL_DIR = (process.env.RACEPULSE_BRIDGE_SPOOL_DIR || '').trim()
    || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'RacePulseRfidBridge', 'spool') : '');
  const SPOOL_VALID_HEX_EPC_RE = /^[0-9A-F]{8,128}$/;
  const SPOOL_DIGITS_RE = /^\d{1,32}$/;
  const SPOOL_CACHE_IDLE_MS = 30_000;

  interface StationSpoolEvent {
    id: string;
    epc: string;
    raceId?: string;
    antenna: number;
    timestamp: string;
    readerSequence?: number;
    monotonicTicks?: string;
    monotonicFrequency?: string;
    clockSource?: string;
    fromDeadLetter?: boolean;
  }

  interface StationSpoolSnapshot {
    signature: string;
    cachedAtMs: number;
    spoolEvents: StationSpoolEvent[];
    deadLetterEvents: StationSpoolEvent[];
    spoolMalformed: number;
    deadLetterMalformed: number;
    fileBytes: number;
  }

  let stationSpoolCache: StationSpoolSnapshot | null = null;

  function parseStationSpoolLine(line: string, expectDeadLetterWrapper: boolean): StationSpoolEvent | null {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (!isPlainRecord(parsed)) return null;
      const target = expectDeadLetterWrapper && isPlainRecord(parsed.ev)
        ? parsed.ev
        : parsed;
      const rawEpc = typeof target.epc === 'string'
        ? target.epc
        : typeof target.Epc === 'string'
          ? target.Epc
          : '';
      const epc = rawEpc.trim().toUpperCase();
      if (!SPOOL_VALID_HEX_EPC_RE.test(epc)) return null;

      const rawTs = typeof target.timestamp === 'string'
        ? target.timestamp
        : typeof target.Timestamp === 'string'
          ? target.Timestamp
          : '';
      const timestamp = rawTs.trim();
      if (!timestamp || timestamp.length > 64 || Number.isNaN(Date.parse(timestamp))) return null;

      const rawRaceId = typeof target.raceId === 'string'
        ? target.raceId.trim()
        : typeof target.RaceId === 'string'
          ? target.RaceId.trim()
          : '';
      const raceId = rawRaceId && isValidRecordId(rawRaceId, 128) ? rawRaceId : undefined;

      const rawAnt = Number(target.antenna ?? target.Antenna);
      const antenna = Number.isInteger(rawAnt) && rawAnt >= 1 && rawAnt <= 8 ? rawAnt : 1;

      const rawSeq = target.readerSequence ?? target.ReaderSequence;
      const seqNum = rawSeq !== undefined ? Number(rawSeq) : Number.NaN;
      const readerSequence = Number.isSafeInteger(seqNum) && seqNum >= 0 ? seqNum : undefined;

      const rawId = typeof target.id === 'string'
        ? target.id
        : typeof target.Id === 'string'
          ? target.Id
          : '';
      const cleanId = rawId.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
      const id = cleanId || `sp_${crypto.createHash('sha256').update(`${epc}|${timestamp}|${antenna}|${readerSequence ?? ''}`).digest('hex').slice(0, 20)}`;

      const rawTicks = typeof target.monotonicTicks === 'string'
        ? target.monotonicTicks.trim()
        : typeof target.MonotonicTicks === 'string'
          ? target.MonotonicTicks.trim()
          : '';
      const rawFreq = typeof target.monotonicFrequency === 'string'
        ? target.monotonicFrequency.trim()
        : typeof target.MonotonicFrequency === 'string'
          ? target.MonotonicFrequency.trim()
          : '';
      const rawClock = typeof target.clockSource === 'string'
        ? target.clockSource.trim()
        : typeof target.ClockSource === 'string'
          ? target.ClockSource.trim()
          : '';

      return {
        id,
        epc,
        ...(raceId ? { raceId } : {}),
        antenna,
        timestamp,
        ...(readerSequence !== undefined ? { readerSequence } : {}),
        ...(rawTicks && SPOOL_DIGITS_RE.test(rawTicks) ? { monotonicTicks: rawTicks } : {}),
        ...(rawFreq && SPOOL_DIGITS_RE.test(rawFreq) ? { monotonicFrequency: rawFreq } : {}),
        ...(rawClock ? { clockSource: rawClock.slice(0, 64) } : {}),
        ...(expectDeadLetterWrapper ? { fromDeadLetter: true } : {}),
      };
    } catch {
      return null;
    }
  }

  async function statFileSafe(filePath: string): Promise<{ exists: boolean; size: number; mtimeMs: number }> {
    try {
      const st = await fs.promises.stat(filePath);
      if (!st.isFile()) return { exists: false, size: 0, mtimeMs: 0 };
      return { exists: true, size: st.size, mtimeMs: st.mtimeMs };
    } catch {
      return { exists: false, size: 0, mtimeMs: 0 };
    }
  }

  async function readNdjsonFileReadOnly(
    filePath: string,
    expectDeadLetterWrapper: boolean,
    seenIds: Set<string>,
  ): Promise<{ events: StationSpoolEvent[]; malformed: number }> {
    const events: StationSpoolEvent[] = [];
    let malformed = 0;
    let raw = '';
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch {
      return { events, malformed };
    }
    let start = 0;
    const len = raw.length;
    while (start < len) {
      let end = raw.indexOf('\n', start);
      if (end === -1) end = len;
      const line = raw.slice(start, end).trim();
      start = end + 1;
      if (!line) continue;
      const parsed = parseStationSpoolLine(line, expectDeadLetterWrapper);
      if (!parsed) {
        malformed += 1;
        continue;
      }
      if (seenIds.has(parsed.id)) continue;
      seenIds.add(parsed.id);
      events.push(parsed);
    }
    return { events, malformed };
  }

  async function loadStationSpoolSnapshotReadOnly(): Promise<StationSpoolSnapshot | null> {
    if (!BRIDGE_SPOOL_DIR) return null;
    const spoolPath = path.join(BRIDGE_SPOOL_DIR, 'spool.ndjson');
    const deadPath = path.join(BRIDGE_SPOOL_DIR, 'dead-letter.ndjson');
    const [spoolStat, deadStat] = await Promise.all([statFileSafe(spoolPath), statFileSafe(deadPath)]);
    if (!spoolStat.exists && !deadStat.exists) {
      stationSpoolCache = null;
      return null;
    }
    const signature = `${spoolStat.size}:${spoolStat.mtimeMs}|${deadStat.size}:${deadStat.mtimeMs}`;
    const nowMs = Date.now();
    if (stationSpoolCache && stationSpoolCache.signature === signature && nowMs - stationSpoolCache.cachedAtMs < SPOOL_CACHE_IDLE_MS) {
      stationSpoolCache.cachedAtMs = nowMs;
      return stationSpoolCache;
    }

    const seenIds = new Set<string>();
    const spoolParsed = spoolStat.exists
      ? await readNdjsonFileReadOnly(spoolPath, false, seenIds)
      : { events: [], malformed: 0 };
    const deadParsed = deadStat.exists
      ? await readNdjsonFileReadOnly(deadPath, true, seenIds)
      : { events: [], malformed: 0 };

    stationSpoolCache = {
      signature,
      cachedAtMs: nowMs,
      spoolEvents: spoolParsed.events,
      deadLetterEvents: deadParsed.events,
      spoolMalformed: spoolParsed.malformed,
      deadLetterMalformed: deadParsed.malformed,
      fileBytes: spoolStat.size + deadStat.size,
    };
    return stationSpoolCache;
  }

  function sanitizeHexEpcList(raw: unknown): string[] | undefined {
    if (raw === undefined) return undefined;
    const list = Array.isArray(raw)
      ? raw
      : typeof raw === 'string'
        ? raw.split(',')
        : null;
    if (!list) return undefined;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const epc = item.trim().toUpperCase();
      if (!SPOOL_VALID_HEX_EPC_RE.test(epc) || seen.has(epc)) continue;
      seen.add(epc);
      out.push(epc);
      if (out.length >= 25_000) break;
    }
    return out;
  }

  function sanitizeSpoolIdList(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const clean = item.trim().slice(0, 128);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= 50_000) break;
    }
    return out;
  }

  function buildRaceSpoolSummaryPayload(
    raceId: string,
    snapshot: StationSpoolSnapshot | null,
    allowedEpcs?: string[],
    recordedBridgeEventIds?: string[],
  ) {
    const ackEntry = ownRecord(spoolTransferAckByRace, raceId);
    const ackedIds = spoolAckIdSets.get(raceId);
    const recordedSet = recordedBridgeEventIds && recordedBridgeEventIds.length > 0
      ? new Set(recordedBridgeEventIds)
      : undefined;
    const ackedWalMaxSeq = ackEntry?.ackedWalMaxSeq ?? 0;

    let serverWalCount = 0;
    for (let i = 0; i < rfidEventsOrdered.length; i += 1) {
      const ev = rfidEventsOrdered[i];
      if (ev.raceId !== raceId) continue;
      if ((ev.serverSeq ?? 0) <= ackedWalMaxSeq) continue;
      if (ackedIds?.has(ev.id) || recordedSet?.has(ev.id)) continue;
      serverWalCount += 1;
    }

    if (!snapshot) {
      const transferredCount = ackEntry?.transferredCount ?? 0;
      return {
        available: Boolean(BRIDGE_SPOOL_DIR),
        raceId,
        spoolCount: 0,
        deadLetterCount: 0,
        totalCount: 0,
        transferredCount,
        malformedLines: 0,
        fileBytes: 0,
        serverWalCount,
        spoolDirLabel: BRIDGE_SPOOL_DIR ? 'RacePulseRfidBridge/spool' : '',
      };
    }

    const scoped = filterScopedSpoolEvents(snapshot.spoolEvents, snapshot.deadLetterEvents, {
      raceId,
      allowedEpcs,
      ackedEventIds: ackedIds,
      recordedBridgeEventIds,
      includeTransferred: false,
    });
    const transferredCount = Math.max(ackEntry?.transferredCount ?? 0, scoped.transferredMatchedCount);

    return {
      available: true,
      raceId,
      spoolCount: scoped.pendingSpoolEvents.length,
      deadLetterCount: scoped.pendingDeadLetterEvents.length,
      totalCount: scoped.pendingSpoolEvents.length + scoped.pendingDeadLetterEvents.length,
      transferredCount,
      malformedLines: snapshot.spoolMalformed + snapshot.deadLetterMalformed,
      fileBytes: snapshot.fileBytes,
      serverWalCount,
      spoolDirLabel: 'RacePulseRfidBridge/spool',
      snapshotSignature: snapshot.signature,
    };
  }

  async function handleBridgeSpoolSummary(req: express.Request, res: express.Response) {
    res.setHeader('Cache-Control', 'no-store');
    pruneRfidEvents();
    const raceId = typeof req.body?.raceId === 'string'
      ? req.body.raceId.trim()
      : typeof req.query.raceId === 'string'
        ? req.query.raceId.trim()
        : '';
    const allowedEpcs = sanitizeHexEpcList(req.body?.epcs ?? req.query.epcs);
    const recordedBridgeEventIds = sanitizeSpoolIdList(req.body?.recordedBridgeEventIds);
    const snapshot = await loadStationSpoolSnapshotReadOnly();
    res.json(buildRaceSpoolSummaryPayload(raceId, snapshot, allowedEpcs, recordedBridgeEventIds));
  }

  app.get('/api/bridge/spool/summary', handleBridgeSpoolSummary);
  app.post('/api/bridge/spool/summary', handleBridgeSpoolSummary);

  async function handleBridgeSpoolEvents(req: express.Request, res: express.Response) {
    res.setHeader('Cache-Control', 'no-store');
    const raceId = typeof req.body?.raceId === 'string'
      ? req.body.raceId.trim()
      : typeof req.query.raceId === 'string'
        ? req.query.raceId.trim()
        : '';
    const offsetRaw = req.body?.offset !== undefined
      ? Number(req.body.offset)
      : typeof req.query.offset === 'string'
        ? Number.parseInt(req.query.offset, 10)
        : 0;
    const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
    const limitRaw = req.body?.limit !== undefined
      ? Number(req.body.limit)
      : typeof req.query.limit === 'string'
        ? Number.parseInt(req.query.limit, 10)
        : 5000;
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 10_000) : 5000;
    const rawIncludeDead = req.body?.includeDeadLetter !== undefined
      ? req.body.includeDeadLetter
      : req.query.includeDeadLetter;
    const includeDeadLetter = rawIncludeDead !== '0' && rawIncludeDead !== 'false' && rawIncludeDead !== false;
    const includeTransferred = req.body?.includeTransferred === true
      || req.query.includeTransferred === '1'
      || req.query.includeTransferred === 'true';
    const allowedEpcs = sanitizeHexEpcList(req.body?.epcs ?? req.query.epcs);
    const recordedBridgeEventIds = sanitizeSpoolIdList(req.body?.recordedBridgeEventIds);

    const snapshot = await loadStationSpoolSnapshotReadOnly();
    if (!snapshot) {
      res.json({
        events: [],
        offset,
        nextOffset: offset,
        totalEvents: 0,
        hasMore: false,
        malformedLines: 0,
        source: 'station-spool',
      });
      return;
    }

    const ackedIds = spoolAckIdSets.get(raceId);
    const scoped = filterScopedSpoolEvents(snapshot.spoolEvents, snapshot.deadLetterEvents, {
      raceId,
      allowedEpcs,
      ackedEventIds: ackedIds,
      recordedBridgeEventIds,
      includeTransferred,
    });

    const totalEvents = includeDeadLetter
      ? scoped.pendingSpoolEvents.length + scoped.pendingDeadLetterEvents.length
      : scoped.pendingSpoolEvents.length;
    const malformedLines = includeDeadLetter
      ? snapshot.spoolMalformed + snapshot.deadLetterMalformed
      : snapshot.spoolMalformed;

    const events: StationSpoolEvent[] = [];
    const spoolLen = scoped.pendingSpoolEvents.length;
    const end = Math.min(totalEvents, offset + limit);
    for (let idx = offset; idx < end; idx += 1) {
      if (idx < spoolLen) {
        events.push(scoped.pendingSpoolEvents[idx]);
      } else {
        events.push(scoped.pendingDeadLetterEvents[idx - spoolLen]);
      }
    }

    res.json({
      events,
      offset,
      nextOffset: end,
      totalEvents,
      hasMore: end < totalEvents,
      malformedLines,
      source: 'station-spool',
    });
  }

  app.get('/api/bridge/spool/events', handleBridgeSpoolEvents);
  app.post('/api/bridge/spool/events', handleBridgeSpoolEvents);

  app.post('/api/bridge/spool/ack', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const raceId = typeof req.body?.raceId === 'string' ? req.body.raceId.trim() : '';
    if (!isValidRecordId(raceId, 128)) {
      res.status(400).json({ error: 'Valid raceId is required.' });
      return;
    }

    const allowedEpcs = sanitizeHexEpcList(req.body?.epcs);
    const explicitEventIds = sanitizeSpoolIdList(req.body?.eventIds);
    const ackAllMatchingForRace = req.body?.ackAllMatchingForRace !== false;

    const summary = await withSpoolAckLock(async () => {
      pruneRfidEvents();
      const snapshot = await loadStationSpoolSnapshotReadOnly();
      const existingEntry = ownRecord(spoolTransferAckByRace, raceId);
      const mergedIds = new Set<string>(spoolAckIdSets.get(raceId) || []);

      for (const id of explicitEventIds) {
        mergedIds.add(id);
      }

      if (snapshot && ackAllMatchingForRace) {
        const scoped = filterScopedSpoolEvents(snapshot.spoolEvents, snapshot.deadLetterEvents, {
          raceId,
          allowedEpcs,
          includeTransferred: true,
        });
        for (const ev of scoped.pendingSpoolEvents) mergedIds.add(ev.id);
        for (const ev of scoped.pendingDeadLetterEvents) mergedIds.add(ev.id);
      }

      let maxWalSeq = existingEntry?.ackedWalMaxSeq ?? 0;
      for (let i = 0; i < rfidEventsOrdered.length; i += 1) {
        const ev = rfidEventsOrdered[i];
        if (ev.raceId !== raceId) continue;
        if ((ev.serverSeq ?? 0) > maxWalSeq) {
          maxWalSeq = ev.serverSeq ?? maxWalSeq;
        }
        if (ackAllMatchingForRace) {
          mergedIds.add(ev.id);
        }
      }

      const nextIdList = [...mergedIds];
      const cappedIds = nextIdList.length > MAX_RFID_EVENTS
        ? nextIdList.slice(nextIdList.length - MAX_RFID_EVENTS)
        : nextIdList;
      const nextSet = new Set(cappedIds);
      spoolAckIdSets.set(raceId, nextSet);

      spoolTransferAckByRace[raceId] = {
        raceId,
        ackedSpoolIds: cappedIds,
        ackedWalMaxSeq: maxWalSeq,
        transferredCount: Math.max(existingEntry?.transferredCount ?? 0, cappedIds.length),
        ...(snapshot?.signature ? { lastSnapshotSignature: snapshot.signature } : {}),
        transferredAt: new Date().toISOString(),
      };
      await persistSpoolTransferAck();

      return buildRaceSpoolSummaryPayload(raceId, snapshot, allowedEpcs);
    });

    res.json({ success: true, ...summary });
  });

  // ========== LOCAL SYNC APIS ==========

  // GET/Read order queue
  app.get("/api/orders", (req, res) => {
    const ordersList = Object.values(orders).filter(record => lanPolicy.visible(res.locals.accessSession, 'orders', record));
    res.json({ orders: ordersList });
  });

  // POST/Create/Update order
  app.post("/api/orders", async (req, res) => {
    const orderData = req.body as Partial<EngravingOrder>;
    if (
      !isValidRecordId(orderData.id, 64) ||
      typeof orderData.runnerName !== "string" || !orderData.runnerName.trim() || orderData.runnerName.trim().length > 100 ||
      typeof orderData.bibNumber !== "string" || !orderData.bibNumber.trim() || orderData.bibNumber.trim().length > 20 ||
      (orderData.distance !== undefined && (typeof orderData.distance !== "string" || orderData.distance.trim().length > 50)) ||
      (orderData.finishingTime !== undefined && (typeof orderData.finishingTime !== "string" || orderData.finishingTime.length > 32)) ||
      (orderData.status !== undefined && !VALID_ORDER_STATUSES.has(orderData.status)) ||
      (orderData.rank !== undefined && (typeof orderData.rank !== "string" || orderData.rank.trim().length > 50)) ||
      (orderData.customInscription !== undefined && (typeof orderData.customInscription !== "string" || orderData.customInscription.trim().length > 150)) ||
      (orderData.createdAt !== undefined && (typeof orderData.createdAt !== "string" || orderData.createdAt.length > 64)) ||
      (orderData.ownerUid !== undefined && (typeof orderData.ownerUid !== "string" || orderData.ownerUid.length > 128))
    ) {
      res.status(400).json({ error: "Missing or invalid required fields (id, runnerName, bibNumber, status)" });
      return;
    }

    const orderId = orderData.id;
    const outcome = await withOrdersLock(async () => {
      const existing = ownRecord(orders, orderId);
      if (!existing && Object.keys(orders).length >= MAX_LOCAL_ORDERS) {
        return { ok: false as const, status: 507, error: "Local order queue capacity reached." };
      }
      const timestamp = new Date().toISOString();

      const normalizedBib = normalizeEngravingBib(orderData.bibNumber!) || orderData.bibNumber!.trim();
      const merged: EngravingOrder = {
        id: orderId,
        runnerName: orderData.runnerName!.trim(),
        bibNumber: existing ? existing.bibNumber : normalizedBib,
        distance: existing
          ? existing.distance
          : formatEngravingDistance(orderData.distance, "42KM"),
        finishingTime: existing
          ? existing.finishingTime
          : formatEngravingTime(orderData.finishingTime || "00:00:00.00", "00:00:00.00"),
        status: orderData.status || (existing ? existing.status : "queued"),
        createdAt: existing ? existing.createdAt : (orderData.createdAt || timestamp),
        updatedAt: timestamp,
        rank: orderData.rank?.trim() || (existing ? existing.rank : undefined),
        customInscription: orderData.customInscription?.trim() || (existing ? existing.customInscription : undefined),
        ownerUid: existing?.ownerUid || orderData.ownerUid,
      };

      orders[orderId] = merged;
      try {
        await saveDB();
      } catch {
        if (existing) orders[orderId] = existing;
        else delete orders[orderId];
        return { ok: false as const, status: 503, error: "Failed to persist order locally." };
      }
      return { ok: true as const, order: merged };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }

    res.json({ success: true, order: outcome.order });
  });

  // DELETE single order
  app.delete("/api/orders/:id", async (req, res) => {
    const orderId = req.params.id;
    if (!isValidRecordId(orderId)) {
      res.status(400).json({ error: "Invalid order ID." });
      return;
    }
    const outcome = await withOrdersLock(async () => {
      const existing = ownRecord(orders, orderId);
      if (!existing) {
        return { status: 404 as const, body: { error: "Order not found." } };
      }
      delete orders[orderId];
      try {
        await saveDB();
      } catch {
        orders[orderId] = existing;
        return { status: 503 as const, body: { error: "Failed to persist order deletion locally." } };
      }
      return { status: 200 as const, body: { success: true, message: `Order ${orderId} deleted.` } };
    });
    res.status(outcome.status).json(outcome.body);
  });

  // DELETE ALL (Reset Queue)
  app.post("/api/orders/reset", async (_req, res) => {
    const outcome = await withOrdersLock(async () => {
      const prevOrders = orders;
      orders = {};
      try {
        await saveDB();
      } catch {
        orders = prevOrders;
        return { status: 503 as const, body: { error: "Failed to persist order reset locally." } };
      }
      return { status: 200 as const, body: { success: true, message: "Local queue completely cleared." } };
    });
    res.status(outcome.status).json(outcome.body);
  });

  // ========== TIMING CHIP READ APIS ==========
  // Same contract works for manual entry today and a future RFID reader bridge
  // (it just needs to POST here with source: "rfid-bridge" instead of "manual").

  // GET/Read recorded checkpoint reads with optional ?raceId= and ?limit= filtering
  app.get("/api/chip-reads", (req, res) => {
    const raceFilter = typeof req.query.raceId === 'string' ? req.query.raceId.trim() : '';
    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 0;
    const maxLimit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, MAX_LOCAL_CHIP_READS) : MAX_LOCAL_CHIP_READS;
    const session = res.locals.accessSession as { uid?: unknown; scope?: unknown; authority?: unknown; allowedRaceIds?: unknown } | undefined;
    const scopeUid = typeof session?.uid === 'string' ? session.uid : 'anon';
    const scopeKind = session?.authority === true ? 'auth' : (typeof session?.scope === 'string' ? session.scope : 'none');
    const allowedKey = Array.isArray(session?.allowedRaceIds) ? session.allowedRaceIds.join(',') : '';
    const scopeHash = crypto.createHash('sha1').update(`${scopeUid}|${scopeKind}|${allowedKey}`).digest('hex').slice(0, 12);
    const etag = `W/"cr-${chipReadsVersion}-${raceFilter}-${maxLimit}-${scopeHash}"`;
    const ifNoneMatch = req.get('If-None-Match');
    if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
      res.status(304).end();
      return;
    }
    res.setHeader('ETag', etag);

    const filtered: ChipRead[] = [];
    for (const record of Object.values(chipReads)) {
      if ((!raceFilter || record.raceId === raceFilter) && lanPolicy.visible(res.locals.accessSession, 'chipReads', record)) {
        filtered.push(record);
        if (filtered.length >= maxLimit) break;
      }
    }
    res.json({ chipReads: filtered });
  });

  function validateChipReadPayload(readData: Partial<ChipRead>): boolean {
    return !(
      !isValidRecordId(readData.id, 128) ||
      !isValidRecordId(readData.raceId, 128) ||
      typeof readData.bibNumber !== "string" || !readData.bibNumber.trim() || readData.bibNumber.trim().length > 20 ||
      typeof readData.checkpointId !== "string" || !readData.checkpointId.trim() || readData.checkpointId.trim().length > 64 ||
      typeof readData.timestamp !== "string" || !readData.timestamp.trim() || readData.timestamp.length > 64 ||
      (readData.chipId !== undefined && (typeof readData.chipId !== "string" || readData.chipId.trim().length > 128)) ||
      (readData.bridgeEventId !== undefined && !isValidRecordId(readData.bridgeEventId, 128)) ||
      (readData.antenna !== undefined && (!Number.isInteger(readData.antenna) || readData.antenna < 1 || readData.antenna > 8)) ||
      (readData.readerSequence !== undefined && (!Number.isSafeInteger(readData.readerSequence) || readData.readerSequence < 0)) ||
      (readData.monotonicTicks !== undefined && (typeof readData.monotonicTicks !== "string" || readData.monotonicTicks.length > 32)) ||
      (readData.monotonicFrequency !== undefined && (typeof readData.monotonicFrequency !== "string" || readData.monotonicFrequency.length > 32)) ||
      (readData.clockSource !== undefined && (typeof readData.clockSource !== "string" || readData.clockSource.length > 64)) ||
      (readData.source !== undefined && readData.source !== "manual" && readData.source !== "rfid-bridge")
    );
  }

  function buildChipReadRecord(readData: Partial<ChipRead>, createdAt: string): ChipRead {
    return {
      id: readData.id!,
      raceId: readData.raceId!,
      bibNumber: readData.bibNumber!.trim(),
      chipId: readData.chipId?.trim() || undefined,
      checkpointId: readData.checkpointId!.trim(),
      timestamp: readData.timestamp!,
      ...(readData.clockSource?.trim() ? { clockSource: readData.clockSource.trim() } : {}),
      ...(readData.bridgeEventId ? { bridgeEventId: readData.bridgeEventId, antenna: readData.antenna, readerSequence: readData.readerSequence, monotonicTicks: readData.monotonicTicks, monotonicFrequency: readData.monotonicFrequency } : {}),
      source: readData.source || 'manual',
      recordedBy: readData.recordedBy || 'unknown',
      createdAt,
    };
  }

  function isTestModeRequest(req: express.Request): boolean {
    if (req.get('X-RacePulse-Test-Mode') === 'true') return true;
    if (req.query.testMode === 'true') return true;
    if (isPlainRecord(req.body) && req.body.testMode === true) return true;
    return false;
  }

  function validateWaveTimingSettingsInput(raw: unknown): { ok: true; value: WaveTimingSettings } | { ok: false; error: string } {
    if (!isPlainRecord(raw)) {
      return { ok: false, error: 'settings must be a JSON object.' };
    }
    const preStartLeadMinutes = raw.preStartLeadMinutes === undefined ? 5 : Number(raw.preStartLeadMinutes);
    const autoArmLeadSeconds = raw.autoArmLeadSeconds === undefined ? 5 : Number(raw.autoArmLeadSeconds);
    const lateStartWindowMinutes = raw.lateStartWindowMinutes === undefined ? 10 : Number(raw.lateStartWindowMinutes);
    const minExpectedFinishMinutes = raw.minExpectedFinishMinutes === undefined || raw.minExpectedFinishMinutes === null || raw.minExpectedFinishMinutes === ''
      ? undefined
      : Number(raw.minExpectedFinishMinutes);

    if (!Number.isFinite(preStartLeadMinutes) || preStartLeadMinutes < 0 || preStartLeadMinutes > 120) {
      return { ok: false, error: 'preStartLeadMinutes must be between 0 and 120.' };
    }
    if (!Number.isFinite(autoArmLeadSeconds) || autoArmLeadSeconds < 0 || autoArmLeadSeconds > 120) {
      return { ok: false, error: 'autoArmLeadSeconds must be between 0 and 120.' };
    }
    if (!Number.isFinite(lateStartWindowMinutes) || lateStartWindowMinutes < 1 || lateStartWindowMinutes > 180) {
      return { ok: false, error: 'lateStartWindowMinutes must be between 1 and 180.' };
    }
    if (minExpectedFinishMinutes !== undefined && (!Number.isFinite(minExpectedFinishMinutes) || minExpectedFinishMinutes < 1 || minExpectedFinishMinutes > 1440)) {
      return { ok: false, error: 'minExpectedFinishMinutes must be between 1 and 1440.' };
    }

    return {
      ok: true,
      value: {
        preStartLeadMinutes: Math.round(preStartLeadMinutes),
        autoArmStartRfid: typeof raw.autoArmStartRfid === 'boolean' ? raw.autoArmStartRfid : true,
        autoArmLeadSeconds: Math.round(autoArmLeadSeconds),
        lateStartWindowMinutes: Math.round(lateStartWindowMinutes),
        autoArmFinishAfterLateWindow: typeof raw.autoArmFinishAfterLateWindow === 'boolean' ? raw.autoArmFinishAfterLateWindow : true,
        ...(minExpectedFinishMinutes !== undefined ? { minExpectedFinishMinutes: Math.round(minExpectedFinishMinutes) } : {}),
      },
    };
  }

  function evaluateChipReadSequenceAnomalies(params: {
    raceId: string;
    bibNumber: string;
    checkpointId: string;
    timestamp: string;
    checkpointType?: unknown;
    hasCheckInCheckpoint?: unknown;
    hasStartCheckpoint?: unknown;
    waveKey?: unknown;
    existingReads: ChipRead[];
    waveStartsMap: Record<string, string>;
    waveTimingMap: Record<string, WaveTimingSettings>;
  }): SequenceAnomalyCode[] {
    const bibNorm = params.bibNumber.trim().toUpperCase();
    const runnerReads = params.existingReads.filter(
      (r) => r.raceId === params.raceId && r.bibNumber.trim().toUpperCase() === bibNorm,
    );
    const cpType = typeof params.checkpointType === 'string' ? params.checkpointType.trim().toLowerCase() : '';
    const cpIdLower = params.checkpointId.trim().toLowerCase();
    const inferredType = cpType || (cpIdLower.includes('check') ? 'checkin' : cpIdLower.includes('start') ? 'start' : cpIdLower.includes('finish') ? 'finish' : 'intermediate');

    let checkInTs: string | undefined;
    let startTs: string | undefined;
    let intermediateTs: string | undefined;
    let finishTs: string | undefined;

    for (const r of runnerReads) {
      const idLow = r.checkpointId.trim().toLowerCase();
      if (idLow.includes('check')) checkInTs = checkInTs ?? r.timestamp;
      else if (idLow.includes('start')) startTs = startTs ?? r.timestamp;
      else if (idLow.includes('finish')) finishTs = finishTs ?? r.timestamp;
      else intermediateTs = intermediateTs ?? r.timestamp;
    }

    if (inferredType === 'checkin') checkInTs = checkInTs ?? params.timestamp;
    else if (inferredType === 'start') startTs = startTs ?? params.timestamp;
    else if (inferredType === 'finish') finishTs = finishTs ?? params.timestamp;
    else intermediateTs = intermediateTs ?? params.timestamp;

    const waveKey = typeof params.waveKey === 'string' && params.waveKey.trim() ? params.waveKey.trim() : 'Overall';
    const baseWave = waveKey.replace(/\s+(Solo|Duo|Trio|Group|Free Slots)$/i, '').trim();
    const gunIso = params.waveStartsMap[waveKey] || (baseWave ? params.waveStartsMap[baseWave] : undefined);
    const settings = resolveWaveTimingSettings({ waveTimingSettings: params.waveTimingMap }, waveKey);

    const hasCheckInCheckpoint = typeof params.hasCheckInCheckpoint === 'boolean'
      ? params.hasCheckInCheckpoint
      : Boolean(checkInTs);
    const hasStartCheckpoint = typeof params.hasStartCheckpoint === 'boolean'
      ? params.hasStartCheckpoint
      : true;

    const validation = validateScanSequence({
      hasCheckInCheckpoint,
      hasStartCheckpoint,
      checkInTimestampIso: checkInTs,
      startTimestampIso: startTs,
      intermediateTimestampIso: intermediateTs,
      finishTimestampIso: finishTs,
      gunStartIso: gunIso,
      lateFlagThresholdMs: settings.lateStartWindowMinutes * 60_000,
      ...(settings.minExpectedFinishMinutes !== undefined ? { minExpectedFinishMs: settings.minExpectedFinishMinutes * 60_000 } : {}),
    });
    return validation.anomalies;
  }

  // POST/Create a new chip read
  app.post("/api/chip-reads", async (req, res) => {
    if (isTestModeRequest(req)) {
      res.status(409).json({ error: 'Blocked: testMode requests cannot write to production timing stores.', testModeBlocked: true });
      return;
    }
    const readData = req.body as Partial<ChipRead> & {
      checkpointType?: unknown;
      hasCheckInCheckpoint?: unknown;
      hasStartCheckpoint?: unknown;
      waveKey?: unknown;
    };
    if (!validateChipReadPayload(readData)) {
      res.status(400).json({ error: "Missing or invalid required fields (id, raceId, bibNumber, checkpointId, timestamp)" });
      return;
    }

    const outcome = await withChipReadsLock(async () => {
      const previous = ownRecord(chipReads, readData.id);
      if (!previous && chipReadCount >= MAX_LOCAL_CHIP_READS) {
        return { ok: false as const, status: 507, error: "Local chip-reads capacity reached." };
      }

      const timestamp = new Date().toISOString();
      const record = buildChipReadRecord(readData, timestamp);
      const sequenceAnomalies = evaluateChipReadSequenceAnomalies({
        raceId: record.raceId,
        bibNumber: record.bibNumber,
        checkpointId: record.checkpointId,
        timestamp: record.timestamp,
        checkpointType: readData.checkpointType,
        hasCheckInCheckpoint: readData.hasCheckInCheckpoint,
        hasStartCheckpoint: readData.hasStartCheckpoint,
        waveKey: readData.waveKey,
        existingReads: Object.values(chipReads),
        waveStartsMap: ownRecord(waveStarts, record.raceId) || {},
        waveTimingMap: ownRecord(waveTimingSettingsStore, record.raceId) || {},
      });

      chipReads[record.id] = record;
      if (!previous) chipReadCount += 1;
      try {
        await appendChipReadsWalLocked([{ op: 'upsert', record }]);
      } catch {
        if (previous) chipReads[record.id] = previous;
        else {
          delete chipReads[record.id];
          chipReadCount = Math.max(0, chipReadCount - 1);
        }
        return { ok: false as const, status: 503, error: "Failed to persist chip read locally." };
      }
      chipReadsVersion += 1;
      return { ok: true as const, chipRead: record, sequenceAnomalies };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }

    res.json({ success: true, chipRead: outcome.chipRead, sequenceAnomalies: outcome.sequenceAnomalies });
  });

  // POST/Batch create chip reads in one atomic local write (up to 250 per batch)
  app.post("/api/chip-reads/batch", async (req, res) => {
    if (isTestModeRequest(req)) {
      res.status(409).json({ error: 'Blocked: testMode requests cannot write to production timing stores.', testModeBlocked: true });
      return;
    }
    const rawList = (req.body as { chipReads?: Partial<ChipRead>[] })?.chipReads;
    if (!Array.isArray(rawList) || rawList.length === 0 || rawList.length > 250) {
      res.status(400).json({ error: "Expected chipReads array with 1 to 250 items." });
      return;
    }
    for (const item of rawList) {
      if (!isPlainRecord(item) || !validateChipReadPayload(item)) {
        res.status(400).json({ error: "Invalid chip read record in batch." });
        return;
      }
    }

    const outcome = await withChipReadsLock(async () => {
      const snapshots: Array<{ id: string; prev: ChipRead | undefined }> = [];
      const saved: ChipRead[] = [];
      const nowIso = new Date().toISOString();
      let newCount = 0;

      for (const item of rawList) {
        const id = item.id!;
        const prev = ownRecord(chipReads, id);
        if (!prev) newCount += 1;
        snapshots.push({ id, prev });
      }
      if (chipReadCount + newCount > MAX_LOCAL_CHIP_READS) {
        return { ok: false as const, status: 507, error: "Local chip-reads capacity reached." };
      }
      const walEntries: ChipReadWalEntry[] = [];
      for (const item of rawList) {
        const record = buildChipReadRecord(item, nowIso);
        chipReads[record.id] = record;
        saved.push(record);
        walEntries.push({ op: 'upsert', record });
      }
      chipReadCount += newCount;
      try {
        await appendChipReadsWalLocked(walEntries);
      } catch {
        for (const snap of snapshots) {
          if (snap.prev) chipReads[snap.id] = snap.prev;
          else delete chipReads[snap.id];
        }
        chipReadCount = Math.max(0, chipReadCount - newCount);
        return { ok: false as const, status: 503, error: "Failed to persist chip reads batch locally." };
      }
      chipReadsVersion += 1;
      return { ok: true as const, chipReads: saved };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json({ success: true, chipReads: outcome.chipReads, count: outcome.chipReads.length });
  });

  // ========== LOCAL WAVE STARTS (OFFLINE GUN START) ==========
  const deriveEarliestWaveStart = (map: Record<string, string>): string | undefined => {
    let earliestIso: string | undefined;
    let earliestMs = Number.POSITIVE_INFINITY;
    for (const value of Object.values(map)) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const ms = Date.parse(value);
      if (Number.isFinite(ms) && ms < earliestMs) {
        earliestMs = ms;
        earliestIso = value;
      }
    }
    return earliestIso;
  };

  app.get("/api/wave-starts", (req, res) => {
    const raceId = typeof req.query.raceId === 'string' ? req.query.raceId.trim() : '';
    if (!isValidRecordId(raceId, 128)) {
      res.status(400).json({ error: "Valid raceId is required." });
      return;
    }
    const map = ownRecord(waveStarts, raceId) || {};
    const gunStartTime = deriveEarliestWaveStart(map);
    res.json({ raceId, waveStartTimes: map, ...(gunStartTime ? { gunStartTime } : {}) });
  });

  const MAX_WAVE_START_RACES = 500;
  const MAX_WAVE_DISTANCES_PER_RACE = 100;
  app.post("/api/wave-starts", async (req, res) => {
    if (isTestModeRequest(req)) {
      res.status(409).json({ error: 'Blocked: testMode requests cannot write to production wave starts.', testModeBlocked: true });
      return;
    }
    const body = req.body as { raceId?: unknown; distance?: unknown; startedAt?: unknown; action?: unknown };
    const raceId = typeof body.raceId === 'string' ? body.raceId.trim() : '';
    const distance = typeof body.distance === 'string' ? body.distance.trim() : '';
    const action = body.action === 'reset' ? 'reset' : 'start';
    const startedAt = typeof body.startedAt === 'string' ? body.startedAt.trim() : '';
    if (!isValidRecordId(raceId, 128) || !distance || distance.length > 80 || FORBIDDEN_IDS.has(distance)) {
      res.status(400).json({ error: "Valid raceId and distance are required." });
      return;
    }
    if (action === 'start' && (!startedAt || startedAt.length > 64 || Number.isNaN(Date.parse(startedAt)))) {
      res.status(400).json({ error: "Valid ISO startedAt timestamp is required." });
      return;
    }

    const outcome = await withWaveStartsLock(async () => {
      const prevMap = ownRecord(waveStarts, raceId);
      if (!prevMap && Object.keys(waveStarts).length >= MAX_WAVE_START_RACES) {
        return { ok: false as const, status: 507, error: "Wave starts race capacity reached." };
      }
      const nextMap = { ...(prevMap || {}) };
      if (action === 'reset') {
        delete nextMap[distance];
      } else {
        if (!Object.prototype.hasOwnProperty.call(nextMap, distance) && Object.keys(nextMap).length >= MAX_WAVE_DISTANCES_PER_RACE) {
          return { ok: false as const, status: 507, error: "Wave distance limit per race reached." };
        }
        nextMap[distance] = startedAt;
      }
      waveStarts[raceId] = nextMap;
      try {
        await saveWaveStartsDB();
      } catch {
        if (prevMap) waveStarts[raceId] = prevMap;
        else delete waveStarts[raceId];
        return { ok: false as const, status: 503, error: "Failed to persist wave start locally." };
      }
      return { ok: true as const, waveStartTimes: nextMap };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    const gunStartTime = deriveEarliestWaveStart(outcome.waveStartTimes);
    res.json({
      success: true,
      raceId,
      waveStartTimes: outcome.waveStartTimes,
      ...(gunStartTime ? { gunStartTime } : {}),
    });
  });

  // ========== ON-SITE LOCAL LAN LIVE PARTICIPANT TRACKING RELAY ==========
  // Enables real-time and DTN-backfilled GPS tracking on local race Wi-Fi with
  // zero internet connectivity, honoring strict consent and verified bib ownership.
  app.get('/api/live-positions', (req, res) => {
    const raceId = typeof req.query.raceId === 'string' ? req.query.raceId.trim() : '';
    if (!isValidRecordId(raceId, 128)) {
      res.status(400).json({ error: 'Valid raceId is required.' });
      return;
    }
    const session = res.locals.accessSession as { uid?: unknown; scope?: unknown; authority?: unknown; allowedRaceIds?: unknown } | undefined;
    const scopeUid = typeof session?.uid === 'string' ? session.uid : 'anon';
    const scopeKind = session?.authority === true ? 'auth' : (typeof session?.scope === 'string' ? session.scope : 'none');
    const allowedKey = Array.isArray(session?.allowedRaceIds) ? session.allowedRaceIds.join(',') : '';
    const scopeHash = crypto.createHash('sha1').update(`${scopeUid}|${scopeKind}|${allowedKey}`).digest('hex').slice(0, 12);
    const etag = `W/"lp-${livePositionsVersion}-${raceId}-${scopeHash}"`;
    const ifNoneMatch = req.get('If-None-Match');
    if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
      res.status(304).end();
      return;
    }
    res.setHeader('ETag', etag);

    const visiblePositions: LiveRunnerPresence[] = [];
    for (const record of Object.values(livePositions)) {
      if (record.raceId === raceId && lanPolicy.visible(res.locals.accessSession, 'livePositions', record)) {
        visiblePositions.push(record);
      }
    }
    res.json({ positions: visiblePositions });
  });

  app.post('/api/live-positions', async (req, res) => {
    if (isTestModeRequest(req)) {
      res.status(409).json({ error: 'Blocked: testMode requests cannot write to production live positions.', testModeBlocked: true });
      return;
    }
    const body = isPlainRecord(req.body) ? req.body : {};
    const raceId = typeof body.raceId === 'string' ? body.raceId.trim() : '';
    const publicationId = typeof body.publicationId === 'string' ? body.publicationId.trim() : '';
    const rawBib = typeof body.bibNumber === 'string' ? body.bibNumber.trim() : '';
    const shareLive = body.shareLive === true;
    const lat = Number(body.lat);
    const lon = Number(body.lon);
    const accuracyM = Number(body.accuracyM);

    if (!isValidRecordId(raceId, 128) || !isValidRecordId(publicationId, 128) || !rawBib || rawBib.length > 32 || !shareLive) {
      res.status(400).json({ error: 'Valid raceId, publicationId, bibNumber, and shareLive consent are required.' });
      return;
    }
    if (
      !Number.isFinite(lat)
      || !Number.isFinite(lon)
      || Math.abs(lat) > 90
      || Math.abs(lon) > 180
      || !Number.isFinite(accuracyM)
      || accuracyM <= 0
      || accuracyM > MAX_LIVE_GPS_ACCURACY_M
    ) {
      res.status(400).json({ error: `Valid GPS coordinates and accuracy <= ${MAX_LIVE_GPS_ACCURACY_M} m are required.` });
      return;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const fixMs = Date.parse(typeof body.fixAt === 'string' ? body.fixAt : nowIso);
    if (!Number.isFinite(fixMs) || fixMs < nowMs - MAX_LIVE_BACKFILL_AGE_MS || fixMs > nowMs + 5_000) {
      res.status(400).json({ error: 'GPS fix timestamp is outside the valid race window.' });
      return;
    }
    if (body.history !== undefined && (!Array.isArray(body.history) || body.history.length > 120)) {
      res.status(400).json({ error: 'Invalid live tracking history batch.' });
      return;
    }

    const historySamples: Array<{ lat: number; lon: number; fixAt: string }> = [];
    for (const rawSample of (Array.isArray(body.history) ? body.history : [])) {
      if (!isPlainRecord(rawSample)) {
        res.status(400).json({ error: 'Invalid historical GPS sample.' });
        return;
      }
      const sLat = Number(rawSample.lat);
      const sLon = Number(rawSample.lon);
      const sAcc = Number(rawSample.accuracyM);
      const sAt = Date.parse(typeof rawSample.fixAt === 'string' ? rawSample.fixAt : '');
      if (
        !Number.isFinite(sLat)
        || !Number.isFinite(sLon)
        || Math.abs(sLat) > 90
        || Math.abs(sLon) > 180
        || !Number.isFinite(sAcc)
        || sAcc <= 0
        || sAcc > MAX_LIVE_GPS_ACCURACY_M
        || !Number.isFinite(sAt)
        || sAt > fixMs
        || sAt < nowMs - MAX_LIVE_BACKFILL_AGE_MS
      ) {
        res.status(400).json({ error: 'Invalid historical GPS sample.' });
        return;
      }
      historySamples.push({ lat: sLat, lon: sLon, fixAt: new Date(sAt).toISOString() });
    }

    const session = res.locals.accessSession as {
      uid?: string;
      permissions?: Record<string, boolean>;
      ownSplits?: Array<{ raceId: string; bibNumber: string }>;
    } | undefined;
    // Derive canonical bib from verified session ownership when caller is a runner
    const canStaffScan = session?.permissions?.['timing.scan'] === true;
    const normalizedRequestedBib = normalizeLiveBibKey(rawBib);
    let verifiedBib = rawBib;
    if (!canStaffScan) {
      const owned = (session?.ownSplits || []).find(
        (item) => item.raceId === raceId && normalizeLiveBibKey(item.bibNumber) === normalizedRequestedBib,
      );
      if (!owned) {
        res.status(403).json({ error: 'Bib ownership could not be confirmed for this race.' });
        return;
      }
      verifiedBib = owned.bibNumber;
    }

    const id = `${raceId}_${normalizeLiveBibKey(verifiedBib)}`.slice(0, 128);
    if (!isValidRecordId(id, 128)) {
      res.status(400).json({ error: 'Invalid live position record key.' });
      return;
    }

    const displayName = sanitizeBridgeText(body.displayName, 80) || `Bib ${verifiedBib}`;
    const distance = sanitizeBridgeText(body.distance, 50) || '';
    const onCourse = typeof body.onCourse === 'boolean' ? body.onCourse : null;
    const chainageM = onCourse && typeof body.chainageM === 'number' && Number.isFinite(body.chainageM) && body.chainageM >= 0
      ? Math.round(body.chainageM)
      : null;
    const fixAt = new Date(fixMs).toISOString();
    const isBackfill = body.backfill === true;

    const outcome = await withLivePositionsLock(async () => {
      const existing = ownRecord(livePositions, id);
      if (!existing && Object.keys(livePositions).length >= MAX_LOCAL_LIVE_POSITIONS) {
        return { ok: false as const, status: 507, error: 'Local live position storage capacity reached.' };
      }
      if (existing?.finished === true) {
        return { ok: true as const, recorded: false, acceptedFixAt: existing.fixAt || nowIso };
      }
      const existingFixMs = existing?.fixAt ? Date.parse(existing.fixAt) : NaN;
      const mergedTrail = mergeLanTimedTrail(existing?.trail, [...historySamples, { lat, lon, fixAt }]);
      if (Number.isFinite(existingFixMs) && fixMs <= existingFixMs) {
        if (!isBackfill || mergedTrail.length === (existing?.trail?.length ?? 0)) {
          return { ok: true as const, recorded: false, acceptedFixAt: existing!.fixAt! };
        }
        const trailOnlyUpdate: LiveRunnerPresence = {
          ...existing!,
          trail: mergedTrail,
          updatedAt: nowIso,
        };
        livePositions[id] = trailOnlyUpdate;
        livePositionsVersion += 1;
        await appendLivePositionWalLocked(trailOnlyUpdate);
        return { ok: true as const, recorded: true, acceptedFixAt: existing!.fixAt! };
      }

      const passedCheckpointIds = Array.isArray(body.passedCheckpointIds)
        ? [...new Set([
            ...(existing?.passedCheckpointIds || []),
            ...body.passedCheckpointIds.filter((v): v is string => typeof v === 'string' && isValidRecordId(v, 64)).slice(0, 64),
          ])]
        : existing?.passedCheckpointIds;
      const nextRecord: LiveRunnerPresence = {
        ...(existing || {}),
        id,
        raceId,
        bibNumber: verifiedBib,
        displayName: existing?.displayName && displayName === `Bib ${verifiedBib}` ? existing.displayName : displayName,
        distance: distance || existing?.distance || '',
        publicationId,
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        accuracyM: Math.round(accuracyM),
        onCourse,
        chainageM,
        trail: mergedTrail,
        source: 'gps-checkpoint',
        transport: 'lan-relay',
        updatedAt: nowIso,
        fixAt,
        shareLive: true,
        ...(passedCheckpointIds ? { passedCheckpointIds } : {}),
        ...(typeof body.lastCheckpointId === 'string' && isValidRecordId(body.lastCheckpointId, 64)
          ? { lastCheckpointId: body.lastCheckpointId }
          : {}),
        ...(sanitizeBridgeText(body.lastCheckpointLabel, 80)
          ? { lastCheckpointLabel: sanitizeBridgeText(body.lastCheckpointLabel, 80) }
          : {}),
      };
      livePositions[id] = nextRecord;
      livePositionsVersion += 1;
      try {
        await appendLivePositionWalLocked(nextRecord);
      } catch {
        if (existing) livePositions[id] = existing;
        else delete livePositions[id];
        return { ok: false as const, status: 503, error: 'Failed to persist live position locally.' };
      }
      return { ok: true as const, recorded: true, acceptedFixAt: fixAt };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json({ recorded: outcome.recorded, acceptedFixAt: outcome.acceptedFixAt, transport: 'lan-relay' });
  });

  // ========== PEER-TO-PEER BLE / WI-FI DIRECT MESH BEACON KEY & RELAY ==========
  app.post('/api/live-positions/beacon-key', async (req, res) => {
    const body = isPlainRecord(req.body) ? req.body : {};
    const raceId = typeof body.raceId === 'string' ? body.raceId.trim() : '';
    const rawBib = typeof body.bibNumber === 'string' ? body.bibNumber.trim() : '';
    const session = res.locals.accessSession as {
      uid?: string;
      ownSplits?: Array<{ raceId: string; bibNumber: string }>;
    } | undefined;
    if (!isValidRecordId(raceId, 128) || !rawBib || rawBib.length > 32 || !session?.uid) {
      res.status(400).json({ error: 'Valid raceId and bibNumber are required.' });
      return;
    }
    const targetBibKey = normalizeLiveBibKey(rawBib);
    const owned = (session.ownSplits || []).find(
      (item) => item.raceId === raceId && normalizeLiveBibKey(item.bibNumber) === targetBibKey,
    );
    if (!owned) {
      res.status(403).json({ error: 'Bib ownership could not be confirmed for this race.' });
      return;
    }
    const verifiedBib = owned.bibNumber;
    const registryKey = `${raceId}_${normalizeLiveBibKey(verifiedBib)}`.slice(0, 128);
    const displayName = sanitizeBridgeText(body.displayName, 80);
    const distance = sanitizeBridgeText(body.distance, 50);
    await withLivePositionsLock(async () => {
      meshRunnerRegistry[registryKey] = {
        uid: session.uid!,
        raceId,
        bibNumber: verifiedBib,
        ...(displayName ? { displayName } : {}),
        ...(distance ? { distance } : {}),
      };
      await persistMeshRegistry().catch(() => undefined);
    });
    const beaconKey = meshBeaconCrypto.deriveRunnerBeaconKey(
      LAN_BEACON_SECRET,
      raceId,
      verifiedBib,
      session.uid,
    );
    res.json({ raceId, bibNumber: verifiedBib, beaconKey });
  });

  app.post('/api/live-positions/relay', async (req, res) => {
    if (isTestModeRequest(req)) {
      res.status(409).json({ error: 'Blocked: testMode requests cannot write relayed beacons.', testModeBlocked: true });
      return;
    }
    const body = isPlainRecord(req.body) ? req.body : {};
    const raceId = typeof body.raceId === 'string' ? body.raceId.trim() : '';
    const beacons = Array.isArray(body.beacons) ? body.beacons : null;
    if (!isValidRecordId(raceId, 128) || !beacons || beacons.length === 0 || beacons.length > 100) {
      res.status(400).json({ error: 'Valid raceId and 1 to 100 signed beacons are required.' });
      return;
    }
    const session = res.locals.accessSession as { uid?: string } | undefined;
    const carrierUid = typeof session?.uid === 'string' ? session.uid : 'lan-carrier';
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = await withLivePositionsLock(async () => {
      let accepted = 0;
      let rejected = 0;
      for (const rawBeacon of beacons) {
        if (!meshBeaconCrypto.validateBeaconShape(rawBeacon, nowMs) || rawBeacon.raceId.trim() !== raceId) {
          rejected += 1;
          continue;
        }
        const bibKey = normalizeLiveBibKey(rawBeacon.bibNumber);
        const registryKey = `${raceId}_${bibKey}`.slice(0, 128);
        const registered = ownRecord(meshRunnerRegistry, registryKey);
        if (!registered) {
          rejected += 1;
          continue;
        }
        const expectedKey = meshBeaconCrypto.deriveRunnerBeaconKey(
          LAN_BEACON_SECRET,
          raceId,
          registered.bibNumber,
          registered.uid,
        );
        if (!meshBeaconCrypto.verifyBeaconSignature(rawBeacon, expectedKey)) {
          rejected += 1;
          continue;
        }
        const id = registryKey;
        const existing = ownRecord(livePositions, id);
        if (!existing && Object.keys(livePositions).length >= MAX_LOCAL_LIVE_POSITIONS) {
          rejected += 1;
          continue;
        }
        if (existing?.finished === true) {
          rejected += 1;
          continue;
        }
        const fixAt = new Date(rawBeacon.fixAtMs).toISOString();
        const existingFixMs = existing?.fixAt ? Date.parse(existing.fixAt) : NaN;
        const mergedTrail = mergeLanTimedTrail(existing?.trail, [{ lat: rawBeacon.lat, lon: rawBeacon.lon, fixAt }]);
        if (Number.isFinite(existingFixMs) && rawBeacon.fixAtMs <= existingFixMs) {
          if (mergedTrail.length > (existing?.trail?.length ?? 0)) {
            const trailOnly: LiveRunnerPresence = { ...existing!, trail: mergedTrail, updatedAt: nowIso };
            livePositions[id] = trailOnly;
            livePositionsVersion += 1;
            await appendLivePositionWalLocked(trailOnly);
            accepted += 1;
          } else {
            rejected += 1;
          }
          continue;
        }
        const originSource = rawBeacon.originSource === 'watch-gps' ? 'watch-gps' : 'phone-gps';
        const nextRecord: LiveRunnerPresence = {
          ...(existing || {}),
          id,
          raceId,
          bibNumber: registered.bibNumber,
          displayName: existing?.displayName || registered.displayName || `Bib ${registered.bibNumber}`,
          distance: existing?.distance || registered.distance || '',
          publicationId: rawBeacon.publicationId.trim(),
          lat: Number(rawBeacon.lat.toFixed(6)),
          lon: Number(rawBeacon.lon.toFixed(6)),
          accuracyM: Math.round(rawBeacon.accuracyM),
          onCourse: rawBeacon.onCourse !== false,
          chainageM: typeof rawBeacon.chainageM === 'number' && Number.isFinite(rawBeacon.chainageM) ? Math.round(rawBeacon.chainageM) : null,
          trail: mergedTrail,
          source: 'gps-checkpoint',
          transport: 'peer-mesh-relay',
          relayHopCount: rawBeacon.hopCount,
          relayedByUid: carrierUid,
          originSource,
          updatedAt: nowIso,
          fixAt,
          shareLive: true,
        };
        livePositions[id] = nextRecord;
        livePositionsVersion += 1;
        await appendLivePositionWalLocked(nextRecord);
        accepted += 1;
      }
      return { accepted, rejected };
    });

    res.json({ accepted: outcome.accepted, rejected: outcome.rejected, transport: 'peer-mesh-relay' });
  });

  // ========== LOCAL PER-WAVE TIMING SETTINGS (OFFLINE LAN & WAL DURABILITY) ==========
  app.get('/api/wave-timing-settings', (req, res) => {
    const raceId = typeof req.query.raceId === 'string' ? req.query.raceId.trim() : '';
    if (!isValidRecordId(raceId, 128)) {
      res.status(400).json({ error: 'Valid raceId is required.' });
      return;
    }
    const map = ownRecord(waveTimingSettingsStore, raceId) || {};
    res.json({ raceId, waveTimingSettings: map });
  });

  app.post('/api/wave-timing-settings', async (req, res) => {
    const body = req.body as { raceId?: unknown; waveKey?: unknown; settings?: unknown };
    const raceId = typeof body?.raceId === 'string' ? body.raceId.trim() : '';
    const waveKey = typeof body?.waveKey === 'string' ? body.waveKey.trim() : '';
    if (!isValidRecordId(raceId, 128) || !waveKey || waveKey.length > 80 || FORBIDDEN_IDS.has(waveKey)) {
      res.status(400).json({ error: 'Valid raceId and waveKey are required.' });
      return;
    }
    const parsed = validateWaveTimingSettingsInput(body?.settings);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const outcome = await withWaveTimingSettingsLock(async () => {
      const prevMap = ownRecord(waveTimingSettingsStore, raceId);
      const nextMap = { ...(prevMap || {}), [waveKey]: parsed.value };
      if (Object.keys(nextMap).length > 32) {
        return { ok: false as const, status: 400, error: 'Wave timing settings limit per race reached (32).' };
      }
      waveTimingSettingsStore[raceId] = nextMap;
      try {
        await appendWaveTimingSettingsWalLocked({ raceId, waveKey, settings: parsed.value });
      } catch {
        if (prevMap) waveTimingSettingsStore[raceId] = prevMap;
        else delete waveTimingSettingsStore[raceId];
        return { ok: false as const, status: 503, error: 'Failed to persist wave timing settings locally.' };
      }

      if (runtimeBridgeSummary && runtimeBridgeSummary.raceId === raceId) {
        runtimeBridgeSummary = {
          ...runtimeBridgeSummary,
          waveTimingSettings: nextMap,
          updatedAt: new Date().toISOString(),
        };
        persistBridgeBindingIfChanged(runtimeBridgeSummary);
      }
      return { ok: true as const, waveTimingSettings: nextMap };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json({ success: true, raceId, waveTimingSettings: outcome.waveTimingSettings });
  });

  // ========== ISOLATED TESTING MODE SANDBOX (NEVER WRITES TO LIVE/WAL) ==========
  interface TestRunSandboxSession {
    sessionId: string;
    raceId: string;
    chipReads: ChipRead[];
    waveStartTimes: Record<string, string>;
    waveTimingSettings: Record<string, WaveTimingSettings>;
    updatedAt: string;
  }
  const MAX_TEST_RUN_SESSIONS = 64;
  const MAX_TEST_RUN_READS = 10_000;
  const testRunsStore = new Map<string, TestRunSandboxSession>();

  function getOrCreateTestRunSession(sessionId: string, raceId: string): TestRunSandboxSession {
    let existing = testRunsStore.get(sessionId);
    if (!existing) {
      if (testRunsStore.size >= MAX_TEST_RUN_SESSIONS) {
        const oldestKey = testRunsStore.keys().next().value;
        if (oldestKey) testRunsStore.delete(oldestKey);
      }
      existing = {
        sessionId,
        raceId,
        chipReads: [],
        waveStartTimes: {},
        waveTimingSettings: {},
        updatedAt: new Date().toISOString(),
      };
      testRunsStore.set(sessionId, existing);
    } else if (raceId && !existing.raceId) {
      existing.raceId = raceId;
    }
    return existing;
  }

  app.get('/api/test-runs/:sessionId', async (req, res) => {
    const sessionId = String(req.params.sessionId || '').trim();
    if (!isValidRecordId(sessionId, 128)) {
      res.status(400).json({ error: 'Valid sessionId is required.' });
      return;
    }
    const session = await withTestRunsLock(async () => testRunsStore.get(sessionId) || null);
    res.json({
      sandboxed: true,
      sessionId,
      raceId: session?.raceId || '',
      chipReads: session?.chipReads || [],
      waveStartTimes: session?.waveStartTimes || {},
      waveTimingSettings: session?.waveTimingSettings || {},
      updatedAt: session?.updatedAt || null,
    });
  });

  app.post('/api/test-runs/:sessionId/scans', async (req, res) => {
    const sessionId = String(req.params.sessionId || '').trim();
    if (!isValidRecordId(sessionId, 128)) {
      res.status(400).json({ error: 'Valid sessionId is required.' });
      return;
    }
    const body = req.body as Partial<ChipRead> & {
      checkpointType?: unknown;
      hasCheckInCheckpoint?: unknown;
      hasStartCheckpoint?: unknown;
      waveKey?: unknown;
    };
    const raceId = typeof body.raceId === 'string' ? body.raceId.trim() : '';
    const bibNumber = typeof body.bibNumber === 'string' ? body.bibNumber.trim() : '';
    const checkpointId = typeof body.checkpointId === 'string' ? body.checkpointId.trim() : '';
    const timestamp = typeof body.timestamp === 'string' && !Number.isNaN(Date.parse(body.timestamp))
      ? body.timestamp
      : new Date().toISOString();
    if (!isValidRecordId(raceId, 128) || !bibNumber || bibNumber.length > 20 || !checkpointId || checkpointId.length > 64) {
      res.status(400).json({ error: 'Valid raceId, bibNumber, and checkpointId are required.' });
      return;
    }

    const result = await withTestRunsLock(async () => {
      const sess = getOrCreateTestRunSession(sessionId, raceId);
      const id = isValidRecordId(body.id, 128) ? body.id : `test_scan_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
      const authUser = res.locals.accessSession as { uid?: unknown } | undefined;
      const record: ChipRead = {
        id,
        raceId,
        bibNumber,
        checkpointId,
        timestamp,
        source: body.source === 'rfid-bridge' ? 'rfid-bridge' : 'manual',
        recordedBy: typeof authUser?.uid === 'string' ? authUser.uid : 'sandbox',
        createdAt: new Date().toISOString(),
        ...(typeof body.chipId === 'string' && body.chipId.trim() ? { chipId: body.chipId.trim() } : {}),
        ...(typeof body.clockSource === 'string' && body.clockSource.trim() ? { clockSource: body.clockSource.trim() } : {}),
      };
      const sequenceAnomalies = evaluateChipReadSequenceAnomalies({
        raceId,
        bibNumber,
        checkpointId,
        timestamp,
        checkpointType: body.checkpointType,
        hasCheckInCheckpoint: body.hasCheckInCheckpoint,
        hasStartCheckpoint: body.hasStartCheckpoint,
        waveKey: body.waveKey,
        existingReads: sess.chipReads,
        waveStartsMap: sess.waveStartTimes,
        waveTimingMap: sess.waveTimingSettings,
      });
      if (sess.chipReads.length >= MAX_TEST_RUN_READS) {
        sess.chipReads.shift();
      }
      sess.chipReads.push(record);
      sess.updatedAt = new Date().toISOString();
      return { record, sequenceAnomalies };
    });

    res.json({ success: true, sandboxed: true, sessionId, chipRead: result.record, sequenceAnomalies: result.sequenceAnomalies });
  });

  app.post('/api/test-runs/:sessionId/waves', async (req, res) => {
    const sessionId = String(req.params.sessionId || '').trim();
    if (!isValidRecordId(sessionId, 128)) {
      res.status(400).json({ error: 'Valid sessionId is required.' });
      return;
    }
    const body = req.body as { raceId?: unknown; distance?: unknown; startedAt?: unknown; action?: unknown; settings?: unknown };
    const raceId = typeof body.raceId === 'string' ? body.raceId.trim() : '';
    const distance = typeof body.distance === 'string' ? body.distance.trim() : '';
    const action = body.action === 'reset' ? 'reset' : 'start';
    const startedAt = typeof body.startedAt === 'string' ? body.startedAt.trim() : '';
    if (!isValidRecordId(raceId, 128) || !distance || distance.length > 80 || FORBIDDEN_IDS.has(distance)) {
      res.status(400).json({ error: 'Valid raceId and distance are required.' });
      return;
    }
    if (action === 'start' && body.startedAt !== undefined && (!startedAt || Number.isNaN(Date.parse(startedAt)))) {
      res.status(400).json({ error: 'Valid ISO startedAt timestamp is required.' });
      return;
    }

    let parsedSettings: WaveTimingSettings | undefined;
    if (body.settings !== undefined) {
      const check = validateWaveTimingSettingsInput(body.settings);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      parsedSettings = check.value;
    }

    const updated = await withTestRunsLock(async () => {
      const sess = getOrCreateTestRunSession(sessionId, raceId);
      if (action === 'reset') {
        delete sess.waveStartTimes[distance];
      } else if (startedAt) {
        sess.waveStartTimes[distance] = startedAt;
      }
      if (parsedSettings) {
        sess.waveTimingSettings[distance] = parsedSettings;
      }
      sess.updatedAt = new Date().toISOString();
      return sess;
    });

    res.json({
      success: true,
      sandboxed: true,
      sessionId,
      waveStartTimes: updated.waveStartTimes,
      waveTimingSettings: updated.waveTimingSettings,
    });
  });

  app.post('/api/test-runs/:sessionId/reset', async (req, res) => {
    const sessionId = String(req.params.sessionId || '').trim();
    if (!isValidRecordId(sessionId, 128)) {
      res.status(400).json({ error: 'Valid sessionId is required.' });
      return;
    }
    await withTestRunsLock(async () => {
      testRunsStore.delete(sessionId);
    });
    res.json({ success: true, sandboxed: true, sessionId });
  });

  // ========== SERVER-SIDE IMAGE NORMALIZATION (MIME VALIDATION, EXIF STRIP, NO DOUBLE-COMPRESS) ==========
  app.post('/api/media/normalize', async (req, res) => {
    const body = req.body as { mimeType?: unknown; dataBase64?: unknown; forPdfCertificate?: unknown };
    const rawBase64 = typeof body?.dataBase64 === 'string' ? body.dataBase64.trim() : '';
    if (!rawBase64 || rawBase64.length > 7_000_000) {
      res.status(400).json({ error: 'Valid base64 image payload (up to 5 MB) is required.' });
      return;
    }
    const declaredMime = typeof body?.mimeType === 'string' ? body.mimeType.trim() : undefined;
    const forPdfCertificate = body?.forPdfCertificate === true;
    try {
      const inputBuf = Buffer.from(rawBase64, 'base64');
      const result = await normalizeUploadedImageBuffer(inputBuf, {
        declaredMime,
        forPdfCertificate,
      });
      res.json({
        success: true,
        mimeType: result.mimeType,
        dataBase64: result.buffer.toString('base64'),
        originalBytes: result.originalBytes,
        normalizedBytes: result.normalizedBytes,
        skippedRecompression: result.skippedRecompression,
        strippedMetadataSegments: result.strippedMetadataSegments,
        pdfFallbackApplied: result.pdfFallbackApplied,
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid image upload payload.' });
    }
  });

  // DELETE single chip read
  app.delete("/api/chip-reads/:id", async (req, res) => {
    const readId = req.params.id;
    if (!isValidRecordId(readId)) {
      res.status(400).json({ error: "Invalid chip read ID." });
      return;
    }
    const outcome = await withChipReadsLock(async () => {
      const existing = ownRecord(chipReads, readId);
      if (!existing) {
        return { status: 200 as const, body: { success: true, alreadyAbsent: true, message: `Chip read ${readId} already absent locally.` } };
      }
      delete chipReads[readId];
      chipReadCount = Math.max(0, chipReadCount - 1);
      try {
        await appendChipReadsWalLocked([{ op: 'delete', id: readId }]);
      } catch {
        chipReads[readId] = existing;
        chipReadCount += 1;
        return { status: 503 as const, body: { error: "Failed to persist chip read deletion locally." } };
      }
      chipReadsVersion += 1;
      return { status: 200 as const, body: { success: true, message: `Chip read ${readId} deleted.` } };
    });
    res.status(outcome.status).json(outcome.body);
  });

  // DELETE ALL (Reset timing data)
  app.post("/api/chip-reads/reset", async (_req, res) => {
    const outcome = await withChipReadsLock(async () => {
      const prevReads = chipReads;
      const prevCount = chipReadCount;
      chipReads = {};
      chipReadCount = 0;
      try {
        await appendChipReadsWalLocked([{ op: 'reset' }]);
      } catch {
        chipReads = prevReads;
        chipReadCount = prevCount;
        return { status: 503 as const, body: { error: "Failed to persist chip reads reset locally." } };
      }
      chipReadsVersion += 1;
      return { status: 200 as const, body: { success: true, message: "Local chip reads completely cleared." } };
    });
    res.status(outcome.status).json(outcome.body);
  });

  // ========== RAW RFID BRIDGE HAND-OFF ==========
  // The VF-787P Windows bridge is the only process that POSTs here.  The web
  // app polls or streams this queue while the operator is in Record Splits mode,
  // then applies its normal runner/chip validation and offline-safe persistence.
  const MAX_RFID_STREAM_CLIENTS = 64;
  const MAX_RFID_STREAM_TTL_MS = 30 * 60 * 1000;
  const rfidStreamClients = new Set<{ raceId: string; uid: string; expiresAt: number; res: express.Response; cleanup: () => void }>();
  const rfidTestStreamClients = new Set<{ uid: string; expiresAt: number; res: express.Response; cleanup: () => void }>();

  function broadcastTestChipEventToStreams(ev: RfidTestChipEvent): void {
    if (rfidTestStreamClients.size === 0) return;
    const nowMs = Date.now();
    const line = `event: test-rfid\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const client of rfidTestStreamClients) {
      if (nowMs >= client.expiresAt || isUidRevoked(client.uid) || client.res.writableEnded || client.res.destroyed) {
        client.cleanup();
        try { client.res.end(); } catch {}
        continue;
      }
      try {
        client.res.write(line);
      } catch {
        client.cleanup();
      }
    }
  }

  function broadcastRfidEventsToStreams(events: RfidBridgeEvent[]): void {
    if (events.length === 0 || rfidStreamClients.size === 0) return;
    const nowMs = Date.now();
    for (const client of rfidStreamClients) {
      if (nowMs >= client.expiresAt || isUidRevoked(client.uid) || client.res.writableEnded || client.res.destroyed) {
        client.cleanup();
        try { client.res.end(); } catch {}
        continue;
      }
      const matching = events.filter((ev) => ev.raceId === client.raceId);
      if (matching.length === 0) continue;
      try {
        client.res.write(`event: rfid\ndata: ${JSON.stringify({ events: matching, latestSeq: nextRfidServerSeq - 1 })}\n\n`);
      } catch {
        client.cleanup();
      }
    }
  }

  function parseRfidBridgeInput(eventData: Partial<RfidBridgeEvent>): {
    ok: true;
    value: {
      id: string;
      epc: string;
      antenna: number;
      timestamp: string;
      readerSequence?: number;
      monotonicTicks?: string;
      monotonicFrequency?: string;
      clockSource?: string;
      peakRssi?: number;
      hitCount?: number;
      entryAntenna?: number;
      peakAntenna?: number;
      exitAntenna?: number;
      crossingMethod?: string;
      firstSeenDeltaMs?: number;
      readerId?: string;
    };
  } | { ok: false; error: string } {
    const id = typeof eventData.id === 'string' ? eventData.id.trim() : '';
    const epc = typeof eventData.epc === 'string' ? eventData.epc.trim().toUpperCase() : '';
    const antenna = Number(eventData.antenna);
    const timestamp = typeof eventData.timestamp === 'string' ? eventData.timestamp : '';

    if (
      !isValidRecordId(id, 128) ||
      !/^[0-9A-F]{8,128}$/.test(epc) ||
      !Number.isInteger(antenna) || antenna < 1 || antenna > 8 ||
      timestamp.length > 64 || Number.isNaN(Date.parse(timestamp)) ||
      (eventData.readerSequence !== undefined && (!Number.isSafeInteger(eventData.readerSequence) || eventData.readerSequence < 0)) ||
      (eventData.monotonicTicks !== undefined && (typeof eventData.monotonicTicks !== 'string' || !/^\d{1,30}$/.test(eventData.monotonicTicks))) ||
      (eventData.monotonicFrequency !== undefined && (typeof eventData.monotonicFrequency !== 'string' || !/^\d{1,30}$/.test(eventData.monotonicFrequency))) ||
      (eventData.clockSource !== undefined && (typeof eventData.clockSource !== 'string' || eventData.clockSource.length > 64))
    ) {
      return { ok: false, error: 'Expected valid id, hexadecimal EPC, antenna (1-8), and ISO timestamp.' };
    }
    const peakRssi = Number(eventData.peakRssi);
    const hitCount = Number(eventData.hitCount);
    const entryAntenna = Number(eventData.entryAntenna);
    const peakAntenna = Number(eventData.peakAntenna);
    const exitAntenna = Number(eventData.exitAntenna);
    const firstSeenDeltaMs = Number(eventData.firstSeenDeltaMs);
    return {
      ok: true,
      value: {
        id,
        epc,
        antenna,
        timestamp,
        ...(Number.isSafeInteger(eventData.readerSequence) ? { readerSequence: eventData.readerSequence } : {}),
        ...(typeof eventData.monotonicTicks === 'string' ? { monotonicTicks: eventData.monotonicTicks } : {}),
        ...(typeof eventData.monotonicFrequency === 'string' ? { monotonicFrequency: eventData.monotonicFrequency } : {}),
        ...(typeof eventData.clockSource === 'string' && eventData.clockSource.trim() ? { clockSource: eventData.clockSource.trim() } : {}),
        ...(Number.isFinite(peakRssi) && peakRssi >= -130 && peakRssi <= 0 ? { peakRssi: Math.round(peakRssi) } : {}),
        ...(Number.isInteger(hitCount) && hitCount > 0 && hitCount <= 1000 ? { hitCount } : {}),
        ...(Number.isInteger(entryAntenna) && entryAntenna >= 1 && entryAntenna <= 8 ? { entryAntenna } : {}),
        ...(Number.isInteger(peakAntenna) && peakAntenna >= 1 && peakAntenna <= 8 ? { peakAntenna } : {}),
        ...(Number.isInteger(exitAntenna) && exitAntenna >= 1 && exitAntenna <= 8 ? { exitAntenna } : {}),
        ...(typeof eventData.crossingMethod === 'string' && eventData.crossingMethod.trim() ? { crossingMethod: eventData.crossingMethod.trim().slice(0, 32) } : {}),
        ...(Number.isFinite(firstSeenDeltaMs) && firstSeenDeltaMs >= 0 && firstSeenDeltaMs <= 10_000 ? { firstSeenDeltaMs: Math.round(firstSeenDeltaMs) } : {}),
        ...(typeof eventData.readerId === 'string' && eventData.readerId.trim() ? { readerId: eventData.readerId.trim().slice(0, 64) } : {}),
      },
    };
  }

  // Ephemeral sandboxed Test-Chip stream (never writes to WAL, spool, or official rfidEvents)
  app.post('/api/rfid-test-events', (req, res) => {
    const raw = req.body as Record<string, unknown>;
    const epc = typeof raw?.epc === 'string' ? raw.epc.trim().toUpperCase() : '';
    const antenna = Number(raw?.antenna);
    const rssi = Number(raw?.rssi);
    if (!/^[0-9A-F]{8,128}$/.test(epc) || !Number.isInteger(antenna) || antenna < 1 || antenna > 8) {
      res.status(400).json({ error: 'Valid hexadecimal EPC and antenna (1-8) are required.' });
      return;
    }
    const zone = typeof raw?.zone === 'string' && raw.zone.trim() ? raw.zone.trim().slice(0, 32) : `ANT${antenna}`;
    const ev: RfidTestChipEvent = {
      epc,
      antenna,
      zone,
      rssi: Number.isFinite(rssi) ? Math.max(-120, Math.min(0, Math.round(rssi))) : -60,
      ...(Number.isFinite(Number(raw?.phase)) ? { phase: Math.round(Number(raw.phase)) } : {}),
      ...(Number.isFinite(Number(raw?.frequency)) ? { frequency: Math.round(Number(raw.frequency)) } : {}),
      isTestChip: true,
      ...(raw?.isLockedTestChip === true ? { isLockedTestChip: true } : {}),
      timestamp: typeof raw?.timestamp === 'string' && !Number.isNaN(Date.parse(raw.timestamp)) ? raw.timestamp : new Date().toISOString(),
    };
    broadcastTestChipEventToStreams(ev);
    res.status(202).json({ ok: true, sandboxed: true });
  });

  app.get('/api/rfid-test-events/stream', (req, res) => {
    if (rfidTestStreamClients.size >= MAX_RFID_STREAM_CLIENTS) {
      res.status(503).json({ error: 'Too many active test-chip stream connections.' });
      return;
    }
    const session = res.locals.accessSession as { uid?: unknown; exp?: unknown } | undefined;
    const uid = typeof session?.uid === 'string' ? session.uid : '';
    const sessionExp = typeof session?.exp === 'number' && Number.isFinite(session.exp) ? session.exp : Number.POSITIVE_INFINITY;
    const expiresAt = Math.min(sessionExp, Date.now() + MAX_RFID_STREAM_TTL_MS);

    req.socket?.setTimeout(0);
    req.socket?.setNoDelay(true);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: ready\ndata: ${JSON.stringify({ sandboxed: true })}\n\n`);

    const client = {
      uid,
      expiresAt,
      res,
      cleanup: () => {
        clearInterval(keepalive);
        rfidTestStreamClients.delete(client);
      },
    };
    const keepalive = setInterval(() => {
      if (Date.now() >= client.expiresAt || isUidRevoked(client.uid)) {
        client.cleanup();
        try { res.end(); } catch {}
        return;
      }
      try { res.write(': keepalive\n\n'); } catch { client.cleanup(); }
    }, 15_000);
    rfidTestStreamClients.add(client);
    req.on('close', client.cleanup);
  });

  app.get("/api/rfid-events", (req, res) => {
    pruneRfidEvents();
    const raceId = typeof req.query.raceId === 'string' ? req.query.raceId : '';
    const headOnly = req.query.headOnly === '1' || req.query.headOnly === 'true';
    const latestSeq = Math.max(0, nextRfidServerSeq - 1);
    const serverNow = new Date().toISOString();
    if (headOnly) {
      res.json({ events: [], latestSeq, serverNow });
      return;
    }
    const afterSeqRaw = typeof req.query.afterSeq === 'string' ? Number.parseInt(req.query.afterSeq, 10) : Number.NaN;
    const hasAfterSeq = Number.isInteger(afterSeqRaw) && afterSeqRaw >= 0;
    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : Number.NaN;
    const hasLimit = Number.isInteger(limitRaw) && limitRaw > 0;
    const pageLimit = hasLimit ? Math.min(limitRaw, 10_000) : Number.POSITIVE_INFINITY;
    const afterTimestampRaw = typeof req.query.afterTimestamp === 'string' ? req.query.afterTimestamp : '';
    const beforeTimestampRaw = typeof req.query.beforeTimestamp === 'string' ? req.query.beforeTimestamp : '';
    const afterTsMs = afterTimestampRaw ? Date.parse(afterTimestampRaw) : Number.NaN;
    const beforeTsMs = beforeTimestampRaw ? Date.parse(beforeTimestampRaw) : Number.NaN;
    const hasAfterTs = !Number.isNaN(afterTsMs);
    const hasBeforeTs = !Number.isNaN(beforeTsMs);
    const afterRaw = typeof req.query.after === 'string' ? req.query.after : '';
    const after = Date.parse(afterRaw);
    const startIdx = hasAfterSeq
      ? lowerBoundRfidAfterSeq(rfidEventsOrdered, afterSeqRaw)
      : 0;
    const events: RfidBridgeEvent[] = [];
    let hasMore = false;
    for (let i = startIdx; i < rfidEventsOrdered.length; i += 1) {
      const event = rfidEventsOrdered[i];
      if (event.raceId !== raceId) continue;
      if (hasAfterSeq && (event.serverSeq ?? 0) <= afterSeqRaw) continue;
      if (hasAfterTs || hasBeforeTs) {
        const eventTsMs = Date.parse(event.timestamp);
        if (Number.isNaN(eventTsMs)) continue;
        if (hasAfterTs && eventTsMs < afterTsMs) continue;
        if (hasBeforeTs && eventTsMs > beforeTsMs) continue;
      } else if (!hasAfterSeq && !Number.isNaN(after) && eventReceivedMs(event) < after) {
        continue;
      }
      if (events.length >= pageLimit) {
        hasMore = true;
        break;
      }
      events.push(event);
    }
    const nextAfterSeq = events.length > 0
      ? (events[events.length - 1].serverSeq ?? (hasAfterSeq ? afterSeqRaw : 0))
      : (hasAfterSeq ? afterSeqRaw : 0);
    if (hasLimit) {
      res.json({ events, latestSeq, serverNow, hasMore, nextAfterSeq });
      return;
    }
    res.json({ events, latestSeq, serverNow });
  });

  app.get("/api/rfid-events/stream", (req, res) => {
    if (rfidStreamClients.size >= MAX_RFID_STREAM_CLIENTS) {
      res.status(503).json({ error: 'Too many active RFID stream connections.' });
      return;
    }
    const session = res.locals.accessSession as { uid?: unknown; exp?: unknown } | undefined;
    const uid = typeof session?.uid === 'string' ? session.uid : '';
    const sessionExp = typeof session?.exp === 'number' && Number.isFinite(session.exp) ? session.exp : Number.POSITIVE_INFINITY;
    const expiresAt = Math.min(sessionExp, Date.now() + MAX_RFID_STREAM_TTL_MS);
    const raceId = typeof req.query.raceId === 'string' ? req.query.raceId : '';
    const afterSeqRaw = typeof req.query.afterSeq === 'string' ? Number.parseInt(req.query.afterSeq, 10) : 0;
    const afterSeq = Number.isInteger(afterSeqRaw) && afterSeqRaw >= 0 ? afterSeqRaw : 0;

    req.socket?.setTimeout(0);
    req.socket?.setNoDelay(true);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const startIdx = lowerBoundRfidAfterSeq(rfidEventsOrdered, afterSeq);
    const backlog: RfidBridgeEvent[] = [];
    for (let i = startIdx; i < rfidEventsOrdered.length; i += 1) {
      const event = rfidEventsOrdered[i];
      if (event.raceId === raceId && (event.serverSeq ?? 0) > afterSeq) {
        backlog.push(event);
      }
    }
    if (backlog.length > 0) {
      const latestSeq = nextRfidServerSeq - 1;
      for (let i = 0; i < backlog.length; i += 250) {
        const chunk = backlog.slice(i, i + 250);
        res.write(`event: rfid\ndata: ${JSON.stringify({ events: chunk, latestSeq })}\n\n`);
      }
    } else {
      res.write(`event: ready\ndata: ${JSON.stringify({ latestSeq: nextRfidServerSeq - 1 })}\n\n`);
    }

    const client = {
      raceId,
      uid,
      expiresAt,
      res,
      cleanup: () => {
        clearInterval(keepalive);
        rfidStreamClients.delete(client);
      },
    };
    const keepalive = setInterval(() => {
      if (Date.now() >= client.expiresAt || isUidRevoked(client.uid)) {
        client.cleanup();
        try { res.end(); } catch {}
        return;
      }
      try {
        res.write(': keepalive\n\n');
      } catch {
        client.cleanup();
      }
    }, 15_000);
    rfidStreamClients.add(client);
    req.on('close', client.cleanup);
  });

  app.post("/api/rfid-events", async (req, res) => {
    if (isTestModeRequest(req)) {
      res.status(409).json({ error: 'Blocked: testMode requests cannot write to production RFID events.', testModeBlocked: true });
      return;
    }
    const parsed = parseRfidBridgeInput(req.body as Partial<RfidBridgeEvent>);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const data = parsed.value;
    const outcome = await withRfidEventsLock(async () => {
      const existingEvent = ownRecord(rfidEvents, data.id);
      if (existingEvent) {
        return { ok: true as const, status: 200, event: existingEvent, isNew: false };
      }
      pruneRfidEvents();
      evictOldestRfidEventsLocked(1);
      const receivedAtMs = Date.now();
      const serverSeq = nextRfidServerSeq;
      nextRfidServerSeq += 1;
      const event: RfidBridgeEvent = {
        ...(data.readerSequence !== undefined ? { readerSequence: data.readerSequence } : {}),
        ...(data.monotonicTicks ? { monotonicTicks: data.monotonicTicks } : {}),
        ...(data.monotonicFrequency ? { monotonicFrequency: data.monotonicFrequency } : {}),
        ...(data.peakRssi !== undefined ? { peakRssi: data.peakRssi } : {}),
        ...(data.hitCount !== undefined ? { hitCount: data.hitCount } : {}),
        ...(data.entryAntenna !== undefined ? { entryAntenna: data.entryAntenna } : {}),
        ...(data.peakAntenna !== undefined ? { peakAntenna: data.peakAntenna } : {}),
        ...(data.exitAntenna !== undefined ? { exitAntenna: data.exitAntenna } : {}),
        ...(data.crossingMethod ? { crossingMethod: data.crossingMethod } : {}),
        ...(data.firstSeenDeltaMs !== undefined ? { firstSeenDeltaMs: data.firstSeenDeltaMs } : {}),
        ...(data.readerId ? { readerId: data.readerId } : {}),
        clockSource: data.clockSource || 'bridge-receipt',
        raceId: getEffectiveBridgeRaceId(),
        id: data.id,
        epc: data.epc,
        antenna: data.antenna,
        timestamp: data.timestamp,
        receivedAt: new Date(receivedAtMs).toISOString(),
        receivedAtMs,
        serverSeq,
      };
      rfidEvents[data.id] = event;
      rfidEventsOrdered.push(event);
      rfidEventCount += 1;
      try {
        await appendRfidEventsWalLocked([event]);
      } catch {
        delete rfidEvents[data.id];
        rfidEventsOrdered.pop();
        rfidEventCount = Math.max(0, rfidEventCount - 1);
        return { ok: false as const, status: 503, error: 'Failed to persist RFID event locally.' };
      }
      return { ok: true as const, status: 201, event, isNew: true };
    });
    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    if (outcome.isNew) {
      broadcastRfidEventsToStreams([outcome.event]);
    }
    res.status(outcome.status).json({ success: true, event: outcome.event });
  });

  app.post("/api/rfid-events/batch", async (req, res) => {
    if (isTestModeRequest(req)) {
      res.status(409).json({ error: 'Blocked: testMode requests cannot write to production RFID events.', testModeBlocked: true });
      return;
    }
    const rawEvents = (req.body as { events?: Partial<RfidBridgeEvent>[] })?.events;
    if (!Array.isArray(rawEvents) || rawEvents.length === 0 || rawEvents.length > 500) {
      res.status(400).json({ error: 'Expected events array with 1 to 500 items.' });
      return;
    }
    const parsedItems = rawEvents.map((item) => isPlainRecord(item) ? parseRfidBridgeInput(item) : ({ ok: false as const, error: 'Invalid event object.' }));
    const invalid = parsedItems.find((item) => !item.ok);
    if (invalid && !invalid.ok) {
      res.status(400).json({ error: invalid.error });
      return;
    }

    const outcome = await withRfidEventsLock(async () => {
      pruneRfidEvents();
      const activeRaceId = getEffectiveBridgeRaceId();
      const newlyAdded: RfidBridgeEvent[] = [];
      const results: RfidBridgeEvent[] = [];
      const receivedAtMs = Date.now();
      let newSlotsNeeded = 0;
      for (const entry of parsedItems) {
        if (entry.ok && !ownRecord(rfidEvents, entry.value.id)) {
          newSlotsNeeded += 1;
        }
      }
      evictOldestRfidEventsLocked(newSlotsNeeded);

      for (const entry of parsedItems) {
        if (!entry.ok) continue;
        const data = entry.value;
        const existing = ownRecord(rfidEvents, data.id);
        if (existing) {
          results.push(existing);
          continue;
        }
        const serverSeq = nextRfidServerSeq;
        nextRfidServerSeq += 1;
        const event: RfidBridgeEvent = {
          ...(data.readerSequence !== undefined ? { readerSequence: data.readerSequence } : {}),
          ...(data.monotonicTicks ? { monotonicTicks: data.monotonicTicks } : {}),
          ...(data.monotonicFrequency ? { monotonicFrequency: data.monotonicFrequency } : {}),
          ...(data.peakRssi !== undefined ? { peakRssi: data.peakRssi } : {}),
          ...(data.hitCount !== undefined ? { hitCount: data.hitCount } : {}),
          ...(data.entryAntenna !== undefined ? { entryAntenna: data.entryAntenna } : {}),
          ...(data.peakAntenna !== undefined ? { peakAntenna: data.peakAntenna } : {}),
          ...(data.exitAntenna !== undefined ? { exitAntenna: data.exitAntenna } : {}),
          ...(data.crossingMethod ? { crossingMethod: data.crossingMethod } : {}),
          ...(data.firstSeenDeltaMs !== undefined ? { firstSeenDeltaMs: data.firstSeenDeltaMs } : {}),
          ...(data.readerId ? { readerId: data.readerId } : {}),
          clockSource: data.clockSource || 'bridge-receipt',
          raceId: activeRaceId,
          id: data.id,
          epc: data.epc,
          antenna: data.antenna,
          timestamp: data.timestamp,
          receivedAt: new Date(receivedAtMs).toISOString(),
          receivedAtMs,
          serverSeq,
        };
        rfidEvents[data.id] = event;
        rfidEventsOrdered.push(event);
        newlyAdded.push(event);
        results.push(event);
      }

      rfidEventCount += newlyAdded.length;
      try {
        await appendRfidEventsWalLocked(newlyAdded);
      } catch {
        for (const ev of newlyAdded) delete rfidEvents[ev.id];
        if (newlyAdded.length > 0) rfidEventsOrdered.length -= newlyAdded.length;
        rfidEventCount = Math.max(0, rfidEventCount - newlyAdded.length);
        return { ok: false as const, status: 503, error: 'Failed to persist RFID event batch locally.' };
      }
      return { ok: true as const, newlyAdded, results };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    if (outcome.newlyAdded.length > 0) {
      broadcastRfidEventsToStreams(outcome.newlyAdded);
    }
    res.status(201).json({ success: true, accepted: outcome.results.length, newCount: outcome.newlyAdded.length, events: outcome.results });
  });

  // ========== SAME-ORIGIN CLOUD FUNCTIONS PROXY (LOCAL / LAN HUB) ==========
  // Forwards allowlisted accessApi and communityApi calls from http://localhost or LAN IPs
  // so production Cloud Functions keep Zero Trust CORS locked to hosted origins.
  app.use(`${DEV_FUNCTIONS_PROXY_PREFIX}/communityApi/*`, express.json({ limit: '2.5mb' }));
  app.post(`${DEV_FUNCTIONS_PROXY_PREFIX}/:fnName/*`, async (req, res) => {
    const fnName = String(req.params.fnName || '');
    const subPath = String((req.params as Record<string, string>)[0] || '');
    const upstreamUrl = resolveDevProxyUpstreamUrl(fnName, subPath);
    if (!upstreamUrl) {
      res.status(400).json({ error: 'Invalid dev function proxy target.' });
      return;
    }
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Origin: 'https://racepulseph.web.app',
      };
      const authHeader = req.get('Authorization');
      if (authHeader) headers.Authorization = authHeader;
      const appCheckHeader = req.get('X-Firebase-AppCheck');
      if (appCheckHeader) headers['X-Firebase-AppCheck'] = appCheckHeader;
      const reqIdHeader = req.get('X-Request-Id');
      if (reqIdHeader) headers['X-Request-Id'] = reqIdHeader;
      const idempotencyHeader = req.get('Idempotency-Key');
      if (idempotencyHeader) headers['Idempotency-Key'] = idempotencyHeader;
      const turnstileHeader = req.get('X-Turnstile-Token');
      if (turnstileHeader) headers['X-Turnstile-Token'] = turnstileHeader;

      const upstream = await fetch(upstreamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(req.body ?? {}),
        signal: AbortSignal.timeout(20_000),
      });

      const retryAfter = upstream.headers.get('retry-after');
      if (retryAfter) res.setHeader('Retry-After', retryAfter);
      const upstreamReqId = upstream.headers.get('x-request-id');
      if (upstreamReqId) res.setHeader('X-Request-Id', upstreamReqId);
      const contentType = upstream.headers.get('content-type') || 'application/json';
      res.setHeader('Content-Type', contentType);
      const text = await upstream.text();
      res.status(upstream.status).send(text);
    } catch (err) {
      console.warn('[dev-functions-proxy] upstream request failed', err instanceof Error ? err.message : String(err));
      res.status(502).json({ error: 'Unable to reach RacePulsePH Cloud Functions from local hub proxy.' });
    }
  });

  // ========== VITE / STATIC WEB FILES SERVING ==========

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath, {
      maxAge: '1y',
      immutable: true,
      setHeaders: (res, filePath) => {
        const base = path.basename(filePath);
        if (base === 'index.html' || base === 'sw.js' || base === 'manifest.webmanifest') {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }));
    app.get("*", (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n======================================================`);
    console.log(`🚀 RACEPULSEPH BACKEND HUB RUNNING ONLINE!`);
    console.log(`🔗 Local Terminal Host: http://localhost:${PORT}`);
    console.log(`💻 LAN Wi-Fi Hotspot IP: http://<YOUR_LAPTOP_IP_HERE>:${PORT}`);
    console.log(`======================================================\n`);
  });

  server.on('error', (err) => {
    console.error('[Local Server] HTTP server error:', err);
  });

  // Mitigate Slowloris / slow-client socket exhaustion
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;

  let shuttingDown = false;
  const shutdownGracefully = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    saveChipReadsDBNowSync();
    saveRfidEventsDBNowSync();
    for (const client of rfidStreamClients) {
      try { client.res.end(); } catch {}
    }
    rfidStreamClients.clear();
    const forceTimer = setTimeout(() => process.exit(0), 5000);
    forceTimer.unref?.();
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdownGracefully);
  process.once('SIGTERM', shutdownGracefully);
  process.stdin?.once('end', shutdownGracefully);
}

process.on('uncaughtException', (err) => {
  console.error('[Local Server] Uncaught exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Local Server] Unhandled rejection:', reason);
});

startServer();
