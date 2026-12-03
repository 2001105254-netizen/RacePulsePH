export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export type WeekdayCode = (typeof WEEKDAYS)[number];

export const SCHEDULE_TIMEZONES = ['PHT', 'UTC+8', ''] as const;

export type ScheduleTimezone = (typeof SCHEDULE_TIMEZONES)[number];

export const SCHEDULE_TIME_PRESETS: readonly { value: string; label: string }[] = [
  { value: '04:30', label: '4:30 AM' },
  { value: '05:00', label: '5:00 AM' },
  { value: '05:30', label: '5:30 AM' },
  { value: '06:00', label: '6:00 AM' },
  { value: '17:30', label: '5:30 PM' },
  { value: '18:00', label: '6:00 PM' },
  { value: '19:00', label: '7:00 PM' },
] as const;

export const SCHEDULE_DAY_PRESETS: readonly {
  id: string;
  label: string;
  days: readonly WeekdayCode[];
}[] = [
  { id: 'tue-sat', label: 'Tue & Sat', days: ['Tue', 'Sat'] },
  { id: 'weekdays', label: 'Weekdays', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] },
  { id: 'weekends', label: 'Weekends', days: ['Sat', 'Sun'] },
  { id: 'daily', label: 'Daily', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] },
] as const;

export const MAX_WEEKLY_SCHEDULE_SLOTS = 3;
export const MAX_SCHEDULE_SUMMARY_LENGTH = 140;

export interface WeeklyScheduleSlot {
  id: string;
  days: WeekdayCode[];
  time24: string;
}

export interface ParsedWeeklySchedule {
  structured: boolean;
  slots: WeeklyScheduleSlot[];
  timezone: ScheduleTimezone;
  rawFallback: string;
}

const WEEKDAY_ALIASES: Record<string, WeekdayCode> = {
  mon: 'Mon',
  monday: 'Mon',
  tue: 'Tue',
  tues: 'Tue',
  tuesday: 'Tue',
  wed: 'Wed',
  weds: 'Wed',
  wednesday: 'Wed',
  thu: 'Thu',
  thur: 'Thu',
  thurs: 'Thu',
  thursday: 'Thu',
  fri: 'Fri',
  friday: 'Fri',
  sat: 'Sat',
  saturday: 'Sat',
  sun: 'Sun',
  sunday: 'Sun',
};

const VALID_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function createDefaultScheduleSlot(id = 'slot-1'): WeeklyScheduleSlot {
  return {
    id,
    days: ['Tue', 'Sat'],
    time24: '05:30',
  };
}

function normalizeDays(days: readonly WeekdayCode[]): WeekdayCode[] {
  const wanted = new Set(days);
  return WEEKDAYS.filter((day) => wanted.has(day));
}

function formatDaysLabel(days: readonly WeekdayCode[]): string {
  const ordered = normalizeDays(days);
  if (ordered.length === 0) return '';
  if (ordered.length === 7) return 'Daily';
  if (
    ordered.length === 5 &&
    ordered[0] === 'Mon' &&
    ordered[1] === 'Tue' &&
    ordered[2] === 'Wed' &&
    ordered[3] === 'Thu' &&
    ordered[4] === 'Fri'
  ) {
    return 'Weekdays';
  }
  if (ordered.length === 2 && ordered[0] === 'Sat' && ordered[1] === 'Sun') {
    return 'Weekends';
  }
  if (ordered.length === 1) return ordered[0];
  if (ordered.length === 2) return `${ordered[0]} & ${ordered[1]}`;
  return `${ordered.slice(0, -1).join(', ')} & ${ordered[ordered.length - 1]}`;
}

export function formatTime12Hour(time24: string): string {
  const match = VALID_TIME_RE.exec(time24.trim());
  if (!match) return '';
  const hour24 = Number(match[1]);
  const minute = match[2];
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${String(hour12).padStart(2, '0')}:${minute} ${period}`;
}

/**
 * Formats structured weekday/time slots into the persisted <= 140 char summary string.
 */
export function formatWeeklySchedule(
  slots: readonly WeeklyScheduleSlot[],
  timezone: ScheduleTimezone = 'PHT',
): string {
  const parts: string[] = [];
  for (const slot of slots.slice(0, MAX_WEEKLY_SCHEDULE_SLOTS)) {
    const daysLabel = formatDaysLabel(slot.days);
    const timeLabel = formatTime12Hour(slot.time24);
    if (!daysLabel || !timeLabel) continue;
    parts.push(`${daysLabel} ${timeLabel}`);
  }
  if (parts.length === 0) return '';
  const tz = timezone ? ` ${timezone}` : '';
  const combined = `${parts.join(', ')}${tz}`.trim();
  if (combined.length <= MAX_SCHEDULE_SUMMARY_LENGTH) {
    return combined;
  }

  // Fit within backend 140-char limit by dropping trailing extra slots if needed.
  const fitted: string[] = [];
  for (const part of parts) {
    const candidate = `${[...fitted, part].join(', ')}${tz}`.trim();
    if (candidate.length <= MAX_SCHEDULE_SUMMARY_LENGTH) {
      fitted.push(part);
    }
  }
  if (fitted.length > 0) {
    return `${fitted.join(', ')}${tz}`.trim();
  }
  return combined.slice(0, MAX_SCHEDULE_SUMMARY_LENGTH).trim();
}

function parseDayGroupText(rawDays: string): WeekdayCode[] | null {
  const trimmed = rawDays.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'daily' || trimmed === 'everyday') {
    return [...WEEKDAYS];
  }
  if (trimmed === 'weekdays' || trimmed === 'weekday') {
    return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  }
  if (trimmed === 'weekends' || trimmed === 'weekend') {
    return ['Sat', 'Sun'];
  }

  const tokens = rawDays
    .split(/\s*(?:,|&|\/|\band\b)\s*/i)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return null;

  const picked: WeekdayCode[] = [];
  for (const token of tokens) {
    const mapped = WEEKDAY_ALIASES[token];
    if (!mapped) return null;
    picked.push(mapped);
  }
  const normalized = normalizeDays(picked);
  return normalized.length > 0 ? normalized : null;
}

function parseTime12To24(hourStr: string, minuteStr: string, merStr: string): string | null {
  const hour12 = Number(hourStr);
  const minute = Number(minuteStr);
  if (!Number.isInteger(hour12) || hour12 < 1 || hour12 > 12) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  const meridiem = merStr.toUpperCase();
  let hour24 = hour12 % 12;
  if (meridiem === 'PM') hour24 += 12;
  return `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/**
 * Parses a persisted schedule summary into selectable slots, falling back gracefully on freeform strings.
 */
export function parseWeeklySchedule(rawSummary: string): ParsedWeeklySchedule {
  const trimmed = typeof rawSummary === 'string' ? rawSummary.trim() : '';
  if (!trimmed) {
    return {
      structured: true,
      slots: [createDefaultScheduleSlot()],
      timezone: 'PHT',
      rawFallback: '',
    };
  }

  let body = trimmed;
  let timezone: ScheduleTimezone = '';
  const tzMatch = /\s+(PHT|UTC\+8)$/i.exec(body);
  if (tzMatch) {
    timezone = tzMatch[1].toUpperCase() === 'UTC+8' ? 'UTC+8' : 'PHT';
    body = body.slice(0, tzMatch.index).trim();
  }

  const slotPattern = /(.+?)\s+(\d{1,2}):([0-5]\d)\s*(AM|PM)(?:\s*,\s*|$)/gi;
  const parsedSlots: WeeklyScheduleSlot[] = [];
  let cursor = 0;

  while (cursor < body.length) {
    slotPattern.lastIndex = cursor;
    const match = slotPattern.exec(body);
    if (!match || match.index !== cursor) {
      return {
        structured: false,
        slots: [createDefaultScheduleSlot()],
        timezone: timezone || 'PHT',
        rawFallback: trimmed,
      };
    }
    const days = parseDayGroupText(match[1]);
    const time24 = parseTime12To24(match[2], match[3], match[4]);
    if (!days || !time24) {
      return {
        structured: false,
        slots: [createDefaultScheduleSlot()],
        timezone: timezone || 'PHT',
        rawFallback: trimmed,
      };
    }
    parsedSlots.push({
      id: `slot-${parsedSlots.length + 1}`,
      days,
      time24,
    });
    cursor = slotPattern.lastIndex;
    if (parsedSlots.length >= MAX_WEEKLY_SCHEDULE_SLOTS && cursor < body.length) {
      return {
        structured: false,
        slots: [createDefaultScheduleSlot()],
        timezone: timezone || 'PHT',
        rawFallback: trimmed,
      };
    }
  }

  if (parsedSlots.length === 0) {
    return {
      structured: false,
      slots: [createDefaultScheduleSlot()],
      timezone: timezone || 'PHT',
      rawFallback: trimmed,
    };
  }

  return {
    structured: true,
    slots: parsedSlots,
    timezone,
    rawFallback: trimmed,
  };
}
