import React, { useEffect, useMemo, useRef, useState } from 'react';
import { deleteDoc, deleteField, doc, runTransaction, updateDoc, writeBatch } from 'firebase/firestore';
import { QrCode, RefreshCw, Cpu, Keyboard, Search } from 'lucide-react';
import { db } from '../../firebase';
import { useAccess } from '../../lib/access';
import { ChipRead, Race, RunnerProfile } from '../../types';
import QrScannerModal from '../QrScannerModal';
import { useFeedback } from '../ui/FeedbackProvider';
import ManualRunnerPanel from './ManualRunnerPanel';
import RosterImportPanel from './RosterImportPanel';
import { normalizeScanValue } from './timingConsoleHelpers';

interface ChipAssignmentPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads: ChipRead[];
}

export function ChipAssignmentPanel({ race, runnerProfiles, chipReads }: ChipAssignmentPanelProps) {
  const { can } = useAccess();
  const { confirm } = useFeedback();
  const [rightTab, setRightTab] = useState<'assign' | 'add' | 'import'>('assign');
  const [bibInput, setBibInput] = useState('');
  const [chipInput, setChipInput] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [rosterFilter, setRosterFilter] = useState<'unassigned' | 'assigned' | 'all'>('unassigned');
  const [editingBib, setEditingBib] = useState(false);
  const [nextBib, setNextBib] = useState('');
  const [showBibScanner, setShowBibScanner] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const bibInputRef = useRef<HTMLInputElement>(null);
  const chipInputRef = useRef<HTMLInputElement>(null);

  const foundRunner = useMemo(
    () => runnerProfiles.find((r) => normalizeScanValue(r.bibNumber) === normalizeScanValue(bibInput)),
    [runnerProfiles, bibInput]
  );

  useEffect(() => {
    if (foundRunner && rightTab === 'assign') chipInputRef.current?.focus();
  }, [foundRunner, rightTab]);

  const selectRunner = (r: RunnerProfile) => {
    setRightTab('assign');
    setFeedback(null);
    setChipInput('');
    setBibInput(r.bibNumber);
    setNextBib(r.bibNumber);
    setEditingBib(false);
  };

  const assignedCount = runnerProfiles.filter((r) => r.chipId).length;
  const kitClaimedCount = runnerProfiles.filter((r) => r.kitClaimedAt).length;
  const selectedHasReads = !!foundRunner && chipReads.some((read) => read.bibNumber === foundRunner.bibNumber);

  const filteredRoster = useMemo(() => {
    const term = rosterSearch.trim().toUpperCase();
    const sorted = [...runnerProfiles].sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }));
    return sorted.filter((r) => {
      const matchesSearch = !term || r.bibNumber.toUpperCase().includes(term) || r.fullName.toUpperCase().includes(term);
      const matchesFilter = rosterFilter === 'all' || (rosterFilter === 'assigned' ? !!r.chipId : !r.chipId);
      return matchesSearch && matchesFilter;
    });
  }, [runnerProfiles, rosterSearch, rosterFilter]);

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!foundRunner) {
      setFeedback({ type: 'error', text: 'No runner found with that bib number.' });
      return;
    }
    const chipId = normalizeScanValue(chipInput);
    if (!chipId) {
      setFeedback({ type: 'error', text: 'Scan or type a chip ID.' });
      return;
    }

    if (normalizeScanValue(foundRunner.chipId || '') === chipId) {
      setFeedback({ type: 'success', text: `Chip "${chipId}" is already assigned to bib #${foundRunner.bibNumber}.` });
      return;
    }

    const conflict = runnerProfiles.find((r) => normalizeScanValue(r.chipId || '') === chipId && r.bibNumber !== foundRunner.bibNumber);
    if (conflict) {
      const approved = await confirm({
        title: `Reassign chip "${chipId}"?`,
        message: `This chip is currently assigned to bib #${conflict.bibNumber} (${conflict.fullName}). Reassign it to bib #${foundRunner.bibNumber} instead?`,
        confirmLabel: 'Reassign chip',
        cancelLabel: 'Keep current',
      });
      if (!approved) return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      // Reassignment must be atomic: clearing the old runner and assigning the
      // new runner in one batch prevents one timing chip from mapping to two bibs.
      const batch = writeBatch(db);
      if (conflict) {
        batch.update(doc(db, 'runners', `${conflict.uid}_${race.id}`), { chipId: deleteField() });
      }
      batch.update(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), { chipId });
      await batch.commit();
      setFeedback({ type: 'success', text: conflict
        ? `Chip "${chipId}" moved from bib #${conflict.bibNumber} to #${foundRunner.bibNumber}.`
        : `Chip "${chipId}" assigned to bib #${foundRunner.bibNumber} (${foundRunner.fullName}).` });
      setChipInput('');
      chipInputRef.current?.focus();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to assign chip.' });
    } finally {
      setSaving(false);
    }
  };

  const handleUnassign = async () => {
    if (!foundRunner?.chipId) return;
    const approved = await confirm({
      title: `Remove chip from bib #${foundRunner.bibNumber}?`,
      message: `Unlinks chip "${foundRunner.chipId}" from ${foundRunner.fullName}.`,
      confirmLabel: 'Remove chip',
      cancelLabel: 'Keep chip',
      destructive: true,
    });
    if (!approved) return;
    setSaving(true);
    try {
      await updateDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), { chipId: deleteField() });
      setChipInput('');
      setFeedback({ type: 'success', text: `Chip removed from bib #${foundRunner.bibNumber}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to remove chip.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRunner = async () => {
    if (!foundRunner) return;
    if (foundRunner.startsAfterBib || runnerProfiles.some((runner) => runner.startsAfterBib === foundRunner.bibNumber)) {
      setFeedback({ type: 'error', text: 'Unlink consecutive entries in the roster before removing this entry.' });
      return;
    }
    if (selectedHasReads) {
      setFeedback({ type: 'error', text: 'This runner cannot be deleted because timing reads already exist. Preserve the record or ask a Super Admin to correct the race data.' });
      return;
    }
    const approved = await confirm({
      title: `Remove ${foundRunner.fullName} (bib #${foundRunner.bibNumber})?`,
      message: 'Permanently removes this runner from the race roster. This action cannot be undone.',
      confirmLabel: 'Remove runner',
      cancelLabel: 'Cancel',
      destructive: true,
    });
    if (!approved) return;

    setSaving(true);
    setFeedback(null);
    try {
      await deleteDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`));
      setBibInput('');
      setChipInput('');
      setNextBib('');
      setEditingBib(false);
      setFeedback({ type: 'success', text: `${foundRunner.fullName} (bib #${foundRunner.bibNumber}) was removed from the race roster.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to remove the runner.' });
    } finally {
      setSaving(false);
    }
  };

  const handleKitClaim = async () => {
    if (!foundRunner) return;
    const alreadyClaimed = !!foundRunner.kitClaimedAt;
    if (alreadyClaimed) {
      const approved = await confirm({
        title: `Undo kit claim for bib #${foundRunner.bibNumber}?`,
        message: `Marks the race kit for ${foundRunner.fullName} as not claimed.`,
        confirmLabel: 'Mark not claimed',
        cancelLabel: 'Keep claimed',
      });
      if (!approved) return;
    }
    setSaving(true);
    try {
      await updateDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), {
        kitClaimedAt: alreadyClaimed ? deleteField() : new Date().toISOString(),
      });
      setFeedback({ type: 'success', text: alreadyClaimed
        ? `Kit claim removed for bib #${foundRunner.bibNumber}.`
        : `Kit claimed by ${foundRunner.fullName} • bib #${foundRunner.bibNumber}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to update kit claim.' });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmManualPayment = async () => {
    if (!foundRunner || foundRunner.paymentStatus !== 'pending' || foundRunner.paymentMethod !== 'manual') return;
    const amount = Number(foundRunner.paymentAmount || 0);
    const reference = foundRunner.paymentReference || 'No reference supplied';
    const approved = await confirm({
      title: `Confirm manual payment for bib #${foundRunner.bibNumber}?`,
      message: `${foundRunner.fullName} • ₱${amount.toFixed(2)} • Ref: ${reference}. Only continue after verifying this transaction in your Cash, GCash, or bank dashboard.`,
      confirmLabel: 'Confirm payment',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSaving(true);
    setFeedback(null);
    try {
      const paidAt = new Date().toISOString();
      await updateDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), {
        paymentStatus: 'paid',
        paymentMethod: 'manual',
        paymentId: `manual_${race.id}_${foundRunner.uid}`.slice(0, 120),
        paymentPaidAt: paidAt,
      });
      setFeedback({ type: 'success', text: `Manual payment confirmed for ${foundRunner.fullName} • ₱${amount.toFixed(2)}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Could not confirm manual payment.' });
    } finally {
      setSaving(false);
    }
  };

  const handleBibUpdate = async () => {
    if (!foundRunner) return;
    const newBib = normalizeScanValue(nextBib);
    if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(newBib)) {
      setFeedback({ type: 'error', text: 'Use 1-20 letters, numbers, hyphens, or underscores for the bib.' });
      return;
    }
    if (newBib === foundRunner.bibNumber) {
      setEditingBib(false);
      return;
    }
    if (foundRunner.startsAfterBib || runnerProfiles.some((runner) => runner.startsAfterBib === foundRunner.bibNumber)) {
      setFeedback({ type: 'error', text: 'Unlink consecutive entries in the roster before changing this bib number.' });
      return;
    }
    if (selectedHasReads) {
      setFeedback({ type: 'error', text: 'Bib numbers are locked once this runner has timing reads. Correct the read first instead.' });
      return;
    }
    const conflict = runnerProfiles.find((runner) => normalizeScanValue(runner.bibNumber) === newBib && runner.uid !== foundRunner.uid);
    if (conflict) {
      setFeedback({ type: 'error', text: `Bib #${newBib} is already assigned to ${conflict.fullName}.` });
      return;
    }
    const approved = await confirm({
      title: `Change bib #${foundRunner.bibNumber} to #${newBib}?`,
      message: `Updates the race bib number for ${foundRunner.fullName}.`,
      confirmLabel: 'Update bib',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSaving(true);
    try {
      // If an operator corrects a bib to a future generated number (for example
      // 5-999), advance that distance's counter in the same transaction. This
      // keeps the next online registration from receiving the same physical bib.
      const distanceKm = race.distances.find((distance) => distance.label === foundRunner.distance)?.km;
      const generatedPrefix = distanceKm === undefined ? null : String(distanceKm);
      const generatedMatch = generatedPrefix
        ? new RegExp(`^${generatedPrefix.replace('.', '\\.')}-([0-9]+)$`).exec(newBib)
        : null;

      await runTransaction(db, async (transaction) => {
        transaction.update(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), { bibNumber: newBib });

        if (generatedMatch) {
          const counterId = `${race.id}_${foundRunner.distance}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
          const counterRef = doc(db, 'bibCounters', counterId);
          const counterSnap = await transaction.get(counterRef);
          const currentCount = counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0;
          const correctedSequence = Number(generatedMatch[1]);
          if (correctedSequence > currentCount) {
            transaction.set(counterRef, { raceId: race.id, count: correctedSequence }, { merge: true });
          }
        }
      });
      setBibInput(newBib);
      setNextBib(newBib);
      setEditingBib(false);
      setFeedback({ type: 'success', text: `Race bib updated to #${newBib}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to update race bib.' });
    } finally {
      setSaving(false);
    }
  };

  const handleBibScan = async (value: string): Promise<boolean> => {
    const parts = value.trim().split('|');
    if (parts[0] === 'RPCHIPv1') {
      if (parts[1] !== race.id) {
        setFeedback({ type: 'error', text: 'This bib QR belongs to a different race.' });
        return false;
      }
      setBibInput((parts[2] || '').toUpperCase());
    } else {
      setBibInput(value.trim().toUpperCase());
    }
    setFeedback(null);
    setShowBibScanner(false);
    return true;
  };

  const progressPct = runnerProfiles.length ? Math.round((assignedCount / runnerProfiles.length) * 100) : 0;

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Chip Assignment Roster */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
              Chip Assignment Roster
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
              {kitClaimedCount} kits claimed &bull; {assignedCount} / {runnerProfiles.length} chips assigned ({progressPct}%)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['unassigned', 'assigned', 'all'] as const).map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => setRosterFilter(filter)}
                className={`min-h-11 text-xs font-semibold uppercase tracking-wider px-3 sm:px-4 rounded-xl border transition-colors ${
                  rosterFilter === filter
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {filter}
              </button>
            ))}
          </div>
        </div>

        <div className="h-2 rounded-full bg-[var(--surface-inset)] overflow-hidden shrink-0" aria-hidden="true">
          <div className="h-full rounded-full bg-red-600 transition-[width] duration-200" style={{ width: `${progressPct}%` }} />
        </div>

        {runnerProfiles.length > 0 && (
          <div className="relative shrink-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <input
              type="search"
              placeholder="Search name or bib"
              value={rosterSearch}
              onChange={(e) => setRosterSearch(e.target.value)}
              className="w-full min-h-11 glass-inset pl-9 pr-4 py-2 text-xs font-semibold font-mono tracking-normal sm:tracking-wide text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
            />
          </div>
        )}

        <div className="space-y-2 max-h-[28rem] overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
          {runnerProfiles.length === 0 && <p className="text-xs text-[var(--text-secondary)] py-3">No runners registered yet.</p>}
          {runnerProfiles.length > 0 && filteredRoster.length === 0 && (
            <p className="text-xs text-[var(--text-secondary)] py-3">No runners match "{rosterSearch}".</p>
          )}
          {filteredRoster.map((r) => (
            <button
              key={r.uid}
              type="button"
              onClick={() => selectRunner(r)}
              className={`w-full min-h-11 flex items-center justify-between px-3 py-2 text-xs gap-2 rounded-xl border transition-colors text-left ${
                r.bibNumber.toUpperCase() === bibInput.trim().toUpperCase()
                  ? 'bg-red-600/10 border-red-600/45'
                  : 'glass-inset border-[var(--border-default)] hover:border-red-600/35'
              }`}
            >
              <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-primary)] font-semibold">{r.fullName}</span>
              <span className={`font-mono text-xs font-semibold shrink-0 max-w-[7.5rem] sm:max-w-[10rem] truncate ${
                r.kitClaimedAt
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : r.chipId
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-[var(--text-secondary)]'
              }`}>
                {r.kitClaimedAt ? 'KIT CLAIMED' : r.chipId || 'UNASSIGNED'}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Right 36% Desktop / Top Mobile: Sub-Mode Tabs + Kit Pairing Terminal */}
      <section className="timing-kit-panel order-1 lg:order-2 flex flex-col glass-panel lg:min-h-0 lg:h-full">
        {(can('roster.add') || can('roster.import')) && (
          <div className="timing-kit-tabs shrink-0" role="tablist" aria-label="Chip and roster actions">
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'assign'}
              onClick={() => setRightTab('assign')}
              className={`flex-1 min-h-11 px-3 rounded-xl border text-xs font-semibold uppercase tracking-wider transition-colors ${
                rightTab === 'assign'
                  ? 'bg-red-700 border-red-700 text-white'
                  : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Assign Chip
            </button>
            {can('roster.add') && (
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'add'}
                onClick={() => setRightTab('add')}
                className={`flex-1 min-h-11 px-3 rounded-xl border text-xs font-semibold uppercase tracking-wider transition-colors ${
                  rightTab === 'add'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Add Runner
              </button>
            )}
            {can('roster.import') && (
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'import'}
                onClick={() => setRightTab('import')}
                className={`flex-1 min-h-11 px-3 rounded-xl border text-xs font-semibold uppercase tracking-wider transition-colors ${
                  rightTab === 'import'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Import CSV
              </button>
            )}
          </div>
        )}

        <div className="space-y-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
          {rightTab === 'add' && can('roster.add') && (
            <ManualRunnerPanel race={race} runnerProfiles={runnerProfiles} />
          )}

          {rightTab === 'import' && can('roster.import') && (
            <RosterImportPanel race={race} runnerProfiles={runnerProfiles} />
          )}

          {rightTab === 'assign' && (
            <div className="space-y-6">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Race Kit Assignment
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-2 leading-relaxed">Select a bib, scan one chip with the USB keyboard scanner, then verify before assigning.</p>
              </div>

              <form onSubmit={handleAssign} className="space-y-3">
                <fieldset className="timing-kit-fields" disabled={!can('roster.chips')}>
                  <div>
                    <label htmlFor="timing-kit-bib" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-2">Bib Number</label>
                    <div className="flex gap-2">
                      <input
                        id="timing-kit-bib"
                        ref={bibInputRef}
                        type="text"
                        placeholder="TYPE OR SCAN BIB"
                        value={bibInput}
                        onChange={(e) => { setBibInput(e.target.value.toUpperCase()); setFeedback(null); }}
                        className="min-w-0 flex-1 min-h-11 glass-inset px-4 py-2 text-sm font-semibold font-mono tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                      />
                      <button
                        hidden={!can('roster.chips')}
                        type="button"
                        onClick={() => setShowBibScanner(true)}
                        className="min-w-11 min-h-11 px-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 text-[var(--text-primary)] flex items-center justify-center transition-colors"
                        title="Scan race bib QR"
                        aria-label="Scan race bib QR"
                      >
                        <QrCode className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {bibInput.trim() && (
                    foundRunner ? (
                      <div className="glass-inset px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{foundRunner.fullName}</p>
                          <p className="text-xs text-[var(--text-secondary)]">{foundRunner.distance} &bull; #{foundRunner.bibNumber} &bull; Shirt {foundRunner.shirtSize || 'unset'}</p>
                          {foundRunner.paymentStatus === 'pending' && foundRunner.paymentMethod === 'manual' && (
                            <p className="mt-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
                              Manual payment pending &bull; ₱{Number(foundRunner.paymentAmount || 0).toFixed(2)}{foundRunner.paymentReference ? ` • Ref: ${foundRunner.paymentReference}` : ''}
                            </p>
                          )}
                          {foundRunner.paymentStatus === 'paid' && (
                            <p className="mt-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                              Payment confirmed{foundRunner.paymentMethod ? ` • ${foundRunner.paymentMethod}` : ''}
                            </p>
                          )}
                          {foundRunner.emergencyContactName && foundRunner.emergencyContactPhone && (
                            <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">Emergency: {foundRunner.emergencyContactName} &bull; {foundRunner.emergencyContactPhone}</p>
                          )}
                        </div>
                        <div className="flex flex-col items-start sm:items-end gap-1 shrink-0 max-w-full">
                          <span className={`text-xs font-semibold uppercase tracking-wide px-3 py-1 rounded-full max-w-full truncate ${foundRunner.chipId ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-700/25' : 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-700/25'}`}>
                            {foundRunner.chipId ? `Chip: ${foundRunner.chipId}` : 'No Chip Yet'}
                          </span>
                          <span className={`text-xs font-semibold uppercase tracking-wide ${foundRunner.kitClaimedAt ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-secondary)]'}`}>
                            {foundRunner.kitClaimedAt ? 'Kit claimed' : 'Kit not claimed'}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs font-semibold text-red-700 dark:text-red-400">No runner found with that bib number.</p>
                    )
                  )}

                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <label htmlFor="timing-kit-chip" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Chip ID</label>
                      <span className="text-xs font-semibold flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Keyboard className="w-3.5 h-3.5" aria-hidden="true" /> Keyboard only</span>
                    </div>
                    <input
                      id="timing-kit-chip"
                      ref={chipInputRef}
                      type="text"
                      placeholder="SCAN CHIP WITH KEYBOARD"
                      value={chipInput}
                      onChange={(e) => setChipInput(e.target.value.toUpperCase())}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter') return;
                        event.preventDefault();
                        if (chipInput.trim()) setFeedback({ type: 'success', text: 'Chip captured. Verify the runner and chip ID, then click Assign Chip.' });
                      }}
                      autoComplete="off"
                      autoCapitalize="characters"
                      disabled={!foundRunner}
                      className="w-full min-h-11 glass-inset px-4 py-2 text-sm font-semibold font-mono tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50 disabled:opacity-50"
                    />
                    <p className="text-xs text-[var(--text-secondary)] mt-3 leading-relaxed">VF-787P bridge reads are disabled here to prevent nearby chips from mixing.</p>
                  </div>

                  <button
                    type="submit"
                    disabled={saving || !foundRunner}
                    className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Cpu className="w-4 h-4" />} Assign Chip
                  </button>
                </fieldset>
              </form>

              {foundRunner && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {editingBib ? (
                    <div className="sm:col-span-2 glass-inset p-3 space-y-2">
                      <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Correct race bib</label>
                      <div className="flex gap-2">
                        <input value={nextBib} onChange={(e) => setNextBib(e.target.value.toUpperCase())} className="min-w-0 flex-1 min-h-11 glass-inset px-3 py-2 text-xs font-semibold font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50" />
                        <button hidden={!can('roster.bibs')} type="button" onClick={handleBibUpdate} disabled={saving} className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider disabled:opacity-60">Save</button>
                        <button type="button" onClick={() => { setEditingBib(false); setNextBib(foundRunner.bibNumber); }} className="min-h-11 px-4 rounded-xl glass-inset text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Cancel</button>
                      </div>
                      {selectedHasReads && <p className="text-xs text-amber-800 dark:text-amber-300">Bib is locked because timing reads already exist.</p>}
                    </div>
                  ) : (
                    <button type="button" onClick={() => setEditingBib(true)} disabled={selectedHasReads} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 disabled:opacity-50 transition-colors">
                      {selectedHasReads ? 'Bib locked after timing' : 'Correct race bib'}
                    </button>
                  )}
                  {foundRunner.chipId && !editingBib && (
                    <button hidden={!can('roster.chips')} type="button" onClick={handleUnassign} disabled={saving} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 disabled:opacity-50 transition-colors">
                      Remove assigned chip
                    </button>
                  )}
                  {!editingBib && (
                    <button hidden={!can('roster.kits')} type="button" onClick={handleKitClaim} disabled={saving} className={`min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider disabled:opacity-50 transition-colors ${foundRunner.kitClaimedAt ? 'text-emerald-700 dark:text-emerald-400 hover:text-red-700' : 'text-[var(--text-secondary)] hover:text-emerald-700 dark:hover:text-emerald-400'}`}>
                      {foundRunner.kitClaimedAt ? 'Undo kit claimed' : 'Mark kit claimed'}
                    </button>
                  )}
                  {!editingBib && foundRunner.paymentStatus === 'pending' && foundRunner.paymentMethod === 'manual' && (
                    <button hidden={!can('payment.confirm')} type="button" onClick={handleConfirmManualPayment} disabled={saving} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 hover:text-emerald-700 dark:hover:text-emerald-400 disabled:opacity-50 transition-colors">
                      Confirm manual payment
                    </button>
                  )}
                  {!editingBib && (
                    <button hidden={!can('roster.remove')} type="button" onClick={handleDeleteRunner} disabled={saving || selectedHasReads} className="sm:col-span-2 min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50 transition-colors">
                      {selectedHasReads ? 'Runner locked after timing reads' : 'Delete runner from race'}
                    </button>
                  )}
                </div>
              )}

              {feedback && (
                <p role="status" className={`text-xs font-semibold ${feedback.type === 'success' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                  {feedback.text}
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      {showBibScanner && (
        <QrScannerModal
          onClose={() => setShowBibScanner(false)}
          onScanSuccess={handleBibScan}
          successMessage=""
          errorMessage={feedback?.type === 'error' ? feedback.text : ''}
          title="Select Runner by Bib"
          subtitle="SCAN THE RUNNER'S RACE BIB QR"
          instructions="Scan a RacePulsePH bib QR code to select its runner for kit assignment."
        />
      )}
    </div>
  );
}
