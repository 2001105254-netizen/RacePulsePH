import {
  buildLivePositionBatch,
  LIVE_POSITION_INTERVAL_MS,
} from './livePositionSync';
import type { ActiveRunSession } from './types';

export interface HybridLiveTransportState {
  sessionId: string;
  cloudAcknowledgedAtMs: number;
  lanAcknowledgedAtMs: number;
  cloudRetryAtMs: number;
  lanRetryAtMs: number;
  sending: boolean;
}

export interface LivePositionUploadResponse {
  recorded?: boolean;
  acceptedFixAt?: string;
}

export interface HybridDispatchResult {
  mode: 'cloud' | 'lan-relay' | 'buffering' | 'idle';
  acknowledgedAtMs: number;
  retryAfterMs?: number;
}

export function createHybridTransportState(sessionId: string): HybridLiveTransportState {
  return {
    sessionId,
    cloudAcknowledgedAtMs: 0,
    lanAcknowledgedAtMs: 0,
    cloudRetryAtMs: 0,
    lanRetryAtMs: 0,
    sending: false,
  };
}

function extractRetryAfterMs(error: unknown): number {
  if (error && typeof error === 'object' && 'retryAfter' in error) {
    const sec = Number((error as { retryAfter?: unknown }).retryAfter);
    if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  }
  return 0;
}

/**
 * Coordinates live GPS position & DTN backfill delivery across Cloud API and an
 * optional on-site local Wi-Fi / LAN relay (`server.ts` `/api/live-positions`).
 *
 * Cloud and LAN maintain independent acknowledgment watermarks so an offline
 * venue LAN delivery NEVER suppresses the later Cloud backfill when internet returns.
 */
export async function dispatchLivePositionHybrid(options: {
  session: ActiveRunSession;
  state: HybridLiveTransportState;
  nowMs: number;
  online: boolean;
  sendCloud: (payload: Record<string, unknown>) => Promise<LivePositionUploadResponse>;
  sendLan?: ((payload: Record<string, unknown>) => Promise<LivePositionUploadResponse>) | null;
}): Promise<HybridDispatchResult> {
  const { session, state, nowMs, online, sendCloud, sendLan } = options;

  if (session.status !== 'recording' || !session.shareLiveRace || !session.raceArmed) {
    return { mode: 'idle', acknowledgedAtMs: Math.max(state.cloudAcknowledgedAtMs, state.lanAcknowledgedAtMs) };
  }
  if (state.sending) {
    return { mode: 'idle', acknowledgedAtMs: Math.max(state.cloudAcknowledgedAtMs, state.lanAcknowledgedAtMs) };
  }

  const cloudBatch = buildLivePositionBatch(session, state.cloudAcknowledgedAtMs, nowMs);
  const lanBatch = sendLan ? buildLivePositionBatch(session, state.lanAcknowledgedAtMs, nowMs) : null;

  if (!cloudBatch && !lanBatch) {
    return {
      mode: 'idle',
      acknowledgedAtMs: Math.max(state.cloudAcknowledgedAtMs, state.lanAcknowledgedAtMs),
    };
  }

  state.sending = true;
  try {
    // 1. Prefer Cloud API whenever browser reports online and cloud backoff has elapsed
    if (online && cloudBatch && nowMs >= state.cloudRetryAtMs) {
      state.cloudRetryAtMs = nowMs + LIVE_POSITION_INTERVAL_MS;
      try {
        const res = await sendCloud(cloudBatch);
        if (res?.recorded === true && typeof res.acceptedFixAt === 'string') {
          const parsed = Date.parse(res.acceptedFixAt);
          if (Number.isFinite(parsed)) {
            state.cloudAcknowledgedAtMs = Math.max(state.cloudAcknowledgedAtMs, parsed);
          }
        }
        return { mode: 'cloud', acknowledgedAtMs: state.cloudAcknowledgedAtMs };
      } catch (err) {
        const retryAfterMs = extractRetryAfterMs(err);
        state.cloudRetryAtMs = Date.now() + Math.max(8_000, retryAfterMs);
        // Fall through to local LAN relay if available (e.g. Wi-Fi connected with no internet!)
      }
    }

    // 2. Fallback to on-site local LAN relay (zero internet required on venue Wi-Fi)
    if (sendLan && lanBatch && nowMs >= state.lanRetryAtMs) {
      state.lanRetryAtMs = nowMs + LIVE_POSITION_INTERVAL_MS;
      try {
        const res = await sendLan(lanBatch);
        if (res?.recorded === true && typeof res.acceptedFixAt === 'string') {
          const parsed = Date.parse(res.acceptedFixAt);
          if (Number.isFinite(parsed)) {
            state.lanAcknowledgedAtMs = Math.max(state.lanAcknowledgedAtMs, parsed);
          }
        }
        return { mode: 'lan-relay', acknowledgedAtMs: state.lanAcknowledgedAtMs };
      } catch (err) {
        const retryAfterMs = extractRetryAfterMs(err);
        state.lanRetryAtMs = Date.now() + Math.max(8_000, retryAfterMs);
        return {
          mode: 'buffering',
          acknowledgedAtMs: Math.max(state.cloudAcknowledgedAtMs, state.lanAcknowledgedAtMs),
          ...(retryAfterMs > 0 ? { retryAfterMs } : {}),
        };
      }
    }

    return {
      mode: 'buffering',
      acknowledgedAtMs: Math.max(state.cloudAcknowledgedAtMs, state.lanAcknowledgedAtMs),
    };
  } finally {
    state.sending = false;
  }
}
