import { createSseFrameParser, type ConsumeRfidStreamResult } from './rfidStream';

export type ChuteZoneId = 'pre-left' | 'pre-right' | 'post-left' | 'post-right' | 'finish-mat';

export interface AntennaAudioProfile {
  antenna: number;
  zone: ChuteZoneId;
  label: string;
  shortLabel: string;
  roleLabel: string;
  frequencyHz: number;
  secondaryFrequencyHz?: number;
  pan: number;
  durationMs: number;
}

export interface StreamedTestRfidEvent {
  id: string;
  epc: string;
  antenna: number;
  rssi?: number | null;
  phase?: number | null;
  frequencyKhz?: number | null;
  zone?: string;
  timestamp: string;
  receivedAt: string;
}

export interface AntennaAudioState {
  muted: boolean;
  volume: number;
  soloAntenna: number | null;
  mutedAntennas: Set<number>;
  lastPlayedAtMs: Map<number, number>;
}

const ANTENNA_PROFILES: Record<number, AntennaAudioProfile> = {
  1: {
    antenna: 1,
    zone: 'pre-left',
    label: 'Before Line Left',
    shortLabel: 'Pre L',
    roleLabel: 'Approach',
    frequencyHz: 440,
    pan: -0.85,
    durationMs: 75,
  },
  2: {
    antenna: 2,
    zone: 'pre-right',
    label: 'Before Line Right',
    shortLabel: 'Pre R',
    roleLabel: 'Approach',
    frequencyHz: 494,
    pan: 0.85,
    durationMs: 75,
  },
  3: {
    antenna: 3,
    zone: 'post-left',
    label: 'After Line Left',
    shortLabel: 'Post L',
    roleLabel: 'Exit',
    frequencyHz: 1047,
    pan: -0.85,
    durationMs: 75,
  },
  4: {
    antenna: 4,
    zone: 'post-right',
    label: 'After Line Right',
    shortLabel: 'Post R',
    roleLabel: 'Exit',
    frequencyHz: 1175,
    pan: 0.85,
    durationMs: 75,
  },
  5: {
    antenna: 5,
    zone: 'finish-mat',
    label: 'Finish Mat 1',
    shortLabel: 'Mat 1',
    roleLabel: 'Finish Line',
    frequencyHz: 784,
    secondaryFrequencyHz: 988,
    pan: 0,
    durationMs: 110,
  },
  6: {
    antenna: 6,
    zone: 'finish-mat',
    label: 'Finish Mat 2',
    shortLabel: 'Mat 2',
    roleLabel: 'Finish Line',
    frequencyHz: 784,
    secondaryFrequencyHz: 988,
    pan: 0,
    durationMs: 110,
  },
  7: {
    antenna: 7,
    zone: 'finish-mat',
    label: 'Finish Mat 3',
    shortLabel: 'Mat 3',
    roleLabel: 'Finish Line',
    frequencyHz: 784,
    secondaryFrequencyHz: 988,
    pan: 0,
    durationMs: 110,
  },
  8: {
    antenna: 8,
    zone: 'finish-mat',
    label: 'Finish Mat 4',
    shortLabel: 'Mat 4',
    roleLabel: 'Finish Line',
    frequencyHz: 784,
    secondaryFrequencyHz: 988,
    pan: 0,
    durationMs: 110,
  },
};

export const ALL_ANTENNA_PROFILES: readonly AntennaAudioProfile[] = [
  ANTENNA_PROFILES[1],
  ANTENNA_PROFILES[2],
  ANTENNA_PROFILES[5],
  ANTENNA_PROFILES[6],
  ANTENNA_PROFILES[7],
  ANTENNA_PROFILES[8],
  ANTENNA_PROFILES[3],
  ANTENNA_PROFILES[4],
];

export function getAntennaAudioProfile(antenna: number): AntennaAudioProfile {
  const normalized = Math.max(1, Math.min(8, Math.round(Number(antenna) || 5)));
  return ANTENNA_PROFILES[normalized] || ANTENNA_PROFILES[5];
}

export function computeGeigerIntervalMs(rssiDbm: number | null | undefined): number {
  const weakDbm = -72;
  const strongDbm = -48;
  const slowMs = 320;
  const fastMs = 55;
  if (typeof rssiDbm !== 'number' || !Number.isFinite(rssiDbm)) {
    return 180;
  }
  const clamped = Math.max(weakDbm, Math.min(strongDbm, rssiDbm));
  const ratio = (clamped - weakDbm) / (strongDbm - weakDbm);
  return Math.round(slowMs - ratio * (slowMs - fastMs));
}

export function createAntennaAudioState(): AntennaAudioState {
  return {
    muted: false,
    volume: 0.7,
    soloAntenna: null,
    mutedAntennas: new Set<number>(),
    lastPlayedAtMs: new Map<number, number>(),
  };
}

export function shouldEmitAntennaTone(
  state: AntennaAudioState,
  antenna: number,
  rssiDbm: number | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (state.muted || state.volume <= 0) return false;
  const normalized = Math.max(1, Math.min(8, Math.round(Number(antenna) || 5)));
  if (state.soloAntenna !== null && state.soloAntenna !== normalized) return false;
  if (state.mutedAntennas.has(normalized)) return false;

  const minInterval = computeGeigerIntervalMs(rssiDbm);
  const lastAt = state.lastPlayedAtMs.get(normalized) ?? -Infinity;
  if (nowMs - lastAt < minInterval) return false;

  state.lastPlayedAtMs.set(normalized, nowMs);
  return true;
}

export interface BrowserAntennaAudioEngine {
  state: AntennaAudioState;
  playDetection: (antenna: number, rssiDbm?: number | null) => boolean;
  playPreview: (antenna: number) => void;
  setMuted: (muted: boolean) => void;
  setVolume: (volume: number) => void;
  setSoloAntenna: (antenna: number | null) => void;
  toggleMuteAntenna: (antenna: number) => boolean;
  dispose: () => void;
}

export function createBrowserAntennaAudioEngine(): BrowserAntennaAudioEngine {
  const state = createAntennaAudioState();
  let ctx: AudioContext | null = null;

  const ensureContext = (): AudioContext | null => {
    if (typeof window === 'undefined' || typeof window.AudioContext === 'undefined') {
      return null;
    }
    if (!ctx || ctx.state === 'closed') {
      ctx = new window.AudioContext();
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    return ctx;
  };

  const emitTone = (antenna: number) => {
    const audio = ensureContext();
    if (!audio) return;
    const profile = getAntennaAudioProfile(antenna);
    const now = audio.currentTime;
    const durationSec = profile.durationMs / 1000;
    const peakGain = Math.max(0.01, Math.min(0.32, state.volume * 0.25));

    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = profile.zone === 'finish-mat' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(profile.frequencyHz, now);
    if (profile.secondaryFrequencyHz) {
      osc.frequency.setValueAtTime(profile.secondaryFrequencyHz, now + durationSec * 0.45);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    if (typeof audio.createStereoPanner === 'function') {
      const panner = audio.createStereoPanner();
      panner.pan.setValueAtTime(profile.pan, now);
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(audio.destination);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
          panner.disconnect();
        } catch {
          // Node already detached.
        }
      };
    } else {
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Node already detached.
        }
      };
    }

    osc.start(now);
    osc.stop(now + durationSec + 0.01);
  };

  return {
    state,
    playDetection(antenna, rssiDbm) {
      if (!shouldEmitAntennaTone(state, antenna, rssiDbm, Date.now())) {
        return false;
      }
      emitTone(antenna);
      return true;
    },
    playPreview(antenna) {
      emitTone(antenna);
    },
    setMuted(muted) {
      state.muted = muted;
    },
    setVolume(volume) {
      state.volume = Math.max(0, Math.min(1, volume));
    },
    setSoloAntenna(antenna) {
      state.soloAntenna = antenna;
    },
    toggleMuteAntenna(antenna) {
      const normalized = Math.max(1, Math.min(8, Math.round(Number(antenna) || 5)));
      if (state.mutedAntennas.has(normalized)) {
        state.mutedAntennas.delete(normalized);
        return false;
      }
      state.mutedAntennas.add(normalized);
      return true;
    },
    dispose() {
      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
      ctx = null;
    },
  };
}

export interface ConsumeTestRfidStreamOptions {
  url: string;
  fetcher: (input: string, init?: RequestInit) => Promise<Response>;
  signal: AbortSignal;
  onReady?: () => void;
  onEvents: (events: StreamedTestRfidEvent[]) => Promise<void> | void;
}

export async function consumeAuthenticatedTestRfidStream({
  url,
  fetcher,
  signal,
  onReady,
  onEvents,
}: ConsumeTestRfidStreamOptions): Promise<ConsumeRfidStreamResult> {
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
  let chain: Promise<void> = Promise.resolve();

  const parser = createSseFrameParser((eventName, data) => {
    let parsed: { events?: StreamedTestRfidEvent[] } | null = null;
    try {
      parsed = JSON.parse(data) as { events?: StreamedTestRfidEvent[] };
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    if (eventName === 'ready') {
      onReady?.();
      return;
    }
    if (eventName === 'test-rfid' && Array.isArray(parsed.events) && parsed.events.length > 0) {
      const batch = parsed.events;
      chain = chain
        .then(() => Promise.resolve(onEvents(batch)))
        .catch((err) => {
          console.warn('[antennaAudio] test-rfid callback failed:', err);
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
    await chain;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream already closed.
    }
  }

  return {
    ok: true,
    status: response.status,
    retryAfterHeader: null,
  };
}
