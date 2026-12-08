import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  BookOpen,
  Cpu,
  Database,
  FlaskConical,
  Headphones,
  Radio,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { SplitDequeSnapshot } from '../../lib/splitDeque';
import type { StationSpoolSummary } from './SpoolImportModal';

interface TechnicalDiagnosticsDrawerProps {
  open: boolean;
  onClose: () => void;
  raceId: string;
  raceName: string;
  lanConnected: boolean;
  bridgeEndpointReady: boolean;
  bridgeConnectionMessage: string;
  pendingScanCount: number;
  queueError: string | null;
  dequeStats: SplitDequeSnapshot;
  stationSpoolSummary: StationSpoolSummary | null;
  livePayloadBytes: number;
  canScan: boolean;
  testMode?: boolean;
  canToggleTestMode?: boolean;
  onToggleTestMode?: () => void;
  onRetryScanSync?: () => void;
  onOpenSpoolImport: () => void;
  onOpenZoneTest: () => void;
  onOpenGuide?: () => void;
}

const FIRESTORE_DOC_LIMIT_BYTES = 1_048_576;

export function TechnicalDiagnosticsDrawer({
  open,
  onClose,
  raceId,
  raceName,
  lanConnected,
  bridgeEndpointReady,
  bridgeConnectionMessage,
  pendingScanCount,
  queueError,
  dequeStats,
  stationSpoolSummary,
  livePayloadBytes,
  canScan,
  testMode = false,
  canToggleTestMode = false,
  onToggleTestMode,
  onRetryScanSync,
  onOpenSpoolImport,
  onOpenZoneTest,
  onOpenGuide,
}: TechnicalDiagnosticsDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const payloadPct = Math.min(100, Math.round((livePayloadBytes / FIRESTORE_DOC_LIMIT_BYTES) * 100));
  const payloadKb = (livePayloadBytes / 1024).toFixed(1);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Timing Tools and Diagnostics"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md h-full bg-[var(--surface-card)] border-l border-[var(--border-default)] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-default)] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              Timing Tools &amp; Diagnostics
            </h2>
            <p className="text-xs font-normal text-[var(--text-secondary)] truncate">
              {raceName} · ID {raceId}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close diagnostics"
            className="w-11 h-11 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Quick Operational Tools */}
          <section className="glass-inset rounded-2xl p-4 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Quick Tools
            </h3>
            <div className="grid grid-cols-1 gap-2">
              {canToggleTestMode && onToggleTestMode && (
                <button
                  type="button"
                  aria-pressed={testMode}
                  onClick={() => {
                    onToggleTestMode();
                    onClose();
                  }}
                  className={`w-full min-h-11 rounded-xl border px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                    testMode
                      ? 'border-amber-600 bg-amber-500 text-black'
                      : 'border-[var(--border-default)] bg-[var(--surface-card)] hover:border-amber-500/60 text-[var(--text-primary)]'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <FlaskConical className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold">
                        {testMode ? 'Practice Mode: ON' : 'Enable Practice Mode'}
                      </span>
                      <span className={`block text-xs font-normal ${testMode ? 'text-black/80' : 'text-[var(--text-secondary)]'}`}>
                        Isolated rehearsal; live race updates stay locked.
                      </span>
                    </span>
                  </span>
                  <span className="text-xs font-mono font-semibold shrink-0">
                    {testMode ? 'Exit' : 'Start'}
                  </span>
                </button>
              )}

              {canScan && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSpoolImport();
                  }}
                  className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 px-3 py-2 text-xs font-semibold text-[var(--text-primary)] flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                    <span>Read-Only Spool Transfer</span>
                  </span>
                  {stationSpoolSummary && stationSpoolSummary.totalCount > 0 && (
                    <span className="rounded-lg bg-emerald-500/15 border border-emerald-700/35 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-800 dark:text-emerald-300 tabular-nums">
                      {stationSpoolSummary.totalCount.toLocaleString()}
                    </span>
                  )}
                </button>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenZoneTest();
                  }}
                  className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-sky-600/50 px-3 py-2 text-xs font-semibold text-[var(--text-primary)] flex items-center justify-center gap-2 transition-colors"
                >
                  <Headphones className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" aria-hidden="true" />
                  <span>Test Chip &amp; Audio</span>
                </button>

                {onOpenGuide && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenGuide();
                    }}
                    className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 px-3 py-2 text-xs font-semibold text-[var(--text-primary)] flex items-center justify-center gap-2 transition-colors"
                  >
                    <BookOpen className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Console Guide</span>
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* Connectivity */}
          <section className="glass-inset rounded-2xl p-4 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
              {lanConnected ? <Wifi className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" /> : <WifiOff className="w-3.5 h-3.5 text-red-500" aria-hidden="true" />}
              Station &amp; Network Link
            </h3>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2.5">
                <span className="text-[var(--text-secondary)] block">LAN Server</span>
                <strong className={lanConnected ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>
                  {lanConnected ? 'Connected' : 'Offline'}
                </strong>
              </div>
              <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2.5">
                <span className="text-[var(--text-secondary)] block">RFID Bridge</span>
                <strong className={bridgeEndpointReady ? 'text-sky-700 dark:text-sky-300' : 'text-[var(--text-primary)]'}>
                  {bridgeEndpointReady ? 'Streaming' : 'Standby'}
                </strong>
              </div>
            </div>
            {bridgeConnectionMessage && (
              <p className="text-xs text-[var(--text-secondary)]">{bridgeConnectionMessage}</p>
            )}
          </section>

          {/* SplitDeque & Offline Sync Queue */}
          <section className="glass-inset rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
                Scan Queue &amp; Offline Sync
              </h3>
              {pendingScanCount > 0 && onRetryScanSync && (
                <button
                  type="button"
                  onClick={onRetryScanSync}
                  className="min-h-9 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Sync now
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
              <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2.5">
                <span className="font-sans text-[var(--text-secondary)] block">Scans Waiting</span>
                <strong className="text-[var(--text-primary)]">{dequeStats.queued}</strong>
              </div>
              <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2.5">
                <span className="font-sans text-[var(--text-secondary)] block">Processed Total</span>
                <strong className="text-[var(--text-primary)]">{dequeStats.processedTotal.toLocaleString()}</strong>
              </div>
              <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2.5">
                <span className="font-sans text-[var(--text-secondary)] block">Pending Sync</span>
                <strong className={pendingScanCount > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'}>
                  {pendingScanCount}
                </strong>
              </div>
              <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2.5">
                <span className="font-sans text-[var(--text-secondary)] block">Dropped Splits</span>
                <strong className={dequeStats.dropped > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>
                  {dequeStats.dropped}
                </strong>
              </div>
            </div>
            {queueError && (
              <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">
                {queueError}
              </p>
            )}
          </section>

          {/* Station Spool Backup Inspector */}
          <section className="glass-inset rounded-2xl p-4 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Timing Station Spool Backup
            </h3>
            {stationSpoolSummary ? (
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                  <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2">
                    <span className="font-sans text-[var(--text-secondary)] block">Spool</span>
                    <strong className="text-[var(--text-primary)]">{stationSpoolSummary.spoolCount}</strong>
                  </div>
                  <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2">
                    <span className="font-sans text-[var(--text-secondary)] block">Dead Letter</span>
                    <strong className="text-[var(--text-primary)]">{stationSpoolSummary.deadLetterCount}</strong>
                  </div>
                  <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2">
                    <span className="font-sans text-[var(--text-secondary)] block">Station Backup Log</span>
                    <strong className="text-[var(--text-primary)]">{stationSpoolSummary.serverWalCount}</strong>
                  </div>
                </div>
                {(stationSpoolSummary.transferredCount ?? 0) > 0 && (
                  <p className="text-xs font-mono text-emerald-700 dark:text-emerald-300 tabular-nums">
                    Transferred to this race: {stationSpoolSummary.transferredCount?.toLocaleString()} scan(s)
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-[var(--text-secondary)]">
                Connect to the local Timing Station server to inspect queued backup files.
              </p>
            )}
          </section>

          {/* Public Payload Budget */}
          <section className="glass-inset rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
                Live Results Size
              </span>
              <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                {payloadKb} KB / 1024 KB ({payloadPct}%)
              </span>
            </div>
            <div className="h-2 rounded-full bg-black/15 dark:bg-white/10 overflow-hidden">
              <div
                className={`h-full rounded-full ${payloadPct > 80 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                style={{ width: `${payloadPct}%` }}
              />
            </div>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
