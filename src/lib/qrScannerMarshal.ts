import type {
  Checkpoint,
  CheckpointType,
  ChipRead,
  MandatoryGearPenalty,
  RunnerProfile,
} from '../types';
import { formatPenaltyBadgeLabel, penaltySecondsToMinutes } from './penalties';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerEntryCategory } from './raceEntry';
import { checkpointAppliesToDistance, checkpointType } from './timing';

export function formatMarshalWallClock(
  isoTimestamp?: string,
  options?: { includePeriod?: boolean },
): string {
  if (!isoTimestamp) return '--:--:--';
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  const rawHours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  if (options?.includePeriod === false) {
    const h12 = rawHours % 12 || 12;
    return `${String(h12).padStart(2, '0')}:${minutes}:${seconds}`;
  }
  const period = rawHours >= 12 ? 'PM' : 'AM';
  const h12 = rawHours % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${minutes}:${seconds} ${period}`;
}

export const QR_SCANNER_VIEWFINDER_SPEC = {
  SAFE_TOP_CLEARANCE_PX: 28,
  SQUARE_TARGET_SIZE_PX: 184,
} as const;

export const MARSHAL_DUPLICATE_COOLDOWN_MS = 30_000;
const SOUND_PREF_STORAGE_KEY = 'racepulse_qr_scanner_sound_v1';

export type QrBibPayloadParseResult =
  | { ok: true; value: string; sourceFormat: 'rpchip' | 'rxp' | 'direct' }
  | { ok: false; reason: 'empty' | 'wrong-race'; message: string };

export type MarshalScanStatusKind =
  | 'standby'
  | 'recorded'
  | 'duplicate-cooldown'
  | 'missing-start'
  | 'missing-gear'
  | 'unregistered';

export interface MarshalScanEvaluation {
  kind: MarshalScanStatusKind;
  shouldRecord: boolean;
  bibNumber: string;
  runner?: RunnerProfile;
  priorRead?: ChipRead;
  cooldownSecondsElapsed?: number;
  missingStart: boolean;
  gearPenalty?: MandatoryGearPenalty;
  queuedOffline: boolean;
  checkpointId: string;
  checkpointLabel: string;
  timestampIso: string;
  bannerText: string;
  squareBadgeText: string;
}

export interface RunnerSplitNode {
  checkpointId: string;
  label: string;
  shortLabel: string;
  type: CheckpointType;
  status: 'completed' | 'missing' | 'pending';
  timestamp?: string;
  formattedTime?: string;
  readId?: string;
  isCurrent: boolean;
}

export interface RecentStationScanItem {
  read: ChipRead;
  bibNumber: string;
  runner?: RunnerProfile;
  runnerName: string;
  distanceLabel: string;
  formattedTime: string;
}

export interface MarshalRunnerMeta {
  displayName: string;
  subtitle: string;
  distanceBadge: string;
  chipVerified: boolean;
  chipSummary: string;
  waiverVerified: boolean;
  waiverSummary: string;
  hasMedicalAlert: boolean;
  medicalText: string;
  iceText: string;
  icePhone: string;
  shirtSize: string;
  rfidHex: string;
  kitClaimed: boolean;
  kitSummary: string;
  paymentSummary: string;
  teamSummary: string;
}

export interface ScannerStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function normalizeMarshalCode(value: string): string {
  return value.trim().replace(/^#/, '').toUpperCase();
}

export function parseQrBibPayload(rawText: string, expectedRaceId?: string): QrBibPayloadParseResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      reason: 'empty',
      message: 'Enter a bib number or scan a race bib QR code.',
    };
  }

  if (trimmed.startsWith('RPCHIPv1|')) {
    const parts = trimmed.split('|');
    const qrRaceId = (parts[1] || '').trim();
    const bib = normalizeMarshalCode(parts[2] || '');
    if (expectedRaceId && qrRaceId && qrRaceId !== expectedRaceId) {
      return {
        ok: false,
        reason: 'wrong-race',
        message: 'This race bib QR belongs to a different event.',
      };
    }
    if (!bib) {
      return {
        ok: false,
        reason: 'empty',
        message: 'This QR code does not contain a valid bib number.',
      };
    }
    return { ok: true, value: bib, sourceFormat: 'rpchip' };
  }

  if (trimmed.startsWith('RXPv2|')) {
    const parts = trimmed.split('|');
    const qrRaceId = (parts[1] || '').trim();
    const bib = normalizeMarshalCode(parts[3] || '');
    if (expectedRaceId && qrRaceId && qrRaceId !== expectedRaceId) {
      return {
        ok: false,
        reason: 'wrong-race',
        message: 'This race ticket QR belongs to a different event.',
      };
    }
    if (!bib) {
      return {
        ok: false,
        reason: 'empty',
        message: 'This QR code does not contain a valid bib number.',
      };
    }
    return { ok: true, value: bib, sourceFormat: 'rxp' };
  }

  const direct = normalizeMarshalCode(trimmed);
  if (!direct) {
    return {
      ok: false,
      reason: 'empty',
      message: 'Enter a bib number or scan a race bib QR code.',
    };
  }
  return { ok: true, value: direct, sourceFormat: 'direct' };
}

function isControlReadCheckpointId(checkpointId: string): boolean {
  return checkpointId.startsWith('__') && checkpointId.endsWith('__');
}

function getOrderedCheckpoints(checkpoints: Checkpoint[]): Checkpoint[] {
  return [...checkpoints].sort((a, b) => a.order - b.order);
}

function resolveCheckpointTypeById(
  ordered: Checkpoint[],
  checkpointId: string,
): { checkpoint?: Checkpoint; type: CheckpointType } {
  const idx = ordered.findIndex((cp) => cp.id === checkpointId);
  if (idx < 0) return { checkpoint: undefined, type: 'intermediate' };
  const checkpoint = ordered[idx];
  return {
    checkpoint,
    type: checkpointType(checkpoint, idx, ordered.length),
  };
}

function latestReadForBibAtCheckpoint(
  chipReads: ChipRead[],
  bibKey: string,
  checkpointId: string,
): ChipRead | undefined {
  let latest: ChipRead | undefined;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const read of chipReads) {
    if (read.checkpointId !== checkpointId) continue;
    if (normalizeMarshalCode(read.bibNumber) !== bibKey) continue;
    const ms = Date.parse(read.timestamp);
    const comparable = Number.isFinite(ms) ? ms : 0;
    if (!latest || comparable >= latestMs) {
      latest = read;
      latestMs = comparable;
    }
  }
  return latest;
}

function hasAnyStartReadForBib(
  chipReads: ChipRead[],
  ordered: Checkpoint[],
  bibKey: string,
): boolean {
  const startIds = new Set<string>();
  ordered.forEach((cp, idx) => {
    if (checkpointType(cp, idx, ordered.length) === 'start') {
      startIds.add(cp.id);
    }
  });
  if (startIds.size === 0) return true;
  return chipReads.some(
    (read) => startIds.has(read.checkpointId) && normalizeMarshalCode(read.bibNumber) === bibKey,
  );
}

export function evaluateMarshalScan(params: {
  scannedValue: string;
  runners: RunnerProfile[];
  chipReads: ChipRead[];
  checkpoints: Checkpoint[];
  activeCheckpointId: string;
  gearPenaltiesByBib?: Map<string, MandatoryGearPenalty>;
  nowMs?: number;
  isOnline?: boolean;
  cooldownMs?: number;
}): MarshalScanEvaluation {
  const {
    scannedValue,
    runners,
    chipReads,
    checkpoints,
    activeCheckpointId,
    gearPenaltiesByBib,
    nowMs = Date.now(),
    isOnline = true,
    cooldownMs = MARSHAL_DUPLICATE_COOLDOWN_MS,
  } = params;

  const normalized = normalizeMarshalCode(scannedValue);
  const ordered = getOrderedCheckpoints(checkpoints);
  const { checkpoint, type: activeType } = resolveCheckpointTypeById(ordered, activeCheckpointId);
  const cpLabel = (checkpoint?.label || 'Checkpoint').trim();
  const cpUpper = cpLabel.toUpperCase();
  const timestampIso = new Date(nowMs).toISOString();
  const queuedOffline = !isOnline;

  const matchedRunner = runners.find(
    (runner) =>
      normalizeMarshalCode(runner.bibNumber) === normalized
      || (runner.chipId ? normalizeMarshalCode(runner.chipId) === normalized : false),
  );

  if (!matchedRunner) {
    return {
      kind: 'unregistered',
      shouldRecord: false,
      bibNumber: normalized,
      missingStart: false,
      queuedOffline,
      checkpointId: activeCheckpointId,
      checkpointLabel: cpLabel,
      timestampIso,
      bannerText: `UNREGISTERED BIB #${normalized} · NOT IN RACE ROSTER`,
      squareBadgeText: `UNREGISTERED #${normalized}`,
    };
  }

  const bibKey = normalizeMarshalCode(matchedRunner.bibNumber);
  const gearPenalty = gearPenaltiesByBib?.get(bibKey);
  const priorRead = latestReadForBibAtCheckpoint(chipReads, bibKey, activeCheckpointId);
  const priorMs = priorRead ? Date.parse(priorRead.timestamp) : Number.NaN;
  const elapsedMs = Number.isFinite(priorMs) ? Math.max(0, nowMs - priorMs) : Number.POSITIVE_INFINITY;
  const isOneTimeStation = activeType === 'checkin' || activeType === 'start' || activeType === 'finish';
  const withinCooldown = Boolean(priorRead) && elapsedMs < cooldownMs;

  const missingStart =
    (activeType === 'intermediate' || activeType === 'finish')
    && !hasAnyStartReadForBib(chipReads, ordered, bibKey);

  if (priorRead && (withinCooldown || isOneTimeStation)) {
    const elapsedSeconds = Number.isFinite(elapsedMs) ? Math.round(elapsedMs / 1000) : undefined;
    const priorTime = formatMarshalWallClock(priorRead.timestamp);
    return {
      kind: 'duplicate-cooldown',
      shouldRecord: false,
      bibNumber: matchedRunner.bibNumber,
      runner: matchedRunner,
      priorRead,
      cooldownSecondsElapsed: elapsedSeconds,
      missingStart,
      gearPenalty,
      queuedOffline,
      checkpointId: activeCheckpointId,
      checkpointLabel: cpLabel,
      timestampIso: priorRead.timestamp,
      bannerText: withinCooldown && elapsedSeconds !== undefined
        ? `DUPLICATE SCAN · ${elapsedSeconds}s AGO (${priorTime})`
        : `ALREADY SCANNED AT ${cpUpper} · ${priorTime}`,
      squareBadgeText: 'DUPLICATE COOLDOWN',
    };
  }

  const formattedNow = formatMarshalWallClock(timestampIso);
  const verb = queuedOffline ? 'QUEUED OFFLINE AT' : 'RECORDED AT';

  if (missingStart) {
    return {
      kind: 'missing-start',
      shouldRecord: true,
      bibNumber: matchedRunner.bibNumber,
      runner: matchedRunner,
      missingStart: true,
      gearPenalty,
      queuedOffline,
      checkpointId: activeCheckpointId,
      checkpointLabel: cpLabel,
      timestampIso,
      bannerText: `${verb} ${cpUpper} · ${formattedNow} · MISSING START SCAN`,
      squareBadgeText: 'MISSING START',
    };
  }

  if (gearPenalty) {
    const mins = penaltySecondsToMinutes(gearPenalty.penaltySeconds);
    const notePart = gearPenalty.missingGearNote ? ` (${gearPenalty.missingGearNote})` : '';
    return {
      kind: 'missing-gear',
      shouldRecord: true,
      bibNumber: matchedRunner.bibNumber,
      runner: matchedRunner,
      missingStart: false,
      gearPenalty,
      queuedOffline,
      checkpointId: activeCheckpointId,
      checkpointLabel: cpLabel,
      timestampIso,
      bannerText: `${verb} ${cpUpper} · ${formattedNow} · +${mins}M GEAR PENALTY${notePart.toUpperCase()}`,
      squareBadgeText: `+${mins}M GEAR PENALTY`,
    };
  }

  return {
    kind: 'recorded',
    shouldRecord: true,
    bibNumber: matchedRunner.bibNumber,
    runner: matchedRunner,
    missingStart: false,
    gearPenalty: undefined,
    queuedOffline,
    checkpointId: activeCheckpointId,
    checkpointLabel: cpLabel,
    timestampIso,
    bannerText: `${verb} ${cpUpper} · ${formattedNow}`,
    squareBadgeText: 'QR CAPTURED',
  };
}

function compactSplitLabel(label: string): string {
  const cleaned = label.trim();
  if (cleaned.length <= 14) return cleaned.toUpperCase();
  return `${cleaned.slice(0, 12).trim().toUpperCase()}...`;
}

export function buildRunnerSplitNodes(params: {
  checkpoints: Checkpoint[];
  runner: RunnerProfile;
  chipReads: ChipRead[];
  activeCheckpointId: string;
}): RunnerSplitNode[] {
  const { checkpoints, runner, chipReads, activeCheckpointId } = params;
  const ordered = getOrderedCheckpoints(checkpoints).filter((cp) =>
    checkpointAppliesToDistance(cp, runner.distance || ''),
  );
  const bibKey = normalizeMarshalCode(runner.bibNumber);

  const readByCp = new Map<string, ChipRead>();
  for (const read of chipReads) {
    if (isControlReadCheckpointId(read.checkpointId)) continue;
    if (normalizeMarshalCode(read.bibNumber) !== bibKey) continue;
    const existing = readByCp.get(read.checkpointId);
    if (!existing || Date.parse(read.timestamp) >= Date.parse(existing.timestamp)) {
      readByCp.set(read.checkpointId, read);
    }
  }

  const activeInfo = resolveCheckpointTypeById(ordered, activeCheckpointId);
  const hasLaterSplit = ordered.some((cp, idx) => {
    const type = checkpointType(cp, idx, ordered.length);
    return (type === 'intermediate' || type === 'finish') && readByCp.has(cp.id);
  });
  const scannedBeyondStart =
    hasLaterSplit || activeInfo.type === 'intermediate' || activeInfo.type === 'finish';

  return ordered.map((cp, idx) => {
    const type = checkpointType(cp, idx, ordered.length);
    const read = readByCp.get(cp.id);
    if (read) {
      return {
        checkpointId: cp.id,
        label: cp.label,
        shortLabel: compactSplitLabel(cp.label),
        type,
        status: 'completed',
        timestamp: read.timestamp,
        formattedTime: formatMarshalWallClock(read.timestamp, { includePeriod: false }),
        readId: read.id,
        isCurrent: cp.id === activeCheckpointId,
      };
    }

    const isMissingStart = type === 'start' && scannedBeyondStart;
    return {
      checkpointId: cp.id,
      label: cp.label,
      shortLabel: compactSplitLabel(cp.label),
      type,
      status: isMissingStart ? 'missing' : 'pending',
      isCurrent: cp.id === activeCheckpointId,
    };
  });
}

export function countStationScans(chipReads: ChipRead[], checkpointId?: string): number {
  if (!checkpointId) return 0;
  const seen = new Set<string>();
  for (const read of chipReads) {
    if (read.checkpointId !== checkpointId || isControlReadCheckpointId(read.checkpointId)) continue;
    const bibKey = normalizeMarshalCode(read.bibNumber);
    if (bibKey) seen.add(bibKey);
  }
  return seen.size;
}

export function buildRecentStationScans(
  chipReads: ChipRead[],
  runners: RunnerProfile[],
  checkpointId?: string,
  limit = 8,
): RecentStationScanItem[] {
  if (!checkpointId) return [];
  const runnerByBib = new Map<string, RunnerProfile>();
  for (const runner of runners) {
    runnerByBib.set(normalizeMarshalCode(runner.bibNumber), runner);
  }

  const filtered = chipReads
    .filter((read) => read.checkpointId === checkpointId && !isControlReadCheckpointId(read.checkpointId))
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  const items: RecentStationScanItem[] = [];
  const seenBibs = new Set<string>();

  for (const read of filtered) {
    const bibKey = normalizeMarshalCode(read.bibNumber);
    if (!bibKey || seenBibs.has(bibKey)) continue;
    seenBibs.add(bibKey);
    const runner = runnerByBib.get(bibKey);
    const runnerName = runner
      ? (isUnnamedFreeSlot(runner) ? `Free Slot #${runner.bibNumber}` : runner.fullName)
      : `Bib #${read.bibNumber}`;
    items.push({
      read,
      bibNumber: runner?.bibNumber || read.bibNumber,
      runner,
      runnerName,
      distanceLabel: runner?.distance || '',
      formattedTime: formatMarshalWallClock(read.timestamp),
    });
    if (items.length >= limit) break;
  }

  return items;
}

export function resolveMarshalRunnerMeta(runner: RunnerProfile): MarshalRunnerMeta {
  const entryCat = runnerEntryCategory(runner);
  const categoryLabel = entryCategoryLabels[entryCat] || entryCat;
  const unnamed = isUnnamedFreeSlot(runner);
  const displayName = unnamed ? `Free Slot #${runner.bibNumber}` : runner.fullName;

  const genderShort = runner.gender === 'female' ? 'F' : 'M';
  const ageText = runner.ageNotProvided ? 'Age --' : `${runner.age} yrs`;
  const clubOrCategory = runner.teamName?.trim() || categoryLabel;
  const subtitle = unnamed
    ? `Free Slot · ${runner.distance || 'Unspecified'}`
    : [genderShort, ageText, clubOrCategory].filter(Boolean).join(' · ');

  const distanceBadge = [runner.distance || 'Unspecified', entryCat !== 'solo' ? categoryLabel : '']
    .filter(Boolean)
    .join(' · ')
    .toUpperCase();

  const rfidHex = (runner.chipId || '').trim();
  const chipVerified = Boolean(rfidHex);
  const waiverVerified = Boolean(runner.termsAcceptedAt);
  const kitClaimed = Boolean((runner.kitClaimedAt || '').trim() || runner.kitClaimed);

  const medicalClean = (runner.medicalNotes || '').trim();
  const iceName = (runner.emergencyContactName || '').trim();
  const icePhone = (runner.emergencyContactPhone || '').trim();
  const iceText = [iceName, icePhone].filter(Boolean).join(' · ') || 'Not provided';

  const paymentSummary = runner.paymentStatus === 'paid'
    ? runner.paymentMethod ? `Paid (${runner.paymentMethod})` : 'Paid'
    : runner.paymentStatus === 'pending'
      ? 'Pending payment'
      : 'Not recorded';

  const kitSummary = runner.kitClaimedAt
    ? `Claimed at ${formatMarshalWallClock(runner.kitClaimedAt)}`
    : kitClaimed
      ? 'Claimed'
      : 'Unclaimed';

  const teamSummary = runner.teamMembers && runner.teamMembers.length > 1
    ? runner.teamMembers.join(', ')
    : runner.teamName?.trim() || '';

  return {
    displayName,
    subtitle,
    distanceBadge,
    chipVerified,
    chipSummary: chipVerified ? 'RFID Verified' : 'No RFID Chip',
    waiverVerified,
    waiverSummary: waiverVerified ? 'Waiver' : kitClaimed ? 'Kit Claimed' : runner.paymentStatus === 'paid' ? 'Paid' : 'Check Waiver',
    hasMedicalAlert: Boolean(medicalClean),
    medicalText: medicalClean || 'None recorded',
    iceText,
    icePhone,
    shirtSize: (runner.shirtSize || '').trim() || '--',
    rfidHex: rfidHex || 'Not assigned',
    kitClaimed,
    kitSummary,
    paymentSummary,
    teamSummary,
  };
}

export function formatGearPenaltyCompact(penalty?: MandatoryGearPenalty): string {
  if (!penalty) return 'Gear Checked';
  const label = formatPenaltyBadgeLabel(penalty.penaltySeconds);
  return penalty.missingGearNote ? `${label} (${penalty.missingGearNote})` : label;
}

export function readScannerSoundEnabled(
  storage: ScannerStorageAdapter | null = typeof localStorage !== 'undefined' ? localStorage : null,
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(SOUND_PREF_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeScannerSoundEnabled(
  enabled: boolean,
  storage: ScannerStorageAdapter | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(SOUND_PREF_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}
