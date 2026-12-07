import type { Race } from '../types';

export interface CalendarDayCell {
  dateKey: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  races: Race[];
}

export function formatIsoDateKey(year: number, monthIndex0: number, day: number): string {
  const y = String(year).padStart(4, '0');
  const m = String(monthIndex0 + 1).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function normalizeRaceDateKey(rawDate: string | undefined): string {
  if (!rawDate) return '';
  const trimmed = rawDate.trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (match) return match[1];
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return '';
  const dt = new Date(parsed);
  return formatIsoDateKey(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

/**
 * Builds a deterministic 42-day (6x7, Sun-Sat) calendar grid for a given year
 * and 0-indexed month, mapping every race onto its YYYY-MM-DD schedule cell.
 */
export function buildCalendarMonthGrid(
  year: number,
  monthIndex0: number,
  races: readonly Race[],
  todayIso?: string,
): CalendarDayCell[] {
  const todayKey = todayIso ? normalizeRaceDateKey(todayIso) : (() => {
    const now = new Date();
    return formatIsoDateKey(now.getFullYear(), now.getMonth(), now.getDate());
  })();

  const racesByDate = new Map<string, Race[]>();
  for (const race of races) {
    const key = normalizeRaceDateKey(race.date);
    if (!key) continue;
    const list = racesByDate.get(key) ?? [];
    list.push(race);
    racesByDate.set(key, list);
  }
  for (const list of racesByDate.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }

  const firstOfMonth = new Date(year, monthIndex0, 1);
  const startWeekday = firstOfMonth.getDay(); // 0 = Sunday
  const gridStart = new Date(year, monthIndex0, 1 - startWeekday);

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const dt = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const cellYear = dt.getFullYear();
    const cellMonth = dt.getMonth();
    const cellDay = dt.getDate();
    const dateKey = formatIsoDateKey(cellYear, cellMonth, cellDay);
    cells.push({
      dateKey,
      dayNumber: cellDay,
      inCurrentMonth: cellYear === year && cellMonth === monthIndex0,
      isToday: dateKey === todayKey,
      races: racesByDate.get(dateKey) ?? [],
    });
  }

  return cells;
}

export function getMonthLabel(year: number, monthIndex0: number): string {
  const dt = new Date(year, monthIndex0, 1);
  return dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}
