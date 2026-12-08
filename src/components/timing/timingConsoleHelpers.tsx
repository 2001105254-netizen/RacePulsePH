import { useEffect, useMemo, useState } from 'react';
import { Timer } from 'lucide-react';
import { buildChipReadId } from '../../lib/chipReadId';
import { formatPenaltyBadgeLabel } from '../../lib/penalties';
import { formatClockTime, formatElapsed } from '../../lib/preciseTime';
import { isUnnamedFreeSlot } from '../../lib/raceEntry';
import { ChipRead, RunnerProfile, RunnerResult } from '../../types';

export interface DequeuedFinisherRecord {
  bibNumber: string;
  runnerName: string;
  division: string;
  finishTime?: string;
  reads: ChipRead[];
  dequeuedAt: string;
}

export function safeControlReadId(
  prefix: string,
  raceId: string,
  bibNumber: string,
  uniqueSuffix = String(Date.now()),
): string {
  return buildChipReadId({
    raceId,
    bibNumber,
    checkpointId: prefix,
    uniqueSuffix,
  });
}

export function nextControlTimestamp(reads: ChipRead[]): string {
  const maxExisting = reads.reduce((max, read) => {
    const parsed = Date.parse(read.timestamp);
    return Number.isNaN(parsed) ? max : Math.max(max, parsed);
  }, 0);
  return new Date(Math.max(Date.now(), maxExisting + 1)).toISOString();
}

export function finisherAnomalyLabels(result: RunnerResult): string[] {
  const labels: string[] = [];
  if (result.penaltySeconds && result.penaltySeconds > 0) {
    const base = `${formatPenaltyBadgeLabel(result.penaltySeconds)} penalty`;
    labels.push(result.missingGearNote ? `${base}: ${result.missingGearNote}` : base);
  }
  if (result.cutoffExceeded) {
    labels.push(result.cutoffExceededByPenalty ? 'Over cut-off (+30m gear)' : 'Over cut-off');
  }
  if (result.lateWithoutStartScan || result.sequenceFlags?.includes('late_without_start')) {
    labels.push('Late scan without start');
  } else if (result.missingStartScan || result.sequenceFlags?.includes('missing_start')) {
    labels.push('No start scan (gun fallback)');
  }
  if (result.sequenceFlags?.includes('missing_checkin')) {
    labels.push('Missing check-in scan');
  }
  if (result.sequenceFlags?.includes('out_of_order')) {
    labels.push('Out-of-order scan sequence');
  }
  if (result.missingIntermediateLabels?.length) {
    labels.push(`Missed: ${result.missingIntermediateLabels.join(', ')}`);
  }
  if (result.implausibleFinishFlag) labels.push('Verify split (implausible pace)');
  if (result.finishReviewRequired) labels.push('Provisional (close finish)');
  return labels;
}

export const DQ_PRESET_REASONS = [
  'Incomplete duo or team at finish',
  'Missed checkpoint or course cut',
  'Accidental or false finish scan',
  'Started in wrong wave',
  'Bib swap or unofficial runner',
];

// Ticks at the configured cadence while visible and enabled - backs gun clocks
// without waking completed-race headers or hidden tabs.
export function useNow(intervalMs = 100, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setNow(Date.now());
    };
    const id = setInterval(tick, intervalMs);
    const onVisibility = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        setNow(Date.now());
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      clearInterval(id);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [intervalMs, enabled]);
  return now;
}

// Live JS timers only have millisecond accuracy, so preciseTime helpers pad two
// trailing "00" sub-ms digits; strip those two padding digits on live clocks only.
export function trimLiveSubMs(formatted: string): string {
  return /:\d{7}$/.test(formatted) ? formatted.slice(0, -2) : formatted;
}

export function formatClockElapsed(totalMs: number): string {
  return trimLiveSubMs(formatElapsed(Math.max(0, totalMs) / 1000));
}

// datetime-local inputs use the operator's local clock while Firestore stores
// timestamps in UTC.  Keep that conversion in one place so a corrected gun
// time produces the same result on the timing laptop and public leaderboard.
export function toLocalDateTimeInputValue(isoTimestamp: string | undefined, fallbackRaceDate?: string): string {
  const candidate = isoTimestamp
    ? new Date(isoTimestamp)
    : new Date(`${fallbackRaceDate || new Date().toISOString().slice(0, 10)}T06:00:00`);
  if (Number.isNaN(candidate.getTime())) return '';
  const local = new Date(candidate.getTime() - candidate.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 23);
}

// RFID readers commonly send an EPC as keyboard text. Normalising both the
// scanner value and saved IDs keeps matching reliable when a reader switches
// between lowercase and uppercase hexadecimal output.
export function normalizeScanValue(value: string): string {
  return value.trim().toUpperCase();
}

export function runnerTimingName(
  runner: Pick<RunnerProfile, 'fullName' | 'bibNumber' | 'isFreeSlot'> | undefined,
  fallbackBib?: string,
): string {
  if (!runner) return `Bib ${fallbackBib || ''}`.trim();
  return isUnnamedFreeSlot(runner) ? `Bib ${runner.bibNumber}` : runner.fullName;
}

export type ScanFeedback = { type: 'success' | 'error' | 'warning'; text: string };

export interface RfidBridgeEvent {
  bridgeEventId?: string;
  serverSeq?: number;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;

  id: string;
  epc: string;
  antenna: number;
  timestamp: string;
  receivedAt: string;
}

let sharedScanAudioContext: AudioContext | null = null;
let lastScanAudioAtMs = 0;

// The race-day desk needs a hands-free confirmation. This uses browser-native
// haptics when available and a shared AudioContext tone, throttled during bursts.
export function announceSuccessfulScan(): void {
  if (typeof window === 'undefined') return;
  try {
    if ('vibrate' in navigator) navigator.vibrate?.([35, 30, 65]);
    const nowMs = Date.now();
    if (nowMs - lastScanAudioAtMs < 120) return;
    lastScanAudioAtMs = nowMs;
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) return;
    if (!sharedScanAudioContext || sharedScanAudioContext.state === 'closed') {
      sharedScanAudioContext = new AudioContextClass();
    }
    const audio = sharedScanAudioContext;
    if (audio.state === 'suspended') {
      void audio.resume().catch(() => undefined);
    }
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(880, audio.currentTime);
    tone.frequency.setValueAtTime(1175, audio.currentTime + 0.07);
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, audio.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.16);
    tone.connect(gain);
    gain.connect(audio.destination);
    tone.onended = () => {
      try {
        tone.disconnect();
        gain.disconnect();
      } catch {
        // Ignore already-disconnected audio nodes.
      }
    };
    tone.start();
    tone.stop(audio.currentTime + 0.17);
  } catch {
    // Sound/haptics are a convenience; recording must still work on browsers
    // that block audio before an explicit user gesture.
  }
}

export interface LiveClockProps {
  gunStartTime?: string;
  size?: 'compact' | 'large' | 'header';
}

// Gun-time clock: counts up from the moment the race-in-charge fires the
// official start (race.gunStartTime), independent of any individual chip read.
export function LiveClock({ gunStartTime, size = 'compact' }: LiveClockProps) {
  const now = useNow(100);
  const gunStartMs = useMemo(() => (gunStartTime ? Date.parse(gunStartTime) : Number.NaN), [gunStartTime]);
  const hasGunStart = Number.isFinite(gunStartMs);
  const wallClock = hasGunStart ? '' : trimLiveSubMs(formatClockTime(now));

  if (size === 'large') {
    return (
      <div className="text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--text-secondary)]">
          {hasGunStart ? 'Gun Time' : 'Current Time'}
        </p>
        <p className="font-mono font-semibold text-[clamp(1.25rem,5vw,3.5rem)] text-[var(--text-primary)] tabular-nums">
          {hasGunStart ? formatClockElapsed(now - gunStartMs) : wallClock}
        </p>
      </div>
    );
  }

  if (size === 'header') {
    return (
      <div className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 min-h-11 shrink-0">
        <Timer className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
        <span className="text-xs font-semibold uppercase tracking-wider text-white/75">
          {hasGunStart ? 'Gun' : 'Clock'}
        </span>
        <span className="font-mono font-semibold text-sm sm:text-base text-white tabular-nums">
          {hasGunStart ? formatClockElapsed(now - gunStartMs) : wallClock}
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 shrink-0">
      <Timer className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
      {hasGunStart ? (
        <span className="font-mono font-semibold text-sm text-[var(--text-primary)] tabular-nums">
          {formatClockElapsed(now - gunStartMs)}
        </span>
      ) : (
        <span className="font-mono font-semibold text-sm text-[var(--text-secondary)] tabular-nums">
          {wallClock}
        </span>
      )}
    </div>
  );
}
