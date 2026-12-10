import { geodesicDistanceM, type ProcessedRoute } from './geometry';
import type {
  GpxCanonicalPoint,
  ParsedGpxWaypoint,
  RouteAnchorCandidate,
  RouteChapter,
  RouteMarker,
  RouteMarkerKind,
  RouteSelectionState,
} from './types';

export const MARKER_REVIEW_THRESHOLD_M = 30;
export const MARKER_BLOCK_THRESHOLD_M = 100;
const PASS_CORRIDOR_M = 45;
const PASS_REENTRY_MIN_CHAINAGE_M = 30;

function assignPassLabels(dirs: Array<[number, number]>): string[] {
  const n = dirs.length;
  if (n <= 1) return n === 1 ? ['Pass 1'] : [];
  const dot = (a: [number, number], b: [number, number]) => a[0] * b[0] + a[1] * b[1];
  const d0 = dirs[0];

  if (n === 2) {
    const dp = dot(d0, dirs[1]);
    if (dp < -0.35) return ['Pass 1 (Outbound)', 'Pass 2 (Return)'];
    if (dp > 0.35) return ['Pass 1 (Lap 1)', 'Pass 2 (Lap 2)'];
    return ['Pass 1', 'Pass 2'];
  }

  const allSameDir = dirs.slice(1).every((d) => dot(d0, d) > 0.35);
  const hasOpposing = dirs.slice(1).some((d) => dot(d0, d) < -0.35);
  return dirs.map((d, idx) => {
    const p = idx + 1;
    if (allSameDir) return `Pass ${p} (Lap ${p})`;
    if (hasOpposing) {
      const dp = dot(d0, d);
      if (idx === 0 || dp > 0.35) return `Pass ${p} (Outbound)`;
      if (dp < -0.35) return `Pass ${p} (Return)`;
    }
    return `Pass ${p}`;
  });
}

function edgeUnitDirection(
  seg: GpxCanonicalPoint[],
  edgeEndIdx: number,
  cosLat: number,
): [number, number] {
  const n = seg.length;
  if (n < 2) return [1, 0];
  const a = seg[edgeEndIdx - 1];
  const b = seg[edgeEndIdx];
  const dx = (b.longitude - a.longitude) * cosLat;
  const dy = b.latitude - a.latitude;
  const len = Math.hypot(dx, dy);
  if (len > 1e-9) return [dx / len, dy / len];
  for (let radius = 1; radius <= 6; radius += 1) {
    const ia = Math.max(0, edgeEndIdx - 1 - radius);
    const ib = Math.min(n - 1, edgeEndIdx + radius);
    const vx = (seg[ib].longitude - seg[ia].longitude) * cosLat;
    const vy = seg[ib].latitude - seg[ia].latitude;
    const vlen = Math.hypot(vx, vy);
    if (vlen > 1e-9) return [vx / vlen, vy / vlen];
  }
  return [1, 0];
}

export function locateAtChainage(
  route: ProcessedRoute,
  targetChainageM: number,
  preferredPass = 1,
): RouteSelectionState {
  const clamped = Math.max(0, Math.min(route.distanceM, targetChainageM));
  const segments = route.canonicalSegments;

  for (let s = 0; s < segments.length; s += 1) {
    const seg = segments[s];
    if (seg.length === 0) continue;
    const segStart = seg[0].chainageM;
    const segEnd = seg[seg.length - 1].chainageM;

    if (clamped <= segEnd || s === segments.length - 1) {
      if (clamped <= segStart || seg.length === 1) {
        const pt = seg[0];
        return {
          chainageM: pt.chainageM,
          passNumber: preferredPass,
          segmentIndex: pt.segmentIndex,
          pointIndex: pt.pointIndex,
          latitude: pt.latitude,
          longitude: pt.longitude,
          elevation: pt.elevation,
          gradePct: pt.gradePct,
        };
      }
      for (let i = 1; i < seg.length; i += 1) {
        const prev = seg[i - 1];
        const curr = seg[i];
        if (clamped <= curr.chainageM || i === seg.length - 1) {
          const span = curr.chainageM - prev.chainageM;
          const t = span > 0 ? Math.max(0, Math.min(1, (clamped - prev.chainageM) / span)) : 0;
          const elevation =
            prev.elevation !== undefined && curr.elevation !== undefined
              ? Number((prev.elevation + (curr.elevation - prev.elevation) * t).toFixed(1))
              : t < 0.5
                ? prev.elevation
                : curr.elevation;
          const nearest = t < 0.5 ? prev : curr;
          return {
            chainageM: Number(clamped.toFixed(1)),
            passNumber: preferredPass,
            segmentIndex: nearest.segmentIndex,
            pointIndex: nearest.pointIndex,
            latitude: prev.latitude + (curr.latitude - prev.latitude) * t,
            longitude: prev.longitude + (curr.longitude - prev.longitude) * t,
            elevation,
            gradePct: nearest.gradePct,
          };
        }
      }
    }
  }

  const first = route.points[0];
  if (!first) {
    return {
      chainageM: 0,
      passNumber: preferredPass,
      segmentIndex: 0,
      pointIndex: 0,
      latitude: 12.6,
      longitude: 121.8,
    };
  }
  return {
    chainageM: 0,
    passNumber: preferredPass,
    segmentIndex: first.segmentIndex,
    pointIndex: first.pointIndex,
    latitude: first.latitude,
    longitude: first.longitude,
    elevation: first.elevation,
    gradePct: first.gradePct,
  };
}

function projectPointOnEdge(
  latitude: number,
  longitude: number,
  a: GpxCanonicalPoint,
  b: GpxCanonicalPoint,
): {
  latitude: number;
  longitude: number;
  elevation?: number;
  chainageM: number;
  offsetMeters: number;
  t: number;
} {
  const cosLat = Math.cos(((a.latitude + b.latitude) * Math.PI) / 360);
  const metersPerDegLat = 111_132;
  const metersPerDegLon = 111_320 * Math.max(0.1, cosLat);

  const ax = a.longitude * metersPerDegLon;
  const ay = a.latitude * metersPerDegLat;
  const bx = b.longitude * metersPerDegLon;
  const by = b.latitude * metersPerDegLat;
  const px = longitude * metersPerDegLon;
  const py = latitude * metersPerDegLat;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;

  const projLat = a.latitude + (b.latitude - a.latitude) * t;
  const projLon = a.longitude + (b.longitude - a.longitude) * t;
  const offsetMeters = geodesicDistanceM(
    { latitude, longitude },
    { latitude: projLat, longitude: projLon },
  );
  const chainageM = a.chainageM + (b.chainageM - a.chainageM) * t;
  const elevation =
    a.elevation !== undefined && b.elevation !== undefined
      ? Number((a.elevation + (b.elevation - a.elevation) * t).toFixed(1))
      : t < 0.5
        ? a.elevation
        : b.elevation;

  return {
    latitude: projLat,
    longitude: projLon,
    elevation,
    chainageM: Number(chainageM.toFixed(1)),
    offsetMeters: Number(offsetMeters.toFixed(1)),
    t,
  };
}

export function projectCoordinateToRoute(
  route: ProcessedRoute,
  latitude: number,
  longitude: number,
  preferredPass?: number,
): {
  best: RouteAnchorCandidate;
  candidates: RouteAnchorCandidate[];
  hasAmbiguousPasses: boolean;
} {
  interface SequentialEdgeMatch extends Omit<RouteAnchorCandidate, 'passNumber' | 'passLabel'> {
    dir: [number, number];
  }

  const cosLat = Math.max(0.1, Math.cos((latitude * Math.PI) / 180));
  const sequentialMatches: SequentialEdgeMatch[] = [];
  let globalMinOffset = Infinity;

  for (const seg of route.canonicalSegments) {
    if (seg.length < 2) continue;
    for (let i = 1; i < seg.length; i += 1) {
      const a = seg[i - 1];
      const b = seg[i];
      const proj = projectPointOnEdge(latitude, longitude, a, b);
      if (proj.offsetMeters < globalMinOffset) {
        globalMinOffset = proj.offsetMeters;
      }
      sequentialMatches.push({
        chainageM: proj.chainageM,
        segmentIndex: proj.t < 0.5 ? a.segmentIndex : b.segmentIndex,
        pointIndex: proj.t < 0.5 ? a.pointIndex : b.pointIndex,
        latitude: proj.latitude,
        longitude: proj.longitude,
        elevation: proj.elevation,
        offsetMeters: proj.offsetMeters,
        dir: edgeUnitDirection(seg, i, cosLat),
      });
    }
  }

  if (sequentialMatches.length === 0) {
    const fallbackPoint = route.points[0];
    const fallbackBest: RouteAnchorCandidate = fallbackPoint
      ? {
          chainageM: 0,
          segmentIndex: fallbackPoint.segmentIndex,
          pointIndex: fallbackPoint.pointIndex,
          passNumber: 1,
          passLabel: 'Pass 1',
          latitude: fallbackPoint.latitude,
          longitude: fallbackPoint.longitude,
          elevation: fallbackPoint.elevation,
          offsetMeters: Number(geodesicDistanceM({ latitude, longitude }, fallbackPoint).toFixed(1)),
        }
      : {
          chainageM: 0,
          segmentIndex: 0,
          pointIndex: 0,
          passNumber: 1,
          passLabel: 'Pass 1',
          latitude,
          longitude,
          offsetMeters: 0,
        };
    return {
      best: fallbackBest,
      candidates: [fallbackBest],
      hasAmbiguousPasses: false,
    };
  }

  // Group contiguous corridor entries into distinct passes, splitting on corridor exit or direction reversal
  const passThreshold = Math.max(PASS_CORRIDOR_M, globalMinOffset + 25);
  const leaveThreshold = Math.max(passThreshold * 1.5, 65);
  const runs: SequentialEdgeMatch[] = [];
  let activeBest: SequentialEdgeMatch | null = null;
  let activeDir: [number, number] | null = null;

  for (const match of sequentialMatches) {
    if (match.offsetMeters <= passThreshold) {
      const reversedInsideCorridor =
        activeBest !== null &&
        activeDir !== null &&
        activeDir[0] * match.dir[0] + activeDir[1] * match.dir[1] < -0.45 &&
        Math.abs(match.chainageM - activeBest.chainageM) >= PASS_REENTRY_MIN_CHAINAGE_M;

      if (reversedInsideCorridor && activeBest) {
        runs.push(activeBest);
        activeBest = match;
        activeDir = match.dir;
      } else if (!activeBest) {
        activeBest = match;
        activeDir = match.dir;
      } else if (match.offsetMeters < activeBest.offsetMeters) {
        activeBest = match;
        activeDir = match.dir;
      }
    } else if (match.offsetMeters > leaveThreshold) {
      if (activeBest) {
        runs.push(activeBest);
        activeBest = null;
      }
      activeDir = null;
    }
  }

  if (activeBest) {
    runs.push(activeBest);
  }

  if (runs.length === 0) {
    const closest = sequentialMatches.reduce(
      (min, curr) => (curr.offsetMeters < min.offsetMeters ? curr : min),
      sequentialMatches[0],
    );
    runs.push(closest);
  }

  // Deduplicate micro-reentries along the same travel direction within 30 m
  const deduped: SequentialEdgeMatch[] = [];
  for (const run of runs) {
    const prev = deduped[deduped.length - 1];
    if (prev) {
      const dp = prev.dir[0] * run.dir[0] + prev.dir[1] * run.dir[1];
      if (Math.abs(run.chainageM - prev.chainageM) < PASS_REENTRY_MIN_CHAINAGE_M && dp >= -0.35) {
        if (run.offsetMeters < prev.offsetMeters) {
          deduped[deduped.length - 1] = run;
        }
        continue;
      }
    }
    deduped.push(run);
  }

  deduped.sort((x, y) => x.chainageM - y.chainageM);
  const labels = assignPassLabels(deduped.map((d) => d.dir));
  const candidates: RouteAnchorCandidate[] = deduped.map((c, idx) => ({
    chainageM: c.chainageM,
    segmentIndex: c.segmentIndex,
    pointIndex: c.pointIndex,
    latitude: c.latitude,
    longitude: c.longitude,
    ...(c.elevation !== undefined ? { elevation: c.elevation } : {}),
    offsetMeters: c.offsetMeters,
    passNumber: idx + 1,
    passLabel: labels[idx],
  }));

  const preferred =
    preferredPass !== undefined
      ? candidates.find((c) => c.passNumber === preferredPass)
      : undefined;

  const best =
    preferred ||
    candidates.reduce(
      (closest, curr) => (curr.offsetMeters < closest.offsetMeters ? curr : closest),
      candidates[0],
    );

  return {
    best,
    candidates,
    hasAmbiguousPasses: candidates.length > 1,
  };
}

export function evaluateMarkerOffset(
  offsetMeters: number,
  offCourseConfirmed: boolean,
): { needsReview: boolean; offCourseBlocked: boolean } {
  const needsReview = offsetMeters > MARKER_REVIEW_THRESHOLD_M;
  const offCourseBlocked = offsetMeters > MARKER_BLOCK_THRESHOLD_M && !offCourseConfirmed;
  return { needsReview, offCourseBlocked };
}

export function reanchorMarkersForRoute(
  route: ProcessedRoute,
  markers: RouteMarker[],
): RouteMarker[] {
  const totalDistanceM = route.distanceM || 0;
  const lastPoint = route.points[route.points.length - 1];

  return markers.map((marker) => {
    // Finish and Start gates share coordinates on out-and-back and closed-loop routes;
    // anchor Start to the earliest pass (0 km) and Finish to the latest pass (total distance).
    const useEndpointPassPreference = marker.kind === 'start' || marker.kind === 'finish';
    const projected = projectCoordinateToRoute(
      route,
      marker.latitude,
      marker.longitude,
      useEndpointPassPreference ? undefined : marker.passNumber || 1,
    );

    let chosen = projected.best;
    if (marker.kind === 'start' && projected.candidates.length > 0) {
      chosen = projected.candidates[0];
    } else if (marker.kind === 'finish') {
      if (projected.candidates.length > 1) {
        chosen = projected.candidates[projected.candidates.length - 1];
      }
      if (lastPoint && totalDistanceM > 300 && chosen.chainageM < totalDistanceM * 0.5) {
        const distToRouteEnd = geodesicDistanceM(
          { latitude: marker.latitude, longitude: marker.longitude },
          lastPoint,
        );
        if (distToRouteEnd <= 250) {
          chosen = {
            chainageM: Number(totalDistanceM.toFixed(1)),
            segmentIndex: lastPoint.segmentIndex,
            pointIndex: lastPoint.pointIndex,
            passNumber: Math.max(1, projected.candidates.length),
            latitude: lastPoint.latitude,
            longitude: lastPoint.longitude,
            elevation: lastPoint.elevation,
            offsetMeters: Number(distToRouteEnd.toFixed(1)),
          };
        }
      }
    }

    const { needsReview, offCourseBlocked } = evaluateMarkerOffset(
      chosen.offsetMeters,
      marker.offCourseConfirmed,
    );
    return {
      ...marker,
      chainageM: chosen.chainageM,
      segmentIndex: chosen.segmentIndex,
      pointIndex: chosen.pointIndex,
      passNumber: chosen.passNumber,
      offsetMeters: chosen.offsetMeters,
      needsReview,
      offCourseBlocked,
    };
  });
}

export function deriveDefaultChapters(
  route: ProcessedRoute,
  markers: RouteMarker[],
): RouteChapter[] {
  const chapters: RouteChapter[] = [];
  const startPt = route.points[0];
  if (!startPt) return chapters;
  chapters.push({
    id: 'ch_start',
    label: 'Start',
    chainageM: 0,
    passNumber: 1,
    latitude: startPt.latitude,
    longitude: startPt.longitude,
    markerId: markers.find((m) => m.kind === 'start')?.id,
  });

  // Highest elevation point if elevation exists
  let peakPt: GpxCanonicalPoint | null = null;
  for (const pt of route.points) {
    if (pt.elevation !== undefined && (!peakPt || pt.elevation > (peakPt.elevation ?? -Infinity))) {
      peakPt = pt;
    }
  }
  if (peakPt && peakPt.chainageM > 100 && peakPt.chainageM < route.distanceM - 100) {
    chapters.push({
      id: 'ch_peak',
      label: `High point (${Math.round(peakPt.elevation!)} m)`,
      chainageM: peakPt.chainageM,
      passNumber: 1,
      latitude: peakPt.latitude,
      longitude: peakPt.longitude,
    });
  }

  // Turnaround / midpoint or notable timing/landmark marker
  const turnaround =
    markers.find(
      (m) =>
        m.visibility === 'public' &&
        (m.name.toLowerCase().includes('turnaround') || m.kind === 'landmark'),
    ) || null;
  if (turnaround) {
    chapters.push({
      id: `ch_${turnaround.id}`,
      label: turnaround.name,
      chainageM: turnaround.chainageM,
      passNumber: turnaround.passNumber || 1,
      latitude: turnaround.latitude,
      longitude: turnaround.longitude,
      markerId: turnaround.id,
    });
  }

  const endPt = route.points[route.points.length - 1];
  chapters.push({
    id: 'ch_finish',
    label: 'Finish',
    chainageM: route.distanceM,
    passNumber: 1,
    latitude: endPt.latitude,
    longitude: endPt.longitude,
    markerId: markers.find((m) => m.kind === 'finish')?.id,
  });

  return chapters;
}

/**
 * Extracts ordered route coordinates along the configured GPX polyline between
 * `fromChainageM` and `toChainageM` (inclusive of start/end interpolated points
 * plus intermediate canonical vertices) so snapped trails hug bends without cutting corners.
 */
export function extractRouteSliceBetweenChainages(
  route: ProcessedRoute,
  fromChainageM: number,
  toChainageM: number,
  maxIntermediateVertices = 24,
): Array<{ latitude: number; longitude: number; elevation?: number; chainageM: number }> {
  if (!route || route.points.length === 0) return [];
  const startM = Math.max(0, Math.min(route.distanceM, fromChainageM));
  const endM = Math.max(0, Math.min(route.distanceM, toChainageM));
  if (Math.abs(endM - startM) < 0.5) {
    const loc = locateAtChainage(route, endM, 1);
    return [
      {
        latitude: loc.latitude,
        longitude: loc.longitude,
        elevation: loc.elevation,
        chainageM: loc.chainageM,
      },
    ];
  }

  const forward = endM >= startM;
  const lo = Math.min(startM, endM);
  const hi = Math.max(startM, endM);
  const startLoc = locateAtChainage(route, lo, 1);
  const endLoc = locateAtChainage(route, hi, 1);

  const intermediates: Array<{
    latitude: number;
    longitude: number;
    elevation?: number;
    chainageM: number;
  }> = [];

  for (const pt of route.points) {
    if (pt.chainageM > lo + 1 && pt.chainageM < hi - 1) {
      intermediates.push({
        latitude: pt.latitude,
        longitude: pt.longitude,
        elevation: pt.elevation,
        chainageM: pt.chainageM,
      });
    }
  }

  let sampled = intermediates;
  if (intermediates.length > maxIntermediateVertices && maxIntermediateVertices > 0) {
    sampled = [];
    const lastIdx = intermediates.length - 1;
    for (let i = 0; i < maxIntermediateVertices; i += 1) {
      const idx = Math.round((i / Math.max(1, maxIntermediateVertices - 1)) * lastIdx);
      sampled.push(intermediates[idx]);
    }
  }

  const ordered = [
    {
      latitude: startLoc.latitude,
      longitude: startLoc.longitude,
      elevation: startLoc.elevation,
      chainageM: startLoc.chainageM,
    },
    ...sampled,
    {
      latitude: endLoc.latitude,
      longitude: endLoc.longitude,
      elevation: endLoc.elevation,
      chainageM: endLoc.chainageM,
    },
  ];

  return forward ? ordered : ordered.reverse();
}

const VALID_MARKER_KINDS = new Set<RouteMarkerKind>([
  'start',
  'finish',
  'timing',
  'aid',
  'water',
  'medical',
  'hazard',
  'landmark',
]);

function inferMarkerKindFromWaypoint(wpt: ParsedGpxWaypoint): RouteMarkerKind {
  const rawType = (wpt.type || '').trim().toLowerCase();
  if (VALID_MARKER_KINDS.has(rawType as RouteMarkerKind)) {
    return rawType as RouteMarkerKind;
  }
  const sym = (wpt.symbol || '').trim().toLowerCase();
  if (sym === 'flag, green') return 'start';
  if (sym === 'flag, red') return 'finish';
  if (sym === 'flag, blue') return 'timing';
  if (sym.includes('water')) return 'water';
  if (sym.includes('medical') || sym.includes('hospital')) return 'medical';
  if (sym.includes('danger') || sym.includes('hazard')) return 'hazard';
  if (sym.includes('picnic') || sym.includes('camp')) return 'aid';
  if (sym.includes('scenic') || sym.includes('summit')) return 'landmark';

  const text = `${rawType} ${wpt.name}`.toLowerCase();
  if (/\bstart\b/.test(text)) return 'start';
  if (/\bfinish\b/.test(text)) return 'finish';
  if (/\b(checkpoint|cp\s*\d*|timing|split|mat|turnaround)\b/.test(text)) return 'timing';
  if (/\b(water|hydration)\b/.test(text)) return 'water';
  if (/\b(aid|station|drop\s*bag|refreshment)\b/.test(text)) return 'aid';
  if (/\b(medical|med|first\s*aid|ambulance|clinic)\b/.test(text)) return 'medical';
  if (/\b(hazard|danger|caution|steep|crossing|cliff)\b/.test(text)) return 'hazard';
  return 'landmark';
}

function parseWaypointCommentHints(wpt: ParsedGpxWaypoint): {
  passNumber?: number;
  chainageHintM?: number;
  cutoffMinutes?: number;
  services: string[];
  instruction?: string;
  timingCheckpointId?: string;
  description: string;
} {
  const cmt = (wpt.comment || '').trim();
  const desc = (wpt.description || '').trim();
  const combined = [cmt, desc].filter(Boolean).join(' | ');

  const passMatch = /(?:^|\|\s*)Pass\s+(\d+)/i.exec(combined);
  const passNumber = passMatch ? Math.max(1, Number(passMatch[1])) : undefined;

  const kmMatch = /(?:^|\|\s*)KM\s+(\d+(?:\.\d+)?)/i.exec(combined);
  const kmVal = kmMatch ? Number(kmMatch[1]) : undefined;
  const chainageHintM =
    kmVal !== undefined && Number.isFinite(kmVal) && kmVal >= 0 ? kmVal * 1000 : undefined;

  const cutoffMatch = /(?:^|\|\s*)Cutoff\s+(\d+)\s*min/i.exec(combined);
  const cutoffMinutes = cutoffMatch && Number(cutoffMatch[1]) > 0 ? Number(cutoffMatch[1]) : undefined;

  const servicesMatch = /(?:^|\|\s*)Services:\s*([^|\n]+)/i.exec(combined);
  const services = servicesMatch
    ? servicesMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const instructionMatch = /(?:^|\|\s*)Instruction:\s*([^|\n]+)/i.exec(combined);
  const instruction = instructionMatch ? instructionMatch[1].trim() || undefined : undefined;

  const timingIdMatch = /(?:^|\|\s*)Timing ID:\s*([a-zA-Z0-9_-]+)/i.exec(combined);
  const timingCheckpointId = timingIdMatch ? timingIdMatch[1].trim() || undefined : undefined;

  // Preserve custom description without duplicating synthetic metadata fields
  const cleanDesc = desc
    ? desc
        .split('|')
        .map((part) => part.trim())
        .filter(
          (part) =>
            part &&
            !/^(KM\s+[\d.]+|Pass\s+\d+|Cutoff\s+\d+\s*min|Services:|Instruction:|Timing ID:|Offset:)/i.test(part),
        )
        .join(' | ')
    : '';

  return {
    ...(passNumber !== undefined ? { passNumber } : {}),
    ...(chainageHintM !== undefined ? { chainageHintM } : {}),
    ...(cutoffMinutes !== undefined ? { cutoffMinutes } : {}),
    services,
    ...(instruction ? { instruction } : {}),
    ...(timingCheckpointId ? { timingCheckpointId } : {}),
    description: cleanDesc,
  };
}

/**
 * Converts parsed GPX `<wpt>` waypoints into anchored `RouteMarker[]`, preserving
 * checkpoint kinds, names, descriptions, instructions, services, cutoff times,
 * pass numbers, and timing checkpoint IDs, and ensuring Start/Finish exist.
 */
export function buildRouteMarkersFromGpxWaypoints(
  route: ProcessedRoute,
  options?: {
    defaultVisibility?: 'draft' | 'public';
    idPrefix?: string;
  },
): RouteMarker[] {
  if (route.points.length === 0) return [];
  const visibility = options?.defaultVisibility ?? 'public';
  const idPrefix = options?.idPrefix || 'm_gpx';
  const totalDistanceM = route.distanceM || 0;
  const startPt = route.points[0];
  const endPt = route.points[route.points.length - 1];

  const built: RouteMarker[] = (route.waypoints || []).map((wpt, idx) => {
    const kind = inferMarkerKindFromWaypoint(wpt);
    const hints = parseWaypointCommentHints(wpt);
    const isEndpoint = kind === 'start' || kind === 'finish';
    const projected = projectCoordinateToRoute(
      route,
      wpt.latitude,
      wpt.longitude,
      isEndpoint ? undefined : hints.passNumber,
    );

    let chosen = projected.best;
    if (!isEndpoint && hints.passNumber === undefined && hints.chainageHintM !== undefined && projected.candidates.length > 1) {
      chosen = projected.candidates.reduce(
        (closest, cand) =>
          Math.abs(cand.chainageM - hints.chainageHintM!) <
          Math.abs(closest.chainageM - hints.chainageHintM!)
            ? cand
            : closest,
        projected.candidates[0],
      );
    }
    if (kind === 'start' && projected.candidates.length > 0) {
      chosen = projected.candidates[0];
    } else if (kind === 'finish') {
      if (hints.passNumber && projected.candidates.length > 0) {
        chosen =
          projected.candidates.find((c) => c.passNumber === hints.passNumber) ||
          projected.candidates[projected.candidates.length - 1];
      } else if (projected.candidates.length > 1) {
        chosen = projected.candidates[projected.candidates.length - 1];
      }
      if (endPt && totalDistanceM > 300 && chosen.chainageM < totalDistanceM * 0.5) {
        const distToEnd = geodesicDistanceM(
          { latitude: wpt.latitude, longitude: wpt.longitude },
          endPt,
        );
        if (distToEnd <= 250) {
          chosen = {
            chainageM: Number(totalDistanceM.toFixed(1)),
            segmentIndex: endPt.segmentIndex,
            pointIndex: endPt.pointIndex,
            passNumber: hints.passNumber ?? Math.max(1, projected.candidates.length),
            latitude: endPt.latitude,
            longitude: endPt.longitude,
            elevation: endPt.elevation,
            offsetMeters: Number(distToEnd.toFixed(1)),
          };
        }
      }
    }

    const { needsReview, offCourseBlocked } = evaluateMarkerOffset(chosen.offsetMeters, false);
    const snappedCoords = kind === 'timing' || kind === 'start' || kind === 'finish';
    return {
      id: `${idPrefix}_${idx + 1}_${wpt.id.replace(/[^a-zA-Z0-9_-]/g, '') || idx + 1}`,
      kind,
      name: wpt.name.trim() || `Checkpoint ${idx + 1}`,
      description: hints.description,
      latitude: Number((snappedCoords ? chosen.latitude : wpt.latitude).toFixed(6)),
      longitude: Number((snappedCoords ? chosen.longitude : wpt.longitude).toFixed(6)),
      chainageM: chosen.chainageM,
      segmentIndex: chosen.segmentIndex,
      pointIndex: chosen.pointIndex,
      passNumber: hints.passNumber ?? chosen.passNumber,
      offsetMeters: snappedCoords && chosen.offsetMeters <= 30 ? 0 : chosen.offsetMeters,
      needsReview: snappedCoords && chosen.offsetMeters <= 30 ? false : needsReview,
      offCourseBlocked: snappedCoords && chosen.offsetMeters <= 30 ? false : offCourseBlocked,
      offCourseConfirmed: false,
      ...(hints.timingCheckpointId ? { timingCheckpointId: hints.timingCheckpointId } : {}),
      services: hints.services,
      ...(hints.cutoffMinutes !== undefined ? { cutoffMinutes: hints.cutoffMinutes } : {}),
      ...(hints.instruction ? { instruction: hints.instruction } : {}),
      photos: [],
      visibility,
    };
  });

  if (!built.some((m) => m.kind === 'start')) {
    built.unshift({
      id: `${idPrefix}_start`,
      kind: 'start',
      name: 'Start',
      description: 'Imported start point',
      latitude: startPt.latitude,
      longitude: startPt.longitude,
      chainageM: 0,
      segmentIndex: startPt.segmentIndex,
      pointIndex: startPt.pointIndex,
      passNumber: 1,
      offsetMeters: 0,
      needsReview: false,
      offCourseBlocked: false,
      offCourseConfirmed: false,
      services: [],
      photos: [],
      visibility,
    });
  }

  if (!built.some((m) => m.kind === 'finish')) {
    const finishProj = projectCoordinateToRoute(route, endPt.latitude, endPt.longitude);
    built.push({
      id: `${idPrefix}_finish`,
      kind: 'finish',
      name: 'Finish',
      description: 'Imported finish point',
      latitude: endPt.latitude,
      longitude: endPt.longitude,
      chainageM: route.distanceM,
      segmentIndex: endPt.segmentIndex,
      pointIndex: endPt.pointIndex,
      passNumber: Math.max(1, finishProj.candidates.length),
      offsetMeters: 0,
      needsReview: false,
      offCourseBlocked: false,
      offCourseConfirmed: false,
      services: [],
      photos: [],
      visibility,
    });
  }

  return built.sort((a, b) => a.chainageM - b.chainageM || (a.passNumber || 1) - (b.passNumber || 1));
}
