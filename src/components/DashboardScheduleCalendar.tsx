import React, { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Radio, Settings2, Tv, Users2, Clock, CheckCircle2, Flag } from 'lucide-react';
import { buildCalendarMonthGrid, formatIsoDateKey, getMonthLabel, normalizeRaceDateKey } from '../lib/scheduleCalendar';
import type { Race } from '../types';

interface DashboardScheduleCalendarProps {
  races: Race[];
  runnerCountByRaceId?: Record<string, number>;
  onOpenTiming?: (raceId: string) => void;
  onOpenSetup?: (raceId: string) => void;
  onOpenLiveHub?: (raceId: string) => void;
  onSelectRace?: (raceId: string) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function DashboardScheduleCalendar({
  races,
  runnerCountByRaceId = {},
  onOpenTiming,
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

  const [viewYear, setViewYear] = useState(initialFocus.year);
  const [viewMonth, setViewMonth] = useState(initialFocus.monthIndex0);
  const [selectedDateKey, setSelectedDateKey] = useState(initialFocus.dateKey);

  const cells = useMemo(
    () => buildCalendarMonthGrid(viewYear, viewMonth, races, todayKey),
    [viewYear, viewMonth, races, todayKey],
  );

  const selectedCell = useMemo(
    () => cells.find((c) => c.dateKey === selectedDateKey) ?? null,
    [cells, selectedDateKey],
  );

  const selectedDayRaces = useMemo(() => {
    if (selectedCell) return selectedCell.races;
    return races.filter((r) => normalizeRaceDateKey(r.date) === selectedDateKey);
  }, [selectedCell, races, selectedDateKey]);

  const monthRaceCount = useMemo(
    () => cells.reduce((sum, cell) => sum + (cell.inCurrentMonth ? cell.races.length : 0), 0),
    [cells],
  );

  const upcomingList = useMemo(
    () =>
      races
        .filter((r) => normalizeRaceDateKey(r.date) >= todayKey && !r.completedAt)
        .sort((a, b) => normalizeRaceDateKey(a.date).localeCompare(normalizeRaceDateKey(b.date)))
        .slice(0, 6),
    [races, todayKey],
  );

  const stepMonth = (delta: number) => {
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

  return (
    <div className="flex flex-col lg:grid lg:grid-cols-[minmax(0,66fr)_minmax(0,34fr)] gap-4 p-3 sm:p-4 lg:flex-1 lg:min-h-0 lg:overflow-hidden">
      {/* Left: Month Calendar Grid */}
      <section className="glass-panel rounded-2xl p-4 flex flex-col gap-3 lg:min-h-0">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarDays className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <h2 className="text-base font-display font-semibold text-[var(--text-primary)] truncate">
              {getMonthLabel(viewYear, viewMonth)}
            </h2>
            <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-[var(--surface-inset)] border border-[var(--border-default)] text-[var(--text-secondary)] tabular-nums shrink-0">
              {monthRaceCount} {monthRaceCount === 1 ? 'race' : 'races'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => jumpToDate(todayKey)}
              className="min-h-10 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 text-xs font-semibold text-[var(--text-primary)] transition-colors"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              aria-label="Previous month"
              className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 text-[var(--text-primary)] flex items-center justify-center transition-colors"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => stepMonth(1)}
              aria-label="Next month"
              className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50 text-[var(--text-primary)] flex items-center justify-center transition-colors"
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Weekday Headers */}
        <div className="grid grid-cols-7 gap-1.5 text-center shrink-0">
          {WEEKDAYS.map((day) => (
            <div key={day} className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] py-1">
              {day}
            </div>
          ))}
        </div>

        {/* 6x7 Day Cells */}
        <div className="grid grid-cols-7 gap-1.5 lg:flex-1 lg:min-h-0" role="grid" aria-label="Race schedule calendar">
          {cells.map((cell) => {
            const isSelected = cell.dateKey === selectedDateKey;
            const hasRaces = cell.races.length > 0;
            return (
              <button
                key={cell.dateKey}
                type="button"
                onClick={() => setSelectedDateKey(cell.dateKey)}
                aria-pressed={isSelected}
                aria-label={`${cell.dateKey}, ${cell.races.length} scheduled race${cell.races.length === 1 ? '' : 's'}`}
                className={`min-h-[64px] sm:min-h-[76px] rounded-xl border p-1.5 text-left flex flex-col gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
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
                  {hasRaces && (
                    <span className="text-[10px] font-mono font-semibold text-red-700 dark:text-red-400 tabular-nums">
                      {cell.races.length}
                    </span>
                  )}
                </div>

                <div className="w-full space-y-0.5 overflow-hidden">
                  {cell.races.slice(0, 2).map((race) => (
                    <span
                      key={race.id}
                      className={`block truncate rounded px-1 py-0.5 text-[10px] font-semibold leading-tight ${
                        race.completedAt
                          ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                          : 'bg-red-600/15 text-red-800 dark:text-red-300'
                      }`}
                    >
                      {race.name}
                    </span>
                  ))}
                  {cell.races.length > 2 && (
                    <span className="block text-[10px] font-semibold text-[var(--text-secondary)] px-1">
                      +{cell.races.length - 2} more
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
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
