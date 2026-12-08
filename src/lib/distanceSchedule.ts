import type { RaceDistance } from '../types';

const CLOCK_HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidClockTimeHm(value?: string | null): boolean {
  if (typeof value !== 'string') return false;
  return CLOCK_HM_RE.test(value.trim());
}

export function parseClockTimeMinutes(value?: string | null): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = CLOCK_HM_RE.exec(value.trim());
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function formatDistanceClockTime(hm?: string | null): string {
  const totalMinutes = parseClockTimeMinutes(hm);
  if (totalMinutes === undefined) return '';
  const hour24 = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  const meridiem = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${meridiem}`;
}

export function isOvernightDistanceWindow(startTime?: string | null, finishTime?: string | null): boolean {
  const startMin = parseClockTimeMinutes(startTime);
  const finishMin = parseClockTimeMinutes(finishTime);
  if (startMin === undefined || finishMin === undefined) return false;
  return finishMin <= startMin;
}

export function computeCutoffMinutesFromTimes(
  startTime?: string | null,
  finishTime?: string | null,
): number | undefined {
  const startMin = parseClockTimeMinutes(startTime);
  const finishMin = parseClockTimeMinutes(finishTime);
  if (startMin === undefined || finishMin === undefined) return undefined;
  return finishMin > startMin ? finishMin - startMin : (1440 - startMin) + finishMin;
}

export function formatDurationHoursMinutes(totalMinutes: number): string {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return '';
  const safe = Math.round(totalMinutes);
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins}m`;
}

export function buildScheduledIsoFromRaceDate(
  raceDate?: string | null,
  hm?: string | null,
): string | undefined {
  if (typeof raceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raceDate.trim())) return undefined;
  if (!isValidClockTimeHm(hm)) return undefined;
  const parsed = new Date(`${raceDate.trim()}T${hm!.trim()}:00`);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function formatDistanceScheduleSummary(
  distance: Pick<RaceDistance, 'startTime' | 'finishTime'>,
): string | undefined {
  const startLabel = formatDistanceClockTime(distance.startTime);
  const finishLabel = formatDistanceClockTime(distance.finishTime);
  if (startLabel && finishLabel) {
    return `${startLabel} - ${finishLabel}`;
  }
  if (startLabel) return `Start ${startLabel}`;
  if (finishLabel) return `Finish ${finishLabel}`;
  return undefined;
}
