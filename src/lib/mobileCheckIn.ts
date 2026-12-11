import { ChipRead, Race, RunnerProfile } from '../types';
import {
  isValidMiddleInitialInput,
  normalizeMiddleInitial,
  normalizeNamePart,
  splitLegacyFullName,
} from './personName';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerEntryCategory } from './raceEntry';

export type CheckInStatusFilter =
  | 'all'
  | 'checked-in'
  | 'not-checked-in'
  | 'kit-claimed'
  | 'kit-unclaimed';

export type CheckInKitMode = 'combined' | 'separate';

export const DEFAULT_CHECKIN_KIT_MODE: CheckInKitMode = 'combined';

export interface CheckInKitStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function checkInKitModeStorageKey(raceId: string): string {
  return `racepulse_checkin_kit_mode_v1:${raceId}`;
}

export function readCheckInKitMode(
  raceId: string,
  storage: CheckInKitStorageAdapter | null = typeof localStorage !== 'undefined' ? localStorage : null,
): CheckInKitMode {
  if (!raceId || !storage) return DEFAULT_CHECKIN_KIT_MODE;
  try {
    const raw = storage.getItem(checkInKitModeStorageKey(raceId));
    return raw === 'separate' || raw === 'combined' ? raw : DEFAULT_CHECKIN_KIT_MODE;
  } catch {
    return DEFAULT_CHECKIN_KIT_MODE;
  }
}

export function writeCheckInKitMode(
  raceId: string,
  mode: CheckInKitMode,
  storage: CheckInKitStorageAdapter | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  if (!raceId || !storage) return;
  try {
    storage.setItem(checkInKitModeStorageKey(raceId), mode);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function isRunnerKitClaimed(
  runner: Pick<RunnerProfile, 'kitClaimedAt' | 'kitClaimed'>,
): boolean {
  return Boolean((runner.kitClaimedAt || '').trim() || runner.kitClaimed);
}

export function shouldClaimKitWithCheckIn(params: {
  mode: CheckInKitMode;
  canManageKits: boolean;
  runner: Pick<RunnerProfile, 'kitClaimedAt' | 'kitClaimed'>;
}): boolean {
  return params.mode === 'combined' && params.canManageKits && !isRunnerKitClaimed(params.runner);
}

export function countKitClaimed(
  runners: RunnerProfile[],
  distanceFilter?: string,
): { claimed: number; unclaimed: number; total: number } {
  const normalizedFilter = distanceFilter && distanceFilter !== 'all' ? distanceFilter.trim().toLowerCase() : null;
  let claimed = 0;
  let total = 0;
  for (const runner of runners) {
    if (normalizedFilter && normalizeRunnerDistance(runner.distance).toLowerCase() !== normalizedFilter) {
      continue;
    }
    total += 1;
    if (isRunnerKitClaimed(runner)) {
      claimed += 1;
    }
  }
  return {
    claimed,
    unclaimed: Math.max(0, total - claimed),
    total,
  };
}

export interface RunnerDetailNameParts {
  lastName: string;
  firstName: string;
  middleName: string;
  formatted: string;
  isUnnamed: boolean;
}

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

export interface DistanceSummaryOptions {
  includeEmptyConfiguredDistances?: boolean;
}

export function normalizeCheckInBib(value: string): string {
  return value.trim().toUpperCase();
}

export function normalizeRunnerDistance(distance?: string): string {
  return (distance || '').trim() || 'Unspecified';
}

function normalizeMiddleNameValue(value?: string): string {
  const cleaned = normalizeNamePart(value || '');
  if (!cleaned) return '';
  return isValidMiddleInitialInput(cleaned) ? normalizeMiddleInitial(cleaned) : cleaned;
}

export function resolveRunnerDetailNameParts(
  runner: Pick<RunnerProfile, 'fullName' | 'firstName' | 'middleInitial' | 'lastName' | 'isFreeSlot' | 'bibNumber'> & {
    middleName?: string;
  },
): RunnerDetailNameParts {
  if (isUnnamedFreeSlot(runner)) {
    return {
      lastName: '',
      firstName: '',
      middleName: '',
      formatted: `Free Slot #${runner.bibNumber}`,
      isUnnamed: true,
    };
  }

  const explicitFirst = normalizeNamePart(runner.firstName || '');
  const explicitLast = normalizeNamePart(runner.lastName || '');
  const explicitMiddle = normalizeMiddleNameValue(runner.middleName || runner.middleInitial || '');

  let lastName = explicitLast;
  let firstName = explicitFirst;
  let middleName = explicitMiddle;

  if (!explicitFirst && !explicitLast) {
    const rawFull = normalizeNamePart(runner.fullName || '');
    if (rawFull.includes(',')) {
      const commaParts = rawFull
        .split(',')
        .map((part) => normalizeNamePart(part))
        .filter(Boolean);
      lastName = commaParts[0] || '';
      if (commaParts.length >= 3) {
        firstName = commaParts[1] || '';
        middleName = normalizeMiddleNameValue(commaParts.slice(2).join(' '));
      } else if (commaParts.length === 2) {
        const rightTokens = commaParts[1].split(' ');
        const trailing = rightTokens[rightTokens.length - 1] || '';
        if (
          rightTokens.length >= 2 &&
          ((isValidMiddleInitialInput(trailing) && trailing.endsWith('.')) || /^\p{L}$/u.test(trailing))
        ) {
          firstName = rightTokens.slice(0, -1).join(' ');
          middleName = normalizeMiddleNameValue(trailing);
        } else {
          firstName = commaParts[1];
          middleName = explicitMiddle;
        }
      }
    } else {
      const parsed = splitLegacyFullName(rawFull, {
        firstName: runner.firstName,
        middleInitial: runner.middleName || runner.middleInitial,
        lastName: runner.lastName,
      });
      lastName = parsed.lastName;
      firstName = parsed.firstName;
      middleName = normalizeMiddleNameValue(parsed.middleInitial);
    }
  }

  const formatted = [lastName, firstName, middleName].filter(Boolean).join(', ') || normalizeNamePart(runner.fullName || '');
  return {
    lastName,
    firstName,
    middleName,
    formatted,
    isUnnamed: false,
  };
}

function normalizeSearchToken(value: string): string {
  return value.trim().replace(/^#/, '').toUpperCase();
}

function runnerMatchesCheckInSearch(runner: RunnerProfile, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  if (normalizeCheckInBib(runner.bibNumber).includes(normalizedQuery)) return true;
  if (runner.chipId && normalizeCheckInBib(runner.chipId).includes(normalizedQuery)) return true;
  if (isUnnamedFreeSlot(runner)) return false;
  const haystacks = [
    runner.fullName || '',
    runner.teamName || '',
    ...(runner.teamMembers || []),
  ];
  return haystacks.some((part) => part.toUpperCase().includes(normalizedQuery));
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
  options?: DistanceSummaryOptions,
): Array<{ distance: string; runners: RunnerProfile[] }> {
  const groups = new Map<string, RunnerProfile[]>();
  const canonicalByLower = new Map<string, string>();

  if (options?.includeEmptyConfiguredDistances && raceDistances) {
    for (const item of raceDistances) {
      const label = item.label.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      if (!canonicalByLower.has(key)) {
        canonicalByLower.set(key, label);
        groups.set(label, []);
      }
    }
  }

  for (const runner of runners) {
    const rawDistance = normalizeRunnerDistance(runner.distance);
    const canonical = canonicalByLower.get(rawDistance.toLowerCase()) || rawDistance;
    const list = groups.get(canonical);
    if (list) list.push(runner);
    else groups.set(canonical, [runner]);
  }

  return Array.from(groups.entries())
    .map(([distance, groupRunners]) => ({ distance, runners: groupRunners }))
    .sort((a, b) => compareDistanceLabels(a.distance, b.distance, raceDistances));
}

export function buildDistanceCheckInSummaries(
  runners: RunnerProfile[],
  checkInReadByBib: Map<string, ChipRead>,
  raceDistances?: Race['distances'],
  options?: DistanceSummaryOptions,
): DistanceCheckInSummary[] {
  return bucketRunnersByDistance(runners, raceDistances, options).map(({ distance, runners: groupRunners }) => {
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
  searchQuery?: string;
  raceDistances?: Race['distances'];
}): DistanceCheckInGroup[] {
  const { runners, checkInReadByBib, distanceFilter, statusFilter, searchQuery, raceDistances } = params;
  const normalizedQuery = normalizeSearchToken(searchQuery || '');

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
        if (statusFilter === 'checked-in' && !entry.checkedIn) return false;
        if (statusFilter === 'not-checked-in' && entry.checkedIn) return false;
        if (statusFilter === 'kit-claimed' && !isRunnerKitClaimed(entry.runner)) return false;
        if (statusFilter === 'kit-unclaimed' && isRunnerKitClaimed(entry.runner)) return false;
        if (normalizedQuery && !runnerMatchesCheckInSearch(entry.runner, normalizedQuery)) return false;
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

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const trimmedStart = raw.replace(/^[\t\r\n ]+/, '');
  const neutralized = /^[=+\-@]/.test(trimmedStart) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildCheckInCsv(params: {
  runners: RunnerProfile[];
  checkInReadByBib: Map<string, ChipRead>;
  distanceFilter: string;
  statusFilter: CheckInStatusFilter;
  searchQuery?: string;
  raceDistances?: Race['distances'];
}): string {
  const groups = buildCheckInRosterGroups(params);
  const header = [
    'Distance',
    'Status',
    'Check-In Time',
    'Bib',
    'Runner',
    'Entry Category',
    'RFID Chip',
    'Kit Claimed',
  ];
  const rows: string[] = [header.map(escapeCsvCell).join(',')];

  for (const group of groups) {
    for (const entry of group.entries) {
      const { runner, checkedIn, checkInRead } = entry;
      const entryCat = runnerEntryCategory(runner);
      const runnerLabel = isUnnamedFreeSlot(runner)
        ? `Free Slot #${runner.bibNumber}`
        : runner.fullName;
      rows.push(
        [
          group.distance,
          checkedIn ? 'Checked In' : 'Not Checked In',
          checkInRead?.timestamp || '',
          runner.bibNumber,
          runnerLabel,
          isUnnamedFreeSlot(runner) ? 'Free Slot' : entryCategoryLabels[entryCat] || entryCat,
          runner.chipId || '',
          isRunnerKitClaimed(runner) ? 'Yes' : 'No',
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }
  }

  return `${rows.join('\n')}\n`;
}

export function downloadCheckInCsv(
  raceName: string,
  params: Parameters<typeof buildCheckInCsv>[0],
): boolean {
  const csv = buildCheckInCsv(params);
  const lineCount = csv.trim().split('\n').length;
  if (lineCount <= 1) return false;
  const slug = raceName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'race';
  const scopeSlug = params.distanceFilter === 'all' ? 'all-distances' : params.distanceFilter.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slug}-checkin-${scopeSlug}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return true;
}
