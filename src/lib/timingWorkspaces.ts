import type { Race } from '../types';

export type TimingWorkspaceId = 'pre-race' | 'start-line' | 'live-timing' | 'results';

export type TimingConsoleMode =
  | 'record'
  | 'mobile-checkin'
  | 'assign'
  | 'roster'
  | 'payments'
  | 'rankings'
  | 'rollcall'
  | 'zone-test';

export interface TimingWorkspaceDefinition {
  id: TimingWorkspaceId;
  label: string;
  shortLabel: string;
  defaultMode: TimingConsoleMode;
}

export interface TimingSubTabDefinition {
  key: TimingConsoleMode;
  label: string;
  shortLabel: string;
}

export const TIMING_WORKSPACES: readonly TimingWorkspaceDefinition[] = [
  { id: 'pre-race', label: 'Before Race', shortLabel: 'Pre-Race', defaultMode: 'roster' },
  { id: 'start-line', label: 'Start Line', shortLabel: 'Start', defaultMode: 'rollcall' },
  { id: 'live-timing', label: 'Live Timing', shortLabel: 'Timing', defaultMode: 'record' },
  { id: 'results', label: 'Results & Broadcast', shortLabel: 'Results', defaultMode: 'rankings' },
];

export function getWorkspaceForMode(mode: TimingConsoleMode): TimingWorkspaceId {
  switch (mode) {
    case 'roster':
    case 'assign':
    case 'mobile-checkin':
    case 'payments':
    case 'zone-test':
      return 'pre-race';
    case 'rollcall':
      return 'start-line';
    case 'record':
      return 'live-timing';
    case 'rankings':
      return 'results';
  }
}

export function getSubTabsForWorkspace(
  workspace: TimingWorkspaceId,
  options: { canPayments: boolean; isVirtual?: boolean },
): TimingSubTabDefinition[] {
  if (workspace !== 'pre-race') {
    return [];
  }
  const tabs: TimingSubTabDefinition[] = [
    { key: 'roster', label: 'Roster', shortLabel: 'Roster' },
    options.isVirtual
      ? { key: 'assign', label: 'Kit Claiming', shortLabel: 'Kit Claim' }
      : { key: 'assign', label: 'Assign Chips', shortLabel: 'Chips' },
    { key: 'mobile-checkin', label: 'Check-In Tracker', shortLabel: 'Check-In' },
    ...(!options.isVirtual ? [{ key: 'zone-test' as const, label: 'Test Chip & Audio', shortLabel: 'Test Chip' }] : []),
  ];
  if (options.canPayments) {
    tabs.splice(3, 0, { key: 'payments', label: 'Payments', shortLabel: 'Payments' });
  }
  return tabs;
}

export function resolveRecommendedWorkspace(
  race: Pick<Race, 'completedAt' | 'gunStartTime' | 'waveStartTimes'>,
  readCount: number,
): TimingWorkspaceId {
  if (race.completedAt) return 'results';
  const hasWaveStart = Boolean(
    race.gunStartTime
    || (race.waveStartTimes && Object.values(race.waveStartTimes).some((iso) => typeof iso === 'string' && iso.trim().length > 0)),
  );
  if (hasWaveStart || readCount > 0) return 'live-timing';
  return 'pre-race';
}

export interface BridgeWaveClockEntry {
  wave: string;
  startIso: string;
}

export interface BridgeSummaryPayload {
  raceId: string;
  raceName: string;
  status: 'upcoming' | 'live' | 'completed';
  activeCheckpoint: string;
  operatorLabel: string;
  waveClocks: BridgeWaveClockEntry[];
  counts: {
    registered: number;
    checkedIn: number;
    started: number;
    finished: number;
  };
}

export function buildBridgeSummaryPayload(params: {
  race: Pick<Race, 'id' | 'name' | 'completedAt' | 'gunStartTime' | 'waveStartTimes'>;
  activeCheckpoint: string;
  operatorLabel: string;
  counts: {
    registered: number;
    checkedIn: number;
    started: number;
    finished: number;
  };
}): BridgeSummaryPayload {
  const { race, activeCheckpoint, operatorLabel, counts } = params;
  const waveClocks: BridgeWaveClockEntry[] = [];
  if (race.waveStartTimes && typeof race.waveStartTimes === 'object') {
    for (const [wave, startIso] of Object.entries(race.waveStartTimes)) {
      if (typeof startIso === 'string' && startIso.trim()) {
        waveClocks.push({ wave, startIso: startIso.trim() });
      }
    }
  }
  if (waveClocks.length === 0 && typeof race.gunStartTime === 'string' && race.gunStartTime.trim()) {
    waveClocks.push({ wave: 'Overall', startIso: race.gunStartTime.trim() });
  }
  waveClocks.sort((a, b) => a.startIso.localeCompare(b.startIso) || a.wave.localeCompare(b.wave, undefined, { numeric: true }));

  const status: BridgeSummaryPayload['status'] = race.completedAt
    ? 'completed'
    : (waveClocks.length > 0 || counts.started > 0 || counts.finished > 0)
      ? 'live'
      : 'upcoming';

  return {
    raceId: race.id,
    raceName: race.name,
    status,
    activeCheckpoint: activeCheckpoint || 'Finish Line',
    operatorLabel: operatorLabel || 'Timing Console',
    waveClocks,
    counts: {
      registered: Math.max(0, Math.round(counts.registered)),
      checkedIn: Math.max(0, Math.round(counts.checkedIn)),
      started: Math.max(0, Math.round(counts.started)),
      finished: Math.max(0, Math.round(counts.finished)),
    },
  };
}
