export interface ScopedSpoolEventLike {
  id: string;
  epc: string;
  raceId?: string;
  fromDeadLetter?: boolean;
}

export interface SpoolScopeFilterInput {
  raceId: string;
  allowedEpcs?: Iterable<string>;
  ackedEventIds?: Iterable<string>;
  recordedBridgeEventIds?: Iterable<string>;
  includeTransferred?: boolean;
}

export interface SpoolScopeFilterResult<T extends ScopedSpoolEventLike> {
  pendingSpoolEvents: T[];
  pendingDeadLetterEvents: T[];
  matchedTotalCount: number;
  transferredMatchedCount: number;
}

export function normalizeHexEpc(epc: string): string {
  return epc.trim().toUpperCase();
}

export function doesSpoolEventBelongToRace(
  ev: Pick<ScopedSpoolEventLike, 'epc' | 'raceId'>,
  raceId: string,
  allowedEpcSet?: ReadonlySet<string>,
): boolean {
  const cleanRaceId = raceId.trim();
  if (!cleanRaceId) return false;

  const evRaceId = typeof ev.raceId === 'string' ? ev.raceId.trim() : '';
  if (evRaceId) {
    return evRaceId === cleanRaceId;
  }

  // Legacy untagged spool lines lack raceId: scope strictly to registered
  // runner EPCs when provided so scans never bleed into unrelated races.
  if (allowedEpcSet === undefined) {
    return true;
  }
  if (allowedEpcSet.size === 0) {
    return false;
  }
  return allowedEpcSet.has(normalizeHexEpc(ev.epc));
}

export function filterScopedSpoolEvents<T extends ScopedSpoolEventLike>(
  spoolEvents: readonly T[],
  deadLetterEvents: readonly T[],
  input: SpoolScopeFilterInput,
): SpoolScopeFilterResult<T> {
  let allowedEpcSet: Set<string> | undefined;
  if (input.allowedEpcs !== undefined) {
    allowedEpcSet = new Set<string>();
    for (const raw of input.allowedEpcs) {
      const normalized = normalizeHexEpc(raw);
      if (normalized) allowedEpcSet.add(normalized);
    }
  }

  const transferredIds = new Set<string>();
  if (input.ackedEventIds) {
    for (const id of input.ackedEventIds) {
      if (id) transferredIds.add(id);
    }
  }
  if (input.recordedBridgeEventIds) {
    for (const id of input.recordedBridgeEventIds) {
      if (id) transferredIds.add(id);
    }
  }

  const pendingSpoolEvents: T[] = [];
  const pendingDeadLetterEvents: T[] = [];
  let matchedTotalCount = 0;
  let transferredMatchedCount = 0;

  const includeTransferred = input.includeTransferred === true;

  for (const ev of spoolEvents) {
    if (!doesSpoolEventBelongToRace(ev, input.raceId, allowedEpcSet)) continue;
    matchedTotalCount += 1;
    const isTransferred = transferredIds.has(ev.id);
    if (isTransferred) {
      transferredMatchedCount += 1;
      if (!includeTransferred) continue;
    }
    pendingSpoolEvents.push(ev);
  }

  for (const ev of deadLetterEvents) {
    if (!doesSpoolEventBelongToRace(ev, input.raceId, allowedEpcSet)) continue;
    matchedTotalCount += 1;
    const isTransferred = transferredIds.has(ev.id);
    if (isTransferred) {
      transferredMatchedCount += 1;
      if (!includeTransferred) continue;
    }
    pendingDeadLetterEvents.push(ev);
  }

  return {
    pendingSpoolEvents,
    pendingDeadLetterEvents,
    matchedTotalCount,
    transferredMatchedCount,
  };
}
