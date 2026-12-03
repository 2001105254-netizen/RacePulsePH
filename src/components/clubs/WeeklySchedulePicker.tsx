import { useEffect, useRef, useState, type Ref } from 'react';
import { CalendarDays, Clock, PencilLine, Plus, Trash2 } from 'lucide-react';
import {
  createDefaultScheduleSlot,
  formatTime12Hour,
  formatWeeklySchedule,
  MAX_SCHEDULE_SUMMARY_LENGTH,
  MAX_WEEKLY_SCHEDULE_SLOTS,
  parseWeeklySchedule,
  SCHEDULE_DAY_PRESETS,
  SCHEDULE_TIME_PRESETS,
  SCHEDULE_TIMEZONES,
  WEEKDAYS,
  type ScheduleTimezone,
  type WeekdayCode,
  type WeeklyScheduleSlot,
} from '../../lib/clubs/schedule';
import { Input } from '../ui/input';

interface WeeklySchedulePickerProps {
  id: string;
  value: string;
  onChange: (nextSummary: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  compact?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

function sameDaySet(a: readonly WeekdayCode[], b: readonly WeekdayCode[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((day) => setA.has(day));
}

export default function WeeklySchedulePicker({
  id,
  value,
  onChange,
  onBlur,
  disabled = false,
  invalid = false,
  describedBy,
  compact = false,
  inputRef,
}: WeeklySchedulePickerProps) {
  const initialParsed = parseWeeklySchedule(value);
  const [customMode, setCustomMode] = useState<boolean>(() => !initialParsed.structured);
  const [slots, setSlots] = useState<WeeklyScheduleSlot[]>(() => initialParsed.slots);
  const [timezone, setTimezone] = useState<ScheduleTimezone>(() => initialParsed.timezone);
  const lastEmittedRef = useRef<string>(value);

  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    const parsed = parseWeeklySchedule(value);
    if (!parsed.structured && value.trim()) {
      setCustomMode(true);
      setSlots(parsed.slots);
      setTimezone(parsed.timezone);
    } else {
      setCustomMode(false);
      setSlots(parsed.slots);
      setTimezone(parsed.timezone);
    }
  }, [value]);

  const emitSlots = (nextSlots: WeeklyScheduleSlot[], nextTz: ScheduleTimezone) => {
    setSlots(nextSlots);
    setTimezone(nextTz);
    const formatted = formatWeeklySchedule(nextSlots, nextTz);
    lastEmittedRef.current = formatted;
    onChange(formatted);
    onBlur?.();
  };

  const toggleDay = (slotId: string, day: WeekdayCode) => {
    if (disabled) return;
    const nextSlots = slots.map((slot) => {
      if (slot.id !== slotId) return slot;
      const exists = slot.days.includes(day);
      const nextRaw = exists ? slot.days.filter((d) => d !== day) : [...slot.days, day];
      const nextDays = WEEKDAYS.filter((wd) => nextRaw.includes(wd));
      return { ...slot, days: nextDays };
    });
    emitSlots(nextSlots, timezone);
  };

  const applyDayPreset = (slotId: string, presetDays: readonly WeekdayCode[]) => {
    if (disabled) return;
    const nextSlots = slots.map((slot) =>
      slot.id === slotId ? { ...slot, days: [...presetDays] } : slot,
    );
    emitSlots(nextSlots, timezone);
  };

  const updateTime = (slotId: string, time24: string) => {
    if (disabled || !time24) return;
    const nextSlots = slots.map((slot) => (slot.id === slotId ? { ...slot, time24 } : slot));
    emitSlots(nextSlots, timezone);
  };

  const addSlot = () => {
    if (disabled || slots.length >= MAX_WEEKLY_SCHEDULE_SLOTS) return;
    const newId = `slot-${Date.now().toString(36)}-${slots.length + 1}`;
    const fallbackSlot: WeeklyScheduleSlot = {
      id: newId,
      days: ['Sun'],
      time24: '05:00',
    };
    emitSlots([...slots, fallbackSlot], timezone);
  };

  const removeSlot = (slotId: string) => {
    if (disabled || slots.length <= 1) return;
    emitSlots(
      slots.filter((slot) => slot.id !== slotId),
      timezone,
    );
  };

  const handleToggleMode = () => {
    if (customMode) {
      const parsed = parseWeeklySchedule(value);
      setCustomMode(false);
      setSlots(parsed.slots);
      setTimezone(parsed.timezone);
      const formatted = formatWeeklySchedule(parsed.slots, parsed.timezone);
      lastEmittedRef.current = formatted;
      onChange(formatted);
    } else {
      setCustomMode(true);
    }
  };

  const previewText = value.trim() || formatWeeklySchedule(slots, timezone);
  const lengthLabel = `${value.length} / ${MAX_SCHEDULE_SUMMARY_LENGTH}`;

  return (
    <div
      className={`rounded-xl border p-3.5 space-y-3 bg-[var(--surface-inset)] ${
        invalid ? 'border-red-600/70 dark:border-red-400/70' : 'border-[var(--border-control)]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <CalendarDays className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
            {previewText ? previewText : 'Select run days and meetup time'}
          </span>
          <span className="font-mono text-[11px] text-[var(--text-secondary)] shrink-0">
            ({lengthLabel})
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={handleToggleMode}
          className="min-h-9 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <PencilLine className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{customMode ? 'Use Selector' : 'Custom text'}</span>
        </button>
      </div>

      {customMode ? (
        <div className="space-y-1.5">
          <Input
            ref={inputRef}
            id={id}
            disabled={disabled}
            value={value}
            maxLength={MAX_SCHEDULE_SUMMARY_LENGTH}
            aria-invalid={invalid ? 'true' : 'false'}
            aria-describedby={describedBy}
            onBlur={onBlur}
            onChange={(e) => {
              lastEmittedRef.current = e.target.value;
              onChange(e.target.value);
            }}
            placeholder="Tue & Sat 05:30 AM PHT"
          />
          <p className="text-xs text-[var(--text-secondary)]">
            Enter a custom schedule note (up to {MAX_SCHEDULE_SUMMARY_LENGTH} characters) or switch back to day pills.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {slots.map((slot, slotIdx) => {
            const formattedTime = formatTime12Hour(slot.time24) || slot.time24;
            return (
              <div
                key={slot.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    {slots.length > 1 ? `Session ${slotIdx + 1} (${formattedTime})` : `Weekly Days (${formattedTime})`}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {SCHEDULE_DAY_PRESETS.map((preset) => {
                      const activePreset = sameDaySet(slot.days, preset.days);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={disabled}
                          aria-pressed={activePreset}
                          onClick={() => applyDayPreset(slot.id, preset.days)}
                          className={`min-h-8 px-2 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
                            activePreset
                              ? 'border-red-600 bg-red-700 text-white'
                              : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                    {slots.length > 1 && (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => removeSlot(slot.id)}
                        aria-label={`Remove session ${slotIdx + 1}`}
                        className="min-h-8 min-w-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                <div
                  role="group"
                  aria-label={`Select days for session ${slotIdx + 1}`}
                  className="grid grid-cols-7 gap-1.5"
                >
                  {WEEKDAYS.map((day) => {
                    const selected = slot.days.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        disabled={disabled}
                        aria-pressed={selected}
                        onClick={() => toggleDay(slot.id, day)}
                        className={`min-h-10 rounded-lg border text-xs font-semibold flex items-center justify-center cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 disabled:opacity-50 ${
                          selected
                            ? 'border-red-600 bg-red-700 text-white'
                            : 'border-[var(--border-control)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <label
                    htmlFor={slotIdx === 0 ? id : `${id}-${slot.id}-time`}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    <Clock className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                    <span>Time</span>
                  </label>
                  <input
                    ref={slotIdx === 0 ? inputRef : undefined}
                    id={slotIdx === 0 ? id : `${id}-${slot.id}-time`}
                    type="time"
                    disabled={disabled}
                    value={slot.time24}
                    aria-invalid={slotIdx === 0 && invalid ? 'true' : 'false'}
                    aria-describedby={slotIdx === 0 ? describedBy : undefined}
                    onBlur={onBlur}
                    onChange={(e) => updateTime(slot.id, e.target.value)}
                    className="min-h-11 rounded-xl border border-[var(--border-control)] bg-[var(--surface-inset)] px-3 py-1.5 text-sm font-mono font-semibold text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 disabled:opacity-50"
                  />
                  {!compact && (
                    <div className="flex flex-wrap gap-1.5">
                      {SCHEDULE_TIME_PRESETS.map((preset) => {
                        const isPicked = slot.time24 === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            disabled={disabled}
                            aria-pressed={isPicked}
                            onClick={() => updateTime(slot.id, preset.value)}
                            className={`min-h-9 px-2.5 rounded-lg border text-xs font-mono font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
                              isPicked
                                ? 'border-red-600 bg-red-700 text-white'
                                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {slots.length < MAX_WEEKLY_SCHEDULE_SLOTS ? (
              <button
                type="button"
                disabled={disabled}
                onClick={addSlot}
                className="min-h-10 px-3 rounded-xl border border-[var(--border-control)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add another session time</span>
              </button>
            ) : (
              <span className="text-xs text-[var(--text-secondary)]">
                Up to {MAX_WEEKLY_SCHEDULE_SLOTS} session slots supported
              </span>
            )}

            <div role="group" aria-label="Schedule timezone" className="inline-flex items-center gap-1">
              {SCHEDULE_TIMEZONES.map((tz) => {
                const selected = timezone === tz;
                return (
                  <button
                    key={tz || 'none'}
                    type="button"
                    disabled={disabled}
                    aria-pressed={selected}
                    onClick={() => emitSlots(slots.length > 0 ? slots : [createDefaultScheduleSlot()], tz)}
                    className={`min-h-9 px-2.5 rounded-lg border text-xs font-mono font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
                      selected
                        ? 'border-red-600 bg-red-700 text-white'
                        : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {tz || 'No TZ'}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
