import { useMemo, useState } from 'react';
import { QrCode, CheckCircle2, Circle, Smartphone, Search, UserCheck } from 'lucide-react';
import { useAccess } from '../../lib/access';
import {
  buildCheckInReadMap,
  buildCheckInRosterGroups,
  buildDistanceCheckInSummaries,
  normalizeCheckInBib,
  type CheckInStatusFilter,
} from '../../lib/mobileCheckIn';
import { formatClockTime } from '../../lib/preciseTime';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerEntryCategory } from '../../lib/raceEntry';
import QrScannerModal from '../QrScannerModal';
import DialogSurface from '../ui/DialogSurface';
import { ChipRead, Race, RunnerProfile } from '../../types';
import { ScanFeedback, normalizeScanValue, runnerTimingName } from './timingConsoleHelpers';

interface MobileCheckInPanelProps {
  raceId: string;
  raceName: string;
  raceDistances?: Race['distances'];
  runners: RunnerProfile[];
  chipReads: ChipRead[];
  checkInCheckpoint?: Race['checkpoints'][number];
  checkedInCount: number;
  raceCompleted: boolean;
  checkingBib: string | null;
  feedback: ScanFeedback | null;
  onCheckIn: (runner: RunnerProfile) => Promise<void>;
}

export function MobileCheckInPanel({
  raceId,
  raceName,
  raceDistances,
  runners,
  chipReads,
  checkInCheckpoint,
  checkedInCount,
  raceCompleted,
  checkingBib,
  feedback,
  onCheckIn,
}: MobileCheckInPanelProps) {
  const { can } = useAccess();
  const [search, setSearch] = useState('');
  const [distanceFilter, setDistanceFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<CheckInStatusFilter>('all');
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrScanError, setQrScanError] = useState('');
  const [pendingQrRunner, setPendingQrRunner] = useState<RunnerProfile | null>(null);
  const normalizedSearch = normalizeScanValue(search);

  const checkInReadByBib = useMemo(
    () => buildCheckInReadMap(chipReads, checkInCheckpoint?.id),
    [chipReads, checkInCheckpoint?.id],
  );
  const runnerByBib = useMemo(
    () => new Map(runners.map((runner) => [normalizeCheckInBib(runner.bibNumber), runner])),
    [runners],
  );

  const distanceSummaries = useMemo(
    () => buildDistanceCheckInSummaries(runners, checkInReadByBib, raceDistances),
    [runners, checkInReadByBib, raceDistances],
  );

  const effectiveDistanceFilter = useMemo(
    () => (distanceFilter === 'all' || distanceSummaries.some((d) => d.distance === distanceFilter) ? distanceFilter : 'all'),
    [distanceFilter, distanceSummaries],
  );

  const overallCheckedIn = useMemo(
    () => distanceSummaries.reduce((sum, summary) => sum + summary.checkedIn, 0),
    [distanceSummaries],
  );
  const overallNotCheckedIn = Math.max(0, runners.length - overallCheckedIn);

  const activeScope = useMemo(() => {
    if (effectiveDistanceFilter !== 'all') {
      const match = distanceSummaries.find((summary) => summary.distance === effectiveDistanceFilter);
      if (match) {
        return {
          label: match.distance,
          total: match.total,
          checkedIn: match.checkedIn,
          notCheckedIn: match.notCheckedIn,
          progressPct: match.progressPct,
        };
      }
    }
    const total = runners.length;
    const checked = runners.length > 0 ? overallCheckedIn : checkedInCount;
    const progressPct = total > 0 ? Math.round((checked / total) * 100) : 0;
    return {
      label: 'All distances',
      total,
      checkedIn: checked,
      notCheckedIn: overallNotCheckedIn,
      progressPct,
    };
  }, [effectiveDistanceFilter, distanceSummaries, runners.length, overallCheckedIn, overallNotCheckedIn, checkedInCount]);

  const rosterGroups = useMemo(
    () =>
      buildCheckInRosterGroups({
        runners,
        checkInReadByBib,
        distanceFilter: effectiveDistanceFilter,
        statusFilter,
        raceDistances,
      }),
    [runners, checkInReadByBib, effectiveDistanceFilter, statusFilter, raceDistances],
  );

  const results = useMemo(() => {
    if (!normalizedSearch) return [];
    return runners
      .filter((runner) => {
        if (isUnnamedFreeSlot(runner)) return normalizeScanValue(runner.bibNumber).includes(normalizedSearch);
        const memberNames = (runner.teamMembers || []).join(' ');
        return normalizeScanValue(runner.bibNumber).includes(normalizedSearch)
          || normalizeScanValue(`${runner.fullName} ${memberNames}`).includes(normalizedSearch);
      })
      .sort((a, b) => {
        const aExact = normalizeScanValue(a.bibNumber) === normalizedSearch ? -1 : 0;
        const bExact = normalizeScanValue(b.bibNumber) === normalizedSearch ? -1 : 0;
        return aExact - bExact || a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true });
      })
      .slice(0, 15);
  }, [normalizedSearch, runners]);

  const recentCheckIns = useMemo(() => chipReads
    .filter((read) => read.checkpointId === checkInCheckpoint?.id)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 6), [checkInCheckpoint?.id, chipReads]);

  const handleCheckInQr = async (text: string): Promise<boolean> => {
    const parts = text.trim().split('|');
    if (parts[0] !== 'RPCHIPv1') {
      setQrScanError('This is not a RacePulsePH race bib QR code.');
      return false;
    }
    if (parts[1] !== raceId) {
      setQrScanError('This race bib belongs to a different event.');
      return false;
    }
    const bibNumber = normalizeCheckInBib(parts[2] || '');
    const runner = runnerByBib.get(bibNumber);
    if (!runner) {
      setQrScanError(`Bib ${bibNumber || 'unknown'} is not in this race roster.`);
      return false;
    }
    setQrScanError('');
    setSearch(runner.bibNumber);
    setShowQrScanner(false);
    setPendingQrRunner(runner);
    return true;
  };

  const confirmQrCheckIn = async () => {
    if (!pendingQrRunner) return;
    await onCheckIn(pendingQrRunner);
    setPendingQrRunner(null);
  };

  const canCheckInRunner = Boolean(checkInCheckpoint) && can('timing.scan') && !raceCompleted;

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] lg:grid-rows-[auto_minmax(0,1fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Top Mobile / Right Top Desktop: QR Scan & Quick Lookup */}
      <section className="order-1 lg:col-start-2 lg:row-start-1 flex flex-col gap-3">
        {!checkInCheckpoint ? (
          <div className="glass-panel p-4 text-sm font-semibold text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-700/30">
            Add a Check-In checkpoint in Race Setup first. This tool records attendance only and never creates a split time.
          </div>
        ) : (
          <div className="glass-panel p-4 space-y-3">
            <button
              hidden={!can('timing.scan')}
              type="button"
              onClick={() => { setQrScanError(''); setShowQrScanner(true); }}
              disabled={raceCompleted}
              className="w-full min-h-12 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-white transition-colors flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <QrCode className="w-4 h-4" aria-hidden="true" /> Scan race bib QR
            </button>

            <div className="relative">
              <label className="sr-only" htmlFor="mobile-checkin-search">Search runner</label>
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
              <input
                id="mobile-checkin-search"
                type="search"
                inputMode="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search bib or runner name"
                autoComplete="off"
                className="w-full min-h-12 rounded-xl glass-inset pl-10 pr-4 py-3 text-sm font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60"
              />
            </div>

            {feedback && (
              <p
                role="status"
                className={`text-xs font-semibold px-3 py-3 rounded-xl border ${
                  feedback.type === 'success'
                    ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-700/25'
                    : feedback.type === 'warning'
                      ? 'text-amber-800 dark:text-amber-300 bg-amber-500/10 border-amber-700/30'
                      : 'text-red-700 dark:text-red-400 bg-red-500/10 border-red-700/25'
                }`}
              >
                {feedback.type === 'success' ? 'Check-in saved' : feedback.type === 'warning' ? 'Notice' : 'Issue'}: <span className="font-normal">{feedback.text}</span>
              </p>
            )}

            {search.trim() && (
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {results.length === 0 ? (
                  <p className="text-center text-xs text-[var(--text-secondary)] py-4">No runner matches "{search}".</p>
                ) : results.map((runner) => {
                  const alreadyCheckedIn = checkInReadByBib.has(normalizeCheckInBib(runner.bibNumber));
                  const isBusy = checkingBib === runner.bibNumber;
                  return (
                    <div
                      key={`${runner.uid}_${runner.bibNumber}`}
                      className={`rounded-xl border p-3 flex items-center gap-3 ${
                        alreadyCheckedIn
                          ? 'border-emerald-700/30 bg-emerald-500/10'
                          : 'glass-inset border-[var(--border-default)]'
                      }`}
                    >
                      <span className="shrink-0 font-mono font-semibold text-xs text-[var(--text-primary)]">#{runner.bibNumber}</span>
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-sm text-[var(--text-primary)] truncate">{runnerTimingName(runner)}</p>
                        <p className="text-xs text-[var(--text-secondary)] truncate">
                          {runner.distance}{isUnnamedFreeSlot(runner) ? ' · Free Slot' : runner.entryCategory ? ` · ${entryCategoryLabels[runner.entryCategory] || runner.entryCategory}` : ''}
                        </p>
                      </div>
                      {alreadyCheckedIn ? (
                        <span className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Done
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={raceCompleted || !!checkingBib}
                          onClick={() => { void onCheckIn(runner); }}
                          aria-label={`Check in ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                          className="shrink-0 min-h-11 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-4 text-xs font-semibold uppercase tracking-wider text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          {isBusy ? 'Saving...' : <span className="inline-flex items-center gap-2"><UserCheck className="w-4 h-4" aria-hidden="true" /> Check in</span>}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Middle Mobile / Left Full-Height Desktop: Attendance by Distance */}
      <section className="order-2 lg:col-start-1 lg:row-start-1 lg:row-span-2 flex flex-col glass-panel overflow-hidden lg:min-h-0">
        <div className="px-4 py-3 bg-zinc-950 text-white border-b border-white/10 shrink-0 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-red-400 flex items-center gap-2">
                <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" /> Attendance Check-In
              </p>
              <p className="text-xs text-white/75 mt-1 truncate">
                {raceName}{checkInCheckpoint ? ` · ${checkInCheckpoint.label}` : ''}
              </p>
            </div>
            <div className="shrink-0 text-right rounded-xl border border-white/15 bg-white/5 px-3 py-2 tabular-nums">
              <div>
                <span className="font-mono font-semibold text-lg text-white">{activeScope.checkedIn}</span>
                <span className="text-xs text-white/75 ml-1">/ {activeScope.total}</span>
              </div>
              <p className="text-xs text-white/75">
                {effectiveDistanceFilter === 'all'
                  ? `${activeScope.notCheckedIn} not checked in`
                  : `${activeScope.label} · ${activeScope.notCheckedIn} left`}
              </p>
            </div>
          </div>
          <div
            role="progressbar"
            aria-valuenow={activeScope.progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Check-in progress for ${activeScope.label}`}
            className="h-2 rounded-full bg-white/10 overflow-hidden"
          >
            <div className="h-full rounded-full bg-red-600 transition-[width] duration-200" style={{ width: `${activeScope.progressPct}%` }} />
          </div>
        </div>

        <div className="px-4 py-3 border-b border-[var(--border-default)] bg-[var(--surface-card)] space-y-2 shrink-0">
          {distanceSummaries.length > 0 && (
            <div role="group" aria-label="Filter attendance by distance" className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={effectiveDistanceFilter === 'all'}
                onClick={() => setDistanceFilter('all')}
                className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors inline-flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                  effectiveDistanceFilter === 'all'
                    ? 'border-red-700 bg-red-700 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span>All</span>
                <span className="font-mono tabular-nums opacity-90">{overallCheckedIn}/{runners.length}</span>
              </button>
              {distanceSummaries.map((summary) => {
                const active = effectiveDistanceFilter === summary.distance;
                return (
                  <button
                    key={summary.distance}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDistanceFilter(summary.distance)}
                    className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors inline-flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      active
                        ? 'border-red-700 bg-red-700 text-white'
                        : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <span>{summary.distance}</span>
                    <span className="font-mono tabular-nums">{summary.checkedIn}/{summary.total}</span>
                    <span className={`font-normal tabular-nums ${active ? 'text-white/85' : 'text-[var(--text-secondary)]'}`}>
                      {summary.notCheckedIn === 0 ? 'All in' : `${summary.notCheckedIn} left`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div role="group" aria-label="Filter runners by check-in status" className="flex flex-wrap gap-2">
            {([
              ['all', `All (${activeScope.total})`],
              ['checked-in', `Checked in (${activeScope.checkedIn})`],
              ['not-checked-in', `Not checked in (${activeScope.notCheckedIn})`],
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
        </div>

        <div className="p-4 space-y-4 max-h-[28rem] overflow-y-auto lg:flex-1 lg:min-h-0 lg:max-h-none">
          {runners.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-3">No runners registered yet.</p>
          ) : rosterGroups.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-3">
              {statusFilter === 'checked-in'
                ? `No runners checked in for ${activeScope.label} yet.`
                : statusFilter === 'not-checked-in'
                  ? `Everyone in ${activeScope.label} is checked in.`
                  : 'No runners match the selected filters.'}
            </p>
          ) : (
            rosterGroups.map((group) => (
              <div key={group.distance} className="space-y-2">
                <div className="flex items-center justify-between gap-2 sticky top-0 bg-[var(--surface-card)] py-1 z-10 border-b border-[var(--border-default)]">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                    {group.distance}
                  </h3>
                  <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
                    {group.checkedIn}/{group.total} in · {group.notCheckedIn} left
                  </span>
                </div>
                <ul role="list" className="space-y-2">
                  {group.entries.map((entry) => {
                    const { runner, checkedIn, checkInRead } = entry;
                    const entryCategory = runnerEntryCategory(runner);
                    const detailLabel = isUnnamedFreeSlot(runner)
                      ? 'Free Slot'
                      : entryCategory !== 'solo'
                        ? entryCategoryLabels[entryCategory] || entryCategory
                        : '';
                    const isBusy = checkingBib === runner.bibNumber;
                    return (
                      <li
                        key={`${runner.uid}_${runner.bibNumber}`}
                        className={`rounded-xl border px-3 py-3 flex items-center gap-3 ${
                          checkedIn
                            ? 'border-emerald-700/30 bg-emerald-500/10'
                            : 'glass-inset border-[var(--border-default)]'
                        }`}
                      >
                        {checkedIn ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Circle className="w-4 h-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                        )}
                        <span className="font-mono font-semibold text-xs text-[var(--text-primary)] w-16 shrink-0">
                          #{runner.bibNumber}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
                            {runnerTimingName(runner)}
                          </p>
                          {detailLabel && (
                            <p className="text-xs text-[var(--text-secondary)] truncate">{detailLabel}</p>
                          )}
                        </div>
                        {checkedIn ? (
                          <div className="shrink-0 text-right">
                            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Checked in</p>
                            {checkInRead && (
                              <p className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                                {formatClockTime(checkInRead.timestamp)}
                              </p>
                            )}
                          </div>
                        ) : canCheckInRunner ? (
                          <div className="shrink-0 flex items-center gap-2">
                            <span className="hidden sm:inline text-xs font-semibold text-[var(--text-secondary)]">
                              Not checked in
                            </span>
                            <button
                              type="button"
                              disabled={!!checkingBib}
                              onClick={() => { void onCheckIn(runner); }}
                              aria-label={`Check in ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                              className="min-h-11 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-3 text-xs font-semibold uppercase tracking-wider text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                            >
                              {isBusy ? 'Saving...' : 'Check in'}
                            </button>
                          </div>
                        ) : (
                          <span className="shrink-0 text-xs font-semibold text-[var(--text-secondary)]">
                            Not checked in
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Bottom Mobile / Right Bottom Desktop: Recent Check-Ins */}
      <section className="order-3 lg:col-start-2 lg:row-start-2 flex flex-col glass-panel overflow-hidden lg:min-h-0">
        <div className="px-4 py-3 border-b border-[var(--border-default)] flex items-center justify-between gap-2 shrink-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Recent check-ins
          </h3>
          <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">Live sync</span>
        </div>
        <div className="p-4 space-y-2 max-h-64 overflow-y-auto lg:flex-1 lg:min-h-0 lg:max-h-none">
          {recentCheckIns.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-3">No runners checked in yet.</p>
          ) : recentCheckIns.map((read) => {
            const matchedRunner = runnerByBib.get(normalizeCheckInBib(read.bibNumber));
            return (
              <div key={read.id} className="flex items-center gap-3 glass-inset px-3 py-3 rounded-xl">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {runnerTimingName(matchedRunner, read.bibNumber)}
                  </p>
                  {matchedRunner?.distance && (
                    <p className="text-xs text-[var(--text-secondary)] truncate">{matchedRunner.distance}</p>
                  )}
                </div>
                <span className="font-mono text-xs font-semibold text-[var(--text-secondary)] shrink-0">#{read.bibNumber}</span>
                <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums shrink-0">{formatClockTime(read.timestamp)}</span>
              </div>
            );
          })}
        </div>
      </section>

      {showQrScanner && (
        <QrScannerModal
          onClose={() => setShowQrScanner(false)}
          onScanSuccess={handleCheckInQr}
          successMessage=""
          errorMessage={qrScanError}
          title="Mobile Race Bib Scanner"
          subtitle="SCAN TO CHECK IN"
          instructions="Point the phone camera at the QR code printed on the runner's race bib. Review the runner details, then confirm their check-in."
        />
      )}

      {pendingQrRunner && (() => {
        const alreadyCheckedIn = checkInReadByBib.has(normalizeCheckInBib(pendingQrRunner.bibNumber));
        const isSaving = checkingBib === pendingQrRunner.bibNumber;
        const entry = runnerEntryCategory(pendingQrRunner);
        const emergencyContact = [pendingQrRunner.emergencyContactName, pendingQrRunner.emergencyContactPhone].filter(Boolean).join(' · ');
        return (
          <DialogSurface
            className="rp-confirm !max-w-lg"
            titleId="checkin-confirm-title"
            descriptionId="checkin-confirm-desc"
            onRequestClose={() => { if (!isSaving) setPendingQrRunner(null); }}
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] pb-3">
                <div>
                  <h3 id="checkin-confirm-title" className="font-display text-xl font-semibold text-[var(--text-primary)]">Confirm Runner</h3>
                  <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">Race bib verified</p>
                  <p id="checkin-confirm-desc" className="mt-1 text-xs text-[var(--text-secondary)]">Review the details before recording attendance.</p>
                </div>
                <span className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 font-mono text-sm font-semibold text-[var(--text-primary)]">
                  #{pendingQrRunner.bibNumber}
                </span>
              </div>

              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4">
                <p className="text-base font-semibold text-[var(--text-primary)]">{runnerTimingName(pendingQrRunner)}</p>
                <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                  {pendingQrRunner.distance} &bull; {entryCategoryLabels[entry]}
                </p>
              </div>

              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Race bib</dt><dd className="mt-1 font-mono font-semibold text-[var(--text-primary)]">#{pendingQrRunner.bibNumber}</dd></div>
                <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Category</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{entryCategoryLabels[entry]}</dd></div>
                {!isUnnamedFreeSlot(pendingQrRunner) && (
                  <>
                    <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Gender</dt><dd className="mt-1 font-semibold capitalize text-[var(--text-primary)]">{pendingQrRunner.gender}</dd></div>
                    <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Age</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.ageNotProvided ? 'Not provided' : pendingQrRunner.age}</dd></div>
                  </>
                )}
                {pendingQrRunner.shirtSize && <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Shirt size</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.shirtSize}</dd></div>}
                {pendingQrRunner.chipId && <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">RFID chip</dt><dd className="mt-1 truncate font-mono font-semibold text-[var(--text-primary)]">{pendingQrRunner.chipId}</dd></div>}
              </dl>

              {(pendingQrRunner.teamName || (pendingQrRunner.teamMembers?.length || 0) > 1) && (
                <div className="rounded-xl border border-[var(--border-default)] px-3 py-3 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Team / members</p>
                  <p className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.teamName || pendingQrRunner.teamMembers?.join(' · ')}</p>
                </div>
              )}

              {emergencyContact && (
                <div className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-3 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">Emergency contact</p>
                  <p className="mt-1 font-semibold text-[var(--text-primary)]">{emergencyContact}</p>
                </div>
              )}

              {alreadyCheckedIn && (
                <p className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-3 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  This runner is already checked in. No new attendance record will be added.
                </p>
              )}

              <div className="flex gap-2 pt-2 border-t border-[var(--border-default)]">
                <button
                  type="button"
                  onClick={() => setPendingQrRunner(null)}
                  disabled={isSaving}
                  className="min-h-11 flex-1 rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-55"
                >
                  {alreadyCheckedIn ? 'Close' : 'Cancel'}
                </button>
                {!alreadyCheckedIn && (
                  <button
                    type="button"
                    onClick={() => { void confirmQrCheckIn(); }}
                    disabled={raceCompleted || isSaving}
                    className="min-h-11 flex-[1.4] rounded-xl bg-red-700 hover:bg-red-600 px-4 text-xs font-semibold uppercase tracking-wider text-white disabled:opacity-55"
                  >
                    {isSaving ? 'Checking in...' : 'Confirm Check-In'}
                  </button>
                )}
              </div>
            </div>
          </DialogSurface>
        );
      })()}
    </div>
  );
}
