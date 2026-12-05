export interface StreamedRfidEvent {
  bridgeEventId?: string;
  serverSeq?: number;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;
  raceId?: string;
  id: string;
  epc: string;
  antenna: number;
  timestamp: string;
  receivedAt: string;
  receivedAtMs?: number;
}

export interface SseFrameParser {
  push: (chunk: string) => void;
  flush: () => void;
}

/**
 * Incremental Server-Sent Events parser safe for arbitrary TCP/ReadableStream chunk boundaries.
 */
export function createSseFrameParser(
  onEvent: (eventName: string, data: string) => void,
): SseFrameParser {
  let buffer = '';
  let currentEvent = 'message';
  let dataLines: string[] = [];

  const dispatchFrame = () => {
    if (dataLines.length > 0) {
      const payload = dataLines.join('\n');
      const eventName = currentEvent || 'message';
      currentEvent = 'message';
      dataLines = [];
      onEvent(eventName, payload);
    } else {
      currentEvent = 'message';
    }
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      dispatchFrame();
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') {
      currentEvent = value || 'message';
    } else if (field === 'data') {
      dataLines.push(value);
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
        newlineIdx = buffer.indexOf('\n');
      }
    },
    flush() {
      if (buffer.length > 0) {
        processLine(buffer);
        buffer = '';
      }
      dispatchFrame();
    },
  };
}

export interface ConsumeRfidStreamOptions {
  url: string;
  fetcher: (input: string, init?: RequestInit) => Promise<Response>;
  signal: AbortSignal;
  onReady?: (latestSeq?: number) => void;
  onEvents: (events: StreamedRfidEvent[], latestSeq?: number) => Promise<void> | void;
}

export interface ConsumeRfidStreamResult {
  ok: boolean;
  status: number;
  retryAfterHeader: string | null;
}

/**
 * Consumes `/api/rfid-events/stream` over authenticated `fetch()` rather than
 * browser `EventSource`, allowing `Authorization` and `X-RacePulse-Lan-Lease` headers.
 */
export async function consumeAuthenticatedRfidStream({
  url,
  fetcher,
  signal,
  onReady,
  onEvents,
}: ConsumeRfidStreamOptions): Promise<ConsumeRfidStreamResult> {
  const response = await fetcher(url, {
    headers: { Accept: 'text/event-stream' },
    cache: 'no-store',
    signal,
  });
  const contentType = response.headers.get('content-type') || '';
  if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
    return {
      ok: false,
      status: response.status,
      retryAfterHeader: response.headers.get('retry-after'),
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let processingChain: Promise<void> = Promise.resolve();

  const parser = createSseFrameParser((eventName, data) => {
    let parsed: { events?: StreamedRfidEvent[]; latestSeq?: number } | null = null;
    try {
      parsed = JSON.parse(data) as { events?: StreamedRfidEvent[]; latestSeq?: number };
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    if (eventName === 'ready') {
      onReady?.(typeof parsed.latestSeq === 'number' ? parsed.latestSeq : undefined);
      return;
    }
    if (eventName === 'rfid' && Array.isArray(parsed.events) && parsed.events.length > 0) {
      const batch = parsed.events;
      const latestSeq = typeof parsed.latestSeq === 'number' ? parsed.latestSeq : undefined;
      processingChain = processingChain
        .then(() => Promise.resolve(onEvents(batch, latestSeq)))
        .catch((err) => {
          console.warn('[rfidStream] batch callback failed:', err);
        });
    }
  });

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        parser.push(decoder.decode(value, { stream: true }));
      }
    }
    parser.push(decoder.decode());
    parser.flush();
    await processingChain;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream already closed or aborted.
    }
  }

  return {
    ok: true,
    status: response.status,
    retryAfterHeader: null,
  };
}
