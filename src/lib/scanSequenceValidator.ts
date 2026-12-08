import type { RunnerResult, SequenceAnomalyCode, SequenceFlag } from '../types';

export type RunnerSequenceState = 'REGISTERED' | 'CHECKED_IN' | 'STARTED' | 'FINISHED';

export interface ScanSequenceValidationInput {
  hasCheckInCheckpoint: boolean;
  hasStartCheckpoint: boolean;
  checkInTimestampIso?: string;
  startTimestampIso?: string;
  intermediateTimestampIso?: string;
  finishTimestampIso?: string;
  gunStartIso?: string;
  lateFlagThresholdMs?: number;
  minExpectedFinishMs?: number;
  startsAfterBib?: boolean;
}

export interface ScanSequenceValidationResult {
  state: RunnerSequenceState;
  anomalies: SequenceAnomalyCode[];
  preserveScan: true;
}

function parseMs(value?: string): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Deterministic SASE-inspired finite-state validator over ordered runner checkpoint transitions
 * (Check-In -> Start -> Finish). Scans are always preserved (`preserveScan: true`); anomalies
 * are surfaced so operators can inspect and resolve them in the Exceptions Inbox.
 */
export function validateScanSequence(input: ScanSequenceValidationInput): ScanSequenceValidationResult {
  const anomalies = new Set<SequenceAnomalyCode>();
  const checkInMs = parseMs(input.checkInTimestampIso);
  const startMs = parseMs(input.startTimestampIso);
  const intermediateMs = parseMs(input.intermediateTimestampIso);
  const finishMs = parseMs(input.finishTimestampIso);
  const gunMs = parseMs(input.gunStartIso);
  const lateThresholdMs = Math.max(60_000, Number(input.lateFlagThresholdMs) || 600_000);

  const hasProgress = startMs !== undefined || intermediateMs !== undefined || finishMs !== undefined;
  if (input.hasCheckInCheckpoint && hasProgress && checkInMs === undefined) {
    anomalies.add('MISSING_CHECKIN');
  }

  const firstPostStartMs = intermediateMs ?? finishMs;
  if (!input.startsAfterBib && startMs === undefined && firstPostStartMs !== undefined) {
    if (input.hasStartCheckpoint) {
      anomalies.add('OUT_OF_SEQUENCE');
    }
    if (gunMs !== undefined && firstPostStartMs > gunMs + lateThresholdMs) {
      anomalies.add('LATE_NO_START');
    }
  }

  if (
    (checkInMs !== undefined && startMs !== undefined && checkInMs > startMs)
    || (checkInMs !== undefined && finishMs !== undefined && checkInMs > finishMs)
    || (startMs !== undefined && finishMs !== undefined && startMs > finishMs)
  ) {
    anomalies.add('OUT_OF_SEQUENCE');
  }

  if (
    input.minExpectedFinishMs !== undefined
    && input.minExpectedFinishMs > 0
    && finishMs !== undefined
  ) {
    const baselineStartMs = startMs ?? gunMs;
    if (baselineStartMs !== undefined && finishMs - baselineStartMs < input.minExpectedFinishMs) {
      anomalies.add('OUT_OF_SEQUENCE');
    }
  }

  let state: RunnerSequenceState = 'REGISTERED';
  if (finishMs !== undefined) {
    state = 'FINISHED';
  } else if (startMs !== undefined || intermediateMs !== undefined) {
    state = 'STARTED';
  } else if (checkInMs !== undefined) {
    state = 'CHECKED_IN';
  }

  return {
    state,
    anomalies: Array.from(anomalies),
    preserveScan: true,
  };
}

export interface SequenceAnomalyMeta {
  code: SequenceAnomalyCode;
  label: string;
  shortLabel: string;
  description: string;
}

export const SEQUENCE_ANOMALY_META: Record<SequenceAnomalyCode, SequenceAnomalyMeta> = {
  MISSING_CHECKIN: {
    code: 'MISSING_CHECKIN',
    label: 'Missing Check-In',
    shortLabel: 'No Check-In',
    description: 'Runner recorded a course or finish scan without a pre-race check-in scan.',
  },
  LATE_NO_START: {
    code: 'LATE_NO_START',
    label: 'Late without Start',
    shortLabel: 'No Start Scan',
    description: 'Runner crossed after the wave late-start window without a start mat scan.',
  },
  OUT_OF_SEQUENCE: {
    code: 'OUT_OF_SEQUENCE',
    label: 'Out of Order',
    shortLabel: 'Out of Order',
    description: 'Check-in, start, or finish scan appeared out of expected race order or ran below minimum finish time.',
  },
};

export function formatSequenceAnomalyLabel(code: SequenceAnomalyCode): string {
  return SEQUENCE_ANOMALY_META[code]?.label ?? code.replace(/_/g, ' ');
}

export function mapSequenceFlagsToAnomalyCodes(
  result: Pick<RunnerResult, 'sequenceFlags' | 'missingStartScan' | 'lateWithoutStartScan' | 'implausibleFinishFlag'>,
): SequenceAnomalyCode[] {
  const codes = new Set<SequenceAnomalyCode>();
  const flags: SequenceFlag[] = result.sequenceFlags || [];
  if (flags.includes('missing_checkin')) codes.add('MISSING_CHECKIN');
  if (flags.includes('late_without_start') || result.lateWithoutStartScan) codes.add('LATE_NO_START');
  if (flags.includes('out_of_order') || flags.includes('missing_start') || result.missingStartScan || result.implausibleFinishFlag) {
    codes.add('OUT_OF_SEQUENCE');
  }
  return Array.from(codes);
}
