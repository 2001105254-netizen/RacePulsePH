import { deleteDoc, doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { Race, RunnerProfile } from '../types';
import {
  buildSeededTestRunnerProfile,
  formatTestRunnerBib,
  resolveSeededTestRunnerConfig,
  testRaceCounterId,
} from './raceModes';

export interface SeedTestRaceRunnerResult {
  created: boolean;
  runner: RunnerProfile;
}

/**
 * Idempotently seeds 1 Test Runner registration linked to the race creator/organizer's
 * account for a Test Race, advancing the matching bibCounter inside a single transaction.
 */
export async function seedTestRaceRunner({
  race,
  actorUid,
  actorDisplayName,
}: {
  race: Pick<Race, 'id' | 'distances' | 'entryCategories'>;
  actorUid: string;
  actorDisplayName?: string | null;
}): Promise<SeedTestRaceRunnerResult> {
  const { distanceLabel, km, entryCategory } = resolveSeededTestRunnerConfig(race);
  const regRef = doc(db, 'runners', `${actorUid}_${race.id}`);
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
      actorUid,
      actorDisplayName,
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
 * Removes the seeded Test Runner registration for the given actor and race.
 */
export async function removeTestRaceRunner(raceId: string, actorUid: string): Promise<void> {
  await deleteDoc(doc(db, 'runners', `${actorUid}_${raceId}`));
}
