export interface CalendarDateParts {
  year: number;
  month0: number;
  day: number;
}

export interface CalendarDateTimeParts extends CalendarDateParts {
  hour: number;
  minute: number;
  second: number;
}

export interface DatePickerDayCell {
  dateKey: string;
  year: number;
  month0: number;
  day: number;
  inCurrentMonth: boolean;
}

export const MONTH_NAMES_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export const WEEKDAY_NAMES_SHORT = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function pad4(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(4, '0');
}

export function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

export function formatIsoDate(year: number, month0: number, day: number): string {
  return `${pad4(year)}-${pad2(month0 + 1)}-${pad2(day)}`;
}

export function parseIsoDate(value: string | null | undefined): CalendarDateParts | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month1 = Number(match[2]);
  const day = Number(match[3]);
  if (month1 < 1 || month1 > 12) return null;
  const month0 = month1 - 1;
  const maxDay = daysInMonth(year, month0);
  if (day < 1 || day > maxDay) return null;
  return { year, month0, day };
}

export function parseIsoDateTime(value: string | null | undefined): CalendarDateTimeParts | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match) {
    const dateOnly = parseIsoDate(trimmed);
    if (!dateOnly) return null;
    return { ...dateOnly, hour: 0, minute: 0, second: 0 };
  }
  const dateParts = parseIsoDate(`${match[1]}-${match[2]}-${match[3]}`);
  if (!dateParts) return null;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return { ...dateParts, hour, minute, second };
}

export function formatIsoDateTime(parts: CalendarDateTimeParts, includeSeconds = false): string {
  const datePart = formatIsoDate(parts.year, parts.month0, parts.day);
  const timePart = includeSeconds
    ? `${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`
    : `${pad2(parts.hour)}:${pad2(parts.minute)}`;
  return `${datePart}T${timePart}`;
}

export function formatDisplayDate(
  value: string | null | undefined,
  mode: 'date' | 'datetime' = 'date',
  includeSeconds = false,
): string {
  if (!value) return '';
  if (mode === 'datetime') {
    const dt = parseIsoDateTime(value);
    if (!dt) return value;
    const dateLabel = `${MONTH_NAMES_SHORT[dt.month0]} ${dt.day}, ${dt.year}`;
    const timeLabel = includeSeconds
      ? `${pad2(dt.hour)}:${pad2(dt.minute)}:${pad2(dt.second)}`
      : `${pad2(dt.hour)}:${pad2(dt.minute)}`;
    return `${dateLabel} · ${timeLabel}`;
  }
  const parsed = parseIsoDate(value);
  if (!parsed) return value;
  return `${MONTH_NAMES_SHORT[parsed.month0]} ${parsed.day}, ${parsed.year}`;
}

export function getLocalTodayIsoDate(now = new Date()): string {
  return formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
}

export function getLocalNowIsoDateTime(includeSeconds = false, now = new Date()): string {
  return formatIsoDateTime(
    {
      year: now.getFullYear(),
      month0: now.getMonth(),
      day: now.getDate(),
      hour: now.getHours(),
      minute: now.getMinutes(),
      second: now.getSeconds(),
    },
    includeSeconds,
  );
}

export function addMonths(year: number, month0: number, deltaMonths: number): { year: number; month0: number } {
  const total = year * 12 + month0 + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth0 = ((total % 12) + 12) % 12;
  return { year: nextYear, month0: nextMonth0 };
}

export function addDaysToIsoDate(dateKey: string, deltaDays: number): string {
  const parsed = parseIsoDate(dateKey);
  if (!parsed) return dateKey;
  const utc = new Date(Date.UTC(parsed.year, parsed.month0, parsed.day + deltaDays));
  return formatIsoDate(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
}

export function isDateOutOfRange(dateKey: string, min?: string, max?: string): boolean {
  const minKey = min ? min.trim().slice(0, 10) : '';
  const maxKey = max ? max.trim().slice(0, 10) : '';
  if (minKey && /^\d{4}-\d{2}-\d{2}$/.test(minKey) && dateKey < minKey) return true;
  if (maxKey && /^\d{4}-\d{2}-\d{2}$/.test(maxKey) && dateKey > maxKey) return true;
  return false;
}

/**
 * Builds a fixed 42-cell (6x7 Sun-Sat) calendar matrix for the given month so
 * popover dimensions stay stable while navigating between months.
 */
export function buildMonthMatrix(year: number, month0: number): DatePickerDayCell[] {
  const firstWeekday = new Date(Date.UTC(year, month0, 1)).getUTCDay();
  const totalDays = daysInMonth(year, month0);
  const prev = addMonths(year, month0, -1);
  const prevDays = daysInMonth(prev.year, prev.month0);
  const next = addMonths(year, month0, 1);

  const cells: DatePickerDayCell[] = [];
  for (let i = firstWeekday - 1; i >= 0; i -= 1) {
    const day = prevDays - i;
    cells.push({
      dateKey: formatIsoDate(prev.year, prev.month0, day),
      year: prev.year,
      month0: prev.month0,
      day,
      inCurrentMonth: false,
    });
  }
  for (let day = 1; day <= totalDays; day += 1) {
    cells.push({
      dateKey: formatIsoDate(year, month0, day),
      year,
      month0,
      day,
      inCurrentMonth: true,
    });
  }
  let nextDay = 1;
  while (cells.length < 42) {
    cells.push({
      dateKey: formatIsoDate(next.year, next.month0, nextDay),
      year: next.year,
      month0: next.month0,
      day: nextDay,
      inCurrentMonth: false,
    });
    nextDay += 1;
  }
  return cells;
}
