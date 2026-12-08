/**
 * Bounded O(1) double-ended queue (Deque) for buffering incoming timing splits
 * (keyboard-wedge, camera QR, and RFID bridge bursts) so reads drain strictly
 * in arrival order without dropping bursts or blocking input fields.
 */
export class SplitDeque<T> {
  private buffer: Array<T | undefined>;
  private head = 0;
  private tail = 0;
  private count = 0;
  private readonly maxSize: number;
  private enqueuedCount = 0;
  private processedCount = 0;
  private overflowCount = 0;

  constructor(maxSize = 4096) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
    const initialCapacity = Math.min(64, this.maxSize);
    this.buffer = new Array<T | undefined>(initialCapacity);
  }

  get size(): number {
    return this.count;
  }

  get isEmpty(): boolean {
    return this.count === 0;
  }

  get totalEnqueued(): number {
    return this.enqueuedCount;
  }

  get totalProcessed(): number {
    return this.processedCount;
  }

  get droppedCount(): number {
    return this.overflowCount;
  }

  private growIfNeeded(): void {
    if (this.count < this.buffer.length) return;
    const nextCap = Math.min(this.maxSize, Math.max(this.buffer.length * 2, 16));
    if (nextCap <= this.buffer.length) return;
    const next = new Array<T | undefined>(nextCap);
    for (let i = 0; i < this.count; i += 1) {
      next[i] = this.buffer[(this.head + i) % this.buffer.length];
    }
    this.buffer = next;
    this.head = 0;
    this.tail = this.count;
  }

  pushBack(item: T): boolean {
    if (this.count >= this.maxSize) {
      // Evict oldest entry at front to keep memory bounded under runaway bursts.
      this.buffer[this.head] = undefined;
      this.head = (this.head + 1) % this.buffer.length;
      this.count -= 1;
      this.overflowCount += 1;
    } else {
      this.growIfNeeded();
    }
    this.buffer[this.tail] = item;
    this.tail = (this.tail + 1) % this.buffer.length;
    this.count += 1;
    this.enqueuedCount += 1;
    return true;
  }

  pushFront(item: T): boolean {
    if (this.count >= this.maxSize) {
      // Evict oldest back entry when a priority item is pushed to front at cap.
      this.tail = (this.tail - 1 + this.buffer.length) % this.buffer.length;
      this.buffer[this.tail] = undefined;
      this.count -= 1;
      this.overflowCount += 1;
    } else {
      this.growIfNeeded();
    }
    this.head = (this.head - 1 + this.buffer.length) % this.buffer.length;
    this.buffer[this.head] = item;
    this.count += 1;
    this.enqueuedCount += 1;
    return true;
  }

  shiftFront(): T | undefined {
    if (this.count === 0) return undefined;
    const item = this.buffer[this.head];
    this.buffer[this.head] = undefined;
    this.head = (this.head + 1) % this.buffer.length;
    this.count -= 1;
    this.processedCount += 1;
    if (this.count === 0) {
      this.head = 0;
      this.tail = 0;
    }
    return item;
  }

  popBack(): T | undefined {
    if (this.count === 0) return undefined;
    this.tail = (this.tail - 1 + this.buffer.length) % this.buffer.length;
    const item = this.buffer[this.tail];
    this.buffer[this.tail] = undefined;
    this.count -= 1;
    this.processedCount += 1;
    if (this.count === 0) {
      this.head = 0;
      this.tail = 0;
    }
    return item;
  }

  peekFront(): T | undefined {
    return this.count === 0 ? undefined : this.buffer[this.head];
  }

  peekBack(): T | undefined {
    if (this.count === 0) return undefined;
    return this.buffer[(this.tail - 1 + this.buffer.length) % this.buffer.length];
  }

  drainFront(limit = this.count): T[] {
    const take = Math.min(this.count, Math.max(0, Math.floor(limit)));
    if (take === 0) return [];
    const out = new Array<T>(take);
    for (let i = 0; i < take; i += 1) {
      out[i] = this.shiftFront() as T;
    }
    return out;
  }

  toArray(): T[] {
    const out = new Array<T>(this.count);
    for (let i = 0; i < this.count; i += 1) {
      out[i] = this.buffer[(this.head + i) % this.buffer.length] as T;
    }
    return out;
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.tail = 0;
    this.count = 0;
  }
}

export interface SplitDequeSnapshot {
  queued: number;
  processing: boolean;
  processedTotal: number;
  lastBatchSize: number;
  dropped: number;
}

export interface SplitDequeProcessorOptions<T> {
  maxQueueSize?: number;
  maxBatchSize?: number;
  onBatch: (batch: T[]) => Promise<void> | void;
  onSnapshot?: (snapshot: SplitDequeSnapshot) => void;
  onError?: (err: unknown, failedBatch: T[]) => void;
}

export interface SplitDequeProcessor<T> {
  enqueue: (item: T) => void;
  enqueueMany: (items: readonly T[]) => void;
  enqueuePriority: (item: T) => void;
  requeueFront: (items: readonly T[]) => void;
  clear: () => void;
  whenIdle: () => Promise<void>;
  getSnapshot: () => SplitDequeSnapshot;
  dispose: () => void;
}

export function createSplitDequeProcessor<T>(
  options: SplitDequeProcessorOptions<T>,
): SplitDequeProcessor<T> {
  const deque = new SplitDeque<T>(options.maxQueueSize ?? 4096);
  const maxBatchSize = Math.max(1, Math.floor(options.maxBatchSize ?? 64));
  let processing = false;
  let scheduled = false;
  let disposed = false;
  let lastBatchSize = 0;
  let processedTotal = 0;
  const idleWaiters: Array<() => void> = [];

  const getSnapshot = (): SplitDequeSnapshot => ({
    queued: deque.size,
    processing,
    processedTotal,
    lastBatchSize,
    dropped: deque.droppedCount,
  });

  const emitSnapshot = () => {
    options.onSnapshot?.(getSnapshot());
  };

  const resolveIdleIfReady = () => {
    if (!processing && !scheduled && deque.isEmpty) {
      while (idleWaiters.length > 0) {
        idleWaiters.shift()?.();
      }
    }
  };

  const scheduleDrain = () => {
    if (disposed || processing || scheduled || deque.isEmpty) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void drainLoop();
    });
  };

  const drainLoop = async () => {
    if (disposed || processing) return;
    processing = true;
    emitSnapshot();
    try {
      while (!disposed && !deque.isEmpty) {
        const batch = deque.drainFront(maxBatchSize);
        if (batch.length === 0) break;
        lastBatchSize = batch.length;
        try {
          await options.onBatch(batch);
          processedTotal += batch.length;
        } catch (err) {
          options.onError?.(err, batch);
        }
        emitSnapshot();
        // Yield cleanly between chunks so UI painting and keyboard input never starve.
        if (!disposed && !deque.isEmpty) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    } finally {
      processing = false;
      emitSnapshot();
      if (!disposed && !deque.isEmpty) {
        scheduleDrain();
      } else {
        resolveIdleIfReady();
      }
    }
  };

  return {
    enqueue(item: T) {
      if (disposed) return;
      deque.pushBack(item);
      emitSnapshot();
      scheduleDrain();
    },
    enqueueMany(items: readonly T[]) {
      if (disposed || items.length === 0) return;
      for (const item of items) deque.pushBack(item);
      emitSnapshot();
      scheduleDrain();
    },
    enqueuePriority(item: T) {
      if (disposed) return;
      deque.pushFront(item);
      emitSnapshot();
      scheduleDrain();
    },
    requeueFront(items: readonly T[]) {
      if (disposed || items.length === 0) return;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        deque.pushFront(items[i]);
      }
      emitSnapshot();
      scheduleDrain();
    },
    clear() {
      deque.clear();
      emitSnapshot();
      resolveIdleIfReady();
    },
    whenIdle() {
      if (!processing && !scheduled && deque.isEmpty) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
      });
    },
    getSnapshot,
    dispose() {
      disposed = true;
      deque.clear();
      resolveIdleIfReady();
    },
  };
}
