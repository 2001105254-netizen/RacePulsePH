import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as botProtection from '../src/lib/botProtection.ts';
import * as racesStore from '../src/lib/racesStore.ts';
import * as liveResultsStore from '../src/lib/liveResultsStore.ts';

test('getAppCheckHeaders resolves empty headers immediately when App Check is unconfigured', async () => {
  const t0 = performance.now();
  const headers = await botProtection.getAppCheckHeaders();
  const elapsed = performance.now() - t0;
  assert.deepEqual(headers, {});
  assert.ok(elapsed < 200, `Expected immediate resolution without timeout, took ${elapsed.toFixed(1)}ms`);

  const cooldownCheck = (botProtection as Record<string, unknown>).isAppCheckCooldownActive;
  const computeCooldown = (botProtection as Record<string, unknown>).computeAppCheckCooldownUntil;
  assert.equal(typeof cooldownCheck, 'function', 'Expected isAppCheckCooldownActive export');
  assert.equal(typeof computeCooldown, 'function', 'Expected computeAppCheckCooldownUntil export');

  const until = (computeCooldown as (nowMs: number) => number)(1_000_000);
  assert.equal((cooldownCheck as (untilMs: number, nowMs: number) => boolean)(until, 1_010_000), true);
  assert.equal((cooldownCheck as (untilMs: number, nowMs: number) => boolean)(until, until + 1), false);
});

test('racesStore and liveResultsStore expose warmers without requiring immediate callers', () => {
  assert.equal(typeof (racesStore as Record<string, unknown>).warmSharedRaces, 'function');
  assert.equal(typeof (liveResultsStore as Record<string, unknown>).warmSharedLiveResults, 'function');
});

test('userAccessStore isolates cached state by uid, delivers cached snapshots, and cleans up on clear', async () => {
  const mod = await import('../src/lib/userAccessStore.ts');
  assert.equal(typeof mod.createUserAccessStore, 'function');

  const unsubscribed: string[] = [];
  const callbacks = new Map<string, { onNext: (s: { exists: boolean; data: Record<string, unknown> }) => void; onError: (e: Error) => void }>();

  const store = mod.createUserAccessStore(
    (uid, onNext, onError) => {
      callbacks.set(uid, { onNext, onError });
      return () => {
        unsubscribed.push(uid);
      };
    },
    { idleTeardownMs: 20 },
  );

  store.warm('uid-1');
  assert.equal(callbacks.has('uid-1'), true, 'warm should start listener for uid-1');

  const seen1: Array<{ hasSnapshot: boolean; exists: boolean; revision?: number }> = [];
  const unsub1 = store.subscribe('uid-1', (snap) => {
    seen1.push({ hasSnapshot: snap.hasSnapshot, exists: snap.exists, revision: snap.data?.revision as number | undefined });
  });

  callbacks.get('uid-1')!.onNext({ exists: true, data: { status: 'active', revision: 7 } });
  assert.equal(seen1.at(-1)?.exists, true);
  assert.equal(seen1.at(-1)?.revision, 7);

  // Second subscriber gets synchronous cached delivery without a second Firestore listener
  let syncCount = 0;
  const unsub1b = store.subscribe('uid-1', (snap) => {
    if (snap.hasSnapshot && snap.data?.revision === 7) syncCount += 1;
  });
  assert.equal(syncCount, 1);

  // Switching to uid-2 immediately unsubscribes uid-1 and clears its state
  const seen2: Array<{ hasSnapshot: boolean; exists: boolean; revision?: number }> = [];
  const unsub2 = store.subscribe('uid-2', (snap) => {
    seen2.push({ hasSnapshot: snap.hasSnapshot, exists: snap.exists, revision: snap.data?.revision as number | undefined });
  });
  assert.deepEqual(unsubscribed, ['uid-1']);
  assert.equal(store.getState().hasSnapshot, false);
  assert.equal(seen2.length, 0);

  callbacks.get('uid-2')!.onNext({ exists: true, data: { status: 'active', revision: 2 } });
  assert.equal(seen2.at(-1)?.revision, 2);
  assert.equal(seen1.some((entry) => entry.revision === 2), false, 'uid-1 subscriber must never receive uid-2 access data');

  store.clear();
  assert.deepEqual(unsubscribed, ['uid-1', 'uid-2']);

  unsub1();
  unsub1b();
  unsub2();
  await new Promise((resolve) => setTimeout(resolve, 40));
});
