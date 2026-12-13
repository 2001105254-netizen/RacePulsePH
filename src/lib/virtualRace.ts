import {
  AgeCategory,
  ChipRead,
  PublicLeaderboardEntry,
  Race,
  RunnerProfile,
  RunnerResult,
  VirtualProofPhoto,
  VirtualProofSubmission,
} from '../types';
import { runnerDivisionLabel } from './raceEntry';
import { findRunnerAgeCategory } from './timing';

export const MIN_VIRTUAL_RUN_SECONDS = 10;
export const MAX_VIRTUAL_RUN_SECONDS = 24 * 60 * 60; // 1 day (24 hours)

export function isVirtualRace(race?: Pick<Race, 'raceMode'> | null): boolean {
  return race?.raceMode === 'virtual';
}

export function virtualProofDocId(uid: string, raceId: string): string {
  return `${uid}_${raceId}`;
}

/**
 * The GPS recorder and checkpoint engine key everything off a race "gun" time.
 * Virtual races have no shared gun: each runner's clock starts at their own
 * timestamped Start photo. This returns a local copy of the race whose gun time
 * is that photo, or no gun at all (tracking waits) until the photo exists.
 */
export function applyVirtualRunnerClock<T extends Pick<Race, 'raceMode' | 'gunStartTime' | 'waveStartTimes'>>(
  race: T,
  proof?: Pick<VirtualProofSubmission, 'startTimestamp'> | null,
): T {
  if (!isVirtualRace(race)) return race;
  const { gunStartTime: _gun, waveStartTimes: _waves, ...rest } = race;
  const start = proof?.startTimestamp && Number.isFinite(Date.parse(proof.startTimestamp))
    ? proof.startTimestamp
    : undefined;
  return { ...(rest as T), ...(start ? { gunStartTime: start } : {}) };
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** A Start or Finish photo must be taken within this distance of the route point. */
export const VIRTUAL_PHOTO_MAX_DISTANCE_M = 150;

export interface VirtualRoutePoint {
  lat: number;
  lon: number;
}

interface VirtualRouteLike {
  markers?: Array<{ kind: string; latitude: number; longitude: number }>;
  canonicalGeometry?: { segments?: Array<{ points?: Array<{ lat: number; lon: number }> }> };
}

/**
 * Resolves the course Start and Finish points used to check where a virtual
 * runner took their photos. Explicit Start/Finish markers win; otherwise the
 * first and last points of the published route line are used.
 */
export function resolveVirtualRouteEnds(route?: VirtualRouteLike | null): {
  start?: VirtualRoutePoint;
  finish?: VirtualRoutePoint;
} {
  if (!route) return {};
  const valid = (p?: { lat: number; lon: number }) =>
    p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? { lat: p.lat, lon: p.lon } : undefined;
  const marker = (kind: 'start' | 'finish') => {
    const m = route.markers?.find((item) => item.kind === kind);
    return m ? valid({ lat: m.latitude, lon: m.longitude }) : undefined;
  };
  const points = (route.canonicalGeometry?.segments || []).flatMap((segment) => segment.points || []);
  return {
    start: marker('start') || valid(points[0]),
    finish: marker('finish') || valid(points[points.length - 1]),
  };
}

export type VirtualPhotoLocationStatus = 'near' | 'far' | 'no-gps' | 'no-route';

export function evaluateVirtualPhotoLocation(
  photo: Pick<VirtualProofPhoto, 'latitude' | 'longitude'> | undefined,
  target: VirtualRoutePoint | undefined,
  maxDistanceM = VIRTUAL_PHOTO_MAX_DISTANCE_M,
): { status: VirtualPhotoLocationStatus; distanceM?: number } {
  if (!target) return { status: 'no-route' };
  if (!photo || typeof photo.latitude !== 'number' || typeof photo.longitude !== 'number') {
    return { status: 'no-gps' };
  }
  const distanceM = Math.round(haversineMeters(photo.latitude, photo.longitude, target.lat, target.lon));
  return { status: distanceM <= maxDistanceM ? 'near' : 'far', distanceM };
}

export interface VirtualCheckpointProgress {
  checkpointId: string;
  label: string;
  mandatory: boolean;
  passedAt?: string;
}

/**
 * Lists the race's intermediate GPS checkpoints with the time this runner
 * passed each one. Only passes between their Start and Finish photos count.
 */
export function buildVirtualCheckpointProgress(
  race: Pick<Race, 'checkpoints'>,
  reads: Array<Pick<ChipRead, 'checkpointId' | 'timestamp'>>,
  window: { startTimestamp?: string; finishTimestamp?: string },
  distanceLabel?: string,
): VirtualCheckpointProgress[] {
  const startMs = Date.parse(window.startTimestamp || '');
  const finishMs = Date.parse(window.finishTimestamp || '');
  const ordered = [...(race.checkpoints || [])].sort((a, b) => a.order - b.order);
  return ordered
    .filter((cp) => cp.type === 'intermediate')
    .filter((cp) => !cp.routeCheckpoint || !distanceLabel || cp.routeCheckpoint.distanceLabel === distanceLabel)
    .map((cp) => {
      const passes = reads
        .filter((read) => read.checkpointId === cp.id)
        .map((read) => read.timestamp)
        .filter((ts) => {
          const ms = Date.parse(ts);
          if (!Number.isFinite(ms)) return false;
          if (Number.isFinite(startMs) && ms < startMs) return false;
          if (Number.isFinite(finishMs) && ms > finishMs) return false;
          return true;
        })
        .sort();
      return {
        checkpointId: cp.id,
        label: cp.label,
        mandatory: cp.mandatory !== false,
        ...(passes[0] ? { passedAt: passes[0] } : {}),
      };
    });
}

export function formatVirtualElapsedTime(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? totalSeconds : 0;
  const totalCentiseconds = Math.round(safe * 100);
  const cs = totalCentiseconds % 100;
  const wholeSeconds = Math.floor(totalCentiseconds / 100);
  const s = wholeSeconds % 60;
  const totalMinutes = Math.floor(wholeSeconds / 60);
  const m = totalMinutes % 60;
  const h = Math.floor(totalMinutes / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * Formats an ISO timestamp into a readable Philippine Time (PHT) watermark string
 * burned onto virtual run start/finish proof photos.
 */
export function formatVirtualTimestampWatermark(
  isoTimestamp: string,
  timeZone = 'Asia/Manila',
): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return isoTimestamp;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hour = map.hour === '24' ? '00' : map.hour;
    return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second} PHT`;
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }
}

/**
 * Formats an ISO timestamp or Date as YYYY-MM-DD in Philippine Time (Asia/Manila).
 */
export function formatPhilippineDateKey(
  value: string | Date = new Date(),
  timeZone = 'Asia/Manila',
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${map.year}-${map.month}-${map.day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function isWithinVirtualRaceDay(isoTimestamp: string, raceDate?: string): boolean {
  if (!raceDate) return true;
  const key = formatPhilippineDateKey(isoTimestamp);
  return Boolean(key) && key === raceDate;
}

export type VirtualRaceDayState = 'before' | 'active' | 'ended';

export function getVirtualRaceDayState(raceDate?: string, now: Date = new Date()): VirtualRaceDayState {
  if (!raceDate) return 'active';
  const todayKey = formatPhilippineDateKey(now);
  if (!todayKey) return 'active';
  if (todayKey < raceDate) return 'before';
  if (todayKey > raceDate) return 'ended';
  return 'active';
}

export interface VirtualOfficialTimeResult {
  ok: boolean;
  startTimestamp?: string;
  finishTimestamp?: string;
  officialSeconds?: number;
  officialTime?: string;
  error?: string;
}

/**
 * Identifies the elapsed official time from start and finish proof timestamps.
 * When `raceDate` (YYYY-MM-DD) is provided, both photos must fall on that single day in PHT.
 */
export function computeVirtualOfficialTime(
  startIso?: string | null,
  finishIso?: string | null,
  raceDate?: string | null,
): VirtualOfficialTimeResult {
  if (!startIso || !finishIso) {
    return {
      ok: false,
      error: 'Both Start and Finish proof photos with timestamps are required.',
    };
  }
  const startMs = Date.parse(startIso);
  const finishMs = Date.parse(finishIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(finishMs)) {
    return {
      ok: false,
      error: 'Could not read a valid timestamp from one of the proof photos.',
    };
  }
  if (raceDate && (!isWithinVirtualRaceDay(startIso, raceDate) || !isWithinVirtualRaceDay(finishIso, raceDate))) {
    return {
      ok: false,
      error: `Start and Finish photos must both be taken on the race date (${raceDate}).`,
    };
  }
  const diffMs = finishMs - startMs;
  if (diffMs <= 0) {
    return {
      ok: false,
      error: 'Finish photo timestamp must be later than the Start photo timestamp.',
    };
  }
  const seconds = diffMs / 1000;
  if (seconds < MIN_VIRTUAL_RUN_SECONDS) {
    return {
      ok: false,
      error: `Elapsed time is too short (${Math.round(seconds)}s). Please capture your actual Start and Finish photos.`,
    };
  }
  if (seconds > MAX_VIRTUAL_RUN_SECONDS) {
    return {
      ok: false,
      error: 'Elapsed time exceeds 24 hours. Start and Finish must be on the same race day.',
    };
  }
  return {
    ok: true,
    startTimestamp: new Date(startMs).toISOString(),
    finishTimestamp: new Date(finishMs).toISOString(),
    officialSeconds: Math.round(seconds * 100) / 100,
    officialTime: formatVirtualElapsedTime(seconds),
  };
}

/**
 * Lightweight zero-dependency EXIF DateTime parser for JPEG buffers.
 * Extracts DateTimeOriginal (0x9003), DateTimeDigitized (0x9004), or DateTime (0x0132).
 */
export function parseExifDateTimeFromJpeg(buffer: ArrayBuffer): string | null {
  try {
    const view = new DataView(buffer);
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) return null;
    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffe1) {
        // APP1 segment
        const length = view.getUint16(offset, false);
        const exifHeaderOffset = offset + 2;
        if (
          exifHeaderOffset + 6 <= view.byteLength &&
          view.getUint32(exifHeaderOffset, false) === 0x45786966 && // "Exif"
          view.getUint16(exifHeaderOffset + 4, false) === 0x0000
        ) {
          const tiffStart = exifHeaderOffset + 6;
          const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
          const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
          const readAscii = (valOffset: number, count: number): string | null => {
            if (valOffset + count > view.byteLength || count < 19) return null;
            let s = '';
            for (let i = 0; i < count - 1; i++) {
              const code = view.getUint8(valOffset + i);
              if (code === 0) break;
              s += String.fromCharCode(code);
            }
            return s;
          };
          const parseExifStr = (raw: string | null): string | null => {
            if (!raw) return null;
            const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw.trim());
            if (!match) return null;
            const [, y, mo, d, h, mi, sec] = match;
            // Interpret EXIF local capture time as local timezone ISO
            const dt = new Date(
              Number(y),
              Number(mo) - 1,
              Number(d),
              Number(h),
              Number(mi),
              Number(sec),
            );
            return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
          };
          const scanIfd = (ifdStart: number): { dateOriginal?: string; dateDigitized?: string; dateTime?: string; exifIfdOffset?: number } => {
            const out: { dateOriginal?: string; dateDigitized?: string; dateTime?: string; exifIfdOffset?: number } = {};
            if (ifdStart + 2 > view.byteLength) return out;
            const entries = view.getUint16(ifdStart, littleEndian);
            for (let i = 0; i < entries; i++) {
              const entryOffset = ifdStart + 2 + i * 12;
              if (entryOffset + 12 > view.byteLength) break;
              const tag = view.getUint16(entryOffset, littleEndian);
              const count = view.getUint32(entryOffset + 4, littleEndian);
              const valOrOffset = view.getUint32(entryOffset + 8, littleEndian);
              if (tag === 0x8769) {
                out.exifIfdOffset = tiffStart + valOrOffset;
              } else if (tag === 0x9003) {
                const parsed = parseExifStr(readAscii(tiffStart + valOrOffset, count));
                if (parsed) out.dateOriginal = parsed;
              } else if (tag === 0x9004) {
                const parsed = parseExifStr(readAscii(tiffStart + valOrOffset, count));
                if (parsed) out.dateDigitized = parsed;
              } else if (tag === 0x0132) {
                const parsed = parseExifStr(readAscii(tiffStart + valOrOffset, count));
                if (parsed) out.dateTime = parsed;
              }
            }
            return out;
          };

          const ifd0 = scanIfd(tiffStart + firstIfdOffset);
          if (ifd0.exifIfdOffset) {
            const exifIfd = scanIfd(ifd0.exifIfdOffset);
            if (exifIfd.dateOriginal) return exifIfd.dateOriginal;
            if (exifIfd.dateDigitized) return exifIfd.dateDigitized;
          }
          if (ifd0.dateTime) return ifd0.dateTime;
        }
        offset += length;
      } else if ((marker & 0xff00) !== 0xff00) {
        break;
      } else {
        if (offset + 2 > view.byteLength) break;
        const size = view.getUint16(offset, false);
        offset += size;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Extracts a capture timestamp from an uploaded image file (EXIF DateTimeOriginal first,
 * falling back to file.lastModified or current time).
 */
export async function extractPhotoTimestampFromFile(file: File): Promise<{
  capturedAt: string;
  source: 'exif' | 'file-modified' | 'now';
}> {
  if (file.type === 'image/jpeg' || file.type === 'image/jpg' || /\.jpe?g$/i.test(file.name)) {
    try {
      const slice = file.slice(0, 256 * 1024);
      const buffer = await slice.arrayBuffer();
      const exifIso = parseExifDateTimeFromJpeg(buffer);
      if (exifIso) return { capturedAt: exifIso, source: 'exif' };
    } catch {
      // Fallback to file.lastModified
    }
  }
  if (typeof file.lastModified === 'number' && file.lastModified > 0) {
    const dt = new Date(file.lastModified);
    if (!Number.isNaN(dt.getTime())) {
      return { capturedAt: dt.toISOString(), source: 'file-modified' };
    }
  }
  return { capturedAt: new Date().toISOString(), source: 'now' };
}

export interface StampPhotoOptions {
  capturedAt: string;
  stage: 'start' | 'finish';
  raceName: string;
  bibNumber: string;
  runnerName?: string;
  captureSource: 'camera' | 'upload';
  coords?: { latitude: number; longitude: number };
  maxDimension?: number;
}

export interface StampedPhotoOutput {
  blob: Blob;
  dataUrl: string;
  stampedText: string;
  capturedAt: string;
}

/**
 * Draws a video frame or image onto an offscreen canvas and burns a tamper-evident
 * RacePulse Virtual Proof timestamp watermark along the bottom edge.
 */
export async function stampPhotoWithTimestamp(
  source: HTMLVideoElement | HTMLImageElement | ImageBitmap,
  options: StampPhotoOptions,
): Promise<StampedPhotoOutput> {
  const maxDim = options.maxDimension ?? 1600;
  const rawW = 'videoWidth' in source ? source.videoWidth : source.width;
  const rawH = 'videoHeight' in source ? source.videoHeight : source.height;
  if (!rawW || !rawH) {
    throw new Error('Could not read image dimensions for timestamping.');
  }
  const scale = Math.min(1, maxDim / Math.max(rawW, rawH));
  const width = Math.max(1, Math.round(rawW * scale));
  const height = Math.max(1, Math.round(rawH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is not available.');

  ctx.drawImage(source, 0, 0, width, height);

  const stampedText = formatVirtualTimestampWatermark(options.capturedAt);
  const pad = Math.max(14, Math.round(width * 0.025));
  const barHeight = Math.max(76, Math.round(height * 0.14));
  const barY = height - barHeight;

  // High-contrast bottom gradient scrim
  const grad = ctx.createLinearGradient(0, barY - 24, 0, height);
  grad.addColorStop(0, 'rgba(10, 10, 14, 0)');
  grad.addColorStop(0.28, 'rgba(10, 10, 14, 0.78)');
  grad.addColorStop(1, 'rgba(10, 10, 14, 0.94)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, barY - 24, width, barHeight + 24);

  // Stage badge pill (START PROOF / FINISH PROOF)
  const stageLabel = options.stage === 'start' ? 'START PROOF' : 'FINISH PROOF';
  const badgeFontSize = Math.max(12, Math.round(width * 0.017));
  ctx.font = `700 ${badgeFontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  const badgeTextW = ctx.measureText(stageLabel).width;
  const badgeH = badgeFontSize + 10;
  const badgeW = badgeTextW + 18;
  const badgeX = pad;
  const badgeY = barY + Math.round(barHeight * 0.16);

  ctx.fillStyle = options.stage === 'start' ? '#10b981' : '#dc2626';
  ctx.beginPath();
  ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 6);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(stageLabel, badgeX + 9, badgeY + badgeH / 2 + 1);

  // Capture mode tag next to stage badge
  const sourceLabel = options.captureSource === 'camera' ? 'RACEPULSE CAMERA' : 'UPLOADED PROOF';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.fillText(sourceLabel, badgeX + badgeW + 12, badgeY + badgeH / 2 + 1);

  // Prominent timestamp line
  const timeFontSize = Math.max(18, Math.round(width * 0.032));
  ctx.font = `700 ${timeFontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = '#ffffff';
  const timeY = badgeY + badgeH + Math.round(timeFontSize * 0.78);
  ctx.fillText(stampedText, pad, timeY);

  // Metadata line: Race name + Bib + Runner + optional GPS
  const metaFontSize = Math.max(11, Math.round(width * 0.015));
  ctx.font = `600 ${metaFontSize}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
  const metaParts = [
    options.raceName,
    `BIB #${options.bibNumber}`,
    ...(options.runnerName ? [options.runnerName] : []),
    ...(options.coords
      ? [`${options.coords.latitude.toFixed(5)}, ${options.coords.longitude.toFixed(5)}`]
      : []),
  ];
  const metaY = Math.min(height - Math.round(pad * 0.6), timeY + Math.round(metaFontSize * 1.45));
  ctx.fillText(metaParts.join('  |  '), pad, metaY, width - pad * 2);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error('Failed to encode timestamped photo.'))),
      'image/jpeg',
      0.86,
    );
  });
  const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
  return {
    blob,
    dataUrl,
    stampedText,
    capturedAt: options.capturedAt,
  };
}

/**
 * Everything an organizer needs to judge one virtual submission: where each
 * photo was taken relative to the course, and which checkpoints were missed.
 */
export function buildVirtualReviewFlags(
  race: Pick<Race, 'checkpoints'>,
  runnerDistance: string,
  proof: Pick<VirtualProofSubmission, 'startPhoto' | 'finishPhoto' | 'startTimestamp' | 'finishTimestamp'> | undefined,
  reads: Array<Pick<ChipRead, 'checkpointId' | 'timestamp'>>,
  routeEnds?: { start?: VirtualRoutePoint; finish?: VirtualRoutePoint },
) {
  const checkpoints = buildVirtualCheckpointProgress(
    race,
    reads,
    { startTimestamp: proof?.startTimestamp, finishTimestamp: proof?.finishTimestamp },
    runnerDistance,
  );
  const startLocation = evaluateVirtualPhotoLocation(proof?.startPhoto, routeEnds?.start);
  const finishLocation = evaluateVirtualPhotoLocation(proof?.finishPhoto, routeEnds?.finish);
  const missedMandatory = checkpoints.filter((cp) => cp.mandatory && !cp.passedAt);
  const missingGps =
    (Boolean(proof?.startPhoto) && typeof proof?.startPhoto?.latitude !== 'number') ||
    (Boolean(proof?.finishPhoto) && typeof proof?.finishPhoto?.latitude !== 'number');
  return {
    checkpoints,
    missedMandatory,
    startLocation,
    finishLocation,
    needsAttention: missedMandatory.length > 0 || missingGps,
  };
}

/**
 * Builds ranked RunnerResult records for a Virtual Race from runner profiles and
 * their submitted/verified virtual proof documents.
 */
export function buildVirtualRaceResults(
  race: Race,
  runners: RunnerProfile[],
  proofs: VirtualProofSubmission[],
  options?: {
    includeUnverifiedSubmitted?: boolean;
    /** GPS checkpoint passes (`source: 'gps-checkpoint'`) recorded for this race. */
    chipReads?: Array<Pick<ChipRead, 'bibNumber' | 'checkpointId' | 'timestamp'>>;
  },
): RunnerResult[] {
  const includeSubmitted = options?.includeUnverifiedSubmitted ?? true;
  const readsByBib = new Map<string, Array<Pick<ChipRead, 'bibNumber' | 'checkpointId' | 'timestamp'>>>();
  for (const read of options?.chipReads || []) {
    const key = read.bibNumber.trim().toUpperCase();
    const list = readsByBib.get(key) || [];
    list.push(read);
    readsByBib.set(key, list);
  }
  const ageCategories: AgeCategory[] = race.ageCategories || [];
  const startCpId = race.checkpoints.find((c) => c.type === 'start')?.id || 'start';
  const finishCpId = race.checkpoints.find((c) => c.type === 'finish')?.id || 'finish';

  const proofByUid = new Map<string, VirtualProofSubmission>();
  const proofByBib = new Map<string, VirtualProofSubmission>();
  for (const proof of proofs) {
    if (proof.raceId !== race.id) continue;
    proofByUid.set(proof.uid, proof);
    proofByBib.set(proof.bibNumber.trim().toUpperCase(), proof);
  }

  const results: RunnerResult[] = runners.map((runner) => {
    const bibKey = runner.bibNumber.trim().toUpperCase();
    const proof = proofByUid.get(runner.uid) || proofByBib.get(bibKey);
    const dqReason = race.disqualifiedBibs?.[runner.bibNumber] || race.disqualifiedBibs?.[bibKey];
    const podiumIneligibleReason =
      race.podiumIneligibleBibs?.[runner.bibNumber] || race.podiumIneligibleBibs?.[bibKey];
    const category = findRunnerAgeCategory(ageCategories, runner);

    const isEligibleStatus =
      proof &&
      (proof.status === 'verified' || (includeSubmitted && proof.status === 'submitted'));
    const computed =
      isEligibleStatus && proof?.startTimestamp && proof?.finishTimestamp
        ? computeVirtualOfficialTime(proof.startTimestamp, proof.finishTimestamp, race.date)
        : null;

    const splits: RunnerResult['splits'] = [];
    if (proof?.startTimestamp) {
      splits.push({ checkpointId: startCpId, timestamp: proof.startTimestamp });
    }
    const checkpointProgress = buildVirtualCheckpointProgress(
      race,
      readsByBib.get(bibKey) || [],
      { startTimestamp: proof?.startTimestamp, finishTimestamp: proof?.finishTimestamp },
      runner.distance,
    );
    for (const cp of checkpointProgress) {
      if (cp.passedAt) splits.push({ checkpointId: cp.checkpointId, timestamp: cp.passedAt });
    }
    if (proof?.finishTimestamp) {
      splits.push({ checkpointId: finishCpId, timestamp: proof.finishTimestamp });
    }
    const missingIntermediateLabels = checkpointProgress
      .filter((cp) => cp.mandatory && !cp.passedAt)
      .map((cp) => cp.label);

    if (dqReason) {
      return {
        bibNumber: runner.bibNumber,
        runnerProfile: runner,
        splits,
        disqualified: true,
        dqReason,
        courseStatus: 'disqualified',
        categoryLabel: category?.label,
        timingMethod: 'virtual',
      };
    }

    if (computed?.ok && computed.officialSeconds !== undefined && computed.officialTime) {
      return {
        bibNumber: runner.bibNumber,
        runnerProfile: runner,
        splits,
        courseStatus: 'finished',
        finishTime: computed.officialTime,
        finishSeconds: computed.officialSeconds,
        rawFinishTime: computed.officialTime,
        rawFinishSeconds: computed.officialSeconds,
        finishReadAt: computed.finishTimestamp,
        categoryLabel: category?.label,
        podiumIneligible: Boolean(podiumIneligibleReason),
        podiumIneligibleReason,
        // Every unverified submission waits for organizer review; verified means
        // the organizer already accepted any checkpoint or location flags.
        finishReviewRequired: proof?.status === 'submitted',
        ...(missingIntermediateLabels.length ? { missingIntermediateLabels } : {}),
        timingMethod: 'virtual',
      };
    }

    return {
      bibNumber: runner.bibNumber,
      runnerProfile: runner,
      splits,
      courseStatus: proof?.startTimestamp ? 'on-course' : 'pending',
      categoryLabel: category?.label,
      timingMethod: 'virtual',
    };
  });

  // Rank finished, non-DQ runners within each division (distance + entryCategory)
  const finishersByDivision = new Map<string, RunnerResult[]>();
  for (const r of results) {
    if (r.courseStatus !== 'finished' || r.disqualified || r.finishSeconds === undefined) continue;
    const division = r.runnerProfile
      ? runnerDivisionLabel(r.runnerProfile)
      : 'Open';
    const list = finishersByDivision.get(division) || [];
    list.push(r);
    finishersByDivision.set(division, list);
  }

  for (const group of finishersByDivision.values()) {
    group.sort((a, b) => (a.finishSeconds ?? Infinity) - (b.finishSeconds ?? Infinity));
    let overallCounter = 0;
    const genderCounters: Record<string, number> = {};
    const categoryCounters: Record<string, number> = {};
    for (const item of group) {
      if (item.podiumIneligible) continue;
      overallCounter += 1;
      item.overallRank = overallCounter;
      item.rank = overallCounter;
      const gender = item.runnerProfile?.gender;
      if (gender) {
        genderCounters[gender] = (genderCounters[gender] || 0) + 1;
        item.genderRank = genderCounters[gender];
      }
      if (item.categoryLabel) {
        categoryCounters[item.categoryLabel] = (categoryCounters[item.categoryLabel] || 0) + 1;
        item.categoryRank = categoryCounters[item.categoryLabel];
      }
    }
  }

  return results;
}

/**
 * Helper to convert a VirtualProofSubmission directly into a PublicLeaderboardEntry
 * if a single runner view needs it before full liveResults publication.
 */
export function buildVirtualProofSummaryEntry(
  proof: VirtualProofSubmission,
  rank?: number,
): PublicLeaderboardEntry | null {
  if (!proof.officialTime) return null;
  return {
    bibNumber: proof.bibNumber,
    fullName: proof.runnerName,
    distance: proof.distance,
    rank: rank ?? 0,
    overallRank: rank,
    timingMethod: 'virtual',
    finishTime: proof.officialTime,
    finishReviewRequired: proof.status === 'submitted',
    splits: [
      ...(proof.startTimestamp ? [{ checkpointId: 'start', label: 'Start Photo', timestamp: proof.startTimestamp }] : []),
      ...(proof.finishTimestamp ? [{ checkpointId: 'finish', label: 'Finish Photo', timestamp: proof.finishTimestamp }] : []),
    ],
  };
}
