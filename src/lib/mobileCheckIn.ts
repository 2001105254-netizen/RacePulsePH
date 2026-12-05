import { ChipRead, Race, RunnerProfile } from '../types';

export type CheckInStatusFilter = 'all' | 'checked-in' | 'not-checked-in';

export interface DistanceCheckInSummary {
  distance: string;
  total: number;
  checkedIn: number;
  notCheckedIn: number;
  progressPct: number;
}

export interface CheckInRosterEntry {
  runner: RunnerProfile;
  distance: string;
  checkedIn: boolean;
  checkInRead?: ChipRead;
}

export interface DistanceCheckInGroup {
  distance: string;
  total: number;
  checkedIn: number;
  notCheckedIn: number;
  entries: CheckInRosterEntry[];
}

export function normalizeCheckInBib(value: string): string {
  return value.trim().toUpperCase();
}

export function normalizeRunnerDistance(distance?: string): string {
  return (distance || '').trim() || 'Unspecified';
}

function parseReadTimestampMs(timestamp: string): number {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function buildCheckInReadMap(
  chipReads: ChipRead[],
  checkInCheckpointId?: string,
): Map<string, ChipRead> {
  const map = new Map<string, ChipRead>();
  if (!checkInCheckpointId) return map;

  for (const read of chipReads) {
    if (read.checkpointId !== checkInCheckpointId) continue;
    const bibKey = normalizeCheckInBib(read.bibNumber);
    if (!bibKey) continue;

    const existing = map.get(bibKey);
    if (!existing) {
      map.set(bibKey, read);
      continue;
    }

    const nextMs = parseReadTimestampMs(read.timestamp);
    const existingMs = parseReadTimestampMs(existing.timestamp);
    if (Number.isFinite(nextMs) && (!Number.isFinite(existingMs) || nextMs > existingMs)) {
      map.set(bibKey, read);
    }
  }

  return map;
}

export function compareDistanceLabels(
  a: string,
  b: string,
  raceDistances?: Race['distances'],
): number {
  if (raceDistances && raceDistances.length > 0) {
    const ordered = raceDistances
      .map((item, idx) => ({ item, idx }))
      .sort((x, y) => x.item.km - y.item.km || x.idx - y.idx);
    const orderMap = new Map<string, number>();
    ordered.forEach(({ item }, position) => {
      const key = item.label.trim().toLowerCase();
      if (key && !orderMap.has(key)) {
        orderMap.set(key, position);
      }
    });

    const aOrder = orderMap.get(a.trim().toLowerCase());
    const bOrder = orderMap.get(b.trim().toLowerCase());
    if (aOrder !== undefined && bOrder !== undefined) return aOrder - bOrder;
    if (aOrder !== undefined) return -1;
    if (bOrder !== undefined) return 1;
  }

  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function bucketRunnersByDistance(
  runners: RunnerProfile[],
  raceDistances?: Race['distances'],
): Array<{ distance: string; runners: RunnerProfile[] }> {
  const groups = new Map<string, RunnerProfile[]>();
  for (const runner of runners) {
    const distance = normalizeRunnerDistance(runner.distance);
    const list = groups.get(distance);
    if (list) list.push(runner);
    else groups.set(distance, [runner]);
  }

  return Array.from(groups.entries())
    .map(([distance, groupRunners]) => ({ distance, runners: groupRunners }))
    .sort((a, b) => compareDistanceLabels(a.distance, b.distance, raceDistances));
}

export function buildDistanceCheckInSummaries(
  runners: RunnerProfile[],
  checkInReadByBib: Map<string, ChipRead>,
  raceDistances?: Race['distances'],
): DistanceCheckInSummary[] {
  return bucketRunnersByDistance(runners, raceDistances).map(({ distance, runners: groupRunners }) => {
    let checkedIn = 0;
    for (const runner of groupRunners) {
      if (checkInReadByBib.has(normalizeCheckInBib(runner.bibNumber))) {
        checkedIn += 1;
      }
    }
    const total = groupRunners.length;
    const notCheckedIn = Math.max(0, total - checkedIn);
    const progressPct = total > 0 ? Math.round((checkedIn / total) * 100) : 0;
    return { distance, total, checkedIn, notCheckedIn, progressPct };
  });
}

export function buildCheckInRosterGroups(params: {
  runners: RunnerProfile[];
  checkInReadByBib: Map<string, ChipRead>;
  distanceFilter: string;
  statusFilter: CheckInStatusFilter;
  raceDistances?: Race['distances'];
}): DistanceCheckInGroup[] {
  const { runners, checkInReadByBib, distanceFilter, statusFilter, raceDistances } = params;

  return bucketRunnersByDistance(runners, raceDistances)
    .filter((group) => distanceFilter === 'all' || group.distance === distanceFilter)
    .map(({ distance, runners: groupRunners }) => {
      const sortedRunners = [...groupRunners].sort(
        (a, b) =>
          a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true, sensitivity: 'base' })
          || a.uid.localeCompare(b.uid),
      );

      let checkedInCount = 0;
      const allEntries: CheckInRosterEntry[] = sortedRunners.map((runner) => {
        const checkInRead = checkInReadByBib.get(normalizeCheckInBib(runner.bibNumber));
        const checkedIn = Boolean(checkInRead);
        if (checkedIn) checkedInCount += 1;
        return { runner, distance, checkedIn, checkInRead };
      });

      const total = allEntries.length;
      const notCheckedInCount = Math.max(0, total - checkedInCount);
      const entries = allEntries.filter((entry) => {
        if (statusFilter === 'checked-in') return entry.checkedIn;
        if (statusFilter === 'not-checked-in') return !entry.checkedIn;
        return true;
      });

      return {
        distance,
        total,
        checkedIn: checkedInCount,
        notCheckedIn: notCheckedInCount,
        entries,
      };
    })
    .filter((group) => group.entries.length > 0);
}
