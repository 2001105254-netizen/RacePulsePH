import {
  collection,
  deleteDoc,
  doc,
  type DocumentReference,
  getDoc,
  getDocs,
  query,
  runTransaction,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { Race, RunnerProfile } from '../types';
import {
  buildSeededTestRunnerProfile,
  chunkTestRaceDeleteTargets,
  formatTestRunnerBib,
  isTestRace,
  resolveAssignedTestRunnerUid,
  resolveSeededTestRunnerConfig,
  testRaceCounterId,
} from './raceModes';

export interface SeedTestRaceRunnerResult {
  created: boolean;
  runner: RunnerProfile;
}

export interface SeedTestRaceRunnerParams {
  race: Pick<Race, 'id' | 'distances' | 'entryCategories'>;
  actorUid?: string;
  actorDisplayName?: string | null;
  targetUid?: string;
  targetDisplayName?: string | null;
}

/**
 * Idempotently seeds 1 Test Runner registration linked to the assigned test runner
 * account (or creator fallback) for a Test Run, advancing the matching bibCounter
 * inside a single transaction.
 */
export async function seedTestRaceRunner({
  race,
  actorUid,
  actorDisplayName,
  targetUid,
  targetDisplayName,
}: SeedTestRaceRunnerParams): Promise<SeedTestRaceRunnerResult> {
  const uid = (targetUid ?? actorUid ?? '').trim();
  if (!uid) {
    throw new Error('A target user ID is required to seed a Test Runner.');
  }
  const displayName = targetDisplayName ?? actorDisplayName;
  const { distanceLabel, km, entryCategory } = resolveSeededTestRunnerConfig(race);
  const regRef = doc(db, 'runners', `${uid}_${race.id}`);
  const counterRef = doc(db, 'bibCounters', testRaceCounterId(race.id, distanceLabel, entryCategory));

  return runTransaction(db, async (tx) => {
    const existingSnap = await tx.get(regRef);
    if (existingSnap.exists()) {
      return {
        created: false,
        runner: existingSnap.data() as RunnerProfile,
      };
    }

    const counterSnap = await tx.get(counterRef);
    const sequence = (Number(counterSnap.exists() ? counterSnap.data().count : 0) || 0) + 1;
    const bibNumber = formatTestRunnerBib(km, entryCategory, sequence);
    const runner = buildSeededTestRunnerProfile({
      race,
      actorUid: uid,
      actorDisplayName: displayName,
      bibNumber,
    });

    tx.set(counterRef, { count: sequence, raceId: race.id });
    tx.set(regRef, runner);

    return {
      created: true,
      runner,
    };
  });
}

/**
 * Removes an unused seeded Test Runner registration (no assigned chip or claimed kit)
 * for the given user and race, e.g. when reassigning testRunnerUid.
 */
export async function removeSeededTestRaceRunnerIfUnused(raceId: string, uid: string): Promise<boolean> {
  const cleanUid = uid.trim();
  if (!cleanUid) return false;
  const regRef = doc(db, 'runners', `${cleanUid}_${raceId}`);
  const snap = await getDoc(regRef);
  if (!snap.exists()) return false;
  const data = snap.data() as Partial<RunnerProfile>;
  if (data.isTestRunner !== true || data.chipId || data.kitClaimedAt) {
    return false;
  }
  await deleteDoc(regRef);
  return true;
}

/**
 * Removes the seeded Test Runner registration for the given actor and race.
 */
export async function removeTestRaceRunner(raceId: string, actorUid: string): Promise<void> {
  await deleteDoc(doc(db, 'runners', `${actorUid}_${raceId}`));
}

export interface DeleteTestRaceSummary {
  deletedRunners: number;
  deletedChipReads: number;
  deletedCoupons: number;
  deletedRouteBindings: number;
  deletedBibCounters: number;
  deletedTestRuns: number;
  deletedLiveResults: boolean;
}

async function commitBatchDeletes(refs: readonly DocumentReference[]): Promise<number> {
  if (refs.length === 0) return 0;
  let deleted = 0;
  for (const chunk of chunkTestRaceDeleteTargets(refs, 400)) {
    const batch = writeBatch(db);
    for (const ref of chunk) {
      batch.delete(ref);
    }
    await batch.commit();
    deleted += chunk.length;
  }
  return deleted;
}

async function deleteQueryRefs(
  fetchRefs: () => Promise<DocumentReference[]>,
  label: string,
): Promise<number> {
  try {
    const refs = await fetchRefs();
    return await commitBatchDeletes(refs);
  } catch (err) {
    console.warn(`Skipped optional Test Run cleanup for ${label}:`, err);
    return 0;
  }
}

/**
 * Permanently deletes a Test Run (`isTestRace === true`) and cleans up its
 * sandbox artifacts (test runners, test chip reads, coupons, route bindings,
 * bib counters, sandbox testRuns, and liveResults) while `races/{raceId}` still
 * exists so Firestore security rules can verify `isTestRace == true`, then
 * deletes `races/{raceId}` last.
 */
export async function deleteTestRace(
  race: Pick<Race, 'id' | 'isTestRace' | 'createdBy' | 'testRunnerUid'>,
): Promise<DeleteTestRaceSummary> {
  if (!isTestRace(race)) {
    throw new Error('Only Test Runs can be deleted with deleteTestRace.');
  }
  const raceId = race.id.trim();
  if (!raceId) {
    throw new Error('A valid Test Run ID is required.');
  }

  let deletedRunners = await deleteQueryRefs(async () => {
    const snap = await getDocs(query(collection(db, 'runners'), where('raceId', '==', raceId)));
    return snap.docs.map((d) => d.ref);
  }, 'runners');

  // If roster.view is denied, still attempt direct deletion of the assigned test runner doc.
  if (deletedRunners === 0) {
    const assignedUid = resolveAssignedTestRunnerUid(race);
    if (assignedUid) {
      try {
        await deleteDoc(doc(db, 'runners', `${assignedUid}_${raceId}`));
        deletedRunners = 1;
      } catch {
        // Already absent or not permitted
      }
    }
  }

  const deletedChipReads = await deleteQueryRefs(async () => {
    const snap = await getDocs(query(collection(db, 'chipReads'), where('raceId', '==', raceId)));
    return snap.docs.map((d) => d.ref);
  }, 'chipReads');

  const deletedCoupons = await deleteQueryRefs(async () => {
    const snap = await getDocs(collection(db, 'races', raceId, 'coupons'));
    return snap.docs.map((d) => d.ref);
  }, 'coupons');

  const deletedRouteBindings = await deleteQueryRefs(async () => {
    const snap = await getDocs(collection(db, 'races', raceId, 'routeBindings'));
    return snap.docs.map((d) => d.ref);
  }, 'routeBindings');

  const deletedBibCounters = await deleteQueryRefs(async () => {
    const snap = await getDocs(query(collection(db, 'bibCounters'), where('raceId', '==', raceId)));
    return snap.docs.map((d) => d.ref);
  }, 'bibCounters');

  const deletedTestRuns = await deleteQueryRefs(async () => {
    const snap = await getDocs(query(collection(db, 'testRuns'), where('raceId', '==', raceId)));
    return snap.docs.map((d) => d.ref);
  }, 'testRuns');

  let deletedLiveResults = false;
  try {
    const liveRef = doc(db, 'liveResults', raceId);
    const liveSnap = await getDoc(liveRef);
    if (liveSnap.exists()) {
      await deleteDoc(liveRef);
      deletedLiveResults = true;
    }
  } catch (err) {
    console.warn('Skipped optional Test Run cleanup for liveResults:', err);
  }

  // Delete the parent Test Run document last so rules can inspect `isTestRace == true` during child cleanup.
  await deleteDoc(doc(db, 'races', raceId));

  return {
    deletedRunners,
    deletedChipReads,
    deletedCoupons,
    deletedRouteBindings,
    deletedBibCounters,
    deletedTestRuns,
    deletedLiveResults,
  };
}
