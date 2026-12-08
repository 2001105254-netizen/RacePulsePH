import type { Race } from '../types';

export type CalendarViewMode = 'month' | 'week' | 'agenda';
export type ScheduleBlockKind = 'race-day' | 'checkin-window' | 'wave-start' | 'course-cutoff';

export interface ScheduleBlock {
  id: string;
  raceId: string;
  raceName: string;
  dateKey: string;
  kind: ScheduleBlockKind;
  title: string;
  subtitle?: string;
  timeLabel?: string;
  waveKey?: string;
  cutoffMinutes?: number;
  completed?: boolean;
}

export interface CalendarDayCell {
  dateKey: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  races: Race[];
  blocks: ScheduleBlock[];
}

export interface RaceDayAgendaGroup {
  dateKey: string;
  races: Race[];
  blocks: ScheduleBlock[];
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

function formatShortIsoTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function buildRaceScheduleBlocks(races: readonly Race[]): ScheduleBlock[] {
  const blocks: ScheduleBlock[] = [];
  for (const race of races) {
    const raceDateKey = normalizeRaceDateKey(race.date);
    if (!raceDateKey) continue;
    const completed = Boolean(race.completedAt);

    blocks.push({
      id: `${race.id}:race`,
      raceId: race.id,
      raceName: race.name,
      dateKey: raceDateKey,
      kind: 'race-day',
      title: race.name,
      subtitle: (race.distances || []).map((d) => d.label).join(', ') || 'Race Event',
      completed,
    });

    const checkInCheckpoint = (race.checkpoints || []).find((cp) => cp.type === 'checkin');
    const closeDateKey = normalizeRaceDateKey(race.registrationCloseDate);
    if (checkInCheckpoint || closeDateKey) {
      const checkInDate = closeDateKey && closeDateKey !== raceDateKey ? closeDateKey : raceDateKey;
      blocks.push({
        id: `${race.id}:checkin`,
        raceId: race.id,
        raceName: race.name,
        dateKey: checkInDate,
        kind: 'checkin-window',
        title: checkInCheckpoint ? `${race.name}: ${checkInCheckpoint.label}` : `${race.name}: Kit Check-In`,
        subtitle: closeDateKey && closeDateKey !== raceDateKey ? 'Kit Claim & Reg Close' : 'Pre-Start Kit Check-In',
        completed,
      });
    }

    const waveEntries = Object.entries(race.waveStartTimes || {}).filter(([, iso]) => typeof iso === 'string' && iso.trim());
    const addedWaveKeys = new Set<string>();
    for (const [waveKey, startIso] of waveEntries) {
      addedWaveKeys.add(waveKey.toUpperCase());
      const waveDateKey = normalizeRaceDateKey(startIso) || raceDateKey;
      blocks.push({
        id: `${race.id}:wave:${waveKey}`,
        raceId: race.id,
        raceName: race.name,
        dateKey: waveDateKey,
        kind: 'wave-start',
        title: `${waveKey} Gun Start`,
        subtitle: race.name,
        timeLabel: formatShortIsoTime(startIso),
        waveKey,
        completed,
      });
    }

    for (const dist of race.distances || []) {
      const waveKey = `${dist.label} Solo`;
      if (!addedWaveKeys.has(waveKey.toUpperCase()) && !addedWaveKeys.has(dist.label.toUpperCase())) {
        blocks.push({
          id: `${race.id}:wave:${waveKey}`,
          raceId: race.id,
          raceName: race.name,
          dateKey: raceDateKey,
          kind: 'wave-start',
          title: `${dist.label} Wave Start`,
          subtitle: race.name,
          timeLabel: 'Standby',
          waveKey,
          completed,
        });
      }
      if (dist.cutoffMinutes && Number.isFinite(dist.cutoffMinutes) && dist.cutoffMinutes > 0) {
        blocks.push({
          id: `${race.id}:cutoff:${dist.label}`,
          raceId: race.id,
          raceName: race.name,
          dateKey: raceDateKey,
          kind: 'course-cutoff',
          title: `${dist.label} Course Cutoff`,
          subtitle: `${dist.cutoffMinutes} min limit`,
          cutoffMinutes: dist.cutoffMinutes,
          completed,
        });
      }
    }
  }

  const kindOrder: Record<ScheduleBlockKind, number> = {
    'race-day': 0,
    'checkin-window': 1,
    'wave-start': 2,
    'course-cutoff': 3,
  };
  return blocks.sort((a, b) => (
    a.dateKey.localeCompare(b.dateKey)
    || a.raceName.localeCompare(b.raceName)
    || kindOrder[a.kind] - kindOrder[b.kind]
    || a.title.localeCompare(b.title, undefined, { numeric: true })
  ));
}

function groupByDate(races: readonly Race[], blocks: readonly ScheduleBlock[]): {
  racesByDate: Map<string, Race[]>;
  blocksByDate: Map<string, ScheduleBlock[]>;
} {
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

  const blocksByDate = new Map<string, ScheduleBlock[]>();
  for (const block of blocks) {
    const list = blocksByDate.get(block.dateKey) ?? [];
    list.push(block);
    blocksByDate.set(block.dateKey, list);
  }
  return { racesByDate, blocksByDate };
}

/**
 * Builds a deterministic 42-day (6x7, Sun-Sat) calendar grid for a given year
 * and 0-indexed month, mapping every race and schedule block onto its YYYY-MM-DD cell.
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

  const allBlocks = buildRaceScheduleBlocks(races);
  const { racesByDate, blocksByDate } = groupByDate(races, allBlocks);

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
      blocks: blocksByDate.get(dateKey) ?? [],
    });
  }

  return cells;
}

export function buildCalendarWeekDays(
  anchorDateKey: string,
  races: readonly Race[],
  todayIso?: string,
): CalendarDayCell[] {
  const todayKey = todayIso ? normalizeRaceDateKey(todayIso) : (() => {
    const now = new Date();
    return formatIsoDateKey(now.getFullYear(), now.getMonth(), now.getDate());
  })();
  const normAnchor = normalizeRaceDateKey(anchorDateKey) || todayKey;
  const [y, m, d] = normAnchor.split('-').map(Number);
  const anchorDate = Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)
    ? new Date(y, m - 1, d)
    : new Date();
  const weekStart = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate() - anchorDate.getDay());

  const allBlocks = buildRaceScheduleBlocks(races);
  const { racesByDate, blocksByDate } = groupByDate(races, allBlocks);

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < 7; i += 1) {
    const dt = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    const dateKey = formatIsoDateKey(dt.getFullYear(), dt.getMonth(), dt.getDate());
    cells.push({
      dateKey,
      dayNumber: dt.getDate(),
      inCurrentMonth: dt.getMonth() === anchorDate.getMonth() && dt.getFullYear() === anchorDate.getFullYear(),
      isToday: dateKey === todayKey,
      races: racesByDate.get(dateKey) ?? [],
      blocks: blocksByDate.get(dateKey) ?? [],
    });
  }
  return cells;
}

export function buildRaceDayAgendaGroups(
  races: readonly Race[],
  fromDateKey?: string,
): RaceDayAgendaGroup[] {
  const allBlocks = buildRaceScheduleBlocks(races);
  const { racesByDate, blocksByDate } = groupByDate(races, allBlocks);
  const allKeys = new Set<string>([...racesByDate.keys(), ...blocksByDate.keys()]);
  const sortedKeys = [...allKeys].sort((a, b) => a.localeCompare(b));
  const filteredKeys = fromDateKey
    ? sortedKeys.filter((k) => k >= fromDateKey)
    : sortedKeys;
  const targetKeys = filteredKeys.length > 0 ? filteredKeys : sortedKeys;
  return targetKeys.map((dateKey) => ({
    dateKey,
    races: racesByDate.get(dateKey) ?? [],
    blocks: blocksByDate.get(dateKey) ?? [],
  }));
}

export function getMonthLabel(year: number, monthIndex0: number): string {
  const dt = new Date(year, monthIndex0, 1);
  return dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}
