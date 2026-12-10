import type { ActiveRunSession } from './types';

export const LIVE_POSITION_INTERVAL_MS = 5_000;
export const LIVE_POSITION_STALE_MS = 30_000;
export const MAX_DTN_BACKFILL_AGE_MS = 48 * 60 * 60 * 1000;
export const MAX_LIVE_TRACK_SAMPLES = 2_000;
export const MAX_BATCH_SAMPLES = 120;

export interface LiveTrackingSample {
  lat: number;
  lon: number;
  accuracyM: number;
  fixAtMs: number;
  onCourse?: boolean;
  chainageM?: number;
}

function perpendicularDistanceMeters(
  point: LiveTrackingSample,
  lineStart: LiveTrackingSample,
  lineEnd: LiveTrackingSample,
): number {
  const meanLatRad = (((lineStart.lat + lineEnd.lat + point.lat) / 3) * Math.PI) / 180;
  const xScale = Math.max(0.1, Math.cos(meanLatRad)) * 111_320;
  const yScale = 111_132;
  const ax = lineStart.lon * xScale;
  const ay = lineStart.lat * yScale;
  const bx = lineEnd.lon * xScale;
  const by = lineEnd.lat * yScale;
  const px = point.lon * xScale;
  const py = point.lat * yScale;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Downsamples a chronological sequence of GPS fixes to at most `maxPoints` using
 * gap-aware Ramer-Douglas-Peucker so sharp trail switchbacks, off-course detours,
 * and satellite dropout boundaries survive multi-hour offline intervals intact.
 */
export function compressLiveSamplesRdp(
  samples: ReadonlyArray<LiveTrackingSample>,
  maxPoints: number,
): LiveTrackingSample[] {
  if (samples.length <= maxPoints || maxPoints <= 0) {
    return samples.slice();
  }
  if (maxPoints === 1) {
    return [samples[samples.length - 1]];
  }
  const lastIdx = samples.length - 1;
  const mandatory = new Set<number>([0, lastIdx]);

  for (let i = 1; i < lastIdx; i += 1) {
    const prev = samples[i - 1];
    const curr = samples[i];
    if (curr.fixAtMs - prev.fixAtMs > LIVE_POSITION_STALE_MS) {
      mandatory.add(i - 1);
      mandatory.add(i);
    } else if (prev.onCourse !== curr.onCourse) {
      mandatory.add(i);
    }
  }

  const mandatorySorted = Array.from(mandatory).sort((a, b) => a - b);
  if (mandatorySorted.length >= maxPoints) {
    const picked: number[] = [0];
    const interior = mandatorySorted.slice(1, -1);
    const slots = maxPoints - 2;
    for (let k = 0; k < slots; k += 1) {
      const pos =
        slots === 1
          ? Math.floor(interior.length / 2)
          : Math.round((k / (slots - 1)) * (interior.length - 1));
      picked.push(interior[pos]);
    }
    picked.push(lastIdx);
    return picked.map((idx) => samples[idx]);
  }

  interface Span {
    startIdx: number;
    endIdx: number;
    maxIdx: number;
    maxDistM: number;
  }

  const evalSpan = (startIdx: number, endIdx: number): Span | null => {
    if (endIdx - startIdx <= 1) return null;
    let maxDistM = -1;
    let maxIdx = Math.floor((startIdx + endIdx) / 2);
    const a = samples[startIdx];
    const b = samples[endIdx];
    for (let i = startIdx + 1; i < endIdx; i += 1) {
      const d = perpendicularDistanceMeters(samples[i], a, b);
      if (d > maxDistM) {
        maxDistM = d;
        maxIdx = i;
      }
    }
    return { startIdx, endIdx, maxIdx, maxDistM: Math.max(0, maxDistM) };
  };

  const chosen = new Set<number>(mandatorySorted);
  const spans: Span[] = [];
  for (let s = 0; s < mandatorySorted.length - 1; s += 1) {
    const span = evalSpan(mandatorySorted[s], mandatorySorted[s + 1]);
    if (span) spans.push(span);
  }

  while (chosen.size < maxPoints && spans.length > 0) {
    let bestPos = 0;
    for (let k = 1; k < spans.length; k += 1) {
      if (
        spans[k].maxDistM > spans[bestPos].maxDistM
        || (spans[k].maxDistM === spans[bestPos].maxDistM
          && spans[k].endIdx - spans[k].startIdx > spans[bestPos].endIdx - spans[bestPos].startIdx)
      ) {
        bestPos = k;
      }
    }
    const [picked] = spans.splice(bestPos, 1);
    chosen.add(picked.maxIdx);
    const left = evalSpan(picked.startIdx, picked.maxIdx);
    const right = evalSpan(picked.maxIdx, picked.endIdx);
    if (left) spans.push(left);
    if (right) spans.push(right);
  }

  return Array.from(chosen)
    .sort((a, b) => a - b)
    .map((idx) => samples[idx]);
}

export function appendLiveTrackingSample(
  session: ActiveRunSession,
  sample: LiveTrackingSample,
): ActiveRunSession {
  if (!session.raceArmed || !session.shareLiveRace || session.awaitingGun || !session.courseRef?.publicationId) {
    return session;
  }
  if (
    !Number.isFinite(sample.fixAtMs)
    || sample.fixAtMs < session.startedAtMs
    || !Number.isFinite(sample.lat)
    || Math.abs(sample.lat) > 90
    || !Number.isFinite(sample.lon)
    || Math.abs(sample.lon) > 180
    || !Number.isFinite(sample.accuracyM)
    || sample.accuracyM <= 0
    || sample.accuracyM > 65
  ) {
    return session;
  }
  const previous = session.liveTrackingSamples || [];
  const last = previous[previous.length - 1];
  if (last && sample.fixAtMs - last.fixAtMs < LIVE_POSITION_INTERVAL_MS) return session;
  const next = [...previous, sample];
  if (next.length <= MAX_LIVE_TRACK_SAMPLES) {
    return { ...session, liveTrackingSamples: next };
  }
  // Retain the recent 500 high-resolution fixes intact and RDP-compact the older archive
  const recentKeep = 500;
  const olderCompacted = compressLiveSamplesRdp(
    next.slice(0, next.length - recentKeep),
    MAX_LIVE_TRACK_SAMPLES - recentKeep,
  );
  return {
    ...session,
    liveTrackingSamples: [...olderCompacted, ...next.slice(-recentKeep)],
  };
}

/**
 * Reconciles a GPS-only offline start once the official wave gun start timestamp is learned
 * from Firestore or the local Timing Station LAN. Trims pre-gun warm-up samples while
 * preserving exact post-gun GNSS timestamps and trail geometry.
 */
export function reconcileOfflineSessionWithGunStart(
  session: ActiveRunSession,
  officialGunStartAtMs: number,
): ActiveRunSession {
  if (!Number.isFinite(officialGunStartAtMs) || officialGunStartAtMs <= 0) {
    return session;
  }
  const filteredSamples = (session.liveTrackingSamples || []).filter(
    (sample) => sample.fixAtMs >= officialGunStartAtMs,
  );
  const filteredPoints = session.points.filter((pt) => pt.timestampMs >= officialGunStartAtMs);
  return {
    ...session,
    provisionalOfflineStart: false,
    awaitingGun: false,
    officialGunStartAtMs,
    startedAtMs: officialGunStartAtMs,
    liveTrackingSamples: filteredSamples,
    points: filteredPoints.length > 0 ? filteredPoints : session.points,
  };
}

export function buildLivePositionBatch(
  session: ActiveRunSession,
  lastAcknowledgedFixMs: number,
  nowMs: number,
): Record<string, unknown> | null {
  const course = session.courseRef;
  const samples = session.liveTrackingSamples || [];
  const latest = samples[samples.length - 1];
  if (
    !session.raceArmed
    || !session.shareLiveRace
    || session.awaitingGun
    || session.provisionalOfflineStart
    || !course?.publicationId
    || !latest
    || latest.fixAtMs <= lastAcknowledgedFixMs
    || nowMs - latest.fixAtMs > MAX_DTN_BACKFILL_AGE_MS
    || latest.fixAtMs > nowMs + 5_000
  ) {
    return null;
  }
  const isBackfill = nowMs - latest.fixAtMs > LIVE_POSITION_STALE_MS;
  const pending = samples.filter((sample) => sample.fixAtMs > lastAcknowledgedFixMs);
  const sampled = compressLiveSamplesRdp(pending, MAX_BATCH_SAMPLES);
  return {
    positionOnly: true,
    shareLive: true,
    ...(isBackfill ? { backfill: true } : {}),
    raceId: course.raceId,
    publicationId: course.publicationId,
    lat: latest.lat,
    lon: latest.lon,
    accuracyM: latest.accuracyM,
    fixAt: new Date(latest.fixAtMs).toISOString(),
    ...(typeof latest.onCourse === 'boolean' ? { onCourse: latest.onCourse } : {}),
    ...(latest.onCourse && Number.isFinite(latest.chainageM) ? { chainageM: latest.chainageM } : {}),
    history: sampled.map((sample) => ({
      lat: sample.lat,
      lon: sample.lon,
      accuracyM: sample.accuracyM,
      fixAt: new Date(sample.fixAtMs).toISOString(),
    })),
  };
}

export function classifyLivePosition(
  presence: { finished?: boolean; fixAt?: string; updatedAt: string },
  nowMs: number,
): 'live' | 'last-known' | 'finished' {
  if (presence.finished) return 'finished';
  const fixMs = Date.parse(presence.fixAt || '');
  return Number.isFinite(fixMs) && nowMs - fixMs <= LIVE_POSITION_STALE_MS && fixMs <= nowMs + 5_000
    ? 'live'
    : 'last-known';
}

export function presenceTrailSegments(
  trail: ReadonlyArray<{ lat: number; lon: number; fixAt?: string }>,
): Array<Array<[number, number]>> {
  const segments: Array<Array<[number, number]>> = [];
  let segment: Array<[number, number]> = [];
  let previousMs = NaN;
  for (const point of trail) {
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon) || Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180) {
      continue;
    }
    const at = Date.parse(point.fixAt || '');
    if (Number.isFinite(at) && Number.isFinite(previousMs) && at - previousMs > LIVE_POSITION_STALE_MS) {
      if (segment.length >= 2) segments.push(segment);
      segment = [];
    }
    segment.push([point.lon, point.lat]);
    previousMs = at;
  }
  if (segment.length >= 2) segments.push(segment);
  return segments;
}
