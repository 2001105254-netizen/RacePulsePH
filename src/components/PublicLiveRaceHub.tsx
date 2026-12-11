import { formatClockTime, formatRaceTime } from '../lib/preciseTime';
import GearPenaltyBadge from './ui/GearPenaltyBadge';
import { useEffect, useMemo, useState } from 'react';
import LiveRunnerMap from './routes/LiveRunnerMap';
import { CirclePlay, ExternalLink, FlaskConical, MapPinned, Radio, RefreshCw, Search, Trophy, Users2 } from 'lucide-react';
import { subscribeLiveResultByRace } from '../lib/liveResultsStore';
import { embeddableMapUrl, safeExternalUrl, youtubeEmbedUrl } from '../lib/liveBroadcast';
import { isTestRace } from '../lib/raceModes';
import { isUnnamedFreeSlot } from '../lib/raceEntry';
import { FreeSlotName } from './ui/FreeSlotName';
import { SAFE_IFRAME_SANDBOX } from '../lib/security';
import { filterPublicLeaderboardByAgeCategory } from '../lib/rankingFolders';
import { PublicLiveResults, Race } from '../types';
import { Select } from './ui/Select';

interface PublicLiveRaceHubProps {
  races: Race[];
}

// A read-only spectator surface. Its Firestore source is the compact
// liveResults document, not the private per-runner timing feed.
export default function PublicLiveRaceHub({ races }: PublicLiveRaceHubProps) {
  const [activeRaceId, setActiveRaceId] = useState(races[0]?.id || '');
  const [summary, setSummary] = useState<PublicLiveResults | null | undefined>(undefined);
  const [resultSearch, setResultSearch] = useState('');
  const [distanceFilter, setDistanceFilter] = useState('all');
  const [ageCategoryFilter, setAgeCategoryFilter] = useState('all');

  useEffect(() => {
    setActiveRaceId((current) => current && races.some((race) => race.id === current) ? current : (races[0]?.id || ''));
  }, [races]);

  const activeRace = useMemo(() => races.find((race) => race.id === activeRaceId), [activeRaceId, races]);

  useEffect(() => {
    if (!activeRace) {
      setSummary(null);
      return;
    }
    setSummary(undefined);
    setDistanceFilter('all');
    setAgeCategoryFilter('all');
    setResultSearch('');
    return subscribeLiveResultByRace(activeRace.id, setSummary);
  }, [activeRace?.id]);

  if (!activeRace) return null;

  const streamUrl = safeExternalUrl(activeRace.livestreamUrl);
  const streamEmbed = youtubeEmbedUrl(activeRace.livestreamUrl);
  const mapUrl = safeExternalUrl(activeRace.routeMapUrl);
  const mapEmbed = embeddableMapUrl(activeRace.routeMapUrl);
  // The race record is the source of truth. A stale public summary from a
  // pre-race scanner test must not make an upcoming event appear finished.
  const raceHasStarted = Object.keys(activeRace.waveStartTimes || {}).length > 0 || !!activeRace.gunStartTime;
  const resultsArePublic = !!activeRace.completedAt || raceHasStarted;
  const status = activeRace.completedAt ? 'completed' : raceHasStarted ? 'live' : 'upcoming';
  const statusLabel = status === 'live' ? 'Live now' : status === 'completed' ? 'Race complete' : 'Upcoming';
  const statusClass = status === 'live'
    ? 'bg-red-700/10 border-red-700/30 text-red-800 dark:bg-red-500/15 dark:border-red-500/30 dark:text-red-300'
    : status === 'completed'
      ? 'bg-emerald-700/10 border-emerald-700/30 text-emerald-800 dark:bg-emerald-500/15 dark:border-emerald-500/30 dark:text-emerald-300'
      : 'bg-amber-700/10 border-amber-700/30 text-amber-900 dark:bg-amber-500/15 dark:border-amber-500/30 dark:text-amber-300';
  const officialResults = resultsArePublic
    ? (summary?.officialResults || []).filter((entry) => entry.distance !== 'Unknown')
    : [];
  const availableDistances = [...new Set(officialResults.map((entry) => entry.distance))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const availableAgeCategories = [...new Set(
    officialResults
      .filter((entry) => (distanceFilter === 'all' || entry.distance === distanceFilter) && entry.categoryLabel)
      .map((entry) => entry.categoryLabel!),
  )].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const effectiveCategoryFilter = ageCategoryFilter !== 'all' && availableAgeCategories.includes(ageCategoryFilter)
    ? ageCategoryFilter
    : 'all';
  const filteredOfficialResults = filterPublicLeaderboardByAgeCategory(officialResults, {
    distance: distanceFilter,
    categoryLabel: effectiveCategoryFilter,
    search: resultSearch,
  });

  return (
    <section className="w-full glass-panel overflow-hidden animate-fadeIn">
      <div className="p-4 sm:p-6 border-b border-[var(--border-default)] hero-glow">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <h3 className="heading-float text-xl sm:text-2xl font-semibold font-display tracking-tight text-[var(--text-primary)]">{activeRace.name}</h3>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
              <p className="text-xs text-[var(--text-secondary)]">{activeRace.date}</p>
              <span className={`inline-flex items-center gap-2 text-xs font-semibold px-3 py-1 rounded-full border ${statusClass}`}>
                <span className="w-1.5 h-1.5 rounded-full bg-current" aria-hidden="true" /> {statusLabel}
              </span>
              {isTestRace(activeRace) && (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full bg-amber-500 text-black">
                  <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Test Race Environment</span>
                </span>
              )}
            </div>
            {isTestRace(activeRace) && (
              <p className="mt-2 rounded-xl border border-amber-600/45 bg-amber-500/12 px-3 py-2 text-xs font-semibold text-amber-950 dark:text-amber-200">
                This is a test race environment. It is only visible to assigned tester runners, organizers, and admins.
              </p>
            )}
          </div>
          {races.length > 1 && (
            <div className="sm:w-64">
              <label htmlFor="public-live-race-select" className="sr-only">Choose live race</label>
              <Select
                id="public-live-race-select"
                value={activeRaceId}
                onChange={setActiveRaceId}
                searchable={races.length >= 6}
                searchPlaceholder="Filter live races..."
                surface="inset"
                size="md"
                options={races.map((race) => ({ value: race.id, label: isTestRace(race) ? `[TEST] ${race.name}` : race.name }))}
              />
            </div>
          )}
        </div>
      </div>

      <div className="p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-4">
          <h4 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2"><CirclePlay className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Race broadcast</h4>
          {streamEmbed ? (
            <iframe title={`${activeRace.name} livestream`} src={streamEmbed} sandbox={SAFE_IFRAME_SANDBOX} referrerPolicy="strict-origin-when-cross-origin" className="w-full aspect-video rounded-2xl border border-[var(--border-default)] bg-black" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
          ) : streamUrl ? (
            <a href={streamUrl} target="_blank" rel="noopener noreferrer" className="glass-inset min-h-40 px-5 py-6 flex flex-col items-center justify-center text-center gap-3 hover:border-red-500/40 transition">
              <CirclePlay className="w-9 h-9 text-red-700 dark:text-red-400" aria-hidden="true" />
              <span className="text-sm font-semibold text-[var(--text-primary)]">Open the live broadcast</span>
              <span className="text-xs text-[var(--text-secondary)]">This provider opens in a new tab.</span>
              <span className="text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">Watch live <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /></span>
            </a>
          ) : (
            <div className="glass-inset min-h-40 px-5 py-6 flex flex-col items-center justify-center text-center gap-2">
              <CirclePlay className="w-8 h-8 text-[var(--text-secondary)]" aria-hidden="true" />
              <span className="text-sm font-semibold text-[var(--text-primary)]">Livestream coming soon</span>
              <span className="text-xs text-[var(--text-secondary)]">The organizer has not added a stream link yet.</span>
            </div>
          )}

          {(activeRace.liveBroadcastEnabled || isTestRace(activeRace)) && <LiveRunnerMap race={activeRace} />}
          <h4 className="pt-2 text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2"><MapPinned className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Course map</h4>
          {activeRace.routeGpxUrl && (
            <a
              href={`/?race=${encodeURIComponent(activeRace.id)}&view=course`}
              onClick={(e) => {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent('racepulse:navigate', { detail: { url: `/?race=${encodeURIComponent(activeRace.id)}&view=course` } }));
              }}
              className="min-h-11 glass-inset px-5 py-3 text-sm font-semibold text-red-700 dark:text-red-400 hover:border-red-700/40 dark:hover:border-red-400/40 transition flex items-center justify-center gap-2"
            >
              <MapPinned className="w-4 h-4" aria-hidden="true" /> Open interactive Route Explorer
            </a>
          )}
          {mapEmbed ? (
            <iframe title={`${activeRace.name} course map`} src={mapEmbed} sandbox={SAFE_IFRAME_SANDBOX} referrerPolicy="strict-origin-when-cross-origin" className="w-full aspect-video rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)]" loading="lazy" />
          ) : mapUrl ? (
            <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="min-h-11 glass-inset px-5 py-3 text-sm font-semibold text-red-700 dark:text-red-400 hover:border-red-700/40 dark:hover:border-red-400/40 transition flex items-center justify-center gap-2">
              <MapPinned className="w-4 h-4" /> Open course map <ExternalLink className="w-3.5 h-3.5" />
            </a>
          ) : (
            <div className="glass-inset px-5 py-4 text-center text-xs text-[var(--text-secondary)]">Course map will be posted by the organizer.</div>
          )}
        </div>

        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h4 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2"><Trophy className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Live leaderboard</h4>
            {summary?.updatedAt && <span className="text-xs text-[var(--text-secondary)]">Updated {formatClockTime(summary.updatedAt)}</span>}
          </div>

          {summary === undefined ? (
            <div className="glass-inset p-8 text-center flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]" role="status">
              <RefreshCw className="w-4 h-4 text-[var(--text-secondary)] motion-safe:animate-spin" aria-hidden="true" />
              <span>Loading live checkpoint splits...</span>
            </div>
          ) : summary === null ? (
            <div className="glass-inset p-6 text-center space-y-2">
              <Radio className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
              <p className="text-sm font-semibold text-[var(--text-primary)]">Waiting for live timing</p>
              <p className="text-xs text-[var(--text-secondary)]">The organizer will publish results as the race starts.</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="glass-inset p-3 text-center"><Users2 className="w-4 h-4 text-red-700 dark:text-red-400 mx-auto mb-1" aria-hidden="true" /><p className="text-lg font-mono font-semibold text-[var(--text-primary)]">{summary.totalRegistered}</p><p className="text-xs font-semibold text-[var(--text-secondary)]">Registered</p></div>
                <div className="glass-inset p-3 text-center"><Radio className="w-4 h-4 text-red-700 dark:text-red-400 mx-auto mb-1" aria-hidden="true" /><p className="text-lg font-mono font-semibold text-[var(--text-primary)]">{summary.totalStarted}</p><p className="text-xs font-semibold text-[var(--text-secondary)]">Started</p></div>
                <div className="glass-inset p-3 text-center"><Trophy className="w-4 h-4 text-emerald-700 dark:text-emerald-400 mx-auto mb-1" aria-hidden="true" /><p className="text-lg font-mono font-semibold text-[var(--text-primary)]">{summary.totalFinished}</p><p className="text-xs font-semibold text-[var(--text-secondary)]">Finished</p></div>
              </div>
              {summary.leaders.length === 0 ? (
                <div className="glass-inset p-6 text-center text-xs text-[var(--text-secondary)]">Finishers and category leaders will appear here as timing scans arrive.</div>
              ) : (
                <div className="space-y-2 max-h-[27rem] overflow-y-auto">
                  {summary.leaders.map((leader) => (
                    <div key={`${leader.distance}_${leader.rank}_${leader.bibNumber}`} className="glass-inset px-4 py-3 flex items-center gap-3">
                      <span className="w-7 h-7 rounded-full bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-400 flex items-center justify-center text-xs font-mono font-semibold shrink-0">{leader.rank}</span>
                      <span className="min-w-0 flex-1">
                        <FreeSlotName runner={leader} nameClassName="block text-sm font-semibold text-[var(--text-primary)] truncate" />
                        <span className="block text-xs text-[var(--text-secondary)] truncate">
                          {leader.distance} · #{leader.bibNumber}
                          {leader.categoryLabel ? ` · ${leader.categoryLabel}${leader.categoryRank ? ` #${leader.categoryRank}` : ''}` : ''}
                          {leader.specialAgeAwards?.length ? ` · ${leader.specialAgeAwards.join(' / ')}` : ''}
                        </span>
                      </span>
                      <span className="inline-flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                        <span className="font-mono font-semibold text-sm text-emerald-700 dark:text-emerald-400">{formatRaceTime(leader.finishTime)}{leader.finishReviewRequired && " · Provisional"}</span>
                        <GearPenaltyBadge
                          penaltySeconds={leader.penaltySeconds}
                          penaltyLabel={leader.penaltyLabel}
                          missingGearNote={leader.missingGearNote}
                        />
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-5 mt-5 border-t border-[var(--border-default)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-[var(--text-primary)]">Full official results</h4>
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">{filteredOfficialResults.length} finishers</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
                  <div className="relative">
                    <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                    <input value={resultSearch} onChange={(event) => setResultSearch(event.target.value)} placeholder="Search name, bib, or age category" className="w-full min-h-11 glass-inset pl-10 pr-4 py-2 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50" aria-label="Search official results" />
                  </div>
                  {availableDistances.length > 1 && (
                    <Select
                      aria-label="Filter live leaderboard by distance"
                      value={distanceFilter}
                      onChange={setDistanceFilter}
                      surface="inset"
                      size="md"
                      className="sm:w-auto sm:min-w-[148px]"
                      triggerClassName="text-xs"
                      options={[
                        { value: 'all', label: 'All distances' },
                        ...availableDistances.map((item) => ({ value: item, label: item })),
                      ]}
                    />
                  )}
                </div>
                {availableAgeCategories.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter live leaderboard by age category">
                    <button
                      type="button"
                      aria-pressed={effectiveCategoryFilter === 'all'}
                      onClick={() => setAgeCategoryFilter('all')}
                      className={`min-h-9 px-3 rounded-full border text-xs font-semibold transition-colors ${
                        effectiveCategoryFilter === 'all'
                          ? 'border-red-700 bg-red-700 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      All Age Categories
                    </button>
                    {availableAgeCategories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        aria-pressed={effectiveCategoryFilter === cat}
                        onClick={() => setAgeCategoryFilter(cat)}
                        className={`min-h-9 px-3 rounded-full border text-xs font-semibold transition-colors ${
                          effectiveCategoryFilter === cat
                            ? 'border-red-700 bg-red-700 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                )}
                {officialResults.length === 0 ? (
                  <p className="glass-inset px-4 py-5 text-center text-xs text-[var(--text-secondary)]">Official finisher results will appear after the first Finish scan.</p>
                ) : filteredOfficialResults.length === 0 ? (
                  <p className="glass-inset px-4 py-5 text-center text-xs text-[var(--text-secondary)]">No official result matches your filter.</p>
                ) : (
                  <div className="space-y-2 max-h-[30rem] overflow-y-auto pr-1">
                    {filteredOfficialResults.map((result) => {
                      const isPodiumIneligible = Boolean(result.podiumIneligible);
                      const showingCat = !isPodiumIneligible && effectiveCategoryFilter !== 'all' && result.categoryRank !== undefined;
                      const shownRank = isPodiumIneligible
                        ? undefined
                        : showingCat
                          ? result.categoryRank!
                          : (result.overallRank ?? (result.rank > 0 ? result.rank : undefined));
                      return (
                        <div key={`${result.distance}_${result.rank}_${result.bibNumber}`} className="glass-inset px-4 py-3 flex items-center gap-3">
                          {shownRank !== undefined ? (
                            <span className="w-7 text-center font-mono font-semibold text-red-700 dark:text-red-400 shrink-0">#{shownRank}</span>
                          ) : (
                            <span className="w-7 text-center font-mono text-[11px] font-semibold uppercase rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 py-0.5 shrink-0">NR</span>
                          )}
                          <span className="min-w-0 flex-1">
                            <FreeSlotName runner={result} nameClassName="block text-sm font-semibold text-[var(--text-primary)] truncate" />
                            <span className="block text-xs text-[var(--text-secondary)] truncate">
                              {result.distance} · Bib #{result.bibNumber}
                              {!isPodiumIneligible && (showingCat
                                ? ` · Overall #${result.overallRank ?? result.rank}`
                                : result.categoryLabel
                                  ? ` · ${result.categoryLabel}${result.categoryRank ? ` #${result.categoryRank}` : ''}`
                                  : '')}
                              {!isPodiumIneligible && result.specialAgeAwards?.length ? ` · ${result.specialAgeAwards.join(' / ')}` : ''}
                            </span>
                            {isPodiumIneligible && (
                              <span className="block text-xs font-medium text-amber-800 dark:text-amber-300 mt-0.5">
                                {result.podiumIneligibleReason || 'Not eligible for podium'}
                              </span>
                            )}
                          </span>
                          <span className="inline-flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                            <span className="font-mono font-semibold text-sm text-emerald-700 dark:text-emerald-400">{formatRaceTime(result.finishTime)}{result.finishReviewRequired && " · Provisional"}</span>
                            <GearPenaltyBadge
                              penaltySeconds={result.penaltySeconds}
                              penaltyLabel={result.penaltyLabel}
                              missingGearNote={result.missingGearNote}
                            />
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
