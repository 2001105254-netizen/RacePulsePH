import React, { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Radio, Settings, Settings2, Tv, Users2, Clock, CheckCircle2, Flag } from 'lucide-react';
import {
  buildCalendarMonthGrid,
  buildCalendarWeekDays,
  buildRaceDayAgendaGroups,
  formatIsoDateKey,
  getMonthLabel,
  normalizeRaceDateKey,
  type CalendarViewMode,
  type ScheduleBlock,
  type ScheduleBlockKind,
} from '../lib/scheduleCalendar';
import type { Race } from '../types';

interface DashboardScheduleCalendarProps {
  races: Race[];
  runnerCountByRaceId?: Record<string, number>;
  onOpenTiming?: (raceId: string) => void;
  onOpenWaveSettings?: (raceId: string, waveKey: string) => void;
  onOpenSetup?: (raceId: string) => void;
  onOpenLiveHub?: (raceId: string) => void;
  onSelectRace?: (raceId: string) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const CALENDAR_VIEW_STORAGE_KEY = 'racepulse_calendar_view_v1';

const BLOCK_STYLES: Record<ScheduleBlockKind, { chip: string; dot: string; label: string }> = {
  'race-day': {
    chip: 'bg-red-600/15 border-red-600/35 text-red-800 dark:text-red-300',
    dot: 'bg-red-600',
    label: 'Race Date',
  },
  'checkin-window': {
    chip: 'bg-sky-500/15 border-sky-600/35 text-sky-800 dark:text-sky-300',
    dot: 'bg-sky-600',
    label: 'Kit Check-In',
  },
  'wave-start': {
    chip: 'bg-emerald-500/15 border-emerald-600/35 text-emerald-800 dark:text-emerald-300',
    dot: 'bg-emerald-600',
    label: 'Wave Gun Start',
  },
  'course-cutoff': {
    chip: 'bg-amber-500/15 border-amber-600/35 text-amber-800 dark:text-amber-300',
    dot: 'bg-amber-600',
    label: 'Course Cutoff',
  },
};

function readInitialViewMode(): CalendarViewMode {
  if (typeof localStorage === 'undefined') return 'month';
  try {
    const saved = localStorage.getItem(CALENDAR_VIEW_STORAGE_KEY);
    if (saved === 'month' || saved === 'week' || saved === 'agenda') return saved;
  } catch {
    // Ignore storage unavailability
  }
  return 'month';
}

export function DashboardScheduleCalendar({
  races,
  runnerCountByRaceId = {},
  onOpenTiming,
  onOpenWaveSettings,
  onOpenSetup,
  onOpenLiveHub,
  onSelectRace,
}: DashboardScheduleCalendarProps) {
  const today = useMemo(() => new Date(), []);
  const todayKey = formatIsoDateKey(today.getFullYear(), today.getMonth(), today.getDate());

  const initialFocus = useMemo(() => {
    const dated = races
      .map((race) => ({ race, key: normalizeRaceDateKey(race.date) }))
      .filter((item) => item.key.length === 10)
      .sort((a, b) => a.key.localeCompare(b.key));
    const upcoming = dated.find((item) => item.key >= todayKey);
    const chosen = upcoming || dated[dated.length - 1];
    if (chosen) {
      const [y, m] = chosen.key.split('-').map(Number);
      if (Number.isFinite(y) && Number.isFinite(m)) {
        return { year: y, monthIndex0: m - 1, dateKey: chosen.key };
      }
    }
    return { year: today.getFullYear(), monthIndex0: today.getMonth(), dateKey: todayKey };
  }, [races, today, todayKey]);

  const [viewMode, setViewMode] = useState<CalendarViewMode>(readInitialViewMode);
  const [viewYear, setViewYear] = useState(initialFocus.year);
  const [viewMonth, setViewMonth] = useState(initialFocus.monthIndex0);
  const [selectedDateKey, setSelectedDateKey] = useState(initialFocus.dateKey);

  const changeViewMode = (nextMode: CalendarViewMode) => {
    setViewMode(nextMode);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(CALENDAR_VIEW_STORAGE_KEY, nextMode);
      } catch {
        // Ignore storage limits
      }
    }
  };

  const monthCells = useMemo(
    () => buildCalendarMonthGrid(viewYear, viewMonth, races, todayKey),
    [viewYear, viewMonth, races, todayKey],
  );

  const weekCells = useMemo(
    () => buildCalendarWeekDays(selectedDateKey, races, todayKey),
    [selectedDateKey, races, todayKey],
  );

  const agendaGroups = useMemo(
    () => buildRaceDayAgendaGroups(races, todayKey),
    [races, todayKey],
  );

  const selectedCell = useMemo(
    () => monthCells.find((c) => c.dateKey === selectedDateKey)
      ?? weekCells.find((c) => c.dateKey === selectedDateKey)
      ?? null,
    [monthCells, weekCells, selectedDateKey],
  );

  const selectedDayRaces = useMemo(() => {
    if (selectedCell) return selectedCell.races;
    return races.filter((r) => normalizeRaceDateKey(r.date) === selectedDateKey);
  }, [selectedCell, races, selectedDateKey]);

  const selectedDayBlocks = useMemo(
    () => selectedCell?.blocks ?? [],
    [selectedCell],
  );

  const monthRaceCount = useMemo(
    () => monthCells.reduce((sum, cell) => sum + (cell.inCurrentMonth ? cell.races.length : 0), 0),
    [monthCells],
  );

  const upcomingList = useMemo(
    () =>
      races
        .filter((r) => normalizeRaceDateKey(r.date) >= todayKey && !r.completedAt)
        .sort((a, b) => normalizeRaceDateKey(a.date).localeCompare(normalizeRaceDateKey(b.date)))
        .slice(0, 6),
    [races, todayKey],
  );

  const stepPeriod = (delta: number) => {
    if (viewMode === 'week') {
      const [y, m, d] = selectedDateKey.split('-').map(Number);
      const base = Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)
        ? new Date(y, m - 1, d + delta * 7)
        : new Date();
      setViewYear(base.getFullYear());
      setViewMonth(base.getMonth());
      setSelectedDateKey(formatIsoDateKey(base.getFullYear(), base.getMonth(), base.getDate()));
      return;
    }
    const dt = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(dt.getFullYear());
    setViewMonth(dt.getMonth());
  };

  const jumpToDate = (dateKey: string) => {
    const [y, m] = dateKey.split('-').map(Number);
    if (Number.isFinite(y) && Number.isFinite(m)) {
      setViewYear(y);
      setViewMonth(m - 1);
      setSelectedDateKey(dateKey);
    }
  };

  const renderScheduleBlockBadge = (block: ScheduleBlock, compact = false) => {
    const style = BLOCK_STYLES[block.kind];
    const isClickableWave = block.kind === 'wave-start' && Boolean(block.waveKey) && Boolean(onOpenWaveSettings);
    if (isClickableWave) {
      return (
        <button
          key={block.id}
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onSelectRace?.(block.raceId);
            onOpenWaveSettings?.(block.raceId, block.waveKey!);
          }}
          title={`Open ${block.waveKey} Wave Settings`}
          className={`w-full text-left rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-tight flex items-center justify-between gap-1 hover:brightness-95 transition ${style.chip}`}
        >
          <span className="truncate">{compact ? block.waveKey : block.title}</span>
          <span className="inline-flex items-center gap-0.5 shrink-0 font-mono">
            {block.timeLabel ? <span>{block.timeLabel}</span> : null}
            <Settings className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
          </span>
        </button>
      );
    }
    return (
      <span
        key={block.id}
        className={`block truncate rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-tight ${style.chip}`}
      >
        {compact ? block.title : `${block.title}${block.subtitle ? ` (${block.subtitle})` : ''}`}
      </span>
    );
  };

  return (
    <div className="flex flex-col lg:grid lg:grid-cols-[minmax(0,66fr)_minmax(0,34fr)] gap-4 p-3 sm:p-4 lg:flex-1 lg:min-h-0 lg:overflow-hidden">
      {/* Left: Multi-View Calendar (Month / Week / Agenda) */}
      <section className="glass-panel rounded-2xl p-4 flex flex-col gap-3 lg:min-h-0">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarDays className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <h2 className="text-base font-display font-semibold text-[var(--text-primary)] truncate">
              {viewMode === 'week'
                ? `Week of ${weekCells[0]?.dateKey || selectedDateKey}`
                : viewMode === 'agenda'
                  ? 'Race-Day Agenda'
                  : getMonthLabel(viewYear, viewMonth)}
            </h2>
            <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-[var(--surface-inset)] border border-[var(--border-default)] text-[var(--text-secondary)] tabular-nums shrink-0">
              {monthRaceCount} {monthRaceCount === 1 ? 'race' : 'races'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <div role="tablist" aria-label="Calendar view mode" className="inline-flex rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-0.5">
              {(['month', 'week', 'agenda'] as const).map((modeOption) => {
                const active = viewMode === modeOption;
                return (
                  <button
                    key={modeOption}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => changeViewMode(modeOption)}
                    className={`min-h-9 px-2.5 rounded-lg text-xs font-semibold capitalize transition-colors ${
                      active
                        ? 'bg-red-700 text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {modeOption}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => jumpToDate(todayKey)}
              className="min-h-10 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 text-xs font-semibold text-[var(--text-primary)] transition-colors"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => stepPeriod(-1)}
              aria-label={viewMode === 'week' ? 'Previous week' : 'Previous month'}
              className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 text-[var(--text-primary)] flex items-center justify-center transition-colors"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => stepPeriod(1)}
              aria-label={viewMode === 'week' ? 'Next week' : 'Next month'}
              className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 text-[var(--text-primary)] flex items-center justify-center transition-colors"
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Color-Coded Block Legend */}
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-[var(--text-secondary)] shrink-0">
          {(['race-day', 'checkin-window', 'wave-start', 'course-cutoff'] as const).map((kind) => (
            <span key={kind} className="inline-flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${BLOCK_STYLES[kind].dot}`} aria-hidden="true" />
              <span>{BLOCK_STYLES[kind].label}</span>
            </span>
          ))}
        </div>

        {viewMode === 'month' && (
          <>
            <div className="grid grid-cols-7 gap-1.5 text-center shrink-0">
              {WEEKDAYS.map((day) => (
                <div key={day} className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] py-1">
                  {day}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5 lg:flex-1 lg:min-h-0" role="grid" aria-label="Race schedule calendar">
              {monthCells.map((cell) => {
                const isSelected = cell.dateKey === selectedDateKey;
                const hasRaces = cell.races.length > 0 || cell.blocks.length > 0;
                return (
                  <div
                    key={cell.dateKey}
                    role="gridcell"
                    tabIndex={0}
                    onClick={() => setSelectedDateKey(cell.dateKey)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedDateKey(cell.dateKey);
                      }
                    }}
                    aria-selected={isSelected}
                    aria-label={`${cell.dateKey}, ${cell.races.length} scheduled race${cell.races.length === 1 ? '' : 's'}`}
                    className={`min-h-[68px] sm:min-h-[80px] rounded-xl border p-1.5 text-left flex flex-col gap-1 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                      isSelected
                        ? 'border-red-600 bg-red-600/10 dark:bg-red-500/15'
                        : hasRaces
                          ? 'border-[var(--border-strong)] bg-[var(--surface-card)] hover:border-red-600/50'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-[var(--border-strong)]'
                    } ${cell.inCurrentMonth ? '' : 'opacity-45'}`}
                  >
                    <div className="flex items-center justify-between gap-1 w-full">
                      <span
                        className={`text-xs font-mono font-semibold tabular-nums inline-flex items-center justify-center rounded-md px-1.5 py-0.5 ${
                          cell.isToday
                            ? 'bg-red-700 text-white'
                            : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {cell.dayNumber}
                      </span>
                      {cell.races.length > 0 && (
                        <span className="text-[10px] font-mono font-semibold text-red-700 dark:text-red-400 tabular-nums">
                          {cell.races.length}
                        </span>
                      )}
                    </div>

                    <div className="w-full space-y-0.5 overflow-hidden">
                      {cell.blocks.slice(0, 2).map((block) => renderScheduleBlockBadge(block, true))}
                      {cell.blocks.length > 2 && (
                        <span className="block text-[10px] font-semibold text-[var(--text-secondary)] px-1">
                          +{cell.blocks.length - 2} more
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {viewMode === 'week' && (
          <div className="grid grid-cols-1 sm:grid-cols-7 gap-2 lg:flex-1 lg:min-h-0 overflow-y-auto" role="grid" aria-label="Weekly race schedule">
            {weekCells.map((cell, index) => {
              const isSelected = cell.dateKey === selectedDateKey;
              return (
                <div
                  key={cell.dateKey}
                  role="gridcell"
                  tabIndex={0}
                  onClick={() => setSelectedDateKey(cell.dateKey)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedDateKey(cell.dateKey);
                    }
                  }}
                  aria-selected={isSelected}
                  className={`rounded-xl border p-2.5 flex flex-col gap-2 cursor-pointer transition-colors ${
                    isSelected
                      ? 'border-red-600 bg-red-600/10'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 border-b border-[var(--border-default)] pb-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      {WEEKDAYS[index]}
                    </span>
                    <span className={`text-xs font-mono font-semibold px-1.5 py-0.5 rounded ${cell.isToday ? 'bg-red-700 text-white' : 'text-[var(--text-primary)]'}`}>
                      {cell.dayNumber}
                    </span>
                  </div>
                  <div className="space-y-1.5 flex-1">
                    {cell.blocks.length === 0 ? (
                      <span className="text-[11px] text-[var(--text-secondary)]">Open</span>
                    ) : (
                      cell.blocks.map((block) => renderScheduleBlockBadge(block, true))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {viewMode === 'agenda' && (
          <div className="space-y-3 lg:flex-1 lg:min-h-0 overflow-y-auto pr-1" aria-label="Race-Day Agenda view">
            {agendaGroups.length === 0 ? (
              <div className="glass-inset rounded-xl p-4 text-xs text-[var(--text-secondary)]">
                No scheduled races found. Create a race in Race Setup to populate the Race-Day Agenda.
              </div>
            ) : (
              agendaGroups.map((group) => (
                <div
                  key={group.dateKey}
                  className={`rounded-xl border p-3 space-y-2 ${
                    group.dateKey === selectedDateKey
                      ? 'border-red-600 bg-red-600/5'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => jumpToDate(group.dateKey)}
                      className="text-xs font-mono font-semibold text-[var(--text-primary)] hover:text-red-700 dark:hover:text-red-400"
                    >
                      {group.dateKey}
                    </button>
                    <span className="text-[11px] font-mono text-[var(--text-secondary)]">
                      {group.blocks.length} milestone{group.blocks.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {group.blocks.map((block) => renderScheduleBlockBadge(block, false))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* Right: Selected Day Agenda + Upcoming Race Strip */}
      <aside className="glass-panel rounded-2xl p-4 flex flex-col gap-4 lg:min-h-0 lg:overflow-y-auto">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Schedule for {selectedDateKey}
            </h3>
            <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
              {selectedDayRaces.length} event{selectedDayRaces.length === 1 ? '' : 's'}
            </span>
          </div>

          {selectedDayBlocks.length > 0 && (
            <div className="space-y-1.5">
              {selectedDayBlocks.map((block) => renderScheduleBlockBadge(block, false))}
            </div>
          )}

          {selectedDayRaces.length === 0 ? (
            <div className="glass-inset rounded-xl p-4 text-xs text-[var(--text-secondary)]">
              No races scheduled on {selectedDateKey}. Select a highlighted date on the calendar or pick an upcoming event below.
            </div>
          ) : (
            <div className="space-y-3">
              {selectedDayRaces.map((race) => {
                const count = runnerCountByRaceId[race.id];
                const waveCount = Object.keys(race.waveStartTimes || {}).length;
                return (
                  <article key={race.id} className="glass-inset rounded-xl p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="text-sm font-semibold text-[var(--text-primary)] truncate">{race.name}</h4>
                        <p className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center gap-2 mt-0.5">
                          <span className="inline-flex items-center gap-1">
                            <Flag className="w-3 h-3" aria-hidden="true" />
                            {race.distances.map((d) => d.label).join(', ') || 'No distances'}
                          </span>
                          {typeof count === 'number' && (
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                              <Users2 className="w-3 h-3" aria-hidden="true" />
                              {count}
                            </span>
                          )}
                        </p>
                      </div>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-md shrink-0 inline-flex items-center gap-1 ${
                          race.completedAt
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : waveCount > 0 || race.gunStartTime
                              ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                              : 'bg-red-600/15 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {race.completedAt ? <><CheckCircle2 className="w-3 h-3" aria-hidden="true" /> Done</> : waveCount > 0 || race.gunStartTime ? <><Clock className="w-3 h-3" aria-hidden="true" /> Active</> : 'Scheduled'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {onOpenTiming && (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRace?.(race.id);
                            onOpenTiming(race.id);
                          }}
                          className="flex-1 min-h-10 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                        >
                          <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                          Timing Console
                        </button>
                      )}
                      {onOpenSetup && (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRace?.(race.id);
                            onOpenSetup(race.id);
                          }}
                          className="min-h-10 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Setup
                        </button>
                      )}
                      {onOpenLiveHub && (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectRace?.(race.id);
                            onOpenLiveHub(race.id);
                          }}
                          className="min-h-10 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Tv className="w-3.5 h-3.5" aria-hidden="true" />
                          Hub
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-t border-[var(--border-default)] pt-3 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Upcoming Schedule
          </h3>
          {upcomingList.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">No upcoming races on the calendar.</p>
          ) : (
            <div className="space-y-1.5">
              {upcomingList.map((race) => {
                const key = normalizeRaceDateKey(race.date);
                return (
                  <button
                    key={race.id}
                    type="button"
                    onClick={() => jumpToDate(key)}
                    className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors"
                  >
                    <span className="text-xs font-semibold text-[var(--text-primary)] truncate">{race.name}</span>
                    <span className="text-xs font-mono text-[var(--text-secondary)] shrink-0 tabular-nums">{key}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
