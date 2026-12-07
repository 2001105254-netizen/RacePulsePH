import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Radio, Search, X } from 'lucide-react';
import { formatClockTime } from '../../lib/preciseTime';
import { isUnnamedFreeSlot } from '../../lib/raceEntry';
import { RunnerProfile } from '../../types';

export interface UnmatchedRfidEntry {
  id: string;
  epc: string;
  antenna: number;
  timestamp: string;
  receivedAt: string;
  checkpointId: string;
  checkpointLabel: string;
  bridgeEventId?: string;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;
}

interface UnmatchedChipsPanelProps {
  entries: UnmatchedRfidEntry[];
  runners: RunnerProfile[];
  canAssignChip: boolean;
  onAssignAndRecord: (entry: UnmatchedRfidEntry, runner: RunnerProfile) => Promise<void>;
  onDismiss: (entryId: string) => void;
}

export default function UnmatchedChipsPanel({
  entries,
  runners,
  canAssignChip,
  onAssignAndRecord,
  onDismiss,
}: UnmatchedChipsPanelProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);

  const matchingRunners = useMemo(() => {
    const q = searchTerm.trim().toUpperCase().replace(/^#/, '');
    if (!q) return runners.slice(0, 8);
    return runners
      .filter((r) =>
        r.bibNumber.toUpperCase().includes(q)
        || (r.fullName || '').toUpperCase().includes(q)
        || (r.chipId || '').toUpperCase().includes(q),
      )
      .slice(0, 8);
  }, [runners, searchTerm]);

  if (entries.length === 0) return null;

  const activeEntry = entries.find((e) => e.id === selectedEntryId) ?? entries[0];

  const handleAssign = async (runner: RunnerProfile) => {
    if (!activeEntry || busyEntryId) return;
    setBusyEntryId(activeEntry.id);
    try {
      await onAssignAndRecord(activeEntry, runner);
      setSearchTerm('');
      setSelectedEntryId(null);
    } finally {
      setBusyEntryId(null);
    }
  };

  return (
    <section
      aria-label="Unmatched RFID tag queue"
      className="glass-panel p-4 space-y-3 border border-amber-700/35 bg-amber-500/5 shrink-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-200">
            Unmatched RFID Reads ({entries.length})
          </h3>
        </div>
        <span className="text-xs font-mono text-[var(--text-secondary)] shrink-0">Keeps original cross time</span>
      </div>

      <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
        {entries.map((entry) => {
          const isSelected = activeEntry?.id === entry.id;
          return (
            <div
              key={entry.id}
              className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                isSelected
                  ? 'border-amber-600/60 bg-[var(--surface-card)]'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
              }`}
            >
              <button
                type="button"
                onClick={() => setSelectedEntryId(entry.id)}
                className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 rounded-lg"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Radio className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300 shrink-0" aria-hidden="true" />
                  <span className="font-mono text-xs font-semibold text-[var(--text-primary)] truncate">{entry.epc}</span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] font-mono tabular-nums mt-0.5 truncate">
                  {formatClockTime(entry.timestamp)} &bull; Ant {entry.antenna} &bull; {entry.checkpointLabel}
                </p>
              </button>
              <button
                type="button"
                onClick={() => onDismiss(entry.id)}
                aria-label={`Dismiss unmatched EPC ${entry.epc}`}
                className="min-w-11 min-h-11 rounded-xl border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      {activeEntry && (
        <div className="pt-2 border-t border-[var(--border-default)] space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={`Match runner for ${activeEntry.epc} (bib or name)...`}
              aria-label="Search runner to assign unmatched EPC"
              className="min-h-11 w-full glass-inset pl-9 pr-3 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60"
            />
          </div>

          <div className="max-h-36 overflow-y-auto space-y-1">
            {matchingRunners.map((runner) => (
              <div
                key={`${runner.uid}_${runner.bibNumber}`}
                className="flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] px-3 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                    #{runner.bibNumber} &bull; {isUnnamedFreeSlot(runner) ? `Bib ${runner.bibNumber}` : runner.fullName}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] truncate">
                    {runner.distance} {runner.chipId ? `(chip ${runner.chipId})` : '(no chip assigned)'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyEntryId === activeEntry.id}
                  onClick={() => { void handleAssign(runner); }}
                  className="min-h-11 shrink-0 rounded-xl bg-emerald-700 hover:bg-emerald-600 px-3 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{canAssignChip ? 'Assign & Record' : 'Record for Bib'}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
