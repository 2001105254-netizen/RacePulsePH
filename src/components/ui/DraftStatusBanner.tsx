import { CheckCircle2, CloudOff, History, RotateCcw, Trash2 } from 'lucide-react';
import type { StoredDraftRecord } from '../../lib/draftStore';

interface DraftStatusBannerProps<T = unknown> {
  isOnline: boolean;
  isDirty: boolean;
  lastSavedAt: string | null;
  hadOmittedLocalBinary?: boolean;
  pendingRecovery: StoredDraftRecord<T> | null;
  serverNewerConflict?: boolean;
  otherSavedDrafts?: StoredDraftRecord<T>[];
  onRestore: (entityKey?: string) => void;
  onDiscard: (entityKey?: string) => void;
  entityNoun?: string;
}

function formatSavedTime(iso: string | null): string {
  if (!iso) return 'just now';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return 'just now';
  return new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function DraftStatusBanner<T>({
  isOnline,
  isDirty,
  lastSavedAt,
  hadOmittedLocalBinary = false,
  pendingRecovery,
  serverNewerConflict = false,
  otherSavedDrafts = [],
  onRestore,
  onDiscard,
  entityNoun = 'configuration',
}: DraftStatusBannerProps<T>) {
  const resumableNewDraft = otherSavedDrafts.find((item) => item.entityKey === 'new') ?? null;

  if (!pendingRecovery && !isDirty && !resumableNewDraft && isOnline) {
    return null;
  }

  return (
    <div className="space-y-2">
      {pendingRecovery && (
        <div
          role="status"
          className="rounded-xl border border-amber-600/40 dark:border-amber-400/40 bg-amber-500/10 px-3.5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <History className="w-4 h-4 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-semibold text-amber-950 dark:text-amber-200">
                Unsaved local draft found for {pendingRecovery.label} (saved {formatSavedTime(pendingRecovery.updatedAt)})
              </p>
              {serverNewerConflict && (
                <p className="text-xs text-amber-900 dark:text-amber-300">
                  The saved {entityNoun} on the server changed after this local draft was written.
                </p>
              )}
              {pendingRecovery.hadOmittedLocalBinary && (
                <p className="text-xs text-amber-900 dark:text-amber-300">
                  Large local image previews are not cached offline; re-pick un-uploaded files after restoring.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onRestore(pendingRecovery.entityKey)}
              className="min-h-11 px-3.5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Restore Draft</span>
            </button>
            <button
              type="button"
              onClick={() => onDiscard(pendingRecovery.entityKey)}
              className="min-h-11 px-3 rounded-xl border border-[var(--border-control)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Discard</span>
            </button>
          </div>
        </div>
      )}

      {!pendingRecovery && resumableNewDraft && (
        <div
          role="status"
          className="rounded-xl border border-sky-600/35 dark:border-sky-400/35 bg-sky-500/10 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
        >
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0" aria-hidden="true" />
            <p className="text-xs font-semibold text-sky-950 dark:text-sky-200 truncate">
              Unfinished new {entityNoun} draft: {resumableNewDraft.label} ({formatSavedTime(resumableNewDraft.updatedAt)})
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onRestore(resumableNewDraft.entityKey)}
              className="min-h-10 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Resume</span>
            </button>
            <button
              type="button"
              onClick={() => onDiscard(resumableNewDraft.entityKey)}
              className="min-h-10 px-3 rounded-xl border border-[var(--border-control)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {(!isOnline || isDirty) && (
        <div
          role="status"
          className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
            !isOnline
              ? 'border-amber-600/45 bg-amber-500/10 text-amber-950 dark:text-amber-200'
              : 'border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {!isOnline ? (
              <CloudOff className="w-4 h-4 text-amber-800 dark:text-amber-300 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            )}
            <span className={!isOnline ? 'font-semibold' : ''}>
              {!isOnline
                ? `Offline mode: ${isDirty ? 'changes saved on this device' : 'local draft storage ready'}${lastSavedAt ? ` at ${formatSavedTime(lastSavedAt)}` : ''}. Reconnect to publish.`
                : lastSavedAt
                  ? `Draft saved locally at ${formatSavedTime(lastSavedAt)}.`
                  : 'Unsaved edits are queued for local backup.'}
              {hadOmittedLocalBinary ? ' Re-select un-uploaded images before publishing.' : ''}
            </span>
          </div>

          {isDirty && lastSavedAt && (
            <button
              type="button"
              onClick={() => onDiscard()}
              className="min-h-9 px-2.5 rounded-lg border border-[var(--border-control)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              Clear local draft
            </button>
          )}
        </div>
      )}
    </div>
  );
}
