import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRaceDataStore, type RaceDataSnapshot } from '../src/lib/raceDataStore';
import { getLoadingProgressSnapshot, resetLoadingProgressForTests, setCompletionHoldMsForTests } from '../src/lib/loadingProgress';

test('background warmup and live refresh do not restart the global loading indicator', async () => {
  resetLoadingProgressForTests();
  setCompletionHoldMsForTests(0);
  let emit: (items: string[]) => void = () => {};
  const store = createRaceDataStore<string>((_, next) => {
    emit = next;
    return () => {};
  }, { idleTeardownMs: 10, storeName: 'loading-regression' });
  try {
    store.warm('race-1');
    assert.equal(getLoadingProgressSnapshot().active, false);
    const unsubscribe = store.subscribe('race-1', () => {});
    assert.equal(getLoadingProgressSnapshot().active, true);
    emit(['runner-1']);
    assert.equal(getLoadingProgressSnapshot().active, false);
    emit(['runner-1', 'runner-2']);
    assert.equal(getLoadingProgressSnapshot().active, false);
    unsubscribe();
    await new Promise(resolve => setTimeout(resolve, 25));
    store.warm('race-1');
    assert.equal(getLoadingProgressSnapshot().active, false);
    const unsubscribeCold = store.subscribe('race-2', () => {});
    assert.equal(getLoadingProgressSnapshot().active, true);
    unsubscribeCold();
    assert.equal(getLoadingProgressSnapshot().active, false);
  } finally { store.clear(); resetLoadingProgressForTests(); }
});

test('createRaceDataStore shares single listener, serves cached frames synchronously, and tears down cleanly after idle', async () => {
  const unsubscribed: string[] = [];
  const emitters = new Map<
    string,
    {
      emit: (items: string[]) => void;
      fail: (err: Error) => void;
    }
  >();
  let subscriptionCount = 0;

  const store = createRaceDataStore<string>(
    (raceId, onNext, onError) => {
      subscriptionCount += 1;
      emitters.set(raceId, { emit: onNext, fail: onError });
      return () => {
        unsubscribed.push(raceId);
      };
    },
    { idleTeardownMs: 25, maxCachedRaces: 2 },
  );

  // Initial synchronous snapshot before subscription
  const cold = store.getSnapshot('race-1');
  assert.deepEqual(cold, { items: [], loaded: false, error: null });

  const seenA: RaceDataSnapshot<string>[] = [];
  const unsubA = store.subscribe('race-1', (snap) => seenA.push(snap));
  assert.equal(subscriptionCount, 1);

  emitters.get('race-1')!.emit(['r1', 'r2']);
  assert.deepEqual(store.getSnapshot('race-1'), { items: ['r1', 'r2'], loaded: true, error: null });
  assert.deepEqual(seenA.at(-1), { items: ['r1', 'r2'], loaded: true, error: null });

  // Unmount subscriber A (tab navigation away) -> listener stays warm during idle window
  unsubA();
  assert.deepEqual(unsubscribed, []);

  // Re-mount subscriber B within idle window -> synchronous delivery, 0 new subscriptions
  const seenB: RaceDataSnapshot<string>[] = [];
  const unsubB = store.subscribe('race-1', (snap) => seenB.push(snap));
  assert.equal(subscriptionCount, 1);
  assert.equal(seenB.length, 1);
  assert.deepEqual(seenB[0], { items: ['r1', 'r2'], loaded: true, error: null });

  // Wait past idleTeardownMs while B is active -> must NOT tear down while subscribed
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(unsubscribed, []);

  // Now release B and wait past idleTeardownMs -> tears down
  unsubB();
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.deepEqual(unsubscribed, ['race-1']);

  store.clear();
});

test('createRaceDataStore evicts least-recently-used idle races past maxCachedRaces without evicting active races, and clears on sign-out', async () => {
  const unsubscribed: string[] = [];
  const emitters = new Map<string, (items: number[]) => void>();

  const store = createRaceDataStore<number>(
    (raceId, onNext) => {
      emitters.set(raceId, onNext);
      return () => {
        unsubscribed.push(raceId);
      };
    },
    { idleTeardownMs: 500, maxCachedRaces: 2 },
  );

  // Keep race-active subscribed; populate idle r-idle-1 and r-idle-2
  const unsubActive = store.subscribe('race-active', () => {});
  emitters.get('race-active')!([1]);

  const unsubIdle1 = store.subscribe('r-idle-1', () => {});
  emitters.get('r-idle-1')!([10]);
  unsubIdle1();

  // Adding a 3rd race evicts oldest idle ('r-idle-1'), keeping 'race-active' and 'r-idle-2'
  const unsubIdle2 = store.subscribe('r-idle-2', () => {});
  emitters.get('r-idle-2')!([20]);
  unsubIdle2();

  assert.equal(store.getSnapshot('race-active').loaded, true);
  assert.equal(store.getSnapshot('r-idle-2').loaded, true);
  assert.equal(store.getSnapshot('r-idle-1').loaded, false);
  assert.ok(unsubscribed.includes('r-idle-1'));
  assert.equal(unsubscribed.includes('race-active'), false);

  // Clear wipes active + cached state cleanly (account sign-out)
  store.clear();
  assert.deepEqual(store.getSnapshot('race-active'), { items: [], loaded: false, error: null });
  assert.deepEqual(store.getSnapshot('r-idle-2'), { items: [], loaded: false, error: null });
  assert.ok(unsubscribed.includes('race-active'));
  unsubActive();
});
