import React, { useCallback, useEffect, useId, useState } from 'react';
import { Eye, EyeOff, KeyRound, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { accessCommand } from '../../lib/access';
import { isValidDevModePin } from '../../lib/devMode';
import { formatDateTime } from '../../lib/preciseTime';
import { useFeedback } from '../ui/FeedbackProvider';

interface DevModeStatusResponse {
  configured?: boolean;
  updatedAt?: string | null;
  updatedByName?: string | null;
}

export default function DeveloperModePinCard({ compact = false }: { compact?: boolean }) {
  const fieldId = useId();
  const { confirm, notify } = useFeedback();
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [updatedByName, setUpdatedByName] = useState<string | null>(null);
  const [statusError, setStatusError] = useState('');

  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [formNotice, setFormNotice] = useState('');

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setStatusError('');
    try {
      const result = (await accessCommand('dev-mode/status', {})) as DevModeStatusResponse;
      setConfigured(result?.configured === true);
      setUpdatedAt(typeof result?.updatedAt === 'string' ? result.updatedAt : null);
      setUpdatedByName(typeof result?.updatedByName === 'string' ? result.updatedByName : null);
    } catch (err) {
      setStatusError(
        err instanceof Error
          ? err.message
          : 'Could not load Developer Mode PIN status. Deploy accessApi if this route is not yet active.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    setFormNotice('');

    const trimmedPin = pin.trim();
    const trimmedConfirm = confirmPin.trim();
    if (!isValidDevModePin(trimmedPin)) {
      setFormError('Developer Mode PIN must be 4 to 12 letters or numbers.');
      return;
    }
    if (trimmedPin !== trimmedConfirm) {
      setFormError('PIN confirmation does not match.');
      return;
    }

    setSaving(true);
    try {
      const result = (await accessCommand('dev-mode/pin', { pin: trimmedPin })) as DevModeStatusResponse;
      setConfigured(result?.configured === true);
      setUpdatedAt(typeof result?.updatedAt === 'string' ? result.updatedAt : new Date().toISOString());
      setUpdatedByName(typeof result?.updatedByName === 'string' ? result.updatedByName : null);
      setPin('');
      setConfirmPin('');
      setFormNotice('Developer Mode PIN updated. Existing PIN attempts use the new PIN immediately.');
      notify({
        tone: 'success',
        title: 'Developer Mode PIN saved',
        message: 'Runners with the new PIN can unlock Simulated GPS testing on Test Races and Free Run.',
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save Developer Mode PIN.');
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    const approved = await confirm({
      title: 'Clear Developer Mode PIN?',
      message: 'Removes the server PIN so runners cannot unlock Developer Mode until an Admin sets a new PIN.',
      confirmLabel: 'Clear PIN',
      cancelLabel: 'Keep PIN',
      destructive: true,
    });
    if (!approved) return;

    setSaving(true);
    setFormError('');
    setFormNotice('');
    try {
      const result = (await accessCommand('dev-mode/pin', { clear: true })) as DevModeStatusResponse;
      setConfigured(result?.configured === true);
      setUpdatedAt(typeof result?.updatedAt === 'string' ? result.updatedAt : new Date().toISOString());
      setUpdatedByName(typeof result?.updatedByName === 'string' ? result.updatedByName : null);
      setFormNotice('Developer Mode PIN cleared.');
      notify({
        tone: 'info',
        title: 'Developer Mode PIN cleared',
        message: 'Runner unlock requests are disabled until a new PIN is saved.',
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to clear Developer Mode PIN.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby={`${fieldId}-heading`}
      className={`rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] ${compact ? 'p-4' : 'p-5 sm:p-6'} space-y-4`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <KeyRound className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <h3 id={`${fieldId}-heading`} className="text-sm font-semibold text-[var(--text-primary)]">
              Admin Settings: Runner Developer Mode PIN
            </h3>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                configured
                  ? 'border-emerald-700/35 bg-emerald-500/12 text-emerald-800 dark:text-emerald-300'
                  : 'border-amber-700/35 bg-amber-500/12 text-amber-800 dark:text-amber-300'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{loading ? 'Checking...' : configured ? 'PIN configured' : 'Not configured'}</span>
            </span>
          </div>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Required when a runner taps the App Version 3 times in Settings &amp; Security to unlock Simulated GPS running. Simulated GPS only works on Test Races and Free Run, never live races.
          </p>
          {updatedAt && (
            <p className="text-xs text-[var(--text-secondary)]">
              Last updated {formatDateTime(updatedAt)}
              {updatedByName ? ` by ${updatedByName}` : ''}.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading || saving}
          aria-label="Refresh Developer Mode PIN status"
          className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 shrink-0 disabled:opacity-55"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {statusError && (
        <p role="alert" className="rounded-xl border border-amber-700/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          {statusError}
        </p>
      )}
      {formError && (
        <p role="alert" className="rounded-xl border border-red-700/35 bg-red-500/10 px-3 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300">
          {formError}
        </p>
      )}
      {formNotice && (
        <p role="status" className="rounded-xl border border-emerald-700/35 bg-emerald-500/10 px-3 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
          {formNotice}
        </p>
      )}

      <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${fieldId}-pin`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
              New Developer PIN (4 to 12 letters or digits)
            </label>
            <div className="relative">
              <input
                id={`${fieldId}-pin`}
                type={showPin ? 'text' : 'password'}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                disabled={saving}
                autoComplete="new-password"
                maxLength={12}
                placeholder="Enter PIN"
                className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 pr-11 text-sm font-mono font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60"
              />
              <button
                type="button"
                onClick={() => setShowPin((prev) => !prev)}
                aria-label={showPin ? 'Hide Developer PIN' : 'Show Developer PIN'}
                className="absolute right-1 top-1/2 -translate-y-1/2 min-h-9 min-w-9 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {showPin ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor={`${fieldId}-confirm-pin`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
              Confirm PIN
            </label>
            <input
              id={`${fieldId}-confirm-pin`}
              type={showPin ? 'text' : 'password'}
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value)}
              disabled={saving}
              autoComplete="new-password"
              maxLength={12}
              placeholder="Re-enter PIN"
              className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-sm font-mono font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {configured ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleClear()}
              className="min-h-11 px-4 rounded-xl border border-red-700/40 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-700 hover:text-white inline-flex items-center gap-1.5 transition-colors disabled:opacity-55"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Clear PIN</span>
            </button>
          ) : (
            <span className="text-xs text-[var(--text-secondary)]">Stored salted &amp; hashed on the server.</span>
          )}

          <button
            type="submit"
            disabled={saving}
            className="min-h-11 px-5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider inline-flex items-center gap-2 transition-colors disabled:opacity-55"
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{saving ? 'Saving...' : configured ? 'Update PIN' : 'Save PIN'}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
