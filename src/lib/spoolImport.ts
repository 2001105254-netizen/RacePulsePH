import { buildChipReadId } from './chipReadId';
import { timestampTicks } from './preciseTime';
import { isUnnamedFreeSlot, runnerEntryCategory } from './raceEntry';
import {
  checkpointType,
  DEFAULT_PRE_GUN_START_GRACE_MS,
  getWaveStartTime,
} from './timing';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../types';

export const SPOOL_IMPORT_MAX_BYTES = 100 * 1024 * 1024; // 100 MB (covers full 150k-event spools)
export const SPOOL_IMPORT_ACCEPT_RE = /\.(ndjson|jsonl|json|txt)$/i;

const VALID_HEX_EPC_RE = /^[0-9A-F]{8,128}$/;
const DIGITS_RE = /^\d{1,32}$/;

export interface SpoolRawEvent {
  id: string;
  epc: string;
  antenna: number;
  timestamp: string;
  timestampMs: number;
  receivedAt?: string;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;
  fromDeadLetter?: boolean;
}

export interface ParsedSpoolSummary {
  events: SpoolRawEvent[];
  totalLines: number;
  malformedLines: number;
  duplicateEventIds: number;
  uniqueEpcs: number;
  antennasPresent: number[];
  earliestTimestamp: string | null;
  latestTimestamp: string | null;
}

export interface SpoolMatchedPreviewRow {
  record: ChipRead;
  runnerName: string;
  distance: string;
  epc: string;
  sightingCount: number;
  upgradedFromCorralGun?: boolean;
}

export interface SpoolUnmatchedEpc {
  id: string;
  epc: string;
  antenna: number;
  timestamp: string;
  receivedAt: string;
  checkpointId: string;
  checkpointLabel: string;
  sightingCount: number;
  bridgeEventId: string;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;
}

export interface SpoolImportPlanOptions {
  events: SpoolRawEvent[];
  race: Race;
  checkpointId: string;
  runners: RunnerProfile[];
  existingChipReads: ChipRead[];
  recordedBy: string;
  nowIso?: string;
  afterTimestamp?: string;
  beforeTimestamp?: string;
  antennas?: number[];
  duplicatePolicy?: 'earliest' | 'latest';
  intermediateDedupeMs?: number;
}

export interface SpoolImportPlan {
  checkpoint: Checkpoint | null;
  totalInputEvents: number;
  filteredOutCount: number;
  recordsToSave: ChipRead[];
  matchedRows: SpoolMatchedPreviewRow[];
  collapsedDuplicateReads: number;
  alreadyRecordedCount: number;
  alreadyRecordedBibs: string[];
  unmatchedSightingsCount: number;
  unmatchedUniqueEpcs: SpoolUnmatchedEpc[];
}

function normalizeScanKey(value: string): string {
  return value.trim().toUpperCase();
}

function deterministicEventId(epc: string, timestamp: string, antenna: number, readerSequence?: number): string {
  const raw = `${epc}|${timestamp}|${antenna}|${readerSequence ?? ''}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `sp_${p1}${p2}`;
}

function readStringField(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function readNumberField(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number(value.trim());
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function parseRawObjectToSpoolEvent(raw: unknown): SpoolRawEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  let fromDeadLetter = false;
  let target = record;
  if (record.ev && typeof record.ev === 'object' && !Array.isArray(record.ev)) {
    target = record.ev as Record<string, unknown>;
    fromDeadLetter = true;
  }

  const epcRaw = readStringField(target, 'epc', 'Epc', 'EPC');
  if (!epcRaw) return null;
  const epc = epcRaw.toUpperCase();
  if (!VALID_HEX_EPC_RE.test(epc)) return null;

  const timestamp = readStringField(target, 'timestamp', 'Timestamp', 'ts');
  if (!timestamp || timestamp.length > 64) return null;
  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs)) return null;

  const antennaNum = readNumberField(target, 'antenna', 'Antenna', 'ant');
  const antenna = antennaNum !== undefined && Number.isInteger(antennaNum) && antennaNum >= 1 && antennaNum <= 8
    ? antennaNum
    : 1;

  const seqNum = readNumberField(target, 'readerSequence', 'ReaderSequence');
  const readerSequence = seqNum !== undefined && Number.isSafeInteger(seqNum) && seqNum >= 0 ? seqNum : undefined;

  const rawId = readStringField(target, 'id', 'Id', 'bridgeEventId');
  const id = (rawId ? rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) : '') ||
    deterministicEventId(epc, timestamp, antenna, readerSequence);

  const monotonicTicksRaw = readStringField(target, 'monotonicTicks', 'MonotonicTicks');
  const monotonicTicks = monotonicTicksRaw && DIGITS_RE.test(monotonicTicksRaw) ? monotonicTicksRaw : undefined;

  const monotonicFrequencyRaw = readStringField(target, 'monotonicFrequency', 'MonotonicFrequency');
  const monotonicFrequency = monotonicFrequencyRaw && DIGITS_RE.test(monotonicFrequencyRaw) ? monotonicFrequencyRaw : undefined;

  const clockSourceRaw = readStringField(target, 'clockSource', 'ClockSource');
  const clockSource = clockSourceRaw ? clockSourceRaw.slice(0, 64) : undefined;

  const receivedAt = readStringField(target, 'receivedAt', 'ReceivedAt');

  return {
    id,
    epc,
    antenna,
    timestamp,
    timestampMs,
    ...(receivedAt ? { receivedAt } : {}),
    ...(readerSequence !== undefined ? { readerSequence } : {}),
    ...(monotonicTicks ? { monotonicTicks } : {}),
    ...(monotonicFrequency ? { monotonicFrequency } : {}),
    ...(clockSource ? { clockSource } : {}),
    ...(fromDeadLetter ? { fromDeadLetter } : {}),
  };
}

export function compareSpoolEventsChronological(a: SpoolRawEvent, b: SpoolRawEvent): number {
  if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
  const ta = timestampTicks(a.timestamp);
  const tb = timestampTicks(b.timestamp);
  if (ta !== undefined && tb !== undefined && ta !== tb) return ta < tb ? -1 : 1;
  const seqA = a.readerSequence ?? 0;
  const seqB = b.readerSequence ?? 0;
  if (seqA !== seqB) return seqA - seqB;
  return a.id.localeCompare(b.id);
}

/**
 * Parses RacePulse spool files without mutating any source data.
 * Accepts NDJSON (`spool.ndjson`, `dead-letter.ndjson`, `local_rfid_events.ndjson`),
 * JSON arrays, `{ events: [...] }`, and JSON object maps (`local_rfid_events.json`).
 */
export function parseSpoolContent(rawText: string): ParsedSpoolSummary {
  const events: SpoolRawEvent[] = [];
  const seenIds = new Set<string>();
  const uniqueEpcSet = new Set<string>();
  const antennaSet = new Set<number>();

  let totalLines = 0;
  let malformedLines = 0;
  let duplicateEventIds = 0;
  let earliestMs = Number.POSITIVE_INFINITY;
  let latestMs = Number.NEGATIVE_INFINITY;
  let earliestTimestamp: string | null = null;
  let latestTimestamp: string | null = null;

  const acceptEvent = (ev: SpoolRawEvent | null) => {
    if (!ev) {
      malformedLines += 1;
      return;
    }
    if (seenIds.has(ev.id)) {
      duplicateEventIds += 1;
      return;
    }
    seenIds.add(ev.id);
    uniqueEpcSet.add(ev.epc);
    antennaSet.add(ev.antenna);
    if (ev.timestampMs < earliestMs) {
      earliestMs = ev.timestampMs;
      earliestTimestamp = ev.timestamp;
    }
    if (ev.timestampMs > latestMs) {
      latestMs = ev.timestampMs;
      latestTimestamp = ev.timestamp;
    }
    events.push(ev);
  };

  const trimmedAll = rawText.trim();
  if (!trimmedAll) {
    return {
      events,
      totalLines: 0,
      malformedLines: 0,
      duplicateEventIds: 0,
      uniqueEpcs: 0,
      antennasPresent: [],
      earliestTimestamp: null,
      latestTimestamp: null,
    };
  }

  // Detect single JSON document (array, { events: [...] }, or local_rfid_events.json object map)
  // vs newline-delimited NDJSON.
  let parsedAsWholeJson = false;
  if (trimmedAll.startsWith('[') || (trimmedAll.startsWith('{') && !trimmedAll.includes('\n{'))) {
    try {
      const whole = JSON.parse(trimmedAll) as unknown;
      if (Array.isArray(whole)) {
        parsedAsWholeJson = true;
        totalLines = whole.length;
        for (const item of whole) acceptEvent(parseRawObjectToSpoolEvent(item));
      } else if (whole && typeof whole === 'object') {
        const wholeObj = whole as Record<string, unknown>;
        if (Array.isArray(wholeObj.events)) {
          parsedAsWholeJson = true;
          totalLines = wholeObj.events.length;
          for (const item of wholeObj.events) acceptEvent(parseRawObjectToSpoolEvent(item));
        } else if (
          typeof wholeObj.epc === 'string' ||
          typeof wholeObj.Epc === 'string' ||
          (wholeObj.ev && typeof wholeObj.ev === 'object')
        ) {
          parsedAsWholeJson = true;
          totalLines = 1;
          acceptEvent(parseRawObjectToSpoolEvent(wholeObj));
        } else {
          // Map of id -> event (e.g., local_rfid_events.json)
          const values = Object.values(wholeObj);
          parsedAsWholeJson = true;
          totalLines = values.length;
          for (const item of values) acceptEvent(parseRawObjectToSpoolEvent(item));
        }
      }
    } catch {
      parsedAsWholeJson = false;
    }
  }

  if (!parsedAsWholeJson) {
    // Fast line scan without creating giant intermediate arrays for 70k+ lines
    let start = 0;
    const len = rawText.length;
    while (start < len) {
      let end = rawText.indexOf('\n', start);
      if (end === -1) end = len;
      const line = rawText.slice(start, end).trim();
      start = end + 1;
      if (!line) continue;
      totalLines += 1;
      try {
        const parsedLine = JSON.parse(line) as unknown;
        acceptEvent(parseRawObjectToSpoolEvent(parsedLine));
      } catch {
        malformedLines += 1;
      }
    }
  }

  return {
    events,
    totalLines,
    malformedLines,
    duplicateEventIds,
    uniqueEpcs: uniqueEpcSet.size,
    antennasPresent: [...antennaSet].sort((a, b) => a - b),
    earliestTimestamp,
    latestTimestamp,
  };
}

function buildActiveDequeueMap(chipReads: ChipRead[]): Map<string, number> {
  const latestDeq = new Map<string, number>();
  const latestRst = new Map<string, number>();
  for (const read of chipReads) {
    if (read.checkpointId !== '__dequeue__' && read.checkpointId !== '__restore__') continue;
    const bibKey = normalizeScanKey(read.bibNumber);
    const ts = Date.parse(read.timestamp);
    if (Number.isNaN(ts)) continue;
    const target = read.checkpointId === '__dequeue__' ? latestDeq : latestRst;
    if (ts > (target.get(bibKey) ?? Number.NEGATIVE_INFINITY)) {
      target.set(bibKey, ts);
    }
  }
  const active = new Map<string, number>();
  for (const [bibKey, deqTs] of latestDeq.entries()) {
    const rstTs = latestRst.get(bibKey);
    if (rstTs === undefined || deqTs > rstTs) {
      active.set(bibKey, deqTs);
    }
  }
  return active;
}

function toChipRead(
  ev: SpoolRawEvent,
  raceId: string,
  checkpointId: string,
  runner: RunnerProfile,
  scannedChip: boolean,
  recordedBy: string,
  nowIso: string,
): ChipRead {
  const safeBridgeId = ev.id.slice(0, 80);
  return {
    id: buildChipReadId({
      raceId,
      bibNumber: runner.bibNumber,
      checkpointId,
      uniqueSuffix: safeBridgeId,
    }),
    raceId,
    bibNumber: runner.bibNumber,
    ...(scannedChip && runner.chipId ? { chipId: runner.chipId } : {}),
    checkpointId,
    timestamp: ev.timestamp,
    bridgeEventId: safeBridgeId,
    antenna: ev.antenna,
    clockSource: ev.clockSource || 'bridge-receipt',
    ...(ev.readerSequence !== undefined ? { readerSequence: ev.readerSequence } : {}),
    ...(ev.monotonicTicks ? { monotonicTicks: ev.monotonicTicks } : {}),
    ...(ev.monotonicFrequency ? { monotonicFrequency: ev.monotonicFrequency } : {}),
    source: 'rfid-bridge',
    recordedBy,
    createdAt: nowIso,
  };
}

/**
 * Pure dry-run planner: maps raw spooled sightings to runners and a target checkpoint,
 * enforces idempotency against existing reads, collapses repeated sightings, and
 * preserves original scan timestamps + unmatched EPCs for review.
 */
export function planSpoolImport(options: SpoolImportPlanOptions): SpoolImportPlan {
  const {
    events,
    race,
    checkpointId,
    runners,
    existingChipReads,
    recordedBy,
    nowIso = new Date().toISOString(),
    afterTimestamp,
    beforeTimestamp,
    antennas,
    duplicatePolicy = 'earliest',
    intermediateDedupeMs = 60_000,
  } = options;

  const orderedCheckpoints = [...(race.checkpoints || [])].sort((a, b) => a.order - b.order);
  const cpIndex = orderedCheckpoints.findIndex((cp) => cp.id === checkpointId);
  const checkpoint = cpIndex >= 0 ? orderedCheckpoints[cpIndex] : null;
  if (!checkpoint) {
    return {
      checkpoint: null,
      totalInputEvents: events.length,
      filteredOutCount: events.length,
      recordsToSave: [],
      matchedRows: [],
      collapsedDuplicateReads: 0,
      alreadyRecordedCount: 0,
      alreadyRecordedBibs: [],
      unmatchedSightingsCount: 0,
      unmatchedUniqueEpcs: [],
    };
  }

  const targetType = checkpointType(checkpoint, cpIndex, orderedCheckpoints.length);
  const isOneTimeStation = targetType === 'checkin' || targetType === 'start' || targetType === 'finish';

  const afterMs = afterTimestamp ? Date.parse(afterTimestamp) : Number.NaN;
  const beforeMs = beforeTimestamp ? Date.parse(beforeTimestamp) : Number.NaN;
  const hasAfter = !Number.isNaN(afterMs);
  const hasBefore = !Number.isNaN(beforeMs);
  const antennaFilter = antennas && antennas.length > 0 ? new Set(antennas) : null;

  // Build O(1) runner indexes (same lookup priority as TimingConsole.submitBridgeBatch)
  const runnerByChip = new Map<string, RunnerProfile>();
  const runnerByBib = new Map<string, RunnerProfile>();
  for (const runner of runners) {
    if (runner.chipId) {
      const chipKey = normalizeScanKey(runner.chipId);
      if (chipKey) runnerByChip.set(chipKey, runner);
    }
    const bibKey = normalizeScanKey(runner.bibNumber);
    if (bibKey) runnerByBib.set(bibKey, runner);
  }

  // Build O(1) existing-read indexes for strict idempotency
  const existingReadIds = new Set<string>();
  const existingBridgeIdsForCp = new Set<string>();
  const existingForCpByBib = new Map<string, ChipRead[]>();
  const activeDequeueByBib = buildActiveDequeueMap(existingChipReads);

  for (const read of existingChipReads) {
    if (read.id) existingReadIds.add(read.id);
    if (read.checkpointId === checkpoint.id) {
      if (read.bridgeEventId) existingBridgeIdsForCp.add(read.bridgeEventId);
      const bibKey = normalizeScanKey(read.bibNumber);
      const list = existingForCpByBib.get(bibKey);
      if (list) list.push(read);
      else existingForCpByBib.set(bibKey, [read]);
    }
  }

  // Filter and sort chronologically
  const eligible: SpoolRawEvent[] = [];
  let filteredOutCount = 0;
  for (const ev of events) {
    if (antennaFilter && !antennaFilter.has(ev.antenna)) {
      filteredOutCount += 1;
      continue;
    }
    if (hasAfter && ev.timestampMs < afterMs) {
      filteredOutCount += 1;
      continue;
    }
    if (hasBefore && ev.timestampMs > beforeMs) {
      filteredOutCount += 1;
      continue;
    }
    eligible.push(ev);
  }
  eligible.sort(compareSpoolEventsChronological);

  const recordsToSave: ChipRead[] = [];
  const matchedRows: SpoolMatchedPreviewRow[] = [];
  let collapsedDuplicateReads = 0;
  const alreadyRecordedBibSet = new Set<string>();
  let unmatchedSightingsCount = 0;
  const unmatchedByEpc = new Map<string, SpoolUnmatchedEpc>();

  if (isOneTimeStation) {
    // Group matched sightings per bib so start pre-gun preference and earliest/latest policy work accurately.
    const groupedByBib = new Map<string, { runner: RunnerProfile; scannedChip: boolean; sightings: SpoolRawEvent[] }>();

    for (const ev of eligible) {
      const key = normalizeScanKey(ev.epc);
      const byChip = runnerByChip.get(key);
      const runner = byChip || runnerByBib.get(key);
      if (!runner) {
        unmatchedSightingsCount += 1;
        const existingUnmatched = unmatchedByEpc.get(key);
        if (existingUnmatched) {
          existingUnmatched.sightingCount += 1;
        } else {
          unmatchedByEpc.set(key, {
            id: ev.id,
            epc: ev.epc,
            antenna: ev.antenna,
            timestamp: ev.timestamp,
            receivedAt: ev.receivedAt || nowIso,
            checkpointId: checkpoint.id,
            checkpointLabel: checkpoint.label,
            sightingCount: 1,
            bridgeEventId: ev.id.slice(0, 80),
            ...(ev.readerSequence !== undefined ? { readerSequence: ev.readerSequence } : {}),
            ...(ev.monotonicTicks ? { monotonicTicks: ev.monotonicTicks } : {}),
            ...(ev.monotonicFrequency ? { monotonicFrequency: ev.monotonicFrequency } : {}),
            ...(ev.clockSource ? { clockSource: ev.clockSource } : {}),
          });
        }
        continue;
      }

      const bibKey = normalizeScanKey(runner.bibNumber);
      let group = groupedByBib.get(bibKey);
      if (!group) {
        group = { runner, scannedChip: Boolean(byChip), sightings: [] };
        groupedByBib.set(bibKey, group);
      }
      group.sightings.push(ev);
    }

    for (const [bibKey, group] of groupedByBib.entries()) {
      const { runner, scannedChip, sightings } = group;
      const existingReads = existingForCpByBib.get(bibKey) ?? [];
      const activeDequeueAt = activeDequeueByBib.get(bibKey) ?? 0;

      const waveStartTime = getWaveStartTime(race, runner.distance, runnerEntryCategory(runner));
      const waveStartMs = waveStartTime ? Date.parse(waveStartTime) : Number.NaN;
      const minValidStartMs = targetType === 'start' && !Number.isNaN(waveStartMs)
        ? waveStartMs - DEFAULT_PRE_GUN_START_GRACE_MS
        : Number.NaN;

      // Filter candidates for finish dequeue window if applicable
      let candidates = sightings;
      if (targetType === 'finish' && activeDequeueAt > 0) {
        candidates = sightings.filter((ev) => ev.timestampMs > activeDequeueAt);
        if (candidates.length === 0) {
          collapsedDuplicateReads += sightings.length;
          continue;
        }
      }

      // For Start checkpoint, prefer valid post-gun crossings over pre-gun standing reads
      let chosen: SpoolRawEvent | undefined;
      let isPostGunCandidate = false;
      if (targetType === 'start' && !Number.isNaN(minValidStartMs)) {
        const postGun = candidates.filter((ev) => ev.timestampMs >= minValidStartMs);
        if (postGun.length > 0) {
          chosen = duplicatePolicy === 'latest' ? postGun[postGun.length - 1] : postGun[0];
          isPostGunCandidate = true;
        } else {
          chosen = duplicatePolicy === 'latest' ? candidates[candidates.length - 1] : candidates[0];
        }
      } else {
        chosen = duplicatePolicy === 'latest' ? candidates[candidates.length - 1] : candidates[0];
      }

      if (!chosen) continue;

      // Check existing reads at this one-time station
      const priorValidRead = targetType === 'start'
        ? (isPostGunCandidate
            ? existingReads.find((read) => {
                if (read.clockSource === 'corral-gun-start') return false;
                const readMs = Date.parse(read.timestamp);
                return Number.isNaN(minValidStartMs) || Number.isNaN(readMs) || readMs >= minValidStartMs;
              })
            : existingReads[0])
        : existingReads.find(
            (read) => !(targetType === 'finish' && activeDequeueAt > 0 && Date.parse(read.timestamp) <= activeDequeueAt),
          );

      const candidateRecord = toChipRead(chosen, race.id, checkpoint.id, runner, scannedChip, recordedBy, nowIso);
      const exactDuplicate = existingReadIds.has(candidateRecord.id) || existingBridgeIdsForCp.has(chosen.id);

      if (priorValidRead || exactDuplicate) {
        alreadyRecordedBibSet.add(runner.bibNumber);
        if (sightings.length > 1) {
          collapsedDuplicateReads += sightings.length - 1;
        }
        continue;
      }

      const upgradedFromCorralGun = targetType === 'start' && existingReads.some((r) => r.clockSource === 'corral-gun-start');
      recordsToSave.push(candidateRecord);
      matchedRows.push({
        record: candidateRecord,
        runnerName: isUnnamedFreeSlot(runner) ? `Bib ${runner.bibNumber}` : runner.fullName,
        distance: runner.distance,
        epc: chosen.epc,
        sightingCount: sightings.length,
        ...(upgradedFromCorralGun ? { upgradedFromCorralGun: true } : {}),
      });
      if (sightings.length > 1) {
        collapsedDuplicateReads += sightings.length - 1;
      }
    }

    // Keep preview rows sorted by crossing timestamp ascending
    matchedRows.sort((a, b) => Date.parse(a.record.timestamp) - Date.parse(b.record.timestamp));
    recordsToSave.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  } else {
    // Intermediate / split checkpoint: allow multiple crossings per bib separated by intermediateDedupeMs
    const lastKeptMsByBib = new Map<string, number>();
    const existingTimestampsByBib = new Map<string, number[]>();
    for (const [bibKey, list] of existingForCpByBib.entries()) {
      existingTimestampsByBib.set(
        bibKey,
        list.map((r) => Date.parse(r.timestamp)).filter((ms) => !Number.isNaN(ms)),
      );
    }

    for (const ev of eligible) {
      const key = normalizeScanKey(ev.epc);
      const byChip = runnerByChip.get(key);
      const runner = byChip || runnerByBib.get(key);
      if (!runner) {
        unmatchedSightingsCount += 1;
        const existingUnmatched = unmatchedByEpc.get(key);
        if (existingUnmatched) {
          existingUnmatched.sightingCount += 1;
        } else {
          unmatchedByEpc.set(key, {
            id: ev.id,
            epc: ev.epc,
            antenna: ev.antenna,
            timestamp: ev.timestamp,
            receivedAt: ev.receivedAt || nowIso,
            checkpointId: checkpoint.id,
            checkpointLabel: checkpoint.label,
            sightingCount: 1,
            bridgeEventId: ev.id.slice(0, 80),
            ...(ev.readerSequence !== undefined ? { readerSequence: ev.readerSequence } : {}),
            ...(ev.monotonicTicks ? { monotonicTicks: ev.monotonicTicks } : {}),
            ...(ev.monotonicFrequency ? { monotonicFrequency: ev.monotonicFrequency } : {}),
            ...(ev.clockSource ? { clockSource: ev.clockSource } : {}),
          });
        }
        continue;
      }

      const bibKey = normalizeScanKey(runner.bibNumber);
      const record = toChipRead(ev, race.id, checkpoint.id, runner, Boolean(byChip), recordedBy, nowIso);
      if (existingReadIds.has(record.id) || existingBridgeIdsForCp.has(ev.id)) {
        alreadyRecordedBibSet.add(runner.bibNumber);
        continue;
      }

      const existingTs = existingTimestampsByBib.get(bibKey);
      if (existingTs && existingTs.some((ts) => Math.abs(ev.timestampMs - ts) < intermediateDedupeMs)) {
        alreadyRecordedBibSet.add(runner.bibNumber);
        continue;
      }

      const prevKeptMs = lastKeptMsByBib.get(bibKey);
      if (prevKeptMs !== undefined && ev.timestampMs - prevKeptMs < intermediateDedupeMs) {
        collapsedDuplicateReads += 1;
        continue;
      }

      lastKeptMsByBib.set(bibKey, ev.timestampMs);
      recordsToSave.push(record);
      matchedRows.push({
        record,
        runnerName: isUnnamedFreeSlot(runner) ? `Bib ${runner.bibNumber}` : runner.fullName,
        distance: runner.distance,
        epc: ev.epc,
        sightingCount: 1,
      });
    }
  }

  return {
    checkpoint,
    totalInputEvents: events.length,
    filteredOutCount,
    recordsToSave,
    matchedRows,
    collapsedDuplicateReads,
    alreadyRecordedCount: alreadyRecordedBibSet.size,
    alreadyRecordedBibs: [...alreadyRecordedBibSet],
    unmatchedSightingsCount,
    unmatchedUniqueEpcs: [...unmatchedByEpc.values()].sort(
      (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
    ),
  };
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Generates a failsafe CSV audit report containing all matched ChipReads and
 * all unique unmatched EPC sightings with original timestamps.
 */
export function buildSpoolAuditCsv(plan: SpoolImportPlan, checkpointLabel: string): string {
  const header = 'status,bibNumber,runnerName,distance,epc,checkpoint,timestamp,antenna,bridgeEventId,sightings';
  const lines = [header];

  for (const row of plan.matchedRows) {
    lines.push([
      'matched',
      row.record.bibNumber,
      row.runnerName,
      row.distance,
      row.epc,
      checkpointLabel,
      row.record.timestamp,
      row.record.antenna ?? '',
      row.record.bridgeEventId ?? '',
      row.sightingCount,
    ].map(escapeCsvCell).join(','));
  }

  for (const unmatched of plan.unmatchedUniqueEpcs) {
    lines.push([
      'unmatched',
      '',
      '',
      '',
      unmatched.epc,
      checkpointLabel,
      unmatched.timestamp,
      unmatched.antenna,
      unmatched.bridgeEventId,
      unmatched.sightingCount,
    ].map(escapeCsvCell).join(','));
  }

  return `${lines.join('\n')}\n`;
}
