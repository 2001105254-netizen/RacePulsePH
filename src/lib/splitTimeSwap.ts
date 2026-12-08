import type { ChipRead, RunnerResult } from '../types';
import { buildChipReadId } from './chipReadId';

export const CONTROL_CHECKPOINT_IDS = new Set([
  '__dequeue__',
  '__restore__',
  '__dq__',
  '__reinstate__',
  '__penalty_gear__',
  '__penalty_gear_clear__',
]);

export function isControlCheckpointId(checkpointId: string): boolean {
  return CONTROL_CHECKPOINT_IDS.has(checkpointId);
}

export function normalizeBib(bibNumber: string): string {
  return (bibNumber || '').trim().toUpperCase();
}

function compareReadsRecency(a: ChipRead, b: ChipRead): number {
  const createdA = Date.parse(a.createdAt || '') || 0;
  const createdB = Date.parse(b.createdAt || '') || 0;
  if (createdA !== createdB) return createdB - createdA;
  const tsA = Date.parse(a.timestamp || '') || 0;
  const tsB = Date.parse(b.timestamp || '') || 0;
  return tsB - tsA;
}

export function resolveFinishReadForResult(
  result: RunnerResult,
  chipReads: ChipRead[],
  finishCheckpointId: string,
): ChipRead | undefined {
  const targetBib = normalizeBib(result.bibNumber);
  if (!targetBib || !finishCheckpointId) return undefined;

  const candidates = chipReads.filter(
    (read) =>
      read.checkpointId === finishCheckpointId &&
      normalizeBib(read.bibNumber) === targetBib,
  );
  if (candidates.length === 0) return undefined;

  if (result.finishReadAt) {
    const exact = candidates.find((read) => read.timestamp === result.finishReadAt);
    if (exact) return exact;
  }

  return [...candidates].sort(compareReadsRecency)[0];
}

export function findSwapCandidatesForRead(sourceRead: ChipRead, chipReads: ChipRead[]): ChipRead[] {
  if (!sourceRead || isControlCheckpointId(sourceRead.checkpointId)) return [];
  const sourceBib = normalizeBib(sourceRead.bibNumber);

  const bestByBib = new Map<string, ChipRead>();
  for (const read of chipReads) {
    if (read.raceId !== sourceRead.raceId) continue;
    if (read.checkpointId !== sourceRead.checkpointId) continue;
    if (isControlCheckpointId(read.checkpointId)) continue;
    const bibKey = normalizeBib(read.bibNumber);
    if (!bibKey || bibKey === sourceBib) continue;
    const prev = bestByBib.get(bibKey);
    if (!prev || compareReadsRecency(read, prev) < 0) {
      bestByBib.set(bibKey, read);
    }
  }

  return Array.from(bestByBib.values()).sort((a, b) => {
    const tsA = Date.parse(a.timestamp || '') || 0;
    const tsB = Date.parse(b.timestamp || '') || 0;
    if (tsA !== tsB) return tsA - tsB;
    return normalizeBib(a.bibNumber).localeCompare(normalizeBib(b.bibNumber));
  });
}

function buildSwappedReadRecord(params: {
  id: string;
  targetRead: ChipRead;
  timingSourceRead: ChipRead;
  chipId?: string;
  recordedBy: string;
  createdAt: string;
}): ChipRead {
  const { id, targetRead, timingSourceRead, chipId, recordedBy, createdAt } = params;
  return {
    id,
    raceId: targetRead.raceId,
    bibNumber: targetRead.bibNumber,
    ...(chipId ? { chipId } : {}),
    checkpointId: targetRead.checkpointId,
    timestamp: timingSourceRead.timestamp,
    source: timingSourceRead.source,
    ...(typeof timingSourceRead.antenna === 'number' ? { antenna: timingSourceRead.antenna } : {}),
    ...(typeof timingSourceRead.readerSequence === 'number'
      ? { readerSequence: timingSourceRead.readerSequence }
      : {}),
    ...(timingSourceRead.monotonicTicks ? { monotonicTicks: timingSourceRead.monotonicTicks } : {}),
    ...(timingSourceRead.monotonicFrequency
      ? { monotonicFrequency: timingSourceRead.monotonicFrequency }
      : {}),
    ...(timingSourceRead.clockSource ? { clockSource: timingSourceRead.clockSource } : {}),
    recordedBy,
    createdAt,
  };
}

export interface ChipReadSwapPlan {
  deleteIds: [string, string];
  nextReadA: ChipRead;
  nextReadB: ChipRead;
}

export function buildSwappedChipReads(params: {
  readA: ChipRead;
  readB: ChipRead;
  recordedBy: string;
  nowIso?: string;
  swapNonce?: string;
  runnerAChipId?: string;
  runnerBChipId?: string;
}): ChipReadSwapPlan {
  const { readA, readB, recordedBy, nowIso, swapNonce, runnerAChipId, runnerBChipId } = params;

  if (readA.raceId !== readB.raceId) {
    throw new Error('Cannot switch reads from different races.');
  }
  if (readA.checkpointId !== readB.checkpointId) {
    throw new Error('Both runners must be on the same checkpoint to switch times.');
  }
  if (isControlCheckpointId(readA.checkpointId) || isControlCheckpointId(readB.checkpointId)) {
    throw new Error('Control markers cannot be switched.');
  }
  if (readA.id === readB.id) {
    throw new Error('Select two different timing reads to switch times.');
  }
  if (normalizeBib(readA.bibNumber) === normalizeBib(readB.bibNumber)) {
    throw new Error('Select two different runners to switch times.');
  }

  const createdAt = nowIso || new Date().toISOString();
  const nonce = (swapNonce || `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).replace(
    /[^a-zA-Z0-9_-]/g,
    '',
  );

  const nextIdA = buildChipReadId({
    raceId: readA.raceId,
    bibNumber: readA.bibNumber,
    checkpointId: readA.checkpointId,
    uniqueSuffix: `swap_${nonce}_a`,
  });
  const nextIdB = buildChipReadId({
    raceId: readB.raceId,
    bibNumber: readB.bibNumber,
    checkpointId: readB.checkpointId,
    uniqueSuffix: `swap_${nonce}_b`,
  });

  const nextReadA = buildSwappedReadRecord({
    id: nextIdA,
    targetRead: readA,
    timingSourceRead: readB,
    chipId: runnerAChipId ?? readA.chipId,
    recordedBy,
    createdAt,
  });

  const nextReadB = buildSwappedReadRecord({
    id: nextIdB,
    targetRead: readB,
    timingSourceRead: readA,
    chipId: runnerBChipId ?? readB.chipId,
    recordedBy,
    createdAt,
  });

  return {
    deleteIds: [readA.id, readB.id],
    nextReadA,
    nextReadB,
  };
}

export function applyChipReadSwapToList(chipReads: ChipRead[], swap: ChipReadSwapPlan): ChipRead[] {
  const removed = new Set<string>(swap.deleteIds);
  return [...chipReads.filter((read) => !removed.has(read.id)), swap.nextReadA, swap.nextReadB];
}
