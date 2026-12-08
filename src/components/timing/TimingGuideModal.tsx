import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Database,
  FlaskConical,
  Keyboard,
  Search,
  Settings,
  X,
} from 'lucide-react';
import {
  TIMING_GUIDE_SECTIONS,
  TIMING_KEYBOARD_SHORTCUTS,
  filterTimingGuideEntries,
  getAllTimingGuideEntries,
  resolveGuideSectionForMode,
  type TimingGuideEntry,
  type TimingGuideSectionId,
} from '../../lib/timingGuide';
import type { TimingConsoleMode } from '../../lib/timingWorkspaces';
import DialogSurface from '../ui/DialogSurface';

interface TimingGuideModalProps {
  open: boolean;
  onClose: () => void;
  activeMode: TimingConsoleMode;
  canPayments: boolean;
  canScan: boolean;
  testMode: boolean;
  onNavigateMode: (mode: TimingConsoleMode) => void;
  onOpenDiagnostics: () => void;
  onOpenSpoolImport: () => void;
  onToggleTestMode: () => void;
}

export function TimingGuideModal({
  open,
  onClose,
  activeMode,
  canPayments,
  canScan,
  testMode,
  onNavigateMode,
  onOpenDiagnostics,
  onOpenSpoolImport,
  onToggleTestMode,
}: TimingGuideModalProps) {
  const titleId = useId();
  const descId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [selectedSection, setSelectedSection] = useState<TimingGuideSectionId | 'all'>(() =>
    resolveGuideSectionForMode(activeMode),
  );
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    setSelectedSection(resolveGuideSectionForMode(activeMode));
    setQuery('');
  }, [open, activeMode]);

  const allEntries = useMemo(() => getAllTimingGuideEntries(), []);
  const filteredEntries = useMemo(
    () => filterTimingGuideEntries(allEntries, query, selectedSection),
    [allEntries, query, selectedSection],
  );

  const sectionCounts = useMemo(() => {
    const counts = new Map<TimingGuideSectionId, number>();
    for (const section of TIMING_GUIDE_SECTIONS) {
      counts.set(section.id, section.entries.length);
    }
    return counts;
  }, []);

  const groupedSections = useMemo(() => {
    const bySection = new Map<TimingGuideSectionId, TimingGuideEntry[]>();
    for (const entry of filteredEntries) {
      const list = bySection.get(entry.sectionId) ?? [];
      list.push(entry);
      bySection.set(entry.sectionId, list);
    }
    return TIMING_GUIDE_SECTIONS.map((section) => ({
      section,
      entries: bySection.get(section.id) ?? [],
    })).filter((group) => group.entries.length > 0);
  }, [filteredEntries]);

  const showShortcuts =
    query.trim().length > 0
      ? TIMING_KEYBOARD_SHORTCUTS.some((item) =>
          `${item.keys} ${item.action} ${item.scope}`.toLowerCase().includes(query.trim().toLowerCase()),
        )
      : selectedSection === 'all' || selectedSection === 'live-timing' || selectedSection === 'tools';

  if (!open) return null;

  const handleJump = (entry: TimingGuideEntry) => {
    const target = entry.jumpTarget;
    if (!target) return;
    onClose();
    if (target.kind === 'mode') {
      onNavigateMode(target.mode);
      return;
    }
    if (target.kind === 'diagnostics') {
      onOpenDiagnostics();
      return;
    }
    if (target.kind === 'spool') {
      onOpenSpoolImport();
      return;
    }
    if (target.kind === 'sandbox') {
      onToggleTestMode();
    }
  };

  return (
    <DialogSurface
      titleId={titleId}
      descriptionId={descId}
      variant="sheet"
      dismissOnBackdropClick
      maxWidthCss="60rem"
      scrollableBody={false}
      onRequestClose={onClose}
      initialFocusRef={searchInputRef}
      className="bg-[var(--surface-page)] border border-[var(--border-default)] rounded-t-3xl sm:rounded-3xl shadow-2xl"
    >
      <div className="flex flex-col h-full min-h-0">
        <div className="shrink-0 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-4 sm:px-6 py-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                <h2 id={titleId} className="font-display text-xl sm:text-2xl font-semibold text-[var(--text-primary)] truncate">
                  Timing Console Guide
                </h2>
              </div>
              <p id={descId} className="mt-1 text-xs sm:text-sm font-normal text-[var(--text-secondary)]">
                Complete operator reference for every workspace, control, and recovery tool.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close timing guide"
              className="w-11 h-11 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search functions, shortcuts, or terms (spool, swap, penalty, antenna)..."
                aria-label="Search Timing Console functions"
                className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] pl-9 pr-3 py-2 text-sm text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60"
              />
            </div>
            {query.trim() && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 shrink-0 transition-colors"
              >
                Clear ({filteredEntries.length})
              </button>
            )}
          </div>

          <div className="w-full racepulse-horizontal-scroll touch-pan-x">
            <div role="tablist" aria-label="Timing guide sections" className="flex min-w-max items-center gap-2 pb-1">
              <button
                type="button"
                role="tab"
                aria-selected={!query.trim() && selectedSection === 'all'}
                onClick={() => {
                  setQuery('');
                  setSelectedSection('all');
                }}
                className={`min-h-11 px-3 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                  !query.trim() && selectedSection === 'all'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                All ({allEntries.length})
              </button>
              {TIMING_GUIDE_SECTIONS.map((section) => {
                const active = !query.trim() && selectedSection === section.id;
                const tabLabel = section.id === 'results'
                  ? 'Results'
                  : section.id === 'lifecycle'
                    ? 'Lifecycle'
                    : section.shortLabel;
                return (
                  <button
                    key={section.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setQuery('');
                      setSelectedSection(section.id);
                    }}
                    className={`min-h-11 px-3 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-red-700 border-red-700 text-white'
                        : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>{tabLabel}</span>
                    <span className={`ml-1.5 font-mono ${active ? 'text-white/80' : 'text-[var(--text-secondary)]'}`}>
                      ({sectionCounts.get(section.id) ?? 0})
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-6 space-y-6">
          {groupedSections.length === 0 ? (
            <div className="glass-panel p-6 text-center space-y-3">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                No timing functions match "{query.trim()}".
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                Try searching by tool name (Roster, Roll-Call, Spool, Exceptions, Rankings) or clear your filter to browse all {allEntries.length} functions.
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setSelectedSection('all');
                }}
                className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-xs font-semibold text-white transition-colors"
              >
                Show All Functions
              </button>
            </div>
          ) : (
            groupedSections.map(({ section, entries }) => (
              <section key={section.id} aria-labelledby={`guide-section-${section.id}`} className="space-y-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3
                      id={`guide-section-${section.id}`}
                      className="text-sm sm:text-base font-semibold text-[var(--text-primary)]"
                    >
                      {section.title}
                    </h3>
                    <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                      {entries.length} {entries.length === 1 ? 'function' : 'functions'}
                    </span>
                  </div>
                  <p className="text-xs font-normal text-[var(--text-secondary)]">{section.description}</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {entries.map((entry) => {
                    const isRestricted =
                      (entry.requiresPaymentsPermission && !canPayments)
                      || (entry.requiresScanPermission && !canScan);
                    const target = entry.jumpTarget;
                    const isCurrentMode = target?.kind === 'mode' && target.mode === activeMode;
                    const jumpLabel =
                      target?.kind === 'sandbox'
                        ? (testMode ? 'Exit Practice Mode' : 'Enable Practice Mode')
                        : target?.label;

                    return (
                      <article
                        key={entry.id}
                        className="glass-panel p-4 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                              {entry.title}
                            </h4>
                            {isCurrentMode && (
                              <span className="shrink-0 rounded-lg border border-red-700/35 bg-red-600/10 px-2 py-0.5 text-xs font-semibold text-red-700 dark:text-red-300">
                                Current
                              </span>
                            )}
                          </div>
                          <p className="text-xs font-normal leading-relaxed text-[var(--text-secondary)]">
                            {entry.summary}
                          </p>
                          <p className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs text-[var(--text-primary)]">
                            <span className="font-semibold">When to use: </span>
                            <span className="font-normal text-[var(--text-secondary)]">{entry.whenToUse}</span>
                          </p>
                          <ul className="space-y-1.5">
                            {entry.keyPoints.map((point) => (
                              <li key={point} className="flex items-start gap-2 text-xs font-normal leading-relaxed text-[var(--text-secondary)]">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                                <span>{point}</span>
                              </li>
                            ))}
                          </ul>
                          {entry.permissionHint && (
                            <p className="text-xs font-normal text-[var(--text-secondary)]">
                              {entry.permissionHint}
                            </p>
                          )}
                        </div>

                        {target && jumpLabel && (
                          <div className="pt-2 border-t border-[var(--border-default)] flex items-center justify-between gap-2">
                            {isRestricted ? (
                              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                                Restricted for your role
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleJump(entry)}
                                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 hover:text-red-700 dark:hover:text-red-300 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-2 transition-colors"
                              >
                                {target.kind === 'diagnostics' && <Settings className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                                {target.kind === 'spool' && <Database className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                                {target.kind === 'sandbox' && <FlaskConical className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                                <span>{jumpLabel}</span>
                                <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            ))
          )}

          {showShortcuts && (
            <section aria-labelledby="timing-guide-shortcuts" className="glass-panel p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                <h3 id="timing-guide-shortcuts" className="text-sm font-semibold text-[var(--text-primary)]">
                  Keyboard Shortcuts
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {TIMING_KEYBOARD_SHORTCUTS.map((shortcut) => (
                  <div
                    key={shortcut.keys}
                    className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-[var(--text-primary)]">{shortcut.action}</p>
                      <p className="font-normal text-[var(--text-secondary)]">{shortcut.scope}</p>
                    </div>
                    <kbd className="shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 py-1 font-mono text-xs font-semibold text-[var(--text-primary)]">
                      {shortcut.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </DialogSurface>
  );
}
