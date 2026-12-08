import React, { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Database,
  Download,
  FileUp,
  HardDrive,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import { authenticatedFetch } from '../../lib/access';
import { startLoadingTask, updateLoadingTask } from '../../lib/loadingProgress';
import { formatClockTime } from '../../lib/preciseTime';
import { assertSafeImportFile } from '../../lib/security';
import {
  buildSpoolAuditCsv,
  parseSpoolContent,
  planSpoolImport,
  SPOOL_IMPORT_ACCEPT_RE,
  SPOOL_IMPORT_MAX_BYTES,
  type ParsedSpoolSummary,
  type SpoolRawEvent,
} from '../../lib/spoolImport';
import { checkpointType } from '../../lib/timing';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../../types';
import DialogSurface from '../ui/DialogSurface';
import { toLocalDateTimeInputValue } from './timingConsoleHelpers';
import type { UnmatchedRfidEntry } from './UnmatchedChipsPanel';

export interface StationSpoolSummary {
  available: boolean;
  raceId?: string;
  spoolCount: number;
  deadLetterCount: number;
  totalCount: number;
  transferredCount?: number;
  malformedLines: number;
  fileBytes: number;
  serverWalCount: number;
  spoolDirLabel: string;
  snapshotSignature?: string;
}

export interface SpoolImportModalProps {
  race: Race;
  checkpoints: Checkpoint[];
  initialCheckpointId: string;
  runners: RunnerProfile[];
  raceRunnerEpcs?: string[];
  existingChipReads: ChipRead[];
  recordedBy: string;
  isRaceCompleted: boolean;
  canReopenTiming: boolean;
  lanConnected: boolean | null;
  stationSpoolSummary: StationSpoolSummary | null;
  autoLoadFromStation?: boolean;
  pendingScanIds: Set<string>;
  queueError: string;
  onReopenTiming: () => Promise<void>;
  onCommitSpoolImport: (records: ChipRead[], unmatchedEntries: UnmatchedRfidEntry[]) => number;
  onRetryDatabaseSync: () => Promise<void>;
  onTransferDrainComplete?: (eventIds?: string[]) => Promise<void> | void;
  onClose: () => void;
}

const PREVIEW_PAGE_SIZE = 100;
const TRANSFER_PAGE_LIMIT = 5000;

function parseLocalInputToIso(localValue: string): string | undefined {
  const trimmed = localValue.trim();
  if (!trimmed) return undefined;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export default function SpoolImportModal({
  race,
  checkpoints,
  initialCheckpointId,
  runners,
  raceRunnerEpcs = [],
  existingChipReads,
  recordedBy,
  isRaceCompleted,
  canReopenTiming,
  lanConnected,
  stationSpoolSummary,
  autoLoadFromStation = false,
  pendingScanIds,
  queueError,
  onReopenTiming,
  onCommitSpoolImport,
  onRetryDatabaseSync,
  onTransferDrainComplete,
  onClose,
}: SpoolImportModalProps) {
  const titleId = useId();
  const descId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoLoadedRef = useRef(false);
  const loadedFromStationRef = useRef(false);
  const ackedDrainKeyRef = useRef<string>('');

  const orderedCheckpoints = useMemo(
    () => [...checkpoints].sort((a, b) => a.order - b.order),
    [checkpoints],
  );
  const [selectedCheckpointId, setSelectedCheckpointId] = useState<string>(() => {
    if (initialCheckpointId && orderedCheckpoints.some((cp) => cp.id === initialCheckpointId)) {
      return initialCheckpointId;
    }
    const finish = orderedCheckpoints.find((cp, idx) => checkpointType(cp, idx, orderedCheckpoints.length) === 'finish');
    return finish?.id || orderedCheckpoints[orderedCheckpoints.length - 1]?.id || '';
  });

  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [parsedSpool, setParsedSpool] = useState<ParsedSpoolSummary | null>(null);
  const [loadingSource, setLoadingSource] = useState(false);
  const [loadProgressText, setLoadProgressText] = useState('');
  const [loadProgressPct, setLoadProgressPct] = useState<number | null>(null);
  const [loadError, setLoadError] = useState('');

  const [duplicatePolicy, setDuplicatePolicy] = useState<'earliest' | 'latest'>('earliest');
  const [intermediateDedupeSec, setIntermediateDedupeSec] = useState<number>(60);
  const [afterLocalInput, setAfterLocalInput] = useState<string>('');
  const [beforeLocalInput, setBeforeLocalInput] = useState<string>('');
  const [selectedAntennas, setSelectedAntennas] = useState<number[]>([]);
  const [queueUnmatched, setQueueUnmatched] = useState<boolean>(true);

  const [previewTab, setPreviewTab] = useState<'matched' | 'unmatched'>('matched');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [visibleLimit, setVisibleLimit] = useState(PREVIEW_PAGE_SIZE);

  const [reopening, setReopening] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  const [committedBatch, setCommittedBatch] = useState<{
    ids: string[];
    total: number;
    unmatchedQueued: number;
    checkpointLabel: string;
    committedAt: string;
  } | null>(null);
  const [unmatchedAlreadyQueued, setUnmatchedAlreadyQueued] = useState(false);

  const selectedCpIndex = orderedCheckpoints.findIndex((cp) => cp.id === selectedCheckpointId);
  const selectedCheckpoint = selectedCpIndex >= 0 ? orderedCheckpoints[selectedCpIndex] : null;
  const selectedCpType = selectedCheckpoint
    ? checkpointType(selectedCheckpoint, selectedCpIndex, orderedCheckpoints.length)
    : 'finish';
  const isOneTimeStation = selectedCpType === 'checkin' || selectedCpType === 'start' || selectedCpType === 'finish';

  const applyParsedSummary = useCallback((summary: ParsedSpoolSummary, label: string) => {
    setParsedSpool(summary);
    setSourceLabel(label);
    setSelectedAntennas(summary.antennasPresent);
    setAfterLocalInput('');
    setBeforeLocalInput('');
    setSearchQuery('');
    setVisibleLimit(PREVIEW_PAGE_SIZE);
    setCommittedBatch(null);
    setUnmatchedAlreadyQueued(false);
    setLoadError(
      summary.events.length === 0
        ? 'No queued RFID scan records were found on this source.'
        : '',
    );
  }, []);

  const handleTransferFromStation = useCallback(async () => {
    setLoadingSource(true);
    setLoadError('');
    setLoadProgressPct(0);
    setLoadProgressText('Connecting to Timing Station spool (read-only)...');
    const finishSpoolProgress = startLoadingTask('spool:transfer', {
      label: 'Transferring queued station scans',
      progress: null,
    });
    try {
      const collected: SpoolRawEvent[] = [];
      const seenIds = new Set<string>();
      const epcSet = new Set<string>();
      const antSet = new Set<number>();
      let earliestMs = Number.POSITIVE_INFINITY;
      let latestMs = Number.NEGATIVE_INFINITY;
      let earliestTimestamp: string | null = null;
      let latestTimestamp: string | null = null;
      let malformedLines = 0;

      const appendRawItems = (rawItems: Array<Record<string, unknown>>) => {
        if (rawItems.length === 0) return;
        const parsedPage = parseSpoolContent(JSON.stringify(rawItems));
        for (const ev of parsedPage.events) {
          if (seenIds.has(ev.id)) continue;
          seenIds.add(ev.id);
          epcSet.add(ev.epc);
          antSet.add(ev.antenna);
          if (ev.timestampMs < earliestMs) {
            earliestMs = ev.timestampMs;
            earliestTimestamp = ev.timestamp;
          }
          if (ev.timestampMs > latestMs) {
            latestMs = ev.timestampMs;
            latestTimestamp = ev.timestamp;
          }
          collected.push(ev);
        }
      };

      // 1. Stream all scans directly from the connected Timing Station spool.ndjson + dead-letter.ndjson (read-only).
      let stationSpoolReachable = false;
      let spoolOffset = 0;
      let spoolHasMore = true;
      let spoolPage = 0;
      let spoolTotalExpected = stationSpoolSummary?.totalCount ?? 0;

      while (spoolHasMore && spoolPage < 100) {
        spoolPage += 1;
        let res = await authenticatedFetch('/api/bridge/spool/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({
            raceId: race.id,
            epcs: raceRunnerEpcs,
            offset: spoolOffset,
            limit: TRANSFER_PAGE_LIMIT,
            includeDeadLetter: true,
          }),
        });
        if (res.status === 404 || res.status === 405) {
          res = await authenticatedFetch(
            `/api/bridge/spool/events?raceId=${encodeURIComponent(race.id)}&offset=${spoolOffset}&limit=${TRANSFER_PAGE_LIMIT}&includeDeadLetter=1`,
            { cache: 'no-store' },
          );
        }
        const ct = res.headers.get('content-type') || '';
        if (res.status === 401 || res.status === 403) {
          throw new Error('Sign in with timing access for this race to transfer queued scans.');
        }
        if (!res.ok || !ct.includes('application/json')) {
          break;
        }
        stationSpoolReachable = true;
        const body = (await res.json()) as {
          events?: Array<Record<string, unknown>>;
          totalEvents?: number;
          hasMore?: boolean;
          nextOffset?: number;
          malformedLines?: number;
        };
        const rawPage = Array.isArray(body.events) ? body.events : [];
        if (typeof body.totalEvents === 'number' && body.totalEvents > 0) {
          spoolTotalExpected = body.totalEvents;
        }
        if (typeof body.malformedLines === 'number' && body.malformedLines > malformedLines) {
          malformedLines = body.malformedLines;
        }
        appendRawItems(rawPage);

        const loadedSoFar = collected.length;
        const fraction = spoolTotalExpected > 0
          ? Math.min(0.95, loadedSoFar / spoolTotalExpected)
          : null;
        const pct = fraction !== null
          ? Math.round(fraction * 100)
          : null;
        setLoadProgressPct(pct);
        if (fraction !== null) {
          updateLoadingTask(
            'spool:transfer',
            fraction,
            `Transferring ${loadedSoFar.toLocaleString()} / ${spoolTotalExpected.toLocaleString()} scans`,
          );
        }
        setLoadProgressText(
          spoolTotalExpected > 0
            ? `Transferring ${loadedSoFar.toLocaleString()} / ${spoolTotalExpected.toLocaleString()} scans from Timing Station (spool kept intact)...`
            : `Loaded ${loadedSoFar.toLocaleString()} scan(s) from Timing Station...`,
        );

        spoolHasMore = body.hasMore === true && typeof body.nextOffset === 'number' && body.nextOffset > spoolOffset;
        if (spoolHasMore && typeof body.nextOffset === 'number') {
          spoolOffset = body.nextOffset;
        }
      }

      // 2. Also merge any raw bridge events already held in the local server's /api/rfid-events WAL (deduped by ID).
      let serverWalReachable = false;
      let afterSeq = 0;
      let walHasMore = true;
      let walPage = 0;
      while (walHasMore && walPage < 100) {
        walPage += 1;
        const res = await authenticatedFetch(
          `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&afterSeq=${afterSeq}&limit=${TRANSFER_PAGE_LIMIT}`,
          { cache: 'no-store' },
        );
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) {
          break;
        }
        serverWalReachable = true;
        const body = (await res.json()) as {
          events?: Array<Record<string, unknown>>;
          hasMore?: boolean;
          nextAfterSeq?: number;
        };
        const rawPage = Array.isArray(body.events) ? body.events : [];
        appendRawItems(rawPage);
        if (rawPage.length > 0) {
          setLoadProgressText(`Merged ${collected.length.toLocaleString()} total unique scan(s) from Timing Station...`);
        }
        walHasMore = body.hasMore === true && typeof body.nextAfterSeq === 'number' && body.nextAfterSeq > afterSeq;
        if (walHasMore && typeof body.nextAfterSeq === 'number') {
          afterSeq = body.nextAfterSeq;
        }
      }

      if (!stationSpoolReachable && !serverWalReachable) {
        throw new Error(
          'Could not reach the connected Timing Station server. Open Timing Console from the Timing Station laptop, or choose spool.ndjson below.',
        );
      }

      setLoadProgressPct(100);
      loadedFromStationRef.current = true;
      ackedDrainKeyRef.current = '';
      applyParsedSummary(
        {
          events: collected,
          totalLines: collected.length + malformedLines,
          malformedLines,
          duplicateEventIds: 0,
          uniqueEpcs: epcSet.size,
          antennasPresent: [...antSet].sort((a, b) => a - b),
          earliestTimestamp,
          latestTimestamp,
        },
        stationSpoolReachable
          ? 'Connected Timing Station Spool (read-only)'
          : `Local Timing Station Server (${race.name})`,
      );
    } catch (err: unknown) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Could not reach the connected Timing Station server. Choose spool.ndjson below instead.',
      );
    } finally {
      finishSpoolProgress();
      setLoadingSource(false);
      setLoadProgressText('');
      setLoadProgressPct(null);
    }
  }, [applyParsedSummary, race.id, race.name, raceRunnerEpcs, stationSpoolSummary?.totalCount]);

  useEffect(() => {
    if (!autoLoadFromStation || autoLoadedRef.current) return;
    autoLoadedRef.current = true;
    void handleTransferFromStation();
  }, [autoLoadFromStation, handleTransferFromStation]);

  const handleFilesSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    event.target.value = '';

    setLoadingSource(true);
    setLoadError('');
    setLoadProgressPct(null);
    setLoadProgressText(`Reading ${files.length === 1 ? files[0].name : `${files.length} spool files`}...`);

    try {
      let combinedBytes = 0;
      for (const file of files) {
        assertSafeImportFile(
          file,
          SPOOL_IMPORT_MAX_BYTES,
          SPOOL_IMPORT_ACCEPT_RE,
          'Select a spool.ndjson, dead-letter.ndjson, or exported .json file.',
        );
        combinedBytes += file.size;
      }
      if (combinedBytes > SPOOL_IMPORT_MAX_BYTES * 2) {
        throw new Error('Combined files exceed the 200 MB browser safety limit. Import one file at a time.');
      }

      const chunks: string[] = [];
      for (let i = 0; i < files.length; i += 1) {
        setLoadProgressText(`Reading ${files[i].name} (${i + 1}/${files.length})...`);
        chunks.push(await files[i].text());
      }

      setLoadProgressText('Parsing raw RFID sightings without modifying source files...');
      await new Promise((resolve) => window.setTimeout(resolve, 16));
      loadedFromStationRef.current = false;
      const summary = parseSpoolContent(chunks.join('\n'));
      const label = files.length === 1
        ? files[0].name
        : `${files.length} files (${files.map((f) => f.name).join(', ')})`;
      applyParsedSummary(summary, label);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Could not read the selected spool file.');
    } finally {
      setLoadingSource(false);
      setLoadProgressText('');
      setLoadProgressPct(null);
    }
  };

  const plan = useMemo(() => {
    if (!parsedSpool || !selectedCheckpointId) return null;
    return planSpoolImport({
      events: parsedSpool.events,
      race,
      checkpointId: selectedCheckpointId,
      runners,
      existingChipReads,
      recordedBy,
      afterTimestamp: parseLocalInputToIso(afterLocalInput),
      beforeTimestamp: parseLocalInputToIso(beforeLocalInput),
      antennas: selectedAntennas.length > 0 ? selectedAntennas : undefined,
      duplicatePolicy,
      intermediateDedupeMs: Math.max(1, intermediateDedupeSec) * 1000,
    });
  }, [
    parsedSpool,
    race,
    selectedCheckpointId,
    runners,
    existingChipReads,
    recordedBy,
    afterLocalInput,
    beforeLocalInput,
    selectedAntennas,
    duplicatePolicy,
    intermediateDedupeSec,
  ]);

  const filteredMatchedRows = useMemo(() => {
    if (!plan) return [];
    const q = deferredSearch.trim().toUpperCase().replace(/^#/, '');
    if (!q) return plan.matchedRows;
    return plan.matchedRows.filter((row) =>
      row.record.bibNumber.toUpperCase().includes(q)
      || row.runnerName.toUpperCase().includes(q)
      || row.distance.toUpperCase().includes(q)
      || row.epc.toUpperCase().includes(q),
    );
  }, [plan, deferredSearch]);

  const filteredUnmatchedRows = useMemo(() => {
    if (!plan) return [];
    const q = deferredSearch.trim().toUpperCase();
    if (!q) return plan.unmatchedUniqueEpcs;
    return plan.unmatchedUniqueEpcs.filter((row) => row.epc.toUpperCase().includes(q));
  }, [plan, deferredSearch]);

  const committedRemainingCount = useMemo(() => {
    if (!committedBatch) return 0;
    let remaining = 0;
    for (const id of committedBatch.ids) {
      if (pendingScanIds.has(id)) remaining += 1;
    }
    return remaining;
  }, [committedBatch, pendingScanIds]);

  const committedSyncedCount = committedBatch
    ? Math.max(0, committedBatch.total - committedRemainingCount)
    : 0;

  useEffect(() => {
    if (!onTransferDrainComplete) return;
    if (committedBatch && committedRemainingCount === 0 && !queueError) {
      const ackKey = `committed:${committedBatch.committedAt}:${committedBatch.total}`;
      if (ackedDrainKeyRef.current !== ackKey) {
        ackedDrainKeyRef.current = ackKey;
        const ids = parsedSpool?.events.map((ev) => ev.id);
        void onTransferDrainComplete(ids);
      }
      return;
    }
    if (
      loadedFromStationRef.current
      && parsedSpool
      && parsedSpool.events.length > 0
      && plan
      && plan.recordsToSave.length === 0
      && plan.alreadyRecordedCount > 0
    ) {
      const ackKey = `already:${race.id}:${parsedSpool.events.length}:${plan.alreadyRecordedCount}`;
      if (ackedDrainKeyRef.current !== ackKey) {
        ackedDrainKeyRef.current = ackKey;
        void onTransferDrainComplete(parsedSpool.events.map((ev) => ev.id));
      }
    }
  }, [
    committedBatch,
    committedRemainingCount,
    onTransferDrainComplete,
    parsedSpool,
    plan,
    queueError,
    race.id,
  ]);

  const toggleAntenna = (ant: number) => {
    setSelectedAntennas((prev) =>
      prev.includes(ant) ? prev.filter((item) => item !== ant) : [...prev, ant].sort((a, b) => a - b),
    );
  };

  const handleDownloadAuditCsv = () => {
    if (!plan || !selectedCheckpoint) return;
    const csv = buildSpoolAuditCsv(plan, selectedCheckpoint.label);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeSlug = race.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = url;
    a.download = `spool-transfer-${safeSlug}-${selectedCheckpoint.id}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCommit = () => {
    if (!plan || !selectedCheckpoint || isRaceCompleted) return;
    if (plan.recordsToSave.length === 0 && !(queueUnmatched && plan.unmatchedUniqueEpcs.length > 0)) {
      return;
    }
    const unmatchedToQueue: UnmatchedRfidEntry[] = queueUnmatched
      ? plan.unmatchedUniqueEpcs.map((u) => ({
          id: u.id,
          epc: u.epc,
          antenna: u.antenna,
          timestamp: u.timestamp,
          receivedAt: u.receivedAt,
          checkpointId: u.checkpointId,
          checkpointLabel: u.checkpointLabel,
          bridgeEventId: u.bridgeEventId,
          ...(u.readerSequence !== undefined ? { readerSequence: u.readerSequence } : {}),
          ...(u.monotonicTicks ? { monotonicTicks: u.monotonicTicks } : {}),
          ...(u.monotonicFrequency ? { monotonicFrequency: u.monotonicFrequency } : {}),
          ...(u.clockSource ? { clockSource: u.clockSource } : {}),
        }))
      : [];

    const queuedCount = onCommitSpoolImport(plan.recordsToSave, unmatchedToQueue);
    if (unmatchedToQueue.length > 0) {
      setUnmatchedAlreadyQueued(true);
    }
    setCommittedBatch({
      ids: plan.recordsToSave.map((r) => r.id),
      total: queuedCount > 0 ? queuedCount : plan.recordsToSave.length,
      unmatchedQueued: unmatchedToQueue.length,
      checkpointLabel: selectedCheckpoint.label,
      committedAt: new Date().toISOString(),
    });
  };

  const handleReopenClick = async () => {
    if (reopening) return;
    setReopening(true);
    try {
      await onReopenTiming();
    } finally {
      setReopening(false);
    }
  };

  const handleRetrySyncClick = async () => {
    if (retryingSync) return;
    setRetryingSync(true);
    try {
      await onRetryDatabaseSync();
    } finally {
      setRetryingSync(false);
    }
  };

  const stationQueuedCount = stationSpoolSummary?.totalCount ?? 0;

  return (
    <DialogSurface
      titleId={titleId}
      descriptionId={descId}
      onRequestClose={onClose}
      variant="sheet"
      scrollableBody={false}
      maxWidthCss="56rem"
      className="bg-[var(--surface-card)] text-[var(--text-primary)] shadow-2xl"
      bodyClassName="flex flex-col min-h-0"
    >
      {/* Pinned Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] px-4 sm:px-6 py-4 shrink-0">
        <div className="min-w-0 space-y-1">
          <h2 id={titleId} className="text-xl sm:text-2xl font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <ArrowRightLeft className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <span>Transfer Queued Scans</span>
          </h2>
          <p id={descId} className="text-xs text-[var(--text-secondary)]">
            Move queued RFID scans from the connected Timing Station into <strong className="font-semibold text-[var(--text-primary)]">{race.name}</strong> with original timestamps and bib IDs while keeping the spool intact.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close queued scan transfer"
          className="min-w-11 min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0 transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
        {/* Non-destructive failsafe guarantee */}
        <div className="rounded-xl border border-emerald-700/30 bg-emerald-500/10 px-3 py-2.5 flex items-start gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            <strong className="font-semibold">Non-destructive failsafe:</strong> Timing Station spool files (<code className="font-mono">spool.ndjson</code> and <code className="font-mono">dead-letter.ndjson</code>) are read-only and are never deleted or compacted. Matched scans save first to browser IndexedDB, then drain in 50-record batches to local storage and Cloud Firestore.
          </p>
        </div>

        {/* Race completed gate */}
        {isRaceCompleted && (
          <div
            role="alert"
            className="rounded-xl border border-amber-700/40 bg-amber-500/10 px-3 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                <strong className="font-semibold">Race timing is currently closed.</strong> You can review the queued scans now, then reopen timing so transferred scans can write to the database.
              </p>
            </div>
            {canReopenTiming && (
              <button
                type="button"
                disabled={reopening}
                onClick={() => { void handleReopenClick(); }}
                className="min-h-11 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold uppercase tracking-wider shrink-0 inline-flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
              >
                {reopening ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>{reopening ? 'Reopening...' : 'Reopen timing'}</span>
              </button>
            )}
          </div>
        )}

        {/* Source Selection: Connected Timing Station FIRST, Backup File Fallback SECOND */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-xl border border-emerald-700/35 bg-[var(--surface-inset)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <span className="flex items-center gap-2 min-w-0">
                <Server className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                <span className="truncate">1. Connected Timing Station</span>
              </span>
              {stationQueuedCount > 0 && (
                <span className="font-mono font-semibold text-xs px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-700/35 text-emerald-800 dark:text-emerald-300 tabular-nums shrink-0">
                  {stationQueuedCount.toLocaleString()} queued
                </span>
              )}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Streams queued scans directly from this Timing Station without plugging in the VF-787P reader and without deleting the spool.
            </p>
            <button
              type="button"
              disabled={loadingSource}
              onClick={() => { void handleTransferFromStation(); }}
              className="min-h-11 w-full rounded-xl bg-red-700 hover:bg-red-600 text-white px-4 text-xs font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
            >
              {loadingSource ? <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Server className="w-4 h-4" aria-hidden="true" />}
              <span>
                {parsedSpool
                  ? 'Reload from Timing Station'
                  : stationQueuedCount > 0
                    ? `Load ${stationQueuedCount.toLocaleString()} Queued Scans`
                    : lanConnected
                      ? 'Load from Timing Station'
                      : 'Check Connected Timing Station'}
              </span>
            </button>
          </div>

          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <HardDrive className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
              <span>2. Import Backup Spool File (Optional)</span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              For another laptop or archive copy: select <code className="font-mono">spool.ndjson</code> or <code className="font-mono">dead-letter.ndjson</code> directly.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".ndjson,.jsonl,.json,.txt"
              onChange={(e) => { void handleFilesSelected(e); }}
              aria-label="Choose RFID spool file"
              className="sr-only"
            />
            <button
              type="button"
              disabled={loadingSource}
              onClick={() => fileInputRef.current?.click()}
              className="min-h-11 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] hover:border-red-600/50 text-[var(--text-primary)] px-4 text-xs font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
            >
              {loadingSource ? <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" /> : <FileUp className="w-4 h-4" aria-hidden="true" />}
              <span>Choose spool.ndjson file</span>
            </button>
          </div>
        </div>

        {loadingSource && loadProgressText && (
          <div role="status" className="rounded-xl border border-sky-700/35 bg-sky-500/10 px-3 py-2.5 text-xs text-sky-800 dark:text-sky-300 space-y-2">
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
              <span>{loadProgressText}</span>
            </div>
            {loadProgressPct !== null && (
              <div className="w-full h-1.5 rounded-full bg-black/15 dark:bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-sky-600 transition-all duration-200"
                  style={{ width: `${loadProgressPct}%` }}
                />
              </div>
            )}
          </div>
        )}

        {loadError && (
          <p role="alert" className="rounded-xl border border-red-700/35 bg-red-500/10 px-3 py-2.5 text-xs font-semibold text-red-700 dark:text-red-400">
            {loadError}
          </p>
        )}

        {/* Loaded Spool Controls & Dry-Run Preview */}
        {parsedSpool && parsedSpool.events.length > 0 && plan && (
          <div className="space-y-4">
            {/* Source metadata strip */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <span className="font-semibold text-[var(--text-primary)] truncate">
                Source: {sourceLabel}
              </span>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[var(--text-secondary)]">
                <span>{parsedSpool.events.length.toLocaleString()} raw reads</span>
                <span aria-hidden="true">&bull;</span>
                <span>{parsedSpool.uniqueEpcs.toLocaleString()} unique tags</span>
                {parsedSpool.malformedLines > 0 && (
                  <>
                    <span aria-hidden="true">&bull;</span>
                    <span className="text-amber-800 dark:text-amber-300">{parsedSpool.malformedLines} malformed skipped</span>
                  </>
                )}
                {parsedSpool.earliestTimestamp && parsedSpool.latestTimestamp && (
                  <>
                    <span aria-hidden="true">&bull;</span>
                    <span>
                      {formatClockTime(parsedSpool.earliestTimestamp)} to {formatClockTime(parsedSpool.latestTimestamp)}
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Target Checkpoint + Policy + Antennas */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label htmlFor="spool-checkpoint-select" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Target Checkpoint
                </label>
                <select
                  id="spool-checkpoint-select"
                  value={selectedCheckpointId}
                  onChange={(e) => {
                    setSelectedCheckpointId(e.target.value);
                    setCommittedBatch(null);
                    setUnmatchedAlreadyQueued(false);
                  }}
                  className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                >
                  {orderedCheckpoints.map((cp, idx) => {
                    const phase = checkpointType(cp, idx, orderedCheckpoints.length);
                    const phaseLabel = phase === 'checkin' ? 'Check-In' : phase === 'start' ? 'Start' : phase === 'finish' ? 'Finish' : 'Split';
                    const redundant = cp.label.trim().toLowerCase() === phaseLabel.toLowerCase();
                    return (
                      <option key={cp.id} value={cp.id}>
                        {redundant ? cp.label : `${cp.label} (${phaseLabel})`}
                      </option>
                    );
                  })}
                </select>
              </div>

              {isOneTimeStation ? (
                <div className="space-y-1">
                  <label htmlFor="spool-dup-policy" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Repeated Tag Policy
                  </label>
                  <select
                    id="spool-dup-policy"
                    value={duplicatePolicy}
                    onChange={(e) => setDuplicatePolicy(e.target.value === 'latest' ? 'latest' : 'earliest')}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                  >
                    <option value="earliest">Keep earliest valid crossing (recommended)</option>
                    <option value="latest">Keep latest valid crossing</option>
                  </select>
                </div>
              ) : (
                <div className="space-y-1">
                  <label htmlFor="spool-dedupe-sec" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Split Dedupe Window (seconds)
                  </label>
                  <input
                    id="spool-dedupe-sec"
                    type="number"
                    min={1}
                    max={3600}
                    value={intermediateDedupeSec}
                    onChange={(e) => setIntermediateDedupeSec(Math.max(1, Number(e.target.value) || 60))}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                  />
                </div>
              )}

              <div className="space-y-1">
                <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Antennas ({selectedAntennas.length}/{parsedSpool.antennasPresent.length})
                </span>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {parsedSpool.antennasPresent.map((ant) => {
                    const active = selectedAntennas.includes(ant);
                    return (
                      <button
                        key={ant}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleAntenna(ant)}
                        className={`min-h-9 px-2.5 rounded-lg border text-xs font-mono font-semibold transition-colors ${
                          active
                            ? 'bg-red-700 border-red-700 text-white'
                            : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                        }`}
                      >
                        ANT{ant}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Optional Time Window Filter */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Optional Time Window Filter
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {race.gunStartTime && (
                    <button
                      type="button"
                      onClick={() => setAfterLocalInput(toLocalDateTimeInputValue(race.gunStartTime, race.date))}
                      className="min-h-9 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 transition-colors"
                    >
                      From gun start
                    </button>
                  )}
                  {(afterLocalInput || beforeLocalInput) && (
                    <button
                      type="button"
                      onClick={() => {
                        setAfterLocalInput('');
                        setBeforeLocalInput('');
                      }}
                      className="min-h-9 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      Full file span
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label htmlFor="spool-after-dt" className="block text-xs text-[var(--text-secondary)]">From (local time)</label>
                  <input
                    id="spool-after-dt"
                    type="datetime-local"
                    step="1"
                    value={afterLocalInput}
                    onChange={(e) => setAfterLocalInput(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="spool-before-dt" className="block text-xs text-[var(--text-secondary)]">To (local time)</label>
                  <input
                    id="spool-before-dt"
                    type="datetime-local"
                    step="1"
                    value={beforeLocalInput}
                    onChange={(e) => setBeforeLocalInput(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
                  />
                </div>
              </div>
            </div>

            {/* Summary Breakdown Tiles */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 tabular-nums">
              <div className="rounded-xl border border-emerald-700/35 bg-emerald-500/10 p-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">Ready to Transfer</p>
                <p className="text-xl sm:text-2xl font-semibold font-mono text-[var(--text-primary)] mt-1">
                  {plan.recordsToSave.length.toLocaleString()}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">Matched runner scans</p>
              </div>
              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Already Saved</p>
                <p className="text-xl sm:text-2xl font-semibold font-mono text-[var(--text-primary)] mt-1">
                  {plan.alreadyRecordedCount.toLocaleString()}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">Skipped safely</p>
              </div>
              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Collapsed</p>
                <p className="text-xl sm:text-2xl font-semibold font-mono text-[var(--text-primary)] mt-1">
                  {plan.collapsedDuplicateReads.toLocaleString()}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">Repeated reads</p>
              </div>
              <div className="rounded-xl border border-amber-700/35 bg-amber-500/10 p-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-300">Unmatched Tags</p>
                <p className="text-xl sm:text-2xl font-semibold font-mono text-[var(--text-primary)] mt-1">
                  {plan.unmatchedUniqueEpcs.length.toLocaleString()}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">{plan.unmatchedSightingsCount.toLocaleString()} sightings</p>
              </div>
            </div>

            {/* Preview Tabs & Search */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2" role="tablist" aria-label="Queued scan transfer preview lists">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === 'matched'}
                    onClick={() => {
                      setPreviewTab('matched');
                      setVisibleLimit(PREVIEW_PAGE_SIZE);
                    }}
                    className={`min-h-11 px-3 rounded-xl text-xs font-semibold uppercase tracking-wider transition-colors ${
                      previewTab === 'matched'
                        ? 'bg-red-700 text-white'
                        : 'bg-[var(--surface-card)] border border-[var(--border-default)] text-[var(--text-secondary)]'
                    }`}
                  >
                    Matched ({plan.matchedRows.length.toLocaleString()})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === 'unmatched'}
                    onClick={() => {
                      setPreviewTab('unmatched');
                      setVisibleLimit(PREVIEW_PAGE_SIZE);
                    }}
                    className={`min-h-11 px-3 rounded-xl text-xs font-semibold uppercase tracking-wider transition-colors ${
                      previewTab === 'unmatched'
                        ? 'bg-amber-600 text-white'
                        : 'bg-[var(--surface-card)] border border-[var(--border-default)] text-[var(--text-secondary)]'
                    }`}
                  >
                    Unmatched ({plan.unmatchedUniqueEpcs.length.toLocaleString()})
                  </button>
                </div>
                <div className="relative flex-1 sm:max-w-xs">
                  <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter bib, name, or EPC..."
                    aria-label="Filter spool preview rows"
                    className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] pl-9 pr-3 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                  />
                </div>
              </div>

              {previewTab === 'matched' ? (
                <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                  {filteredMatchedRows.length === 0 ? (
                    <p className="text-xs text-[var(--text-secondary)] py-4 text-center">
                      {plan.matchedRows.length === 0
                        ? 'No new matched runner scans to transfer for this checkpoint and filter.'
                        : 'No matched rows match your search filter.'}
                    </p>
                  ) : (
                    <>
                      {filteredMatchedRows.slice(0, visibleLimit).map((row) => (
                        <div
                          key={row.record.id}
                          className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="font-mono font-semibold text-[var(--text-primary)] shrink-0">#{row.record.bibNumber}</span>
                            <span className="font-semibold text-[var(--text-primary)] truncate">{row.runnerName}</span>
                            <span className="text-[var(--text-secondary)] shrink-0">{row.distance}</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[var(--text-secondary)] tabular-nums shrink-0">
                            <span className="text-[var(--text-primary)] font-semibold">{formatClockTime(row.record.timestamp)}</span>
                            <span>ANT{row.record.antenna ?? 1}</span>
                            {row.sightingCount > 1 && <span>({row.sightingCount} reads)</span>}
                          </div>
                        </div>
                      ))}
                      {filteredMatchedRows.length > visibleLimit && (
                        <button
                          type="button"
                          onClick={() => setVisibleLimit((prev) => prev + PREVIEW_PAGE_SIZE)}
                          className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 transition-colors"
                        >
                          Show more ({(filteredMatchedRows.length - visibleLimit).toLocaleString()} remaining)
                        </button>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {plan.unmatchedUniqueEpcs.length > 0 && (
                    <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={queueUnmatched}
                        onChange={(e) => setQueueUnmatched(e.target.checked)}
                        className="w-4 h-4 accent-red-700"
                      />
                      <span>Load unique unmatched tags into the Unmatched RFID panel (keeps original crossing time)</span>
                    </label>
                  )}
                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                    {filteredUnmatchedRows.length === 0 ? (
                      <p className="text-xs text-[var(--text-secondary)] py-4 text-center">
                        No unmatched EPC tags in this selection.
                      </p>
                    ) : (
                      <>
                        {filteredUnmatchedRows.slice(0, visibleLimit).map((u) => (
                          <div
                            key={u.epc}
                            className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs font-mono"
                          >
                            <span className="font-semibold text-[var(--text-primary)] truncate">{u.epc}</span>
                            <div className="flex items-center gap-2 text-[var(--text-secondary)] tabular-nums shrink-0">
                              <span>{formatClockTime(u.timestamp)}</span>
                              <span>ANT{u.antenna}</span>
                              <span>({u.sightingCount} reads)</span>
                            </div>
                          </div>
                        ))}
                        {filteredUnmatchedRows.length > visibleLimit && (
                          <button
                            type="button"
                            onClick={() => setVisibleLimit((prev) => prev + PREVIEW_PAGE_SIZE)}
                            className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)]"
                          >
                            Show more ({(filteredUnmatchedRows.length - visibleLimit).toLocaleString()} remaining)
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Live Database Drain Monitor */}
        {committedBatch && (
          <div
            role="status"
            className={`rounded-xl border p-3.5 space-y-2 text-xs ${
              committedRemainingCount === 0 && !queueError
                ? 'border-emerald-700/40 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
                : 'border-sky-700/40 bg-sky-500/10 text-sky-900 dark:text-sky-200'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-2">
                {committedRemainingCount === 0 && !queueError ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <RefreshCw className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                )}
                <span>
                  {committedRemainingCount === 0 && !queueError
                    ? `Database drain complete: ${committedBatch.total.toLocaleString()} scan(s) saved for ${committedBatch.checkpointLabel}`
                    : `Draining to database: ${committedSyncedCount.toLocaleString()} / ${committedBatch.total.toLocaleString()} synced (${committedRemainingCount.toLocaleString()} in IndexedDB failsafe queue)`}
                </span>
              </span>
              {committedRemainingCount > 0 && (
                <button
                  type="button"
                  disabled={retryingSync}
                  onClick={() => { void handleRetrySyncClick(); }}
                  className="min-h-9 px-3 rounded-lg bg-sky-700 hover:bg-sky-600 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  {retryingSync ? 'Syncing...' : 'Retry Sync Now'}
                </button>
              )}
            </div>
            {committedBatch.total > 0 && (
              <div className="w-full h-2 rounded-full bg-black/15 dark:bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 transition-all duration-200"
                  style={{ width: `${Math.round((committedSyncedCount / committedBatch.total) * 100)}%` }}
                />
              </div>
            )}
            {committedBatch.unmatchedQueued > 0 && (
              <p className="text-xs text-[var(--text-secondary)]">
                Also loaded {committedBatch.unmatchedQueued.toLocaleString()} unique unmatched tag(s) into the Unmatched RFID panel.
              </p>
            )}
            {queueError && (
              <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">
                Sync notice: {queueError} (Scans remain stored safely in browser IndexedDB and your Timing Station spool.)
              </p>
            )}
          </div>
        )}
      </div>

      {/* Pinned Footer Actions */}
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 px-4 sm:px-6 py-3 border-t border-[var(--border-default)] bg-[var(--surface-card)] shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            Close
          </button>
          {plan && (plan.matchedRows.length > 0 || plan.unmatchedUniqueEpcs.length > 0) && (
            <button
              type="button"
              onClick={handleDownloadAuditCsv}
              className="min-h-11 px-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] hover:border-red-600/50 inline-flex items-center gap-2 transition-colors"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Export Audit CSV</span>
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={
            !plan
            || isRaceCompleted
            || (plan.recordsToSave.length === 0 && (unmatchedAlreadyQueued || !(queueUnmatched && plan.unmatchedUniqueEpcs.length > 0)))
          }
          onClick={handleCommit}
          className="min-h-11 px-5 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
        >
          <Database className="w-4 h-4" aria-hidden="true" />
          <span>
            {plan && plan.recordsToSave.length > 0
              ? `Transfer & Drain ${plan.recordsToSave.length.toLocaleString()} Scan${plan.recordsToSave.length === 1 ? '' : 's'} to Database`
              : plan && !unmatchedAlreadyQueued && queueUnmatched && plan.unmatchedUniqueEpcs.length > 0
                ? `Queue ${plan.unmatchedUniqueEpcs.length.toLocaleString()} Unmatched Tag${plan.unmatchedUniqueEpcs.length === 1 ? '' : 's'}`
                : committedBatch
                  ? 'All Transferred Scans Saved'
                  : 'Transfer & Drain to Database'}
          </span>
        </button>
      </div>
    </DialogSurface>
  );
}
