import { Race, RaceEntryCategory, RunnerProfile } from '../types';

export const entryCategoryLabels: Record<RaceEntryCategory, string> = {
  solo: 'Solo',
  duo: 'Duo',
  trio: 'Trio',
  group: 'Group',
};

export const entryMemberCount: Record<RaceEntryCategory, number> = {
  solo: 1,
  duo: 2,
  trio: 3,
  // A Group entry is a four-person shared-bib team. It stays separate from
  // Trio in bib allocation and rankings so teams are compared fairly.
  group: 4,
};

export function raceEntryCategories(race: Pick<Race, 'entryCategories'>): RaceEntryCategory[] {
  const configured = race.entryCategories?.filter((category): category is RaceEntryCategory => category === 'solo' || category === 'duo' || category === 'trio' || category === 'group') || [];
  return configured.length > 0 ? configured : ['solo'];
}

export function runnerEntryCategory(runner?: Pick<RunnerProfile, 'entryCategory'>): RaceEntryCategory {
  return runner?.entryCategory || 'solo';
}

const FREE_SLOT_PLACEHOLDER_RE =
  /^(?:FREE\s+(?:(?:SOLO|DUO|TRIO|GROUP)\s+)?SLOTS?(?:\s+[-#]?\s*\S+)?|BIB\s+#?\S+)$/i;

/** True when a Free Slot still has its placeholder name rather than an organizer-entered runner name. */
export function isUnnamedFreeSlot(
  runner?: { fullName?: string; isFreeSlot?: boolean } | null,
): boolean {
  if (!runner?.isFreeSlot) return false;
  const trimmed = (runner.fullName || '').trim();
  return !trimmed || FREE_SLOT_PLACEHOLDER_RE.test(trimmed);
}

export function runnerDivisionLabel(runner?: Pick<RunnerProfile, 'distance' | 'entryCategory' | 'isFreeSlot'>): string {
  if (!runner) return 'Unknown';
  return `${runner.distance} ${entryCategoryLabels[runnerEntryCategory(runner)]}`;
}

// A Free Slot starts with its matching Solo/Duo/Trio/Group wave and ranks in
// that same division alongside registered runners.
export function runnerWaveLabel(runner?: Pick<RunnerProfile, 'distance' | 'entryCategory'>): string {
  if (!runner) return 'Unknown';
  return `${runner.distance} ${entryCategoryLabels[runnerEntryCategory(runner)]}`;
}
