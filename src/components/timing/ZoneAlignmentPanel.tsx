import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Volume2, VolumeX, Radio, Lock, Unlock, Play, RotateCcw, CheckCircle2, Headphones, Sparkles } from 'lucide-react';
import { authenticatedFetch } from '../../lib/access';
import {
  ALL_ANTENNA_PROFILES,
  consumeAuthenticatedTestRfidStream,
  createBrowserAntennaAudioEngine,
  getAntennaAudioProfile,
  type BrowserAntennaAudioEngine,
  type StreamedTestRfidEvent,
} from '../../lib/antennaAudio';
import { computeBackoffMs } from '../../lib/resilientFetch';

interface ZoneAlignmentPanelProps {
  raceId: string;
  lanConnected: boolean;
}

interface AntennaLiveMetric {
  hits: number;
  lastRssi: number | null;
  peakRssi: number | null;
  lastSeenMs: number;
  lastEpc: string;
}

function formatRssi(rssi: number | null): string {
  if (rssi === null || !Number.isFinite(rssi)) return 'No signal';
  return `${rssi.toFixed(1)} dBm`;
}

function rssiPercent(rssi: number | null): number {
  if (rssi === null || !Number.isFinite(rssi)) return 0;
  return Math.max(0, Math.min(100, Math.round(((rssi + 80) / 40) * 100)));
}

export function ZoneAlignmentPanel({ raceId, lanConnected }: ZoneAlignmentPanelProps) {
  const engineRef = useRef<BrowserAntennaAudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = createBrowserAntennaAudioEngine();
  }

  const [listening, setListening] = useState(false);
  const [streamStatus, setStreamStatus] = useState<'idle' | 'connecting' | 'connected' | 'offline'>('idle');
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(70);
  const [soloAntenna, setSoloAntenna] = useState<number | null>(null);
  const [mutedAntennas, setMutedAntennas] = useState<number[]>([]);
  const [lockedEpc, setLockedEpc] = useState('');
  const [epcDraft, setEpcDraft] = useState('');
  const [recentEvents, setRecentEvents] = useState<StreamedTestRfidEvent[]>([]);
  const [metrics, setMetrics] = useState<Record<number, AntennaLiveMetric>>({});
  const [walkStages, setWalkStages] = useState<{ pre: boolean; mat: boolean; post: boolean }>({
    pre: false,
    mat: false,
    post: false,
  });

  const lockedEpcRef = useRef(lockedEpc);
  lockedEpcRef.current = lockedEpc;

  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  const ingestTestEvents = (events: StreamedTestRfidEvent[]) => {
    const lock = lockedEpcRef.current.trim().toUpperCase();
    const matched = lock
      ? events.filter((ev) => (ev.epc || '').trim().toUpperCase() === lock)
      : events;
    if (matched.length === 0) return;

    const nowMs = Date.now();
    for (const ev of matched) {
      engineRef.current?.playDetection(ev.antenna, ev.rssi ?? null);
    }

    setMetrics((prev) => {
      const next = { ...prev };
      for (const ev of matched) {
        const ant = Math.max(1, Math.min(8, Math.round(Number(ev.antenna) || 5)));
        const existing = next[ant];
        const rssi = typeof ev.rssi === 'number' && Number.isFinite(ev.rssi) ? ev.rssi : null;
        next[ant] = {
          hits: (existing?.hits || 0) + 1,
          lastRssi: rssi ?? existing?.lastRssi ?? null,
          peakRssi: rssi !== null
            ? (existing?.peakRssi !== null && existing?.peakRssi !== undefined ? Math.max(existing.peakRssi, rssi) : rssi)
            : (existing?.peakRssi ?? null),
          lastSeenMs: nowMs,
          lastEpc: ev.epc || existing?.lastEpc || '',
        };
      }
      return next;
    });

    setWalkStages((prev) => {
      let { pre, mat, post } = prev;
      for (const ev of matched) {
        const profile = getAntennaAudioProfile(ev.antenna);
        if (profile.zone === 'pre-left' || profile.zone === 'pre-right') pre = true;
        if (profile.zone === 'finish-mat') mat = true;
        if (profile.zone === 'post-left' || profile.zone === 'post-right') post = true;
      }
      return pre === prev.pre && mat === prev.mat && post === prev.post ? prev : { pre, mat, post };
    });

    setRecentEvents((prev) => [...matched.slice().reverse(), ...prev].slice(0, 24));
  };

  useEffect(() => {
    if (!listening) {
      setStreamStatus('idle');
      return;
    }

    let active = true;
    let failures = 0;
    const controller = new AbortController();

    const run = async () => {
      while (active && !controller.signal.aborted) {
        setStreamStatus('connecting');
        try {
          const url = `/api/rfid-test-events/stream?raceId=${encodeURIComponent(raceId)}`;
          const result = await consumeAuthenticatedTestRfidStream({
            url,
            fetcher: authenticatedFetch,
            signal: controller.signal,
            onReady: () => {
              failures = 0;
              if (active) setStreamStatus('connected');
            },
            onEvents: (events) => {
              if (active) ingestTestEvents(events);
            },
          });
          if (!active || controller.signal.aborted) break;
          if (!result.ok) {
            failures += 1;
            setStreamStatus('offline');
          }
        } catch {
          if (!active || controller.signal.aborted) break;
          failures += 1;
          setStreamStatus('offline');
        }
        const delayMs = computeBackoffMs(failures, { baseMs: 1200, maxMs: 12_000, jitterRatio: 0.2 });
        await new Promise<void>((resolve) => {
          const id = window.setTimeout(resolve, delayMs);
          controller.signal.addEventListener('abort', () => {
            window.clearTimeout(id);
            resolve();
          }, { once: true });
        });
      }
    };

    void run();
    return () => {
      active = false;
      controller.abort();
    };
  }, [listening, raceId]);

  const handleToggleMuted = () => {
    const next = !muted;
    setMuted(next);
    engineRef.current?.setMuted(next);
  };

  const handleVolumeChange = (nextPct: number) => {
    const clamped = Math.max(0, Math.min(100, nextPct));
    setVolume(clamped);
    engineRef.current?.setVolume(clamped / 100);
  };

  const handleSolo = (antenna: number) => {
    const next = soloAntenna === antenna ? null : antenna;
    setSoloAntenna(next);
    engineRef.current?.setSoloAntenna(next);
  };

  const handleMuteAntenna = (antenna: number) => {
    engineRef.current?.toggleMuteAntenna(antenna);
    setMutedAntennas((prev) =>
      prev.includes(antenna) ? prev.filter((item) => item !== antenna) : [...prev, antenna],
    );
  };

  const handleReset = () => {
    setMetrics({});
    setRecentEvents([]);
    setWalkStages({ pre: false, mat: false, post: false });
  };

  const handleSimulateWalk = () => {
    const epc = lockedEpc.trim().toUpperCase() || 'E280TEST00000104';
    const steps: Array<{ antenna: number; rssi: number; delayMs: number }> = [
      { antenna: 1, rssi: -64, delayMs: 0 },
      { antenna: 2, rssi: -63, delayMs: 160 },
      { antenna: 5, rssi: -51, delayMs: 360 },
      { antenna: 6, rssi: -49, delayMs: 520 },
      { antenna: 3, rssi: -62, delayMs: 740 },
      { antenna: 4, rssi: -61, delayMs: 900 },
    ];
    for (const step of steps) {
      window.setTimeout(() => {
        const nowIso = new Date().toISOString();
        ingestTestEvents([
          {
            id: `sim-${Date.now()}-${step.antenna}`,
            epc,
            antenna: step.antenna,
            rssi: step.rssi,
            zone: getAntennaAudioProfile(step.antenna).roleLabel,
            timestamp: nowIso,
            receivedAt: nowIso,
          },
        ]);
      }, step.delayMs);
    }
  };

  const leftBalanceDbm = useMemo(() => {
    const vals = [metrics[1]?.lastRssi, metrics[3]?.lastRssi].filter((v): v is number => typeof v === 'number');
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }, [metrics]);

  const rightBalanceDbm = useMemo(() => {
    const vals = [metrics[2]?.lastRssi, metrics[4]?.lastRssi].filter((v): v is number => typeof v === 'number');
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }, [metrics]);

  const balanceDelta = leftBalanceDbm !== null && rightBalanceDbm !== null
    ? Math.abs(leftBalanceDbm - rightBalanceDbm)
    : null;

  const walkComplete = walkStages.pre && walkStages.mat && walkStages.post;

  return (
    <div className="flex flex-col gap-4 lg:h-full lg:overflow-y-auto pb-4">
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 border border-sky-600/30 bg-sky-500/5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600/15 border border-sky-600/35 px-2.5 py-1 text-xs font-semibold text-sky-700 dark:text-sky-300">
              <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
              Test Chip Sandbox
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold border ${
              streamStatus === 'connected'
                ? 'bg-emerald-500/15 border-emerald-600/35 text-emerald-700 dark:text-emerald-300'
                : streamStatus === 'connecting'
                  ? 'bg-amber-500/15 border-amber-600/35 text-amber-800 dark:text-amber-300'
                  : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
            }`}>
              <Radio className="w-3.5 h-3.5" aria-hidden="true" />
              {streamStatus === 'connected'
                ? 'Station Test Stream Live'
                : streamStatus === 'connecting'
                  ? 'Connecting to Station...'
                  : lanConnected
                    ? 'Ready to Listen'
                    : 'Local Preview Mode'}
            </span>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Switch the Windows Timing Station to Test Chip mode and walk through the chute. Reads here play stereo zone audio and never touch race splits or rankings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setListening((prev) => !prev)}
            className={`min-h-11 px-4 rounded-xl text-xs font-semibold transition-colors ${
              listening
                ? 'bg-amber-500 hover:bg-amber-400 text-black'
                : 'bg-sky-700 hover:bg-sky-600 text-white'
            }`}
          >
            {listening ? 'Pause Test Stream' : 'Listen to Test Stream'}
          </button>
          <button
            type="button"
            onClick={handleSimulateWalk}
            className="min-h-11 px-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] hover:border-sky-500/60 text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            Test Audio Walk
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:text-[var(--text-primary)] text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reset
          </button>
        </div>
      </div>

      {/* Audio & Test Chip Lock Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <section className="glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Headset Audio & Stereo Balance
            </h3>
            <button
              type="button"
              onClick={handleToggleMuted}
              className={`min-h-11 px-3 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                muted
                  ? 'border-red-600/40 bg-red-600/15 text-red-700 dark:text-red-300'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)]'
              }`}
            >
              {muted ? <VolumeX className="w-4 h-4" aria-hidden="true" /> : <Volume2 className="w-4 h-4" aria-hidden="true" />}
              {muted ? 'Muted' : `Volume ${volume}%`}
            </button>
          </div>
          <div className="flex items-center gap-3">
            <label htmlFor="zone-audio-volume" className="text-xs text-[var(--text-secondary)] shrink-0">
              Level
            </label>
            <input
              id="zone-audio-volume"
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="flex-1 accent-red-600"
            />
            {soloAntenna !== null && (
              <button
                type="button"
                onClick={() => handleSolo(soloAntenna)}
                className="min-h-11 px-3 rounded-xl border border-amber-600/40 bg-amber-500/15 text-xs font-semibold text-amber-800 dark:text-amber-300 shrink-0"
              >
                Clear Solo (ANT{soloAntenna})
              </button>
            )}
          </div>
          <div className="glass-inset rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[var(--text-secondary)]">
              Left side: <strong className="text-[var(--text-primary)] font-mono">{formatRssi(leftBalanceDbm)}</strong>
            </span>
            <span className="text-[var(--text-secondary)]">
              Right side: <strong className="text-[var(--text-primary)] font-mono">{formatRssi(rightBalanceDbm)}</strong>
            </span>
            <span className={`font-semibold ${
              balanceDelta === null
                ? 'text-[var(--text-secondary)]'
                : balanceDelta <= 4
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-300'
            }`}>
              {balanceDelta === null ? 'Walk chute to compare' : balanceDelta <= 4 ? `Balanced (${balanceDelta.toFixed(1)} dB)` : `Check aim (${balanceDelta.toFixed(1)} dB diff)`}
            </span>
          </div>
        </section>

        <section className="glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Walk-Through Check & Single Chip Lock
            </h3>
            {walkComplete && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Chute verified
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              { label: '1. Before Line', ok: walkStages.pre },
              { label: '2. Finish Mat', ok: walkStages.mat },
              { label: '3. After Line', ok: walkStages.post },
            ].map((step) => (
              <div
                key={step.label}
                className={`rounded-xl border px-3 py-2 text-xs font-semibold text-center ${
                  step.ok
                    ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
                }`}
              >
                {step.label}
              </div>
            ))}
          </div>
          <form
            className="flex flex-wrap sm:flex-nowrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setLockedEpc(epcDraft.trim().toUpperCase());
            }}
          >
            <input
              type="text"
              value={epcDraft}
              onChange={(e) => setEpcDraft(e.target.value)}
              placeholder="Optional: lock one test chip EPC..."
              aria-label="Lock test chip EPC"
              className="flex-1 min-w-0 min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
            {lockedEpc ? (
              <button
                type="button"
                onClick={() => {
                  setLockedEpc('');
                  setEpcDraft('');
                }}
                className="min-h-11 px-3 rounded-xl border border-amber-600/40 bg-amber-500/15 text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5 shrink-0"
              >
                <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                Unlock
              </button>
            ) : (
              <button
                type="submit"
                disabled={!epcDraft.trim()}
                className="min-h-11 px-3 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-45 text-xs font-semibold text-white flex items-center gap-1.5 shrink-0"
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                Lock Chip
              </button>
            )}
          </form>
        </section>
      </div>

      {/* Interactive 8-Antenna Chute Matrix */}
      <section className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Antenna Zones (Stereo Left / Center Mats / Stereo Right)
          </h3>
          <span className="text-xs text-[var(--text-secondary)]">
            Click Preview to hear each zone tone in your headset.
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {ALL_ANTENNA_PROFILES.map((profile) => {
            const stat = metrics[profile.antenna];
            const isSolo = soloAntenna === profile.antenna;
            const isAntMuted = mutedAntennas.includes(profile.antenna);
            const strengthPct = rssiPercent(stat?.lastRssi ?? null);
            const panText = profile.pan < 0 ? 'Left ear' : profile.pan > 0 ? 'Right ear' : 'Center chime';

            return (
              <div
                key={profile.antenna}
                className={`rounded-2xl border p-3 space-y-2.5 transition-colors ${
                  profile.zone === 'finish-mat'
                    ? 'border-sky-600/35 bg-sky-500/5'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)] truncate">{profile.label}</p>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      ANT{profile.antenna} · {panText} · {profile.frequencyHz} Hz
                    </p>
                  </div>
                  <span className="text-xs font-mono font-semibold tabular-nums text-[var(--text-primary)] shrink-0">
                    {stat?.hits || 0} hits
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="h-2 rounded-full bg-black/15 dark:bg-white/10 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-150 ${
                        profile.zone === 'finish-mat' ? 'bg-sky-500' : 'bg-emerald-500'
                      }`}
                      style={{ width: `${strengthPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono text-[var(--text-secondary)] tabular-nums">
                    <span>Now: {formatRssi(stat?.lastRssi ?? null)}</span>
                    <span>Peak: {formatRssi(stat?.peakRssi ?? null)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => engineRef.current?.playPreview(profile.antenna)}
                    className="flex-1 min-h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-sky-500/50 text-xs font-semibold text-[var(--text-primary)] flex items-center justify-center gap-1 transition-colors"
                  >
                    <Play className="w-3 h-3" aria-hidden="true" />
                    Tone
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSolo(profile.antenna)}
                    className={`min-h-10 px-2.5 rounded-lg border text-xs font-semibold transition-colors ${
                      isSolo
                        ? 'border-amber-600/50 bg-amber-500/20 text-amber-800 dark:text-amber-300'
                        : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)]'
                    }`}
                  >
                    Solo
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMuteAntenna(profile.antenna)}
                    className={`min-h-10 px-2.5 rounded-lg border text-xs font-semibold transition-colors ${
                      isAntMuted
                        ? 'border-red-600/50 bg-red-600/15 text-red-700 dark:text-red-300'
                        : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)]'
                    }`}
                  >
                    Mute
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Recent Test Reads */}
      {recentEvents.length > 0 && (
        <section className="glass-panel rounded-2xl p-4 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Recent Test Chip Sightings (Sandboxed)
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto">
            {recentEvents.slice(0, 12).map((ev) => {
              const profile = getAntennaAudioProfile(ev.antenna);
              return (
                <div key={ev.id} className="glass-inset rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono">
                  <span className="truncate text-[var(--text-primary)]">{ev.epc}</span>
                  <span className="text-[var(--text-secondary)] shrink-0">
                    {profile.shortLabel} · {formatRssi(ev.rssi ?? null)}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
