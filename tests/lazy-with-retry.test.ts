import assert from 'node:assert/strict';
import test from 'node:test';
import { createRetryableLoader } from '../src/lib/lazyWithRetry.ts';

test('createRetryableLoader retries once on transient import failure and caches success', async () => {
  let attempts = 0;
  const loader = createRetryableLoader(
    async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('ChunkLoadError: transient failure');
      }
      return { default: 'RecoveredComponent' };
    },
    { retries: 1, retryDelayMs: 5 },
  );

  const first = await loader();
  assert.deepEqual(first, { default: 'RecoveredComponent' });
  assert.equal(attempts, 2);

  // Subsequent call returns cached module without calling factory again.
  const second = await loader();
  assert.deepEqual(second, { default: 'RecoveredComponent' });
  assert.equal(attempts, 2);
});

test('createRetryableLoader clears rejected state so a later ErrorBoundary retry can recover', async () => {
  let attempts = 0;
  const loader = createRetryableLoader(
    async () => {
      attempts += 1;
      if (attempts <= 2) {
        throw new Error(`Offline attempt ${attempts}`);
      }
      return { default: 'OnlineComponent' };
    },
    { retries: 1, retryDelayMs: 5 },
  );

  await assert.rejects(() => loader(), /Offline attempt 2/);
  assert.equal(attempts, 2);

  // Next invocation after network recovers must actually re-run the loader.
  const recovered = await loader();
  assert.deepEqual(recovered, { default: 'OnlineComponent' });
  assert.equal(attempts, 3);
});

test('createRetryableLoader deduplicates concurrent in-flight imports', async () => {
  let attempts = 0;
  const loader = createRetryableLoader(
    async () => {
      attempts += 1;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return { default: 'SharedModule' };
    },
    { retries: 1, retryDelayMs: 5 },
  );

  const [a, b, c] = await Promise.all([loader(), loader(), loader()]);
  assert.equal(attempts, 1);
  assert.strictEqual(a, b);
  assert.strictEqual(b, c);
});
