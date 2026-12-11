import { useEffect, useId, useMemo, useState } from 'react';
import { ChevronDown, Flag, FlaskConical, PackageCheck, Play, Radio, RotateCcw } from 'lucide-react';
import { isRunnerKitClaimed } from '../../lib/mobileCheckIn';
import { checkpointAppliesToDistance, checkpointType } from '../../lib/timing';
import type { Checkpoint, Race, RunnerProfile } from '../../types';
import { runnerTimingName } from './timingConsoleHelpers';

interface TestRaceSimulationBarProps {
  race: Race;
  runners: RunnerProfile[];
  orderedCheckpoints: Checkpoint[];
  busy: boolean;
  canReset: boolean;
  canToggleLiveHub: boolean;
  canManageKits: boolean;
  onSelectRunner?: (runner: RunnerProfile) => void;
  onFireGun: (runner: RunnerProfile | null, offsetMs: number) => Promise<void> | void;
  onToggleKitClaim: (runner: RunnerProfile) => Promise<void> | void;
  onSimulateScan: (runner: RunnerProfile, checkpoint: Checkpoint) => Promise<void> | void;
  onSimulateFullRun: (runner: RunnerProfile) => Promise<void> | void;
  onToggleLiveHub: () => Promise<void> | void;
  onResetTestRace: () => Promise<void> | void;
}

export function TestRaceSimulationBar({
  race,
  runners,
  orderedCheckpoints,
  busy,
  canReset,
  canToggleLiveHub,
  canManageKits,
  onFireGun,
  onToggleKitClaim,
  onSimulateScan,
  onSimulateFullRun,
  onToggleLiveHub,
  onResetTestRace,
}: TestRaceSimulationBarProps) {
  const selectId = useId();
  const [expanded, setExpanded] = useState(true);
  const [selectedBib, setSelectedBib] = useState<string>(() => runners[0]?.bibNumber || '');

  useEffect(() => {
    if (runners.length === 0) {
      setSelectedBib('');
      return;
    }
    if (!runners.some((r) => r.bibNumber === selectedBib)) {
      setSelectedBib(runners[0].bibNumber);
    }
  }, [runners, selectedBib]);

  const targetRunner = useMemo(
    () => runners.find((r) => r.bibNumber === selectedBib) || runners[0] || null,
    [runners, selectedBib],
  );

  const visibleCheckpoints = useMemo(() => {
    if (!targetRunner) return orderedCheckpoints;
    return orderedCheckpoints.filter((cp) => checkpointAppliesToDistance(cp, targetRunner.distance));
  }, [orderedCheckpoints, targetRunner]);

  const runnerKitClaimed = targetRunner ? isRunnerKitClaimed(targetRunner) : false;

  return (
    <section
      role="region"
      aria-label="Test Race Environment Simulation Controls"
      className="mx-0 lg:mx-4 mt-2 rounded-2xl border-2 border-amber-600/60 bg-amber-500/12 px-4 py-3 space-y-2.5 shrink-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-semibold text-black shrink-0">
            <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Test Race Environment</span>
          </span>
          <span className="text-xs font-semibold text-amber-950 dark:text-amber-200">
            This is a test race environment. It is only visible to assigned tester runners, organizers, and admins.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="min-h-10 px-3 rounded-lg border border-amber-700/40 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
          >
            <span>{expanded ? 'Hide Controls' : 'Show Controls'}</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          {canReset && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onResetTestRace()}
              className="min-h-10 px-3 rounded-lg border border-red-700/40 bg-[var(--surface-card)] hover:bg-red-700 hover:text-white text-xs font-semibold text-red-700 dark:text-red-300 inline-flex items-center gap-1.5 transition-colors disabled:opacity-55"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset Test Race</span>
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="pt-2.5 border-t border-amber-700/25 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <label htmlFor={selectId} className="text-xs font-semibold uppercase tracking-wider text-amber-950 dark:text-amber-200 shrink-0">
                Simulate runner:
              </label>
              {runners.length > 0 ? (
                <select
                  id={selectId}
                  value={targetRunner?.bibNumber || ''}
                  onChange={(e) => setSelectedBib(e.target.value)}
                  disabled={busy}
                  className="min-h-10 max-w-full rounded-lg border border-amber-700/40 bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  {runners.map((r) => (
                    <option key={`${r.uid}_${r.bibNumber}`} value={r.bibNumber}>
                      #{r.bibNumber} · {runnerTimingName(r)} ({r.distance || 'Open'})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs text-[var(--text-secondary)]">
                  No runners registered on this Test Race yet.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onFireGun(targetRunner, 0)}
                className="min-h-10 px-3 rounded-lg border border-emerald-700/40 bg-emerald-500/15 hover:bg-emerald-700 hover:text-white text-emerald-900 dark:text-emerald-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-55"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Fire Gun Now</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onFireGun(targetRunner, -10 * 60_000)}
                className="min-h-10 px-3 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-semibold text-[var(--text-primary)] transition-colors disabled:opacity-55"
              >
                Backdate Gun -10m
              </button>
              {canToggleLiveHub && (
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={Boolean(race.liveBroadcastEnabled)}
                  onClick={() => void onToggleLiveHub()}
                  className={`min-h-10 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-55 ${
                    race.liveBroadcastEnabled
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-amber-700/35 bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-emerald-600'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Live Hub: {race.liveBroadcastEnabled ? 'ON' : 'OFF'}</span>
                </button>
              )}
            </div>
          </div>

          {targetRunner && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-950 dark:text-amber-200 mr-1">
                Actions:
              </span>
              {canManageKits && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onToggleKitClaim(targetRunner)}
                  className={`min-h-10 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-55 ${
                    runnerKitClaimed
                      ? 'border-emerald-700/40 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200'
                      : 'border-amber-700/35 bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-amber-600'
                  }`}
                >
                  <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{runnerKitClaimed ? 'Undo Kit' : 'Claim Kit'}</span>
                </button>
              )}
              {visibleCheckpoints.map((cp) => {
                const idx = orderedCheckpoints.findIndex((item) => item.id === cp.id);
                const cpKind = checkpointType(cp, idx >= 0 ? idx : 0, orderedCheckpoints.length);
                return (
                  <button
                    key={cp.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void onSimulateScan(targetRunner, cp)}
                    className="min-h-10 px-3 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-300 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors disabled:opacity-55"
                  >
                    <Flag className="w-3 h-3" aria-hidden="true" />
                    <span>{cpKind === 'checkin' ? cp.label : `${cp.label} Scan`}</span>
                  </button>
                );
              })}
              <button
                type="button"
                disabled={busy || visibleCheckpoints.length === 0}
                onClick={() => void onSimulateFullRun(targetRunner)}
                className="min-h-10 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-55"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Simulate Full Run</span>
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
