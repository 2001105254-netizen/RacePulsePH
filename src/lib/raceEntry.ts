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

/**
 * Validates organizer-supplied runner name(s) for Free Slots.
 * Every new Free Slot must have a real runner name rather than a generic placeholder.
 */
export function parseFreeSlotNames(
  rawInput: string,
  expectedCount: number,
): { names: string[]; error?: string } {
  const safeCount = Math.max(1, Math.floor(expectedCount || 1));
  const lines = rawInput
    .split(/\r?\n|,/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (lines.length === 0) {
    return {
      names: [],
      error: safeCount === 1
        ? 'Enter the runner name for this Free Slot.'
        : `Enter ${safeCount} runner names (one per line or comma-separated).`,
    };
  }
  if (lines.length !== safeCount) {
    return {
      names: [],
      error: `Expected ${safeCount} runner name${safeCount === 1 ? '' : 's'}, but got ${lines.length}. Enter one name per slot.`,
    };
  }
  for (const name of lines) {
    if (name.length < 2 || FREE_SLOT_PLACEHOLDER_RE.test(name)) {
      return {
        names: [],
        error: `"${name}" is not a valid runner name. Enter the actual runner name for each Free Slot.`,
      };
    }
  }
  return { names: lines };
}

/**
 * Resolves the visible runner name and whether to stack the `(Free-slot)` badge
 * directly above it. Named free slots always display their actual runner name.
 */
export function formatFreeSlotDisplayName(
  runner?: { fullName?: string; bibNumber?: string; isFreeSlot?: boolean } | null,
  fallbackBib?: string,
): { displayName: string; showFreeSlotLabel: boolean } {
  if (!runner) {
    return {
      displayName: fallbackBib ? `Bib ${fallbackBib}` : 'Unknown runner',
      showFreeSlotLabel: false,
    };
  }
  const bib = runner.bibNumber || fallbackBib || '';
  const displayName = isUnnamedFreeSlot(runner)
    ? `Bib ${bib}`.trim()
    : ((runner.fullName || '').trim() || `Bib ${bib}`.trim());
  return {
    displayName,
    showFreeSlotLabel: Boolean(runner.isFreeSlot),
  };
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
