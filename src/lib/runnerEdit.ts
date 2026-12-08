import type { Gender, Race, RaceEntryCategory, RunnerProfile } from '../types.ts';
import { splitLegacyFullName } from './personName.ts';
import { entryCategoryLabels, entryMemberCount, isUnnamedFreeSlot, runnerEntryCategory } from './raceEntry.ts';
import { normalizeImportBib } from './rosterImport.ts';

export interface RunnerEditDraft {
  fullName: string;
  bibNumber: string;
  distance: string;
  entryCategory: RaceEntryCategory;
  gender: Gender;
  age: string;
  shirtSize: string;
  teamName: string;
  teamMembers: string[];
  emergencyContactName: string;
  emergencyContactPhone: string;
}

export interface RunnerBibCounterBump {
  counterId: string;
  sequence: number;
}

export type RunnerEditFieldValue = string | number | boolean | string[];

export interface RunnerEditPersistPayload {
  runner: RunnerProfile;
  setFields: Record<string, RunnerEditFieldValue>;
  clearFields: string[];
  nextBib: string;
  bibChanged: boolean;
  bibCounterBump: RunnerBibCounterBump | null;
  summary: string;
}

export function applyRunnerEditToProfile(
  runner: RunnerProfile,
  setFields: Record<string, RunnerEditFieldValue>,
  clearFields: string[],
): RunnerProfile {
  const updated: Record<string, unknown> = { ...runner, ...setFields };
  for (const key of clearFields) {
    delete updated[key];
  }
  return updated as unknown as RunnerProfile;
}

export type RunnerEditBuildResult =
  | { ok: false; error: string }
  | { ok: true; hasChanges: false }
  | {
      ok: true;
      hasChanges: true;
      setFields: Record<string, RunnerEditFieldValue>;
      clearFields: string[];
      nextBib: string;
      nextFullName: string;
      bibChanged: boolean;
      bibCounterBump: RunnerBibCounterBump | null;
      summary: string;
    };

const BIB_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;
const MAX_GROUP_MEMBERS = 12;
const MIN_GROUP_MEMBERS = 2;

function collapseText(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function arraysEqual(a: string[] | undefined, b: string[]): boolean {
  if (!a || a.length !== b.length) return false;
  return a.every((item, index) => item === b[index]);
}

function buildBibCounterBump(
  race: Race,
  distanceLabel: string,
  entryCategory: RaceEntryCategory,
  bibNumber: string,
): RunnerBibCounterBump | null {
  const distanceKm = race.distances.find((d) => d.label === distanceLabel)?.km;
  if (distanceKm === undefined) return null;
  const suffix =
    entryCategory === 'duo'
      ? 'D'
      : entryCategory === 'trio'
        ? 'T'
        : entryCategory === 'group'
          ? 'G'
          : '';
  const prefix = suffix ? `${distanceKm}-${suffix}` : String(distanceKm);
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^${escapedPrefix}-([0-9]+)$`).exec(bibNumber);
  if (!match) return null;
  const sequence = Number.parseInt(match[1], 10);
  if (!Number.isInteger(sequence) || sequence < 1) return null;
  const counterId = `${race.id}_${distanceLabel}_${entryCategory}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
  return { counterId, sequence };
}

export function resizeTeamMembersForCategory(
  currentMembers: string[],
  nextCategory: RaceEntryCategory,
  fallbackLeaderName = '',
): string[] {
  if (nextCategory === 'solo') return [];
  const targetLength =
    nextCategory === 'group'
      ? Math.max(entryMemberCount.group, currentMembers.length || 0)
      : entryMemberCount[nextCategory];
  const clampedLength = Math.min(MAX_GROUP_MEMBERS, Math.max(MIN_GROUP_MEMBERS, targetLength));
  const next = Array.from({ length: clampedLength }, (_, idx) => {
    const existing = currentMembers[idx];
    if (existing !== undefined) return existing;
    return idx === 0 ? fallbackLeaderName : '';
  });
  return next;
}

export function buildRunnerEditDraft(runner: RunnerProfile, race: Race): RunnerEditDraft {
  const entryCategory = runnerEntryCategory(runner);
  const existingMembers = (runner.teamMembers || []).map((member) => member.trim());
  const teamMembers =
    entryCategory === 'solo'
      ? []
      : resizeTeamMembersForCategory(existingMembers, entryCategory, runner.fullName || '');

  return {
    fullName: runner.fullName || '',
    bibNumber: runner.bibNumber || '',
    distance: runner.distance || race.distances[0]?.label || '',
    entryCategory,
    gender: runner.gender === 'female' ? 'female' : 'male',
    age: runner.ageNotProvided ? '' : String(runner.age ?? ''),
    shirtSize: runner.shirtSize || '',
    teamName: entryCategory === 'solo' ? '' : runner.teamName || runner.fullName || '',
    teamMembers,
    emergencyContactName: runner.emergencyContactName || '',
    emergencyContactPhone: runner.emergencyContactPhone || '',
  };
}

export function getRunnerBibLockReason(
  runner: RunnerProfile,
  runnerProfiles: RunnerProfile[],
  hasTimingReads: boolean,
  canEditBib: boolean,
): string | null {
  if (!canEditBib) {
    return 'You do not have permission to change bib numbers.';
  }
  if (hasTimingReads) {
    return 'Bib numbers are locked once this runner has timing reads.';
  }
  const hasConsecutiveLink =
    Boolean(runner.startsAfterBib) ||
    runnerProfiles.some(
      (candidate) =>
        candidate.uid !== runner.uid &&
        normalizeImportBib(candidate.startsAfterBib || '') === normalizeImportBib(runner.bibNumber),
    );
  if (hasConsecutiveLink) {
    return 'Unlink consecutive entries in the roster before changing this bib number.';
  }
  return null;
}

export function buildRunnerEditUpdate(params: {
  runner: RunnerProfile;
  race: Race;
  runnerProfiles: RunnerProfile[];
  hasTimingReads: boolean;
  canEditProfile: boolean;
  canEditBib: boolean;
  draft: RunnerEditDraft;
}): RunnerEditBuildResult {
  const { runner, race, runnerProfiles, hasTimingReads, canEditProfile, canEditBib, draft } = params;

  const origBib = normalizeImportBib(runner.bibNumber);
  const nextBib = normalizeImportBib(draft.bibNumber);
  const bibChanged = nextBib !== origBib;

  if (bibChanged) {
    const lockReason = getRunnerBibLockReason(runner, runnerProfiles, hasTimingReads, canEditBib);
    if (lockReason) return { ok: false, error: lockReason };
    if (!BIB_PATTERN.test(nextBib)) {
      return {
        ok: false,
        error: 'Use 1-20 letters, numbers, hyphens, or underscores for the bib.',
      };
    }
    const conflict = runnerProfiles.find(
      (candidate) =>
        candidate.uid !== runner.uid && normalizeImportBib(candidate.bibNumber) === nextBib,
    );
    if (conflict) {
      return {
        ok: false,
        error: `Bib #${nextBib} is already assigned to ${conflict.fullName}.`,
      };
    }
  }

  if (!canEditProfile) {
    if (!canEditBib) {
      return { ok: false, error: 'You do not have permission to edit this runner.' };
    }
    if (!bibChanged) {
      return { ok: true, hasChanges: false };
    }
    const currentCategory = runnerEntryCategory(runner);
    return {
      ok: true,
      hasChanges: true,
      setFields: { bibNumber: nextBib },
      clearFields: [],
      nextBib,
      nextFullName: runner.fullName,
      bibChanged: true,
      bibCounterBump: buildBibCounterBump(race, runner.distance, currentCategory, nextBib),
      summary: `Race bib updated to #${nextBib} for ${runner.fullName}.`,
    };
  }

  const nextDistance = draft.distance.trim();
  if (!nextDistance) {
    return { ok: false, error: 'Choose a race distance.' };
  }
  const distanceAllowed =
    race.distances.length === 0 ||
    race.distances.some((d) => d.label === nextDistance) ||
    nextDistance === runner.distance;
  if (!distanceAllowed) {
    return { ok: false, error: 'Choose a valid distance for this race.' };
  }

  const nextCategory = draft.entryCategory;
  if (
    nextCategory !== 'solo' &&
    nextCategory !== 'duo' &&
    nextCategory !== 'trio' &&
    nextCategory !== 'group'
  ) {
    return { ok: false, error: 'Choose a valid entry category.' };
  }

  const nextGender = draft.gender;
  if (nextGender !== 'male' && nextGender !== 'female') {
    return { ok: false, error: 'Choose male or female for gender.' };
  }

  const trimmedAge = draft.age.trim();
  const keepAgeNotProvided = Boolean(runner.ageNotProvided) && trimmedAge === '';
  let nextAge = runner.age;
  if (!keepAgeNotProvided) {
    if (!/^\d{1,3}$/.test(trimmedAge)) {
      return { ok: false, error: 'Enter a valid age from 1 to 120.' };
    }
    const parsedAge = Number.parseInt(trimmedAge, 10);
    if (!Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      return { ok: false, error: 'Enter a valid age from 1 to 120.' };
    }
    nextAge = parsedAge;
  }

  const nextShirtSize = collapseText(draft.shirtSize).toUpperCase();
  if (nextShirtSize.length > 20) {
    return { ok: false, error: 'Shirt size must be 20 characters or fewer.' };
  }

  const nextEmergencyName = collapseText(draft.emergencyContactName).toUpperCase();
  if (nextEmergencyName.length > 100) {
    return { ok: false, error: 'Emergency contact name must be 100 characters or fewer.' };
  }

  const nextEmergencyPhone = collapseText(draft.emergencyContactPhone);
  if (nextEmergencyPhone && (nextEmergencyPhone.length < 4 || nextEmergencyPhone.length > 30)) {
    return { ok: false, error: 'Emergency contact phone must be 4 to 30 characters.' };
  }

  const setFields: Record<string, RunnerEditFieldValue> = {};
  const clearFields = new Set<string>();

  let nextFullName = '';
  if (nextCategory === 'solo') {
    nextFullName = collapseText(draft.fullName).toUpperCase();
    if (!nextFullName || nextFullName.length > 100) {
      return { ok: false, error: 'Enter the runner name (up to 100 characters).' };
    }
    if (runner.isFreeSlot && (nextFullName.length < 2 || isUnnamedFreeSlot({ fullName: nextFullName, isFreeSlot: true }))) {
      return { ok: false, error: 'Enter the actual runner name for this Free-slot entry (placeholders are not allowed).' };
    }
    if (nextFullName !== runner.fullName) {
      setFields.fullName = nextFullName;
      const hadStructuredName = Boolean(
        runner.firstName || runner.middleInitial || runner.lastName,
      );
      if (hadStructuredName) {
        const parts = splitLegacyFullName(nextFullName);
        const canStoreStructured =
          Boolean(parts.firstName) &&
          parts.firstName.length <= 50 &&
          Boolean(parts.lastName) &&
          parts.lastName.length <= 50 &&
          parts.middleInitial.length <= 4;
        if (canStoreStructured) {
          if (parts.firstName !== (runner.firstName || '')) {
            setFields.firstName = parts.firstName;
          }
          if (parts.lastName !== (runner.lastName || '')) {
            setFields.lastName = parts.lastName;
          }
          if (parts.middleInitial) {
            if (parts.middleInitial !== (runner.middleInitial || '')) {
              setFields.middleInitial = parts.middleInitial;
            }
          } else if ('middleInitial' in runner && runner.middleInitial !== undefined) {
            clearFields.add('middleInitial');
          }
        } else {
          if ('firstName' in runner) clearFields.add('firstName');
          if ('middleInitial' in runner) clearFields.add('middleInitial');
          if ('lastName' in runner) clearFields.add('lastName');
        }
      }
    }

    if ('teamName' in runner && runner.teamName !== undefined) {
      clearFields.add('teamName');
    }
    if ('teamMembers' in runner && runner.teamMembers !== undefined) {
      clearFields.add('teamMembers');
    }
  } else {
    const nextTeamName = collapseText(draft.teamName).toUpperCase();
    if (!nextTeamName || nextTeamName.length > 100) {
      return {
        ok: false,
        error: `Enter the team name for this ${entryCategoryLabels[nextCategory]} entry (up to 100 characters).`,
      };
    }
    const targetMembers =
      nextCategory === 'group'
        ? draft.teamMembers
        : draft.teamMembers.slice(0, entryMemberCount[nextCategory]);
    const normalizedMembers = targetMembers.map((member) => collapseText(member).toUpperCase());
    if (
      normalizedMembers.length < MIN_GROUP_MEMBERS ||
      normalizedMembers.length > MAX_GROUP_MEMBERS
    ) {
      return {
        ok: false,
        error: `Team entries require ${MIN_GROUP_MEMBERS} to ${MAX_GROUP_MEMBERS} members.`,
      };
    }
    if (normalizedMembers.some((member) => !member || member.length > 100)) {
      return {
        ok: false,
        error: `Enter all ${normalizedMembers.length} team member names (up to 100 characters each).`,
      };
    }

    nextFullName = nextTeamName;
    if (nextFullName !== runner.fullName) setFields.fullName = nextFullName;
    if (nextTeamName !== (runner.teamName || '')) setFields.teamName = nextTeamName;
    if (!arraysEqual(runner.teamMembers, normalizedMembers)) {
      setFields.teamMembers = normalizedMembers;
    }
    if ('firstName' in runner && runner.firstName !== undefined) clearFields.add('firstName');
    if ('middleInitial' in runner && runner.middleInitial !== undefined) {
      clearFields.add('middleInitial');
    }
    if ('lastName' in runner && runner.lastName !== undefined) clearFields.add('lastName');
  }

  const origCategory = runnerEntryCategory(runner);
  if (nextCategory !== origCategory || (runner.entryCategory === undefined && nextCategory !== 'solo')) {
    setFields.entryCategory = nextCategory;
  }

  if (nextDistance !== runner.distance) setFields.distance = nextDistance;
  if (nextGender !== runner.gender) setFields.gender = nextGender;

  if (!keepAgeNotProvided) {
    if (nextAge !== runner.age) setFields.age = nextAge;
    if ('ageNotProvided' in runner && runner.ageNotProvided !== undefined) {
      clearFields.add('ageNotProvided');
    }
  }

  if (nextShirtSize) {
    if (nextShirtSize !== (runner.shirtSize || '')) setFields.shirtSize = nextShirtSize;
  } else if ('shirtSize' in runner && runner.shirtSize !== undefined) {
    clearFields.add('shirtSize');
  }

  if (nextEmergencyName) {
    if (nextEmergencyName !== (runner.emergencyContactName || '')) {
      setFields.emergencyContactName = nextEmergencyName;
    }
  } else if ('emergencyContactName' in runner && runner.emergencyContactName !== undefined) {
    clearFields.add('emergencyContactName');
  }

  if (nextEmergencyPhone) {
    if (nextEmergencyPhone !== (runner.emergencyContactPhone || '')) {
      setFields.emergencyContactPhone = nextEmergencyPhone;
    }
  } else if ('emergencyContactPhone' in runner && runner.emergencyContactPhone !== undefined) {
    clearFields.add('emergencyContactPhone');
  }

  if (bibChanged) {
    setFields.bibNumber = nextBib;
  }

  const clearList = [...clearFields];
  if (Object.keys(setFields).length === 0 && clearList.length === 0) {
    return { ok: true, hasChanges: false };
  }

  return {
    ok: true,
    hasChanges: true,
    setFields,
    clearFields: clearList,
    nextBib,
    nextFullName,
    bibChanged,
    bibCounterBump: bibChanged
      ? buildBibCounterBump(race, nextDistance, nextCategory, nextBib)
      : null,
    summary: `Saved updates for ${nextFullName} (#${nextBib}).`,
  };
}
