import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  finishLoadingTask,
  getLoadingProgressSnapshot,
  resetLoadingProgressForTests,
  setCompletionHoldMsForTests,
  startLoadingTask,
  subscribeLoadingProgress,
  trackLoadingPromise,
  updateLoadingTask,
} from '../src/lib/loadingProgress.ts';

beforeEach(() => {
  resetLoadingProgressForTests();
  setCompletionHoldMsForTests(0);
});

afterEach(() => {
  resetLoadingProgressForTests();
});

test('starts idle, shows indeterminate pulse when no fraction is known, then completes accurately', () => {
  assert.deepEqual(getLoadingProgressSnapshot(), {
    active: false,
    completing: false,
    indeterminate: false,
    percent: 0,
    activeCount: 0,
    completedCount: 0,
    totalCount: 0,
    label: '',
  });

  const finish = startLoadingTask('task:auth', { label: 'Checking session' });
  const activeSnap = getLoadingProgressSnapshot();
  assert.equal(activeSnap.active, true);
  assert.equal(activeSnap.indeterminate, true);
  assert.equal(activeSnap.percent, 0);
  assert.equal(activeSnap.activeCount, 1);
  assert.equal(activeSnap.label, 'Checking session');

  finish();
  assert.equal(getLoadingProgressSnapshot().active, false);
});

test('computes accurate multi-task weighted percentage without synthetic timers', () => {
  const finishA = startLoadingTask('task:a', { label: 'Loading races', weight: 1 });
  const finishB = startLoadingTask('task:b', { label: 'Loading runners', weight: 1 });

  // Both tasks unknown progress -> indeterminate
  assert.equal(getLoadingProgressSnapshot().indeterminate, true);
  assert.equal(getLoadingProgressSnapshot().totalCount, 2);

  // One of two equal tasks finishes -> exact 50%
  finishA();
  let snap = getLoadingProgressSnapshot();
  assert.equal(snap.active, true);
  assert.equal(snap.indeterminate, false);
  assert.equal(snap.percent, 50);
  assert.equal(snap.completedCount, 1);
  assert.equal(snap.activeCount, 1);

  // Remaining task updates to 60% -> (1 + 0.6) / 2 = 80%
  updateLoadingTask('task:b', 0.6);
  snap = getLoadingProgressSnapshot();
  assert.equal(snap.indeterminate, false);
  assert.equal(snap.percent, 80);

  // Final task finishes -> settles idle cleanly
  finishB();
  assert.equal(getLoadingProgressSnapshot().active, false);
});

test('holds 100% briefly when completionHoldMs > 0 and clears back to idle', async () => {
  setCompletionHoldMsForTests(25);
  const events: Array<{ active: boolean; percent: number; completing: boolean }> = [];
  const unsub = subscribeLoadingProgress(() => {
    const s = getLoadingProgressSnapshot();
    events.push({ active: s.active, percent: s.percent, completing: s.completing });
  });

  try {
    const finish = startLoadingTask('task:single', { label: 'Transferring scans', progress: 0.35 });
    assert.equal(getLoadingProgressSnapshot().indeterminate, false);
    assert.equal(getLoadingProgressSnapshot().percent, 35);

    finish();
    const holdSnap = getLoadingProgressSnapshot();
    assert.equal(holdSnap.active, true);
    assert.equal(holdSnap.completing, true);
    assert.equal(holdSnap.percent, 100);

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(getLoadingProgressSnapshot().active, false);
    assert.equal(getLoadingProgressSnapshot().percent, 0);
    assert.ok(events.some((e) => e.completing && e.percent === 100));
  } finally {
    unsub();
  }
});

test('trackLoadingPromise always finishes active tasks even when promise rejects', async () => {
  await assert.rejects(
    trackLoadingPromise('task:fail', Promise.reject(new Error('network down')), {
      label: 'Syncing with server',
    }),
    /network down/,
  );
  assert.equal(getLoadingProgressSnapshot().active, false);
  assert.equal(getLoadingProgressSnapshot().activeCount, 0);

  // Calling finishLoadingTask for an unknown id is a safe no-op
  finishLoadingTask('does-not-exist');
  assert.equal(getLoadingProgressSnapshot().active, false);
});
