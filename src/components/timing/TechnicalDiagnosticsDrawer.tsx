import React, { useEffect } from 'react';
import { X, Cpu, Database, Wifi, WifiOff, Radio, Headphones, Activity } from 'lucide-react';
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
  onOpenSpoolImport: () => void;
  onOpenZoneTest: () => void;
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
  onOpenSpoolImport,
  onOpenZoneTest,
}: TechnicalDiagnosticsDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const payloadPct = Math.min(100, Math.round((livePayloadBytes / FIRESTORE_DOC_LIMIT_BYTES) * 100));
  const payloadKb = (livePayloadBytes / 1024).toFixed(1);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Timing Console Diagnostics"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md h-full bg-[var(--surface-card)] border-l border-[var(--border-default)] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-default)] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              Technical Diagnostics
            </h2>
            <p className="text-xs text-[var(--text-secondary)] truncate">
              {raceName} · ID {raceId}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close diagnostics"
            className="w-11 h-11 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Connectivity */}
          <section className="glass-inset rounded-2xl p-3.5 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
              {lanConnected ? <Wifi className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" /> : <WifiOff className="w-3.5 h-3.5 text-red-500" aria-hidden="true" />}
              Station & Network Link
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
          <section className="glass-inset rounded-2xl p-3.5 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
              Split Ingestion & Offline Queue
            </h3>
            <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
              <div className="rounded-xl bg-[var(--surface-card)] border border-[var(--border-default)] p-2.5">
                <span className="font-sans text-[var(--text-secondary)] block">Deque Queued</span>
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
          <section className="glass-inset rounded-2xl p-3.5 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Timing Station Spool Backup
            </h3>
            {stationSpoolSummary ? (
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
                  <span className="font-sans text-[var(--text-secondary)] block">Server WAL</span>
                  <strong className="text-[var(--text-primary)]">{stationSpoolSummary.serverWalCount}</strong>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[var(--text-secondary)]">
                Connect to the local Timing Station server to inspect queued backup files.
              </p>
            )}
            {canScan && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSpoolImport();
                }}
                className="w-full min-h-11 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] hover:border-red-600/50 text-xs font-semibold text-[var(--text-primary)] flex items-center justify-center gap-2 transition-colors"
              >
                <Database className="w-4 h-4" aria-hidden="true" />
                Open Read-Only Spool Transfer
              </button>
            )}
          </section>

          {/* Public Payload Budget */}
          <section className="glass-inset rounded-2xl p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
                Live Broadcast Payload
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

          {/* Hardware Alignment Shortcut */}
          <section className="glass-inset rounded-2xl p-3.5 space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-sky-500" aria-hidden="true" />
              Chute Antenna Test
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Check left/right antenna balance and finish mat read strength before gun start.
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenZoneTest();
              }}
              className="w-full min-h-11 rounded-xl bg-sky-700 hover:bg-sky-600 text-xs font-semibold text-white flex items-center justify-center gap-2 transition-colors"
            >
              <Headphones className="w-4 h-4" aria-hidden="true" />
              Open Test Chip & Audio
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
