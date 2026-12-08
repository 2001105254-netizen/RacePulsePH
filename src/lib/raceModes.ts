import { Race, RaceEntryCategory, RunnerProfile } from '../types';
import { raceEntryCategories } from './raceEntry';

export interface RaceVisibilityViewer {
  uid?: string | null;
  role?: string | null;
  isSuperAdmin?: boolean;
}

export function isMysteryRace(race: Pick<Race, 'isMysteryRace'> | null | undefined): boolean {
  return race?.isMysteryRace === true;
}

export function isTestRace(race: Pick<Race, 'isTestRace'> | null | undefined): boolean {
  return race?.isTestRace === true;
}

export function canViewTestRace(
  race: Pick<Race, 'isTestRace' | 'createdBy' | 'organizerIds'> | null | undefined,
  viewer?: RaceVisibilityViewer | null,
): boolean {
  if (!race) return false;
  if (!isTestRace(race)) return true;
  if (!viewer) return false;
  if (viewer.isSuperAdmin || viewer.role === 'superadmin') return true;
  const uid = viewer.uid?.trim();
  if (!uid) return false;
  if (race.createdBy === uid) return true;
  return Array.isArray(race.organizerIds) && race.organizerIds.includes(uid);
}

export function filterVisibleRaces<T extends Pick<Race, 'isTestRace' | 'createdBy' | 'organizerIds'>>(
  races: readonly T[],
  viewer?: RaceVisibilityViewer | null,
): T[] {
  return races.filter((race) => canViewTestRace(race, viewer));
}

export function filterPublicRaces<T extends Pick<Race, 'isTestRace'>>(races: readonly T[]): T[] {
  return races.filter((race) => !isTestRace(race));
}

export function testRaceCounterId(
  raceId: string,
  distanceLabel: string,
  entryCategory: RaceEntryCategory,
): string {
  return `${raceId}_${distanceLabel}_${entryCategory}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

export function formatTestRunnerBib(
  km: number | null,
  entryCategory: RaceEntryCategory,
  sequence: number,
): string {
  const basePrefix = km !== null && Number.isFinite(km) && km > 0 ? String(km) : 'CUSTOM';
  const suffix = entryCategory === 'duo' ? 'D' : entryCategory === 'trio' ? 'T' : entryCategory === 'group' ? 'G' : '';
  const prefix = suffix ? `${basePrefix}-${suffix}` : basePrefix;
  return `${prefix}-${String(Math.max(1, Math.floor(sequence))).padStart(3, '0')}`;
}

export function resolveSeededTestRunnerConfig(race: Pick<Race, 'distances' | 'entryCategories'>): {
  distanceLabel: string;
  km: number | null;
  entryCategory: RaceEntryCategory;
} {
  const sortedDistances = [...(race.distances || [])].sort((a, b) => a.km - b.km);
  const firstDistance = sortedDistances[0];
  const categories = raceEntryCategories(race);
  const entryCategory: RaceEntryCategory = categories.includes('solo') ? 'solo' : categories[0];
  return {
    distanceLabel: firstDistance?.label?.trim() || 'Open',
    km: typeof firstDistance?.km === 'number' && Number.isFinite(firstDistance.km) && firstDistance.km > 0 ? firstDistance.km : null,
    entryCategory,
  };
}

export function buildSeededTestRunnerProfile({
  race,
  actorUid,
  actorDisplayName,
  bibNumber,
  createdAt = new Date().toISOString(),
}: {
  race: Pick<Race, 'id' | 'distances' | 'entryCategories'>;
  actorUid: string;
  actorDisplayName?: string | null;
  bibNumber: string;
  createdAt?: string;
}): RunnerProfile {
  const { distanceLabel, entryCategory } = resolveSeededTestRunnerConfig(race);
  const cleanedName = (actorDisplayName || '').trim();
  const baseName = cleanedName ? `${cleanedName} (Test Runner)` : 'Test Runner';
  const fullName = baseName.slice(0, 100);
  const parts = cleanedName.split(/\s+/).filter(Boolean);
  const firstName = (parts[0] || 'Test').slice(0, 50);
  const lastName = (parts.slice(1).join(' ') || 'Runner').slice(0, 50);

  return {
    uid: actorUid,
    raceId: race.id,
    fullName,
    firstName,
    lastName,
    bibNumber,
    distance: distanceLabel,
    entryCategory,
    ...(entryCategory !== 'solo'
      ? {
          teamName: 'Test Team',
          teamMembers: [fullName, 'Test Teammate'],
        }
      : {}),
    gender: 'male',
    age: 25,
    shirtSize: 'M',
    emergencyContactName: 'Test Organizer Contact',
    emergencyContactPhone: '09170000000',
    isTestRunner: true,
    createdAt,
  };
}
