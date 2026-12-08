export const DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES = 30;
export const MIN_MANDATORY_GEAR_PENALTY_MINUTES = 1;
export const MAX_MANDATORY_GEAR_PENALTY_MINUTES = 1440;
export const MANDATORY_GEAR_PENALTY_PRESET_MINUTES = [15, 30, 45, 60] as const;

export const MANDATORY_GEAR_PENALTY_SECONDS = DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES * 60;
export const MANDATORY_GEAR_PENALTY_LABEL = 'Without Mandatory Gear';
export const MANDATORY_GEAR_CHECKPOINT_ID = '__penalty_gear__';
export const MANDATORY_GEAR_CLEAR_CHECKPOINT_ID = '__penalty_gear_clear__';
export const MANDATORY_GEAR_CLOCK_SOURCE_PREFIX = 'gear-penalty:';

export function normalizePenaltyMinutes(minutes?: number | null): number {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    return DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES;
  }
  return Math.min(MAX_MANDATORY_GEAR_PENALTY_MINUTES, Math.max(MIN_MANDATORY_GEAR_PENALTY_MINUTES, Math.round(minutes)));
}

export function penaltyMinutesToSeconds(minutes?: number | null): number {
  return normalizePenaltyMinutes(minutes) * 60;
}

export function penaltySecondsToMinutes(seconds?: number | null): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES;
  }
  return normalizePenaltyMinutes(Math.round(seconds / 60));
}

export const MISSING_GEAR_PRESET_ITEMS = [
  'Headlamp',
  'Hydration',
  'Whistle',
  'First-Aid Kit',
  'Emergency Blanket',
  'Rain Jacket',
] as const;

export function sanitizeMissingGearNote(value?: string | null): string | undefined {
  if (!value) return undefined;
  const cleaned = value
    .replaceAll('\u2014', '-')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || undefined;
}

export function formatPenaltyDuration(penaltySeconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(penaltySeconds) ? penaltySeconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `+${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatPenaltyBadgeLabel(penaltySeconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(penaltySeconds) ? penaltySeconds : 0));
  if (safe === 0) return '';
  if (safe % 60 === 0) {
    return `+${Math.round(safe / 60)}m Gear`;
  }
  return `${formatPenaltyDuration(safe)} Gear`;
}

export function formatPenaltyNoticeLabel(
  penaltySeconds: number,
  penaltyLabel = MANDATORY_GEAR_PENALTY_LABEL,
): string {
  const safe = Math.max(0, Math.round(Number.isFinite(penaltySeconds) ? penaltySeconds : 0));
  const mins = Math.round(safe / 60);
  const normalizedLabel = (penaltyLabel || MANDATORY_GEAR_PENALTY_LABEL)
    .replaceAll('\u2014', '-')
    .trim()
    .toUpperCase();
  return `+${mins} MIN PENALTY: ${normalizedLabel}`;
}

export function formatCertificateClockDuration(value?: string | null): string {
  if (!value) return '--';
  const match = /^(\d{2,}):([0-5]\d):([0-5]\d)(?:\.\d{1,7}|\d{5})?$/.exec(value.trim());
  if (!match) return value.replaceAll('\u2014', '--').trim() || '--';
  return `${match[1]}:${match[2]}:${match[3]}`;
}

export function parsePenaltySecondsFromClockSource(clockSource?: string): number {
  if (!clockSource) return MANDATORY_GEAR_PENALTY_SECONDS;
  if (clockSource.startsWith(MANDATORY_GEAR_CLOCK_SOURCE_PREFIX)) {
    const parsed = Number(clockSource.slice(MANDATORY_GEAR_CLOCK_SOURCE_PREFIX.length));
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 86400) {
      return Math.round(parsed);
    }
  }
  return MANDATORY_GEAR_PENALTY_SECONDS;
}

export function buildResultVerificationUrl(
  raceId: string,
  bibNumber: string,
  origin?: string,
): string {
  const rawOrigin =
    origin?.trim() ||
    (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://racepulseph.web.app');
  const cleanOrigin = rawOrigin.replace(/\/+$/, '');
  const params = new URLSearchParams({
    race: raceId,
    bib: bibNumber,
    verify: 'result',
  });
  return `${cleanOrigin}/?${params.toString()}`;
}
