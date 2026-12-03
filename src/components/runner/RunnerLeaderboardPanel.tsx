import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  Award,
  EyeOff,
  Flame,
  Gauge,
  Medal,
  Mountain,
  Play,
  RefreshCw,
  Route,
  SlidersHorizontal,
  Trophy,
  Users,
} from 'lucide-react';
import type { AthleteProgression } from '../../lib/badges/types';
import {
  type FastestKmCategory,
  type LeaderboardAgeGroupFilter,
  type LeaderboardBoardMode,
  type LeaderboardDivisionFilter,
  type LeaderboardEntry,
  type LeaderboardProfileAgeGroup,
  type LeaderboardProfileDivision,
  type LeaderboardQueryResponse,
  type LeaderboardScope,
  type LeaderboardTimeframe,
  queryLeaderboard,
  saveLeaderboardPreferences,
} from '../../lib/community/leaderboardClient';
import type { UserProfile } from '../../types';
import ClubVerifiedBadge from '../clubs/ClubVerifiedBadge';
import { Select, type SelectOption } from '../ui/Select';
import { useFeedback } from '../ui/FeedbackProvider';
import PublicRunnerProfileDialog from './PublicRunnerProfileDialog';
import { RunnerQueueSkeleton } from './RunnerMobilePrimitives';

export interface RunnerLeaderboardPanelProps {
  uid: string;
  profile: UserProfile;
  athleteProgression?: AthleteProgression;
  onOpenRecord?: () => void;
  onStartDm?: (targetUid: string) => void;
}

const FASTEST_CATEGORY_OPTIONS: readonly { key: FastestKmCategory; label: string; hint: string }[] = [
  { key: '1k', label: '1K Split', hint: 'Fastest verified 1 km split' },
  { key: '3k', label: '3K', hint: '3 km+ verified pace' },
  { key: '5k', label: '5K', hint: '5 km+ verified pace' },
  { key: '10k', label: '10K', hint: '10 km+ verified pace' },
  { key: '15k', label: '15K', hint: '15 km+ verified pace' },
  { key: '16k', label: '16K', hint: '16 km+ verified pace' },
  { key: '21k', label: '21K', hint: 'Half marathon+ pace' },
  { key: '32k', label: '32K', hint: '32 km+ verified pace' },
  { key: '42k', label: '42K', hint: 'Full marathon+ pace' },
  { key: '50k', label: '50K', hint: '50 km ultra verified pace' },
  { key: '100k', label: '100K', hint: '100 km ultra verified pace' },
];

const SCOPE_OPTIONS: SelectOption[] = [
  { value: 'all_ph', label: 'All Philippines' },
  { value: 'Luzon', label: 'Luzon' },
  { value: 'Visayas', label: 'Visayas' },
  { value: 'Mindanao', label: 'Mindanao' },
  { value: 'friends', label: 'My Friends' },
  { value: 'club', label: 'My Club' },
];

const DIVISION_FILTER_OPTIONS: readonly { key: LeaderboardDivisionFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'male', label: 'Men' },
  { key: 'female', label: 'Women' },
];

const PROFILE_DIVISION_OPTIONS: readonly { key: LeaderboardProfileDivision; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'male', label: 'Men' },
  { key: 'female', label: 'Women' },
];

const AGE_GROUP_FILTER_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'All Ages' },
  { value: 'u18', label: 'Under 18' },
  { value: '18-29', label: '18-29' },
  { value: '30-39', label: '30-39' },
  { value: '40-49', label: '40-49' },
  { value: '50-59', label: '50-59' },
  { value: '60-69', label: '60-69' },
  { value: '70+', label: '70+' },
];

const PROFILE_AGE_GROUP_OPTIONS: SelectOption[] = [
  { value: 'unspecified', label: 'Not set' },
  { value: 'u18', label: 'Under 18' },
  { value: '18-29', label: '18-29' },
  { value: '30-39', label: '30-39' },
  { value: '40-49', label: '40-49' },
  { value: '50-59', label: '50-59' },
  { value: '60-69', label: '60-69' },
  { value: '70+', label: '70+' },
];

const AGE_GROUP_LABELS: Record<LeaderboardProfileAgeGroup, string> = {
  unspecified: '',
  u18: 'U18',
  '18-29': '18-29',
  '30-39': '30-39',
  '40-49': '40-49',
  '50-59': '50-59',
  '60-69': '60-69',
  '70+': '70+',
};

function podiumAccentClass(rank: number): string {
  if (rank === 1) {
    return 'border-amber-400/70 bg-amber-50/70 dark:border-amber-400/50 dark:bg-amber-950/30';
  }
  if (rank === 2) {
    return 'border-zinc-400/70 bg-zinc-50/80 dark:border-zinc-500/60 dark:bg-zinc-900/60';
  }
  return 'border-orange-400/70 bg-orange-50/70 dark:border-orange-500/40 dark:bg-orange-950/25';
}

function rankPillClass(rank: number): string {
  if (rank === 1) return 'bg-amber-500 text-zinc-950';
  if (rank === 2) return 'bg-zinc-300 text-zinc-900 dark:bg-zinc-600 dark:text-white';
  return 'bg-orange-600 text-white';
}

export default function RunnerLeaderboardPanel({
  uid,
  profile,
  athleteProgression,
  onOpenRecord,
  onStartDm,
}: RunnerLeaderboardPanelProps) {
  const { notify } = useFeedback();
  const baseId = useId();

  const [board, setBoard] = useState<LeaderboardBoardMode>('fastest_km');
  const [category, setCategory] = useState<FastestKmCategory>('5k');
  const [timeframe, setTimeframe] = useState<LeaderboardTimeframe>('all_time');
  const [scope, setScope] = useState<LeaderboardScope>('all_ph');
  const [division, setDivision] = useState<LeaderboardDivisionFilter>('all');
  const [ageGroup, setAgeGroup] = useState<LeaderboardAgeGroupFilter>('all');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<LeaderboardQueryResponse | null>(null);

  const [prefsOpen, setPrefsOpen] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [optInDraft, setOptInDraft] = useState(true);
  const [divDraft, setDivDraft] = useState<LeaderboardProfileDivision>('open');
  const [ageDraft, setAgeDraft] = useState<LeaderboardProfileAgeGroup>('unspecified');
  const [selectedEntry, setSelectedEntry] = useState<LeaderboardEntry | null>(null);

  const loadBoard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await queryLeaderboard(
        {
          board,
          ...(board === 'fastest_km' ? { category } : {}),
          timeframe,
          scope,
          ...(scope === 'club' && profile.primaryClubId ? { clubId: profile.primaryClubId } : {}),
          division,
          ageGroup,
          limit: 50,
        },
        uid,
        athleteProgression,
      );
      setData(res);
      setOptInDraft(res.myStanding.optIn);
      setDivDraft(res.myStanding.division);
      setAgeDraft(res.myStanding.ageGroup ?? 'unspecified');
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to load rankings right now.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [
    board,
    category,
    timeframe,
    scope,
    profile.primaryClubId,
    division,
    ageGroup,
    uid,
    athleteProgression,
  ]);

  useEffect(() => {
    void loadBoard();
  }, [loadBoard]);

  const handleSavePrefs = async (
    nextOptIn: boolean,
    nextDiv: LeaderboardProfileDivision,
    nextAge: LeaderboardProfileAgeGroup = ageDraft,
  ) => {
    if (savingPrefs) return;
    setSavingPrefs(true);
    try {
      const res = await saveLeaderboardPreferences(
        { leaderboardOptIn: nextOptIn, division: nextDiv, ageGroup: nextAge },
        uid,
      );
      setOptInDraft(res.leaderboardOptIn);
      setDivDraft(res.division);
      setAgeDraft(res.ageGroup ?? 'unspecified');
      notify({
        tone: 'success',
        title: 'Ranking settings saved',
        message: res.leaderboardOptIn
          ? 'Your public runs appear on RacePulsePH rankings.'
          : 'You are hidden from public leaderboards.',
      });
      await loadBoard();
    } catch (err) {
      notify({
        tone: 'error',
        title: 'Could not update settings',
        message: err instanceof Error && err.message ? err.message : 'Try again in a moment.',
      });
    } finally {
      setSavingPrefs(false);
    }
  };

  const entries = data?.entries ?? [];
  const topThree = useMemo(() => entries.slice(0, 3), [entries]);
  const restEntries = useMemo(() => entries.slice(3), [entries]);
  const activeCategoryMeta = useMemo(
    () => FASTEST_CATEGORY_OPTIONS.find((c) => c.key === category) ?? FASTEST_CATEGORY_OPTIONS[1],
    [category],
  );
  const myStanding = data?.myStanding ?? null;

  const renderEntryPinnedPills = (entry: LeaderboardEntry) => {
    if (!entry.pinnedBadges || entry.pinnedBadges.length === 0) return null;
    return (
      <span className="inline-flex items-center gap-1 flex-wrap">
        {entry.pinnedBadges.slice(0, 2).map((b) => (
          <span
            key={b.badgeId}
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[10px] font-semibold text-[var(--text-secondary)]"
          >
            <Award className="w-2.5 h-2.5 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
            <span className="truncate max-w-20">{b.name}</span>
          </span>
        ))}
      </span>
    );
  };

  return (
    <div className="space-y-4 pb-20 sm:pb-6">
      <section
        aria-labelledby={`${baseId}-heading`}
        className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2
              id={`${baseId}-heading`}
              className="font-display font-semibold text-base sm:text-lg text-[var(--text-primary)] leading-tight"
            >
              Rankings
            </h2>
            <p className="text-xs font-normal text-[var(--text-secondary)] mt-0.5">
              {board === 'fastest_km'
                ? `${activeCategoryMeta.hint} across verified public runs.`
                : board === 'total_distance'
                  ? 'Total verified public running kilometers logged.'
                  : board === 'total_elevation'
                    ? 'Total verified elevation gain across hills and trails.'
                    : 'Highest level and XP progression across RacePulsePH.'}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadBoard()}
              disabled={loading}
              aria-label="Refresh rankings"
              className="min-h-11 min-w-11 px-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] inline-flex items-center justify-center cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'motion-safe:animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              aria-expanded={prefsOpen}
              onClick={() => setPrefsOpen((v) => !v)}
              className={`min-h-11 px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                prefsOpen
                  ? 'border-red-600 bg-red-600/10 text-red-700 dark:text-red-300'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Privacy</span>
            </button>
          </div>
        </div>

        {/* Mode Segmented Toggle */}
        <div
          role="tablist"
          aria-label="Ranking board type"
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={board === 'fastest_km'}
            onClick={() => setBoard('fastest_km')}
            className={`min-h-11 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
              board === 'fastest_km'
                ? 'bg-red-700 text-white shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Gauge className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Fastest KM</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={board === 'total_distance'}
            onClick={() => setBoard('total_distance')}
            className={`min-h-11 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
              board === 'total_distance'
                ? 'bg-red-700 text-white shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Route className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Distance</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={board === 'total_elevation'}
            onClick={() => setBoard('total_elevation')}
            className={`min-h-11 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
              board === 'total_elevation'
                ? 'bg-red-700 text-white shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Mountain className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Elevation</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={board === 'overall_level'}
            onClick={() => setBoard('overall_level')}
            className={`min-h-11 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
              board === 'overall_level'
                ? 'bg-red-700 text-white shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Trophy className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Overall Level</span>
          </button>
        </div>

        {/* Fastest KM Distance Category Pills */}
        {board === 'fastest_km' && (
          <div
            role="tablist"
            aria-label="Fastest KM distance category"
            className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap pb-0.5 [scrollbar-width:none]"
          >
            {FASTEST_CATEGORY_OPTIONS.map((cat) => {
              const active = category === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(cat.key)}
                  className={`min-h-11 px-3.5 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                    active
                      ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-white dark:text-zinc-950 dark:border-white'
                      : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Filter Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1.35fr)] gap-2">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]">
            {(['all_time', 'month'] as const).map((tf) => {
              const active = timeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTimeframe(tf)}
                  className={`min-h-11 px-2 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {tf === 'month' ? 'This Month' : 'All-Time'}
                </button>
              );
            })}
          </div>

          <Select
            aria-label="Leaderboard region or social scope"
            value={scope}
            onChange={(val) => setScope(val as LeaderboardScope)}
            options={SCOPE_OPTIONS}
          />

          <Select
            aria-label="Leaderboard age group filter"
            value={ageGroup}
            onChange={(val) => setAgeGroup(val as LeaderboardAgeGroupFilter)}
            options={AGE_GROUP_FILTER_OPTIONS}
          />

          <div
            role="group"
            aria-label="Division filter"
            className="grid grid-cols-4 gap-1 p-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]"
          >
            {DIVISION_FILTER_OPTIONS.map((opt) => {
              const active = division === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setDivision(opt.key)}
                  className={`min-h-11 px-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Inline Privacy, Division & Age Group Preferences Drawer */}
        {prefsOpen && (
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  Show me on public leaderboards
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Only verified public runs qualify for pace, distance, and elevation boards.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={optInDraft}
                disabled={savingPrefs}
                onClick={() => void handleSavePrefs(!optInDraft, divDraft, ageDraft)}
                className={`min-h-11 px-3.5 rounded-full text-xs font-semibold cursor-pointer border transition-colors ${
                  optInDraft
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-[var(--surface-card)] text-[var(--text-secondary)] border-[var(--border-default)]'
                }`}
              >
                {optInDraft ? 'Visible' : 'Hidden'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  My Division
                </span>
                <div className="flex items-center gap-1.5">
                  {PROFILE_DIVISION_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={savingPrefs}
                      aria-pressed={divDraft === opt.key}
                      onClick={() => void handleSavePrefs(optInDraft, opt.key, ageDraft)}
                      className={`min-h-11 px-3 rounded-xl text-xs font-semibold cursor-pointer border transition-colors ${
                        divDraft === opt.key
                          ? 'bg-red-700 text-white border-red-700'
                          : 'bg-[var(--surface-card)] text-[var(--text-secondary)] border-[var(--border-default)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`${baseId}-my-age-group`}
                  className="text-xs font-semibold text-[var(--text-primary)] shrink-0"
                >
                  My Age Group
                </label>
                <div className="w-40">
                  <Select
                    id={`${baseId}-my-age-group`}
                    aria-label="My leaderboard age group"
                    disabled={savingPrefs}
                    value={ageDraft}
                    onChange={(val) =>
                      void handleSavePrefs(
                        optInDraft,
                        divDraft,
                        val as LeaderboardProfileAgeGroup,
                      )
                    }
                    options={PROFILE_AGE_GROUP_OPTIONS}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {loading && !data ? (
        <RunnerQueueSkeleton rows={5} label="Loading rankings" />
      ) : error ? (
        <div
          role="alert"
          className="rounded-2xl border border-red-600/35 bg-red-500/10 p-4 text-xs text-red-800 dark:text-red-300 space-y-2"
        >
          <p className="font-semibold">{error}</p>
          <button
            type="button"
            onClick={() => void loadBoard()}
            className="min-h-11 px-4 rounded-xl bg-red-700 text-white text-xs font-semibold cursor-pointer"
          >
            Try Again
          </button>
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-6 text-center space-y-2">
          <Users className="w-7 h-7 mx-auto text-[var(--text-secondary)]" aria-hidden="true" />
          <p className="font-display font-semibold text-sm text-[var(--text-primary)]">
            No ranked runners match this filter yet
          </p>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            {board === 'fastest_km'
              ? `Log a verified public ${category.toUpperCase()} run to claim the #1 spot on this board.`
              : board === 'total_distance'
                ? 'Log verified public runs to climb the distance leaderboard.'
                : board === 'total_elevation'
                  ? 'Record verified public hill or trail runs to climb the elevation board.'
                  : 'Complete verified GPS runs and earn badges to climb the prestige rankings.'}
          </p>
          {onOpenRecord && (
            <button
              type="button"
              onClick={onOpenRecord}
              className="mt-2 min-h-11 px-4 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Start a Run</span>
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Top-3 Podium */}
          <section aria-label="Top 3 runners" className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {topThree.map((entry) => {
              const isSelf = entry.uid === uid;
              const isOfficial =
                Boolean(entry.isOfficialAthlete) ||
                entry.sourceType === 'official_race' ||
                entry.sourceType === 'hybrid';
              return (
                <button
                  key={entry.uid}
                  type="button"
                  onClick={() => setSelectedEntry(entry)}
                  className={`min-h-11 text-left rounded-2xl border p-3.5 space-y-2.5 cursor-pointer transition-transform active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${podiumAccentClass(
                    entry.rank,
                  )}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-mono font-semibold ${rankPillClass(
                          entry.rank,
                        )}`}
                      >
                        <Medal className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>#{entry.rank}</span>
                      </span>
                      {isOfficial && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-emerald-600/30 bg-emerald-500/10 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                          Official Race
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-semibold text-[var(--text-secondary)] truncate">
                      {entry.sourceType === 'official_race'
                        ? `${entry.verifiedRaceFinishes ?? 1} Official ${(entry.verifiedRaceFinishes ?? 1) === 1 ? 'Finish' : 'Finishes'}`
                        : `Lv ${entry.level} · ${entry.rankTitle}`}
                      {entry.ageGroup && AGE_GROUP_LABELS[entry.ageGroup]
                        ? ` · ${AGE_GROUP_LABELS[entry.ageGroup]}`
                        : ''}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-10 h-10 rounded-full overflow-hidden bg-red-700/15 text-red-700 dark:text-red-300 border border-red-600/30 flex items-center justify-center text-sm font-semibold shrink-0">
                      {entry.photoURL ? (
                        <img src={entry.photoURL} alt="" className="w-full h-full object-cover" />
                      ) : (
                        entry.displayName.charAt(0).toUpperCase()
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-display font-semibold text-sm text-[var(--text-primary)] truncate">
                        {entry.displayName}
                        {isSelf ? ' (You)' : ''}
                      </p>
                      <p className="text-xs text-[var(--text-secondary)] truncate flex items-center gap-1">
                        <span className="truncate">
                          {entry.primaryClubName || entry.islandGroups.join(', ') || 'Philippines'}
                        </span>
                        {entry.primaryClubName && entry.primaryClubVerified === true && (
                          <ClubVerifiedBadge variant="icon" className="[&>svg]:w-3.5 [&>svg]:h-3.5" />
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-black/10 dark:border-white/10">
                    <span className="font-mono font-semibold text-base tabular-nums text-[var(--text-primary)]">
                      {entry.formattedMetric}
                    </span>
                    {renderEntryPinnedPills(entry)}
                  </div>
                </button>
              );
            })}
          </section>

          {/* Ranked Rows #4 - #50 */}
          {restEntries.length > 0 && (
            <section
              aria-label="Full rankings list"
              className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] divide-y divide-[var(--border-subtle)] overflow-hidden"
            >
              {restEntries.map((entry) => {
                const isSelf = entry.uid === uid;
                const isOfficial =
                  Boolean(entry.isOfficialAthlete) ||
                  entry.sourceType === 'official_race' ||
                  entry.sourceType === 'hybrid';
                return (
                  <button
                    key={entry.uid}
                    type="button"
                    onClick={() => setSelectedEntry(entry)}
                    className={`w-full min-h-11 px-3.5 py-2.5 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      isSelf ? 'bg-red-50/70 dark:bg-red-950/25' : ''
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="w-7 text-center font-mono text-xs font-semibold tabular-nums text-[var(--text-secondary)] shrink-0">
                        #{entry.rank}
                      </span>
                      <span className="w-9 h-9 rounded-full overflow-hidden bg-[var(--surface-inset)] border border-[var(--border-default)] flex items-center justify-center text-xs font-semibold text-[var(--text-primary)] shrink-0">
                        {entry.photoURL ? (
                          <img src={entry.photoURL} alt="" className="w-full h-full object-cover" />
                        ) : (
                          entry.displayName.charAt(0).toUpperCase()
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="font-display font-semibold text-xs sm:text-sm text-[var(--text-primary)] truncate">
                            {entry.displayName}
                            {isSelf ? ' (You)' : ''}
                          </p>
                          {isOfficial && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full border border-emerald-600/30 bg-emerald-500/10 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                              Official Race
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] truncate flex items-center gap-1">
                          <span className="truncate">
                            {entry.sourceType === 'official_race'
                              ? `${entry.verifiedRaceFinishes ?? 1} Official ${(entry.verifiedRaceFinishes ?? 1) === 1 ? 'Finish' : 'Finishes'}`
                              : `Lv ${entry.level} · ${entry.rankTitle}`}
                            {entry.ageGroup && AGE_GROUP_LABELS[entry.ageGroup]
                              ? ` · ${AGE_GROUP_LABELS[entry.ageGroup]}`
                              : ''}
                            {entry.primaryClubName ? ` · ${entry.primaryClubName}` : ''}
                          </span>
                          {entry.primaryClubName && entry.primaryClubVerified === true && (
                            <ClubVerifiedBadge variant="icon" className="[&>svg]:w-3.5 [&>svg]:h-3.5" />
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0 space-y-0.5">
                      <p className="font-mono font-semibold text-xs sm:text-sm tabular-nums text-[var(--text-primary)]">
                        {entry.formattedMetric}
                      </p>
                      {board === 'overall_level' && (
                        <p className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                          {entry.badgesCount} {entry.badgesCount === 1 ? 'trophy' : 'trophies'}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </section>
          )}
        </>
      )}

      {/* Sticky Your Standing Footer Bar */}
      {myStanding && (
        <section
          aria-label="Your standing"
          className="rounded-2xl border border-red-600/35 bg-[var(--surface-card)] p-3.5 shadow-sm flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-red-700 text-white font-mono text-sm font-semibold flex items-center justify-center shrink-0">
              {myStanding.ranked && myStanding.rank ? `#${myStanding.rank}` : '--'}
            </span>
            <div className="min-w-0">
              <p className="font-display font-semibold text-xs sm:text-sm text-[var(--text-primary)] flex items-center gap-1.5">
                {myStanding.optIn ? (
                  <>
                    <Flame className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>
                      Your Standing: {myStanding.ranked ? myStanding.formattedValue : 'Unranked on this board'}
                    </span>
                  </>
                ) : (
                  <>
                    <EyeOff className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                    <span>Hidden from public leaderboards</span>
                  </>
                )}
              </p>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                {!myStanding.optIn
                  ? 'Turn on visibility to join Rankings across pace, distance, elevation, and overall boards.'
                  : myStanding.gapToNext ||
                    (board === 'fastest_km'
                      ? `Log a verified public ${category.toUpperCase()} run to place here.`
                      : board === 'total_distance' || board === 'total_elevation'
                        ? 'Log verified public runs to place on this board.'
                        : 'Complete verified GPS runs to earn XP.')}
              </p>
            </div>
          </div>

          {!myStanding.optIn ? (
            <button
              type="button"
              disabled={savingPrefs}
              onClick={() => void handleSavePrefs(true, divDraft)}
              className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold cursor-pointer shrink-0"
            >
              Show Me
            </button>
          ) : !myStanding.ranked && onOpenRecord ? (
            <button
              type="button"
              onClick={onOpenRecord}
              className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{board === 'fastest_km' ? `Run ${category.toUpperCase()}` : 'Start a Run'}</span>
            </button>
          ) : null}
        </section>
      )}

      <PublicRunnerProfileDialog
        targetUid={selectedEntry?.uid ?? null}
        leaderboardEntry={selectedEntry}
        viewerUid={uid}
        onClose={() => setSelectedEntry(null)}
        onStartDm={onStartDm}
      />
    </div>
  );
}
