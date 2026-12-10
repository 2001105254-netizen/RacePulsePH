import { useEffect, useSyncExternalStore } from 'react';

export interface LoadingTaskOptions {
  label?: string;
  weight?: number;
  progress?: number | null;
}

export interface LoadingProgressSnapshot {
  active: boolean;
  completing: boolean;
  indeterminate: boolean;
  percent: number;
  activeCount: number;
  completedCount: number;
  totalCount: number;
  label: string;
}

interface ActiveLoadingTask {
  id: string;
  label: string;
  weight: number;
  progress: number | null;
  order: number;
}

const DEFAULT_COMPLETION_HOLD_MS = 260;

const IDLE_SNAPSHOT: LoadingProgressSnapshot = {
  active: false,
  completing: false,
  indeterminate: false,
  percent: 0,
  activeCount: 0,
  completedCount: 0,
  totalCount: 0,
  label: '',
};

const activeTasks = new Map<string, ActiveLoadingTask>();
const listeners = new Set<() => void>();

let completionHoldMs = DEFAULT_COMPLETION_HOLD_MS;
let completedWeight = 0;
let completedCount = 0;
let taskSeq = 0;
let completing = false;
let lastLabel = '';
let completionTimer: ReturnType<typeof setTimeout> | null = null;
let cachedSnapshot: LoadingProgressSnapshot = IDLE_SNAPSHOT;

function clampProgress(progress?: number | null): number | null {
  if (typeof progress !== 'number' || !Number.isFinite(progress)) return null;
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  return progress;
}

function normalizeWeight(weight?: number): number {
  if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) return 1;
  return weight;
}

function clearCompletionTimer(): void {
  if (completionTimer !== null) {
    clearTimeout(completionTimer);
    completionTimer = null;
  }
}

function computeNextSnapshot(): LoadingProgressSnapshot {
  if (activeTasks.size === 0) {
    if (completing && completedCount > 0) {
      return {
        active: true,
        completing: true,
        indeterminate: false,
        percent: 100,
        activeCount: 0,
        completedCount,
        totalCount: completedCount,
        label: lastLabel,
      };
    }
    return IDLE_SNAPSHOT;
  }

  let activeWeightSum = 0;
  let partialWeightSum = 0;
  let anyDeterminateTask = false;
  let newestTask: ActiveLoadingTask | null = null;

  for (const task of activeTasks.values()) {
    activeWeightSum += task.weight;
    if (task.progress !== null) {
      anyDeterminateTask = true;
      partialWeightSum += task.weight * task.progress;
    }
    if (!newestTask || task.order > newestTask.order) {
      newestTask = task;
    }
  }

  const label = (newestTask?.label || lastLabel || 'Loading').trim();
  const totalCount = completedCount + activeTasks.size;
  const totalWeight = completedWeight + activeWeightSum;
  const hasDeterminateSignal = completedWeight > 0 || anyDeterminateTask;

  if (!hasDeterminateSignal || totalWeight <= 0) {
    return {
      active: true,
      completing: false,
      indeterminate: true,
      percent: 0,
      activeCount: activeTasks.size,
      completedCount,
      totalCount,
      label,
    };
  }

  const ratio = (completedWeight + partialWeightSum) / totalWeight;
  const percent = Math.min(99, Math.max(1, Math.round(ratio * 100)));
  return {
    active: true,
    completing: false,
    indeterminate: false,
    percent,
    activeCount: activeTasks.size,
    completedCount,
    totalCount,
    label,
  };
}

function snapshotsEqual(a: LoadingProgressSnapshot, b: LoadingProgressSnapshot): boolean {
  return (
    a.active === b.active
    && a.completing === b.completing
    && a.indeterminate === b.indeterminate
    && a.percent === b.percent
    && a.activeCount === b.activeCount
    && a.completedCount === b.completedCount
    && a.totalCount === b.totalCount
    && a.label === b.label
  );
}

function publish(): void {
  const next = computeNextSnapshot();
  if (snapshotsEqual(cachedSnapshot, next)) return;
  cachedSnapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

export function startLoadingTask(id: string, options: LoadingTaskOptions = {}): () => void {
  if (!id) return () => {};

  clearCompletionTimer();
  if (activeTasks.size === 0 && completing) {
    completing = false;
    completedWeight = 0;
    completedCount = 0;
  } else if (activeTasks.size === 0 && !completing) {
    completedWeight = 0;
    completedCount = 0;
  }

  const existing = activeTasks.get(id);
  taskSeq += 1;
  const cleanLabel = (options.label ?? existing?.label ?? '').trim();
  if (cleanLabel) lastLabel = cleanLabel;

  const task: ActiveLoadingTask = {
    id,
    label: cleanLabel || 'Loading',
    weight: options.weight !== undefined ? normalizeWeight(options.weight) : (existing?.weight ?? 1),
    progress: options.progress !== undefined ? clampProgress(options.progress) : (existing?.progress ?? null),
    order: taskSeq,
  };
  activeTasks.set(id, task);

  publish();

  let done = false;
  return () => {
    if (done) return;
    done = true;
    // A superseded task must not clear a newer task that reused its ID.
    if (activeTasks.get(id) === task) finishLoadingTask(id);
  };
}

export function updateLoadingTask(id: string, progress: number | null, label?: string): void {
  const task = activeTasks.get(id);
  if (!task) return;
  task.progress = clampProgress(progress);
  if (typeof label === 'string' && label.trim()) {
    task.label = label.trim();
    lastLabel = task.label;
  }
  publish();
}

export function finishLoadingTask(id: string): void {
  const task = activeTasks.get(id);
  if (!task) return;

  activeTasks.delete(id);
  completedWeight += task.weight;
  completedCount += 1;
  if (task.label) lastLabel = task.label;

  if (activeTasks.size === 0) {
    completing = true;
    publish();
    clearCompletionTimer();
    if (completionHoldMs <= 0) {
      completing = false;
      completedWeight = 0;
      completedCount = 0;
      lastLabel = '';
      publish();
      return;
    }
    completionTimer = setTimeout(() => {
      completionTimer = null;
      if (activeTasks.size === 0) {
        completing = false;
        completedWeight = 0;
        completedCount = 0;
        lastLabel = '';
        publish();
      }
    }, completionHoldMs);
    return;
  }

  publish();
}

export async function trackLoadingPromise<T>(
  id: string,
  promise: Promise<T>,
  options: LoadingTaskOptions = {},
): Promise<T> {
  const finish = startLoadingTask(id, options);
  try {
    return await promise;
  } finally {
    finish();
  }
}

/** Only explicitly user-visible requests participate in the global loading bar. */
export function trackForegroundPromise<T>(id: string, promise: Promise<T>, label?: string): Promise<T> {
  return label ? trackLoadingPromise(id, promise, { label }) : promise;
}

export function getLoadingProgressSnapshot(): LoadingProgressSnapshot {
  return cachedSnapshot;
}

export function subscribeLoadingProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLoadingProgress(): LoadingProgressSnapshot {
  return useSyncExternalStore(
    subscribeLoadingProgress,
    getLoadingProgressSnapshot,
    getLoadingProgressSnapshot,
  );
}

export function useTrackLoadingTask(
  active: boolean,
  id: string,
  label: string,
  options: Omit<LoadingTaskOptions, 'label'> = {},
): void {
  const weight = options.weight;
  const progress = options.progress;
  useEffect(() => {
    if (!active || !id) return undefined;
    const finish = startLoadingTask(id, { weight });
    return () => {
      finish();
    };
  }, [active, id, weight]);
  useEffect(() => {
    if (active && id) updateLoadingTask(id, progress ?? null, label);
  }, [active, id, label, progress]);
}

export function setCompletionHoldMsForTests(ms: number): void {
  completionHoldMs = Math.max(0, Math.round(ms));
}

export function resetLoadingProgressForTests(): void {
  clearCompletionTimer();
  activeTasks.clear();
  completedWeight = 0;
  completedCount = 0;
  taskSeq = 0;
  completing = false;
  lastLabel = '';
  completionHoldMs = DEFAULT_COMPLETION_HOLD_MS;
  cachedSnapshot = IDLE_SNAPSHOT;
  for (const listener of listeners) {
    listener();
  }
}
