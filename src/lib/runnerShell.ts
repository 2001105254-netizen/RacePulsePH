import type { PhilippineIslandGroup, RaceRouteCatalogEntry } from './routes/types';
import { isRaceRegistrationOpen } from './raceRegistration';
import type { FriendActivity, FriendProfile, Race, RunnerProfile } from '../types';

export type RunnerTab = 'home' | 'explore' | 'record' | 'inbox' | 'you';
export type ExploreSection = 'races' | 'routes' | 'clubs' | 'rankings';
export type ExploreRacesFilter = 'open' | 'upcoming' | 'completed' | 'all' | 'joined';
export type ExploreIslandGroupFilter = 'all' | PhilippineIslandGroup;
export type YouSection = 'overview' | 'runs' | 'badges' | 'passes' | 'friends' | 'engraving';
export type OnboardingStepId = 'welcome' | 'first_run' | 'explore_community' | 'connect_friend';

export interface FilterExploreRoutesOptions {
  islandGroup?: ExploreIslandGroupFilter;
  searchQuery?: string;
}

export interface ClubRequestMailtoOptions {
  supportEmail?: string;
  runnerDisplayName?: string;
  runnerUsername?: string;
  currentRunClub?: string;
}

export const RUNNER_TAB_ORDER: readonly RunnerTab[] = ['home', 'explore', 'record', 'inbox', 'you'];

export const PERSONAL_CAPABILITY_KEYS = [
  'personal.register',
  'personal.results',
  'personal.bibs',
  'personal.certificates',
  'personal.engraving',
  'personal.friends',
  'personal.record',
  'personal.social',
  'personal.clubs',
  'personal.inbox',
] as const;

export function hasAnyPersonalCapability(can: (action: string) => boolean): boolean {
  return PERSONAL_CAPABILITY_KEYS.some((key) => can(key));
}

const MS_PER_DAY = 86_400_000;
const STRICT_NUMBER_PATTERN = /^[+-]?\d+(?:\.\d+)?$/;

function parseUtcCalendarDateMs(raw: string, allowIsoTimeSuffix = false): number | null {
  const trimmed = raw.trim();
  const pattern = allowIsoTimeSuffix ? /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/ : /^(\d{4})-(\d{2})-(\d{2})$/;
  const match = pattern.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);

  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return utcMs;
}

export function resolveAllowedRunnerTabs(can: (action: string) => boolean): RunnerTab[] {
  const checks: Record<RunnerTab, () => boolean> = {
    home: () => can('personal.register') || can('personal.results'),
    explore: () => can('personal.register') || can('personal.results') || can('personal.clubs'),
    record: () => can('personal.record'),
    inbox: () => can('personal.inbox'),
    you: () =>
      can('personal.results') ||
      can('personal.bibs') ||
      can('personal.certificates') ||
      can('personal.register') ||
      can('personal.friends') ||
      can('personal.engraving'),
  };

  const allowed = RUNNER_TAB_ORDER.filter((tab) => checks[tab]());
  return allowed.length > 0 ? allowed : ['you'];
}

export function resolveDefaultRunnerTab(
  can: (action: string) => boolean,
  hasPaymentParam: boolean,
): RunnerTab {
  const allowed = resolveAllowedRunnerTabs(can);
  if (hasPaymentParam && allowed.includes('explore')) {
    return 'explore';
  }

  const priorityOrder: readonly RunnerTab[] = ['home', 'explore', 'you', 'record', 'inbox'];
  for (const tab of priorityOrder) {
    if (allowed.includes(tab)) {
      return tab;
    }
  }
  return 'you';
}

export function findUpcomingRaceWeekPass(
  runnerProfiles: RunnerProfile[],
  races: Race[],
  todayIso: string,
): { race: Race; profile: RunnerProfile; daysUntil: number } | null {
  const todayMs = parseUtcCalendarDateMs(todayIso, true);
  if (todayMs === null) return null;

  const raceById = new Map<string, Race>();
  for (const race of races) {
    raceById.set(race.id, race);
  }

  let best: { race: Race; profile: RunnerProfile; daysUntil: number } | null = null;
  for (const profile of runnerProfiles) {
    const race = raceById.get(profile.raceId);
    if (!race || race.completedAt) continue;

    const raceMs = parseUtcCalendarDateMs(race.date);
    if (raceMs === null) continue;

    const daysUntil = (raceMs - todayMs) / MS_PER_DAY;
    if (daysUntil < 0 || daysUntil > 7) continue;

    if (!best || daysUntil < best.daysUntil) {
      best = { race, profile, daysUntil };
    }
  }

  return best;
}

export function computeStarterTrailProgress(
  completedSteps: readonly string[] | undefined,
  signals: { hasRuns: boolean; hasJoinedRaceOrClub: boolean; hasFriends: boolean },
): { completed: OnboardingStepId[]; total: 4; percent: number; isComplete: boolean } {
  const persisted = new Set(completedSteps ?? []);
  const completed: OnboardingStepId[] = ['welcome'];

  if (persisted.has('first_run') || signals.hasRuns) {
    completed.push('first_run');
  }
  if (persisted.has('explore_community') || signals.hasJoinedRaceOrClub) {
    completed.push('explore_community');
  }
  if (persisted.has('connect_friend') || signals.hasFriends) {
    completed.push('connect_friend');
  }

  const total = 4 as const;
  return {
    completed,
    total,
    percent: Math.round((completed.length / total) * 100),
    isComplete: completed.length === total,
  };
}

export function validateOptionalBodyMetric(
  raw: string,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (!STRICT_NUMBER_PATTERN.test(trimmed)) {
    return { ok: false, error: `${label} must be a valid number.` };
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `${label} must be a valid number.` };
  }
  if (parsed < min || parsed > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }

  const rounded = Math.round(parsed * 10) / 10;
  if (rounded < min || rounded > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }
  return { ok: true, value: Object.is(rounded, -0) ? 0 : rounded };
}

export function shouldShowOnboardingHint(
  storageKey: string,
  suppressed: boolean,
  dismissedKeys: ReadonlySet<string>,
): boolean {
  if (!storageKey || !storageKey.trim() || suppressed || dismissedKeys.has(storageKey)) {
    return false;
  }
  return true;
}

export function formatNavBadgeCount(count: number | undefined): string | null {
  if (count === undefined || !Number.isFinite(count) || count <= 0) {
    return null;
  }
  const whole = Math.floor(count);
  if (whole <= 0) {
    return null;
  }
  return whole >= 100 ? '99+' : String(whole);
}

export function mapExploreRacesMode(
  filter: ExploreRacesFilter,
): { mode: 'events'; eventsFilter: 'all' | 'registered' } | { mode: 'catalog'; catalogFilter: 'all' | 'upcoming' | 'completed' } {
  switch (filter) {
    case 'open':
      return { mode: 'events', eventsFilter: 'all' };
    case 'joined':
      return { mode: 'events', eventsFilter: 'registered' };
    case 'upcoming':
    case 'completed':
    case 'all':
      return { mode: 'catalog', catalogFilter: filter };
  }
}

export function resolveBackNavigationTarget(state: {
  tab: RunnerTab;
  homeTab: RunnerTab;
  exploreSection: ExploreSection;
  youSection: YouSection;
}): { tab: RunnerTab; exploreSection?: ExploreSection; youSection?: YouSection } | null {
  if (state.tab === 'explore' && state.exploreSection !== 'races') {
    return { tab: 'explore', exploreSection: 'races' };
  }
  if (state.tab === 'you' && state.youSection !== 'overview') {
    return { tab: 'you', youSection: 'overview' };
  }
  if (state.tab !== state.homeTab) {
    return { tab: state.homeTab };
  }
  return null;
}

const VISAYAS_REGION_PATTERN =
  /\b(visayas|cebu|busay|bohol|negros|bacolod|dumaguete|panay|iloilo|guimaras|aklan|boracay|antique|capiz|leyte|tacloban|ormoc|samar|siquijor|biliran)\b/i;

const MINDANAO_REGION_PATTERN =
  /\b(mindanao|bukidnon|kitanglad|impasugong|malaybalay|valencia|davao|cagayan de oro|misamis|iligan|lanao|camiguin|siargao|surigao|agusan|caraga|zamboanga|general santos|gensan|sarangani|cotabato|kidapawan|mt\.?\s*apo|mount apo|butuan|tagum|mati|dipolog|pagadian|tawi|sulu|basilan)\b/i;

const LUZON_REGION_PATTERN =
  /\b(luzon|cordillera|baguio|benguet|ncr|manila|quezon city|makati|bgc|taguig|pasig|marikina|rizal|antipolo|laguna|cavite|tagaytay|batangas|bulacan|pampanga|clark|angeles|subic|zambales|tarlac|pangasinan|ilocos|la union|sagada|mountain province|ifugao|kalinga|apayao|abra|bicol|albay|mayon|camarines|sorsogon|catanduanes|marinduque|masbate|mindoro|palawan|sierra madre|batanes|cagayan|isabela|nueva ecija|nueva vizcaya|quirino|aurora)\b/i;

export function resolveExploreCatalogIslandGroup(
  entry: Pick<RaceRouteCatalogEntry, 'region' | 'mapLayerProvenance'>,
): PhilippineIslandGroup | null {
  const explicitGroup = entry.mapLayerProvenance?.islandGroup;
  if (explicitGroup === 'Luzon' || explicitGroup === 'Visayas' || explicitGroup === 'Mindanao') {
    return explicitGroup;
  }

  const locationText = `${entry.region || ''} ${entry.mapLayerProvenance?.province || ''}`.trim();
  if (!locationText) return null;
  if (VISAYAS_REGION_PATTERN.test(locationText)) return 'Visayas';
  if (MINDANAO_REGION_PATTERN.test(locationText)) return 'Mindanao';
  if (LUZON_REGION_PATTERN.test(locationText)) return 'Luzon';
  return null;
}

export function filterPublishedExploreRoutes(
  entries: readonly RaceRouteCatalogEntry[],
  options: FilterExploreRoutesOptions = {},
): RaceRouteCatalogEntry[] {
  const islandGroup = options.islandGroup ?? 'all';
  const normalizedQuery = (options.searchQuery || '').trim().toLowerCase();
  const tokens = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];

  return entries.filter((entry) => {
    if (entry.status !== 'published') return false;

    const resolvedGroup = resolveExploreCatalogIslandGroup(entry);
    if (islandGroup !== 'all' && resolvedGroup !== islandGroup) {
      return false;
    }

    if (tokens.length > 0) {
      const haystack = [
        entry.raceName,
        entry.distanceLabel,
        entry.region,
        entry.raceDate,
        entry.mapLayerProvenance?.province || '',
        entry.mapLayerProvenance?.islandGroup || '',
        resolvedGroup || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!tokens.every((token) => haystack.includes(token))) {
        return false;
      }
    }

    return true;
  });
}

function sanitizeSingleLineText(raw: string | undefined): string {
  return (raw || '').replace(/[\r\n]+/g, ' ').trim();
}

export function buildClubRequestMailtoHref(options: ClubRequestMailtoOptions = {}): string {
  const cleanedEmail = (options.supportEmail || '').replace(/[\r\n\s?&]+/g, '').trim();
  const email = cleanedEmail && cleanedEmail.includes('@') ? cleanedEmail : 'events@racepulseph.com';

  const currentClub = sanitizeSingleLineText(options.currentRunClub);
  const displayName = sanitizeSingleLineText(options.runnerDisplayName);
  const username = sanitizeSingleLineText(options.runnerUsername).replace(/^@+/, '');

  const runnerLine =
    displayName && username
      ? `${displayName} (@${username})`
      : displayName || (username ? `@${username}` : '[Your name or @username]');

  const subject = currentClub
    ? `Run Club Request on RacePulsePH: ${currentClub}`
    : 'Run Club Request on RacePulsePH';

  const body = [
    'Hello RacePulsePH Admin Team,',
    '',
    'I would like to request an Admin-curated Run Club page on RacePulsePH.',
    '',
    `Club Name: ${currentClub || '[Enter club or team name]'}`,
    'City / Region: [Enter city or province]',
    `Requested By: ${runnerLine}`,
    'Club Description / Meetup Schedule: [Share weekly run schedule or community link]',
  ].join('\n');

  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

const CANONICAL_ONBOARDING_STEPS: readonly OnboardingStepId[] = [
  'welcome',
  'first_run',
  'explore_community',
  'connect_friend',
];
const VALID_ONBOARDING_STEP_SET = new Set<string>(CANONICAL_ONBOARDING_STEPS);

function toNonNegativeWhole(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

export function countInboxUnreadTotal(counts: {
  pendingRequestsCount?: number;
  pendingInvitesCount?: number;
  remindersCount?: number;
}): number {
  return (
    toNonNegativeWhole(counts.pendingRequestsCount) +
    toNonNegativeWhole(counts.pendingInvitesCount) +
    toNonNegativeWhole(counts.remindersCount)
  );
}

export interface HomeFriendFeedItem {
  uid: string;
  displayName: string;
  username?: string;
  photoURL?: string;
  recentRaces: FriendActivity['recentRaces'];
  updatedAt: string;
}

export function buildHomeFriendFeed(
  friends: readonly FriendProfile[],
  activitiesByUid: Readonly<Record<string, FriendActivity | undefined>>,
): HomeFriendFeedItem[] {
  const seenUids = new Set<string>();
  const items: HomeFriendFeedItem[] = [];

  for (const friend of friends) {
    if (!friend.uid || seenUids.has(friend.uid)) continue;
    seenUids.add(friend.uid);

    const activity = activitiesByUid[friend.uid];
    const recentRaces = [...(activity?.recentRaces ?? [])]
      .filter((race) => Boolean(race?.raceId && race?.raceName))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.raceName.localeCompare(b.raceName));

    if (recentRaces.length === 0) continue;

    const displayName = (friend.nickname || friend.displayName || friend.username || 'Runner').trim();
    items.push({
      uid: friend.uid,
      displayName,
      ...(friend.username ? { username: friend.username } : {}),
      ...(friend.photoURL ? { photoURL: friend.photoURL } : {}),
      recentRaces,
      updatedAt: activity?.updatedAt || friend.updatedAt || '',
    });
  }

  return items.sort((a, b) => {
    const updatedCmp = (b.updatedAt || '').localeCompare(a.updatedAt || '');
    if (updatedCmp !== 0) return updatedCmp;
    const latestRaceCmp = (b.recentRaces[0]?.date || '').localeCompare(a.recentRaces[0]?.date || '');
    if (latestRaceCmp !== 0) return latestRaceCmp;
    return a.displayName.localeCompare(b.displayName);
  });
}

export function normalizeOnboardingStepIds(
  steps: readonly string[] | undefined,
  extraSteps: readonly OnboardingStepId[] = [],
): OnboardingStepId[] {
  const present = new Set<OnboardingStepId>();
  for (const step of steps ?? []) {
    if (VALID_ONBOARDING_STEP_SET.has(step)) {
      present.add(step as OnboardingStepId);
    }
  }
  for (const step of extraSteps) {
    if (VALID_ONBOARDING_STEP_SET.has(step)) {
      present.add(step);
    }
  }
  return CANONICAL_ONBOARDING_STEPS.filter((step) => present.has(step));
}

export function sortHomeDiscoverRaces(races: readonly Race[], todayIso: string): Race[] {
  return races
    .filter((race) => !race.completedAt && (isRaceRegistrationOpen(race, todayIso) || race.date >= todayIso))
    .sort((a, b) => {
      const aOpen = isRaceRegistrationOpen(a, todayIso) ? 1 : 0;
      const bOpen = isRaceRegistrationOpen(b, todayIso) ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      const dateCmp = a.date.localeCompare(b.date);
      if (dateCmp !== 0) return dateCmp;
      return a.name.localeCompare(b.name);
    });
}

export type RecordGnssStatusInput = 'idle' | 'locating' | 'active' | 'denied' | 'unavailable' | 'error';

export interface RecordGnssPositionInput {
  quality?: 'high' | 'good' | 'coarse' | 'stale';
  isStale?: boolean;
  accuracyM?: number;
}

export interface RecordGnssBadge {
  label: string;
  tone: 'neutral' | 'amber' | 'emerald' | 'red';
}

export function classifyRecordGnssStatus(
  status: RecordGnssStatusInput,
  position: RecordGnssPositionInput | null,
): RecordGnssBadge {
  if (status === 'idle') return { label: 'Ready', tone: 'neutral' };
  if (status === 'locating') return { label: 'Finding location...', tone: 'amber' };
  if (status === 'denied') return { label: 'Location off', tone: 'red' };
  if (status === 'unavailable') return { label: 'Location unavailable', tone: 'red' };
  if (status === 'error') return { label: 'Signal issue', tone: 'red' };

  if (!position) return { label: 'Finding location...', tone: 'amber' };
  if (position.isStale || position.quality === 'stale' || position.quality === 'coarse') {
    return { label: 'Weak signal', tone: 'amber' };
  }
  if (position.quality === 'high') {
    return { label: 'Strong signal', tone: 'emerald' };
  }
  if (position.quality === 'good') {
    return { label: 'Good signal', tone: 'emerald' };
  }

  const acc = position.accuracyM;
  if (typeof acc === 'number' && Number.isFinite(acc)) {
    if (acc <= 15) return { label: 'Strong signal', tone: 'emerald' };
    if (acc <= 35) return { label: 'Good signal', tone: 'emerald' };
  }
  return { label: 'Weak signal', tone: 'amber' };
}

/**
 * Sorts published race routes with the runner's joined races first, then by date,
 * race name, and distance without mutating the source array.
 */
export function sortRunnerMapCourses(
  routes: readonly RaceRouteCatalogEntry[],
  registeredRaceIds?: ReadonlySet<string>,
): RaceRouteCatalogEntry[] {
  return [...routes].sort((a, b) => {
    const aJoined = registeredRaceIds?.has(a.raceId) ? 0 : 1;
    const bJoined = registeredRaceIds?.has(b.raceId) ? 0 : 1;
    if (aJoined !== bJoined) return aJoined - bJoined;
    const dateDiff = (a.raceDate || '9999').localeCompare(b.raceDate || '9999');
    if (dateDiff !== 0) return dateDiff;
    const nameDiff = (a.raceName || '').localeCompare(b.raceName || '');
    if (nameDiff !== 0) return nameDiff;
    return (a.advertisedKm || 0) - (b.advertisedKm || 0);
  });
}

/** Builds a clean shareable event invite link for a race. */
export function buildRaceInviteUrl(raceId: string, origin?: string): string {
  const trimmedOrigin = (origin || '').trim().replace(/\/+$/, '');
  const cleanOrigin = trimmedOrigin || 'https://racepulseph.web.app';
  return `${cleanOrigin}/?race=${encodeURIComponent(raceId)}`;
}

export function computeRunnerPortfolioCounts(
  runnerProfiles: readonly RunnerProfile[],
  races: readonly Race[],
  todayIso: string,
): { totalPasses: number; upcomingPasses: number; completedPasses: number; openRaces: number } {
  const raceById = new Map(races.map((race) => [race.id, race]));
  let upcomingPasses = 0;

  for (const rp of runnerProfiles) {
    const race = raceById.get(rp.raceId);
    if (!race?.completedAt && (race?.date || '9999') >= todayIso) {
      upcomingPasses += 1;
    }
  }

  let openRaces = 0;
  for (const race of races) {
    if (isRaceRegistrationOpen(race, todayIso)) {
      openRaces += 1;
    }
  }

  const totalPasses = runnerProfiles.length;
  return {
    totalPasses,
    upcomingPasses,
    completedPasses: Math.max(0, totalPasses - upcomingPasses),
    openRaces,
  };
}

export interface FriendDirectoryFingerprintInput {
  uid: string;
  username: string;
  displayName: string;
  nickname?: string;
  photoURL?: string;
  runClub?: string;
  role?: string;
}

/** Deterministic fingerprint of public friend-card identity fields (excludes timestamps). */
export function buildFriendDirectorySyncFingerprint(input: FriendDirectoryFingerprintInput): string {
  return JSON.stringify([
    input.uid.trim(),
    input.username.trim().toLowerCase(),
    input.displayName.trim(),
    (input.nickname || '').trim(),
    (input.photoURL || '').trim(),
    (input.runClub || '').trim(),
    (input.role || '').trim(),
  ]);
}

export interface FriendActivityFingerprintInput {
  uid: string;
  displayName?: string;
  nickname?: string;
  photoURL?: string;
  recentRaces: ReadonlyArray<{
    raceId: string;
    raceName: string;
    date?: string;
    raceDate?: string;
    distance: string;
    bibNumber?: string;
  }>;
}

/** Deterministic fingerprint of semantic recent-race activity (order-invariant, excludes updatedAt). */
export function buildFriendActivitySyncFingerprint(input: FriendActivityFingerprintInput): string {
  const normalizedRaces = input.recentRaces
    .map((entry) => [
      entry.raceId.trim(),
      entry.raceName.trim(),
      (entry.date || entry.raceDate || '').trim(),
      entry.distance.trim(),
      (entry.bibNumber || '').trim(),
    ])
    .sort((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2]) || a[3].localeCompare(b[3]));

  return JSON.stringify({
    uid: input.uid.trim(),
    displayName: (input.displayName || '').trim(),
    nickname: (input.nickname || '').trim(),
    photoURL: (input.photoURL || '').trim(),
    recentRaces: normalizedRaces,
  });
}

