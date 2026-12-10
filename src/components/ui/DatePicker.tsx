import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import {
  MONTH_NAMES_FULL,
  MONTH_NAMES_SHORT,
  WEEKDAY_NAMES_SHORT,
  addDaysToIsoDate,
  addMonths,
  buildMonthMatrix,
  formatDisplayDate,
  formatIsoDate,
  formatIsoDateTime,
  getLocalNowIsoDateTime,
  getLocalTodayIsoDate,
  isDateOutOfRange,
  parseIsoDate,
  parseIsoDateTime,
} from '../../lib/datePicker';
import { cn } from '../../lib/utils';

export interface DatePickerProps {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  mode?: 'date' | 'datetime';
  includeSeconds?: boolean;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  clearable?: boolean;
  min?: string;
  max?: string;
  surface?: 'inset' | 'card';
  size?: 'sm' | 'md' | 'lg';
  align?: 'left' | 'right';
  className?: string;
  triggerClassName?: string;
  ariaLabel?: string;
  'aria-label'?: string;
  ariaLabelledBy?: string;
  'aria-labelledby'?: string;
  ariaInvalid?: boolean | 'true' | 'false';
  'aria-invalid'?: boolean | 'true' | 'false';
  ariaDescribedBy?: string;
  'aria-describedby'?: string;
  ariaRequired?: boolean;
  'aria-required'?: boolean;
  title?: string;
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function DatePicker({
  id,
  name,
  value,
  onChange,
  mode = 'date',
  includeSeconds = false,
  placeholder,
  disabled = false,
  required = false,
  clearable,
  min,
  max,
  surface = 'inset',
  size = 'md',
  align = 'left',
  className,
  triggerClassName,
  ariaLabel,
  'aria-label': ariaLabelAttr,
  ariaLabelledBy,
  'aria-labelledby': ariaLabelledByAttr,
  ariaInvalid,
  'aria-invalid': ariaInvalidAttr,
  ariaDescribedBy,
  'aria-describedby': ariaDescribedByAttr,
  ariaRequired,
  'aria-required': ariaRequiredAttr,
  title,
}: DatePickerProps) {
  const reactId = useId();
  const controlId = id || `rp-datepicker-${reactId}`;
  const dialogId = `${controlId}-dialog`;
  const headingId = `${controlId}-heading`;

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const dayButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const ignoreNextClickRef = useRef(false);
  const lastPositionKeyRef = useRef('');

  const [open, setOpen] = useState(false);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom');
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});

  const todayKey = useMemo(() => getLocalTodayIsoDate(), [open]);

  const parsedValue = useMemo(() => {
    if (mode === 'datetime') return parseIsoDateTime(value);
    const d = parseIsoDate(value);
    return d ? { ...d, hour: 0, minute: 0, second: 0 } : null;
  }, [mode, value]);

  const selectedDateKey = useMemo(
    () => (parsedValue ? formatIsoDate(parsedValue.year, parsedValue.month0, parsedValue.day) : ''),
    [parsedValue],
  );

  const initialAnchor = useMemo(() => {
    if (parsedValue) return { year: parsedValue.year, month0: parsedValue.month0 };
    const todayParts = parseIsoDate(todayKey);
    if (todayParts) return { year: todayParts.year, month0: todayParts.month0 };
    const now = new Date();
    return { year: now.getFullYear(), month0: now.getMonth() };
  }, [parsedValue, todayKey]);

  const [viewYear, setViewYear] = useState(initialAnchor.year);
  const [viewMonth0, setViewMonth0] = useState(initialAnchor.month0);
  const [focusedDateKey, setFocusedDateKey] = useState<string>(selectedDateKey || todayKey);

  const [timeHour, setTimeHour] = useState(parsedValue ? parsedValue.hour : 6);
  const [timeMinute, setTimeMinute] = useState(parsedValue ? parsedValue.minute : 0);
  const [timeSecond, setTimeSecond] = useState(parsedValue ? parsedValue.second : 0);

  const supportsPopover = useMemo(
    () => typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover'),
    [],
  );

  const isClearable = clearable ?? !required;
  const resolvedPlaceholder = placeholder ?? (mode === 'datetime' ? 'Select date & time' : 'Select date');
  const resolvedAriaLabel = ariaLabel ?? ariaLabelAttr;
  const resolvedAriaLabelledBy = ariaLabelledBy ?? ariaLabelledByAttr;
  const resolvedAriaInvalid = ariaInvalid ?? ariaInvalidAttr;
  const resolvedAriaDescribedBy = ariaDescribedBy ?? ariaDescribedByAttr;
  const resolvedAriaRequired = ariaRequired ?? ariaRequiredAttr ?? (required || undefined);

  const cells = useMemo(() => buildMonthMatrix(viewYear, viewMonth0), [viewYear, viewMonth0]);
  const displayLabel = useMemo(
    () => formatDisplayDate(value, mode, includeSeconds),
    [value, mode, includeSeconds],
  );

  const closePopover = useCallback(
    (restoreFocus = false) => {
      const popEl = popoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
      if (supportsPopover && popEl && typeof popEl.hidePopover === 'function') {
        try {
          if (popEl.matches(':popover-open')) {
            popEl.hidePopover();
          }
        } catch {
          // Ignore if already closed or detached.
        }
      }
      setOpen(false);
      setMonthPickerOpen(false);
      lastPositionKeyRef.current = '';
      if (restoreFocus) {
        triggerRef.current?.focus();
      }
    },
    [supportsPopover],
  );

  const openPopover = useCallback(() => {
    if (disabled || triggerRef.current?.matches(':disabled')) return;
    const dialogAncestor = triggerRef.current?.closest('dialog');
    setPortalContainer((dialogAncestor as HTMLElement | null) ?? document.body);
    const anchor = parsedValue ?? parseIsoDate(getLocalTodayIsoDate());
    if (anchor) {
      setViewYear(anchor.year);
      setViewMonth0(anchor.month0);
      setFocusedDateKey(formatIsoDate(anchor.year, anchor.month0, anchor.day));
    }
    if (mode === 'datetime') {
      if (parsedValue) {
        setTimeHour(parsedValue.hour);
        setTimeMinute(parsedValue.minute);
        setTimeSecond(parsedValue.second);
      } else {
        const now = new Date();
        setTimeHour(now.getHours());
        setTimeMinute(now.getMinutes());
        setTimeSecond(0);
      }
    }
    setMonthPickerOpen(false);
    setOpen(true);
  }, [disabled, mode, parsedValue]);

  const commitDateSelection = useCallback(
    (dateKey: string, closeAfter: boolean) => {
      if (isDateOutOfRange(dateKey, min, max)) return;
      if (mode === 'datetime') {
        const parts = parseIsoDate(dateKey);
        if (!parts) return;
        onChange(
          formatIsoDateTime(
            { ...parts, hour: timeHour, minute: timeMinute, second: timeSecond },
            includeSeconds,
          ),
        );
        setFocusedDateKey(dateKey);
        if (closeAfter) closePopover(true);
        return;
      }
      onChange(dateKey);
      setFocusedDateKey(dateKey);
      if (closeAfter) closePopover(true);
    },
    [closePopover, includeSeconds, max, min, mode, onChange, timeHour, timeMinute, timeSecond],
  );

  const commitTimeChange = useCallback(
    (nextHour: number, nextMinute: number, nextSecond: number) => {
      setTimeHour(nextHour);
      setTimeMinute(nextMinute);
      setTimeSecond(nextSecond);
      if (mode !== 'datetime') return;
      const baseDate = selectedDateKey || focusedDateKey || getLocalTodayIsoDate();
      const parts = parseIsoDate(baseDate);
      if (!parts) return;
      onChange(
        formatIsoDateTime(
          { ...parts, hour: nextHour, minute: nextMinute, second: nextSecond },
          includeSeconds,
        ),
      );
    },
    [focusedDateKey, includeSeconds, mode, onChange, selectedDateKey],
  );

  const updatePopoverPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const popEl = popoverRef.current;
    if (!triggerEl || !popEl) return;

    const rect = triggerEl.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;

    if (rect.bottom < 0 || rect.top > vh) {
      closePopover(false);
      return;
    }

    const panelWidth = Math.min(vw - 16, Math.max(304, Math.min(340, popEl.offsetWidth || 316)));
    const estimatedHeight = popEl.offsetHeight || (mode === 'datetime' ? 404 : 348);
    const spaceBelow = Math.max(0, vh - rect.bottom - 10);
    const spaceAbove = Math.max(0, rect.top - 10);
    const nextPlacement: 'top' | 'bottom' =
      spaceBelow < estimatedHeight && spaceAbove > spaceBelow ? 'top' : 'bottom';

    const preferredLeft = align === 'right' ? rect.right - panelWidth : rect.left;
    const clampedLeft = Math.max(8, Math.min(preferredLeft, vw - panelWidth - 8));
    const clampedTop = nextPlacement === 'bottom' ? Math.max(8, rect.bottom + 6) : null;
    const clampedBottom = nextPlacement === 'top' ? Math.max(8, vh - rect.top + 6) : null;

    const positionKey = `${nextPlacement}:${panelWidth}:${clampedLeft}:${clampedTop ?? ''}:${clampedBottom ?? ''}`;
    if (positionKey === lastPositionKeyRef.current) return;
    lastPositionKeyRef.current = positionKey;

    setPlacement(nextPlacement);
    setPopoverStyle({
      width: `${panelWidth}px`,
      left: `${clampedLeft}px`,
      ...(clampedTop !== null
        ? { top: `${clampedTop}px`, bottom: 'auto' }
        : { top: 'auto', bottom: `${clampedBottom}px` }),
    });
  }, [align, closePopover, mode]);

  useLayoutEffect(() => {
    if (!open) return;
    const popEl = popoverRef.current as (HTMLDivElement & { showPopover?: () => void }) | null;
    if (!popEl) return;

    if (supportsPopover && typeof popEl.showPopover === 'function') {
      try {
        if (!popEl.matches(':popover-open')) {
          popEl.showPopover();
        }
      } catch {
        // Ignore when detached.
      }
    }

    updatePopoverPosition();
    const rafId = window.requestAnimationFrame(updatePopoverPosition);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, portalContainer, supportsPopover, updatePopoverPosition, monthPickerOpen]);

  useEffect(() => {
    if (!open) return;
    const popEl = popoverRef.current;

    const handleNativeToggle = (ev: Event) => {
      const toggleEv = ev as ToggleEvent;
      if (toggleEv.newState === 'closed') {
        lastPositionKeyRef.current = '';
        setOpen(false);
        setMonthPickerOpen(false);
      }
    };

    const handleOutsidePointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      closePopover(false);
    };

    const handleWindowKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closePopover(true);
      }
    };

    const handleScrollOrResize = (ev?: Event) => {
      if (ev?.type === 'scroll' && ev.target instanceof Node && popoverRef.current?.contains(ev.target)) {
        return;
      }
      updatePopoverPosition();
    };

    popEl?.addEventListener('toggle', handleNativeToggle);
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('keydown', handleWindowKeyDown, true);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize, { passive: true });

    return () => {
      popEl?.removeEventListener('toggle', handleNativeToggle);
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      window.removeEventListener('keydown', handleWindowKeyDown, true);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [closePopover, open, updatePopoverPosition]);

  useEffect(() => {
    if (!open || monthPickerOpen) return;
    const timer = window.setTimeout(() => {
      dayButtonRefs.current[focusedDateKey]?.focus({ preventScroll: true });
    }, 16);
    return () => window.clearTimeout(timer);
  }, [focusedDateKey, monthPickerOpen, open]);

  const moveFocusToDate = (nextKey: string) => {
    const parts = parseIsoDate(nextKey);
    if (!parts) return;
    setViewYear(parts.year);
    setViewMonth0(parts.month0);
    setFocusedDateKey(nextKey);
  };

  const handleDayGridKeyDown = (ev: React.KeyboardEvent<HTMLButtonElement>, dateKey: string) => {
    let nextKey: string | null = null;
    if (ev.key === 'ArrowRight') nextKey = addDaysToIsoDate(dateKey, 1);
    else if (ev.key === 'ArrowLeft') nextKey = addDaysToIsoDate(dateKey, -1);
    else if (ev.key === 'ArrowDown') nextKey = addDaysToIsoDate(dateKey, 7);
    else if (ev.key === 'ArrowUp') nextKey = addDaysToIsoDate(dateKey, -7);
    else if (ev.key === 'PageDown') {
      const p = parseIsoDate(dateKey);
      if (p) {
        const shifted = addMonths(p.year, p.month0, ev.shiftKey ? 12 : 1);
        const clampedDay = Math.min(p.day, new Date(Date.UTC(shifted.year, shifted.month0 + 1, 0)).getUTCDate());
        nextKey = formatIsoDate(shifted.year, shifted.month0, clampedDay);
      }
    } else if (ev.key === 'PageUp') {
      const p = parseIsoDate(dateKey);
      if (p) {
        const shifted = addMonths(p.year, p.month0, ev.shiftKey ? -12 : -1);
        const clampedDay = Math.min(p.day, new Date(Date.UTC(shifted.year, shifted.month0 + 1, 0)).getUTCDate());
        nextKey = formatIsoDate(shifted.year, shifted.month0, clampedDay);
      }
    } else if (ev.key === 'Home') {
      const p = parseIsoDate(dateKey);
      if (p) {
        const dow = new Date(Date.UTC(p.year, p.month0, p.day)).getUTCDay();
        nextKey = addDaysToIsoDate(dateKey, -dow);
      }
    } else if (ev.key === 'End') {
      const p = parseIsoDate(dateKey);
      if (p) {
        const dow = new Date(Date.UTC(p.year, p.month0, p.day)).getUTCDay();
        nextKey = addDaysToIsoDate(dateKey, 6 - dow);
      }
    }

    if (nextKey) {
      ev.preventDefault();
      moveFocusToDate(nextKey);
    }
  };

  const sizeClasses =
    size === 'sm'
      ? 'min-h-10 px-2.5 py-1.5 text-xs rounded-lg'
      : size === 'lg'
        ? 'min-h-11 px-4 py-3 text-sm rounded-[var(--radius-control)]'
        : 'min-h-11 px-3 py-2 text-xs sm:text-sm rounded-[var(--radius-control)]';

  const surfaceTriggerClasses =
    surface === 'card'
      ? 'bg-[var(--surface-card)] border-[var(--border-control)] hover:border-red-600/70 dark:hover:border-red-400/75 text-[var(--text-primary)]'
      : 'bg-[var(--surface-inset)] border-[var(--border-control)] hover:border-red-600/70 dark:hover:border-red-400/75 text-[var(--text-primary)]';

  const openRingClasses =
    'border-red-700 dark:border-red-400 ring-2 ring-red-700/35 dark:ring-red-400/35';

  const popoverMarkup = open ? (
    <div
      ref={popoverRef}
      id={dialogId}
      data-rp-datepicker-popover=""
      role="dialog"
      aria-modal="false"
      aria-labelledby={headingId}
      {...(supportsPopover ? ({ popover: 'manual' } as Record<string, string>) : {})}
      style={popoverStyle}
      className={cn(
        'fixed m-0 p-3 z-[90] rounded-2xl border border-[var(--border-control)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-2xl shadow-black/25 dark:shadow-black/70 select-none',
        placement === 'top' ? 'origin-bottom' : 'origin-top',
      )}
    >
      {/* Header: Month / Year navigation */}
      <div className="flex items-center justify-between gap-1.5 pb-2.5 border-b border-[var(--border-default)]">
        <button
          type="button"
          onClick={() => {
            if (monthPickerOpen) {
              setViewYear((y) => y - 1);
            } else {
              const prev = addMonths(viewYear, viewMonth0, -1);
              setViewYear(prev.year);
              setViewMonth0(prev.month0);
            }
          }}
          aria-label={monthPickerOpen ? 'Previous year' : 'Previous month'}
          className="min-h-9 min-w-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          id={headingId}
          aria-live="polite"
          aria-expanded={monthPickerOpen}
          onClick={() => setMonthPickerOpen((prev) => !prev)}
          className="min-h-9 px-2.5 rounded-lg hover:bg-[var(--surface-hover)] text-sm font-display font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
        >
          <span>{monthPickerOpen ? String(viewYear) : `${MONTH_NAMES_FULL[viewMonth0]} ${viewYear}`}</span>
          <ChevronDown
            className={cn('w-3.5 h-3.5 text-[var(--text-secondary)] transition-transform duration-150', monthPickerOpen && 'rotate-180')}
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          onClick={() => {
            if (monthPickerOpen) {
              setViewYear((y) => y + 1);
            } else {
              const next = addMonths(viewYear, viewMonth0, 1);
              setViewYear(next.year);
              setViewMonth0(next.month0);
            }
          }}
          aria-label={monthPickerOpen ? 'Next year' : 'Next month'}
          className="min-h-9 min-w-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
        >
          <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {monthPickerOpen ? (
        <div className="pt-2.5 pb-1 grid grid-cols-3 gap-1.5" role="group" aria-label="Select month">
          {MONTH_NAMES_SHORT.map((label, idx) => {
            const isActiveMonth = idx === viewMonth0;
            return (
              <button
                key={label}
                type="button"
                onClick={() => {
                  setViewMonth0(idx);
                  setMonthPickerOpen(false);
                  const nextFocus = formatIsoDate(viewYear, idx, 1);
                  setFocusedDateKey(nextFocus);
                }}
                className={cn(
                  'min-h-10 rounded-lg text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400',
                  isActiveMonth
                    ? 'bg-red-700 dark:bg-red-600 text-white'
                    : 'bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] border border-[var(--border-default)]',
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="pt-2.5" role="grid" aria-labelledby={headingId}>
          <div className="grid grid-cols-7 gap-1 pb-1.5" role="row">
            {WEEKDAY_NAMES_SHORT.map((wd) => (
              <div
                key={wd}
                role="columnheader"
                className="text-center text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                {wd}
              </div>
            ))}
          </div>

          <div className="space-y-1">
            {[0, 1, 2, 3, 4, 5].map((rowIndex) => (
              <div key={rowIndex} role="row" className="grid grid-cols-7 gap-1">
                {cells.slice(rowIndex * 7, rowIndex * 7 + 7).map((cell) => {
                  const isSelected = selectedDateKey === cell.dateKey;
                  const isToday = todayKey === cell.dateKey;
                  const isDisabled = isDateOutOfRange(cell.dateKey, min, max);
                  const isTabTarget = focusedDateKey === cell.dateKey;

                  return (
                    <button
                      key={cell.dateKey}
                      ref={(el) => {
                        dayButtonRefs.current[cell.dateKey] = el;
                      }}
                      type="button"
                      data-rp-datepicker-day=""
                      role="gridcell"
                      tabIndex={isTabTarget ? 0 : -1}
                      disabled={isDisabled}
                      aria-selected={isSelected}
                      aria-current={isToday ? 'date' : undefined}
                      aria-label={`${MONTH_NAMES_FULL[cell.month0]} ${cell.day}, ${cell.year}`}
                      onClick={() => commitDateSelection(cell.dateKey, mode === 'date')}
                      onKeyDown={(ev) => handleDayGridKeyDown(ev, cell.dateKey)}
                      className={cn(
                        'relative min-h-9 min-w-9 rounded-lg font-mono text-xs tabular-nums transition-colors flex flex-col items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400',
                        isSelected
                          ? 'bg-red-700 dark:bg-red-600 text-white font-semibold shadow-sm'
                          : isToday
                            ? 'border border-red-600/80 dark:border-red-400/85 bg-red-500/10 text-red-800 dark:text-red-200 font-semibold hover:bg-red-500/20'
                            : cell.inCurrentMonth
                              ? 'text-[var(--text-primary)] font-semibold hover:bg-[var(--surface-hover)]'
                              : 'text-[var(--text-secondary)]/65 font-normal hover:bg-[var(--surface-hover)]',
                        isDisabled && 'opacity-35 cursor-not-allowed hover:bg-transparent',
                      )}
                    >
                      <span>{cell.day}</span>
                      {isToday && !isSelected && (
                        <span className="w-1 h-1 rounded-full bg-red-600 dark:bg-red-400 absolute bottom-1" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {mode === 'datetime' && (
        <div className="mt-2.5 pt-2.5 border-t border-[var(--border-default)] flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] shrink-0">
            <Clock className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
            <span>Time</span>
          </span>
          <div className="flex items-center gap-1 font-mono text-xs tabular-nums">
            <input
              type="number"
              min={0}
              max={23}
              aria-label="Hours (24-hour)"
              value={String(timeHour).padStart(2, '0')}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => commitTimeChange(clampInt(e.target.value, 0, 23, timeHour), timeMinute, timeSecond)}
              className="w-12 min-h-9 rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] px-1.5 text-center font-semibold text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
            />
            <span className="text-[var(--text-secondary)] font-semibold" aria-hidden="true">:</span>
            <input
              type="number"
              min={0}
              max={59}
              aria-label="Minutes"
              value={String(timeMinute).padStart(2, '0')}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => commitTimeChange(timeHour, clampInt(e.target.value, 0, 59, timeMinute), timeSecond)}
              className="w-12 min-h-9 rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] px-1.5 text-center font-semibold text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
            />
            {includeSeconds && (
              <>
                <span className="text-[var(--text-secondary)] font-semibold" aria-hidden="true">:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  aria-label="Seconds"
                  value={String(timeSecond).padStart(2, '0')}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => commitTimeChange(timeHour, timeMinute, clampInt(e.target.value, 0, 59, timeSecond))}
                  className="w-12 min-h-9 rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] px-1.5 text-center font-semibold text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* Footer actions */}
      <div className="mt-2.5 pt-2.5 border-t border-[var(--border-default)] flex items-center justify-between gap-2">
        <div>
          {isClearable && value && (
            <button
              type="button"
              onClick={() => {
                onChange('');
                closePopover(true);
              }}
              className="min-h-9 px-2.5 rounded-lg text-xs font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-300 hover:bg-[var(--surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
            >
              Clear
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isDateOutOfRange(todayKey, min, max)}
            onClick={() => {
              if (mode === 'datetime') {
                const nowIso = getLocalNowIsoDateTime(includeSeconds);
                const nowParts = parseIsoDateTime(nowIso);
                if (nowParts) {
                  setViewYear(nowParts.year);
                  setViewMonth0(nowParts.month0);
                  setFocusedDateKey(formatIsoDate(nowParts.year, nowParts.month0, nowParts.day));
                  setTimeHour(nowParts.hour);
                  setTimeMinute(nowParts.minute);
                  setTimeSecond(nowParts.second);
                }
                onChange(nowIso);
              } else {
                commitDateSelection(todayKey, true);
              }
            }}
            className="min-h-9 px-3 rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] disabled:opacity-45 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
          >
            {mode === 'datetime' ? 'Now' : 'Today'}
          </button>
          {mode === 'datetime' && (
            <button
              type="button"
              onClick={() => closePopover(true)}
              className="min-h-9 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={cn('relative w-full min-w-0', className)}>
      {name && <input type="hidden" name={name} value={value} />}
      <button
        ref={triggerRef}
        id={controlId}
        type="button"
        title={title}
        aria-label={resolvedAriaLabel}
        aria-labelledby={resolvedAriaLabelledBy}
        aria-invalid={resolvedAriaInvalid}
        aria-describedby={resolvedAriaDescribedBy}
        aria-required={resolvedAriaRequired}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? dialogId : undefined}
        disabled={disabled}
        onPointerDown={() => {
          if (open) ignoreNextClickRef.current = true;
        }}
        onClick={() => {
          if (ignoreNextClickRef.current) {
            ignoreNextClickRef.current = false;
            return;
          }
          if (open) closePopover(false);
          else openPopover();
        }}
        onKeyDown={(ev) => {
          if (disabled) return;
          if (!open && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
            ev.preventDefault();
            openPopover();
          }
        }}
        className={cn(
          'w-full border transition-[border-color,background-color,box-shadow] duration-150 flex items-center justify-between gap-2 text-left disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none',
          sizeClasses,
          surfaceTriggerClasses,
          open
            ? openRingClasses
            : 'focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400',
          triggerClassName,
        )}
      >
        <span
          className={cn(
            'min-w-0 flex-1 truncate font-mono tabular-nums',
            displayLabel ? 'font-semibold text-[var(--text-primary)]' : 'font-normal text-[var(--text-secondary)]',
          )}
        >
          {displayLabel || resolvedPlaceholder}
        </span>
        <Calendar className="w-4 h-4 shrink-0 text-red-700 dark:text-red-400" aria-hidden="true" />
      </button>

      {open && portalContainer ? createPortal(popoverMarkup, portalContainer) : null}
    </div>
  );
}

export default DatePicker;
