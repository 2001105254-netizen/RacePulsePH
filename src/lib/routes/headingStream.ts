import {
  createHeadingFusionState,
  updateFusedHeading,
  type CompassAccuracyLevel,
  type FusedHeadingSource,
  type HeadingFusionState,
} from './compassFusion';
import { CircularOneEuroFilter } from './compassSmoothing';

export type HeadingStreamSnapshot = HeadingFusionState;

export interface HeadingStreamMetadata {
  source: FusedHeadingSource;
  needsCalibration: boolean;
  accuracy: CompassAccuracyLevel;
  hasHeading: boolean;
}

export interface HeadingStreamGpsInput {
  gpsHeadingDeg: number | null;
  gpsAccuracyM: number | null;
  speedMps: number | null;
  routeTangentDeg?: number | null;
  timestampMs: number;
}

export interface HeadingStream {
  getSnapshot(): HeadingFusionState;
  getMetadata(): HeadingStreamMetadata;
  subscribe(listener: (snapshot: HeadingFusionState) => void): () => void;
  subscribeMetadata(listener: (meta: HeadingStreamMetadata) => void): () => void;
  pushCompass(headingDeg: number | null, accuracy: CompassAccuracyLevel, timestampMs: number): void;
  pushGps(input: HeadingStreamGpsInput): void;
  reset(): void;
}

function extractMetadata(state: HeadingFusionState): HeadingStreamMetadata {
  return {
    source: state.source,
    needsCalibration: state.needsCalibration,
    accuracy: state.compassAccuracy,
    hasHeading: typeof state.headingDeg === 'number' && Number.isFinite(state.headingDeg),
  };
}

function isSameMetadata(a: HeadingStreamMetadata, b: HeadingStreamMetadata): boolean {
  return (
    a.source === b.source &&
    a.needsCalibration === b.needsCalibration &&
    a.accuracy === b.accuracy &&
    a.hasHeading === b.hasHeading
  );
}

/**
 * Imperative pub/sub stream for 50-60 Hz compass + GNSS heading fusion.
 * Separates continuous angle updates from discrete React metadata changes so
 * MapLibre cameras and SVG compass needles update at 60fps with zero React re-renders.
 */
export function createHeadingStream(): HeadingStream {
  let state: HeadingFusionState = createHeadingFusionState();
  let meta: HeadingStreamMetadata = extractMetadata(state);
  let lastGps: HeadingStreamGpsInput = {
    gpsHeadingDeg: null,
    gpsAccuracyM: null,
    speedMps: 0,
    routeTangentDeg: null,
    timestampMs: 0,
  };
  let lastRawCompassDeg: number | null = null;

  const filter = new CircularOneEuroFilter({
    minCutoffHz: 0.65,
    beta: 0.035,
    dCutoffHz: 1.0,
  });

  const listeners = new Set<(snapshot: HeadingFusionState) => void>();
  const metaListeners = new Set<(nextMeta: HeadingStreamMetadata) => void>();

  const commitState = (next: HeadingFusionState) => {
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
    const nextMeta = extractMetadata(state);
    if (!isSameMetadata(meta, nextMeta)) {
      meta = nextMeta;
      for (const listener of metaListeners) {
        listener(meta);
      }
    }
  };

  return {
    getSnapshot() {
      return state;
    },
    getMetadata() {
      return meta;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeMetadata(listener) {
      metaListeners.add(listener);
      return () => {
        metaListeners.delete(listener);
      };
    },
    pushCompass(headingDeg, accuracy, timestampMs) {
      if (accuracy === 'unreliable' || accuracy === 'unavailable' || headingDeg === null || !Number.isFinite(headingDeg)) {
        if (accuracy === 'unreliable' || accuracy === 'unavailable') {
          filter.reset();
          lastRawCompassDeg = null;
        }
        const next = updateFusedHeading(state, {
          compassHeadingDeg: lastRawCompassDeg,
          compassAccuracy: accuracy,
          gpsHeadingDeg: lastGps.gpsHeadingDeg,
          gpsAccuracyM: lastGps.gpsAccuracyM,
          speedMps: lastGps.speedMps,
          routeTangentDeg: lastGps.routeTangentDeg,
          timestampMs,
        });
        commitState(next);
        return;
      }

      const smoothedCompass = filter.filter(headingDeg, timestampMs);
      lastRawCompassDeg = smoothedCompass;
      const next = updateFusedHeading(state, {
        compassHeadingDeg: smoothedCompass,
        compassAccuracy: accuracy,
        gpsHeadingDeg: lastGps.gpsHeadingDeg,
        gpsAccuracyM: lastGps.gpsAccuracyM,
        speedMps: lastGps.speedMps,
        routeTangentDeg: lastGps.routeTangentDeg,
        timestampMs,
      });
      commitState(next);
    },
    pushGps(input) {
      lastGps = { ...input };
      const next = updateFusedHeading(state, {
        compassHeadingDeg: lastRawCompassDeg,
        compassAccuracy: state.compassAccuracy,
        gpsHeadingDeg: input.gpsHeadingDeg,
        gpsAccuracyM: input.gpsAccuracyM,
        speedMps: input.speedMps,
        routeTangentDeg: input.routeTangentDeg,
        timestampMs: Math.max(state.updatedAtMs, input.timestampMs) || Date.now(),
      });
      commitState(next);
    },
    reset() {
      filter.reset();
      lastRawCompassDeg = null;
      lastGps = {
        gpsHeadingDeg: null,
        gpsAccuracyM: null,
        speedMps: 0,
        routeTangentDeg: null,
        timestampMs: 0,
      };
      commitState(createHeadingFusionState());
    },
  };
}
