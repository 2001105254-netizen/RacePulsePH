import { formatClockTime, formatDateTime, formatRaceTime, formatElapsed } from '../lib/preciseTime';
import { useAccess, useScopedRaces, authenticatedFetch } from '../lib/access';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import { useAndroidBackHandler } from '../lib/capacitorAndroid';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { collection, query, where, doc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch, deleteField, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { useDualSync } from '../lib/dualSync';
import { checkpointType, computeResults, getCheckpointByType, getWaveStartTime } from '../lib/timing';
import { groupRankingFolders } from '../lib/rankingFolders';
import { useOfflineScanQueue } from '../lib/offlineScanQueue';
import { buildChipReadId } from '../lib/chipReadId';
import { computeBackoffMs, parseRetryAfterSeconds } from '../lib/resilientFetch';
import { Race, ChipRead, PublicLeaderboardEntry, PublicLiveResults, RunnerProfile, RunnerResult } from '../types';
import {
  groupRunnersByDistance,
  generateRunnerRosterPdf,
  formatRosterRegistrationDate,
  type RosterSortBy,
  type RosterSortDirection,
} from '../lib/runnerReport';
import { generateRankingsReportPdf } from '../lib/rankingsReport';
import { entryCategoryLabels, runnerDivisionLabel, runnerEntryCategory, runnerWaveLabel } from '../lib/raceEntry';
import { Radio, ScanLine, Trophy, Clock, Wifi, WifiOff, QrCode, RefreshCw, ArrowLeft, ArrowUp, ArrowDown, Cpu, Users2, FileDown, Maximize2, X, ListChecks, CheckCircle2, Circle, PlayCircle, RotateCcw, Timer, Keyboard, Smartphone, Search, UserCheck, Undo2, Folder, FolderOpen, ChevronRight, AlertTriangle, Ban } from 'lucide-react';
import QrScannerModal from './QrScannerModal';
import RaceList from './RaceList';
import LiveRankingsScreen from './LiveRankingsScreen';
import ManualRunnerPanel from './timing/ManualRunnerPanel';
import RosterImportPanel from './timing/RosterImportPanel';
import UnmatchedChipsPanel, { type UnmatchedRfidEntry } from './timing/UnmatchedChipsPanel';
import { buildBroadcastShortcutGuide, getDistanceLabelsForRace } from '../lib/liveRankings';
import { buildPublicRaceStats } from '../lib/publicLandingStats';
import EntrySequencePanel from './EntrySequencePanel';
import DialogSurface from './ui/DialogSurface';
import { useFeedback } from './ui/FeedbackProvider';
import { Select } from './ui/Select';

interface DequeuedFinisherRecord {
  bibNumber: string;
  runnerName: string;
  division: string;
  finishTime?: string;
  reads: ChipRead[];
  dequeuedAt: string;
}

function safeControlReadId(prefix: string, raceId: string, bibNumber: string, uniqueSuffix = String(Date.now())): string {
  return buildChipReadId({
    raceId,
    bibNumber,
    checkpointId: prefix,
    uniqueSuffix,
  });
}

function nextControlTimestamp(reads: ChipRead[]): string {
  const maxExisting = reads.reduce((max, read) => {
    const parsed = Date.parse(read.timestamp);
    return Number.isNaN(parsed) ? max : Math.max(max, parsed);
  }, 0);
  return new Date(Math.max(Date.now(), maxExisting + 1)).toISOString();
}

function finisherAnomalyLabels(result: RunnerResult): string[] {
  const labels: string[] = [];
  if (result.missingStartScan) labels.push('No start scan (gun fallback)');
  if (result.missingIntermediateLabels?.length) {
    labels.push(`Missed: ${result.missingIntermediateLabels.join(', ')}`);
  }
  if (result.implausibleFinishFlag) labels.push('Verify split (implausible pace)');
  if (result.finishReviewRequired) labels.push('Provisional (close finish)');
  return labels;
}

const DQ_PRESET_REASONS = [
  'Incomplete duo or team at finish',
  'Missed checkpoint or course cut',
  'Accidental or false finish scan',
  'Started in wrong wave',
  'Bib swap or unofficial runner',
];

// Ticks ten times per second so any component reading it re-renders live - backs the
// gun clock and the wall-clock readout without each caller managing its own timer.
function useNow(intervalMs = 100): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

// Live JS timers only have millisecond accuracy, so preciseTime helpers pad two
// trailing "00" sub-ms digits; strip those two padding digits on live clocks only.
function trimLiveSubMs(formatted: string): string {
  return /:\d{7}$/.test(formatted) ? formatted.slice(0, -2) : formatted;
}

function formatClockElapsed(totalMs: number): string {
  return trimLiveSubMs(formatElapsed(Math.max(0, totalMs) / 1000));
}

// datetime-local inputs use the operator's local clock while Firestore stores
// timestamps in UTC.  Keep that conversion in one place so a corrected gun
// time produces the same result on the timing laptop and public leaderboard.
function toLocalDateTimeInputValue(isoTimestamp: string | undefined, fallbackRaceDate?: string): string {
  const candidate = isoTimestamp
    ? new Date(isoTimestamp)
    : new Date(`${fallbackRaceDate || new Date().toISOString().slice(0, 10)}T06:00:00`);
  if (Number.isNaN(candidate.getTime())) return '';
  const local = new Date(candidate.getTime() - candidate.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 23);
}

// RFID readers commonly send an EPC as keyboard text. Normalising both the
// scanner value and saved IDs keeps matching reliable when a reader switches
// between lowercase and uppercase hexadecimal output.
function normalizeScanValue(value: string): string {
  return value.trim().toUpperCase();
}

function runnerTimingName(runner: Pick<RunnerProfile, 'fullName' | 'bibNumber' | 'isFreeSlot'> | undefined, fallbackBib?: string): string {
  if (!runner) return `Bib ${fallbackBib || ''}`.trim();
  return runner.isFreeSlot ? `Bib ${runner.bibNumber}` : runner.fullName;
}

type ScanFeedback = { type: 'success' | 'error' | 'warning'; text: string };

interface RfidBridgeEvent {
  bridgeEventId?: string;
  serverSeq?: number;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;

  id: string;
  epc: string;
  antenna: number;
  timestamp: string;
  receivedAt: string;
}

let sharedScanAudioContext: AudioContext | null = null;
let lastScanAudioAtMs = 0;

// The race-day desk needs a hands-free confirmation. This uses browser-native
// haptics when available and a shared AudioContext tone, throttled during bursts.
function announceSuccessfulScan(): void {
  if (typeof window === 'undefined') return;
  try {
    if ('vibrate' in navigator) navigator.vibrate?.([35, 30, 65]);
    const nowMs = Date.now();
    if (nowMs - lastScanAudioAtMs < 120) return;
    lastScanAudioAtMs = nowMs;
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) return;
    if (!sharedScanAudioContext || sharedScanAudioContext.state === 'closed') {
      sharedScanAudioContext = new AudioContextClass();
    }
    const audio = sharedScanAudioContext;
    if (audio.state === 'suspended') {
      void audio.resume().catch(() => undefined);
    }
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(880, audio.currentTime);
    tone.frequency.setValueAtTime(1175, audio.currentTime + 0.07);
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, audio.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.16);
    tone.connect(gain);
    gain.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.17);
  } catch {
    // Sound/haptics are a convenience; recording must still work on browsers
    // that block audio before an explicit user gesture.
  }
}

interface LiveClockProps {
  gunStartTime?: string;
  size?: 'compact' | 'large' | 'header';
}

// Gun-time clock: counts up from the moment the race-in-charge fires the
// official start (race.gunStartTime), independent of any individual chip read.
function LiveClock({ gunStartTime, size = 'compact' }: LiveClockProps) {
  const now = useNow(100);
  const wallClock = trimLiveSubMs(formatClockTime(now));

  if (size === 'large') {
    return (
      <div className="text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--text-secondary)]">{gunStartTime ? 'Gun Time' : 'Current Time'}</p>
        <p className="font-mono font-semibold text-[clamp(1.25rem,5vw,3.5rem)] text-[var(--text-primary)] tabular-nums">
          {gunStartTime ? formatClockElapsed(now - new Date(gunStartTime).getTime()) : wallClock}
        </p>
      </div>
    );
  }

  if (size === 'header') {
    return (
      <div className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 min-h-11 shrink-0">
        <Timer className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
        <span className="text-xs font-semibold uppercase tracking-wider text-white/75">{gunStartTime ? 'Gun' : 'Clock'}</span>
        <span className="font-mono font-semibold text-sm sm:text-base text-white tabular-nums">
          {gunStartTime ? formatClockElapsed(now - new Date(gunStartTime).getTime()) : wallClock}
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 shrink-0">
      <Timer className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
      {gunStartTime ? (
        <span className="font-mono font-semibold text-sm text-[var(--text-primary)] tabular-nums">{formatClockElapsed(now - new Date(gunStartTime).getTime())}</span>
      ) : (
        <span className="font-mono font-semibold text-sm text-[var(--text-secondary)] tabular-nums">{wallClock}</span>
      )}
    </div>
  );
}

export interface TimingLaunchRequest {
  raceId: string;
  mode?: 'record' | 'roster';
  nonce: number;
}

interface TimingConsoleProps {
  uid: string;
  // Admin can time any organizer's race; an Organizer only sees/times races they created.
  canSeeAllRaces: boolean;
  launchRequest?: TimingLaunchRequest | null;
}

const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(DESKTOP_MEDIA_QUERY).matches : true,
  );
  useLayoutEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const media = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const sync = () => setIsDesktop(media.matches);
    sync();
    media.addEventListener('change', sync);
    window.addEventListener('resize', sync, { passive: true });
    return () => {
      media.removeEventListener('change', sync);
      window.removeEventListener('resize', sync);
    };
  }, []);
  return isDesktop;
}

// Live checkpoint recording + results, shared by the Organizer and Admin dashboards.
// The operator's browser validates and saves reads.  A local Windows bridge can
// feed it live EPC sightings from a VF-787P reader through /api/rfid-events.
export default function TimingConsole({ uid, canSeeAllRaces: _canSeeAllRaces, launchRequest }: TimingConsoleProps) {
  useAccess();
  const headerCtx = useWorkspaceHeader();
  const setDesktopLocked = headerCtx?.setDesktopLocked;
  useEffect(() => {
    if (!setDesktopLocked) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const apply = () => setDesktopLocked(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => {
      mq.removeEventListener('change', apply);
      setDesktopLocked(false);
    };
  }, [setDesktopLocked]);
  const races = useScopedRaces();
  const [activeRaceId, setActiveRaceId] = useState<string>(() => launchRequest?.raceId || localStorage.getItem('racepulse_active_race') || '');
  const activeRaceIdRef = useRef(activeRaceId);
  activeRaceIdRef.current = activeRaceId;
  useAndroidBackHandler(Boolean(activeRaceId), () => setActiveRaceId(''));
  const [pendingMode, setPendingMode] = useState<'record' | 'roster' | undefined>(() => launchRequest?.mode);
  const [pendingModeNonce, setPendingModeNonce] = useState<number>(() => launchRequest?.nonce ?? 0);

  useEffect(() => {
    if (!launchRequest?.raceId) return;
    localStorage.setItem('racepulse_active_race', launchRequest.raceId);
    setActiveRaceId(launchRequest.raceId);
    if (launchRequest.mode) {
      setPendingMode(launchRequest.mode);
      setPendingModeNonce(launchRequest.nonce);
    }
  }, [launchRequest?.nonce, launchRequest?.raceId, launchRequest?.mode]);

  useEffect(() => {
    const goBackToRaceList = (event: Event) => {
      const isHardware = (event as CustomEvent<{ hardware?: boolean }>).detail?.hardware === true;
      if (isHardware) {
        if (event.defaultPrevented || !activeRaceIdRef.current) return;
        event.preventDefault();
      }
      localStorage.removeItem('racepulse_active_race');
      setActiveRaceId('');
    };
    window.addEventListener('racepulse:back', goBackToRaceList);
    return () => window.removeEventListener('racepulse:back', goBackToRaceList);
  }, []);

  const handleSelectRace = (raceId: string) => {
    if (!raceId) {
      localStorage.removeItem('racepulse_active_race');
      setActiveRaceId('');
      return;
    }
    localStorage.setItem('racepulse_active_race', raceId);
    setActiveRaceId(raceId);
  };

  useEffect(() => {
    if (activeRaceId) {
      localStorage.setItem('racepulse_active_race', activeRaceId);
    }
  }, [activeRaceId]);

  const activeRace = races.find((r) => r.id === activeRaceId);

  if (!activeRace) {
    return (
      <div className="w-full flex flex-col lg:flex-1 lg:min-h-0 lg:overflow-hidden">
        {headerCtx?.leftSlotEl && createPortal(
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-white truncate">Race Timing</span>
            <span className="hidden min-[360px]:inline text-xs font-mono font-semibold text-white/70 tabular-nums shrink-0">{races.length} {races.length === 1 ? 'event' : 'events'}</span>
          </div>,
          headerCtx.leftSlotEl,
        )}
        <div className="w-full px-3 sm:px-4 py-2 pb-6 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:px-6 lg:py-4">
          <RaceList
            races={races}
            onSelectRace={handleSelectRace}
            selectedRaceId={activeRaceId}
            title="Race Events"
            subtitle="Choose which race you're recording checkpoint times for."
            actionLabel="Time This Race"
            emptyTitle="No races configured yet"
            emptyDescription="Set one up in the Race Setup tab first."
          />
        </div>
      </div>
    );
  }

  return (
    <TimingConsoleForRace
      key={activeRace.id}
      race={activeRace}
      races={races}
      onSelectRace={handleSelectRace}
      uid={uid}
      initialMode={pendingMode}
      initialModeNonce={pendingModeNonce}
    />
  );
}

interface TimingConsoleForRaceProps {
  race: Race;
  races: Race[];
  onSelectRace: (raceId: string) => void;
  uid: string;
  initialMode?: 'record' | 'mobile-checkin' | 'assign' | 'roster' | 'payments' | 'rankings' | 'rollcall';
  initialModeNonce?: number;
  fixtureRunners?: RunnerProfile[];
  fixtureChipReads?: ChipRead[];
}

export function TimingConsoleForRace({
  race,
  races,
  onSelectRace,
  uid,
  initialMode,
  initialModeNonce = 0,
  fixtureRunners,
  fixtureChipReads,
}: TimingConsoleForRaceProps) {
  const { can, authority } = useAccess();
  const { confirm, notify } = useFeedback();
  const headerCtx = useWorkspaceHeader();
  const isDesktop = useIsDesktop();
  const defaultMode = can('timing.view') ? 'record' : (can('roster.view') ? 'roster' : 'assign');
  const [mode, setMode] = useState<'record' | 'mobile-checkin' | 'assign' | 'roster' | 'payments' | 'rankings' | 'rollcall'>(() => initialMode || defaultMode);
  const [mobileRecordPane, setMobileRecordPane] = useState<'reads' | 'results'>('reads');
  const modeRibbonScrollRef = useRef<HTMLDivElement>(null);
  const modeTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    const scrollActiveTab = () => {
      const container = modeRibbonScrollRef.current;
      const activeTab = modeTabRefs.current[mode];
      if (!container || !activeTab || container.scrollWidth <= container.clientWidth) return;
      const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const targetLeft = Math.max(0, activeTab.offsetLeft - container.clientWidth / 2 + activeTab.offsetWidth / 2);
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({ left: targetLeft, behavior: reduceMotion ? 'auto' : 'smooth' });
      } else {
        container.scrollLeft = targetLeft;
      }
    };
    scrollActiveTab();
    window.addEventListener('resize', scrollActiveTab);
    return () => window.removeEventListener('resize', scrollActiveTab);
  }, [mode]);

  useEffect(() => {
    if (initialMode && initialModeNonce > 0) {
      setMode(initialMode);
    }
  }, [initialMode, initialModeNonce]);
  const orderedCheckpoints = useMemo(() => [...race.checkpoints].sort((a, b) => a.order - b.order), [race.checkpoints]);
  const [selectedCheckpointId, setSelectedCheckpointId] = useState(orderedCheckpoints[0]?.id || '');
  const [bibInput, setBibInput] = useState('');
  const [recording, setRecording] = useState(false);
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [showScanModal, setShowScanModal] = useState(false);
  const [scanSource, setScanSource] = useState<'keyboard' | 'vf787p'>('keyboard');
  const [runnerSearch, setRunnerSearch] = useState('');
  const [mobileCheckInBib, setMobileCheckInBib] = useState<string | null>(null);
  // Live reader input is deliberately opt-in. A reader may continue to see
  // nearby chips before the gun, so selecting a station alone must never arm
  // automatic timing.
  const [scannerArmed, setScannerArmed] = useState(false);
  // Used by the one-tap gun-start flow. The normal station-change safety
  // effect pauses RFID first, then this flag arms only the Start station once
  // the console is visibly on the correct screen.
  const [armStartOnEnter, setArmStartOnEnter] = useState(false);
  const scanInputRef = useRef<HTMLInputElement>(null);
  const lastRecordedByKeyRef = useRef<Map<string, number>>(new Map());
  const inSessionRecordedKeysRef = useRef<Set<string>>(new Set());
  const lastPublishedDigestRef = useRef<string>('');
  const submitReadRef = useRef<(scanRaw: string, overrideTimestamp?: string, source?: 'keyboard' | 'vf787p' | 'camera', bridgeEvent?: RfidBridgeEvent) => Promise<boolean>>(async () => false);
  const processedBridgeEventsRef = useRef(new Set<string>());
  const [bridgeEndpointReady, setBridgeEndpointReady] = useState(false);

  const [unmatchedEpcs, setUnmatchedEpcs] = useState<UnmatchedRfidEntry[]>(() => {
    if (typeof sessionStorage === 'undefined') return [];
    try {
      const saved = JSON.parse(sessionStorage.getItem(`racepulse_unmatched_epcs_v1:${race.id}`) || '[]');
      return Array.isArray(saved) ? (saved as UnmatchedRfidEntry[]).slice(0, 200) : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (typeof sessionStorage === 'undefined') return;
    try {
      if (unmatchedEpcs.length === 0) {
        sessionStorage.removeItem(`racepulse_unmatched_epcs_v1:${race.id}`);
      } else {
        sessionStorage.setItem(`racepulse_unmatched_epcs_v1:${race.id}`, JSON.stringify(unmatchedEpcs.slice(0, 200)));
      }
    } catch {
      // Ignore storage limits.
    }
  }, [race.id, unmatchedEpcs]);

  interface LocalWaveOverrides {
    waveStartTimes: Record<string, string>;
    clearedDistances: string[];
    gunStartTime?: string;
  }
  const [waveOverrides, setWaveOverrides] = useState<LocalWaveOverrides>(() => {
    if (typeof localStorage === 'undefined') return { waveStartTimes: {}, clearedDistances: [] };
    try {
      const saved = JSON.parse(localStorage.getItem(`racepulse_wave_starts_v1:${race.id}`) || '{}');
      return {
        waveStartTimes: saved?.waveStartTimes && typeof saved.waveStartTimes === 'object' ? saved.waveStartTimes : {},
        clearedDistances: Array.isArray(saved?.clearedDistances) ? saved.clearedDistances : [],
        ...(typeof saved?.gunStartTime === 'string' ? { gunStartTime: saved.gunStartTime } : {}),
      };
    } catch {
      return { waveStartTimes: {}, clearedDistances: [] };
    }
  });
  const applyLocalWaveOverride = (distance: string, action: 'start' | 'reset', startedAt?: string) => {
    setWaveOverrides((prev) => {
      const waveStartTimes = { ...prev.waveStartTimes };
      const clearedSet = new Set(prev.clearedDistances);
      let gunStartTime = prev.gunStartTime;
      if (action === 'start' && startedAt) {
        waveStartTimes[distance] = startedAt;
        delete waveStartTimes[`${distance} Free Slots`];
        clearedSet.delete(distance);
        if (!race.gunStartTime && !gunStartTime) {
          gunStartTime = startedAt;
        }
      } else if (action === 'reset') {
        delete waveStartTimes[distance];
        delete waveStartTimes[`${distance} Free Slots`];
        clearedSet.add(distance);
      }
      const next: LocalWaveOverrides = {
        waveStartTimes,
        clearedDistances: [...clearedSet],
        ...(gunStartTime !== undefined ? { gunStartTime } : {}),
      };
      try {
        localStorage.setItem(`racepulse_wave_starts_v1:${race.id}`, JSON.stringify(next));
      } catch {
        // Ignore storage limits.
      }
      return next;
    });
  };
  useEffect(() => {
    if (!can('timing.view')) return;
    let active = true;
    const bootstrapLan = async () => {
      try {
        await authenticatedFetch('/api/lan-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ raceId: race.id }),
        }).catch(() => undefined);
        await authenticatedFetch('/api/bridge/bind-race', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ raceId: race.id }),
        }).catch(() => undefined);
        const res = await authenticatedFetch(`/api/wave-starts?raceId=${encodeURIComponent(race.id)}`, { cache: 'no-store' }).catch(() => null);
        if (active && res?.ok) {
          const payload = await res.json().catch(() => null) as { waveStartTimes?: Record<string, string>; gunStartTime?: string } | null;
          if (payload?.waveStartTimes) {
            setWaveOverrides((prev) => ({
              waveStartTimes: { ...payload.waveStartTimes, ...prev.waveStartTimes },
              clearedDistances: prev.clearedDistances,
              ...(payload.gunStartTime && !prev.gunStartTime ? { gunStartTime: payload.gunStartTime } : prev.gunStartTime ? { gunStartTime: prev.gunStartTime } : {}),
            }));
          }
        }
      } catch {
        // Ignore LAN unavailability when operating purely offline or cloud-only.
      }
    };
    void bootstrapLan();
    const onOnline = () => { void bootstrapLan(); };
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
    };
  }, [can, race.id]);

  const effectiveRace = useMemo<Race>(() => {
    const mergedWaves: Record<string, string> = { ...(race.waveStartTimes || {}), ...waveOverrides.waveStartTimes };
    for (const cleared of waveOverrides.clearedDistances) {
      if (!(race.waveStartTimes && cleared in race.waveStartTimes && waveOverrides.waveStartTimes[cleared] === race.waveStartTimes[cleared])) {
        delete mergedWaves[cleared];
        delete mergedWaves[`${cleared} Free Slots`];
      }
    }
    const nextGun = race.gunStartTime || waveOverrides.gunStartTime;
    return {
      ...race,
      waveStartTimes: mergedWaves,
      ...(nextGun ? { gunStartTime: nextGun } : {}),
    };
  }, [race, waveOverrides]);

  const selectedCheckpoint = orderedCheckpoints.find((checkpoint) => checkpoint.id === selectedCheckpointId);
  const selectedCheckpointIndex = selectedCheckpoint ? orderedCheckpoints.findIndex((checkpoint) => checkpoint.id === selectedCheckpoint.id) : -1;
  const selectedCheckpointType = selectedCheckpoint && selectedCheckpointIndex >= 0
    ? checkpointType(selectedCheckpoint, selectedCheckpointIndex, orderedCheckpoints.length)
    : 'intermediate';
  const checkInCheckpoint = getCheckpointByType(orderedCheckpoints, 'checkin');
  const startCheckpoint = getCheckpointByType(orderedCheckpoints, 'start') || orderedCheckpoints[0];
  const finishCheckpoint = getCheckpointByType(orderedCheckpoints, 'finish') || orderedCheckpoints[orderedCheckpoints.length - 1];

  const { items: rawChipReads, lanConnected } = useDualSync<ChipRead>({
    enabled: !fixtureChipReads && can('timing.view'),
    firestoreQuery: query(collection(db, 'chipReads'), where('raceId', '==', race.id)),
    lanEndpoint: `/api/chip-reads?raceId=${encodeURIComponent(race.id)}`,
    lanResponseKey: 'chipReads',
    queryKey: race.id,
    getId: (r) => r.id,
    getUpdatedAt: (r) => r.createdAt,
  });
  const { pendingCount: pendingScanCount, pendingReads, enqueue: enqueueScan, discard: discardQueuedScan, queueError } = useOfflineScanQueue(race.id);
  const chipReads = useMemo(() => {
    const base = (fixtureChipReads ?? rawChipReads).filter((read) => read.raceId === race.id);
    if (fixtureChipReads || pendingReads.length === 0) return base;
    const merged = new Map<string, ChipRead>();
    for (const r of base) merged.set(r.id, r);
    for (const r of pendingReads) {
      if (r.raceId === race.id && !merged.has(r.id)) merged.set(r.id, r);
    }
    return [...merged.values()];
  }, [fixtureChipReads, rawChipReads, pendingReads, race.id]);

  const [runnerProfiles, setRunnerProfiles] = useState<RunnerProfile[]>(() => fixtureRunners ?? []);
  const [runnerProfilesError, setRunnerProfilesError] = useState('');
  const runnerByChipMap = useMemo(() => {
    const map = new Map<string, RunnerProfile>();
    for (const runner of runnerProfiles) {
      const chipKey = normalizeScanValue(runner.chipId || '');
      if (chipKey && !map.has(chipKey)) map.set(chipKey, runner);
    }
    return map;
  }, [runnerProfiles]);
  const runnerByBibMap = useMemo(() => {
    const map = new Map<string, RunnerProfile>();
    for (const runner of runnerProfiles) {
      const bibKey = normalizeScanValue(runner.bibNumber);
      if (bibKey && !map.has(bibKey)) map.set(bibKey, runner);
    }
    return map;
  }, [runnerProfiles]);
  useEffect(() => {
    if (!race.completedAt) return;
    setScannerArmed(false);
    setArmStartOnEnter(false);
  }, [race.completedAt]);
  useEffect(() => {
    if (fixtureRunners) {
      setRunnerProfiles(fixtureRunners);
      setRunnerProfilesError('');
      return;
    }
    const q = query(collection(db, 'runners'), where('raceId', '==', race.id));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: RunnerProfile[] = [];
      snapshot.forEach((docSnap) => list.push(docSnap.data() as RunnerProfile));
      setRunnerProfiles(list);
      setRunnerProfilesError('');
    }, (error) => {
      console.warn('Runner profiles listener failed:', error.message);
      setRunnerProfilesError(error.message);
    });
    return () => unsubscribe();
  }, [race.id, fixtureRunners]);

  const results = useMemo(
    () => computeResults(effectiveRace.checkpoints, chipReads, runnerProfiles, effectiveRace.ageCategories || [], effectiveRace),
    [effectiveRace, chipReads, runnerProfiles]
  );

  const checkpointLabel = (id: string) => orderedCheckpoints.find((c) => c.id === id)?.label || id;
  const checkInCount = checkInCheckpoint ? new Set(chipReads.filter((read) => read.checkpointId === checkInCheckpoint.id).map((read) => read.bibNumber)).size : 0;
  const finishedCount = results.filter((result) => !!result.finishTime && !result.disqualified).length;
  const isRaceCompleted = !!effectiveRace.completedAt;
  const hasWaveStarted = Object.keys(effectiveRace.waveStartTimes || {}).length > 0 || !!effectiveRace.gunStartTime;
  // Pre-race chip tests must never leak into the public leaderboard. Timing
  // becomes publishable only after an official wave start, or after the
  // organizer explicitly finishes the race.
  const canPublishResults = isRaceCompleted || hasWaveStarted;
  const publicLeaders = useMemo<PublicLeaderboardEntry[]>(() => {
    const divisions = [...new Set(results.filter((result) => result.finishTime && result.rank).map((result) => runnerDivisionLabel(result.runnerProfile)))];
    return divisions.flatMap((division) => results
      .filter((result) => runnerDivisionLabel(result.runnerProfile) === division && result.finishTime && result.rank)
      .slice(0, 5)
      .map((result) => ({
        bibNumber: result.bibNumber,
        fullName: runnerTimingName(result.runnerProfile, result.bibNumber),
        ...(result.runnerProfile?.isFreeSlot ? { isFreeSlot: true } : {}),
        distance: division,
        rank: result.rank!,
        overallRank: result.overallRank ?? result.rank,
        ...(result.categoryRank ? { categoryRank: result.categoryRank } : {}),
        ...(result.categoryLabel ? { categoryLabel: result.categoryLabel } : {}),
        ...(result.specialAgeAwards?.length ? { specialAgeAwards: result.specialAgeAwards } : {}),
        ...(result.timingMethod ? { timingMethod: result.timingMethod } : {}),
        ...(result.sequenceStartTime ? { sequenceStartTime: result.sequenceStartTime } : {}),
        ...(result.chipTime ? { chipTime: result.chipTime } : {}),
        ...(result.gunTime ? { gunTime: result.gunTime } : {}),
        finishTime: result.finishTime!,
          finishReviewRequired: !!result.finishReviewRequired,
      })));
  }, [results]);
  const publicOfficialResults = useMemo<PublicLeaderboardEntry[]>(() => results
    .filter((result) => result.finishTime && result.rank)
    .map((result) => ({
      bibNumber: result.bibNumber,
      fullName: runnerTimingName(result.runnerProfile, result.bibNumber),
      ...(result.runnerProfile?.isFreeSlot ? { isFreeSlot: true } : {}),
        distance: runnerDivisionLabel(result.runnerProfile),
        rank: result.rank!,
        overallRank: result.overallRank ?? result.rank,
        ...(result.categoryRank ? { categoryRank: result.categoryRank } : {}),
        ...(result.categoryLabel ? { categoryLabel: result.categoryLabel } : {}),
        ...(result.specialAgeAwards?.length ? { specialAgeAwards: result.specialAgeAwards } : {}),
        ...(result.timingMethod ? { timingMethod: result.timingMethod } : {}),
        ...(result.sequenceStartTime ? { sequenceStartTime: result.sequenceStartTime } : {}),
        ...(result.chipTime ? { chipTime: result.chipTime } : {}),
        ...(result.gunTime ? { gunTime: result.gunTime } : {}),
        finishTime: result.finishTime!,
          finishReviewRequired: !!result.finishReviewRequired,
    }))
    .sort((a, b) => a.distance.localeCompare(b.distance) || a.rank - b.rank), [results]);

  // The operator normally stays on this screen during the race. Publish this
  // compact, public-safe official result record after each scan, even when a
  // livestream is disabled. Runner status and certificates rely on it; raw
  // chip reads remain private to operators and the individual runner.
  useEffect(() => {
    // A completed race is a locked, published record. In particular, an old
    // timing-console tab may still hold an offline/stale snapshot; it must
    // never overwrite the reviewed final leaderboard after the race closes.
    // `finishRace` is the one deliberate publish at completion time.
    if (isRaceCompleted || !can('results.publish')) return;

    const timeout = window.setTimeout(() => {
      const publicStats = buildPublicRaceStats({
        race: effectiveRace,
        raceRunners: runnerProfiles,
        chipReads,
        completed: isRaceCompleted,
        canPublishTiming: canPublishResults,
      });
      const leaders = canPublishResults ? publicLeaders : [];
      let officialResults = canPublishResults ? [...publicOfficialResults] : [];
      let officialResultsTruncated = false;

      const buildPayload = (updatedAt: string): PublicLiveResults => ({
        raceId: effectiveRace.id,
        raceName: effectiveRace.name,
        updatedAt,
        status: isRaceCompleted ? 'completed' : hasWaveStarted ? 'live' : 'upcoming',
        totalRegistered: runnerProfiles.length,
        totalStarted: new Set(chipReads.filter((read) => read.checkpointId === startCheckpoint?.id).map((read) => read.bibNumber)).size,
        totalFinished: finishedCount,
        leaders,
        officialResults,
        ...(officialResultsTruncated ? { officialResultsTruncated: true } : {}),
        publicStats,
      });

      const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
      const measureBytes = (obj: PublicLiveResults) => {
        const json = JSON.stringify(obj);
        return encoder ? encoder.encode(json).length : json.length;
      };
      let summary = buildPayload(new Date().toISOString());
      while (measureBytes(summary) > 850_000 && officialResults.length > 0) {
        const nextLen = Math.max(0, Math.floor(officialResults.length * 0.85) - 1);
        officialResults = officialResults.slice(0, nextLen);
        officialResultsTruncated = true;
        summary = buildPayload(summary.updatedAt);
      }

      const digest = JSON.stringify(buildPayload('stable'));
      if (digest === lastPublishedDigestRef.current) return;
      lastPublishedDigestRef.current = digest;

      setDoc(doc(db, 'liveResults', effectiveRace.id), summary).catch((error) => {
        console.warn('Public live leaderboard publish skipped:', error.message);
      });
    }, 1500);
    return () => window.clearTimeout(timeout);
  }, [canPublishResults, chipReads, finishedCount, hasWaveStarted, isRaceCompleted, publicLeaders, publicOfficialResults, effectiveRace, runnerProfiles, runnerProfiles.length, startCheckpoint?.id]);

  const actionLabel = selectedCheckpointType === 'checkin'
    ? 'Check In Runner'
    : selectedCheckpointType === 'start'
      ? 'Record Start'
      : selectedCheckpointType === 'finish'
        ? 'Record Finish'
        : 'Record Split';
  const stationName = selectedCheckpointType === 'checkin'
    ? 'Check-in'
    : selectedCheckpointType === 'start'
      ? 'Start'
      : selectedCheckpointType === 'finish'
        ? 'Finish'
        : checkpointLabel(selectedCheckpointId);
  const requiresArmingConfirmation = selectedCheckpointType === 'start' || selectedCheckpointType === 'finish';

  const armAutomaticScanner = async () => {
    if (scanSource !== 'vf787p') {
      scanInputRef.current?.focus();
      setFeedback({ type: 'success', text: 'Keyboard scanner is ready. Scan the bib or chip, then press Enter to record.' });
      return;
    }
    if (requiresArmingConfirmation) {
      const approved = await confirm({
        title: `Arm RFID ${stationName}?`,
        message: `Any assigned tag read from this moment will be recorded as ${stationName}.`,
        confirmLabel: `Arm ${stationName}`,
        cancelLabel: 'Cancel',
      });
      if (!approved) return;
    }
    setScannerArmed(true);
    setFeedback({ type: 'success', text: `RFID ${stationName} scanner armed. Assigned chips will now record automatically.` });
  };

  useEffect(() => {
    if (mode !== 'record') return;
    const handleShortcuts = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (event.key === 'F2') {
        event.preventDefault();
        scanInputRef.current?.focus();
      } else if (event.key === 'F4' && can('timing.scan')) {
        event.preventDefault();
        setFeedback(null);
        setShowScanModal(true);
      }
    };
    window.addEventListener('keydown', handleShortcuts);
    return () => window.removeEventListener('keydown', handleShortcuts);
  }, [can, mode]);

  const pauseAutomaticScanner = () => {
    setScannerArmed(false);
    setFeedback({ type: 'warning', text: `RFID ${stationName} scanner paused. Manual bib entry and camera scanning remain available.` });
  };

  // Moving to another station, switching capture hardware, or closing timing
  // pauses automatic RFID input. Switching inspection tabs keeps an armed mat active.
  useEffect(() => {
    setScannerArmed(false);
  }, [selectedCheckpointId, scanSource, race.completedAt]);

  useEffect(() => {
    if (!armStartOnEnter || mode !== 'record' || selectedCheckpointType !== 'start' || scanSource !== 'vf787p') return;
    setScannerArmed(true);
    setArmStartOnEnter(false);
    setFeedback({ type: 'success', text: 'Official gun time saved. Start RFID scanner is armed and ready for runner chips.' });
  }, [armStartOnEnter, mode, scanSource, selectedCheckpointType]);

  // Keep a keyboard-wedge RFID reader ready after every scan. This also makes
  // the manual fallback quick: operators can simply type a known bib and Enter.
  useEffect(() => {
    if (mode === 'record' && scanSource === 'keyboard') scanInputRef.current?.focus();
  }, [mode, scanSource, selectedCheckpointId]);

  const openStartScanner = (distance: string) => {
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'This race is already finished. Reopen timing first if you need to make a correction.' });
      return;
    }
    if (!startCheckpoint) {
      setFeedback({ type: 'error', text: 'This race has no Start checkpoint configured yet.' });
      return;
    }
    setBibInput('');
    setScanSource('vf787p');
    setArmStartOnEnter(true);
    setSelectedCheckpointId(startCheckpoint.id);
    setMode('record');
    setFeedback({ type: 'success', text: `${distance} gun started. Opening and arming the Start RFID station…` });
  };

  const submitRead = async (scanRaw: string, overrideTimestamp?: string, source: 'keyboard' | 'vf787p' | 'camera' = 'keyboard', bridgeEvent?: RfidBridgeEvent) => {
    if (!can('timing.scan') || (source === 'keyboard' && !can('timing.manual'))) { setFeedback({ type: 'error', text: 'Recording is disabled for your account.' }); return false; }
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'Race timing is closed. Reopen timing first before recording another scan.' });
      return false;
    }
    if (!selectedCheckpointId || !selectedCheckpoint) {
      setFeedback({ type: 'error', text: 'Select a checkpoint first.' });
      return false;
    }
    const scannedValue = normalizeScanValue(scanRaw);
    if (!scannedValue) {
      setFeedback({ type: 'error', text: 'Scan an RFID chip or enter a bib number.' });
      return false;
    }

    // A scan can be either the tag EPC/chip ID (normal race-day path) or a
    // registered bib number (safe manual fallback). Unknown bridge EPCs are
    // held in the Unmatched RFID queue with their exact timestamp so no
    // crossing is ever lost silently.
    const matchedRunner = runnerByChipMap.get(scannedValue) || runnerByBibMap.get(scannedValue);
    if (!matchedRunner) {
      if (source === 'vf787p' && bridgeEvent) {
        const unmatchedEntry: UnmatchedRfidEntry = {
          id: bridgeEvent.id,
          epc: bridgeEvent.epc || scannedValue,
          antenna: bridgeEvent.antenna,
          timestamp: overrideTimestamp || bridgeEvent.timestamp || new Date().toISOString(),
          receivedAt: bridgeEvent.receivedAt || new Date().toISOString(),
          checkpointId: selectedCheckpointId,
          checkpointLabel: checkpointLabel(selectedCheckpointId),
          ...(bridgeEvent.bridgeEventId ? { bridgeEventId: bridgeEvent.bridgeEventId } : {}),
          ...(bridgeEvent.readerSequence !== undefined ? { readerSequence: bridgeEvent.readerSequence } : {}),
          ...(bridgeEvent.monotonicTicks ? { monotonicTicks: bridgeEvent.monotonicTicks } : {}),
          ...(bridgeEvent.monotonicFrequency ? { monotonicFrequency: bridgeEvent.monotonicFrequency } : {}),
          ...(bridgeEvent.clockSource ? { clockSource: bridgeEvent.clockSource } : {}),
        };
        setUnmatchedEpcs((prev) => {
          if (prev.some((item) => item.id === unmatchedEntry.id)) return prev;
          return [unmatchedEntry, ...prev].slice(0, 200);
        });
        setFeedback({ type: 'warning', text: `Unmatched RFID tag "${unmatchedEntry.epc}" saved to queue at original crossing time.` });
        return true;
      }
      setFeedback({ type: 'error', text: `No assigned runner matches "${scannedValue}". Assign the chip first, or check the bib.` });
      setBibInput('');
      if (scanSource === 'keyboard') scanInputRef.current?.focus();
      return false;
    }

    const scannedChip = !!matchedRunner.chipId && normalizeScanValue(matchedRunner.chipId) === scannedValue;
    const bibNumber = matchedRunner.bibNumber;
    const bibKey = normalizeScanValue(bibNumber);
    // Check-in is attendance only. A runner who reaches the start without
    // visiting the desk must still be timed normally; showing this explicitly
    // reassures the operator instead of making them stop the start-line flow.
    const runnerCheckedIn = !!checkInCheckpoint && chipReads.some((read) =>
      normalizeScanValue(read.bibNumber) === bibKey && read.checkpointId === checkInCheckpoint.id
    );
    // Each distance may leave at a different time. A legacy/shared gun time
    // remains the fallback so older races still work exactly as before.
    const entryResult = results.find((result) => normalizeScanValue(result.bibNumber) === bibKey);
    if (matchedRunner.startsAfterBib && selectedCheckpointType !== 'checkin' && !entryResult?.sequenceStartTime) {
      setFeedback({ type: 'warning', text: `Bib #${matchedRunner.bibNumber} must wait for bib #${matchedRunner.startsAfterBib} to finish its previous entry.` });
      return false;
    }
    const waveStartTime = matchedRunner.startsAfterBib ? entryResult?.sequenceStartTime
      : getWaveStartTime(effectiveRace, matchedRunner.distance, runnerEntryCategory(matchedRunner));
    if (matchedRunner.startsAfterBib && selectedCheckpointType !== 'checkin' && overrideTimestamp
      && waveStartTime && Date.parse(overrideTimestamp) < Date.parse(waveStartTime)) {
      setFeedback({ type: 'warning', text: 'This scan cannot precede the previous entry’s finish.' });
      return false;
    }
    const cutoffDeadline = selectedCheckpoint.cutoffMinutes && waveStartTime
      ? new Date(new Date(waveStartTime).getTime() + selectedCheckpoint.cutoffMinutes * 60_000)
      : undefined;
    const scanKey = `${bibKey}|${selectedCheckpointId}`;
    const nowMs = Date.now();
    const lastScanAt = lastRecordedByKeyRef.current.get(scanKey) ?? 0;
    // UHF readers and camera bursts can report the same tag repeatedly.
    if (nowMs - lastScanAt < 5000 && !bridgeEvent?.id) {
      setFeedback({ type: 'warning', text: `Duplicate scan: bib #${bibNumber} was just recorded at ${checkpointLabel(selectedCheckpointId)}. No new read was saved.` });
      setBibInput('');
      if (scanSource === 'keyboard') scanInputRef.current?.focus();
      return false;
    }

    // Check-in, Start and Finish are one-time stations. Unlike intermediate
    // lap splits, a later duplicate here would only create operator confusion,
    // so stop it and show exactly when the first valid read was recorded.
    const latestDequeueRead = chipReads
      .filter((read) => normalizeScanValue(read.bibNumber) === bibKey && read.checkpointId === '__dequeue__')
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
    const latestRestoreRead = chipReads
      .filter((read) => normalizeScanValue(read.bibNumber) === bibKey && read.checkpointId === '__restore__')
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
    const activeDequeueAt = latestDequeueRead
      && (!latestRestoreRead || new Date(latestDequeueRead.timestamp).getTime() > new Date(latestRestoreRead.timestamp).getTime())
      ? new Date(latestDequeueRead.timestamp).getTime()
      : 0;
    const priorRead = chipReads.find((read) =>
      normalizeScanValue(read.bibNumber) === bibKey
      && read.checkpointId === selectedCheckpointId
      && !(selectedCheckpointType === 'finish' && activeDequeueAt > 0 && new Date(read.timestamp).getTime() <= activeDequeueAt)
    );
    const isOneTimeStation = ['checkin', 'start', 'finish'].includes(selectedCheckpointType);
    if (isOneTimeStation && !priorRead && activeDequeueAt > 0 && selectedCheckpointType === 'finish') {
      inSessionRecordedKeysRef.current.delete(scanKey);
    }
    if ((priorRead || (isOneTimeStation && inSessionRecordedKeysRef.current.has(scanKey))) && isOneTimeStation) {
      if (priorRead) {
        setFeedback({ type: 'warning', text: `Duplicate scan: bib #${bibNumber} already has a ${checkpointLabel(selectedCheckpointId)} record at ${formatClockTime(priorRead.timestamp)}. No new read was saved.` });
      }
      setBibInput('');
      if (scanSource === 'keyboard') scanInputRef.current?.focus();
      return false;
    }

    setRecording(true);
    setFeedback(null);
    try {
      const nowIso = new Date().toISOString();
      const recordedTimestamp = overrideTimestamp || nowIso;
      const lateForCutoff = !!cutoffDeadline && new Date(recordedTimestamp).getTime() > cutoffDeadline.getTime();
      const readId = buildChipReadId({
        raceId: race.id,
        bibNumber,
        checkpointId: selectedCheckpointId,
        uniqueSuffix: bridgeEvent?.id || String(Date.now()),
      });
      const record: ChipRead = {
        id: readId,
        raceId: race.id,
        bibNumber,
        ...(scannedChip ? { chipId: matchedRunner.chipId } : {}),
        checkpointId: selectedCheckpointId,
        timestamp: recordedTimestamp,
        ...(bridgeEvent ? { bridgeEventId: bridgeEvent.id, antenna: bridgeEvent.antenna, clockSource: bridgeEvent.clockSource || 'bridge-receipt',
          ...(bridgeEvent.readerSequence !== undefined ? { readerSequence: bridgeEvent.readerSequence } : {}),
          ...(bridgeEvent.monotonicTicks ? { monotonicTicks: bridgeEvent.monotonicTicks } : {}),
          ...(bridgeEvent.monotonicFrequency ? { monotonicFrequency: bridgeEvent.monotonicFrequency } : {}) } : {}),
        source: source === 'vf787p' ? 'rfid-bridge' : 'manual',
        recordedBy: uid,
        createdAt: nowIso,
      };

      // Synchronous claim before enqueue prevents rapid burst duplicates.
      lastRecordedByKeyRef.current.set(scanKey, nowMs);
      if (isOneTimeStation) {
        inSessionRecordedKeysRef.current.add(scanKey);
      }
      // Persist locally first, then sync in the background. This keeps the
      // station fast even when mobile data drops or the cloud is unreachable.
      enqueueScan(record);

      const queuedOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      const skippedCheckInNote = selectedCheckpointType === 'start' && !runnerCheckedIn
        ? ' • no check-in (allowed)'
        : '';
      const gunFallbackNote = selectedCheckpointType === 'finish' && matchedRunner.startsAfterBib
        ? ` • timed from bib #${matchedRunner.startsAfterBib}'s finish`
        : selectedCheckpointType === 'finish'
        && !chipReads.some((read) => normalizeScanValue(read.bibNumber) === bibKey && read.checkpointId === startCheckpoint?.id)
        && waveStartTime
        ? ' • official gun-time fallback'
        : '';
      setFeedback({ type: 'success', text: `${queuedOffline ? 'Saved to device queue' : 'Recorded'} ${runnerTimingName(matchedRunner)}${matchedRunner.isFreeSlot ? '' : ` • bib ${bibNumber}`} @ ${checkpointLabel(selectedCheckpointId)}${skippedCheckInNote}${gunFallbackNote}${lateForCutoff ? ' • AFTER CUTOFF' : ''}` });
      announceSuccessfulScan();
      setBibInput('');
      if (scanSource === 'keyboard') scanInputRef.current?.focus();
      return true;
    } finally {
      setRecording(false);
    }
  };

  // The reader bridge sends raw EPC sightings to the local RacePulse server.
  // Keep polling while armed (including when checking Rankings or Roll Call tabs),
  // advancing the monotonic afterSeq cursor only after durable local enqueue.
  useEffect(() => {
    submitReadRef.current = submitRead;
  }, [submitRead]);

  useEffect(() => {
    if (!selectedCheckpointId || scanSource !== 'vf787p' || !scannerArmed || isRaceCompleted) {
      setBridgeEndpointReady(false);
      return;
    }

    let active = true;
    let polling = false;
    let timerId: number | null = null;
    let consecutiveFailures = 0;
    const seqStorageKey = `racepulse_bridge_seq_v1:${race.id}:${selectedCheckpointId}`;
    let afterSeq: number | null = null;
    if (typeof sessionStorage !== 'undefined') {
      const saved = sessionStorage.getItem(seqStorageKey);
      if (saved !== null && /^\d+$/.test(saved)) {
        afterSeq = Number(saved);
      }
    }
    setBridgeEndpointReady(false);

    const saveSeqCursor = (nextSeq: number) => {
      afterSeq = nextSeq;
      if (typeof sessionStorage !== 'undefined') {
        try {
          sessionStorage.setItem(seqStorageKey, String(nextSeq));
        } catch {
          // Ignore storage quota issues.
        }
      }
    };

    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => { void pollBridge(); }, delayMs);
    };

    const pollBridge = async () => {
      if (!active || polling) return;
      polling = true;
      const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      let nextDelay = isHidden ? 1200 : 400;
      try {
        if (afterSeq === null) {
          const headRes = await authenticatedFetch(
            `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&headOnly=1`,
            { cache: 'no-store' },
          );
          const headCt = headRes.headers.get('content-type') || '';
          if (!headRes.ok || !headCt.includes('application/json')) {
            consecutiveFailures += 1;
            if (active) setBridgeEndpointReady(false);
            nextDelay = computeBackoffMs(consecutiveFailures - 1, {
              baseMs: 1000,
              maxMs: 30_000,
              jitterRatio: 0.2,
              retryAfterSec: headRes.status === 429 ? parseRetryAfterSeconds(headRes) : 0,
            });
            return;
          }
          const headPayload = await headRes.json() as { latestSeq?: number };
          saveSeqCursor(Number.isFinite(Number(headPayload.latestSeq)) ? Number(headPayload.latestSeq) : 0);
        }

        const response = await authenticatedFetch(
          `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&afterSeq=${encodeURIComponent(String(afterSeq ?? 0))}`,
          { cache: 'no-store' },
        );
        const contentType = response.headers.get('content-type') || '';
        if (!response.ok || !contentType.includes('application/json')) {
          consecutiveFailures += 1;
          if (active) setBridgeEndpointReady(false);
          const retryAfter = response.status === 429
            ? parseRetryAfterSeconds(response)
            : response.status === 401 || response.status === 403
              ? 30
              : 0;
          nextDelay = computeBackoffMs(consecutiveFailures - 1, {
            baseMs: 1000,
            maxMs: 30_000,
            jitterRatio: 0.2,
            retryAfterSec: retryAfter,
          });
          return;
        }
        const payload = await response.json() as { events?: RfidBridgeEvent[]; latestSeq?: number };
        if (!active) return;
        consecutiveFailures = 0;
        setBridgeEndpointReady(true);

        for (const event of payload.events || []) {
          const eventSeq = Number(event.serverSeq);
          if (processedBridgeEventsRef.current.has(event.id)) {
            if (Number.isFinite(eventSeq) && eventSeq > (afterSeq ?? 0)) saveSeqCursor(eventSeq);
            continue;
          }
          await submitReadRef.current(event.epc, event.timestamp, 'vf787p', event);
          // Only acknowledge after validation and durable local enqueue.
          processedBridgeEventsRef.current.add(event.id);
          if (Number.isFinite(eventSeq) && eventSeq > (afterSeq ?? 0)) {
            saveSeqCursor(eventSeq);
          }
        }
      } catch {
        consecutiveFailures += 1;
        if (active) setBridgeEndpointReady(false);
        nextDelay = computeBackoffMs(consecutiveFailures - 1, {
          baseMs: 1000,
          maxMs: 30_000,
          jitterRatio: 0.2,
        });
      } finally {
        polling = false;
        scheduleNext(nextDelay);
      }
    };

    void pollBridge();
    return () => {
      active = false;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [race.id, scanSource, selectedCheckpointId, scannerArmed, isRaceCompleted]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitRead(bibInput, undefined, 'keyboard');
  };

  const [recentlyDequeued, setRecentlyDequeued] = useState<DequeuedFinisherRecord[]>([]);
  const [busyFinisherBib, setBusyFinisherBib] = useState<string | null>(null);

  const deleteChipReadEverywhere = async (readId: string) => {
    discardQueuedScan(readId);
    await deleteDoc(doc(db, 'chipReads', readId));
    void authenticatedFetch(`/api/chip-reads/${encodeURIComponent(readId)}`, { method: 'DELETE' }).catch(() => undefined);
  };

  const undoTimingRead = async (read: ChipRead) => {
    if (!authority && !can('timing.correct')) return;
    const stationLabel = checkpointLabel(read.checkpointId);
    const runner = runnerProfiles.find((profile) => profile.bibNumber === read.bibNumber);
    const runnerLabel = runner ? runnerTimingName(runner) : `Bib ${read.bibNumber}`;
    const approved = await confirm({
      title: `Remove ${stationLabel} scan for Bib #${read.bibNumber}?`,
      message: `Removes the ${stationLabel} read for ${runnerLabel} recorded at ${formatClockTime(read.timestamp)}. Other checkpoint splits for this runner stay intact.`,
      confirmLabel: 'Remove scan',
      cancelLabel: 'Keep scan',
      destructive: true,
    });
    if (!approved) return;

    try {
      await deleteChipReadEverywhere(read.id);
      setFeedback({ type: 'success', text: `Removed ${stationLabel} read for ${runnerLabel} • bib ${read.bibNumber}.` });
      notify({
        tone: 'info',
        title: `Removed ${stationLabel} scan`,
        message: `${runnerLabel} (Bib #${read.bibNumber}) removed from ${stationLabel}.`,
      });
    } catch (error: any) {
      setFeedback({ type: 'error', text: error.message || 'Could not remove this timing read.' });
    }
  };

  const canManageFinishers = authority || can('timing.correct') || (can('timing.scan') && !isRaceCompleted);

  const dequeueFinisher = async (result: RunnerResult) => {
    if (!canManageFinishers || !finishCheckpoint) return;
    const bibNumber = result.bibNumber;
    const runnerName = runnerTimingName(result.runnerProfile, bibNumber);
    const division = runnerDivisionLabel(result.runnerProfile);
    const finishReads = chipReads.filter(
      (read) => read.bibNumber === bibNumber && read.checkpointId === finishCheckpoint.id,
    );
    const controlReads = chipReads.filter(
      (read) => read.bibNumber === bibNumber && ['__dq__', '__reinstate__', '__dequeue__', '__restore__'].includes(read.checkpointId),
    );

    setBusyFinisherBib(bibNumber);
    try {
      if (finishReads.length > 0) {
        setRecentlyDequeued((current) => [
          {
            bibNumber,
            runnerName,
            division,
            finishTime: result.finishTime,
            reads: finishReads,
            dequeuedAt: new Date().toISOString(),
          },
          ...current.filter((item) => item.bibNumber !== bibNumber),
        ].slice(0, 12));
      }

      if (authority || can('timing.correct')) {
        for (const read of [...finishReads, ...controlReads]) {
          await deleteChipReadEverywhere(read.id);
        }
      } else if (can('timing.scan') && !isRaceCompleted) {
        const markerIso = nextControlTimestamp([...finishReads, ...controlReads]);
        const dequeueMarker: ChipRead = {
          id: safeControlReadId('deq', race.id, `${bibNumber}_${Date.now()}`),
          raceId: race.id,
          bibNumber,
          checkpointId: '__dequeue__',
          timestamp: markerIso,
          source: 'manual',
          recordedBy: uid,
          createdAt: markerIso,
        };
        enqueueScan(dequeueMarker);
      }

      if (race.disqualifiedBibs?.[bibNumber] !== undefined || race.disqualifiedBibs?.[bibNumber.toUpperCase()] !== undefined) {
        const nextDq = { ...(race.disqualifiedBibs || {}) };
        delete nextDq[bibNumber];
        delete nextDq[bibNumber.toUpperCase()];
        void updateDoc(doc(db, 'races', race.id), { disqualifiedBibs: nextDq }).catch(() => undefined);
      }

      notify({
        tone: 'info',
        title: `Dequeued Bib #${bibNumber}`,
        message: `${runnerName} (${division}) removed from finishers and returned to active course status.`,
      });
    } catch (error: any) {
      notify({
        tone: 'error',
        title: 'Could not dequeue finisher',
        message: error.message || 'Check your connection and timing permissions.',
      });
    } finally {
      setBusyFinisherBib(null);
    }
  };

  const restoreDequeuedFinisher = async (entry: DequeuedFinisherRecord) => {
    if (!canManageFinishers) return;
    setBusyFinisherBib(entry.bibNumber);
    try {
      const dequeueMarkers = chipReads.filter(
        (read) => read.bibNumber === entry.bibNumber && read.checkpointId === '__dequeue__',
      );
      if (authority || can('timing.correct')) {
        for (const marker of dequeueMarkers) {
          await deleteChipReadEverywhere(marker.id);
        }
      } else if (dequeueMarkers.length > 0 && !isRaceCompleted && can('timing.scan')) {
        const restoreIso = nextControlTimestamp(dequeueMarkers);
        enqueueScan({
          id: safeControlReadId('rst', race.id, `${entry.bibNumber}_${Date.now()}`),
          raceId: race.id,
          bibNumber: entry.bibNumber,
          checkpointId: '__restore__',
          timestamp: restoreIso,
          source: 'manual',
          recordedBy: uid,
          createdAt: restoreIso,
        });
      }

      const existingIds = new Set(chipReads.map((read) => read.id));
      for (const read of entry.reads) {
        if (existingIds.has(read.id)) continue;
        const restoredRead: ChipRead = {
          ...read,
          recordedBy: uid,
        };
        if (!isRaceCompleted && can('timing.scan')) {
          enqueueScan(restoredRead);
        } else {
          await setDoc(doc(db, 'chipReads', restoredRead.id), restoredRead);
          void authenticatedFetch('/api/chip-reads', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(restoredRead),
          }).catch(() => undefined);
        }
      }
      setRecentlyDequeued((current) => current.filter((item) => item.bibNumber !== entry.bibNumber));
      notify({
        tone: 'success',
        title: `Restored Bib #${entry.bibNumber}`,
        message: `${entry.runnerName} returned to ${entry.division} rankings.`,
      });
    } catch (error: any) {
      notify({
        tone: 'error',
        title: 'Could not restore finish scan',
        message: error.message || 'Reopen race timing first if the event is locked.',
      });
    } finally {
      setBusyFinisherBib(null);
    }
  };

  const disqualifyFinisher = async (result: RunnerResult, reason: string) => {
    if (!canManageFinishers) return;
    const bibNumber = result.bibNumber;
    const runnerName = runnerTimingName(result.runnerProfile, bibNumber);
    const division = runnerDivisionLabel(result.runnerProfile);
    const cleanReason = (reason.trim() || 'Invalidated by race official').slice(0, 120);

    setBusyFinisherBib(bibNumber);
    try {
      const existingControls = chipReads.filter(
        (read) => read.bibNumber === bibNumber && ['__dq__', '__reinstate__', '__dequeue__', '__restore__'].includes(read.checkpointId),
      );
      const markerIso = nextControlTimestamp(existingControls);
      const dqRecord: ChipRead = {
        id: safeControlReadId('dq', race.id, `${bibNumber}_${Date.now()}`),
        raceId: race.id,
        bibNumber,
        chipId: cleanReason,
        checkpointId: '__dq__',
        timestamp: markerIso,
        source: 'manual',
        recordedBy: uid,
        createdAt: markerIso,
      };

      const reinstateReads = existingControls.filter((read) => read.checkpointId === '__reinstate__');
      if (authority || can('timing.correct')) {
        for (const read of reinstateReads) {
          await deleteChipReadEverywhere(read.id);
        }
      }

      let persisted = false;
      if (!isRaceCompleted && can('timing.scan')) {
        enqueueScan(dqRecord);
        persisted = true;
      }

      const nextDq = { ...(race.disqualifiedBibs || {}), [bibNumber]: cleanReason };
      if (persisted) {
        void updateDoc(doc(db, 'races', race.id), { disqualifiedBibs: nextDq }).catch(() => undefined);
      } else {
        await updateDoc(doc(db, 'races', race.id), { disqualifiedBibs: nextDq });
      }

      notify({
        tone: 'info',
        title: `Bib #${bibNumber} marked DQ`,
        message: `${runnerName} (${division}) excluded from official rankings: ${cleanReason}.`,
      });
    } catch (error: any) {
      notify({
        tone: 'error',
        title: 'Could not disqualify finisher',
        message: error.message || 'Reopen timing or verify your timing permissions.',
      });
    } finally {
      setBusyFinisherBib(null);
    }
  };

  const reinstateFinisher = async (result: RunnerResult) => {
    if (!canManageFinishers) return;
    const bibNumber = result.bibNumber;
    const runnerName = runnerTimingName(result.runnerProfile, bibNumber);
    const division = runnerDivisionLabel(result.runnerProfile);

    setBusyFinisherBib(bibNumber);
    try {
      const dqReads = chipReads.filter(
        (read) => read.bibNumber === bibNumber && read.checkpointId === '__dq__',
      );
      let persisted = false;
      if (authority || can('timing.correct')) {
        for (const read of dqReads) {
          await deleteChipReadEverywhere(read.id);
        }
        persisted = dqReads.length > 0;
      } else if (!isRaceCompleted && can('timing.scan')) {
        const markerIso = nextControlTimestamp(dqReads);
        enqueueScan({
          id: safeControlReadId('rein', race.id, `${bibNumber}_${Date.now()}`),
          raceId: race.id,
          bibNumber,
          checkpointId: '__reinstate__',
          timestamp: markerIso,
          source: 'manual',
          recordedBy: uid,
          createdAt: markerIso,
        });
        persisted = true;
      }

      if (race.disqualifiedBibs?.[bibNumber] !== undefined || race.disqualifiedBibs?.[bibNumber.toUpperCase()] !== undefined) {
        const nextDq = { ...(race.disqualifiedBibs || {}) };
        delete nextDq[bibNumber];
        delete nextDq[bibNumber.toUpperCase()];
        if (persisted) {
          void updateDoc(doc(db, 'races', race.id), { disqualifiedBibs: nextDq }).catch(() => undefined);
        } else {
          await updateDoc(doc(db, 'races', race.id), { disqualifiedBibs: nextDq });
        }
      }

      notify({
        tone: 'success',
        title: `Reinstated Bib #${bibNumber}`,
        message: `${runnerName} restored to official ${division} rankings.`,
      });
    } catch (error: any) {
      notify({
        tone: 'error',
        title: 'Could not reinstate finisher',
        message: error.message || 'Check your connection and timing permissions.',
      });
    } finally {
      setBusyFinisherBib(null);
    }
  };

  const handleQrScan = async (text: string): Promise<boolean> => {
    let bib = text.trim();
    if (bib.startsWith('RPCHIPv1|')) {
      const parts = bib.split('|');
      if (parts[1] !== race.id) {
        setFeedback({ type: 'error', text: 'This bib QR belongs to a different race.' });
        return false;
      }
      bib = parts[2] || '';
    } else if (bib.startsWith('RXPv2|')) {
      bib = bib.split('|')[3] || ''; // fall back to the engraving ticket's bib field
    }
    if (!bib) return false;
    return submitRead(bib, undefined, 'camera');
  };

  const searchResults = useMemo(() => {
    const term = normalizeScanValue(runnerSearch);
    if (!term) return [];
    return runnerProfiles
      .filter((runner) => runner.isFreeSlot
        ? normalizeScanValue(runner.bibNumber).includes(term) || normalizeScanValue(runner.chipId || '').includes(term)
        : normalizeScanValue(runner.fullName).includes(term)
          || normalizeScanValue(runner.bibNumber).includes(term)
          || normalizeScanValue(runner.chipId || '').includes(term))
      .sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }))
      .slice(0, 8);
  }, [runnerProfiles, runnerSearch]);

  // Manual timing staff often only know part of a bib number. Show a small,
  // tap-friendly match list before they record the split so they can verify
  // the runner's name and distance instead of timing the wrong bib by typo.
  const bibSuggestions = useMemo(() => {
    const term = normalizeScanValue(bibInput);
    if (!term || scanSource !== 'keyboard') return [];
    return runnerProfiles
      .filter((runner) => runner.isFreeSlot
        ? normalizeScanValue(runner.bibNumber).includes(term)
        : normalizeScanValue(runner.bibNumber).includes(term)
          || normalizeScanValue(runner.fullName).includes(term))
      .sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }))
      .slice(0, 6);
  }, [bibInput, runnerProfiles, scanSource]);

  const checkInSearchRunner = async (runner: RunnerProfile) => {
    const saved = await submitRead(runner.bibNumber, undefined, 'keyboard');
    if (saved) setRunnerSearch('');
  };

  // Designed for staff carrying a phone or tablet. This deliberately writes
  // only at the Check-In checkpoint, so it can never create a Start, Finish,
  // or split time while the staff are walking around the venue.
  const checkInFromMobile = async (runner: RunnerProfile) => {
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'Race timing is closed. Reopen timing first before checking in another runner.' });
      return;
    }
    if (!checkInCheckpoint) {
      setFeedback({ type: 'error', text: 'This race has no Check-In checkpoint yet. Add one in Race Setup before using Mobile Check-In.' });
      return;
    }
    const previousRead = chipReads.find((read) => read.bibNumber === runner.bibNumber && read.checkpointId === checkInCheckpoint.id);
    if (previousRead) {
      setFeedback({ type: 'warning', text: `${runnerTimingName(runner)}${runner.isFreeSlot ? '' : ` • bib ${runner.bibNumber}`} is already checked in at ${formatClockTime(previousRead.timestamp)}.` });
      return;
    }

    setMobileCheckInBib(runner.bibNumber);
    setFeedback(null);
    try {
      const nowIso = new Date().toISOString();
      const record: ChipRead = {
        id: buildChipReadId({
          raceId: race.id,
          bibNumber: runner.bibNumber,
          checkpointId: checkInCheckpoint.id,
          uniqueSuffix: String(Date.now()),
        }),
        raceId: race.id,
        bibNumber: runner.bibNumber,
        ...(runner.chipId ? { chipId: runner.chipId } : {}),
        checkpointId: checkInCheckpoint.id,
        timestamp: nowIso,
        source: 'manual',
        recordedBy: uid,
        createdAt: nowIso,
      };
      enqueueScan(record);
      const queuedOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      setFeedback({ type: 'success', text: `${queuedOffline ? 'Saved to this device' : 'Checked in'} ${runnerTimingName(runner)}${runner.isFreeSlot ? '' : ` • bib ${runner.bibNumber}`}.` });
      announceSuccessfulScan();
    } finally {
      setMobileCheckInBib(null);
    }
  };

  const handleAssignAndRecordUnmatched = async (entry: UnmatchedRfidEntry, runner: RunnerProfile) => {
    if (!can('timing.scan') || isRaceCompleted) {
      notify({ tone: 'error', title: 'Cannot record unmatched read', message: 'Timing is closed or scanning is disabled for your account.' });
      return;
    }
    if (can('roster.chips')) {
      try {
        await updateDoc(doc(db, 'runners', `${runner.uid}_${race.id}`), { chipId: entry.epc });
      } catch {
        // Offline or rule-deferred chip bind; still record the timing read by bib below.
      }
    }
    const nowIso = new Date().toISOString();
    const record: ChipRead = {
      id: buildChipReadId({
        raceId: race.id,
        bibNumber: runner.bibNumber,
        checkpointId: entry.checkpointId,
        uniqueSuffix: entry.id,
      }),
      raceId: race.id,
      bibNumber: runner.bibNumber,
      chipId: entry.epc,
      checkpointId: entry.checkpointId,
      timestamp: entry.timestamp,
      bridgeEventId: entry.id,
      antenna: entry.antenna,
      clockSource: entry.clockSource || 'bridge-receipt',
      ...(entry.readerSequence !== undefined ? { readerSequence: entry.readerSequence } : {}),
      ...(entry.monotonicTicks ? { monotonicTicks: entry.monotonicTicks } : {}),
      ...(entry.monotonicFrequency ? { monotonicFrequency: entry.monotonicFrequency } : {}),
      source: 'rfid-bridge',
      recordedBy: uid,
      createdAt: nowIso,
    };
    enqueueScan(record);
    setUnmatchedEpcs((prev) => prev.filter((item) => item.id !== entry.id));
    announceSuccessfulScan();
    notify({
      tone: 'success',
      title: `Recorded Bib #${runner.bibNumber}`,
      message: `${entry.epc} recorded at ${entry.checkpointLabel} with original timestamp.`,
    });
  };

  const recentReads = useMemo(
    () => [...chipReads]
      .filter((r) => !['__dequeue__', '__restore__', '__dq__', '__reinstate__'].includes(r.checkpointId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 15),
    [chipReads]
  );

  const [updatingRaceStatus, setUpdatingRaceStatus] = useState(false);

  const finishRace = async () => {
    if (!can('timing.finish') || !can('results.publish')) return;
    if (isRaceCompleted || updatingRaceStatus) return;
    const missingFinishers = Math.max(0, runnerProfiles.length - finishedCount);
    const warning = missingFinishers > 0
      ? ` ${missingFinishers} registered runner${missingFinishers === 1 ? '' : 's'} do not have a Finish scan yet.`
      : '';
    const approved = await confirm({
      title: `Finish ${race.name}?`,
      message: `RFID timing will pause, registration will close, and current official results will be published.${warning} You can reopen timing later only if you need to correct a result.`,
      confirmLabel: 'Finish & publish',
      cancelLabel: 'Keep timing',
      destructive: true,
    });
    if (!approved) return;

    setUpdatingRaceStatus(true);
    setScannerArmed(false);
    setArmStartOnEnter(false);
    try {
      const completedAt = new Date().toISOString();
      const finishedPublicStats = buildPublicRaceStats({
        race: { ...race, completedAt },
        raceRunners: runnerProfiles,
        chipReads,
        completed: true,
        canPublishTiming: true,
      });
      const batch = writeBatch(db);
      batch.update(doc(db, 'races', race.id), { completedAt, registrationOpen: false });
      batch.set(doc(db, 'liveResults', race.id), {
        raceId: race.id,
        raceName: race.name,
        updatedAt: completedAt,
        status: 'completed',
        totalRegistered: runnerProfiles.length,
        totalStarted: new Set(chipReads.filter((read) => read.checkpointId === startCheckpoint?.id).map((read) => read.bibNumber)).size,
        totalFinished: finishedCount,
        leaders: publicLeaders,
        officialResults: publicOfficialResults,
        publicStats: finishedPublicStats,
      } satisfies PublicLiveResults);
      await batch.commit();
      setFeedback({ type: 'success', text: `Race finished. ${finishedCount} official finisher${finishedCount === 1 ? '' : 's'} are now published in Done Races.` });
    } catch (error: any) {
      setFeedback({ type: 'error', text: error.message || 'Could not finish the race. Please try again.' });
    } finally {
      setUpdatingRaceStatus(false);
    }
  };

  const republishResults = async () => {
    if (!isRaceCompleted || updatingRaceStatus) return;
    setUpdatingRaceStatus(true);
    try {
      const updatedAt = new Date().toISOString();
      await setDoc(doc(db, 'liveResults', race.id), {
        raceId: race.id,
        raceName: race.name,
        updatedAt,
        status: 'completed',
        totalRegistered: runnerProfiles.length,
        totalStarted: new Set(chipReads.filter((read) => read.checkpointId === startCheckpoint?.id).map((read) => read.bibNumber)).size,
        totalFinished: finishedCount,
        leaders: publicLeaders,
        officialResults: publicOfficialResults,
        publicStats: buildPublicRaceStats({
          race,
          raceRunners: runnerProfiles,
          chipReads,
          completed: true,
          canPublishTiming: true,
        }),
      } satisfies PublicLiveResults);
      setFeedback({ type: 'success', text: `Published ${finishedCount} official finisher${finishedCount === 1 ? '' : 's'} to the public results page.` });
    } catch (error: any) {
      setFeedback({ type: 'error', text: error.message || 'Could not republish results. Please try again.' });
    } finally {
      setUpdatingRaceStatus(false);
    }
  };

  const reopenTiming = async () => {
    if (!can('timing.reopen')) return;
    if (!isRaceCompleted || updatingRaceStatus) return;
    const approved = await confirm({
      title: `Reopen timing for ${race.name}?`,
      message: 'Keeps all recorded results intact, while allowing new scans and corrections. Registration stays closed.',
      confirmLabel: 'Reopen timing',
      cancelLabel: 'Keep closed',
    });
    if (!approved) return;
    setUpdatingRaceStatus(true);
    try {
      await updateDoc(doc(db, 'races', race.id), { completedAt: deleteField() });
      setFeedback({ type: 'success', text: 'Race timing reopened. Results will update as you record corrections; registration remains closed.' });
    } catch (error: any) {
      setFeedback({ type: 'error', text: error.message || 'Could not reopen race timing. Please try again.' });
    } finally {
      setUpdatingRaceStatus(false);
    }
  };

  const timingModes = [
    { key: 'record' as const, label: 'Record Splits', shortLabel: 'Timing', Icon: Radio },
    { key: 'mobile-checkin' as const, label: 'Mobile Check-In', shortLabel: 'Check-In', Icon: Smartphone },
    { key: 'assign' as const, label: 'Assign Chips', shortLabel: 'Chips', Icon: Cpu },
    { key: 'roster' as const, label: 'Roster', shortLabel: 'Roster', Icon: Users2 },
    ...(can('payment.confirm') || can('revenue.view') ? [{ key: 'payments' as const, label: 'Payments', shortLabel: 'Payments', Icon: CheckCircle2 }] : []),
    { key: 'rankings' as const, label: 'Rankings', shortLabel: 'Rankings', Icon: Trophy },
    { key: 'rollcall' as const, label: 'Start Roll Call', shortLabel: 'Roll Call', Icon: ListChecks },
  ];

  return (
    <div className="w-full flex flex-col gap-3 px-3 sm:px-4 py-2 pb-6 lg:flex-1 lg:min-h-0 lg:p-0 lg:gap-0 lg:overflow-hidden">
      {headerCtx?.leftSlotEl && createPortal(
        isDesktop ? (
          <div className="hidden lg:flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onSelectRace('')}
              aria-label="Back to race list"
              title="All race events"
              className="w-11 h-11 shrink-0 rounded-xl border border-white/15 bg-white/10 text-white/90 hover:text-red-400 hover:border-red-500/50 flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <Select
              aria-label="Active race event"
              name="active-race-desktop"
              value={race.id}
              onChange={onSelectRace}
              searchable={races.length >= 6}
              searchPlaceholder="Filter race events..."
              surface="header"
              size="md"
              className="w-auto min-w-[160px] max-w-[200px] xl:max-w-[260px]"
              triggerClassName="text-xs"
              options={[
                ...races.map((item) => ({ value: item.id, label: item.name })),
                { value: '', label: 'All race events...' },
              ]}
            />
          </div>
        ) : (
          <div className="flex lg:hidden items-center gap-2 min-w-0 flex-1">
            <span className="h-4 w-px bg-white/15 shrink-0" aria-hidden="true" />
            <span className="text-sm font-semibold text-white truncate">{race.name}</span>
          </div>
        ),
        headerCtx.leftSlotEl,
      )}

      {isDesktop && headerCtx?.rightSlotEl && createPortal(
        <div className="hidden lg:flex items-center gap-2 min-w-0">
          <LiveClock gunStartTime={race.gunStartTime} size="header" />
          <span
            className={`inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 min-h-11 rounded-xl border shrink-0 ${
              lanConnected
                ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                : 'bg-red-500/15 border-red-400/35 text-red-300'
            }`}
          >
            {lanConnected ? <><Wifi className="w-3.5 h-3.5" aria-hidden="true" /> LAN</> : <><WifiOff className="w-3.5 h-3.5" aria-hidden="true" /> Offline</>}
          </span>
          {mode === 'record' && bridgeEndpointReady && (
            <span className="inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 min-h-11 rounded-xl border bg-sky-500/15 border-sky-400/35 text-sky-300 shrink-0">
              <Radio className="w-3.5 h-3.5" aria-hidden="true" /> Bridge
            </span>
          )}
          {pendingScanCount > 0 && (
            <span className="inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 min-h-11 rounded-xl border bg-amber-500/15 border-amber-400/35 text-amber-300 tabular-nums shrink-0">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> {pendingScanCount}
            </span>
          )}
          {isRaceCompleted ? (
            <>
              <button
                hidden={!can('results.publish')}
                type="button"
                onClick={() => void republishResults()}
                disabled={updatingRaceStatus}
                className="inline-flex items-center gap-2 rounded-xl border border-sky-400/35 bg-sky-500/15 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 transition-colors shrink-0"
              >
                {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />} Republish
              </button>
              <button
                hidden={!can('timing.reopen')}
                type="button"
                onClick={() => void reopenTiming()}
                disabled={updatingRaceStatus}
                className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 transition-colors shrink-0"
              >
                {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Reopen
              </button>
            </>
          ) : (
            <button
              hidden={!can('timing.finish')}
              type="button"
              onClick={() => void finishRace()}
              disabled={updatingRaceStatus}
              className="inline-flex items-center gap-2 rounded-xl border border-red-400/40 bg-red-600/20 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-red-200 hover:bg-red-700 hover:text-white disabled:opacity-50 transition-colors shrink-0"
            >
              {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Finish race
            </button>
          )}
        </div>,
        headerCtx.rightSlotEl,
      )}

      {/* Mobile-only compact race switcher & telemetry card */}
      <div className="timing-mobile-header lg:hidden glass-panel rounded-2xl p-3 sm:p-4 space-y-3 shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onSelectRace('')}
            aria-label="Back to race list"
            className="w-11 h-11 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:text-red-700 dark:hover:text-red-400 flex items-center justify-center transition-colors"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <Select
            aria-label="Active race event"
            name="active-race-mobile"
            value={race.id}
            onChange={onSelectRace}
            searchable={races.length >= 6}
            searchPlaceholder="Filter race events..."
            surface="inset"
            size="md"
            className="flex-1 min-w-0"
            triggerClassName="text-xs"
            options={[
              ...races.map((item) => ({ value: item.id, label: item.name })),
              { value: '', label: 'All race events...' },
            ]}
          />
        </div>

        <div className="grid grid-cols-1 min-[480px]:grid-cols-[1fr_auto] items-center gap-3">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <LiveClock gunStartTime={race.gunStartTime} />
            <span className={`inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 py-1 rounded-lg border ${lanConnected ? 'bg-emerald-500/10 border-emerald-700/30 text-emerald-700 dark:text-emerald-400' : 'bg-red-500/10 border-red-700/30 text-red-700 dark:text-red-400'}`}>
              {lanConnected ? <><Wifi className="w-3.5 h-3.5" aria-hidden="true" /> LAN</> : <><WifiOff className="w-3.5 h-3.5" aria-hidden="true" /> Offline</>}
            </span>
            {mode === 'record' && bridgeEndpointReady && (
              <span className="inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 py-1 rounded-lg border bg-sky-500/10 border-sky-700/30 text-sky-700 dark:text-sky-300">
                <Radio className="w-3.5 h-3.5" aria-hidden="true" /> Bridge
              </span>
            )}
            {pendingScanCount > 0 && (
              <span className="inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 py-1 rounded-lg border bg-amber-500/10 border-amber-700/30 text-amber-800 dark:text-amber-300 tabular-nums">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> {pendingScanCount} queued
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 [&>button]:flex-1">
            {isRaceCompleted ? (
              <>
                <button
                  hidden={!can('results.publish')}
                  type="button"
                  onClick={() => void republishResults()}
                  disabled={updatingRaceStatus}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-sky-700/30 bg-sky-500/10 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300 disabled:opacity-50"
                >
                  {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />} Republish
                </button>
                <button
                  hidden={!can('timing.reopen')}
                  type="button"
                  onClick={() => void reopenTiming()}
                  disabled={updatingRaceStatus}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-700/30 bg-emerald-500/10 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 disabled:opacity-50"
                >
                  {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Reopen
                </button>
              </>
            ) : (
              <button
                hidden={!can('timing.finish')}
                type="button"
                onClick={() => void finishRace()}
                disabled={updatingRaceStatus}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-600/35 bg-red-600/10 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-50"
              >
                {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Finish race
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Mode navigation + read-only telemetry ribbon */}
      <div className="glass-panel rounded-2xl px-3 py-2 lg:rounded-none lg:border-x-0 lg:border-t-0 lg:border-b lg:border-[var(--border-default)] lg:bg-[var(--surface-card)] lg:shadow-none lg:px-4 lg:py-2 flex items-center justify-between gap-3 shrink-0">
        <div ref={modeRibbonScrollRef} className="w-full racepulse-horizontal-scroll touch-pan-x md:flex-1 md:min-w-0">
          <div role="tablist" aria-label="Timing tools" className="flex min-w-max items-center gap-1.5 py-1">
            {timingModes.map(({ key, label, shortLabel, Icon }) => {
              const active = mode === key;
              return (
                <button
                  key={key}
                  ref={(node) => { modeTabRefs.current[key] = node; }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={label}
                  title={label}
                  onClick={() => setMode(key)}
                  className={`flex items-center justify-center md:justify-start gap-1.5 2xl:gap-2 whitespace-nowrap shrink-0 min-w-11 min-h-11 px-3 md:px-2.5 2xl:px-3 rounded-xl text-xs font-semibold uppercase tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                    active
                      ? 'bg-red-700 text-white shadow-sm'
                      : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="md:hidden">{shortLabel}</span>
                  <span className="hidden md:inline">{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="hidden xl:flex items-center gap-1 2xl:gap-2 text-xs font-mono tracking-tight 2xl:tracking-normal text-[var(--text-secondary)] tabular-nums shrink-0">
          <span>{orderedCheckpoints.length} stations</span>
          <span aria-hidden="true">&bull;</span>
          <span>{runnerProfiles.length} runners</span>
          <span aria-hidden="true">&bull;</span>
          <span>{checkInCount} in</span>
          <span aria-hidden="true">&bull;</span>
          <span>{finishedCount} finished</span>
        </div>
      </div>

      {scannerArmed && scanSource === 'vf787p' && mode !== 'record' && (
        <div
          role="status"
          className="rounded-2xl lg:rounded-none border border-emerald-700/35 lg:border-x-0 lg:border-t-0 bg-emerald-500/10 px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <Radio className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>RFID Bridge armed in background at {stationName}</span>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMode('record')}
              className="min-h-11 rounded-xl bg-emerald-700 hover:bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors"
            >
              Open Scanner
            </button>
            <button
              type="button"
              onClick={pauseAutomaticScanner}
              className="min-h-11 rounded-xl border border-amber-700/40 bg-amber-500/20 px-3 text-xs font-semibold text-amber-900 dark:text-amber-200 transition-colors"
            >
              Pause RFID
            </button>
          </div>
        </div>
      )}

      {runnerProfilesError && (
        <p role="alert" className="lg:mx-3 mt-2 text-xs font-semibold text-red-700 dark:text-red-400 glass-inset px-3 py-2 shrink-0">
          Could not load registered runners: {runnerProfilesError}
        </p>
      )}

      {mode === 'assign' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <ChipAssignmentPanel race={race} runnerProfiles={runnerProfiles} chipReads={chipReads} />
        </div>
      )}

      {mode === 'mobile-checkin' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <MobileCheckInPanel
            raceId={race.id}
            raceName={race.name}
            runners={runnerProfiles}
            chipReads={chipReads}
            checkInCheckpoint={checkInCheckpoint}
            checkedInCount={checkInCount}
            raceCompleted={isRaceCompleted}
            checkingBib={mobileCheckInBib}
            feedback={feedback}
            onCheckIn={checkInFromMobile}
          />
        </div>
      )}

      {mode === 'roster' && (
        <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 px-0 py-0 lg:p-4 lg:overflow-hidden">
          <div className="order-2 lg:order-1 flex flex-col lg:min-h-0 lg:flex-1">
            <RunnerRosterPanel race={race} runnerProfiles={runnerProfiles} />
          </div>
          <div className="order-1 lg:order-2 lg:h-full lg:overflow-y-auto shrink-0">
            <EntrySequencePanel race={race} runners={runnerProfiles} chipReads={chipReads} />
          </div>
        </div>
      )}

      {mode === 'payments' && (can('payment.confirm') || can('revenue.view')) && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <PaymentListPanel race={race} runnerProfiles={runnerProfiles} />
        </div>
      )}

      {mode === 'rankings' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <RaceRankingsPanel
            race={race}
            results={results}
            recentlyDequeued={recentlyDequeued}
            busyFinisherBib={busyFinisherBib}
            onDequeueFinisher={dequeueFinisher}
            onDisqualifyFinisher={disqualifyFinisher}
            onReinstateFinisher={reinstateFinisher}
            onRestoreDequeued={restoreDequeuedFinisher}
            onDismissDequeued={(bibNumber) => setRecentlyDequeued((current) => current.filter((item) => item.bibNumber !== bibNumber))}
          />
        </div>
      )}

      {mode === 'rollcall' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <StartRollCallPanel
            race={effectiveRace}
            runnerProfiles={runnerProfiles}
            chipReads={chipReads}
            startCheckpointId={startCheckpoint?.id}
            onOpenStartScanner={openStartScanner}
            onWaveUpdate={applyLocalWaveOverride}
          />
        </div>
      )}

      {mode === 'record' && (
        <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] lg:grid-rows-[auto_minmax(0,1fr)] gap-3 px-0 py-0 lg:p-4 lg:overflow-hidden">
          {queueError && (
            <p role="alert" className="lg:col-span-2 text-xs font-semibold text-red-700 dark:text-red-400 glass-inset px-3 py-2 shrink-0">
              {queueError}
            </p>
          )}

          {/* Top-Right Desktop / Top Mobile: Station & Capture Source Configuration */}
          <section className="order-1 lg:order-none lg:col-start-2 lg:row-start-1 glass-panel p-4 space-y-3 shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-2">
                <Radio className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                {selectedCheckpointType === 'checkin' ? 'Runner Check-In' : 'Race Day Station'}
              </h3>
              <span className={`inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 py-1 rounded-lg border shrink-0 ${
                scanSource === 'keyboard' || scannerArmed
                  ? 'bg-emerald-500/10 border-emerald-700/30 text-emerald-700 dark:text-emerald-400'
                  : 'bg-amber-500/10 border-amber-700/30 text-amber-800 dark:text-amber-300'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full ${scanSource === 'keyboard' || scannerArmed ? 'bg-emerald-600 dark:bg-emerald-400 animate-pulse' : 'bg-amber-600 dark:bg-amber-400'}`} />
                {scanSource === 'keyboard' ? 'Keyboard Ready' : scannerArmed ? 'VF-787P Armed' : 'VF-787P Paused'}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {orderedCheckpoints.map((cp, index) => {
                const phase = checkpointType(cp, index, orderedCheckpoints.length);
                const phaseLabel = phase === 'checkin' ? 'Check-In' : phase === 'start' ? 'Start' : phase === 'finish' ? 'Finish' : cp.cutoffMinutes ? `${cp.cutoffMinutes}m` : 'Split';
                return (
                  <button
                    hidden={!can('timing.scan')}
                    key={cp.id}
                    type="button"
                    onClick={() => { setSelectedCheckpointId(cp.id); setScannerArmed(false); setFeedback(null); }}
                    className={`min-h-11 max-w-full px-3 py-2 rounded-xl border text-xs font-semibold text-left transition-colors flex items-center gap-2 ${
                      selectedCheckpointId === cp.id
                        ? 'bg-red-700 border-red-700 text-white shadow-sm'
                        : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="truncate">{cp.label}</span>
                    <span className={`shrink-0 ${selectedCheckpointId === cp.id ? 'text-white/80' : 'text-[var(--text-secondary)]'}`}>({phaseLabel})</span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                hidden={!can('timing.scan')}
                type="button"
                onClick={() => {
                  setScanSource('keyboard');
                  setScannerArmed(false);
                  setFeedback({ type: 'success', text: 'Keyboard scanner selected. Scan the bib or chip into the field, then press Enter to record.' });
                }}
                className={`min-w-0 min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors flex items-center gap-2 ${
                  scanSource === 'keyboard'
                    ? 'border-emerald-700/45 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Keyboard className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">Keyboard</span>
              </button>
              <button
                hidden={!can('timing.scan')}
                type="button"
                onClick={() => {
                  setScanSource('vf787p');
                  setScannerArmed(false);
                  setFeedback({ type: 'warning', text: 'VF-787P selected. Arm this station when you are ready to accept automatic tag reads.' });
                }}
                className={`min-w-0 min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors flex items-center gap-2 ${
                  scanSource === 'vf787p'
                    ? 'border-sky-700/45 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Radio className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">VF-787P Bridge</span>
              </button>
            </div>

            {scanSource === 'vf787p' && (
              <div className={`rounded-xl border px-3 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 ${
                scannerArmed
                  ? 'border-emerald-700/35 bg-emerald-500/10'
                  : 'border-amber-700/35 bg-amber-500/10'
              }`}>
                <p className={`text-xs font-semibold min-w-0 ${scannerArmed ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-800 dark:text-amber-300'}`}>
                  {scannerArmed ? `Auto-recording at ${stationName}` : `Paused until you arm ${stationName}`}
                </p>
                <button
                  type="button"
                  onClick={scannerArmed ? pauseAutomaticScanner : () => { void armAutomaticScanner(); }}
                  disabled={isRaceCompleted}
                  className={`min-h-11 shrink-0 px-4 rounded-xl text-xs font-semibold uppercase tracking-wider transition-colors disabled:opacity-50 ${
                    scannerArmed
                      ? 'bg-amber-500 hover:bg-amber-400 text-black'
                      : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                  }`}
                >
                  {isRaceCompleted ? 'Closed' : scannerArmed ? 'Pause' : `Arm ${stationName}`}
                </button>
              </div>
            )}

            {(selectedCheckpointType === 'checkin' || selectedCheckpoint?.cutoffMinutes) && (
              <div className="glass-inset px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 tabular-nums">
                {selectedCheckpointType === 'checkin' && (
                  <span className="font-semibold text-[var(--text-primary)]">{checkInCount} / {runnerProfiles.length} checked in</span>
                )}
                {selectedCheckpoint?.cutoffMinutes && (
                  <span className="font-semibold text-amber-800 dark:text-amber-300">Cutoff: {selectedCheckpoint.cutoffMinutes} min from wave gun</span>
                )}
              </div>
            )}
          </section>

          {/* Left 64% Desktop / Flow Below Capture Terminal on Mobile: Live Reads + Live Results */}
          <section className="order-3 lg:order-none lg:col-start-1 lg:row-start-1 lg:row-span-2 flex flex-col gap-3 lg:min-h-0 lg:flex-1">
            <div className="flex xl:hidden items-center gap-2 shrink-0" role="tablist" aria-label="Live timing streams">
              <button
                type="button"
                role="tab"
                aria-selected={mobileRecordPane === 'reads'}
                onClick={() => setMobileRecordPane('reads')}
                className={`flex-1 min-w-0 min-h-11 px-2.5 rounded-xl text-xs font-semibold uppercase tracking-wider border transition-colors flex items-center justify-center gap-1.5 ${
                  mobileRecordPane === 'reads'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                }`}
              >
                <ScanLine className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">Recent Reads ({recentReads.length})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobileRecordPane === 'results'}
                onClick={() => setMobileRecordPane('results')}
                className={`flex-1 min-w-0 min-h-11 px-2.5 rounded-xl text-xs font-semibold uppercase tracking-wider border transition-colors flex items-center justify-center gap-1.5 ${
                  mobileRecordPane === 'results'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                }`}
              >
                <Trophy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">Live Results ({results.length})</span>
              </button>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 lg:flex-1 lg:min-h-0">
              {/* Recent Reads */}
              <div className={`${mobileRecordPane === 'reads' ? 'flex' : 'hidden'} xl:flex flex-col lg:min-h-0 glass-panel p-4`}>
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-default)] shrink-0">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-2">
                    <ScanLine className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Recent Reads
                  </h3>
                  <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{recentReads.length}</span>
                </div>
                <div className="space-y-2 pt-3 max-h-96 overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
                  {recentReads.length === 0 && (
                    <p className="text-xs text-[var(--text-secondary)] py-4">No reads recorded yet.</p>
                  )}
                  {recentReads.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 glass-inset px-3 py-2 text-xs">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-semibold text-[var(--text-primary)] shrink-0">#{r.bibNumber}</span>
                          {r.source === 'rfid-bridge' && <Cpu className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-label="RFID scan" />}
                          <span className="text-[var(--text-secondary)] truncate">{checkpointLabel(r.checkpointId)}</span>
                        </div>
                        <p className="font-mono text-[var(--text-secondary)] tabular-nums truncate">{formatClockTime(r.timestamp)}</p>
                      </div>
                      {(authority || can('timing.correct')) && (
                        <button
                          type="button"
                          onClick={() => { void undoTimingRead(r); }}
                          className="shrink-0 min-h-11 rounded-xl border border-amber-700/35 bg-amber-500/10 px-3 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 transition hover:bg-amber-500 hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 flex items-center gap-1"
                          title={`Undo ${checkpointLabel(r.checkpointId)} timing read for Bib #${r.bibNumber}`}
                        >
                          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> Undo
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Live Results */}
              <div className={`${mobileRecordPane === 'results' ? 'flex' : 'hidden'} xl:flex flex-col lg:min-h-0 glass-panel p-4`}>
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-default)] shrink-0">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Live Results
                  </h3>
                  <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{results.length}</span>
                </div>
                <div className="space-y-2 pt-3 max-h-96 overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
                  {results.length === 0 && (
                    <p className="text-xs text-[var(--text-secondary)] py-4">No results yet.</p>
                  )}
                  {results.map((r) => {
                    const missingCheckpoints = orderedCheckpoints
                      .filter((checkpoint) => !r.splits.some((split) => split.checkpointId === checkpoint.id))
                      .map((checkpoint) => checkpointLabel(checkpoint.id));
                    const anomalies = !r.disqualified ? finisherAnomalyLabels(r) : [];
                    const busy = busyFinisherBib === r.bibNumber;
                    return (
                      <div key={r.bibNumber} className="flex items-center justify-between glass-inset px-3 py-2 text-xs gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-baseline gap-2 min-w-0">
                            <span className={`font-mono font-semibold shrink-0 tabular-nums ${r.disqualified ? 'text-rose-700 dark:text-rose-400' : 'text-red-700 dark:text-red-400'}`}>
                              {r.disqualified ? 'DQ' : r.rank ? `#${r.rank}` : '--'}
                            </span>
                            <span className={`font-semibold truncate ${r.disqualified ? 'line-through text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'}`}>
                              {r.runnerProfile?.fullName || `Bib ${r.bibNumber}`}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                            <span className="text-[var(--text-secondary)] font-mono">#{r.bibNumber}</span>
                            <span className={`font-mono font-semibold tabular-nums ${r.disqualified ? 'line-through text-[var(--text-secondary)]' : r.finishTime ? 'text-[var(--text-primary)]' : 'text-amber-800 dark:text-amber-300'}`}>
                              {r.finishTime ? formatRaceTime(r.finishTime) : (missingCheckpoints.length ? `Miss: ${missingCheckpoints.join(', ')}` : 'Review')}
                            </span>
                            {r.disqualified && r.dqReason && (
                              <span className="truncate font-semibold text-rose-700 dark:text-rose-400">DQ: {r.dqReason}</span>
                            )}
                            {anomalies.length > 0 && (
                              <span className="truncate font-semibold text-amber-800 dark:text-amber-300">
                                Flag: {anomalies[0]}
                              </span>
                            )}
                          </div>
                        </div>
                        {canManageFinishers && r.disqualified && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => { void reinstateFinisher(r); }}
                            className="shrink-0 min-h-11 rounded-xl border border-emerald-700/35 bg-emerald-500/10 px-3 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 transition hover:bg-emerald-700 hover:text-white disabled:opacity-50"
                          >
                            Reinstate
                          </button>
                        )}
                        {canManageFinishers && !r.disqualified && r.finishTime && finishCheckpoint && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              const approved = await confirm({
                                title: `Dequeue finish scan for Bib #${r.bibNumber}?`,
                                message: `Removes ${runnerTimingName(r.runnerProfile, r.bibNumber)} from finishers and lets them re-scan at the finish line. Use Rankings -> Dequeue / DQ if you want to mark a rule DQ instead.`,
                                confirmLabel: 'Dequeue finish',
                                cancelLabel: 'Cancel',
                                destructive: true,
                              });
                              if (approved) await dequeueFinisher(r);
                            }}
                            className="shrink-0 min-h-11 rounded-xl border border-amber-700/35 bg-amber-500/10 px-3 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 transition hover:bg-amber-500 hover:text-black disabled:opacity-50"
                            title={`Dequeue finish scan for Bib #${r.bibNumber}`}
                          >
                            Dequeue
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* Bottom-Right Desktop / Flow Below Station on Mobile: Scan Terminal + Lookup */}
          <section className="order-2 lg:order-none lg:col-start-2 lg:row-start-2 flex flex-col gap-3 lg:min-h-0 lg:overflow-y-auto">
            {pendingScanCount > 0 && (
              <div className="px-4 py-3 rounded-xl border border-amber-700/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2 shrink-0">
                <WifiOff className="w-4 h-4 shrink-0 mt-1" aria-hidden="true" />
                <span><strong>{pendingScanCount} scan{pendingScanCount === 1 ? '' : 's'} saved locally.</strong> Will sync when connection returns.</span>
              </div>
            )}

            <div className="glass-panel p-4 space-y-3">
              <div className="hidden lg:flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                <span className="font-semibold uppercase tracking-wider">Capture Terminal</span>
                <span className="font-mono">F2 focus &bull; F4 camera</span>
              </div>

              <form onSubmit={handleManualSubmit} className="space-y-2">
                <div className="relative min-w-0">
                  <input
                    ref={scanInputRef}
                    type="text"
                    placeholder={scanSource === 'keyboard' ? 'Scan chip or enter bib...' : 'VF-787P active: use Camera'}
                    value={bibInput}
                    onChange={(e) => setBibInput(e.target.value.toUpperCase())}
                    autoComplete="off"
                    autoCapitalize="characters"
                    aria-label="RFID chip or runner bib scan input"
                    disabled={scanSource !== 'keyboard' || recording}
                    className="min-h-12 w-full glass-inset px-4 py-3 text-sm sm:text-base font-semibold font-mono tracking-normal sm:tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60 disabled:opacity-50"
                  />
                  {bibSuggestions.length > 0 && !recording && (
                    <div className="absolute z-40 left-0 right-0 top-[calc(100%+0.4rem)] overflow-hidden rounded-xl border border-emerald-700/45 bg-[var(--surface-card)] shadow-2xl">
                      <p className="border-b border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Matching runners: tap to fill</p>
                      <div className="max-h-48 overflow-y-auto p-2 space-y-1">
                        {bibSuggestions.map((runner) => (
                          <button
                            key={`${runner.uid}_${runner.bibNumber}`}
                            type="button"
                            onClick={() => {
                              setBibInput(runner.bibNumber);
                              scanInputRef.current?.focus();
                            }}
                            className="flex w-full min-h-11 items-center gap-3 rounded-lg bg-[var(--surface-card)] px-3 py-2 text-left transition hover:bg-emerald-500/10"
                          >
                            <span className="w-20 shrink-0 font-mono text-xs font-semibold text-[var(--text-primary)]">#{runner.bibNumber}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-semibold text-[var(--text-primary)]">{runnerTimingName(runner)}</span>
                              <span className="block text-xs text-[var(--text-secondary)]">{runner.distance} &bull; {entryCategoryLabels[runnerEntryCategory(runner)]}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 min-[340px]:grid-cols-[minmax(0,1fr)_auto] gap-2">
                  <button
                    type="submit"
                    disabled={scanSource !== 'keyboard' || recording}
                    className="min-h-11 text-xs font-semibold uppercase tracking-wider px-3 sm:px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    {recording ? <RefreshCw className="w-4 h-4 animate-spin shrink-0" /> : <Clock className="w-4 h-4 shrink-0" />} <span className="truncate">{actionLabel}</span>
                  </button>
                  <button
                    hidden={!can('timing.scan')}
                    type="button"
                    onClick={() => { setFeedback(null); setShowScanModal(true); }}
                    className="min-h-11 px-3 sm:px-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 text-[var(--text-primary)] text-xs font-semibold uppercase tracking-wider flex items-center justify-center gap-2 transition-colors shrink-0"
                    title="Camera Bib QR Scanner (F4)"
                  >
                    <QrCode className="w-4 h-4 shrink-0" aria-hidden="true" /> Camera QR
                  </button>
                </div>
              </form>

              {feedback && (
                <p
                  role="status"
                  className={`text-xs font-semibold px-3 py-3 rounded-xl border ${
                    feedback.type === 'success'
                      ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-700/25'
                      : feedback.type === 'warning'
                        ? 'text-amber-800 dark:text-amber-300 bg-amber-500/10 border-amber-700/30'
                        : 'text-red-700 dark:text-red-400 bg-red-500/10 border-red-700/25'
                  }`}
                >
                  {feedback.type === 'success' ? 'Scan saved' : feedback.type === 'warning' ? 'Notice' : 'Issue'}: <span className="font-normal">{feedback.text}</span>
                </p>
              )}
            </div>

            {unmatchedEpcs.length > 0 && (
              <UnmatchedChipsPanel
                entries={unmatchedEpcs}
                runners={runnerProfiles}
                canAssignChip={can('roster.chips')}
                onAssignAndRecord={handleAssignAndRecordUnmatched}
                onDismiss={(entryId) => setUnmatchedEpcs((prev) => prev.filter((item) => item.id !== entryId))}
              />
            )}

            {selectedCheckpointType === 'checkin' && (
              <div className="hidden lg:block glass-panel p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="record-checkin-lookup" className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Check-in lookup</label>
                  <span className="text-xs text-[var(--text-secondary)]">Tap to record</span>
                </div>
                <input
                  id="record-checkin-lookup"
                  type="search"
                  value={runnerSearch}
                  onChange={(event) => setRunnerSearch(event.target.value)}
                  placeholder="Search name, bib, or chip ID"
                  className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                />
                {runnerSearch.trim() && (
                  <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                    {searchResults.length === 0 ? (
                      <p className="text-xs text-[var(--text-secondary)] py-1">No runner matches "{runnerSearch}".</p>
                    ) : searchResults.map((runner) => {
                      const alreadyCheckedIn = chipReads.some((read) => read.bibNumber === runner.bibNumber && read.checkpointId === checkInCheckpoint?.id);
                      return (
                        <button
                          key={`${runner.uid}_${runner.bibNumber}`}
                          type="button"
                          disabled={alreadyCheckedIn || recording}
                          onClick={() => { void checkInSearchRunner(runner); }}
                          className={`w-full min-h-11 text-left flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition disabled:cursor-not-allowed ${
                            alreadyCheckedIn
                              ? 'border-emerald-700/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                              : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/40'
                          }`}
                        >
                          <span className="font-mono font-semibold shrink-0">#{runner.bibNumber}</span>
                          <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text-primary)]">{runnerTimingName(runner)}</span>
                          <span className="text-xs font-semibold uppercase shrink-0">{alreadyCheckedIn ? 'Done' : 'Check in'}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          {showScanModal && (
            <QrScannerModal
              onClose={() => setShowScanModal(false)}
              onScanSuccess={handleQrScan}
              successMessage={feedback?.type === 'success' ? feedback.text : ''}
              errorMessage={feedback?.type === 'error' ? feedback.text : ''}
              title="Checkpoint Bib Scanner"
              subtitle={`RECORDING AT ${checkpointLabel(selectedCheckpointId).toUpperCase()}`}
              instructions="Scan the runner's race bib QR code to log their time at this checkpoint."
            />
          )}
        </div>
      )}
    </div>
  );
}

// ========== MOBILE CHECK-IN ==========

interface MobileCheckInPanelProps {
  raceId: string;
  raceName: string;
  runners: RunnerProfile[];
  chipReads: ChipRead[];
  checkInCheckpoint?: Race['checkpoints'][number];
  checkedInCount: number;
  raceCompleted: boolean;
  checkingBib: string | null;
  feedback: ScanFeedback | null;
  onCheckIn: (runner: RunnerProfile) => Promise<void>;
}

function MobileCheckInPanel({
  raceId,
  raceName,
  runners,
  chipReads,
  checkInCheckpoint,
  checkedInCount,
  raceCompleted,
  checkingBib,
  feedback,
  onCheckIn,
}: MobileCheckInPanelProps) {
  const { can, authority } = useAccess();
  const [search, setSearch] = useState('');
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrScanError, setQrScanError] = useState('');
  const [pendingQrRunner, setPendingQrRunner] = useState<RunnerProfile | null>(null);
  const normalizedSearch = normalizeScanValue(search);
  const checkedInBibs = useMemo(() => new Set(
    checkInCheckpoint
      ? chipReads.filter((read) => read.checkpointId === checkInCheckpoint.id).map((read) => read.bibNumber)
      : []
  ), [checkInCheckpoint, chipReads]);
  const runnerByBib = useMemo(() => new Map(runners.map((runner) => [normalizeScanValue(runner.bibNumber), runner])), [runners]);
  const results = useMemo(() => {
    if (!normalizedSearch) return [];
    return runners
      .filter((runner) => {
        if (runner.isFreeSlot) return normalizeScanValue(runner.bibNumber).includes(normalizedSearch);
        const memberNames = (runner.teamMembers || []).join(' ');
        return normalizeScanValue(runner.bibNumber).includes(normalizedSearch)
          || normalizeScanValue(`${runner.fullName} ${memberNames}`).includes(normalizedSearch);
      })
      .sort((a, b) => {
        const aExact = normalizeScanValue(a.bibNumber) === normalizedSearch ? -1 : 0;
        const bExact = normalizeScanValue(b.bibNumber) === normalizedSearch ? -1 : 0;
        return aExact - bExact || a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true });
      })
      .slice(0, 15);
  }, [normalizedSearch, runners]);
  const recentCheckIns = useMemo(() => chipReads
    .filter((read) => read.checkpointId === checkInCheckpoint?.id)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 6), [checkInCheckpoint?.id, chipReads]);

  const handleCheckInQr = async (text: string): Promise<boolean> => {
    const parts = text.trim().split('|');
    if (parts[0] !== 'RPCHIPv1') {
      setQrScanError('This is not a RacePulsePH race bib QR code.');
      return false;
    }
    if (parts[1] !== raceId) {
      setQrScanError('This race bib belongs to a different event.');
      return false;
    }
    const bibNumber = normalizeScanValue(parts[2] || '');
    const runner = runnerByBib.get(bibNumber);
    if (!runner) {
      setQrScanError(`Bib ${bibNumber || 'unknown'} is not in this race roster.`);
      return false;
    }
    setQrScanError('');
    setSearch(runner.bibNumber);
    setShowQrScanner(false);
    setPendingQrRunner(runner);
    return true;
  };

  const confirmQrCheckIn = async () => {
    if (!pendingQrRunner) return;
    await onCheckIn(pendingQrRunner);
    setPendingQrRunner(null);
  };

  const progressPct = runners.length > 0 ? Math.round((checkedInCount / runners.length) * 100) : 0;

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Live Attendance Telemetry + Check-In Feed */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel overflow-hidden lg:min-h-0 lg:flex-1">
        <div className="px-4 py-3 bg-zinc-950 text-white border-b border-white/10 shrink-0 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-red-400 flex items-center gap-2">
                <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" /> Attendance Check-In
              </p>
              <p className="text-xs text-white/75 mt-1 truncate">
                {raceName} {checkInCheckpoint ? `• ${checkInCheckpoint.label}` : ''}
              </p>
            </div>
            <div className="shrink-0 text-right rounded-xl border border-white/15 bg-white/5 px-3 py-2 tabular-nums">
              <span className="font-mono font-semibold text-lg text-white">{checkedInCount}</span>
              <span className="text-xs text-white/75 ml-1">/ {runners.length}</span>
            </div>
          </div>
          <div className="h-2 rounded-full bg-white/10 overflow-hidden" aria-hidden="true">
            <div className="h-full rounded-full bg-red-600 transition-[width] duration-200" style={{ width: `${progressPct}%` }} />
          </div>
        </div>

        <div className="p-4 space-y-2 max-h-80 overflow-y-auto lg:flex-1 lg:min-h-0 lg:max-h-none">
          <div className="flex items-center justify-between gap-2 pb-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Recent check-ins
            </h3>
            <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">Live sync</span>
          </div>
          {recentCheckIns.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-3">No runners checked in yet.</p>
          ) : recentCheckIns.map((read) => (
            <div key={read.id} className="flex items-center gap-3 glass-inset px-3 py-3 rounded-xl">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--text-primary)]">
                {runnerTimingName(runnerByBib.get(normalizeScanValue(read.bibNumber)), read.bibNumber)}
              </span>
              <span className="font-mono text-xs font-semibold text-[var(--text-secondary)] shrink-0">#{read.bibNumber}</span>
              <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums shrink-0">{formatClockTime(read.timestamp)}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Right 36% Desktop / Top Mobile: QR Scan & Manual Lookup */}
      <section className="order-1 lg:order-2 flex flex-col gap-3 lg:min-h-0 lg:overflow-y-auto">
        {!checkInCheckpoint ? (
          <div className="glass-panel p-4 text-sm font-semibold text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-700/30">
            Add a Check-In checkpoint in Race Setup first. This tool records attendance only and never creates a split time.
          </div>
        ) : (
          <div className="glass-panel p-4 space-y-3">
            <button
              hidden={!can('timing.scan')}
              type="button"
              onClick={() => { setQrScanError(''); setShowQrScanner(true); }}
              disabled={raceCompleted}
              className="w-full min-h-12 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-white transition-colors flex items-center justify-center gap-2"
            >
              <QrCode className="w-4 h-4" aria-hidden="true" /> Scan race bib QR
            </button>

            <div className="relative">
              <label className="sr-only" htmlFor="mobile-checkin-search">Search runner</label>
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
              <input
                id="mobile-checkin-search"
                type="search"
                inputMode="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search bib or runner name"
                autoComplete="off"
                className="w-full min-h-12 rounded-xl glass-inset pl-10 pr-4 py-3 text-sm font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60"
              />
            </div>

            {feedback && (
              <p
                role="status"
                className={`text-xs font-semibold px-3 py-3 rounded-xl border ${
                  feedback.type === 'success'
                    ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-700/25'
                    : feedback.type === 'warning'
                      ? 'text-amber-800 dark:text-amber-300 bg-amber-500/10 border-amber-700/30'
                      : 'text-red-700 dark:text-red-400 bg-red-500/10 border-red-700/25'
                }`}
              >
                {feedback.type === 'success' ? 'Check-in saved' : feedback.type === 'warning' ? 'Notice' : 'Issue'}: <span className="font-normal">{feedback.text}</span>
              </p>
            )}

            {search.trim() && (
              <div className="space-y-2 max-h-56 lg:max-h-80 overflow-y-auto pr-1">
                {results.length === 0 ? (
                  <p className="text-center text-xs text-[var(--text-secondary)] py-4">No runner matches "{search}".</p>
                ) : results.map((runner) => {
                  const alreadyCheckedIn = checkedInBibs.has(runner.bibNumber);
                  const isBusy = checkingBib === runner.bibNumber;
                  return (
                    <div
                      key={`${runner.uid}_${runner.bibNumber}`}
                      className={`rounded-xl border p-3 flex items-center gap-3 ${
                        alreadyCheckedIn
                          ? 'border-emerald-700/30 bg-emerald-500/10'
                          : 'glass-inset border-[var(--border-default)]'
                      }`}
                    >
                      <span className="shrink-0 font-mono font-semibold text-xs text-[var(--text-primary)]">#{runner.bibNumber}</span>
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-sm text-[var(--text-primary)] truncate">{runnerTimingName(runner)}</p>
                        <p className="text-xs text-[var(--text-secondary)] truncate">
                          {runner.distance}{runner.isFreeSlot ? ' • Free Slot' : runner.entryCategory ? ` • ${entryCategoryLabels[runner.entryCategory] || runner.entryCategory}` : ''}
                        </p>
                      </div>
                      {alreadyCheckedIn ? (
                        <span className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Done
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={raceCompleted || !!checkingBib}
                          onClick={() => { void onCheckIn(runner); }}
                          className="shrink-0 min-h-11 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-4 text-xs font-semibold uppercase tracking-wider text-white transition-colors"
                        >
                          {isBusy ? 'Saving...' : <span className="inline-flex items-center gap-2"><UserCheck className="w-4 h-4" aria-hidden="true" /> Check in</span>}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {showQrScanner && (
        <QrScannerModal
          onClose={() => setShowQrScanner(false)}
          onScanSuccess={handleCheckInQr}
          successMessage=""
          errorMessage={qrScanError}
          title="Mobile Race Bib Scanner"
          subtitle="SCAN TO CHECK IN"
          instructions="Point the phone camera at the QR code printed on the runner's race bib. Review the runner details, then confirm their check-in."
        />
      )}

      {pendingQrRunner && (() => {
        const alreadyCheckedIn = checkedInBibs.has(pendingQrRunner.bibNumber);
        const isSaving = checkingBib === pendingQrRunner.bibNumber;
        const entry = runnerEntryCategory(pendingQrRunner);
        const emergencyContact = [pendingQrRunner.emergencyContactName, pendingQrRunner.emergencyContactPhone].filter(Boolean).join(' · ');
        return (
          <DialogSurface
            className="rp-confirm !max-w-lg"
            titleId="checkin-confirm-title"
            descriptionId="checkin-confirm-desc"
            onRequestClose={() => { if (!isSaving) setPendingQrRunner(null); }}
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] pb-3">
                <div>
                  <h3 id="checkin-confirm-title" className="font-display text-xl font-semibold text-[var(--text-primary)]">Confirm Runner</h3>
                  <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">Race bib verified</p>
                  <p id="checkin-confirm-desc" className="mt-1 text-xs text-[var(--text-secondary)]">Review the details before recording attendance.</p>
                </div>
                <span className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 font-mono text-sm font-semibold text-[var(--text-primary)]">
                  #{pendingQrRunner.bibNumber}
                </span>
              </div>

              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4">
                <p className="text-base font-semibold text-[var(--text-primary)]">{runnerTimingName(pendingQrRunner)}</p>
                <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                  {pendingQrRunner.distance} &bull; {entryCategoryLabels[entry]}
                </p>
              </div>

              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Race bib</dt><dd className="mt-1 font-mono font-semibold text-[var(--text-primary)]">#{pendingQrRunner.bibNumber}</dd></div>
                <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Category</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{entryCategoryLabels[entry]}</dd></div>
                {!pendingQrRunner.isFreeSlot && (
                  <>
                    <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Gender</dt><dd className="mt-1 font-semibold capitalize text-[var(--text-primary)]">{pendingQrRunner.gender}</dd></div>
                    <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Age</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.ageNotProvided ? 'Not provided' : pendingQrRunner.age}</dd></div>
                  </>
                )}
                {pendingQrRunner.shirtSize && <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Shirt size</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.shirtSize}</dd></div>}
                {pendingQrRunner.chipId && <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">RFID chip</dt><dd className="mt-1 truncate font-mono font-semibold text-[var(--text-primary)]">{pendingQrRunner.chipId}</dd></div>}
              </dl>

              {(pendingQrRunner.teamName || (pendingQrRunner.teamMembers?.length || 0) > 1) && (
                <div className="rounded-xl border border-[var(--border-default)] px-3 py-3 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Team / members</p>
                  <p className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.teamName || pendingQrRunner.teamMembers?.join(' · ')}</p>
                </div>
              )}

              {emergencyContact && (
                <div className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-3 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">Emergency contact</p>
                  <p className="mt-1 font-semibold text-[var(--text-primary)]">{emergencyContact}</p>
                </div>
              )}

              {alreadyCheckedIn && (
                <p className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-3 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  This runner is already checked in. No new attendance record will be added.
                </p>
              )}

              <div className="flex gap-2 pt-2 border-t border-[var(--border-default)]">
                <button
                  type="button"
                  onClick={() => setPendingQrRunner(null)}
                  disabled={isSaving}
                  className="min-h-11 flex-1 rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-55"
                >
                  {alreadyCheckedIn ? 'Close' : 'Cancel'}
                </button>
                {!alreadyCheckedIn && (
                  <button
                    type="button"
                    onClick={() => { void confirmQrCheckIn(); }}
                    disabled={raceCompleted || isSaving}
                    className="min-h-11 flex-[1.4] rounded-xl bg-red-700 hover:bg-red-600 px-4 text-xs font-semibold uppercase tracking-wider text-white disabled:opacity-55"
                  >
                    {isSaving ? 'Checking in...' : 'Confirm Check-In'}
                  </button>
                )}
              </div>
            </div>
          </DialogSurface>
        );
      })()}
    </div>
  );
}

// ========== CHIP ASSIGNMENT ==========

interface ChipAssignmentPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads: ChipRead[];
}

function ChipAssignmentPanel({ race, runnerProfiles, chipReads }: ChipAssignmentPanelProps) {
  const { can } = useAccess();
  const { confirm } = useFeedback();
  const [rightTab, setRightTab] = useState<'assign' | 'add' | 'import'>('assign');
  const [bibInput, setBibInput] = useState('');
  const [chipInput, setChipInput] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [rosterFilter, setRosterFilter] = useState<'unassigned' | 'assigned' | 'all'>('unassigned');
  const [editingBib, setEditingBib] = useState(false);
  const [nextBib, setNextBib] = useState('');
  const [showBibScanner, setShowBibScanner] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const bibInputRef = useRef<HTMLInputElement>(null);
  const chipInputRef = useRef<HTMLInputElement>(null);

  const foundRunner = useMemo(
    () => runnerProfiles.find((r) => normalizeScanValue(r.bibNumber) === normalizeScanValue(bibInput)),
    [runnerProfiles, bibInput]
  );

  useEffect(() => {
    if (foundRunner && rightTab === 'assign') chipInputRef.current?.focus();
  }, [foundRunner, rightTab]);

  const selectRunner = (r: RunnerProfile) => {
    setRightTab('assign');
    setFeedback(null);
    setChipInput('');
    setBibInput(r.bibNumber);
    setNextBib(r.bibNumber);
    setEditingBib(false);
  };

  const assignedCount = runnerProfiles.filter((r) => r.chipId).length;
  const kitClaimedCount = runnerProfiles.filter((r) => r.kitClaimedAt).length;
  const selectedHasReads = !!foundRunner && chipReads.some((read) => read.bibNumber === foundRunner.bibNumber);

  const filteredRoster = useMemo(() => {
    const term = rosterSearch.trim().toUpperCase();
    const sorted = [...runnerProfiles].sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }));
    return sorted.filter((r) => {
      const matchesSearch = !term || r.bibNumber.toUpperCase().includes(term) || r.fullName.toUpperCase().includes(term);
      const matchesFilter = rosterFilter === 'all' || (rosterFilter === 'assigned' ? !!r.chipId : !r.chipId);
      return matchesSearch && matchesFilter;
    });
  }, [runnerProfiles, rosterSearch, rosterFilter]);

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!foundRunner) {
      setFeedback({ type: 'error', text: 'No runner found with that bib number.' });
      return;
    }
    const chipId = normalizeScanValue(chipInput);
    if (!chipId) {
      setFeedback({ type: 'error', text: 'Scan or type a chip ID.' });
      return;
    }

    if (normalizeScanValue(foundRunner.chipId || '') === chipId) {
      setFeedback({ type: 'success', text: `Chip "${chipId}" is already assigned to bib #${foundRunner.bibNumber}.` });
      return;
    }

    const conflict = runnerProfiles.find((r) => normalizeScanValue(r.chipId || '') === chipId && r.bibNumber !== foundRunner.bibNumber);
    if (conflict) {
      const approved = await confirm({
        title: `Reassign chip "${chipId}"?`,
        message: `This chip is currently assigned to bib #${conflict.bibNumber} (${conflict.fullName}). Reassign it to bib #${foundRunner.bibNumber} instead?`,
        confirmLabel: 'Reassign chip',
        cancelLabel: 'Keep current',
      });
      if (!approved) return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      // Reassignment must be atomic: clearing the old runner and assigning the
      // new runner in one batch prevents one timing chip from mapping to two bibs.
      const batch = writeBatch(db);
      if (conflict) {
        batch.update(doc(db, 'runners', `${conflict.uid}_${race.id}`), { chipId: deleteField() });
      }
      batch.update(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), { chipId });
      await batch.commit();
      setFeedback({ type: 'success', text: conflict
        ? `Chip "${chipId}" moved from bib #${conflict.bibNumber} to #${foundRunner.bibNumber}.`
        : `Chip "${chipId}" assigned to bib #${foundRunner.bibNumber} (${foundRunner.fullName}).` });
      setChipInput('');
      chipInputRef.current?.focus();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to assign chip.' });
    } finally {
      setSaving(false);
    }
  };

  const handleUnassign = async () => {
    if (!foundRunner?.chipId) return;
    const approved = await confirm({
      title: `Remove chip from bib #${foundRunner.bibNumber}?`,
      message: `Unlinks chip "${foundRunner.chipId}" from ${foundRunner.fullName}.`,
      confirmLabel: 'Remove chip',
      cancelLabel: 'Keep chip',
      destructive: true,
    });
    if (!approved) return;
    setSaving(true);
    try {
      await updateDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), { chipId: deleteField() });
      setChipInput('');
      setFeedback({ type: 'success', text: `Chip removed from bib #${foundRunner.bibNumber}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to remove chip.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRunner = async () => {
    if (!foundRunner) return;
    if (foundRunner.startsAfterBib || runnerProfiles.some((runner) => runner.startsAfterBib === foundRunner.bibNumber)) {
      setFeedback({ type: 'error', text: 'Unlink consecutive entries in the roster before removing this entry.' });
      return;
    }
    if (selectedHasReads) {
      setFeedback({ type: 'error', text: 'This runner cannot be deleted because timing reads already exist. Preserve the record or ask a Super Admin to correct the race data.' });
      return;
    }
    const approved = await confirm({
      title: `Remove ${foundRunner.fullName} (bib #${foundRunner.bibNumber})?`,
      message: 'Permanently removes this runner from the race roster. This action cannot be undone.',
      confirmLabel: 'Remove runner',
      cancelLabel: 'Cancel',
      destructive: true,
    });
    if (!approved) return;

    setSaving(true);
    setFeedback(null);
    try {
      await deleteDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`));
      setBibInput('');
      setChipInput('');
      setNextBib('');
      setEditingBib(false);
      setFeedback({ type: 'success', text: `${foundRunner.fullName} (bib #${foundRunner.bibNumber}) was removed from the race roster.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to remove the runner.' });
    } finally {
      setSaving(false);
    }
  };

  const handleKitClaim = async () => {
    if (!foundRunner) return;
    const alreadyClaimed = !!foundRunner.kitClaimedAt;
    if (alreadyClaimed) {
      const approved = await confirm({
        title: `Undo kit claim for bib #${foundRunner.bibNumber}?`,
        message: `Marks the race kit for ${foundRunner.fullName} as not claimed.`,
        confirmLabel: 'Mark not claimed',
        cancelLabel: 'Keep claimed',
      });
      if (!approved) return;
    }
    setSaving(true);
    try {
      await updateDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), {
        kitClaimedAt: alreadyClaimed ? deleteField() : new Date().toISOString(),
      });
      setFeedback({ type: 'success', text: alreadyClaimed
        ? `Kit claim removed for bib #${foundRunner.bibNumber}.`
        : `Kit claimed by ${foundRunner.fullName} • bib #${foundRunner.bibNumber}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to update kit claim.' });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmManualPayment = async () => {
    if (!foundRunner || foundRunner.paymentStatus !== 'pending' || foundRunner.paymentMethod !== 'manual') return;
    const amount = Number(foundRunner.paymentAmount || 0);
    const reference = foundRunner.paymentReference || 'No reference supplied';
    const approved = await confirm({
      title: `Confirm manual payment for bib #${foundRunner.bibNumber}?`,
      message: `${foundRunner.fullName} • ₱${amount.toFixed(2)} • Ref: ${reference}. Only continue after verifying this transaction in your Cash, GCash, or bank dashboard.`,
      confirmLabel: 'Confirm payment',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSaving(true);
    setFeedback(null);
    try {
      const paidAt = new Date().toISOString();
      await updateDoc(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), {
        paymentStatus: 'paid',
        paymentMethod: 'manual',
        paymentId: `manual_${race.id}_${foundRunner.uid}`.slice(0, 120),
        paymentPaidAt: paidAt,
      });
      setFeedback({ type: 'success', text: `Manual payment confirmed for ${foundRunner.fullName} • ₱${amount.toFixed(2)}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Could not confirm manual payment.' });
    } finally {
      setSaving(false);
    }
  };

  const handleBibUpdate = async () => {
    if (!foundRunner) return;
    const newBib = normalizeScanValue(nextBib);
    if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(newBib)) {
      setFeedback({ type: 'error', text: 'Use 1-20 letters, numbers, hyphens, or underscores for the bib.' });
      return;
    }
    if (newBib === foundRunner.bibNumber) {
      setEditingBib(false);
      return;
    }
    if (foundRunner.startsAfterBib || runnerProfiles.some((runner) => runner.startsAfterBib === foundRunner.bibNumber)) {
      setFeedback({ type: 'error', text: 'Unlink consecutive entries in the roster before changing this bib number.' });
      return;
    }
    if (selectedHasReads) {
      setFeedback({ type: 'error', text: 'Bib numbers are locked once this runner has timing reads. Correct the read first instead.' });
      return;
    }
    const conflict = runnerProfiles.find((runner) => normalizeScanValue(runner.bibNumber) === newBib && runner.uid !== foundRunner.uid);
    if (conflict) {
      setFeedback({ type: 'error', text: `Bib #${newBib} is already assigned to ${conflict.fullName}.` });
      return;
    }
    const approved = await confirm({
      title: `Change bib #${foundRunner.bibNumber} to #${newBib}?`,
      message: `Updates the race bib number for ${foundRunner.fullName}.`,
      confirmLabel: 'Update bib',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSaving(true);
    try {
      // If an operator corrects a bib to a future generated number (for example
      // 5-999), advance that distance's counter in the same transaction. This
      // keeps the next online registration from receiving the same physical bib.
      const distanceKm = race.distances.find((distance) => distance.label === foundRunner.distance)?.km;
      const generatedPrefix = distanceKm === undefined ? null : String(distanceKm);
      const generatedMatch = generatedPrefix
        ? new RegExp(`^${generatedPrefix.replace('.', '\\.')}-([0-9]+)$`).exec(newBib)
        : null;

      await runTransaction(db, async (transaction) => {
        transaction.update(doc(db, 'runners', `${foundRunner.uid}_${race.id}`), { bibNumber: newBib });

        if (generatedMatch) {
          const counterId = `${race.id}_${foundRunner.distance}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
          const counterRef = doc(db, 'bibCounters', counterId);
          const counterSnap = await transaction.get(counterRef);
          const currentCount = counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0;
          const correctedSequence = Number(generatedMatch[1]);
          if (correctedSequence > currentCount) {
            transaction.set(counterRef, { raceId: race.id, count: correctedSequence }, { merge: true });
          }
        }
      });
      setBibInput(newBib);
      setNextBib(newBib);
      setEditingBib(false);
      setFeedback({ type: 'success', text: `Race bib updated to #${newBib}.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to update race bib.' });
    } finally {
      setSaving(false);
    }
  };

  const handleBibScan = async (value: string): Promise<boolean> => {
    const parts = value.trim().split('|');
    if (parts[0] === 'RPCHIPv1') {
      if (parts[1] !== race.id) {
        setFeedback({ type: 'error', text: 'This bib QR belongs to a different race.' });
        return false;
      }
      setBibInput((parts[2] || '').toUpperCase());
    } else {
      setBibInput(value.trim().toUpperCase());
    }
    setFeedback(null);
    setShowBibScanner(false);
    return true;
  };

  const progressPct = runnerProfiles.length ? Math.round((assignedCount / runnerProfiles.length) * 100) : 0;

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Chip Assignment Roster */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
              Chip Assignment Roster
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
              {kitClaimedCount} kits claimed &bull; {assignedCount} / {runnerProfiles.length} chips assigned ({progressPct}%)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['unassigned', 'assigned', 'all'] as const).map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => setRosterFilter(filter)}
                className={`min-h-11 text-xs font-semibold uppercase tracking-wider px-3 sm:px-4 rounded-xl border transition-colors ${
                  rosterFilter === filter
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {filter}
              </button>
            ))}
          </div>
        </div>

        <div className="h-2 rounded-full bg-[var(--surface-inset)] overflow-hidden shrink-0" aria-hidden="true">
          <div className="h-full rounded-full bg-red-600 transition-[width] duration-200" style={{ width: `${progressPct}%` }} />
        </div>

        {runnerProfiles.length > 0 && (
          <div className="relative shrink-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <input
              type="search"
              placeholder="Search name or bib"
              value={rosterSearch}
              onChange={(e) => setRosterSearch(e.target.value)}
              className="w-full min-h-11 glass-inset pl-9 pr-4 py-2 text-xs font-semibold font-mono tracking-normal sm:tracking-wide text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
            />
          </div>
        )}

        <div className="space-y-2 max-h-[28rem] overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
          {runnerProfiles.length === 0 && <p className="text-xs text-[var(--text-secondary)] py-3">No runners registered yet.</p>}
          {runnerProfiles.length > 0 && filteredRoster.length === 0 && (
            <p className="text-xs text-[var(--text-secondary)] py-3">No runners match "{rosterSearch}".</p>
          )}
          {filteredRoster.map((r) => (
            <button
              key={r.uid}
              type="button"
              onClick={() => selectRunner(r)}
              className={`w-full min-h-11 flex items-center justify-between px-3 py-2 text-xs gap-2 rounded-xl border transition-colors text-left ${
                r.bibNumber.toUpperCase() === bibInput.trim().toUpperCase()
                  ? 'bg-red-600/10 border-red-600/45'
                  : 'glass-inset border-[var(--border-default)] hover:border-red-600/35'
              }`}
            >
              <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-primary)] font-semibold">{r.fullName}</span>
              <span className={`font-mono text-xs font-semibold shrink-0 max-w-[7.5rem] sm:max-w-[10rem] truncate ${
                r.kitClaimedAt
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : r.chipId
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-[var(--text-secondary)]'
              }`}>
                {r.kitClaimedAt ? 'KIT CLAIMED' : r.chipId || 'UNASSIGNED'}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Right 36% Desktop / Top Mobile: Sub-Mode Tabs + Kit Pairing Terminal */}
      <section className="timing-kit-panel order-1 lg:order-2 flex flex-col glass-panel lg:min-h-0 lg:h-full">
        {(can('roster.add') || can('roster.import')) && (
          <div className="timing-kit-tabs shrink-0" role="tablist" aria-label="Chip and roster actions">
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'assign'}
              onClick={() => setRightTab('assign')}
              className={`flex-1 min-h-11 px-3 rounded-xl border text-xs font-semibold uppercase tracking-wider transition-colors ${
                rightTab === 'assign'
                  ? 'bg-red-700 border-red-700 text-white'
                  : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Assign Chip
            </button>
            {can('roster.add') && (
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'add'}
                onClick={() => setRightTab('add')}
                className={`flex-1 min-h-11 px-3 rounded-xl border text-xs font-semibold uppercase tracking-wider transition-colors ${
                  rightTab === 'add'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Add Runner
              </button>
            )}
            {can('roster.import') && (
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'import'}
                onClick={() => setRightTab('import')}
                className={`flex-1 min-h-11 px-3 rounded-xl border text-xs font-semibold uppercase tracking-wider transition-colors ${
                  rightTab === 'import'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Import CSV
              </button>
            )}
          </div>
        )}

        <div className="space-y-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
          {rightTab === 'add' && can('roster.add') && (
            <ManualRunnerPanel race={race} runnerProfiles={runnerProfiles} />
          )}

          {rightTab === 'import' && can('roster.import') && (
            <RosterImportPanel race={race} runnerProfiles={runnerProfiles} />
          )}

          {rightTab === 'assign' && (
            <div className="space-y-6">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Race Kit Assignment
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-2 leading-relaxed">Select a bib, scan one chip with the USB keyboard scanner, then verify before assigning.</p>
              </div>

              <form onSubmit={handleAssign} className="space-y-3">
                <fieldset className="timing-kit-fields" disabled={!can('roster.chips')}>
                  <div>
                    <label htmlFor="timing-kit-bib" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-2">Bib Number</label>
                    <div className="flex gap-2">
                      <input
                        id="timing-kit-bib"
                        ref={bibInputRef}
                        type="text"
                        placeholder="TYPE OR SCAN BIB"
                        value={bibInput}
                        onChange={(e) => { setBibInput(e.target.value.toUpperCase()); setFeedback(null); }}
                        className="min-w-0 flex-1 min-h-11 glass-inset px-4 py-2 text-sm font-semibold font-mono tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                      />
                      <button
                        hidden={!can('roster.chips')}
                        type="button"
                        onClick={() => setShowBibScanner(true)}
                        className="min-w-11 min-h-11 px-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 text-[var(--text-primary)] flex items-center justify-center transition-colors"
                        title="Scan race bib QR"
                        aria-label="Scan race bib QR"
                      >
                        <QrCode className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {bibInput.trim() && (
                    foundRunner ? (
                      <div className="glass-inset px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{foundRunner.fullName}</p>
                          <p className="text-xs text-[var(--text-secondary)]">{foundRunner.distance} &bull; #{foundRunner.bibNumber} &bull; Shirt {foundRunner.shirtSize || 'unset'}</p>
                          {foundRunner.paymentStatus === 'pending' && foundRunner.paymentMethod === 'manual' && (
                            <p className="mt-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
                              Manual payment pending &bull; ₱{Number(foundRunner.paymentAmount || 0).toFixed(2)}{foundRunner.paymentReference ? ` • Ref: ${foundRunner.paymentReference}` : ''}
                            </p>
                          )}
                          {foundRunner.paymentStatus === 'paid' && (
                            <p className="mt-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                              Payment confirmed{foundRunner.paymentMethod ? ` • ${foundRunner.paymentMethod}` : ''}
                            </p>
                          )}
                          {foundRunner.emergencyContactName && foundRunner.emergencyContactPhone && (
                            <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">Emergency: {foundRunner.emergencyContactName} &bull; {foundRunner.emergencyContactPhone}</p>
                          )}
                        </div>
                        <div className="flex flex-col items-start sm:items-end gap-1 shrink-0 max-w-full">
                          <span className={`text-xs font-semibold uppercase tracking-wide px-3 py-1 rounded-full max-w-full truncate ${foundRunner.chipId ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-700/25' : 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-700/25'}`}>
                            {foundRunner.chipId ? `Chip: ${foundRunner.chipId}` : 'No Chip Yet'}
                          </span>
                          <span className={`text-xs font-semibold uppercase tracking-wide ${foundRunner.kitClaimedAt ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-secondary)]'}`}>
                            {foundRunner.kitClaimedAt ? 'Kit claimed' : 'Kit not claimed'}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs font-semibold text-red-700 dark:text-red-400">No runner found with that bib number.</p>
                    )
                  )}

                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <label htmlFor="timing-kit-chip" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Chip ID</label>
                      <span className="text-xs font-semibold flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Keyboard className="w-3.5 h-3.5" aria-hidden="true" /> Keyboard only</span>
                    </div>
                    <input
                      id="timing-kit-chip"
                      ref={chipInputRef}
                      type="text"
                      placeholder="SCAN CHIP WITH KEYBOARD"
                      value={chipInput}
                      onChange={(e) => setChipInput(e.target.value.toUpperCase())}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter') return;
                        event.preventDefault();
                        if (chipInput.trim()) setFeedback({ type: 'success', text: 'Chip captured. Verify the runner and chip ID, then click Assign Chip.' });
                      }}
                      autoComplete="off"
                      autoCapitalize="characters"
                      disabled={!foundRunner}
                      className="w-full min-h-11 glass-inset px-4 py-2 text-sm font-semibold font-mono tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50 disabled:opacity-50"
                    />
                    <p className="text-xs text-[var(--text-secondary)] mt-3 leading-relaxed">VF-787P bridge reads are disabled here to prevent nearby chips from mixing.</p>
                  </div>

                  <button
                    type="submit"
                    disabled={saving || !foundRunner}
                    className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Cpu className="w-4 h-4" />} Assign Chip
                  </button>
                </fieldset>
              </form>

              {foundRunner && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {editingBib ? (
                    <div className="sm:col-span-2 glass-inset p-3 space-y-2">
                      <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Correct race bib</label>
                      <div className="flex gap-2">
                        <input value={nextBib} onChange={(e) => setNextBib(e.target.value.toUpperCase())} className="min-w-0 flex-1 min-h-11 glass-inset px-3 py-2 text-xs font-semibold font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50" />
                        <button hidden={!can('roster.bibs')} type="button" onClick={handleBibUpdate} disabled={saving} className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider disabled:opacity-60">Save</button>
                        <button type="button" onClick={() => { setEditingBib(false); setNextBib(foundRunner.bibNumber); }} className="min-h-11 px-4 rounded-xl glass-inset text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Cancel</button>
                      </div>
                      {selectedHasReads && <p className="text-xs text-amber-800 dark:text-amber-300">Bib is locked because timing reads already exist.</p>}
                    </div>
                  ) : (
                    <button type="button" onClick={() => setEditingBib(true)} disabled={selectedHasReads} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 disabled:opacity-50 transition-colors">
                      {selectedHasReads ? 'Bib locked after timing' : 'Correct race bib'}
                    </button>
                  )}
                  {foundRunner.chipId && !editingBib && (
                    <button hidden={!can('roster.chips')} type="button" onClick={handleUnassign} disabled={saving} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 disabled:opacity-50 transition-colors">
                      Remove assigned chip
                    </button>
                  )}
                  {!editingBib && (
                    <button hidden={!can('roster.kits')} type="button" onClick={handleKitClaim} disabled={saving} className={`min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider disabled:opacity-50 transition-colors ${foundRunner.kitClaimedAt ? 'text-emerald-700 dark:text-emerald-400 hover:text-red-700' : 'text-[var(--text-secondary)] hover:text-emerald-700 dark:hover:text-emerald-400'}`}>
                      {foundRunner.kitClaimedAt ? 'Undo kit claimed' : 'Mark kit claimed'}
                    </button>
                  )}
                  {!editingBib && foundRunner.paymentStatus === 'pending' && foundRunner.paymentMethod === 'manual' && (
                    <button hidden={!can('payment.confirm')} type="button" onClick={handleConfirmManualPayment} disabled={saving} className="min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 hover:text-emerald-700 dark:hover:text-emerald-400 disabled:opacity-50 transition-colors">
                      Confirm manual payment
                    </button>
                  )}
                  {!editingBib && (
                    <button hidden={!can('roster.remove')} type="button" onClick={handleDeleteRunner} disabled={saving || selectedHasReads} className="sm:col-span-2 min-h-11 glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50 transition-colors">
                      {selectedHasReads ? 'Runner locked after timing reads' : 'Delete runner from race'}
                    </button>
                  )}
                </div>
              )}

              {feedback && (
                <p role="status" className={`text-xs font-semibold ${feedback.type === 'success' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                  {feedback.text}
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      {showBibScanner && (
        <QrScannerModal
          onClose={() => setShowBibScanner(false)}
          onScanSuccess={handleBibScan}
          successMessage=""
          errorMessage={feedback?.type === 'error' ? feedback.text : ''}
          title="Select Runner by Bib"
          subtitle="SCAN THE RUNNER'S RACE BIB QR"
          instructions="Scan a RacePulsePH bib QR code to select its runner for kit assignment."
        />
      )}
    </div>
  );
}

// ========== START ROLL CALL ==========

interface StartRollCallPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads: ChipRead[];
  startCheckpointId?: string;
  onOpenStartScanner: (distance: string) => void;
  onWaveUpdate?: (distance: string, action: 'start' | 'reset', startedAt?: string) => void;
}

// Roster checklist for the gun start: every registered runner ticks green the
// instant their chip crosses the start mat, so the race-in-charge can spot at
// a glance who the reader missed and needs a manual re-scan.
function StartRollCallPanel({ race, runnerProfiles, chipReads, startCheckpointId, onOpenStartScanner, onWaveUpdate }: StartRollCallPanelProps) {
  const { can } = useAccess();
  const { confirm, notify } = useFeedback();
  const [settingDistance, setSettingDistance] = useState<string | null>(null);
  const [editingGunTimeDistance, setEditingGunTimeDistance] = useState<string | null>(null);
  const [gunTimeInput, setGunTimeInput] = useState('');
  const [rollCallSearch, setRollCallSearch] = useState('');
  const [rollCallDistanceFilter, setRollCallDistanceFilter] = useState('all');

  const startedBibs = useMemo(() => {
    if (!startCheckpointId) return new Set<string>();
    return new Set(chipReads.filter((r) => r.checkpointId === startCheckpointId).map((r) => r.bibNumber));
  }, [chipReads, startCheckpointId]);

  // Free Slots must leave with their matching entry-category wave.  Grouping
  // by the timing wave (rather than display division) prevents a separate
  // Free Slots gun-start button and makes all runners share one official time.
  const distanceGroups = useMemo(() => {
    const groups = new Map<string, RunnerProfile[]>();
    runnerProfiles.forEach((runner) => {
      const wave = runnerWaveLabel(runner);
      const runners = groups.get(wave) || [];
      runners.push(runner);
      groups.set(wave, runners);
    });
    return Array.from(groups.entries())
      .map(([distance, runners]) => ({
        distance,
        runners: runners.sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true })),
      }))
      .sort((a, b) => a.distance.localeCompare(b.distance));
  }, [runnerProfiles]);
  const startedCount = runnerProfiles.filter((r) => startedBibs.has(r.bibNumber)).length;

  const visibleChecklistGroups = useMemo(() => {
    const term = rollCallSearch.trim().toUpperCase().replace(/^#/, '');
    return distanceGroups
      .filter((group) => rollCallDistanceFilter === 'all' || group.distance === rollCallDistanceFilter)
      .map((group) => ({
        ...group,
        runners: group.runners.filter((r) =>
          !term || r.bibNumber.toUpperCase().includes(term) || runnerTimingName(r).toUpperCase().includes(term)
        ),
      }))
      .filter((group) => group.runners.length > 0);
  }, [distanceGroups, rollCallDistanceFilter, rollCallSearch]);

  const persistWaveAction = async (
    distance: string,
    action: 'start' | 'reset',
    startedAt?: string,
  ) => {
    onWaveUpdate?.(distance, action, startedAt);
    void authenticatedFetch('/api/wave-starts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raceId: race.id, distance, action, ...(startedAt ? { startedAt } : {}) }),
    }).catch(() => undefined);

    const raceRef = doc(db, 'races', race.id);
    const waveStartTimes = { ...(race.waveStartTimes || {}) };
    if (action === 'start' && startedAt) {
      waveStartTimes[distance] = startedAt;
      delete waveStartTimes[`${distance} Free Slots`];
      // Only include gunStartTime on first wave so multi-wave updates satisfy firestore.rules.
      await updateDoc(raceRef, {
        waveStartTimes,
        ...(!race.gunStartTime ? { gunStartTime: startedAt } : {}),
      });
    } else {
      delete waveStartTimes[distance];
      delete waveStartTimes[`${distance} Free Slots`];
      await updateDoc(raceRef, {
        waveStartTimes,
        ...(Object.keys(waveStartTimes).length === 0 ? { gunStartTime: '' } : {}),
      });
    }
  };

  const handleStartWave = async (distance: string) => {
    if (race.completedAt) {
      notify({
        tone: 'info',
        title: 'Race timing is closed',
        message: 'Reopen timing before starting another wave.',
      });
      return;
    }
    setSettingDistance(distance);
    // Open the scan station immediately. Local/LAN state updates immediately
    // while Firestore sync queues safely even when offline.
    onOpenStartScanner(distance);
    try {
      const startedAt = new Date().toISOString();
      await persistWaveAction(distance, 'start', startedAt);
    } catch (err: any) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      notify({ tone: 'error', title: 'Start wave failed', message: err.message || `Failed to start the ${distance} clock.` });
    } finally {
      setSettingDistance(null);
    }
  };

  const handleResetWave = async (distance: string) => {
    const approved = await confirm({
      title: `Reset ${distance} gun time?`,
      message: 'Only reset the wave clock before runners leave the start line. Existing individual chip starts remain intact.',
      confirmLabel: 'Reset gun time',
      cancelLabel: 'Keep gun time',
      destructive: true,
    });
    if (!approved) return;
    setSettingDistance(distance);
    try {
      await persistWaveAction(distance, 'reset');
      notify({ tone: 'info', title: `${distance} clock reset`, message: 'The wave gun start time was cleared.' });
    } catch (err: any) {
      notify({ tone: 'error', title: 'Reset failed', message: err.message || `Failed to reset the ${distance} clock.` });
    } finally {
      setSettingDistance(null);
    }
  };

  const openGunTimeEditor = (distance: string) => {
    setGunTimeInput(toLocalDateTimeInputValue(getWaveStartTime(race, distance), race.date));
    setEditingGunTimeDistance(distance);
  };

  const handleSaveGunTime = async (distance: string) => {
    const parsedTime = new Date(gunTimeInput);
    if (!gunTimeInput || Number.isNaN(parsedTime.getTime())) {
      notify({ tone: 'error', title: 'Gun time required', message: 'Enter the verified gun start date and time first.' });
      return;
    }
    const approved = await confirm({
      title: `Save official ${distance} gun time?`,
      message: `Sets ${formatDateTime(parsedTime)} as the official ${distance} gun time. Finishers without an individual Start read will recalculate using this time.`,
      confirmLabel: 'Save gun time',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSettingDistance(distance);
    try {
      const startedAt = parsedTime.toISOString();
      await persistWaveAction(distance, 'start', startedAt);
      setEditingGunTimeDistance(null);
      setGunTimeInput('');
      notify({ tone: 'success', title: `${distance} gun time saved`, message: formatDateTime(parsedTime) });
    } catch (err: any) {
      notify({ tone: 'error', title: 'Save failed', message: err.message || `Failed to save the ${distance} gun time.` });
    } finally {
      setSettingDistance(null);
    }
  };

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Start Line Checklist */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
              <ListChecks className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Who's In The Race
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1">Runners mark started automatically when crossing the Start mat.</p>
          </div>
          <span className="text-xs font-mono font-semibold text-[var(--text-primary)] tabular-nums shrink-0">{startedCount} / {runnerProfiles.length} started</span>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 shrink-0">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <input
              type="search"
              value={rollCallSearch}
              onChange={(event) => setRollCallSearch(event.target.value)}
              placeholder="Search name or bib"
              className="w-full min-h-11 glass-inset pl-9 pr-3 py-2 text-xs font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
            />
          </div>
          {distanceGroups.length > 1 && (
            <Select
              aria-label="Filter start checklist by wave"
              value={rollCallDistanceFilter}
              onChange={setRollCallDistanceFilter}
              surface="inset"
              size="md"
              className="w-full sm:w-auto sm:min-w-[150px] shrink-0"
              triggerClassName="text-xs"
              options={[
                { value: 'all', label: 'All waves' },
                ...distanceGroups.map((group) => ({ value: group.distance, label: group.distance })),
              ]}
            />
          )}
        </div>

        <div className="space-y-4 max-h-[28rem] overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
          {!startCheckpointId ? (
            <p className="text-xs font-semibold text-red-700 dark:text-red-400 py-2">This race has no Start checkpoint configured yet. Add one in Race Setup first.</p>
          ) : distanceGroups.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-2">No runners registered yet.</p>
          ) : visibleChecklistGroups.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-2">No runners match your filter.</p>
          ) : (
            visibleChecklistGroups.map((group) => {
              const groupStarted = group.runners.filter((r) => startedBibs.has(r.bibNumber)).length;
              return (
                <div key={group.distance} className="space-y-2">
                  <div className="flex items-center justify-between gap-2 sticky top-0 bg-[var(--surface-card)] py-1 z-10 border-b border-[var(--border-default)]">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">{group.distance}</h4>
                    <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">{groupStarted}/{group.runners.length} started</span>
                  </div>
                  <div className="space-y-2">
                    {group.runners.map((r) => {
                      const started = startedBibs.has(r.bibNumber);
                      return (
                        <div key={r.uid} className={`flex items-center justify-between px-3 py-3 text-xs gap-2 rounded-xl border ${started ? 'bg-emerald-500/10 border-emerald-700/25' : 'glass-inset border-transparent'}`}>
                          {started ? <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" /> : <Circle className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />}
                          <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
                          <span className="min-w-0 flex-1 truncate text-[var(--text-primary)] font-semibold">{runnerTimingName(r)}</span>
                          <span className={`text-xs font-semibold uppercase tracking-wider shrink-0 ${started ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-secondary)]'}`}>
                            {started ? 'Started' : 'Pending'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Right 36% Desktop / Top Mobile: Distance Wave Start Controls */}
      <section className="order-1 lg:order-2 glass-panel p-4 flex flex-col gap-3 lg:min-h-0 lg:h-full">
        <div className="shrink-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
            <PlayCircle className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Distance Wave Starts
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-1">Fire each wave when runners leave the start line. Free Slots inherit their matching division's gun clock.</p>
        </div>

        <div className="space-y-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
          {distanceGroups.length === 0 && <p className="text-xs text-[var(--text-secondary)]">Wave controls appear once runners are registered.</p>}
          {distanceGroups.map((group) => {
            const waveStartTime = getWaveStartTime(race, group.distance);
            const settingThisWave = settingDistance === group.distance;
            const editingThisWave = editingGunTimeDistance === group.distance;
            return (
              <div key={group.distance} className="glass-inset px-4 py-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold font-display text-[var(--text-primary)]">{group.distance}</span>
                  {waveStartTime ? <LiveClock gunStartTime={waveStartTime} /> : <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Not started</span>}
                </div>

                {editingThisWave ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">Verified official gun time</label>
                    <input
                      type="datetime-local"
                      step="0.001"
                      value={gunTimeInput}
                      onChange={(event) => setGunTimeInput(event.target.value)}
                      disabled={!!settingDistance}
                      className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-amber-500/50 disabled:opacity-60"
                    />
                    <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{gunTimeInput ? formatClockTime(new Date(gunTimeInput)) : '--'}</p>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">Applies to finishers without an individual Start read. Chip-start times stay unchanged.</p>
                    <div className="flex gap-2">
                      <button hidden={!can('timing.reset')} type="button" onClick={() => void handleSaveGunTime(group.distance)} disabled={!!settingDistance} className="flex-1 min-h-11 rounded-xl bg-amber-500 hover:bg-amber-400 px-3 text-xs font-semibold uppercase tracking-wider text-black disabled:opacity-60">
                        {settingThisWave ? 'Saving...' : 'Save gun time'}
                      </button>
                      <button type="button" onClick={() => { setEditingGunTimeDistance(null); setGunTimeInput(''); }} disabled={!!settingDistance} className="min-h-11 rounded-xl border border-[var(--border-default)] glass-inset px-3 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] disabled:opacity-60">Cancel</button>
                    </div>
                  </div>
                ) : waveStartTime ? (
                  <div className="space-y-3">
                    <p className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">Gun fired: {formatClockTime(waveStartTime)}</p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenStartScanner(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 hover:bg-emerald-700 hover:text-white disabled:opacity-50 transition-colors"
                      >
                        Arm Start RFID
                      </button>
                      <button
                        type="button"
                        onClick={() => openGunTimeEditor(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-amber-700/35 bg-amber-500/10 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 hover:bg-amber-500 hover:text-black disabled:opacity-50 transition-colors"
                      >
                        Correct gun time
                      </button>
                      <button
                        hidden={!can('timing.reset')}
                        type="button"
                        onClick={() => void handleResetWave(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-red-600/35 bg-red-600/10 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-50 flex items-center gap-2 transition-colors"
                      >
                        {settingThisWave ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />} Reset
                      </button>
                    </div>
                  </div>
                ) : race.completedAt ? (
                  <button
                    type="button"
                    onClick={() => openGunTimeEditor(group.distance)}
                    disabled={!!settingDistance}
                    className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-black bg-amber-500 hover:bg-amber-400 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    Set official gun time
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleStartWave(group.distance)}
                    disabled={!!settingDistance}
                    className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    {settingThisWave ? <RefreshCw className="w-4 h-4 animate-spin" /> : <PlayCircle className="w-4 h-4" />} {settingThisWave ? 'Starting...' : `Start ${group.distance} & Arm RFID`}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

// ========== PAYMENT REVIEW ==========

interface PaymentListPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
}

type PaymentFilter = 'all' | 'pending' | 'paid';

function PaymentListPanel({ race, runnerProfiles }: PaymentListPanelProps) {
  const { can } = useAccess();
  const { confirm, notify } = useFeedback();
  const [filter, setFilter] = useState<PaymentFilter>('all');
  const [queryText, setQueryText] = useState('');
  const [distanceFilter, setDistanceFilter] = useState('all');
  const [busyRunnerUid, setBusyRunnerUid] = useState<string | null>(null);

  const paymentRunners = useMemo(
    () => runnerProfiles.filter((runner) => runner.paymentStatus === 'pending' || runner.paymentStatus === 'paid'),
    [runnerProfiles],
  );
  const distances = useMemo(
    () => [...new Set(paymentRunners.map((runner) => runner.distance))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [paymentRunners],
  );
  const summary = useMemo(() => {
    const pending = paymentRunners.filter((runner) => runner.paymentStatus === 'pending');
    const paid = paymentRunners.filter((runner) => runner.paymentStatus === 'paid');
    const sum = (items: RunnerProfile[]) => items.reduce((total, runner) => total + Math.max(0, Number(runner.paymentAmount || 0)), 0);
    return {
      pendingCount: pending.length,
      pendingAmount: sum(pending),
      paidCount: paid.length,
      paidAmount: sum(paid),
    };
  }, [paymentRunners]);
  const visiblePayments = useMemo(() => {
    const term = queryText.trim().toUpperCase().replace(/^#/, '');
    return [...paymentRunners]
      .filter((runner) => filter === 'all' || runner.paymentStatus === filter)
      .filter((runner) => distanceFilter === 'all' || runner.distance === distanceFilter)
      .filter((runner) => !term
        || runner.fullName.toUpperCase().includes(term)
        || runner.bibNumber.toUpperCase().includes(term)
        || (runner.paymentReference || '').toUpperCase().includes(term))
      .sort((a, b) => {
        if (a.paymentStatus !== b.paymentStatus) return a.paymentStatus === 'pending' ? -1 : 1;
        return a.fullName.localeCompare(b.fullName);
      });
  }, [distanceFilter, filter, paymentRunners, queryText]);

  const confirmManualPayment = async (runner: RunnerProfile) => {
    if (!can('payment.confirm') || runner.paymentStatus !== 'pending' || runner.paymentMethod !== 'manual') return;
    const amount = Math.max(0, Number(runner.paymentAmount || 0));
    const reference = runner.paymentReference || 'No reference supplied';
    const approved = await confirm({
      title: `Confirm payment for bib #${runner.bibNumber}?`,
      message: `${runner.fullName}, ₱${amount.toFixed(2)}, reference: ${reference}. Confirm only after checking your GCash, bank, or cash record.`,
      confirmLabel: 'Confirm payment',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setBusyRunnerUid(runner.uid);
    try {
      const paidAt = new Date().toISOString();
      await updateDoc(doc(db, 'runners', `${runner.uid}_${race.id}`), {
        paymentStatus: 'paid',
        paymentMethod: 'manual',
        paymentId: `manual_${race.id}_${runner.uid}`.slice(0, 120),
        paymentPaidAt: paidAt,
      });
      notify({ tone: 'success', title: 'Payment confirmed', message: `${runner.fullName} is marked paid.` });
    } catch (error: any) {
      notify({ tone: 'error', title: 'Payment not confirmed', message: error.message || 'Try again after checking your connection.' });
    } finally {
      setBusyRunnerUid(null);
    }
  };

  return (
    <section className="glass-panel flex flex-col gap-4 p-4 lg:flex-1 lg:min-h-0" aria-labelledby="payment-list-heading">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between shrink-0">
        <div>
          <h2 id="payment-list-heading" className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <CheckCircle2 className="h-5 w-5 text-red-700 dark:text-red-400" aria-hidden="true" /> Payment list
          </h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">Review manual references and payment status for {race.name}.</p>
        </div>
        <span className="text-xs font-mono font-semibold tabular-nums text-[var(--text-secondary)]">{paymentRunners.length} payment records</span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 shrink-0" aria-label="Payment totals">
        <div className="glass-inset px-3 py-3">
          <p className="text-xs text-[var(--text-secondary)]">Pending manual payments</p>
          <p className="mt-1 text-base font-semibold tabular-nums text-amber-800 dark:text-amber-300">{summary.pendingCount} <span className="text-xs font-normal">runner{summary.pendingCount === 1 ? '' : 's'}</span></p>
          <p className="mt-1 text-xs font-mono tabular-nums text-[var(--text-secondary)]">₱{summary.pendingAmount.toFixed(2)}</p>
        </div>
        <div className="glass-inset px-3 py-3">
          <p className="text-xs text-[var(--text-secondary)]">Confirmed payments</p>
          <p className="mt-1 text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{summary.paidCount} <span className="text-xs font-normal">runner{summary.paidCount === 1 ? '' : 's'}</span></p>
          <p className="mt-1 text-xs font-mono tabular-nums text-[var(--text-secondary)]">₱{summary.paidAmount.toFixed(2)}</p>
        </div>
        <div className="glass-inset px-3 py-3">
          <p className="text-xs text-[var(--text-secondary)]">Registered payment value</p>
          <p className="mt-1 text-base font-semibold tabular-nums text-[var(--text-primary)]">₱{(summary.pendingAmount + summary.paidAmount).toFixed(2)}</p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">Includes pending and confirmed records</p>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row shrink-0">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
          <input
            type="search"
            value={queryText}
            onChange={(event) => setQueryText(event.target.value)}
            placeholder="Search name, bib, or ref"
            className="min-h-11 w-full glass-inset py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
          />
        </div>
        {distances.length > 1 && (
          <Select
            aria-label="Filter payments by distance"
            value={distanceFilter}
            onChange={setDistanceFilter}
            surface="inset"
            size="md"
            className="w-full sm:w-auto sm:min-w-[160px] shrink-0"
            options={[
              { value: 'all', label: 'All distances' },
              ...distances.map((distance) => ({ value: distance, label: distance })),
            ]}
          />
        )}
      </div>

      <div className="flex flex-wrap gap-2 shrink-0" role="tablist" aria-label="Payment status filters">
        {([
          ['all', `All (${paymentRunners.length})`],
          ['pending', `Pending (${summary.pendingCount})`],
          ['paid', `Paid (${summary.paidCount})`],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={filter === value}
            onClick={() => setFilter(value)}
            className={`min-h-11 rounded-xl border px-4 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
              filter === value
                ? 'border-red-700 bg-red-700 text-white'
                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-2 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-1">
        {paymentRunners.length === 0 ? (
          <div className="glass-inset px-4 py-8 text-center">
            <p className="text-sm font-semibold text-[var(--text-primary)]">No payment records yet</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">Manual or online payment registrations will appear here.</p>
          </div>
        ) : visiblePayments.length === 0 ? (
          <div className="glass-inset px-4 py-8 text-center">
            <p className="text-sm font-semibold text-[var(--text-primary)]">No matching payment records</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">Change the search or filter to view another payment.</p>
          </div>
        ) : visiblePayments.map((runner) => {
          const isPendingManual = runner.paymentStatus === 'pending' && runner.paymentMethod === 'manual';
          const isBusy = busyRunnerUid === runner.uid;
          return (
            <article key={runner.uid} className="glass-inset flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{runner.fullName}</p>
                  <span className="font-mono text-xs font-semibold text-[var(--text-secondary)]">#{runner.bibNumber}</span>
                  <span className={`text-xs font-semibold ${runner.paymentStatus === 'paid' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-800 dark:text-amber-300'}`}>
                    {runner.paymentStatus === 'paid' ? 'Paid' : 'Pending'}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                  <span>{runner.distance}</span>
                  <span className="capitalize">{runner.paymentMethod || 'Manual'} payment</span>
                  {runner.paymentReference && <span className="font-mono break-all">Ref: {runner.paymentReference}</span>}
                  {runner.paymentPaidAt && <span>Confirmed {formatDateTime(runner.paymentPaidAt)}</span>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3 sm:flex-col sm:items-end sm:gap-1">
                <p className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">₱{Math.max(0, Number(runner.paymentAmount || 0)).toFixed(2)}</p>
                {isPendingManual && can('payment.confirm') && (
                  <button
                    type="button"
                    onClick={() => void confirmManualPayment(runner)}
                    disabled={isBusy}
                    className="min-h-11 rounded-xl border border-emerald-700/35 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-700 hover:text-white dark:text-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isBusy ? 'Confirming...' : 'Confirm payment'}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ========== RUNNER ROSTER ==========

interface RunnerRosterPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
}

export function RunnerRosterPanel({ race, runnerProfiles }: RunnerRosterPanelProps) {
  const { can } = useAccess();
  const { notify } = useFeedback();
  const [rosterSearch, setRosterSearch] = useState('');
  const [distanceFilter, setDistanceFilter] = useState('all');
  const [sortBy, setSortBy] = useState<RosterSortBy>('bib');
  const [sortDirection, setSortDirection] = useState<RosterSortDirection>('asc');
  const distanceGroups = useMemo(
    () => groupRunnersByDistance(runnerProfiles, { sortBy, sortDirection }),
    [runnerProfiles, sortBy, sortDirection],
  );
  const effectiveDistanceFilter = useMemo(
    () => (distanceFilter === 'all' || distanceGroups.some((g) => g.distance === distanceFilter) ? distanceFilter : 'all'),
    [distanceFilter, distanceGroups],
  );
  const visibleGroups = useMemo(() => {
    const term = rosterSearch.trim().toUpperCase().replace(/^#/, '');
    return distanceGroups
      .filter((group) => effectiveDistanceFilter === 'all' || group.distance === effectiveDistanceFilter)
      .map((group) => ({
        ...group,
        runners: group.runners.filter((r) =>
          !term || r.bibNumber.toUpperCase().includes(term) || r.fullName.toUpperCase().includes(term)
        ),
      }))
      .filter((group) => group.runners.length > 0);
  }, [distanceGroups, effectiveDistanceFilter, rosterSearch]);

  const visibleRunnerCount = useMemo(
    () => visibleGroups.reduce((sum, group) => sum + group.runners.length, 0),
    [visibleGroups],
  );
  const hasActiveFilter = Boolean(rosterSearch.trim()) || effectiveDistanceFilter !== 'all';

  const handleDownload = async () => {
    if (!(await generateRunnerRosterPdf(race, runnerProfiles))) {
      notify({ tone: 'info', title: 'Empty roster', message: 'No registered runners for this race yet.' });
    }
  };

  return (
    <div className="glass-panel p-4 flex flex-col gap-3 lg:flex-1 lg:min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
            <Users2 className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Registered Runners by Distance
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
            {runnerProfiles.length} total registered{hasActiveFilter ? ` • ${visibleRunnerCount} shown` : ''}
          </p>
        </div>
        <button
          hidden={!can('roster.export')}
          type="button"
          onClick={handleDownload}
          className="min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white flex items-center justify-center gap-2 transition-colors shrink-0"
        >
          <FileDown className="w-4 h-4" aria-hidden="true" /> Download PDF
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-2 shrink-0">
        <div className="relative flex-1 min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
          <input
            type="search"
            value={rosterSearch}
            onChange={(event) => setRosterSearch(event.target.value)}
            placeholder="Search name or bib"
            className="w-full min-h-11 glass-inset pl-9 pr-3 py-2 text-xs font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
          />
        </div>
        {distanceGroups.length > 1 && (
          <Select
            aria-label="Filter roster by distance"
            value={effectiveDistanceFilter}
            onChange={setDistanceFilter}
            surface="inset"
            size="md"
            className="w-full sm:w-auto sm:min-w-[160px] shrink-0"
            triggerClassName="text-xs"
            options={[
              { value: 'all', label: 'All distances' },
              ...distanceGroups.map((group) => ({ value: group.distance, label: group.distance })),
            ]}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Sort roster by">
          {([
            ['bib', 'Bib'],
            ['alphabetical', 'Alphabetical'],
            ['date', 'By Date'],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={sortBy === value}
              onClick={() => setSortBy(value)}
              className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                sortBy === value
                  ? 'border-red-700 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Sort direction">
          {([
            ['asc', 'Ascending', ArrowUp],
            ['desc', 'Descending', ArrowDown],
          ] as const).map(([value, label, Icon]) => {
            const active = sortDirection === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => setSortDirection(value)}
                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                  active
                    ? 'border-red-600/60 dark:border-red-400/60 bg-red-50 dark:bg-red-950/45 text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-red-700 dark:text-red-400' : ''}`} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-4 max-h-[28rem] overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
        {distanceGroups.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)] py-2">No runners registered yet.</p>
        ) : visibleGroups.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)] py-2">No runners match your filter.</p>
        ) : (
          visibleGroups.map((group) => (
            <div key={group.distance} className="space-y-2">
              <div className="flex items-center justify-between gap-2 sticky top-0 bg-[var(--surface-card)] py-1 z-10 border-b border-[var(--border-default)]">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">{group.distance}</h4>
                <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">{group.runners.length} runners</span>
              </div>
              <div className="space-y-2">
                {group.runners.map((r) => (
                  <div key={r.uid} data-roster-row="true" className="flex items-center justify-between glass-inset px-3 py-3 text-xs gap-2">
                    <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
                    <div className="flex-1 min-w-0">
                      <span className="block truncate text-[var(--text-primary)] font-semibold">{r.fullName}</span>
                      {sortBy === 'date' && (
                        <span className="block sm:hidden text-[var(--text-secondary)] font-mono tabular-nums mt-0.5">
                          {formatRosterRegistrationDate(r.createdAt)}
                        </span>
                      )}
                    </div>
                    {sortBy === 'date' && (
                      <span className="hidden sm:inline text-[var(--text-secondary)] font-mono shrink-0 tabular-nums">
                        {formatRosterRegistrationDate(r.createdAt)}
                      </span>
                    )}
                    <span className="text-[var(--text-secondary)] shrink-0 tabular-nums">{r.ageNotProvided ? 'Age --' : `${r.gender === 'male' ? 'M' : 'F'} • ${r.age}`}</span>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ========== LIVE RANKINGS / BIG-SCREEN DISPLAY ==========

interface RaceRankingsPanelProps {
  race: Race;
  results: RunnerResult[];
  recentlyDequeued?: DequeuedFinisherRecord[];
  busyFinisherBib?: string | null;
  onDequeueFinisher?: (result: RunnerResult) => Promise<void>;
  onDisqualifyFinisher?: (result: RunnerResult, reason: string) => Promise<void>;
  onReinstateFinisher?: (result: RunnerResult) => Promise<void>;
  onRestoreDequeued?: (entry: DequeuedFinisherRecord) => Promise<void>;
  onDismissDequeued?: (bibNumber: string) => void;
}

export function RaceRankingsPanel({
  race,
  results,
  recentlyDequeued = [],
  busyFinisherBib = null,
  onDequeueFinisher,
  onDisqualifyFinisher,
  onReinstateFinisher,
  onRestoreDequeued,
  onDismissDequeued,
}: RaceRankingsPanelProps) {
  const { can, authority } = useAccess();
  const { notify } = useFeedback();
  const [presenting, setPresenting] = useState(false);
  const [reviewWindow, setReviewWindow] = useState(String(race.finishReviewWindowMs ?? 0));
  const [reviewError, setReviewError] = useState('');
  const [savingReview, setSavingReview] = useState(false);
  const [rankingSearch, setRankingSearch] = useState('');
  const [rankingFilter, setRankingFilter] = useState<'all' | 'flagged' | 'invalidated'>('all');
  const [managingFinisher, setManagingFinisher] = useState<RunnerResult | null>(null);
  const [dqReasonInput, setDqReasonInput] = useState(DQ_PRESET_REASONS[0]);
  const [dqReasonError, setDqReasonError] = useState('');
  const cancelManageRef = useRef<HTMLButtonElement>(null);

  useEffect(() => setReviewWindow(String(race.finishReviewWindowMs ?? 0)), [race.id, race.finishReviewWindowMs]);
  useEffect(() => {
    setRankingSearch('');
    setRankingFilter('all');
    setManagingFinisher(null);
    setDqReasonError('');
  }, [race.id]);

  const saveReviewWindow = async () => {
    const value = Number(reviewWindow);
    if (!reviewWindow.trim() || !Number.isFinite(value) || value < 0 || value > 60000) { setReviewError('Enter a window from 0 to 60000 milliseconds.'); return; }
    setSavingReview(true);
    try { await updateDoc(doc(db, 'races', race.id), { finishReviewWindowMs: value }); setReviewError(''); }
    catch { setReviewError('Could not save the review window.'); }
    finally { setSavingReview(false); }
  };

  const canManageFinishers = Boolean(
    (onDequeueFinisher || onDisqualifyFinisher || onReinstateFinisher)
    && (authority || can('timing.correct') || (can('timing.scan') && !race.completedAt)),
  );

  const rankingFolders = useMemo(() => groupRankingFolders(results), [results]);
  const flaggedResults = useMemo(
    () => results.filter((result) => result.rank !== undefined && finisherAnomalyLabels(result).length > 0),
    [results],
  );
  const disqualifiedResults = useMemo(
    () => results.filter((result) => result.disqualified),
    [results],
  );

  const searchTerm = rankingSearch.trim().toLowerCase().replace(/^#/, '');
  const isSearching = searchTerm.length > 0;

  const matchesFinisherSearch = (bibNumber: string, profile?: RunnerProfile, fallbackName?: string): boolean => {
    if (!searchTerm) return true;
    const candidates = [bibNumber, `Bib ${bibNumber}`];
    if (profile && !profile.isFreeSlot) {
      candidates.push(profile.fullName, ...(profile.teamMembers || []));
    } else if (fallbackName) {
      candidates.push(fallbackName);
    }
    return candidates.some((value) => value.toLowerCase().includes(searchTerm));
  };

  const filteredDisqualified = useMemo(
    () => disqualifiedResults.filter((result) => matchesFinisherSearch(result.bibNumber, result.runnerProfile)),
    [disqualifiedResults, searchTerm],
  );
  const filteredDequeued = useMemo(
    () => recentlyDequeued.filter((entry) => matchesFinisherSearch(entry.bibNumber, undefined, entry.runnerName)),
    [recentlyDequeued, searchTerm],
  );

  const folderSourceResults = rankingFilter === 'flagged' ? flaggedResults : results;
  const visibleFolders = useMemo(
    () => groupRankingFolders(folderSourceResults, rankingSearch),
    [folderSourceResults, rankingSearch],
  );

  const matchCount = visibleFolders.reduce((sum, folder) => sum + folder.finisherCount, 0);
  const totalFinishers = rankingFolders.reduce((sum, folder) => sum + folder.finisherCount, 0);
  const flaggedCount = flaggedResults.length;
  const invalidatedCount = disqualifiedResults.length + recentlyDequeued.length;

  const openManageFinisher = (result: RunnerResult) => {
    setManagingFinisher(result);
    setDqReasonInput(result.missingIntermediateLabels?.length ? 'Missed checkpoint or course cut' : DQ_PRESET_REASONS[0]);
    setDqReasonError('');
  };

  const handleConfirmDequeue = async () => {
    if (!managingFinisher || !onDequeueFinisher) return;
    const target = managingFinisher;
    setManagingFinisher(null);
    await onDequeueFinisher(target);
  };

  const handleConfirmDq = async () => {
    if (!managingFinisher || !onDisqualifyFinisher) return;
    const cleaned = dqReasonInput.trim();
    if (!cleaned) {
      setDqReasonError('Select or enter a disqualification reason.');
      return;
    }
    const target = managingFinisher;
    setManagingFinisher(null);
    await onDisqualifyFinisher(target, cleaned);
  };

  if (presenting) {
    return <LiveRankingsScreen race={race} results={results} onClose={() => setPresenting(false)} />;
  }

  const showRankedFolders = rankingFilter !== 'invalidated';
  const showInvalidatedTray = rankingFilter === 'invalidated'
    || (rankingFilter === 'all' && (isSearching ? (filteredDisqualified.length > 0 || filteredDequeued.length > 0) : invalidatedCount > 0));

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Ranked Folders & Results */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        {(rankingFolders.length > 0 || invalidatedCount > 0) ? (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
              <div className="relative flex-1 min-w-0">
                <label htmlFor="ranking-search" className="sr-only">Search rankings by name or bib number</label>
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 w-4 h-4 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  id="ranking-search"
                  type="search"
                  value={rankingSearch}
                  onChange={(event) => setRankingSearch(event.target.value)}
                  placeholder="Search name or bib"
                  className="w-full min-h-11 glass-inset py-2 pl-9 pr-11 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50 [&::-webkit-search-cancel-button]:appearance-none"
                />
                {rankingSearch && (
                  <button
                    type="button"
                    onClick={() => setRankingSearch('')}
                    aria-label="Clear ranking search"
                    className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                  >
                    <X aria-hidden="true" className="w-4 h-4" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2 shrink-0" role="group" aria-label="Filter finisher views">
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'all'}
                  onClick={() => setRankingFilter('all')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors ${rankingFilter === 'all' ? 'border-red-700 bg-red-700 text-white' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  All Ranked ({totalFinishers})
                </button>
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'flagged'}
                  onClick={() => setRankingFilter('flagged')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors flex items-center gap-2 ${rankingFilter === 'flagged' ? 'border-amber-500 bg-amber-500 text-black' : flaggedCount > 0 ? 'border-amber-700/35 bg-amber-500/10 text-amber-800 dark:text-amber-300' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> Flagged ({flaggedCount})
                </button>
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'invalidated'}
                  onClick={() => setRankingFilter('invalidated')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors flex items-center gap-2 ${rankingFilter === 'invalidated' ? 'border-rose-700 bg-rose-700 text-white' : invalidatedCount > 0 ? 'border-rose-700/35 bg-rose-500/10 text-rose-700 dark:text-rose-400' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  <Ban className="w-3.5 h-3.5" aria-hidden="true" /> DQ &amp; Dequeued ({invalidatedCount})
                </button>
              </div>
            </div>

            <div className="space-y-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
              {showRankedFolders && (
                <div className="space-y-3">
                  <p role="status" className="text-xs text-[var(--text-secondary)]">
                    {rankingFilter === 'flagged'
                      ? (flaggedCount === 0
                        ? 'No flagged finishers right now. All ranked finishers passed checkpoint and close-finish checks.'
                        : `${matchCount} flagged finisher${matchCount === 1 ? '' : 's'} shown with official rank intact. Review or dequeue/DQ invalid scans below.`)
                      : isSearching
                        ? `${matchCount} matching finisher${matchCount === 1 ? '' : 's'}. Official ranks are shown.`
                        : 'Open a distance folder to browse entry divisions and age-category rankings.'}
                  </p>

                  {rankingFolders.length === 0 && !isSearching && (
                    <p className="glass-inset p-4 text-xs text-[var(--text-secondary)]">
                      No active ranked finishers right now. Re-scan the finish line or use Restore / Reinstate in the panel below.
                    </p>
                  )}

                  {isSearching && visibleFolders.length === 0 && filteredDisqualified.length === 0 && filteredDequeued.length === 0 && (
                    <p className="glass-inset p-4 text-sm text-[var(--text-secondary)]">
                      No rankings match "{rankingSearch.trim()}". Try another name or bib number.
                    </p>
                  )}

                  {visibleFolders.map((folder) => (
                    <details key={`${rankingFilter}-${isSearching ? rankingSearch : 'browse'}-${folder.distance}`} open={isSearching || rankingFilter === 'flagged' || undefined} className="group/distance glass-inset overflow-hidden">
                      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600">
                        <Folder aria-hidden="true" className="w-5 h-5 shrink-0 text-red-700 dark:text-red-400 group-open/distance:hidden" />
                        <FolderOpen aria-hidden="true" className="hidden w-5 h-5 shrink-0 text-red-700 dark:text-red-400 group-open/distance:block" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-[var(--text-primary)]">{folder.distance}</span>
                          <span className="block mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
                            {folder.subcategories.length} subcategor{folder.subcategories.length === 1 ? 'y' : 'ies'} &bull; {folder.finisherCount} {isSearching || rankingFilter === 'flagged' ? 'matching' : 'finished'}
                          </span>
                        </span>
                        <ChevronRight aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--text-secondary)] group-open/distance:rotate-90" />
                      </summary>
                      <div className="border-t border-[var(--border-default)] px-3 pb-3 sm:px-4">
                        {folder.subcategories.map((category) => (
                          <details key={category.id} open={isSearching || rankingFilter === 'flagged' || undefined} className="group/category border-b last:border-b-0 border-[var(--border-default)]">
                            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 py-3 [&::-webkit-details-marker]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 rounded-lg">
                              <Folder aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--text-secondary)] group-open/category:hidden" />
                              <FolderOpen aria-hidden="true" className="hidden w-4 h-4 shrink-0 text-red-700 dark:text-red-400 group-open/category:block" />
                              <span className="min-w-0 flex-1 text-xs font-semibold text-[var(--text-primary)]">{category.label}</span>
                              <span className="text-xs text-[var(--text-secondary)] shrink-0 tabular-nums">
                                {category.results.length} {isSearching || rankingFilter === 'flagged' ? 'matching' : 'finished'}
                              </span>
                              <ChevronRight aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--text-secondary)] group-open/category:rotate-90" />
                            </summary>
                            <ol aria-label={`${folder.distance} ${category.label}`} className="space-y-2 pb-3">
                              {category.results.map((r) => {
                                const rank = category.ranking === 'age' ? r.categoryRank! : category.ranking === 'special' ? 1 : (r.overallRank ?? r.rank!);
                                const anomalies = finisherAnomalyLabels(r);
                                const isBusy = busyFinisherBib === r.bibNumber;
                                return (
                                  <li key={r.bibNumber} className="flex flex-col sm:flex-row sm:items-center justify-between p-3 rounded-xl bg-[var(--surface-inset)]/40 text-xs gap-2">
                                    <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                                      <span className={`font-mono font-semibold w-9 shrink-0 tabular-nums ${rank === 1 ? 'text-amber-700 dark:text-amber-400' : rank === 2 ? 'text-[var(--text-secondary)]' : rank === 3 ? 'text-orange-700 dark:text-orange-400' : 'text-red-700 dark:text-red-400'}`}>#{rank}</span>
                                      <div className="min-w-0 flex-1" title={runnerTimingName(r.runnerProfile, r.bibNumber)}>
                                        <span className="block truncate font-semibold text-[var(--text-primary)]">{runnerTimingName(r.runnerProfile, r.bibNumber)}</span>
                                        <span className="text-[var(--text-secondary)] font-mono">Bib #{r.bibNumber}</span>
                                        {anomalies.length > 0 && (
                                          <div className="flex flex-wrap gap-2 mt-2">
                                            {anomalies.map((label) => (
                                              <span key={label} className="inline-flex items-center gap-1 rounded-md border border-amber-700/30 bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                                <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" /> {label}
                                              </span>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0 pl-0">
                                      <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">{formatRaceTime(r.finishTime)}</span>
                                      {canManageFinishers && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => openManageFinisher(r)}
                                          aria-label={`Manage finisher Bib #${r.bibNumber}`}
                                          className="min-h-11 px-3 rounded-xl border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-secondary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50 transition-colors"
                                        >
                                          {isBusy ? 'Updating...' : 'Dequeue / DQ'}
                                        </button>
                                      )}
                                    </div>
                                  </li>
                                );
                              })}
                            </ol>
                          </details>
                        ))}
                      </div>
                    </details>
                  ))}
                </div>
              )}

              {showInvalidatedTray && (
                <div className="space-y-4 pt-2 border-t border-[var(--border-default)]">
                  {invalidatedCount === 0 ? (
                    <p className="glass-inset p-4 text-xs text-[var(--text-secondary)]">
                      No disqualified or dequeued finishers right now. Use Dequeue / DQ on any finisher row to handle invalid finish scans.
                    </p>
                  ) : (
                    <>
                      {filteredDisqualified.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400 flex items-center gap-2">
                            <Ban className="w-3.5 h-3.5" aria-hidden="true" /> Disqualified Finishers ({filteredDisqualified.length})
                          </h4>
                          <div className="space-y-2">
                            {filteredDisqualified.map((r) => {
                              const isBusy = busyFinisherBib === r.bibNumber;
                              return (
                                <div key={r.bibNumber} className="glass-inset p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-rose-700/25">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400 px-2 py-1 rounded bg-rose-500/10">DQ</span>
                                      <span className="font-semibold text-xs text-[var(--text-primary)] truncate">{runnerTimingName(r.runnerProfile, r.bibNumber)}</span>
                                      <span className="font-mono text-xs text-[var(--text-secondary)]">Bib #{r.bibNumber} &bull; {runnerDivisionLabel(r.runnerProfile)}</span>
                                    </div>
                                    <p className="text-xs text-[var(--text-secondary)]">
                                      Reason: <span className="font-semibold text-[var(--text-primary)]">{r.dqReason || 'Invalidated by race official'}</span>
                                      {r.finishTime ? <span className="font-mono text-[var(--text-secondary)] tabular-nums"> (Recorded scan: {formatRaceTime(r.finishTime)})</span> : null}
                                    </p>
                                  </div>
                                  {canManageFinishers && (
                                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                                      {r.finishTime && onDequeueFinisher && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => { void onDequeueFinisher(r); }}
                                          className="min-h-11 px-3 rounded-xl border border-amber-700/35 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-500 hover:text-black disabled:opacity-50 transition-colors"
                                        >
                                          Dequeue Scan
                                        </button>
                                      )}
                                      {onReinstateFinisher && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => { void onReinstateFinisher(r); }}
                                          className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-700 hover:text-white disabled:opacity-50 transition-colors"
                                        >
                                          {isBusy ? 'Updating...' : 'Reinstate'}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {filteredDequeued.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-2">
                            <Undo2 className="w-3.5 h-3.5" aria-hidden="true" /> Recently Dequeued Finish Scans ({filteredDequeued.length})
                          </h4>
                          <p className="text-xs text-[var(--text-secondary)]">
                            Removed from finisher standings during this session so the bib can re-scan at the finish line.
                          </p>
                          <div className="space-y-2">
                            {filteredDequeued.map((entry) => {
                              const isBusy = busyFinisherBib === entry.bibNumber;
                              return (
                                <div key={entry.bibNumber} className="glass-inset p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-amber-700/25">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 px-2 py-1 rounded bg-amber-500/10">Dequeued</span>
                                      <span className="font-semibold text-xs text-[var(--text-primary)] truncate">{entry.runnerName}</span>
                                      <span className="font-mono text-xs text-[var(--text-secondary)]">Bib #{entry.bibNumber} &bull; {entry.division}</span>
                                    </div>
                                    <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                                      Removed at {formatClockTime(entry.dequeuedAt)}
                                      {entry.finishTime ? <span className="font-mono text-[var(--text-secondary)]"> (Previous time: {formatRaceTime(entry.finishTime)})</span> : null}
                                    </p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    {onRestoreDequeued && canManageFinishers && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => { void onRestoreDequeued(entry); }}
                                        className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-700 hover:text-white disabled:opacity-50 transition-colors"
                                      >
                                        {isBusy ? 'Restoring...' : 'Restore Finish'}
                                      </button>
                                    )}
                                    {onDismissDequeued && (
                                      <button
                                        type="button"
                                        onClick={() => onDismissDequeued(entry.bibNumber)}
                                        className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                                      >
                                        Dismiss
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <p className="text-xs text-[var(--text-secondary)] py-4">No finish times recorded yet. Rankings appear once runners cross both the start and finish checkpoints.</p>
        )}
      </section>

      {/* Right 36% Desktop / Top Mobile: Live Presentation & Review Calibration Dock */}
      <section className="order-1 lg:order-2 glass-panel p-4 flex flex-col gap-3 lg:h-full lg:overflow-y-auto shrink-0">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
            <Trophy className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Live Rankings Control
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
            {totalFinishers} finisher{totalFinishers === 1 ? '' : 's'} ranked
            {disqualifiedResults.length > 0 ? ` • ${disqualifiedResults.length} DQ excluded` : ''}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
          <button
            type="button"
            onClick={() => setPresenting(true)}
            className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors"
          >
            <Maximize2 className="w-4 h-4" aria-hidden="true" /> Present on Screen
          </button>
          <button
            type="button"
            onClick={async () => {
              if (!(await generateRankingsReportPdf(race, results))) {
                notify({ tone: 'info', title: 'No ranked finishers yet', message: 'Record at least one valid finish before exporting the PDF report.' });
              }
            }}
            className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 flex items-center justify-center gap-2 transition-colors"
          >
            <FileDown className="w-4 h-4" aria-hidden="true" /> Download PDF
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
          <div className="glass-inset px-2 py-2 rounded-xl">
            <p className="text-sm font-semibold text-[var(--text-primary)]">{totalFinishers}</p>
            <p className="text-xs text-[var(--text-secondary)]">Ranked</p>
          </div>
          <div className="glass-inset px-2 py-2 rounded-xl">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">{flaggedCount}</p>
            <p className="text-xs text-[var(--text-secondary)]">Flagged</p>
          </div>
          <div className="glass-inset px-2 py-2 rounded-xl">
            <p className="text-sm font-semibold text-rose-700 dark:text-rose-400">{invalidatedCount}</p>
            <p className="text-xs text-[var(--text-secondary)]">DQ / Out</p>
          </div>
        </div>

        <div className="glass-inset p-3.5 space-y-2.5 text-xs">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Keyboard className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <span>Broadcast keyboard shortcuts</span>
          </div>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            On-screen buttons stay hidden while presenting. Switch views on any keyboard (or exit with Android Back on touch screens):
          </p>
          {(() => {
            const guide = buildBroadcastShortcutGuide(getDistanceLabelsForRace(race, results));
            return (
              <dl className="space-y-1.5">
                {guide.distanceKeys.map((item) => (
                  <div key={item.keys} className="flex items-center justify-between gap-2">
                    <dt className="shrink-0 whitespace-nowrap">
                      <kbd className="whitespace-nowrap rounded border border-[var(--border-strong)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {item.keys}
                      </kbd>
                    </dt>
                    <dd className="min-w-0 text-right text-[var(--text-secondary)]">{item.label}</dd>
                  </div>
                ))}
                <div className="border-t border-[var(--border-subtle)] pt-1.5 space-y-1.5">
                  {guide.navigationKeys.map((item) => (
                    <div key={item.keys} className="flex items-center justify-between gap-2">
                      <dt className="shrink-0 whitespace-nowrap">
                        <kbd className="whitespace-nowrap rounded border border-[var(--border-strong)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                          {item.keys}
                        </kbd>
                      </dt>
                      <dd className="min-w-0 text-right text-[var(--text-secondary)]">{item.label}</dd>
                    </div>
                  ))}
                </div>
              </dl>
            );
          })()}
        </div>

        {(authority || can('timing.correct')) && (
          <div className="glass-inset p-4 space-y-3 text-xs">
            <label htmlFor="finish-review-window-ms" className="block font-semibold text-[var(--text-primary)]">
              Calibrated finish review window (ms)
            </label>
            <div className="flex gap-2">
              <input
                id="finish-review-window-ms"
                type="number"
                min="0"
                max="60000"
                step="any"
                value={reviewWindow}
                onChange={(event) => setReviewWindow(event.target.value)}
                className="min-w-0 flex-1 min-h-11 glass-inset px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
              />
              <button
                type="button"
                disabled={savingReview}
                onClick={() => void saveReviewWindow()}
                className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600 text-xs font-semibold text-[var(--text-primary)] transition-colors shrink-0 disabled:opacity-50"
              >
                {savingReview ? 'Saving...' : 'Save window'}
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              0 flags identical times only. Set a wider window after comparing reader detections with finish-line video.
            </p>
            {reviewError && <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">{reviewError}</p>}
          </div>
        )}
      </section>

      {managingFinisher && (
        <DialogSurface
          className="rp-confirm !max-w-xl"
          titleId="manage-finisher-title"
          descriptionId="manage-finisher-desc"
          onRequestClose={() => setManagingFinisher(null)}
          initialFocusRef={cancelManageRef}
        >
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 id="manage-finisher-title" className="text-lg font-semibold font-display text-[var(--text-primary)]">
                Manage Finisher: Bib #{managingFinisher.bibNumber}
              </h2>
              <p id="manage-finisher-desc" className="text-xs text-[var(--text-secondary)] tabular-nums">
                {runnerTimingName(managingFinisher.runnerProfile, managingFinisher.bibNumber)} ({runnerDivisionLabel(managingFinisher.runnerProfile)})
                {managingFinisher.finishTime ? ` · Recorded ${formatRaceTime(managingFinisher.finishTime)}` : ''}
              </p>
              {finisherAnomalyLabels(managingFinisher).length > 0 && (
                <div className="flex flex-wrap gap-2 pt-2">
                  {finisherAnomalyLabels(managingFinisher).map((label) => (
                    <span key={label} className="inline-flex items-center gap-1 rounded-md border border-amber-700/30 bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" /> {label}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {onDequeueFinisher && (
              <div className="glass-inset p-4 space-y-3 border border-amber-700/30">
                <div className="space-y-1">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    Dequeue Finish Scan (Return to Course)
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Removes the finish scan so subsequent finishers move up. The bib stays unlocked and can be scanned again when the runner reaches the finish line.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyFinisherBib === managingFinisher.bibNumber}
                  onClick={() => { void handleConfirmDequeue(); }}
                  className="w-full min-h-11 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-black hover:bg-amber-400 disabled:opacity-50 transition-colors"
                >
                  Dequeue Finish Scan
                </button>
              </div>
            )}

            {onDisqualifyFinisher && (
              <div className="glass-inset p-4 space-y-3 border border-rose-700/30">
                <div className="space-y-1">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                    Disqualify Finisher (Mark DQ)
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Excludes this finisher from official standings, podiums, age awards, and reports while keeping their finish scan locked against RFID re-reads.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {DQ_PRESET_REASONS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setDqReasonInput(preset);
                        setDqReasonError('');
                      }}
                      className={`min-h-11 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${dqReasonInput === preset ? 'border-rose-600 bg-rose-500/15 text-rose-700 dark:text-rose-400' : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="space-y-1">
                  <label htmlFor="dq-reason-input" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Disqualification reason
                  </label>
                  <input
                    id="dq-reason-input"
                    type="text"
                    maxLength={120}
                    value={dqReasonInput}
                    onChange={(event) => {
                      setDqReasonInput(event.target.value);
                      if (dqReasonError) setDqReasonError('');
                    }}
                    placeholder="Enter reason for official race record"
                    className="w-full min-h-11 glass-inset px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                  {dqReasonError && <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-400">{dqReasonError}</p>}
                </div>
                <button
                  type="button"
                  disabled={busyFinisherBib === managingFinisher.bibNumber}
                  onClick={() => { void handleConfirmDq(); }}
                  className="w-full min-h-11 rounded-xl bg-red-700 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-white hover:bg-red-600 disabled:opacity-50 transition-colors"
                >
                  Disqualify Finisher (DQ)
                </button>
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                ref={cancelManageRef}
                type="button"
                onClick={() => setManagingFinisher(null)}
                className="rp-button rp-button-secondary min-h-11"
              >
                Cancel
              </button>
            </div>
          </div>
        </DialogSurface>
      )}
    </div>
  );
}
