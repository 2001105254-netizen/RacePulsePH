import test from 'node:test';
import assert from 'node:assert/strict';
import { SplitDeque, createSplitDequeProcessor } from '../src/lib/splitDeque';

test('SplitDeque supports pushBack, pushFront, shiftFront, popBack, and bounded drainFront in strict order', () => {
  const dq = new SplitDeque<string>(5);
  assert.equal(dq.isEmpty, true);
  assert.equal(dq.size, 0);

  dq.pushBack('B1');
  dq.pushBack('B2');
  dq.pushBack('B3');
  dq.pushFront('P0');
  assert.equal(dq.size, 4);
  assert.equal(dq.peekFront(), 'P0');
  assert.equal(dq.peekBack(), 'B3');

  assert.equal(dq.shiftFront(), 'P0');
  assert.equal(dq.popBack(), 'B3');
  assert.deepEqual(dq.toArray(), ['B1', 'B2']);

  dq.pushBack('B4');
  dq.pushBack('B5');
  dq.pushBack('B6');
  // At capacity 5, pushing a 6th item drops the oldest entry and increments droppedCount
  dq.pushBack('B7');
  assert.equal(dq.size, 5);
  assert.equal(dq.droppedCount, 1);
  assert.deepEqual(dq.drainFront(3), ['B2', 'B4', 'B5']);
  assert.deepEqual(dq.drainFront(10), ['B6', 'B7']);
  assert.equal(dq.isEmpty, true);
  assert.equal(dq.totalProcessed, 7);
});

test('createSplitDequeProcessor buffers rapid bursts sequentially with zero dropped scans and priority front support', async () => {
  const seenOrder: string[] = [];
  const batchSizes: number[] = [];
  let inFlight = 0;
  let maxConcurrent = 0;

  const processor = createSplitDequeProcessor<string>({
    maxBatchSize: 25,
    onBatch: async (batch) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      batchSizes.push(batch.length);
      // Simulate async commit delay while more bursts keep arriving
      await new Promise((resolve) => setTimeout(resolve, 4));
      for (const item of batch) seenOrder.push(item);
      inFlight -= 1;
    },
  });

  // Push 60 items synchronously
  const wave1 = Array.from({ length: 60 }, (_, idx) => `W1-${idx + 1}`);
  processor.enqueueMany(wave1);

  // Immediately push a priority front item and another burst while first batch is draining
  await new Promise((resolve) => setTimeout(resolve, 1));
  processor.enqueuePriority('URGENT-0');
  processor.enqueueMany(Array.from({ length: 40 }, (_, idx) => `W2-${idx + 1}`));

  await processor.whenIdle();

  assert.equal(maxConcurrent, 1, 'Drain batches must execute strictly sequentially without overlap');
  assert.equal(seenOrder.length, 101, 'Zero scans may be dropped');
  assert.ok(batchSizes.every((size) => size <= 25), 'Every drained batch respects maxBatchSize');
  // First 25 came from wave1, then URGENT-0 jumped to the front of the remaining queue
  assert.equal(seenOrder[0], 'W1-1');
  assert.equal(seenOrder[24], 'W1-25');
  assert.equal(seenOrder[25], 'URGENT-0');
  assert.equal(seenOrder[100], 'W2-40');

  const snapshot = processor.getSnapshot();
  assert.equal(snapshot.queued, 0);
  assert.equal(snapshot.processing, false);
  assert.equal(snapshot.processedTotal, 101);
  assert.equal(snapshot.dropped, 0);
  processor.dispose();
});
