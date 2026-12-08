import { useEffect, useState } from 'react';
import { Race, RunnerProfile } from '../../types';

const DESKTOP_QUERY = '(min-width: 1024px)';
const SPLIT_PANE_QUERY = '(min-width: 600px)';

const PH_TODAY_FORMATTER = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' });
const PH_FEE_FORMATTER = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 0 });

let cachedTodayStr = '';
let cachedTodayAtMs = 0;
const TODAY_CACHE_TTL_MS = 30_000;

export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(DESKTOP_QUERY).matches : true,
  );

  useEffect(() => {
    const media = window.matchMedia(DESKTOP_QUERY);
    const update = () => {
      const next = media.matches;
      setIsDesktop((prev) => (prev === next ? prev : next));
    };
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return isDesktop;
}

export type RunnerViewportMode = 'compact' | 'medium' | 'expanded';

export function useRunnerViewport(): {
  mode: RunnerViewportMode;
  isCompact: boolean;
  isSplitPane: boolean;
  isMediumRail: boolean;
  isDesktop: boolean;
} {
  const [state, setState] = useState(() => {
    if (typeof window === 'undefined') {
      return { isSplitPane: true, isDesktop: true };
    }
    return {
      isSplitPane: window.matchMedia(SPLIT_PANE_QUERY).matches,
      isDesktop: window.matchMedia(DESKTOP_QUERY).matches,
    };
  });

  useEffect(() => {
    const splitMedia = window.matchMedia(SPLIT_PANE_QUERY);
    const desktopMedia = window.matchMedia(DESKTOP_QUERY);
    const update = () => {
      const nextSplit = splitMedia.matches;
      const nextDesktop = desktopMedia.matches;
      setState((prev) =>
        prev.isSplitPane === nextSplit && prev.isDesktop === nextDesktop
          ? prev
          : { isSplitPane: nextSplit, isDesktop: nextDesktop },
      );
    };
    update();
    splitMedia.addEventListener('change', update);
    desktopMedia.addEventListener('change', update);
    return () => {
      splitMedia.removeEventListener('change', update);
      desktopMedia.removeEventListener('change', update);
    };
  }, []);

  const mode: RunnerViewportMode = state.isDesktop
    ? 'expanded'
    : state.isSplitPane
      ? 'medium'
      : 'compact';

  return {
    mode,
    isCompact: !state.isSplitPane,
    isSplitPane: state.isSplitPane,
    isMediumRail: state.isSplitPane && !state.isDesktop,
    isDesktop: state.isDesktop,
  };
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

function isEditableTextElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly;
  if (el.tagName === 'INPUT') {
    const input = el as HTMLInputElement;
    if (input.readOnly || input.disabled) return false;
    return !NON_TEXT_INPUT_TYPES.has((input.type || 'text').toLowerCase());
  }
  return false;
}

/**
 * Detects active mobile IME / software keyboard presence via VisualViewport shrinkage
 * and mobile editable-field focus so fixed bottom bars yield cleanly during typing.
 */
export function useSoftKeyboardOpen(enabled = true): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setOpen(false);
      return;
    }

    let focusRaf = 0;
    const evaluate = () => {
      const isCompactWidth = window.innerWidth < 600;
      const vv = window.visualViewport;
      const viewportShrunk = Boolean(vv && window.innerHeight - vv.height > 140);
      const vk = (navigator as Navigator & { virtualKeyboard?: { boundingRect?: DOMRect } }).virtualKeyboard;
      const virtualKeyboardVisible = Boolean(vk?.boundingRect && vk.boundingRect.height > 0);
      const focusedEditable = isCompactWidth && isEditableTextElement(document.activeElement);
      const nextOpen = Boolean(
        isCompactWidth && (viewportShrunk || virtualKeyboardVisible || focusedEditable),
      );
      setOpen((prev) => (prev === nextOpen ? prev : nextOpen));
    };

    const scheduleEvaluate = () => {
      window.cancelAnimationFrame(focusRaf);
      focusRaf = window.requestAnimationFrame(evaluate);
    };

    evaluate();
    window.addEventListener('focusin', scheduleEvaluate);
    window.addEventListener('focusout', scheduleEvaluate);
    window.addEventListener('resize', scheduleEvaluate);
    window.visualViewport?.addEventListener('resize', scheduleEvaluate);

    return () => {
      window.cancelAnimationFrame(focusRaf);
      window.removeEventListener('focusin', scheduleEvaluate);
      window.removeEventListener('focusout', scheduleEvaluate);
      window.removeEventListener('resize', scheduleEvaluate);
      window.visualViewport?.removeEventListener('resize', scheduleEvaluate);
    };
  }, [enabled]);

  return open;
}

/** Tracks browser online/offline state for the non-blocking top status banner. */
export function useNetworkSyncStatus(): { online: boolean } {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return { online };
}

export const standardShirtSizes = ['2XS', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', '6XL'] as const;
export const usernamePattern = /^[a-z0-9][a-z0-9_.-]{2,23}$/;

export function philippineTodayStr(): string {
  const now = Date.now();
  if (cachedTodayStr && now - cachedTodayAtMs < TODAY_CACHE_TTL_MS) {
    return cachedTodayStr;
  }
  cachedTodayStr = PH_TODAY_FORMATTER.format(new Date(now));
  cachedTodayAtMs = now;
  return cachedTodayStr;
}

export function mostRecent(profiles: RunnerProfile[]): RunnerProfile | undefined {
  return [...profiles].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
}

export function formatFeeRangePH(distances: Race['distances'] | undefined): string {
  const prices = (distances || []).map((d) => Number(d.price) || 0);
  if (prices.length === 0) return 'Free / TBA';
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  if (max <= 0) return 'Free';
  if (min === max) return `₱${PH_FEE_FORMATTER.format(min)}`;
  return `₱${PH_FEE_FORMATTER.format(min)} - ₱${PH_FEE_FORMATTER.format(max)}`;
}

export function sortedRaceDistances(race: Race): Race['distances'] {
  return [...(race.distances || [])].sort((a, b) => {
    if (Number.isFinite(a.km) && Number.isFinite(b.km) && a.km !== b.km) return a.km - b.km;
    return String(a.label || '').localeCompare(String(b.label || ''), undefined, { numeric: true });
  });
}
