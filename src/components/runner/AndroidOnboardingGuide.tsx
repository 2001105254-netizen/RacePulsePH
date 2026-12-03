import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Award,
  BarChart3,
  BellRing,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  CreditCard,
  Flag,
  Flame,
  Landmark,
  Map as MapIcon,
  MessageCircle,
  Navigation,
  Newspaper,
  QrCode,
  Route,
  Settings,
  ShieldCheck,
  Sparkles,
  Ticket,
  Trophy,
  UserPlus,
  Users2,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  ANDROID_GUIDE_STEPS,
  computeSpotlightPlacement,
  type AndroidGuidePreviewIcon,
  type AndroidGuideStepId,
  type CursorPoint,
  type RectLike,
  type ViewportSize,
} from '../../lib/androidGuide';
import { useAndroidBackHandler } from '../../lib/capacitorAndroid';
import { EMIL_EASE } from '../ui/MotionPrimitives';

export interface AndroidOnboardingGuideProps {
  open: boolean;
  initialStepId?: AndroidGuideStepId;
  onComplete: (action: 'finish' | 'skip', options?: { navigateToExplore?: boolean }) => void;
  onStepChange: (stepId: AndroidGuideStepId) => void;
}

const PREVIEW_ICON_MAP: Readonly<Record<AndroidGuidePreviewIcon, LucideIcon>> = {
  qr: QrCode,
  bell: BellRing,
  switch: ArrowLeftRight,
  flag: Flag,
  clipboard: ClipboardList,
  invite: UserPlus,
  shield: ShieldCheck,
  online: CreditCard,
  manual: Landmark,
  free: CheckCircle2,
  route: Route,
  club: Users2,
  ranking: BarChart3,
  map: MapIcon,
  gps: Navigation,
  xp: Zap,
  feed: Newspaper,
  cheer: Flame,
  message: MessageCircle,
  friends: Users2,
  streak: Flame,
  ticket: Ticket,
  results: Award,
  engrave: Sparkles,
  trophy: Trophy,
  rewind: Sparkles,
  settings: Settings,
};

function isElementVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
}

function findFirstVisibleTarget(selector?: string, fallbackSelector?: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const candidates = [selector, fallbackSelector].filter((s): s is string => Boolean(s));
  for (const querySelector of candidates) {
    const nodes = document.querySelectorAll<HTMLElement>(querySelector);
    for (const node of nodes) {
      if (isElementVisible(node)) {
        return node;
      }
    }
  }
  return null;
}

function readViewportSize(): ViewportSize {
  if (typeof window === 'undefined') return { width: 390, height: 844 };
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

function GuidingCursor({
  point,
  tapKey,
  reducedMotion,
}: {
  point: CursorPoint;
  tapKey: string;
  reducedMotion: boolean;
}) {
  return (
    <m.div
      data-testid="android-guide-cursor"
      aria-hidden="true"
      className="fixed top-0 left-0 z-[74] pointer-events-none"
      initial={false}
      animate={{
        x: point.x,
        y: point.y,
      }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : {
              type: 'spring',
              stiffness: 340,
              damping: 28,
              mass: 0.75,
            }
      }
    >
      <div className="relative">
        {!reducedMotion && (
          <m.span
            key={`ripple-a-${tapKey}`}
            className="absolute -left-3.5 -top-3.5 w-7 h-7 rounded-full border-2 border-red-500"
            initial={{ scale: 0.35, opacity: 0 }}
            animate={{
              scale: [0.35, 1.85],
              opacity: [0.85, 0],
            }}
            transition={{
              duration: 0.52,
              delay: 0.12,
              ease: [0.22, 1, 0.36, 1],
            }}
          />
        )}
        {!reducedMotion && (
          <m.span
            key={`ripple-b-${tapKey}`}
            className="absolute -left-3.5 -top-3.5 w-7 h-7 rounded-full border-2 border-red-500"
            initial={{ scale: 0.35, opacity: 0 }}
            animate={{
              scale: [0.35, 1.85],
              opacity: [0.85, 0],
            }}
            transition={{
              duration: 0.52,
              delay: 0.64,
              ease: [0.22, 1, 0.36, 1],
            }}
          />
        )}

        <m.div
          key={`pointer-${tapKey}`}
          initial={reducedMotion ? { scale: 1 } : { scale: 1 }}
          animate={
            reducedMotion
              ? { scale: 1 }
              : { scale: [1, 0.84, 1, 0.84, 1] }
          }
          transition={
            reducedMotion
              ? { duration: 0 }
              : {
                  duration: 1.05,
                  times: [0, 0.2, 0.45, 0.7, 1],
                  ease: EMIL_EASE,
                }
          }
          style={{ transformOrigin: '2px 2px' }}
          className="drop-shadow-[0_4px_10px_rgba(0,0,0,0.45)]"
        >
          <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
            <path
              d="M4 3L23 12.5L14.5 15.2L11.2 24L4 3Z"
              fill="#FFFFFF"
              stroke="#141416"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          </svg>
        </m.div>
      </div>
    </m.div>
  );
}

export default function AndroidOnboardingGuide({
  open,
  initialStepId,
  onComplete,
  onStepChange,
}: AndroidOnboardingGuideProps) {
  const titleId = useId();
  const bodyId = useId();
  const topicsPanelId = useId();
  const prefersReducedMotion = Boolean(useReducedMotion());

  const [stepIndex, setStepIndex] = useState(0);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [visitedIndices, setVisitedIndices] = useState<Set<number>>(() => new Set([0]));
  const [targetRect, setTargetRect] = useState<RectLike | null>(null);
  const [viewport, setViewport] = useState<ViewportSize>(() => readViewportSize());

  // Accordion state for steps that include feature preview items
  const [activePreviewIdx, setActivePreviewIdx] = useState(0);
  const [stagePaused, setStagePaused] = useState(false);
  const [stageCursorPoint, setStageCursorPoint] = useState<CursorPoint | null>(null);

  const stageRowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const dialogRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const targetElementRef = useRef<HTMLElement | null>(null);

  const currentStep = ANDROID_GUIDE_STEPS[stepIndex] ?? ANDROID_GUIDE_STEPS[0];
  const currentPreviewItems = currentStep.previewItems ?? [];
  const isLastStep = stepIndex === ANDROID_GUIDE_STEPS.length - 1;

  // Reset step state, save/restore focus, and focus primary action whenever opened fresh
  useEffect(() => {
    if (!open) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        window.requestAnimationFrame(() => prev.focus());
      }
      return;
    }
    previousFocusRef.current =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const requestedIdx = initialStepId
      ? ANDROID_GUIDE_STEPS.findIndex((step) => step.id === initialStepId)
      : -1;
    const startIdx = requestedIdx >= 0 ? requestedIdx : 0;
    setStepIndex(startIdx);
    setVisitedIndices(new Set([startIdx]));
    setTopicsOpen(false);
    setActivePreviewIdx(0);
    setStagePaused(false);
    setStageCursorPoint(null);
    const rafId = window.requestAnimationFrame(() => {
      primaryBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [open, initialStepId]);

  // Track visited steps cleanly when stepping forward/backward or jumping topics
  useEffect(() => {
    if (!open) return;
    setVisitedIndices((prev) => {
      if (prev.has(stepIndex)) return prev;
      const next = new Set(prev);
      next.add(stepIndex);
      return next;
    });
  }, [open, stepIndex]);

  // Notify parent when active step changes so underlying UI navigates into position
  useEffect(() => {
    if (!open) return;
    onStepChange(currentStep.id);
  }, [open, currentStep.id, onStepChange]);

  const handleBack = useCallback(() => {
    setTopicsOpen(false);
    setStepIndex((idx) => Math.max(0, idx - 1));
  }, []);

  const handleNext = useCallback(() => {
    setTopicsOpen(false);
    if (stepIndex >= ANDROID_GUIDE_STEPS.length - 1) {
      onComplete('finish', { navigateToExplore: false });
      return;
    }
    setStepIndex((idx) => Math.min(ANDROID_GUIDE_STEPS.length - 1, idx + 1));
  }, [stepIndex, onComplete]);

  const handleSkip = useCallback(() => {
    setTopicsOpen(false);
    onComplete('skip');
  }, [onComplete]);

  const handleJumpTopic = useCallback((idx: number) => {
    setStepIndex(idx);
    setTopicsOpen(false);
    setActivePreviewIdx(0);
    setStagePaused(false);
  }, []);

  useAndroidBackHandler(open, () => {
    if (topicsOpen) {
      setTopicsOpen(false);
      return true;
    }
    if (stepIndex > 0) {
      handleBack();
    } else {
      handleSkip();
    }
    return true;
  });

  // Keyboard support and Tab focus trap inside dialog
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (topicsOpen) {
          setTopicsOpen(false);
        } else {
          handleSkip();
        }
      } else if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((node) => isElementVisible(node));
        if (focusable.length > 0) {
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          const active = document.activeElement;
          if (!dialogRef.current.contains(active)) {
            event.preventDefault();
            first.focus();
          } else if (event.shiftKey && active === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
          }
        }
      } else if (event.key === 'ArrowRight' && document.activeElement?.tagName !== 'BUTTON') {
        event.preventDefault();
        handleNext();
      } else if (event.key === 'ArrowLeft' && document.activeElement?.tagName !== 'BUTTON' && stepIndex > 0) {
        event.preventDefault();
        handleBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, stepIndex, topicsOpen, handleBack, handleNext, handleSkip]);

  // Reset accordion highlight whenever changing step
  useEffect(() => {
    if (!open) return;
    setActivePreviewIdx(0);
    setStagePaused(false);
  }, [open, currentStep.id]);

  // Choreographed one-pass cursor walk across interactive preview rows for stage steps
  useEffect(() => {
    if (!open || prefersReducedMotion || stagePaused || topicsOpen) return;
    if (currentStep.mode !== 'stage') return;
    const maxIdx = currentPreviewItems.length - 1;
    if (maxIdx <= 0 || activePreviewIdx >= maxIdx) return;

    const timer = window.setTimeout(() => {
      setActivePreviewIdx((prev) => Math.min(maxIdx, prev + 1));
    }, 1350);

    return () => window.clearTimeout(timer);
  }, [open, currentStep.mode, currentPreviewItems.length, activePreviewIdx, prefersReducedMotion, stagePaused, topicsOpen]);

  // Measure live DOM spotlight target for spotlight steps
  useLayoutEffect(() => {
    if (!open || currentStep.mode !== 'spotlight') {
      targetElementRef.current = null;
      setTargetRect(null);
      return;
    }

    let rafId = 0;
    let settleTimer = 0;
    let observerRafId = 0;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let scrolledTarget: HTMLElement | null = null;

    const measure = (allowScrollIntoView: boolean) => {
      const vp = readViewportSize();
      setViewport(vp);

      const el = findFirstVisibleTarget(currentStep.targetSelector, currentStep.fallbackSelector);
      targetElementRef.current = el;

      if (!el) {
        setTargetRect(null);
        return;
      }

      const rect = el.getBoundingClientRect();
      if (allowScrollIntoView && scrolledTarget !== el) {
        const outOfView =
          rect.top < 8 ||
          rect.bottom > vp.height - 8 ||
          rect.left < 0 ||
          rect.right > vp.width;
        if (outOfView) {
          scrolledTarget = el;
          el.scrollIntoView({
            block: 'center',
            inline: 'nearest',
            behavior: prefersReducedMotion ? 'auto' : 'smooth',
          });
        }
      }

      const freshRect = el.getBoundingClientRect();
      setTargetRect({
        left: freshRect.left,
        top: freshRect.top,
        width: freshRect.width,
        height: freshRect.height,
      });

      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver.observe(el);
      }
    };

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => measure(false));
    }
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        if (observerRafId) return;
        observerRafId = window.requestAnimationFrame(() => {
          observerRafId = 0;
          const primary = findFirstVisibleTarget(currentStep.targetSelector);
          if (primary && primary !== targetElementRef.current) {
            measure(true);
          }
        });
      });
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    measure(true);
    rafId = window.requestAnimationFrame(() => measure(true));
    // Re-measure after AnimatedTabView (160ms) finishes settling
    settleTimer = window.setTimeout(() => measure(true), 210);

    const onViewportChange = () => measure(false);
    window.addEventListener('resize', onViewportChange, { passive: true });
    window.addEventListener('orientationchange', onViewportChange, { passive: true });
    window.addEventListener('scroll', onViewportChange, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.cancelAnimationFrame(observerRafId);
      window.clearTimeout(settleTimer);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('orientationchange', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, currentStep.id, currentStep.mode, currentStep.targetSelector, currentStep.fallbackSelector, prefersReducedMotion]);

  // Allow tapping the real spotlighted control to advance or finish when switching workspaces/end
  useEffect(() => {
    if (!open || currentStep.mode !== 'spotlight') return;
    const el = targetElementRef.current;
    if (!el) return;

    const onTargetClick = () => {
      if (currentStep.id === 'socials' || currentStep.id === 'profile') {
        onComplete('finish', { navigateToExplore: false });
        return;
      }
      window.setTimeout(() => {
        setStepIndex((idx) => (idx < ANDROID_GUIDE_STEPS.length - 1 ? idx + 1 : idx));
      }, 120);
    };

    el.addEventListener('click', onTargetClick, { once: true });
    return () => el.removeEventListener('click', onTargetClick);
  }, [open, currentStep.id, currentStep.mode, targetRect, onComplete]);

  // Measure the active interactive row inside stage steps so the guiding cursor points right at it
  useLayoutEffect(() => {
    if (!open || currentStep.mode !== 'stage' || topicsOpen || currentPreviewItems.length === 0) {
      setStageCursorPoint(null);
      return;
    }
    const updateStageCursor = () => {
      const rowEl = stageRowRefs.current[activePreviewIdx];
      if (!rowEl) {
        setStageCursorPoint(null);
        return;
      }
      const rect = rowEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        setStageCursorPoint(null);
        return;
      }
      setStageCursorPoint({
        x: Math.round(rect.left + rect.width * 0.78),
        y: Math.round(rect.top + Math.min(26, rect.height * 0.5)),
      });
    };

    updateStageCursor();
    const rafId = window.requestAnimationFrame(updateStageCursor);
    const settleTimer = window.setTimeout(updateStageCursor, 210);
    window.addEventListener('resize', updateStageCursor, { passive: true });
    window.addEventListener('scroll', updateStageCursor, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', updateStageCursor);
      window.removeEventListener('scroll', updateStageCursor, true);
    };
  }, [open, currentStep.id, currentStep.mode, currentPreviewItems.length, activePreviewIdx, topicsOpen]);

  const placement = useMemo(
    () =>
      currentStep.mode === 'spotlight'
        ? computeSpotlightPlacement(targetRect, viewport)
        : { cardPlacement: 'center' as const, spotlightBox: null, cursorPoint: null },
    [currentStep.mode, targetRect, viewport],
  );

  const activeCursorPoint = currentStep.mode === 'spotlight' ? placement.cursorPoint : stageCursorPoint;
  const activeTapKey =
    currentStep.mode === 'stage'
      ? `${currentStep.id}-${activePreviewIdx}`
      : `${currentStep.id}-${Boolean(placement.cursorPoint)}`;

  const cardDockClass = useMemo(() => {
    if (placement.cardPlacement === 'top') {
      return 'top-[max(0.75rem,var(--rp-safe-top))] left-1/2 -translate-x-1/2';
    }
    if (placement.cardPlacement === 'bottom') {
      return 'bottom-[max(0.75rem,var(--rp-safe-bottom))] left-1/2 -translate-x-1/2';
    }
    return 'top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2';
  }, [placement.cardPlacement]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  const box = placement.spotlightBox;
  const dialogWidthEstimate = Math.min(400, Math.max(0, viewport.width - 24));
  const dialogLeft = Math.max(12, (viewport.width - dialogWidthEstimate) / 2);
  const dialogRight = Math.min(viewport.width - 12, dialogLeft + dialogWidthEstimate);
  const boxOverlapsDialogBand = Boolean(
    box && box.left + box.width > dialogLeft && box.left < dialogRight,
  );
  const dynamicMaxHeightPx =
    boxOverlapsDialogBand && box && placement.cardPlacement === 'top'
      ? Math.max(240, box.top - 24)
      : boxOverlapsDialogBand && box && placement.cardPlacement === 'bottom'
        ? Math.max(240, viewport.height - (box.top + box.height) - 24)
        : null;

  return createPortal(
    <div
      data-testid="android-onboarding-guide"
      className="fixed inset-0 z-[70] pointer-events-none"
    >
      {/* 4-panel dark backdrop cutout around the real target so it stays crisp and tappable */}
      {box ? (
        <>
          <div
            aria-hidden="true"
            onClick={handleSkip}
            className="fixed left-0 right-0 top-0 bg-black/72 pointer-events-auto"
            style={{ height: `${box.top}px` }}
          />
          <div
            aria-hidden="true"
            onClick={handleSkip}
            className="fixed left-0 bg-black/72 pointer-events-auto"
            style={{
              top: `${box.top}px`,
              width: `${box.left}px`,
              height: `${box.height}px`,
            }}
          />
          <div
            aria-hidden="true"
            onClick={handleSkip}
            className="fixed right-0 bg-black/72 pointer-events-auto"
            style={{
              top: `${box.top}px`,
              left: `${box.left + box.width}px`,
              height: `${box.height}px`,
            }}
          />
          <div
            aria-hidden="true"
            onClick={handleSkip}
            className="fixed left-0 right-0 bottom-0 bg-black/72 pointer-events-auto"
            style={{ top: `${box.top + box.height}px` }}
          />
          <m.div
            data-testid="android-guide-spotlight"
            aria-hidden="true"
            initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.2, ease: EMIL_EASE }}
            className="fixed rounded-2xl border-2 border-red-500 shadow-[0_0_0_2px_rgba(255,255,255,0.22)] pointer-events-none"
            style={{
              left: `${box.left}px`,
              top: `${box.top}px`,
              width: `${box.width}px`,
              height: `${box.height}px`,
            }}
          />
        </>
      ) : (
        <div
          aria-hidden="true"
          onClick={handleSkip}
          className="fixed inset-0 bg-black/72 pointer-events-auto"
        />
      )}

      {/* Main Guide Card */}
      <m.section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.2, ease: EMIL_EASE }}
        style={dynamicMaxHeightPx ? { maxHeight: `${dynamicMaxHeightPx}px` } : undefined}
        className={`fixed ${cardDockClass} z-[72] pointer-events-auto w-[min(25rem,calc(100vw-1.5rem-var(--rp-safe-left)-var(--rp-safe-right)))] max-h-[calc(100dvh-1.5rem-var(--rp-safe-top)-var(--rp-safe-bottom))] overflow-y-auto overscroll-y-contain rounded-2xl border border-[var(--border-control)] bg-[var(--surface-card)] text-[var(--text-primary)] p-4 shadow-[0_16px_40px_-8px_rgba(0,0,0,0.45)] space-y-3`}
      >
        {/* Top progress + Topics drawer toggle + Skip */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <ol className="flex items-center gap-1 shrink-0" aria-label="Guide steps">
              {ANDROID_GUIDE_STEPS.map((s, idx) => {
                const done = idx < stepIndex || (visitedIndices.has(idx) && idx !== stepIndex);
                const current = idx === stepIndex;
                return (
                  <li
                    key={s.id}
                    aria-current={current ? 'step' : undefined}
                    className={`h-1.5 rounded-full transition-all duration-200 ${
                      current
                        ? 'w-4 bg-red-600 dark:bg-red-500'
                        : done
                          ? 'w-1.5 bg-emerald-600 dark:bg-emerald-400'
                          : 'w-1.5 bg-[var(--border-default)]'
                    }`}
                  />
                );
              })}
            </ol>

            <button
              type="button"
              onClick={() => setTopicsOpen((prev) => !prev)}
              aria-expanded={topicsOpen}
              aria-controls={topicsPanelId}
              className="min-h-11 px-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <span>
                {currentStep.stepNumber}/{ANDROID_GUIDE_STEPS.length} Topics
              </span>
              {topicsOpen ? (
                <ChevronUp className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={handleSkip}
            aria-label="Close runner guide"
            className="min-h-11 min-w-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Skip</span>
          </button>
        </div>

        {/* Interactive Topics Quick-Jump Drawer */}
        <AnimatePresence initial={false}>
          {topicsOpen && (
            <m.div
              id={topicsPanelId}
              initial={prefersReducedMotion ? false : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, height: 0 }}
              transition={{ duration: 0.16, ease: EMIL_EASE }}
              className="overflow-hidden"
            >
              <div
                role="group"
                aria-label="Jump to Runner guide topic"
                className="grid grid-cols-2 gap-1.5 p-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]/90"
              >
                {ANDROID_GUIDE_STEPS.map((s, idx) => {
                  const isCurrent = idx === stepIndex;
                  const isVisited = visitedIndices.has(idx) && !isCurrent;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => handleJumpTopic(idx)}
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`min-h-11 px-2.5 py-1.5 rounded-lg border text-left flex items-center justify-between gap-1.5 text-xs font-semibold cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                        isCurrent
                          ? 'border-red-600 bg-red-700 text-white'
                          : 'border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span className="truncate">
                        {s.stepNumber}. {s.shortLabel}
                      </span>
                      {isVisited && (
                        <Check
                          className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </m.div>
          )}
        </AnimatePresence>

        {/* Title & straightforward copy */}
        <div className="space-y-1">
          <h2
            id={titleId}
            className="font-display font-semibold text-base sm:text-lg text-[var(--text-primary)] leading-snug"
          >
            {currentStep.title}
          </h2>
          <p
            id={bodyId}
            className="text-xs sm:text-sm font-normal text-[var(--text-secondary)] leading-relaxed"
          >
            {currentStep.body}
          </p>
        </div>

        {/* Data-driven Feature Preview Accordion */}
        {currentPreviewItems.length > 0 && (
          <div
            role="group"
            aria-label={`${currentStep.shortLabel} features preview`}
            className="space-y-2 pt-0.5"
          >
            {currentPreviewItems.map((item, idx) => {
              const active = activePreviewIdx === idx;
              const Icon = PREVIEW_ICON_MAP[item.icon] ?? ClipboardList;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    stageRowRefs.current[idx] = el;
                  }}
                  type="button"
                  onClick={() => {
                    setStagePaused(true);
                    setActivePreviewIdx(idx);
                  }}
                  aria-expanded={active}
                  className={`w-full min-h-11 rounded-xl border px-3 py-2 text-left cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                    active
                      ? 'border-red-600 bg-red-600/10'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-[var(--border-control)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-red-700 dark:text-red-400' : 'text-[var(--text-secondary)]'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {item.title}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 px-2 py-0.5 rounded-md font-mono text-xs font-semibold ${
                        active
                          ? 'bg-red-700 text-white'
                          : 'bg-[var(--surface-card)] border border-[var(--border-default)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  </div>
                  <AnimatePresence initial={false}>
                    {active && (
                      <m.p
                        initial={prefersReducedMotion ? false : { opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, height: 0 }}
                        transition={{ duration: 0.16, ease: EMIL_EASE }}
                        className="mt-1.5 text-xs text-[var(--text-secondary)] leading-relaxed overflow-hidden"
                      >
                        {item.summary}
                      </m.p>
                    )}
                  </AnimatePresence>
                </button>
              );
            })}
          </div>
        )}

        {/* Navigation footer */}
        <div className="flex items-center gap-2 pt-1">
          {stepIndex > 0 && (
            <button
              type="button"
              onClick={handleBack}
              className="min-h-11 px-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Back</span>
            </button>
          )}
          <button
            ref={primaryBtnRef}
            type="button"
            onClick={handleNext}
            className="min-h-11 flex-1 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
          >
            <span>{currentStep.actionLabel || (isLastStep ? 'Finish' : 'Next')}</span>
            {isLastStep ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
          </button>
        </div>
      </m.section>

      {/* Guiding animated cursor with arrival double-tap ripple */}
      {activeCursorPoint && (
        <GuidingCursor
          point={activeCursorPoint}
          tapKey={activeTapKey}
          reducedMotion={prefersReducedMotion}
        />
      )}
    </div>,
    document.body,
  );
}
