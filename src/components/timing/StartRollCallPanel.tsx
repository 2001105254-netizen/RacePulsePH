import { useMemo, useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { RefreshCw, ListChecks, CheckCircle2, Circle, PlayCircle, RotateCcw, Search, AlertTriangle, ShieldCheck, History } from 'lucide-react';
import { db } from '../../firebase';
import { authenticatedFetch, useAccess } from '../../lib/access';
import { formatClockTime, formatDateTime } from '../../lib/preciseTime';
import { runnerWaveLabel } from '../../lib/raceEntry';
import { getWaveStartTime } from '../../lib/timing';
import { ChipRead, Race, RunnerProfile, RunnerResult } from '../../types';
import { useFeedback } from '../ui/FeedbackProvider';
import { Select } from '../ui/Select';
import { LiveClock, normalizeScanValue, runnerTimingName, toLocalDateTimeInputValue } from './timingConsoleHelpers';

interface StartRollCallPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads: ChipRead[];
  results?: RunnerResult[];
  startCheckpointId?: string;
  startCheckpointIds?: string[];
  checkInCheckpointId?: string;
  onOpenStartScanner: (distance: string, startedAt?: string) => void;
  onWaveUpdate?: (distance: string, action: 'start' | 'reset', startedAt?: string) => void;
  onRecoverStartWindow?: (distance: string, waveStartIso: string) => Promise<void>;
  onStartCorralRunners?: (distance: string, waveStartIso: string, runners: RunnerProfile[]) => Promise<void>;
}

type StartChecklistStatusFilter = 'all' | 'started' | 'corral' | 'pending';

// Roster checklist for the gun start: tracks start mat scans, pre-start corral
// check-ins, and downstream course splits so missed starts can be spotted and
// replayed from the local RFID WAL at a glance.
export function StartRollCallPanel({
  race,
  runnerProfiles,
  chipReads,
  results,
  startCheckpointId,
  startCheckpointIds,
  checkInCheckpointId,
  onOpenStartScanner,
  onWaveUpdate,
  onRecoverStartWindow,
  onStartCorralRunners,
}: StartRollCallPanelProps) {
  const { can } = useAccess();
  const { confirm, notify } = useFeedback();
  const [settingDistance, setSettingDistance] = useState<string | null>(null);
  const [recoveringDistance, setRecoveringDistance] = useState<string | null>(null);
  const [startingCorralDistance, setStartingCorralDistance] = useState<string | null>(null);
  const [startingSingleKey, setStartingSingleKey] = useState<string | null>(null);
  const [editingGunTimeDistance, setEditingGunTimeDistance] = useState<string | null>(null);
  const [gunTimeInput, setGunTimeInput] = useState('');
  const [rollCallSearch, setRollCallSearch] = useState('');
  const [rollCallDistanceFilter, setRollCallDistanceFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StartChecklistStatusFilter>('all');

  const resolvedStartIds = useMemo(() => {
    const ids = startCheckpointIds && startCheckpointIds.length > 0
      ? startCheckpointIds
      : startCheckpointId
        ? [startCheckpointId]
        : [];
    return new Set(ids);
  }, [startCheckpointId, startCheckpointIds]);

  const resultByBib = useMemo(() => {
    const map = new Map<string, RunnerResult>();
    for (const r of results || []) {
      map.set(normalizeScanValue(r.bibNumber), r);
    }
    return map;
  }, [results]);

  const fallbackStartedBibs = useMemo(() => {
    if (resolvedStartIds.size === 0) return new Set<string>();
    const set = new Set<string>();
    for (const read of chipReads) {
      if (resolvedStartIds.has(read.checkpointId)) {
        set.add(normalizeScanValue(read.bibNumber));
      }
    }
    return set;
  }, [chipReads, resolvedStartIds]);

  const fallbackCheckedInBibs = useMemo(() => {
    if (!checkInCheckpointId) return new Set<string>();
    const set = new Set<string>();
    for (const read of chipReads) {
      if (read.checkpointId === checkInCheckpointId) {
        set.add(normalizeScanValue(read.bibNumber));
      }
    }
    return set;
  }, [chipReads, checkInCheckpointId]);

  const getRunnerStartStatus = (runner: RunnerProfile): NonNullable<RunnerResult['startStatus']> => {
    const bibKey = normalizeScanValue(runner.bibNumber);
    const computed = resultByBib.get(bibKey);
    if (computed?.startStatus) return computed.startStatus;
    if (fallbackStartedBibs.has(bibKey)) return 'scanned';
    if (fallbackCheckedInBibs.has(bibKey)) return 'corral-fallback';
    return 'pending';
  };

  // Free Slots must leave with their matching entry-category wave.  Grouping
  // by the timing wave (rather than display division) prevents a separate
  // Free Slots gun-start button and makes all runners share one official time.
  const distanceGroups = useMemo(() => {
    const groups = new Map<string, RunnerProfile[]>();
    runnerProfiles.forEach((runner) => {
      const wave = runnerWaveLabel(runner);
      const runners = groups.get(wave) || [];
      runners.push(runner);
      groups.set(wave, runners);
    });
    return Array.from(groups.entries())
      .map(([distance, runners]) => ({
        distance,
        runners: runners.sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true })),
      }))
      .sort((a, b) => a.distance.localeCompare(b.distance));
  }, [runnerProfiles]);
  const summaryCounts = useMemo(() => {
    let scanned = 0;
    let corral = 0;
    let courseFallback = 0;
    for (const runner of runnerProfiles) {
      const status = getRunnerStartStatus(runner);
      if (status === 'scanned') scanned += 1;
      else if (status === 'corral-fallback') corral += 1;
      else if (status === 'course-fallback') courseFallback += 1;
    }
    return { scanned, corral, courseFallback };
  }, [runnerProfiles, resultByBib, fallbackStartedBibs, fallbackCheckedInBibs]);

  const scopedChecklistStats = useMemo(() => {
    const scopedGroups = distanceGroups.filter(
      (group) => rollCallDistanceFilter === 'all' || group.distance === rollCallDistanceFilter,
    );
    let total = 0;
    let started = 0;
    let corral = 0;
    let pending = 0;
    for (const group of scopedGroups) {
      for (const r of group.runners) {
        total += 1;
        const status = getRunnerStartStatus(r);
        if (status === 'scanned' || status === 'course-fallback') started += 1;
        else if (status === 'corral-fallback') corral += 1;
        else pending += 1;
      }
    }
    return { total, started, corral, pending };
  }, [distanceGroups, rollCallDistanceFilter, resultByBib, fallbackStartedBibs, fallbackCheckedInBibs]);

  const visibleChecklistGroups = useMemo(() => {
    const term = rollCallSearch.trim().toUpperCase().replace(/^#/, '');
    return distanceGroups
      .filter((group) => rollCallDistanceFilter === 'all' || group.distance === rollCallDistanceFilter)
      .map((group) => {
        let groupStarted = 0;
        const corralRunners: RunnerProfile[] = [];
        for (const r of group.runners) {
          const status = getRunnerStartStatus(r);
          if (status === 'scanned') groupStarted += 1;
          else if (status === 'corral-fallback') corralRunners.push(r);
        }
        const filteredRunners = group.runners.filter((r) => {
          const matchesSearch = !term
            || r.bibNumber.toUpperCase().includes(term)
            || runnerTimingName(r).toUpperCase().includes(term);
          if (!matchesSearch) return false;
          if (statusFilter === 'all') return true;
          const status = getRunnerStartStatus(r);
          if (statusFilter === 'started') return status === 'scanned' || status === 'course-fallback';
          if (statusFilter === 'corral') return status === 'corral-fallback';
          return status === 'pending';
        });
        return {
          distance: group.distance,
          totalCount: group.runners.length,
          groupStarted,
          corralRunners,
          runners: filteredRunners,
        };
      })
      .filter((group) => group.runners.length > 0);
  }, [distanceGroups, rollCallDistanceFilter, rollCallSearch, statusFilter, resultByBib, fallbackStartedBibs, fallbackCheckedInBibs]);

  const persistWaveAction = async (
    distance: string,
    action: 'start' | 'reset',
    startedAt?: string,
    skipOptimisticUpdate = false,
  ) => {
    if (!skipOptimisticUpdate) {
      onWaveUpdate?.(distance, action, startedAt);
    }
    void authenticatedFetch('/api/wave-starts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raceId: race.id, distance, action, ...(startedAt ? { startedAt } : {}) }),
    }).catch(() => undefined);

    const raceRef = doc(db, 'races', race.id);
    const waveStartTimes = { ...(race.waveStartTimes || {}) };
    if (action === 'start' && startedAt) {
      waveStartTimes[distance] = startedAt;
      delete waveStartTimes[`${distance} Free Slots`];
      // Only include gunStartTime on first wave so multi-wave updates satisfy firestore.rules.
      await updateDoc(raceRef, {
        waveStartTimes,
        ...(!race.gunStartTime ? { gunStartTime: startedAt } : {}),
      });
    } else {
      delete waveStartTimes[distance];
      delete waveStartTimes[`${distance} Free Slots`];
      await updateDoc(raceRef, {
        waveStartTimes,
        ...(Object.keys(waveStartTimes).length === 0 ? { gunStartTime: '' } : {}),
      });
    }
  };

  const handleStartWave = async (distance: string) => {
    if (race.completedAt) {
      notify({
        tone: 'info',
        title: 'Race timing is closed',
        message: 'Reopen timing before starting another wave.',
      });
      return;
    }
    setSettingDistance(distance);
    const startedAt = new Date().toISOString();
    // Apply wave start time before arming so replayed WAL crossings evaluate against the live gun time.
    onWaveUpdate?.(distance, 'start', startedAt);
    // Open the scan station immediately with the exact gun anchor so trailing
    // crossings are replayed from the WAL while Firestore sync queues safely.
    onOpenStartScanner(distance, startedAt);
    try {
      await persistWaveAction(distance, 'start', startedAt, true);
    } catch (err: any) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      notify({ tone: 'error', title: 'Start wave failed', message: err.message || `Failed to start the ${distance} clock.` });
    } finally {
      setSettingDistance(null);
    }
  };

  const handleStartCorralGroup = async (
    distance: string,
    waveStartIso: string,
    corralRunners: RunnerProfile[],
  ) => {
    if (!onStartCorralRunners || corralRunners.length === 0 || startingCorralDistance) return;
    const approved = await confirm({
      title: `Start ${corralRunners.length} ${distance} runner${corralRunners.length === 1 ? '' : 's'} in corral?`,
      message: `Marks ${corralRunners.length} corral-checked-in runner${corralRunners.length === 1 ? '' : 's'} as Started at the ${distance} gun time (${formatClockTime(waveStartIso)}). Any RFID crossing recovered later will still upgrade them to chip time.`,
      confirmLabel: `Start ${corralRunners.length} at gun time`,
      cancelLabel: 'Cancel',
    });
    if (!approved) return;
    setStartingCorralDistance(distance);
    try {
      await onStartCorralRunners(distance, waveStartIso, corralRunners);
    } finally {
      setStartingCorralDistance(null);
    }
  };

  const handleStartSingleRunner = async (
    distance: string,
    waveStartIso: string,
    runner: RunnerProfile,
  ) => {
    if (!onStartCorralRunners || startingSingleKey) return;
    const rowKey = `${runner.uid}_${runner.bibNumber}`;
    setStartingSingleKey(rowKey);
    try {
      await onStartCorralRunners(distance, waveStartIso, [runner]);
    } finally {
      setStartingSingleKey(null);
    }
  };

  const handleRecoverWindow = async (distance: string, waveStartIso: string) => {
    if (!onRecoverStartWindow || recoveringDistance) return;
    setRecoveringDistance(distance);
    try {
      await onRecoverStartWindow(distance, waveStartIso);
    } finally {
      setRecoveringDistance(null);
    }
  };

  const handleResetWave = async (distance: string) => {
    const approved = await confirm({
      title: `Reset ${distance} gun time?`,
      message: 'Only reset the wave clock before runners leave the start line. Existing individual chip starts remain intact.',
      confirmLabel: 'Reset gun time',
      cancelLabel: 'Keep gun time',
      destructive: true,
    });
    if (!approved) return;
    setSettingDistance(distance);
    try {
      await persistWaveAction(distance, 'reset');
      notify({ tone: 'info', title: `${distance} clock reset`, message: 'The wave gun start time was cleared.' });
    } catch (err: any) {
      notify({ tone: 'error', title: 'Reset failed', message: err.message || `Failed to reset the ${distance} clock.` });
    } finally {
      setSettingDistance(null);
    }
  };

  const openGunTimeEditor = (distance: string) => {
    setGunTimeInput(toLocalDateTimeInputValue(getWaveStartTime(race, distance), race.date));
    setEditingGunTimeDistance(distance);
  };

  const handleSaveGunTime = async (distance: string) => {
    const parsedTime = new Date(gunTimeInput);
    if (!gunTimeInput || Number.isNaN(parsedTime.getTime())) {
      notify({ tone: 'error', title: 'Gun time required', message: 'Enter the verified gun start date and time first.' });
      return;
    }
    const approved = await confirm({
      title: `Save official ${distance} gun time?`,
      message: `Sets ${formatDateTime(parsedTime)} as the official ${distance} gun time. Finishers without an individual Start read will recalculate using this time.`,
      confirmLabel: 'Save gun time',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSettingDistance(distance);
    try {
      const startedAt = parsedTime.toISOString();
      await persistWaveAction(distance, 'start', startedAt);
      setEditingGunTimeDistance(null);
      setGunTimeInput('');
      notify({ tone: 'success', title: `${distance} gun time saved`, message: formatDateTime(parsedTime) });
    } catch (err: any) {
      notify({ tone: 'error', title: 'Save failed', message: err.message || `Failed to save the ${distance} gun time.` });
    } finally {
      setSettingDistance(null);
    }
  };

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Start Line Checklist */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
              <ListChecks className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Who's In The Race
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1">Post-gun Start mat scans, corral check-ins, and gun-fallback status update live.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full tabular-nums">
            <span className="text-xs font-mono font-semibold text-[var(--text-primary)]">{summaryCounts.scanned} / {runnerProfiles.length} started</span>
            {summaryCounts.corral > 0 && (
              <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-sky-500/10 border border-sky-700/30 text-sky-700 dark:text-sky-300">
                {summaryCounts.corral} in corral
              </span>
            )}
            {summaryCounts.courseFallback > 0 && (
              <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-700/30 text-amber-800 dark:text-amber-300">
                {summaryCounts.courseFallback} on course (gun)
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 shrink-0">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <input
              type="search"
              value={rollCallSearch}
              onChange={(event) => setRollCallSearch(event.target.value)}
              placeholder="Search name or bib"
              className="w-full min-h-11 glass-inset pl-9 pr-3 py-2 text-xs font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
            />
          </div>
          {distanceGroups.length > 1 && (
            <Select
              aria-label="Filter start checklist by wave"
              value={rollCallDistanceFilter}
              onChange={setRollCallDistanceFilter}
              surface="inset"
              size="md"
              className="w-full sm:w-auto sm:min-w-[150px] shrink-0"
              triggerClassName="text-xs"
              options={[
                { value: 'all', label: 'All waves' },
                ...distanceGroups.map((group) => ({ value: group.distance, label: group.distance })),
              ]}
            />
          )}
        </div>

        <div role="group" aria-label="Filter start checklist by status" className="flex flex-wrap gap-2 shrink-0">
          {([
            ['all', `All (${scopedChecklistStats.total})`],
            ['started', `Started (${scopedChecklistStats.started})`],
            ['corral', `In corral (${scopedChecklistStats.corral})`],
            ['pending', `Pending (${scopedChecklistStats.pending})`],
          ] as const).map(([value, label]) => {
            const active = statusFilter === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(value)}
                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                  active
                    ? 'border-red-700 bg-red-700 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="space-y-4 max-h-[28rem] overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
          {resolvedStartIds.size === 0 ? (
            <p className="text-xs font-semibold text-red-700 dark:text-red-400 py-2">This race has no Start checkpoint configured yet. Add one in Race Setup first.</p>
          ) : distanceGroups.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-2">No runners registered yet.</p>
          ) : visibleChecklistGroups.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-2">No runners match your filter.</p>
          ) : (
            visibleChecklistGroups.map((group) => {
              const waveStartTime = getWaveStartTime(race, group.distance);
              const canMarkGroupStarted = Boolean(waveStartTime) && !race.completedAt && can('timing.scan') && Boolean(onStartCorralRunners);
              return (
                <div key={group.distance} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 sticky top-0 bg-[var(--surface-card)] py-1 z-10 border-b border-[var(--border-default)]">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">{group.distance}</h4>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
                        {group.groupStarted}/{group.totalCount} started{group.corralRunners.length > 0 ? ` · ${group.corralRunners.length} in corral` : ''}
                      </span>
                      {canMarkGroupStarted && group.corralRunners.length > 0 && waveStartTime && (
                        <button
                          type="button"
                          onClick={() => void handleStartCorralGroup(group.distance, waveStartTime, group.corralRunners)}
                          disabled={startingCorralDistance === group.distance}
                          className="min-h-11 px-3 rounded-xl border border-sky-700/35 bg-sky-500/10 text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300 hover:bg-sky-700 hover:text-white disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          {startingCorralDistance === group.distance ? 'Starting...' : `Start ${group.corralRunners.length} in corral`}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="space-y-2">
                    {group.runners.map((r) => {
                      const status = getRunnerStartStatus(r);
                      const rowKey = `${r.uid}_${r.bibNumber}`;
                      const showSingleStartButton = canMarkGroupStarted && (status === 'corral-fallback' || status === 'pending');
                      const rowClass = status === 'scanned'
                        ? 'bg-emerald-500/10 border-emerald-700/25'
                        : status === 'course-fallback'
                          ? 'bg-amber-500/10 border-amber-700/30'
                          : status === 'corral-fallback'
                            ? 'bg-sky-500/10 border-sky-700/30'
                            : 'glass-inset border-transparent';
                      const statusLabel = status === 'scanned'
                        ? 'Started'
                        : status === 'course-fallback'
                          ? 'On course (gun)'
                          : status === 'corral-fallback'
                            ? 'In corral'
                            : 'Pending';
                      const statusTextClass = status === 'scanned'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : status === 'course-fallback'
                          ? 'text-amber-800 dark:text-amber-300'
                          : status === 'corral-fallback'
                            ? 'text-sky-700 dark:text-sky-300'
                            : 'text-[var(--text-secondary)]';
                      return (
                        <div key={rowKey} className={`flex items-center justify-between px-3 py-3 text-xs gap-2 rounded-xl border ${rowClass}`}>
                          {status === 'scanned' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                          ) : status === 'course-fallback' ? (
                            <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" aria-hidden="true" />
                          ) : status === 'corral-fallback' ? (
                            <ShieldCheck className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0" aria-hidden="true" />
                          ) : (
                            <Circle className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                          )}
                          <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
                          <span className="min-w-0 flex-1 truncate text-[var(--text-primary)] font-semibold">{runnerTimingName(r)}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`text-xs font-semibold uppercase tracking-wider shrink-0 ${statusTextClass}`}>
                              {statusLabel}
                            </span>
                            {showSingleStartButton && waveStartTime && (
                              <button
                                type="button"
                                aria-label={`Mark ${runnerTimingName(r)} bib ${r.bibNumber} started at gun time`}
                                onClick={() => void handleStartSingleRunner(group.distance, waveStartTime, r)}
                                disabled={startingSingleKey === rowKey || startingCorralDistance === group.distance}
                                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-700 hover:bg-red-700 hover:text-white disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                              >
                                {startingSingleKey === rowKey ? 'Saving...' : 'Mark started'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Right 36% Desktop / Top Mobile: Distance Wave Start Controls */}
      <section className="order-1 lg:order-2 glass-panel p-4 flex flex-col gap-3 lg:min-h-0 lg:h-full">
        <div className="shrink-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
            <PlayCircle className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Distance Wave Starts
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-1">Fire each wave when runners leave the start line. Free Slots inherit their matching division's gun clock.</p>
        </div>

        <div className="space-y-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
          {distanceGroups.length === 0 && <p className="text-xs text-[var(--text-secondary)]">Wave controls appear once runners are registered.</p>}
          {distanceGroups.map((group) => {
            const waveStartTime = getWaveStartTime(race, group.distance);
            const settingThisWave = settingDistance === group.distance;
            const editingThisWave = editingGunTimeDistance === group.distance;
            const waveCorralRunners = group.runners.filter((r) => getRunnerStartStatus(r) === 'corral-fallback');
            return (
              <div key={group.distance} className="glass-inset px-4 py-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold font-display text-[var(--text-primary)]">{group.distance}</span>
                  {waveStartTime ? <LiveClock gunStartTime={waveStartTime} /> : <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Not started</span>}
                </div>

                {editingThisWave ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">Verified official gun time</label>
                    <input
                      type="datetime-local"
                      step="0.001"
                      value={gunTimeInput}
                      onChange={(event) => setGunTimeInput(event.target.value)}
                      disabled={!!settingDistance}
                      className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-amber-500/50 disabled:opacity-60"
                    />
                    <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{gunTimeInput ? formatClockTime(new Date(gunTimeInput)) : '--'}</p>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">Applies to finishers without an individual Start read. Chip-start times stay unchanged.</p>
                    <div className="flex gap-2">
                      <button hidden={!can('timing.reset')} type="button" onClick={() => void handleSaveGunTime(group.distance)} disabled={!!settingDistance} className="flex-1 min-h-11 rounded-xl bg-amber-500 hover:bg-amber-400 px-3 text-xs font-semibold uppercase tracking-wider text-black disabled:opacity-60">
                        {settingThisWave ? 'Saving...' : 'Save gun time'}
                      </button>
                      <button type="button" onClick={() => { setEditingGunTimeDistance(null); setGunTimeInput(''); }} disabled={!!settingDistance} className="min-h-11 rounded-xl border border-[var(--border-default)] glass-inset px-3 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] disabled:opacity-60">Cancel</button>
                    </div>
                  </div>
                ) : waveStartTime ? (
                  <div className="space-y-3">
                    <p className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">Gun fired: {formatClockTime(waveStartTime)}</p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenStartScanner(group.distance, waveStartTime)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 hover:bg-emerald-700 hover:text-white disabled:opacity-50 transition-colors"
                      >
                        Arm Start RFID
                      </button>
                      {onRecoverStartWindow && !race.completedAt && (
                        <button
                          type="button"
                          onClick={() => void handleRecoverWindow(group.distance, waveStartTime)}
                          disabled={!!settingDistance || recoveringDistance === group.distance}
                          className="min-h-11 px-3 rounded-xl border border-sky-700/35 bg-sky-500/10 text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300 hover:bg-sky-700 hover:text-white disabled:opacity-50 flex items-center gap-2 transition-colors"
                        >
                          {recoveringDistance === group.distance ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <History className="w-3.5 h-3.5" aria-hidden="true" />}
                          {recoveringDistance === group.distance ? 'Recovering...' : 'Recover Start Window'}
                        </button>
                      )}
                      {onStartCorralRunners && !race.completedAt && can('timing.scan') && waveCorralRunners.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleStartCorralGroup(group.distance, waveStartTime, waveCorralRunners)}
                          disabled={!!settingDistance || startingCorralDistance === group.distance}
                          className="min-h-11 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-xs font-semibold uppercase tracking-wider text-white disabled:opacity-50 flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          {startingCorralDistance === group.distance ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />}
                          {startingCorralDistance === group.distance ? 'Starting...' : `Start ${waveCorralRunners.length} in corral (gun)`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openGunTimeEditor(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-amber-700/35 bg-amber-500/10 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 hover:bg-amber-500 hover:text-black disabled:opacity-50 transition-colors"
                      >
                        Correct gun time
                      </button>
                      <button
                        hidden={!can('timing.reset')}
                        type="button"
                        onClick={() => void handleResetWave(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-red-600/35 bg-red-600/10 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-50 flex items-center gap-2 transition-colors"
                      >
                        {settingThisWave ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />} Reset
                      </button>
                    </div>
                  </div>
                ) : race.completedAt ? (
                  <button
                    type="button"
                    onClick={() => openGunTimeEditor(group.distance)}
                    disabled={!!settingDistance}
                    className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-black bg-amber-500 hover:bg-amber-400 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    Set official gun time
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleStartWave(group.distance)}
                    disabled={!!settingDistance}
                    className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    {settingThisWave ? <RefreshCw className="w-4 h-4 animate-spin" /> : <PlayCircle className="w-4 h-4" />} {settingThisWave ? 'Starting...' : `Start ${group.distance} & Arm RFID`}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
