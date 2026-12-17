import React, { useEffect, useMemo, useRef, useState } from 'react';
import { deleteDoc, deleteField, doc, updateDoc, writeBatch } from 'firebase/firestore';
import { QrCode, RefreshCw, Cpu, Keyboard, Search, Pencil, CheckCircle2 } from 'lucide-react';
import { db } from '../../firebase';
import { useAccess } from '../../lib/access';
import type { RunnerEditPersistPayload } from '../../lib/runnerEdit';
import { isVirtualRace } from '../../lib/virtualRace';
import { ChipRead, Race, RunnerProfile } from '../../types';
import QrScannerModal from '../QrScannerModal';
import { useFeedback } from '../ui/FeedbackProvider';
import ManualRunnerPanel from './ManualRunnerPanel';
import { QuickEditRunnerForm } from './QuickEditRunnerForm';
import RosterImportPanel from './RosterImportPanel';
import { normalizeScanValue } from './timingConsoleHelpers';

interface ChipAssignmentPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads: ChipRead[];
  onPersistRunnerEdit?: (payload: RunnerEditPersistPayload) => Promise<void>;
  onRunnerEditSaved?: (
    payload: RunnerEditPersistPayload,
  ) => Promise<'live' | 'republished' | 'needs-republish'>;
}

export function ChipAssignmentPanel({
  race,
  runnerProfiles,
  chipReads,
  onPersistRunnerEdit,
  onRunnerEditSaved,
}: ChipAssignmentPanelProps) {
  const { can } = useAccess();
  const { confirm } = useFeedback();
  const [rightTab, setRightTab] = useState<'assign' | 'add' | 'import'>('assign');
  const [bibInput, setBibInput] = useState('');
  const [chipInput, setChipInput] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [rosterFilter, setRosterFilter] = useState<'unassigned' | 'assigned' | 'all'>('unassigned');
  const [editingRunner, setEditingRunner] = useState(false);
  const [showBibScanner, setShowBibScanner] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const bibInputRef = useRef<HTMLInputElement>(null);
  const chipInputRef = useRef<HTMLInputElement>(null);
  const rightPanelRef = useRef<HTMLElement>(null);

  const canQuickEdit = can('roster.edit') || can('roster.bibs');
  const virtualRace = isVirtualRace(race);
  const canScanKitQr = virtualRace ? (can('roster.kits') || can('roster.view') || canQuickEdit) : can('roster.chips');

  const foundRunner = useMemo(
    () => runnerProfiles.find((r) => normalizeScanValue(r.bibNumber) === normalizeScanValue(bibInput)),
    [runnerProfiles, bibInput]
  );

  useEffect(() => {
    if (!virtualRace && foundRunner && rightTab === 'assign' && !editingRunner) chipInputRef.current?.focus();
  }, [virtualRace, foundRunner, rightTab, editingRunner]);

  useEffect(() => {
    if (!foundRunner) setEditingRunner(false);
  }, [foundRunner]);

  const selectRunner = (r: RunnerProfile) => {
    setRightTab('assign');
    setFeedback(null);
    setChipInput('');
    setBibInput(r.bibNumber);
    setEditingRunner(false);
  };

  const openEditRunner = (r: RunnerProfile) => {
    setRightTab('assign');
    setFeedback(null);
    setChipInput('');
    setBibInput(r.bibNumber);
    setEditingRunner(true);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      const prefersReducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      requestAnimationFrame(() => {
        rightPanelRef.current?.scrollIntoView({
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'start',
        });
      });
    }
  };

  const assignedCount = runnerProfiles.filter((r) => r.chipId).length;
  const kitClaimedCount = runnerProfiles.filter((r) => r.kitClaimedAt).length;
  const selectedHasReads = !!foundRunner && chipReads.some((read) => read.bibNumber === foundRunner.bibNumber);

  const filteredRoster = useMemo(() => {
    const term = rosterSearch.trim().toUpperCase();
    const sorted = [...runnerProfiles].sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }));
    return sorted.filter((r) => {
      const matchesSearch = !term || r.bibNumber.toUpperCase().includes(term) || r.fullName.toUpperCase().includes(term);
      const isDone = virtualRace ? !!r.kitClaimedAt : !!r.chipId;
      const matchesFilter = rosterFilter === 'all' || (rosterFilter === 'assigned' ? isDone : !isDone);
      return matchesSearch && matchesFilter;
    });
  }, [runnerProfiles, rosterSearch, rosterFilter, virtualRace]);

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
      setEditingRunner(false);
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

  const handleDeclineManualPayment = async () => {
    if (!foundRunner || foundRunner.paymentStatus !== 'pending' || foundRunner.paymentMethod !== 'manual') return;
    if (foundRunner.startsAfterBib || runnerProfiles.some((runner) => runner.startsAfterBib === foundRunner.bibNumber)) {
      setFeedback({ type: 'error', text: 'Unlink consecutive entries in the roster before declining this registration.' });
      return;
    }
    if (selectedHasReads) {
      setFeedback({ type: 'error', text: 'This runner cannot be declined because timing reads already exist.' });
      return;
    }
    const amount = Number(foundRunner.paymentAmount || 0);
    const reference = foundRunner.paymentReference || 'No reference supplied';
    const approved = await confirm({
      title: `Decline manual payment for bib #${foundRunner.bibNumber}?`,
      message: `${foundRunner.fullName} • ₱${amount.toFixed(2)} • Ref: ${reference}. Declining removes this unpaid registration (for missing or unverified payment reference) so the runner can register again.`,
      confirmLabel: 'Decline & remove',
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
      setEditingRunner(false);
      setFeedback({ type: 'success', text: `Payment declined and ${foundRunner.fullName} (bib #${foundRunner.bibNumber}) removed from the roster.` });
    } catch (err: unknown) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Could not decline manual payment.' });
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

  const progressPct = runnerProfiles.length
    ? Math.round(((virtualRace ? kitClaimedCount : assignedCount) / runnerProfiles.length) * 100)
    : 0;

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Chip Assignment / Kit Claim Roster */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
              {virtualRace ? 'Race Kit Claim Roster' : 'Chip Assignment Roster'}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
              {virtualRace
                ? `${kitClaimedCount} / ${runnerProfiles.length} kits claimed (${progressPct}%)`
                : `${kitClaimedCount} kits claimed • ${assignedCount} / ${runnerProfiles.length} chips assigned (${progressPct}%)`}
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
                {virtualRace
                  ? (filter === 'unassigned' ? 'Unclaimed' : filter === 'assigned' ? 'Claimed' : 'All')
                  : filter}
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
            <div
              key={r.uid}
              className={`w-full min-h-11 flex items-stretch rounded-xl border transition-colors overflow-hidden ${
                r.bibNumber.toUpperCase() === bibInput.trim().toUpperCase()
                  ? 'bg-red-600/10 border-red-600/45'
                  : 'glass-inset border-[var(--border-default)] hover:border-red-600/35'
              }`}
            >
              <button
                type="button"
                onClick={() => selectRunner(r)}
                className="flex-1 min-w-0 min-h-11 flex items-center justify-between px-3 py-2 text-xs gap-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600/50"
              >
                <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
                <span className="min-w-0 flex-1 truncate text-[var(--text-primary)] font-semibold">{r.fullName}</span>
                <span className={`font-mono text-xs font-semibold shrink-0 max-w-[7.5rem] sm:max-w-[10rem] truncate ${
                  r.kitClaimedAt
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : !virtualRace && r.chipId
                      ? 'text-amber-800 dark:text-amber-300'
                      : 'text-[var(--text-secondary)]'
                }`}>
                  {r.kitClaimedAt ? 'KIT CLAIMED' : virtualRace ? 'UNCLAIMED' : r.chipId || 'UNASSIGNED'}
                </span>
              </button>
              {canQuickEdit && (
                <button
                  type="button"
                  onClick={() => openEditRunner(r)}
                  aria-label={`Edit ${r.fullName} (bib #${r.bibNumber})`}
                  title={can('roster.edit') ? 'Edit runner' : 'Edit bib'}
                  className="min-w-11 min-h-11 shrink-0 flex items-center justify-center border-l border-[var(--border-default)] text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:bg-red-600/5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600/50"
                >
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Right 36% Desktop / Top Mobile: Sub-Mode Tabs + Kit Pairing Terminal */}
      <section ref={rightPanelRef} className="timing-kit-panel order-1 lg:order-2 flex flex-col glass-panel lg:min-h-0 lg:h-full">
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
              {virtualRace ? 'Kit Claim' : 'Assign Chip'}
            </button>
            {can('roster.add') && (
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'add'}
                onClick={() => { setRightTab('add'); setEditingRunner(false); }}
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
                onClick={() => { setRightTab('import'); setEditingRunner(false); }}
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

          {rightTab === 'assign' && editingRunner && foundRunner && canQuickEdit && (
            <QuickEditRunnerForm
              key={foundRunner.uid}
              race={race}
              runner={foundRunner}
              runnerProfiles={runnerProfiles}
              hasTimingReads={selectedHasReads}
              canEditProfile={can('roster.edit')}
              canEditBib={can('roster.bibs')}
              canAdvanceBibCounter={can('roster.add') || can('roster.slots')}
              onPersistUpdate={onPersistRunnerEdit}
              onSaved={async ({ nextBib, summary, payload }) => {
                const syncStatus = payload && onRunnerEditSaved
                  ? await onRunnerEditSaved(payload)
                  : race.completedAt
                    ? 'needs-republish'
                    : 'live';
                const statusSuffix = syncStatus === 'republished'
                  ? ' Public final results updated.'
                  : syncStatus === 'needs-republish'
                    ? ' Click Republish in the header to update the public final results.'
                    : '';
                setBibInput(nextBib);
                setEditingRunner(false);
                setFeedback({ type: 'success', text: `${summary}${statusSuffix}` });
                if (!foundRunner.chipId) {
                  requestAnimationFrame(() => chipInputRef.current?.focus());
                }
              }}
              onCancel={() => setEditingRunner(false)}
            />
          )}

          {rightTab === 'assign' && !(editingRunner && foundRunner && canQuickEdit) && (
            <div className="space-y-6">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                  {virtualRace ? (
                    <QrCode className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                  ) : (
                    <Cpu className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                  )}
                  {virtualRace ? 'Race Kit Claiming' : 'Race Kit Assignment'}
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-2 leading-relaxed">
                  {virtualRace
                    ? 'No timing chip needed for virtual races. Scan the runner QR code or type their bib number to release their race kit.'
                    : 'Select a bib, scan one chip with the USB keyboard scanner, then verify before assigning.'}
                </p>
              </div>

              {virtualRace && canScanKitQr && (
                <button
                  type="button"
                  onClick={() => setShowBibScanner(true)}
                  className="w-full min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <QrCode className="w-4 h-4" aria-hidden="true" />
                  <span>Scan Runner QR for Kit Claim</span>
                </button>
              )}

              <form onSubmit={virtualRace ? (e) => e.preventDefault() : handleAssign} className="timing-kit-fields">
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
                      disabled={!can('roster.chips') && !canQuickEdit && !can('roster.kits') && !can('payment.confirm') && !can('roster.remove')}
                      className="min-w-0 flex-1 min-h-11 glass-inset px-4 py-2 text-sm font-semibold font-mono tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50 disabled:opacity-50"
                    />
                    <button
                      hidden={!canScanKitQr}
                      type="button"
                      onClick={() => setShowBibScanner(true)}
                      className="min-w-11 min-h-11 px-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 text-[var(--text-primary)] flex items-center justify-center transition-colors"
                      title={virtualRace ? 'Scan runner Race Kit QR' : 'Scan race bib QR'}
                      aria-label={virtualRace ? 'Scan runner Race Kit QR' : 'Scan race bib QR'}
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
                      <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0 max-w-full">
                        {!virtualRace && (
                          <span className={`text-xs font-semibold uppercase tracking-wide px-3 py-1 rounded-full max-w-full truncate ${foundRunner.chipId ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-700/25' : 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-700/25'}`}>
                            {foundRunner.chipId ? `Chip: ${foundRunner.chipId}` : 'No Chip Yet'}
                          </span>
                        )}
                        <span className={`text-xs font-semibold uppercase tracking-wide ${foundRunner.kitClaimedAt ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-secondary)]'}`}>
                          {foundRunner.kitClaimedAt ? 'Kit claimed' : 'Kit not claimed'}
                        </span>
                        {canQuickEdit && (
                          <button
                            type="button"
                            onClick={() => setEditingRunner(true)}
                            className="min-h-11 px-3 py-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] hover:text-red-700 dark:hover:text-red-400 inline-flex items-center gap-1.5 transition-colors"
                          >
                            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{can('roster.edit') ? 'Edit runner' : 'Edit bib'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs font-semibold text-red-700 dark:text-red-400">No runner found with that bib number.</p>
                  )
                )}

                {!virtualRace && (
                  <fieldset className="space-y-3" disabled={!can('roster.chips')}>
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
                )}
              </form>

              {foundRunner && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {!virtualRace && foundRunner.chipId && (
                    <button hidden={!can('roster.chips')} type="button" onClick={handleUnassign} disabled={saving} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 disabled:opacity-50 transition-colors">
                      Remove assigned chip
                    </button>
                  )}
                  <button
                    hidden={!can('roster.kits')}
                    type="button"
                    onClick={handleKitClaim}
                    disabled={saving}
                    className={`${virtualRace ? 'sm:col-span-2 rounded-xl inline-flex items-center justify-center gap-2 ' : ''}${
                      virtualRace && !foundRunner.kitClaimedAt
                        ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                        : foundRunner.kitClaimedAt
                          ? 'glass-inset text-emerald-700 dark:text-emerald-400 hover:text-red-700'
                          : 'glass-inset text-[var(--text-secondary)] hover:text-emerald-700 dark:hover:text-emerald-400'
                    } min-h-11 px-3 py-2 text-xs font-semibold uppercase tracking-wider disabled:opacity-50 transition-colors`}
                  >
                    {virtualRace && <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
                    <span>{foundRunner.kitClaimedAt ? 'Undo kit claimed' : 'Mark kit claimed'}</span>
                  </button>
                  {foundRunner.paymentStatus === 'pending' && foundRunner.paymentMethod === 'manual' && (
                    <>
                      <button hidden={!can('payment.confirm')} type="button" onClick={handleConfirmManualPayment} disabled={saving} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 hover:text-emerald-700 dark:hover:text-emerald-400 disabled:opacity-50 transition-colors">
                        Confirm manual payment
                      </button>
                      <button hidden={!can('payment.confirm') || !can('roster.remove')} type="button" onClick={handleDeclineManualPayment} disabled={saving || selectedHasReads} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50 transition-colors">
                        Decline payment
                      </button>
                    </>
                  )}
                  <button hidden={!can('roster.remove')} type="button" onClick={handleDeleteRunner} disabled={saving || selectedHasReads} className="sm:col-span-2 min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50 transition-colors">
                    {selectedHasReads ? 'Runner locked after timing reads' : 'Delete runner from race'}
                  </button>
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
          title={virtualRace ? 'Scan Runner QR for Kit Claim' : 'Select Runner by Bib'}
          subtitle={virtualRace ? "SCAN THE RUNNER'S RACE KIT QR" : "SCAN THE RUNNER'S RACE BIB QR"}
          instructions={
            virtualRace
              ? 'Scan the runner Race Pass QR code to verify their registration and mark their race kit claimed.'
              : 'Scan a RacePulsePH bib QR code to select its runner for kit assignment.'
          }
        />
      )}
    </div>
  );
}
