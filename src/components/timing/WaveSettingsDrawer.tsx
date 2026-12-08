import React, { useEffect, useState } from 'react';
import { CalendarClock, Clock, Radio, ShieldAlert, X } from 'lucide-react';
import { DEFAULT_PRE_START_LEAD_MINUTES, resolveWaveTimingSettings } from '../../lib/rfidAutoArm';
import type { WaveTimingSettings } from '../../types';
import { toLocalDateTimeInputValue } from './timingConsoleHelpers';

interface WaveSettingsDrawerProps {
  open: boolean;
  waveKey: string;
  waveStartIso?: string;
  initialSettings: WaveTimingSettings;
  canEditSchedule: boolean;
  saving?: boolean;
  onClose: () => void;
  onSave: (payload: {
    waveKey: string;
    settings: WaveTimingSettings;
    scheduledGunTimeIso?: string;
  }) => Promise<void> | void;
}

/**
 * Slide-over drawer scoped strictly to one distance wave inside Start Roll-Call.
 * Replaces global timing defaults with per-wave gun schedule, pre-start lead window,
 * Start RFID auto-arm lead, late-start threshold, Finish auto-arm, and minimum finish floor.
 */
export function WaveSettingsDrawer({
  open,
  waveKey,
  waveStartIso,
  initialSettings,
  canEditSchedule,
  saving = false,
  onClose,
  onSave,
}: WaveSettingsDrawerProps) {
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [draft, setDraft] = useState<WaveTimingSettings>(initialSettings);

  useEffect(() => {
    if (!open) return;
    setDraft(resolveWaveTimingSettings({ waveTimingSettings: { [waveKey]: initialSettings } }, waveKey));
    setScheduledLocal(toLocalDateTimeInputValue(waveStartIso));
  }, [open, waveKey, waveStartIso, initialSettings]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const preStartLeadMinutes = Math.max(
      0,
      Math.min(120, Math.round(Number(draft.preStartLeadMinutes ?? DEFAULT_PRE_START_LEAD_MINUTES) || 0)),
    );
    const autoArmLeadSeconds = Math.max(
      0,
      Math.min(120, Math.round(Number(draft.autoArmLeadSeconds) || 0)),
    );
    const lateStartWindowMinutes = Math.max(
      1,
      Math.min(180, Math.round(Number(draft.lateStartWindowMinutes) || 10)),
    );
    const parsedMinFinish = draft.minExpectedFinishMinutes !== undefined && Number.isFinite(Number(draft.minExpectedFinishMinutes)) && Number(draft.minExpectedFinishMinutes) > 0
      ? Math.max(1, Math.min(1440, Math.round(Number(draft.minExpectedFinishMinutes))))
      : undefined;

    const sanitizedSettings: WaveTimingSettings = {
      preStartLeadMinutes,
      autoArmStartRfid: Boolean(draft.autoArmStartRfid),
      autoArmLeadSeconds,
      lateStartWindowMinutes,
      autoArmFinishAfterLateWindow: Boolean(draft.autoArmFinishAfterLateWindow),
      ...(parsedMinFinish !== undefined ? { minExpectedFinishMinutes: parsedMinFinish } : {}),
    };

    const parsedScheduleMs = scheduledLocal ? new Date(scheduledLocal).getTime() : Number.NaN;
    const scheduledGunTimeIso = Number.isFinite(parsedScheduleMs)
      ? new Date(parsedScheduleMs).toISOString()
      : undefined;

    await onSave({
      waveKey,
      settings: sanitizedSettings,
      ...(canEditSchedule && scheduledGunTimeIso ? { scheduledGunTimeIso } : {}),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="presentation">
      <div
        className="fixed inset-0 bg-black/55 backdrop-blur-xs"
        onClick={() => {
          if (!saving) onClose();
        }}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="wave-settings-drawer-title"
        className="relative z-10 w-full max-w-md h-full bg-[var(--surface-card)] border-l border-[var(--border-strong)] shadow-2xl flex flex-col"
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[var(--border-default)] shrink-0">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
              Wave Automation Rules
            </p>
            <h2 id="wave-settings-drawer-title" className="text-base font-display font-semibold text-[var(--text-primary)] truncate">
              {waveKey} Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label={`Close ${waveKey} settings`}
            className="w-11 h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => { void handleSubmit(e); }} className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          <div className="glass-inset rounded-xl p-3.5 space-y-2">
            <label htmlFor="wave-drawer-gun-time" className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <CalendarClock className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <span>Scheduled Gun Start Time</span>
            </label>
            <input
              id="wave-drawer-gun-time"
              type="datetime-local"
              step="1"
              disabled={!canEditSchedule || saving}
              value={scheduledLocal}
              onChange={(e) => setScheduledLocal(e.target.value)}
              className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-mono font-semibold text-[var(--text-primary)] disabled:opacity-60"
            />
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Sets the official gun clock for {waveKey} and drives the header pre-start countdown.
            </p>
          </div>

          <div className="glass-inset rounded-xl p-3.5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Clock className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" aria-hidden="true" />
              <span>Pre-Start &amp; RFID Arming Windows</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)] block">
                  Pre-Start Lead (min)
                </span>
                <input
                  type="number"
                  min={0}
                  max={120}
                  disabled={saving}
                  value={draft.preStartLeadMinutes ?? DEFAULT_PRE_START_LEAD_MINUTES}
                  onChange={(e) => setDraft({ ...draft, preStartLeadMinutes: Number(e.target.value) })}
                  className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 font-mono text-xs font-semibold text-[var(--text-primary)]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)] block">
                  Start RFID Lead (sec)
                </span>
                <input
                  type="number"
                  min={0}
                  max={120}
                  disabled={saving}
                  value={draft.autoArmLeadSeconds}
                  onChange={(e) => setDraft({ ...draft, autoArmLeadSeconds: Number(e.target.value) })}
                  className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 font-mono text-xs font-semibold text-[var(--text-primary)]"
                />
              </label>
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                disabled={saving}
                checked={draft.autoArmStartRfid}
                onChange={(e) => setDraft({ ...draft, autoArmStartRfid: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded accent-red-600 shrink-0"
              />
              <span className="text-xs text-[var(--text-primary)] leading-snug">
                Auto-arm Start RFID at T-{Math.max(0, Math.round(Number(draft.autoArmLeadSeconds) || 0))}s before gun fire
              </span>
            </label>
          </div>

          <div className="glass-inset rounded-xl p-3.5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Radio className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
              <span>Late-Start Cutoff &amp; Finish Auto-Arm</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)] block">
                  Late Flag Threshold (min)
                </span>
                <input
                  type="number"
                  min={1}
                  max={180}
                  disabled={saving}
                  value={draft.lateStartWindowMinutes}
                  onChange={(e) => setDraft({ ...draft, lateStartWindowMinutes: Number(e.target.value) })}
                  className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 font-mono text-xs font-semibold text-[var(--text-primary)]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)] block">
                  Min Finish Floor (min, opt)
                </span>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  placeholder="Off"
                  disabled={saving}
                  value={draft.minExpectedFinishMinutes ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    setDraft({
                      ...draft,
                      minExpectedFinishMinutes: raw === '' ? undefined : Number(raw),
                    });
                  }}
                  className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 font-mono text-xs font-semibold text-[var(--text-primary)]"
                />
              </label>
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                disabled={saving}
                checked={draft.autoArmFinishAfterLateWindow}
                onChange={(e) => setDraft({ ...draft, autoArmFinishAfterLateWindow: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded accent-emerald-600 shrink-0"
              />
              <span className="text-xs text-[var(--text-primary)] leading-snug">
                Auto-arm Finish Line for {waveKey} after {Math.max(1, Math.round(Number(draft.lateStartWindowMinutes) || 10))}m late window
              </span>
            </label>

            <div className="rounded-lg border border-amber-700/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Runners crossing after gun + {Math.max(1, Math.round(Number(draft.lateStartWindowMinutes) || 10))}m without a Start scan are preserved and flagged as Late without Start.
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="flex-1 min-h-11 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider disabled:opacity-50 transition-colors"
            >
              {saving ? 'Saving...' : 'Save Wave Settings'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
