import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSseFrameParser, consumeAuthenticatedRfidStream } from '../src/lib/rfidStream';

test('createSseFrameParser parses split chunks, CRLF/LF lines, and ignores keepalive comments', () => {
  const received: Array<{ eventName: string; data: string }> = [];
  const parser = createSseFrameParser((eventName, data) => {
    received.push({ eventName, data });
  });

  parser.push(': keepalive\r\n\r\n');
  parser.push('event: ready\n');
  parser.push('data: {"latestSeq":12}\n\n');
  parser.push('event: rfid\r\ndata: {"events":[{"id":"ev1","epc":"AA11",');
  parser.push('"antenna":1,"timestamp":"2026-10-28T00:00:00Z","receivedAt":"2026-10-28T00:00:00Z"}],"latestSeq":13}\r\n\r\n');
  parser.flush();

  assert.equal(received.length, 2);
  assert.equal(received[0].eventName, 'ready');
  assert.deepEqual(JSON.parse(received[0].data), { latestSeq: 12 });
  assert.equal(received[1].eventName, 'rfid');
  assert.equal(JSON.parse(received[1].data).events[0].id, 'ev1');
});

test('consumeAuthenticatedRfidStream handles 401/non-SSE failures cleanly and delivers parsed rfid batches', async () => {
  const unauthOutcome = await consumeAuthenticatedRfidStream({
    url: 'http://localhost:3000/api/rfid-events/stream?raceId=r1',
    fetcher: async () => new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    }),
    signal: new AbortController().signal,
    onEvents: async () => {},
  });
  assert.equal(unauthOutcome.ok, false);
  assert.equal(unauthOutcome.status, 401);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: ready\ndata: {"latestSeq":5}\n\n'));
      controller.enqueue(encoder.encode('event: rfid\ndata: {"events":[{"id":"e2","epc":"DEADBEEF","antenna":3,"timestamp":"2026-10-28T00:00:01Z","receivedAt":"2026-10-28T00:00:01Z","serverSeq":6}],"latestSeq":6}\n\n'));
      controller.close();
    },
  });

  let readySeq: number | undefined;
  const batches: Array<{ count: number; seq?: number }> = [];
  const okOutcome = await consumeAuthenticatedRfidStream({
    url: 'http://localhost:3000/api/rfid-events/stream?raceId=r1',
    fetcher: async () => new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    }),
    signal: new AbortController().signal,
    onReady: (seq) => { readySeq = seq; },
    onEvents: async (events, latestSeq) => {
      batches.push({ count: events.length, seq: latestSeq });
    },
  });

  assert.equal(okOutcome.ok, true);
  assert.equal(readySeq, 5);
  assert.deepEqual(batches, [{ count: 1, seq: 6 }]);
});

test('consumeAuthenticatedRfidStream isolates transient onEvents errors so later batches still process', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: rfid\ndata: {"events":[{"id":"e1","epc":"AA11","antenna":1,"timestamp":"2026-10-28T00:00:01Z","receivedAt":"2026-10-28T00:00:01Z","serverSeq":1}],"latestSeq":1}\n\n'));
      controller.enqueue(encoder.encode('event: rfid\ndata: {"events":[{"id":"e2","epc":"BB22","antenna":2,"timestamp":"2026-10-28T00:00:02Z","receivedAt":"2026-10-28T00:00:02Z","serverSeq":2}],"latestSeq":2}\n\n'));
      controller.close();
    },
  });

  const deliveredIds: string[] = [];
  let callCount = 0;
  const outcome = await consumeAuthenticatedRfidStream({
    url: 'http://localhost:3000/api/rfid-events/stream?raceId=r1',
    fetcher: async () => new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    }),
    signal: new AbortController().signal,
    onEvents: async (events) => {
      callCount += 1;
      if (callCount === 1) {
        throw new Error('transient batch failure');
      }
      for (const ev of events) deliveredIds.push(ev.id);
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(callCount, 2);
  assert.deepEqual(deliveredIds, ['e2']);
});
