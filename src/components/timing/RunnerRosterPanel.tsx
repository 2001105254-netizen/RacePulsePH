import { useMemo, useState } from 'react';
import { ArrowUp, ArrowDown, Users2, FileDown, Search, CheckCircle2, Circle } from 'lucide-react';
import { useAccess } from '../../lib/access';
import {
  buildCheckInReadMap,
  normalizeCheckInBib,
  type CheckInStatusFilter,
} from '../../lib/mobileCheckIn';
import { formatClockTime } from '../../lib/preciseTime';
import {
  formatRosterRegistrationDate,
  generateRunnerRosterPdf,
  groupRunnersByDistance,
  type RosterSortBy,
  type RosterSortDirection,
} from '../../lib/runnerReport';
import { ChipRead, Race, RunnerProfile } from '../../types';
import { useFeedback } from '../ui/FeedbackProvider';
import { FreeSlotName } from '../ui/FreeSlotName';
import { Select } from '../ui/Select';

interface RunnerRosterPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads?: ChipRead[];
  checkInCheckpoint?: Race['checkpoints'][number];
}

export function RunnerRosterPanel({
  race,
  runnerProfiles,
  chipReads,
  checkInCheckpoint,
}: RunnerRosterPanelProps) {
  const { can } = useAccess();
  const { notify } = useFeedback();
  const [rosterSearch, setRosterSearch] = useState('');
  const [distanceFilter, setDistanceFilter] = useState('all');
  const [checkInFilter, setCheckInFilter] = useState<CheckInStatusFilter>('all');
  const [sortBy, setSortBy] = useState<RosterSortBy>('bib');
  const [sortDirection, setSortDirection] = useState<RosterSortDirection>('asc');
  const hasCheckInTracking = Boolean(checkInCheckpoint && chipReads);
  const checkInReadByBib = useMemo(
    () => (hasCheckInTracking ? buildCheckInReadMap(chipReads || [], checkInCheckpoint?.id) : new Map<string, ChipRead>()),
    [hasCheckInTracking, chipReads, checkInCheckpoint?.id],
  );
  const distanceGroups = useMemo(
    () => groupRunnersByDistance(runnerProfiles, { sortBy, sortDirection }),
    [runnerProfiles, sortBy, sortDirection],
  );
  const effectiveDistanceFilter = useMemo(
    () => (distanceFilter === 'all' || distanceGroups.some((g) => g.distance === distanceFilter) ? distanceFilter : 'all'),
    [distanceFilter, distanceGroups],
  );
  const overallCheckedInCount = useMemo(() => {
    if (!hasCheckInTracking) return 0;
    let count = 0;
    for (const runner of runnerProfiles) {
      if (checkInReadByBib.has(normalizeCheckInBib(runner.bibNumber))) count += 1;
    }
    return count;
  }, [hasCheckInTracking, runnerProfiles, checkInReadByBib]);
  const visibleGroups = useMemo(() => {
    const term = rosterSearch.trim().toUpperCase().replace(/^#/, '');
    return distanceGroups
      .filter((group) => effectiveDistanceFilter === 'all' || group.distance === effectiveDistanceFilter)
      .map((group) => {
        let groupCheckedIn = 0;
        if (hasCheckInTracking) {
          for (const runner of group.runners) {
            if (checkInReadByBib.has(normalizeCheckInBib(runner.bibNumber))) groupCheckedIn += 1;
          }
        }
        const filteredRunners = group.runners.filter((r) => {
          if (term && !r.bibNumber.toUpperCase().includes(term) && !r.fullName.toUpperCase().includes(term)) {
            return false;
          }
          if (hasCheckInTracking && checkInFilter !== 'all') {
            const isCheckedIn = checkInReadByBib.has(normalizeCheckInBib(r.bibNumber));
            if (checkInFilter === 'checked-in' && !isCheckedIn) return false;
            if (checkInFilter === 'not-checked-in' && isCheckedIn) return false;
          }
          return true;
        });
        return {
          ...group,
          totalInDistance: group.runners.length,
          checkedInCount: groupCheckedIn,
          runners: filteredRunners,
        };
      })
      .filter((group) => group.runners.length > 0);
  }, [distanceGroups, effectiveDistanceFilter, rosterSearch, hasCheckInTracking, checkInFilter, checkInReadByBib]);

  const visibleRunnerCount = useMemo(
    () => visibleGroups.reduce((sum, group) => sum + group.runners.length, 0),
    [visibleGroups],
  );
  const hasActiveFilter = Boolean(rosterSearch.trim()) || effectiveDistanceFilter !== 'all' || (hasCheckInTracking && checkInFilter !== 'all');

  const handleDownload = async () => {
    if (!(await generateRunnerRosterPdf(race, runnerProfiles))) {
      notify({ tone: 'info', title: 'Empty roster', message: 'No registered runners for this race yet.' });
    }
  };

  return (
    <div className="glass-panel p-4 flex flex-col gap-3 lg:flex-1 lg:min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
            <Users2 className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Registered Runners by Distance
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
            {runnerProfiles.length} total registered
            {hasCheckInTracking ? ` • ${overallCheckedInCount} checked in • ${Math.max(0, runnerProfiles.length - overallCheckedInCount)} not checked in` : ''}
            {hasActiveFilter ? ` • ${visibleRunnerCount} shown` : ''}
          </p>
        </div>
        <button
          hidden={!can('roster.export')}
          type="button"
          onClick={handleDownload}
          className="min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white flex items-center justify-center gap-2 transition-colors shrink-0"
        >
          <FileDown className="w-4 h-4" aria-hidden="true" /> Download PDF
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-2 shrink-0">
        <div className="relative flex-1 min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
          <input
            type="search"
            value={rosterSearch}
            onChange={(event) => setRosterSearch(event.target.value)}
            placeholder="Search name or bib"
            className="w-full min-h-11 glass-inset pl-9 pr-3 py-2 text-xs font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
          />
        </div>
        {distanceGroups.length > 1 && (
          <Select
            aria-label="Filter roster by distance"
            value={effectiveDistanceFilter}
            onChange={setDistanceFilter}
            surface="inset"
            size="md"
            className="w-full sm:w-auto sm:min-w-[160px] shrink-0"
            triggerClassName="text-xs"
            options={[
              { value: 'all', label: 'All distances' },
              ...distanceGroups.map((group) => ({ value: group.distance, label: group.distance })),
            ]}
          />
        )}
      </div>

      {hasCheckInTracking && (
        <div role="group" aria-label="Filter roster by check-in status" className="flex flex-wrap items-center gap-2 shrink-0">
          {([
            ['all', `All (${runnerProfiles.length})`],
            ['checked-in', `Checked in (${overallCheckedInCount})`],
            ['not-checked-in', `Not checked in (${Math.max(0, runnerProfiles.length - overallCheckedInCount)})`],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={checkInFilter === value}
              onClick={() => setCheckInFilter(value)}
              className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                checkInFilter === value
                  ? 'border-red-700 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Sort roster by">
          {([
            ['bib', 'Bib'],
            ['alphabetical', 'Alphabetical'],
            ['date', 'By Date'],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={sortBy === value}
              onClick={() => setSortBy(value)}
              className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                sortBy === value
                  ? 'border-red-700 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Sort direction">
          {([
            ['asc', 'Ascending', ArrowUp],
            ['desc', 'Descending', ArrowDown],
          ] as const).map(([value, label, Icon]) => {
            const active = sortDirection === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => setSortDirection(value)}
                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                  active
                    ? 'border-red-600/60 dark:border-red-400/60 bg-red-50 dark:bg-red-950/45 text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-red-700 dark:text-red-400' : ''}`} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-4 max-h-[28rem] overflow-y-auto scroll-pt-10 pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
        {distanceGroups.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)] py-2">No runners registered yet.</p>
        ) : visibleGroups.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)] py-2">No runners match your filter.</p>
        ) : (
          visibleGroups.map((group) => (
            <div key={group.distance} className="space-y-2 [overflow-anchor:none]">
              <div className="rp-sticky-group-container">
                <div className="rp-sticky-group-header flex items-center justify-between gap-2 py-2 border-b border-[var(--border-default)]">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">{group.distance}</h4>
                  <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
                    {hasCheckInTracking
                      ? `${group.checkedInCount}/${group.totalInDistance} checked in`
                      : `${group.runners.length} runners`}
                  </span>
                </div>
              </div>
              <div className="space-y-2">
                {group.runners.map((r) => {
                  const checkInRead = hasCheckInTracking
                    ? checkInReadByBib.get(normalizeCheckInBib(r.bibNumber))
                    : undefined;
                  return (
                  <div key={r.uid} data-roster-row="true" className="flex items-center justify-between glass-inset px-3 py-3 text-xs gap-2">
                    <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
                    <div className="flex-1 min-w-0">
                      <FreeSlotName runner={r} nameClassName="block truncate text-[var(--text-primary)] font-semibold" />
                      {sortBy === 'date' && (
                        <span className="block sm:hidden text-[var(--text-secondary)] font-mono tabular-nums mt-0.5">
                          {formatRosterRegistrationDate(r.createdAt)}
                        </span>
                      )}
                    </div>
                    {hasCheckInTracking && (
                      checkInRead ? (
                        <span
                          title={`Checked in at ${formatClockTime(checkInRead.timestamp)}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-700/30 bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 shrink-0 tabular-nums"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Checked in</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-1 text-xs font-semibold text-[var(--text-secondary)] shrink-0">
                          <Circle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Not checked in</span>
                        </span>
                      )
                    )}
                    {sortBy === 'date' && (
                      <span className="hidden sm:inline text-[var(--text-secondary)] font-mono shrink-0 tabular-nums">
                        {formatRosterRegistrationDate(r.createdAt)}
                      </span>
                    )}
                    <span className="text-[var(--text-secondary)] shrink-0 tabular-nums">{r.ageNotProvided ? 'Age --' : `${r.gender === 'male' ? 'M' : 'F'} • ${r.age}`}</span>
                  </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
