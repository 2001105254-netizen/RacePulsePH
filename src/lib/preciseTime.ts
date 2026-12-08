const TIMESTAMP_TICKS_CACHE_LIMIT = 16_384;
const timestampTicksCache = new Map<string, bigint | undefined>();

// Keep the seven fractional digits emitted by .NET. Epoch ticks must never
// pass through Number or Date, which would discard sub-millisecond precision.
export function timestampTicks(timestamp: string): bigint | undefined {
  if (timestampTicksCache.has(timestamp)) {
    return timestampTicksCache.get(timestamp);
  }
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([Zz]|[+-]\d{2}:\d{2})$/.exec(
      timestamp,
    );
  let resolved: bigint | undefined;
  if (match) {
    const tz = match[8];
    const seconds =
      tz === 'Z' || tz === 'z'
        ? Date.UTC(
            Number(match[1]),
            Number(match[2]) - 1,
            Number(match[3]),
            Number(match[4]),
            Number(match[5]),
            Number(match[6]),
          )
        : Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${tz}`);
    if (Number.isFinite(seconds)) {
      const sevenDigits = (match[7] || '').padEnd(7, '0').slice(0, 7);
      resolved = BigInt(seconds) * 10000n + BigInt(sevenDigits);
    }
  }
  if (timestampTicksCache.size >= TIMESTAMP_TICKS_CACHE_LIMIT) {
    timestampTicksCache.clear();
  }
  timestampTicksCache.set(timestamp, resolved);
  return resolved;
}

export function elapsedTicks(start: string | undefined, finish: string): bigint | undefined {
  const a = start ? timestampTicks(start) : undefined;
  const b = timestampTicks(finish);
  if (a === undefined || b === undefined || b < a) return undefined;
  return b - a;
}

export function elapsedSeconds(start: string | undefined, finish: string): number | undefined {
  const ticks = elapsedTicks(start, finish);
  if (ticks === undefined || ticks > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(ticks) / 10000000;
}

export function formatElapsedTicks(totalTicks: bigint): string {
  if (totalTicks < 0n) return '00:00:0000000';
  // Truncate 7-digit 100ns ticks to 5 fractional digits (10us units) using exact integer math.
  const units = totalTicks / 100n;
  const totalSeconds = units / 100000n;
  const hours = totalSeconds / 3600n;
  const minutes = (totalSeconds / 60n) % 60n;
  const secs = totalSeconds % 60n;
  const frac = units % 100000n;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}${String(frac).padStart(5, '0')}`;
}

export function formatElapsed(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '00:00:0000000';
  // Seven digits after the final colon: two seconds plus five fractional
  // digits. Ranking retains all seven fractional source digits.
  const units = Math.floor(Math.round(totalSeconds * 10000000) / 100);
  const seconds = Math.floor(units / 100000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
    + String(units % 100000).padStart(5, '0');
}

/** Normalize both legacy HH:MM:SS.fffffff and current HH:MM:SSfffff values. */
export function formatRaceTime(value: string | undefined | null): string {
  if (!value) return '—';
  const match = /^(\d{2,}):([0-5]\d):([0-5]\d)(?:\.(\d{1,7})|(\d{5}))?$/.exec(value.trim());
  if (!match) return value;
  return `${match[1]}:${match[2]}:${match[3]}${(match[4] || match[5] || '').padEnd(5, '0').slice(0, 5)}`;
}

/** Local wall time; retain source fractional digits rather than Date's 3 digits. */
export function formatClockTime(value: string | number | Date | undefined): string {
  if (value === undefined) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  const fraction = typeof value === 'string'
    ? /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1]
    : undefined;
  const digits = (fraction ?? String(date.getMilliseconds()).padStart(3, '0')).padEnd(5, '0').slice(0, 5);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(part => String(part).padStart(2, '0')).join(':') + digits;
}

export function formatDateTime(value: string | number | Date): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${date.toLocaleDateString()} ${formatClockTime(value)}` : '—';
}

/** Parse HH:MM:SS[fffff | .fffffff] duration strings into total seconds for sorting and medians. */
export function parseRaceDurationSeconds(value: string | undefined | null): number | null {
  if (!value) return null;
  const match = /^(\d{2,}):([0-5]\d):([0-5]\d)(?:\.(\d{1,7})|(\d{5}))?$/.exec(value.trim());
  if (!match) return null;
  const hrs = Number(match[1]);
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  const fracRaw = (match[4] || match[5] || '').padEnd(7, '0').slice(0, 7);
  const frac = fracRaw ? Number(fracRaw) / 10000000 : 0;
  const total = hrs * 3600 + mins * 60 + secs + frac;
  return Number.isFinite(total) && total > 0 ? total : null;
}
