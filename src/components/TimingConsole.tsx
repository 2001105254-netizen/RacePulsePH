import { formatClockTime, formatRaceTime } from '../lib/preciseTime';
import { useAccess, useScopedRaces, authenticatedFetch } from '../lib/access';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import { useAndroidBackHandler } from '../lib/capacitorAndroid';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { collection, query, where, doc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch, deleteField } from 'firebase/firestore';
import { db } from '../firebase';
import { useDualSync } from '../lib/dualSync';
import { checkpointType, computeResults, DEFAULT_PRE_GUN_START_GRACE_MS, getCheckpointByType, getCheckpointsByType, getWaveStartTime } from '../lib/timing';
import { computeRemainingRunnersByCategory } from '../lib/courseTracking';
import { buildCheckInReadMap, buildDistanceCheckInSummaries } from '../lib/mobileCheckIn';
import { deriveEffectiveGunStartTime, formatCountdownClock } from '../lib/gunStartClock';
import {
  DEFAULT_RFID_AUTO_ARM_LEAD_MS,
  evaluateWaveAutoArmLifecycle,
  makeAutoArmTriggerKey,
  makeFinishAutoArmTriggerKey,
} from '../lib/rfidAutoArm';
import { createSplitDequeProcessor, type SplitDequeProcessor, type SplitDequeSnapshot } from '../lib/splitDeque';
import {
  applyChipReadSwapToList,
  buildSwappedChipReads,
  findSwapCandidatesForRead,
  isControlCheckpointId,
  normalizeBib,
  resolveFinishReadForResult,
} from '../lib/splitTimeSwap';
import {
  MANDATORY_GEAR_CHECKPOINT_ID,
  MANDATORY_GEAR_CLEAR_CHECKPOINT_ID,
  MANDATORY_GEAR_PENALTY_LABEL,
  MANDATORY_GEAR_PENALTY_SECONDS,
  sanitizeMissingGearNote,
} from '../lib/penalties';
import { useOfflineScanQueue } from '../lib/offlineScanQueue';
import { buildChipReadId } from '../lib/chipReadId';
import { buildCorralGunStartReads } from '../lib/corralGunStart';
import { computeBackoffMs, parseRetryAfterSeconds } from '../lib/resilientFetch';
import { consumeAuthenticatedRfidStream } from '../lib/rfidStream';
import { Checkpoint, Race, ChipRead, MandatoryGearPenalty, PublicDnfEntry, PublicLeaderboardEntry, RunnerProfile, RunnerResult, WaveTimingSettings } from '../types';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerDivisionLabel, runnerEntryCategory, runnerWaveLabel } from '../lib/raceEntry';
import { Radio, ScanLine, Trophy, Clock, Wifi, WifiOff, QrCode, RefreshCw, ArrowLeft, ArrowLeftRight, Cpu, Users2, ListChecks, CheckCircle2, Keyboard, Smartphone, Search, Undo2, X, Database, Settings, Headphones, ChevronDown, Flag } from 'lucide-react';
import QrScannerModal from './QrScannerModal';
import SpoolImportModal, { type StationSpoolSummary } from './timing/SpoolImportModal';
import { ZoneAlignmentPanel } from './timing/ZoneAlignmentPanel';
import { TechnicalDiagnosticsDrawer } from './timing/TechnicalDiagnosticsDrawer';
import {
  TIMING_WORKSPACES,
  buildBridgeSummaryPayload,
  getSubTabsForWorkspace,
  getWorkspaceForMode,
  type TimingConsoleMode,
  type TimingWorkspaceId,
} from '../lib/timingWorkspaces';
import RaceList from './RaceList';
import UnmatchedChipsPanel, { type UnmatchedRfidEntry } from './timing/UnmatchedChipsPanel';
import {
  buildPublicDnfEntries,
  buildPublicLeaders,
  buildPublicLiveResultsSnapshot,
  buildPublicOfficialResults,
} from '../lib/liveResultsPayload';
import { applyRunnerEditToProfile, type RunnerEditPersistPayload } from '../lib/runnerEdit';
import EntrySequencePanel from './EntrySequencePanel';
import { useFeedback } from './ui/FeedbackProvider';
import { Select } from './ui/Select';
import {
  type DequeuedFinisherRecord,
  safeControlReadId,
  nextControlTimestamp,
  finisherAnomalyLabels,
  normalizeScanValue,
  runnerTimingName,
  type ScanFeedback,
  type RfidBridgeEvent,
  announceSuccessfulScan,
} from './timing/timingConsoleHelpers';
import { MobileCheckInPanel, type CheckInGearOptions } from './timing/MobileCheckInPanel';
import { MandatoryGearPenaltyControl } from './timing/MandatoryGearPenaltyControl';
import GearPenaltyBadge from './ui/GearPenaltyBadge';
import { FreeSlotName } from './ui/FreeSlotName';
import { ChipAssignmentPanel } from './timing/ChipAssignmentPanel';
import { StartRollCallPanel } from './timing/StartRollCallPanel';
import { PaymentListPanel } from './timing/PaymentListPanel';
import { RunnerRosterPanel } from './timing/RunnerRosterPanel';
import { RaceRankingsPanel } from './timing/RaceRankingsPanel';
import { GunStartHeaderIndicator } from './timing/GunStartHeaderIndicator';

export { RunnerRosterPanel, RaceRankingsPanel };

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
  initialMode?: TimingConsoleMode;
  initialModeNonce?: number;
  fixtureRunners?: RunnerProfile[];
  fixtureChipReads?: ChipRead[];
  onFixtureRunnersChange?: (next: RunnerProfile[]) => void;
  onFixtureChipReadsChange?: (next: ChipRead[]) => void;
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
  onFixtureRunnersChange,
  onFixtureChipReadsChange,
}: TimingConsoleForRaceProps) {
  const { can, authority } = useAccess();
  const { confirm, notify } = useFeedback();
  const headerCtx = useWorkspaceHeader();
  const isDesktop = useIsDesktop();
  const defaultMode: TimingConsoleMode = can('timing.view') ? 'record' : (can('roster.view') ? 'roster' : 'assign');
  const [mode, setMode] = useState<TimingConsoleMode>(() => initialMode || defaultMode);
  const [lastPreRaceMode, setLastPreRaceMode] = useState<TimingConsoleMode>('roster');
  const [showDiagnosticsDrawer, setShowDiagnosticsDrawer] = useState(false);
  const [showRaceDetailsPopover, setShowRaceDetailsPopover] = useState(false);
  const [livePayloadBytes, setLivePayloadBytes] = useState(0);
  const [mobileRecordPane, setMobileRecordPane] = useState<'reads' | 'results'>('reads');
  const modeRibbonScrollRef = useRef<HTMLDivElement>(null);
  const modeTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const activeWorkspace: TimingWorkspaceId = getWorkspaceForMode(mode);
  const selectMode = (nextMode: TimingConsoleMode) => {
    if (getWorkspaceForMode(nextMode) === 'pre-race') {
      setLastPreRaceMode(nextMode);
    }
    setMode(nextMode);
  };
  const selectWorkspace = (workspace: TimingWorkspaceId) => {
    if (workspace === 'pre-race') {
      setMode(lastPreRaceMode);
      return;
    }
    const def = TIMING_WORKSPACES.find((item) => item.id === workspace);
    if (def) setMode(def.defaultMode);
  };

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
  const recordedStartTimestampsRef = useRef<Map<string, number>>(new Map());
  const autoArmBypassDisarmRef = useRef(false);
  const autoArmedWaveKeysRef = useRef<Set<string>>(new Set());
  const autoArmedFinishWaveKeysRef = useRef<Set<string>>(new Set());
  const [localWaveTimingSettings, setLocalWaveTimingSettings] = useState<Record<string, WaveTimingSettings>>({});
  const [autoArmRfidAtTMinus5, setAutoArmRfidAtTMinus5] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return true;
    try {
      const saved = localStorage.getItem(`racepulse_auto_arm_t5_v1:${race.id}`);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [autoArmStatusText, setAutoArmStatusText] = useState('');
  const [dequeStats, setDequeStats] = useState<SplitDequeSnapshot>({
    queued: 0,
    processing: false,
    processedTotal: 0,
    lastBatchSize: 0,
    dropped: 0,
  });
  type QueuedSplitWork =
    | { kind: 'single'; scanRaw: string; timestamp: string; source: 'keyboard' | 'camera' }
    | { kind: 'bridge'; events: RfidBridgeEvent[]; bypassProcessed: boolean };
  const splitDequeRef = useRef<SplitDequeProcessor<QueuedSplitWork> | null>(null);
  const lastPublishedDigestRef = useRef<string>('');
  const submitReadRef = useRef<(scanRaw: string, overrideTimestamp?: string, source?: 'keyboard' | 'vf787p' | 'camera', bridgeEvent?: RfidBridgeEvent) => Promise<boolean>>(async () => false);
  const submitBridgeBatchRef = useRef<(events: RfidBridgeEvent[], targetCheckpointOverride?: Checkpoint, bypassProcessedCache?: boolean) => Promise<{ recordedCount: number; unmatchedCount: number; skippedCount: number }>>(async () => ({ recordedCount: 0, unmatchedCount: 0, skippedCount: 0 }));
  const replayAfterTimestampRef = useRef<string | null>(null);
  const [startReplayNonce, setStartReplayNonce] = useState(0);
  const lastChimeAtRef = useRef(0);
  const processedBridgeEventsRef = useRef(new Set<string>());
  const [bridgeEndpointReady, setBridgeEndpointReady] = useState(false);
  const [bridgeConnectionMessage, setBridgeConnectionMessage] = useState('');
  const [liveResultsLimit, setLiveResultsLimit] = useState(60);
  const [showSpoolImportModal, setShowSpoolImportModal] = useState(false);
  const [autoLoadSpoolFromStation, setAutoLoadSpoolFromStation] = useState(false);
  const [stationSpoolSummary, setStationSpoolSummary] = useState<StationSpoolSummary | null>(null);
  const [fixtureAddedReads, setFixtureAddedReads] = useState<ChipRead[]>([]);
  const [localGearPenalties, setLocalGearPenalties] = useState<Record<string, MandatoryGearPenalty | null>>({});
  const [localPenaltyAffectsCutoff, setLocalPenaltyAffectsCutoff] = useState<boolean | undefined>(undefined);
  const [flagNextScanGear, setFlagNextScanGear] = useState(false);
  const [nextScanGearNote, setNextScanGearNote] = useState('');
  const flagNextScanGearRef = useRef(false);
  const nextScanGearNoteRef = useRef('');
  flagNextScanGearRef.current = flagNextScanGear;
  nextScanGearNoteRef.current = nextScanGearNote;

  useEffect(() => {
    setLiveResultsLimit(60);
    setFixtureAddedReads([]);
    setLocalGearPenalties({});
    setLocalPenaltyAffectsCutoff(undefined);
    setFlagNextScanGear(false);
    setNextScanGearNote('');
    recordedStartTimestampsRef.current.clear();
    autoArmedWaveKeysRef.current.clear();
    if (typeof localStorage !== 'undefined') {
      try {
        const saved = localStorage.getItem(`racepulse_auto_arm_t5_v1:${race.id}`);
        setAutoArmRfidAtTMinus5(saved === null ? true : saved === '1');
      } catch {
        setAutoArmRfidAtTMinus5(true);
      }
    }
  }, [race.id]);

  const handleToggleAutoArmRfid = (enabled: boolean) => {
    setAutoArmRfidAtTMinus5(enabled);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(`racepulse_auto_arm_t5_v1:${race.id}`, enabled ? '1' : '0');
      } catch {
        // Ignore storage limits.
      }
    }
    if (!enabled) {
      setAutoArmStatusText('');
    }
  };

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
        const remaining = deriveEffectiveGunStartTime(waveStartTimes);
        gunStartTime = remaining;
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
    const nextGun = deriveEffectiveGunStartTime(
      mergedWaves,
      Object.keys(mergedWaves).length === 0 && waveOverrides.clearedDistances.length > 0
        ? undefined
        : (race.gunStartTime || waveOverrides.gunStartTime),
    );
    const mergedGearPenalties: Record<string, MandatoryGearPenalty> = { ...(race.gearPenalties || {}) };
    for (const [bibKey, override] of Object.entries(localGearPenalties)) {
      if (override === null) {
        delete mergedGearPenalties[bibKey];
        delete mergedGearPenalties[bibKey.toUpperCase()];
      } else {
        mergedGearPenalties[bibKey] = override;
      }
    }
    const mergedWaveTimingSettings: Record<string, WaveTimingSettings> = {
      ...(race.waveTimingSettings || {}),
      ...localWaveTimingSettings,
    };
    return {
      ...race,
      waveStartTimes: mergedWaves,
      ...(Object.keys(mergedWaveTimingSettings).length > 0 ? { waveTimingSettings: mergedWaveTimingSettings } : {}),
      ...(nextGun ? { gunStartTime: nextGun } : { gunStartTime: undefined }),
      ...(Object.keys(mergedGearPenalties).length > 0 ? { gearPenalties: mergedGearPenalties } : { gearPenalties: undefined }),
      ...(localPenaltyAffectsCutoff !== undefined ? { penaltyAffectsCutoff: localPenaltyAffectsCutoff } : {}),
    };
  }, [race, waveOverrides, localWaveTimingSettings, localGearPenalties, localPenaltyAffectsCutoff]);

  const selectedCheckpoint = orderedCheckpoints.find((checkpoint) => checkpoint.id === selectedCheckpointId);
  const selectedCheckpointIndex = selectedCheckpoint ? orderedCheckpoints.findIndex((checkpoint) => checkpoint.id === selectedCheckpoint.id) : -1;
  const selectedCheckpointType = selectedCheckpoint && selectedCheckpointIndex >= 0
    ? checkpointType(selectedCheckpoint, selectedCheckpointIndex, orderedCheckpoints.length)
    : 'intermediate';
  const checkInCheckpoint = getCheckpointByType(orderedCheckpoints, 'checkin');
  const startCheckpoints = useMemo(() => getCheckpointsByType(orderedCheckpoints, 'start'), [orderedCheckpoints]);
  const startCheckpoint = startCheckpoints[0] || orderedCheckpoints[0];
  const startCheckpointIds = useMemo(
    () => (startCheckpoints.length > 0 ? startCheckpoints : startCheckpoint ? [startCheckpoint] : []).map((cp) => cp.id),
    [startCheckpoints, startCheckpoint],
  );
  const finishCheckpoint = getCheckpointByType(orderedCheckpoints, 'finish') || orderedCheckpoints[orderedCheckpoints.length - 1];

  const chipReadsFirestoreQuery = useMemo(
    () => query(collection(db, 'chipReads'), where('raceId', '==', race.id)),
    [race.id],
  );
  const { items: rawChipReads, loading: chipReadsLoading, lanConnected } = useDualSync<ChipRead>({
    enabled: !fixtureChipReads && can('timing.view'),
    firestoreQuery: chipReadsFirestoreQuery,
    lanEndpoint: `/api/chip-reads?raceId=${encodeURIComponent(race.id)}`,
    lanResponseKey: 'chipReads',
    queryKey: race.id,
    getId: (r) => r.id,
    getUpdatedAt: (r) => r.createdAt,
  });
  const { pendingCount: pendingScanCount, pendingReads, enqueue: enqueueScan, enqueueBatch: enqueueScanBatch, flush: retryScanSync, discard: discardQueuedScan, queueError } = useOfflineScanQueue(race.id);
  const pendingScanIds = useMemo(() => new Set(pendingReads.map((r) => r.id)), [pendingReads]);
  const chipReads = useMemo(() => {
    const base = (fixtureChipReads ?? rawChipReads).filter((read) => read.raceId === race.id);
    if (fixtureChipReads) {
      if (fixtureAddedReads.length === 0) return base;
      const merged = new Map<string, ChipRead>();
      for (const r of base) merged.set(r.id, r);
      for (const r of fixtureAddedReads) {
        if (r.raceId === race.id && !merged.has(r.id)) merged.set(r.id, r);
      }
      return [...merged.values()];
    }
    if (pendingReads.length === 0) return base;
    const merged = new Map<string, ChipRead>();
    for (const r of base) merged.set(r.id, r);
    for (const r of pendingReads) {
      if (r.raceId === race.id && !merged.has(r.id)) merged.set(r.id, r);
    }
    return [...merged.values()];
  }, [fixtureChipReads, fixtureAddedReads, rawChipReads, pendingReads, race.id]);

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

  // O(1) lookup indexes so 100+ runner start bursts validate without linear scans.
  const checkedInBibSet = useMemo(() => {
    const set = new Set<string>();
    if (!checkInCheckpoint) return set;
    for (const read of chipReads) {
      if (read.checkpointId === checkInCheckpoint.id) {
        set.add(normalizeScanValue(read.bibNumber));
      }
    }
    return set;
  }, [chipReads, checkInCheckpoint]);

  const activeDequeueAtByBib = useMemo(() => {
    const latestDeq = new Map<string, number>();
    const latestRst = new Map<string, number>();
    for (const read of chipReads) {
      if (read.checkpointId !== '__dequeue__' && read.checkpointId !== '__restore__') continue;
      const bibKey = normalizeScanValue(read.bibNumber);
      const ts = new Date(read.timestamp).getTime();
      if (Number.isNaN(ts)) continue;
      const targetMap = read.checkpointId === '__dequeue__' ? latestDeq : latestRst;
      if (ts > (targetMap.get(bibKey) ?? -Infinity)) {
        targetMap.set(bibKey, ts);
      }
    }
    const active = new Map<string, number>();
    for (const [bibKey, deqTs] of latestDeq.entries()) {
      const rstTs = latestRst.get(bibKey);
      if (rstTs === undefined || deqTs > rstTs) {
        active.set(bibKey, deqTs);
      }
    }
    return active;
  }, [chipReads]);

  const readsByBibAndCheckpoint = useMemo(() => {
    const map = new Map<string, ChipRead[]>();
    for (const read of chipReads) {
      const key = `${normalizeScanValue(read.bibNumber)}|${read.checkpointId}`;
      const list = map.get(key);
      if (list) list.push(read);
      else map.set(key, [read]);
    }
    return map;
  }, [chipReads]);

  const resultByBibMap = useMemo(() => {
    const map = new Map<string, RunnerResult>();
    for (const r of results) {
      map.set(normalizeScanValue(r.bibNumber), r);
    }
    return map;
  }, [results]);

  const gearPenaltiesByBib = useMemo(() => {
    const map = new Map<string, MandatoryGearPenalty>();
    for (const r of results) {
      if (r.penaltySeconds && r.penaltySeconds > 0) {
        map.set(normalizeScanValue(r.bibNumber), {
          penaltySeconds: r.penaltySeconds,
          penaltyLabel: r.penaltyLabel || MANDATORY_GEAR_PENALTY_LABEL,
          ...(r.missingGearNote ? { missingGearNote: r.missingGearNote } : {}),
          ...(r.penaltyCheckpointId ? { checkpointId: r.penaltyCheckpointId } : {}),
          flaggedAt: r.finishReadAt || new Date().toISOString(),
        });
      }
    }
    return map;
  }, [results]);

  const announceScanThrottled = () => {
    const now = Date.now();
    if (now - lastChimeAtRef.current < 150) return;
    lastChimeAtRef.current = now;
    announceSuccessfulScan();
  };

  const checkpointLabelMap = useMemo(
    () => new Map(orderedCheckpoints.map((c) => [c.id, c.label])),
    [orderedCheckpoints],
  );
  const checkpointLabel = (id: string) => checkpointLabelMap.get(id) || id;
  const checkInCount = useMemo(
    () => runnerProfiles.reduce(
      (count, runner) => count + (checkedInBibSet.has(normalizeScanValue(runner.bibNumber)) ? 1 : 0),
      0,
    ),
    [runnerProfiles, checkedInBibSet],
  );
  const finishedCount = useMemo(
    () => results.reduce((count, result) => count + (result.finishTime && !result.disqualified ? 1 : 0), 0),
    [results],
  );
  const startedCount = useMemo(
    () => results.reduce((count, result) => count + (result.startStatus === 'scanned' || result.startStatus === 'course-fallback' ? 1 : 0), 0),
    [results],
  );
  const remainingByCategory = useMemo(
    () => computeRemainingRunnersByCategory({ results, race: effectiveRace }),
    [results, effectiveRace],
  );
  const isRaceCompleted = !!effectiveRace.completedAt;
  const hasWaveStarted = Object.keys(effectiveRace.waveStartTimes || {}).length > 0 || !!effectiveRace.gunStartTime;
  // Pre-race chip tests must never leak into the public leaderboard. Timing
  // becomes publishable only after an official wave start, or after the
  // organizer explicitly finishes the race.
  const canPublishResults = isRaceCompleted || hasWaveStarted;
  const publicLeaders = useMemo<PublicLeaderboardEntry[]>(
    () => buildPublicLeaders(results, effectiveRace.checkpoints),
    [results, effectiveRace.checkpoints],
  );
  const publicOfficialResults = useMemo<PublicLeaderboardEntry[]>(
    () => buildPublicOfficialResults(results, effectiveRace.checkpoints),
    [results, effectiveRace.checkpoints],
  );

  const publicDnfResults = useMemo<PublicDnfEntry[]>(
    () => (effectiveRace && isRaceCompleted ? buildPublicDnfEntries(effectiveRace, results) : []),
    [effectiveRace, isRaceCompleted, results],
  );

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
      const buildPayload = (updatedAt: string) =>
        buildPublicLiveResultsSnapshot({
          race: effectiveRace,
          runnerProfiles,
          chipReads,
          results,
          updatedAt,
          completed: isRaceCompleted,
          canPublishTiming: canPublishResults,
          hasWaveStarted,
          startCheckpointIds,
          leaders: publicLeaders,
          officialResults: publicOfficialResults,
          dnfResults: publicDnfResults,
        });

      const summary = buildPayload(new Date().toISOString());

      const digest = JSON.stringify(buildPayload('stable'));
      setLivePayloadBytes(new TextEncoder().encode(digest).length);
      if (digest === lastPublishedDigestRef.current) return;
      lastPublishedDigestRef.current = digest;

      setDoc(doc(db, 'liveResults', effectiveRace.id), summary).catch((error) => {
        console.warn('Public live leaderboard publish skipped:', error.message);
      });
    }, 1500);
    return () => window.clearTimeout(timeout);
  }, [canPublishResults, chipReads, finishedCount, hasWaveStarted, isRaceCompleted, publicDnfResults, publicLeaders, publicOfficialResults, effectiveRace, results, runnerProfiles, runnerProfiles.length, startCheckpoint?.id, startCheckpointIds]);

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
    setFeedback(null);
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
    if (autoArmBypassDisarmRef.current) {
      autoArmBypassDisarmRef.current = false;
      return;
    }
    setScannerArmed(false);
  }, [selectedCheckpointId, race.completedAt]);

  useEffect(() => {
    if (!armStartOnEnter || mode !== 'record' || selectedCheckpointType !== 'start' || scanSource !== 'vf787p') return;
    setScannerArmed(true);
    setArmStartOnEnter(false);
    setFeedback({ type: 'success', text: 'Official gun time saved. Start RFID scanner is armed and ready for runner chips.' });
  }, [armStartOnEnter, mode, scanSource, selectedCheckpointType]);

  // Background per-distance RFID auto-arm lifecycle scheduler:
  // 1) Arms Start RFID ahead of each wave's gun start (per wave lead seconds).
  // 2) Once the configurable late-start window passes (default 10m) and no other
  //    wave is still inside its start window, automatically arms Finish Line RFID.
  useEffect(() => {
    if (isRaceCompleted || !startCheckpoint || !can('timing.scan')) {
      setAutoArmStatusText('');
      return;
    }
    const tick = () => {
      const lifecycle = evaluateWaveAutoArmLifecycle({
        globalAutoArmEnabled: autoArmRfidAtTMinus5,
        waveStartTimes: effectiveRace.waveStartTimes,
        waveTimingSettings: effectiveRace.waveTimingSettings,
        nowMs: Date.now(),
        triggeredStartKeys: autoArmedWaveKeysRef.current,
        triggeredFinishKeys: autoArmedFinishWaveKeysRef.current,
      });

      if (lifecycle.dueStartWave) {
        const due = lifecycle.dueStartWave;
        const leadMs = Math.max(0, due.waveStartMs - due.armAtMs);
        autoArmedWaveKeysRef.current.add(makeAutoArmTriggerKey(due.waveKey, due.waveStartIso));
        replayAfterTimestampRef.current = new Date(due.waveStartMs - Math.max(DEFAULT_RFID_AUTO_ARM_LEAD_MS, leadMs)).toISOString();
        setStartReplayNonce((n) => n + 1);
        setScanSource('vf787p');
        if (selectedCheckpointId !== startCheckpoint.id) {
          autoArmBypassDisarmRef.current = true;
          setSelectedCheckpointId(startCheckpoint.id);
        }
        setScannerArmed(true);
        const leadNotice = due.msUntilGun > 0
          ? `Armed early (${formatCountdownClock(due.msUntilGun)}) for ${due.waveKey}`
          : `Armed for ${due.waveKey}`;
        setAutoArmStatusText(leadNotice);
        setFeedback({ type: 'success', text: `${due.waveKey}: Start RFID auto-armed ahead of gun start.` });
        notify({
          tone: 'success',
          title: 'Start RFID auto-armed',
          message: `${due.waveKey} Start RFID armed automatically ahead of gun time (${formatClockTime(due.waveStartIso).slice(0, 8)}).`,
        });
        return;
      }

      if (lifecycle.dueFinishHandoffWave && finishCheckpoint && finishCheckpoint.id !== startCheckpoint.id) {
        const dueFinish = lifecycle.dueFinishHandoffWave;
        for (const candidate of lifecycle.finishCandidates) {
          if (candidate.state === 'due-finish-arm') {
            autoArmedFinishWaveKeysRef.current.add(makeFinishAutoArmTriggerKey(candidate.waveKey, candidate.waveStartIso));
          }
        }
        setScanSource('vf787p');
        if (selectedCheckpointId !== finishCheckpoint.id) {
          autoArmBypassDisarmRef.current = true;
          setSelectedCheckpointId(finishCheckpoint.id);
        }
        setScannerArmed(true);
        setAutoArmStatusText(`Finish RFID auto-armed after ${dueFinish.waveKey} (${dueFinish.lateStartWindowMinutes}m window)`);
        setFeedback({
          type: 'success',
          text: `${dueFinish.waveKey} late start window (${dueFinish.lateStartWindowMinutes}m) passed. Finish Line RFID auto-armed.`,
        });
        notify({
          tone: 'success',
          title: 'Finish Line RFID auto-armed',
          message: `${dueFinish.waveKey} late window (${dueFinish.lateStartWindowMinutes}m) elapsed. Reader switched to ${finishCheckpoint.label}; late crossings without start scans are flagged.`,
        });
        return;
      }

      if (lifecycle.nextUpcomingStart) {
        const next = lifecycle.nextUpcomingStart;
        setAutoArmStatusText(`Next Start auto-arm (${next.waveKey}): in ${formatCountdownClock(next.msUntilArm).replace(/^T-/, '')}`);
      } else if (lifecycle.activeStartWindowWaves.length > 0) {
        const latestWindow = lifecycle.activeStartWindowWaves[lifecycle.activeStartWindowWaves.length - 1];
        setAutoArmStatusText(
          `Finish auto-arm in ${formatCountdownClock(latestWindow.msUntilLateWindowEnd).replace(/^T-/, '')} (${latestWindow.waveKey} ${latestWindow.lateStartWindowMinutes}m window)`,
        );
      } else {
        setAutoArmStatusText('');
      }
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [autoArmRfidAtTMinus5, effectiveRace.waveStartTimes, effectiveRace.waveTimingSettings, isRaceCompleted, startCheckpoint, finishCheckpoint, selectedCheckpointId, can, notify]);

  // Sweep the start window whenever a wave fires while the Start scanner is already armed.
  useEffect(() => {
    if (
      startReplayNonce === 0
      || !scannerArmed
      || scanSource !== 'vf787p'
      || !startCheckpoint
      || selectedCheckpointId !== startCheckpoint.id
      || isRaceCompleted
    ) {
      return;
    }
    const replayIso = replayAfterTimestampRef.current;
    if (!replayIso) return;
    replayAfterTimestampRef.current = null;
    let active = true;
    void (async () => {
      try {
        const replayRes = await authenticatedFetch(
          `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&afterTimestamp=${encodeURIComponent(replayIso)}`,
          { cache: 'no-store' },
        );
        const replayCt = replayRes.headers.get('content-type') || '';
        if (active && replayRes.ok && replayCt.includes('application/json')) {
          const replayPayload = await replayRes.json() as { events?: RfidBridgeEvent[] };
          await submitBridgeBatchRef.current(replayPayload.events || [], startCheckpoint, true);
          setBridgeEndpointReady(true);
        }
      } catch {
        // Keep SSE stream running; operator can also trigger Recover Start Window manually.
      }
    })();
    return () => { active = false; };
  }, [startReplayNonce, scannerArmed, scanSource, selectedCheckpointId, startCheckpoint, race.id, isRaceCompleted]);

  // Keep a keyboard-wedge RFID reader ready after every scan. This also makes
  // the manual fallback quick: operators can simply type a known bib and Enter.
  useEffect(() => {
    if (mode === 'record' && scanSource === 'keyboard') scanInputRef.current?.focus();
  }, [mode, scanSource, selectedCheckpointId]);

  const openStartScanner = (distance: string, startedAt?: string, options?: { stayOnRollCall?: boolean }) => {
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'This race is already finished. Reopen timing first if you need to make a correction.' });
      return;
    }
    if (!startCheckpoint) {
      setFeedback({ type: 'error', text: 'This race has no Start checkpoint configured yet.' });
      return;
    }
    const anchorMs = startedAt ? Date.parse(startedAt) : Date.now();
    const safeAnchorMs = Number.isNaN(anchorMs) ? Date.now() : anchorMs;
    if (startedAt) {
      autoArmedWaveKeysRef.current.add(makeAutoArmTriggerKey(distance, startedAt));
    }
    // Replay the trailing 5s before the horn so front-row runners who crossed
    // right on the gun are captured even if the browser was mid-switch.
    replayAfterTimestampRef.current = new Date(safeAnchorMs - DEFAULT_RFID_AUTO_ARM_LEAD_MS).toISOString();
    setStartReplayNonce((n) => n + 1);
    setBibInput('');
    setScanSource('vf787p');
    if (options?.stayOnRollCall) {
      if (selectedCheckpointId !== startCheckpoint.id) {
        autoArmBypassDisarmRef.current = true;
        setSelectedCheckpointId(startCheckpoint.id);
      }
      setScannerArmed(true);
      setFeedback({ type: 'success', text: `${distance} Start RFID armed (T-5s lead). Waiting for gun time...` });
      return;
    }
    setArmStartOnEnter(true);
    setSelectedCheckpointId(startCheckpoint.id);
    setMode('record');
    setFeedback({ type: 'success', text: `${distance} gun started. Arming Start RFID and syncing start window...` });
  };

  const quickStartWaveFromHeader = async (waveKey: string) => {
    if (isRaceCompleted || !can('timing.start')) return;
    const startedAt = new Date().toISOString();
    applyLocalWaveOverride(waveKey, 'start', startedAt);
    if (autoArmRfidAtTMinus5) {
      openStartScanner(waveKey, startedAt, { stayOnRollCall: mode !== 'record' });
    }
    void authenticatedFetch('/api/wave-starts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raceId: race.id, distance: waveKey, action: 'start', startedAt }),
    }).catch(() => undefined);
    try {
      const nextWaves = { ...(effectiveRace.waveStartTimes || {}), [waveKey]: startedAt };
      delete nextWaves[`${waveKey} Free Slots`];
      const needsGunStart = !race.gunStartTime || race.gunStartTime.trim() === '';
      await updateDoc(doc(db, 'races', race.id), {
        waveStartTimes: nextWaves,
        ...(needsGunStart ? { gunStartTime: deriveEffectiveGunStartTime(nextWaves) || startedAt } : {}),
      });
      notify({ tone: 'success', title: `${waveKey} started`, message: `Gun time recorded at ${formatClockTime(startedAt).slice(0, 8)}.` });
    } catch (err: any) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      notify({ tone: 'error', title: 'Start wave failed', message: err.message || `Failed to start ${waveKey}.` });
    }
  };

  const hasValidStartForBib = (
    bibKey: string,
    checkpointId: string,
    minValidStartMs: number,
    extraStartMs?: number,
  ): ChipRead | { timestamp: string } | undefined => {
    const existingList = readsByBibAndCheckpoint.get(`${bibKey}|${checkpointId}`) ?? [];
    for (const read of existingList) {
      const readMs = Date.parse(read.timestamp);
      if (Number.isNaN(minValidStartMs) || Number.isNaN(readMs) || readMs >= minValidStartMs) {
        return read;
      }
    }
    if (extraStartMs !== undefined && (Number.isNaN(minValidStartMs) || extraStartMs >= minValidStartMs)) {
      return { timestamp: new Date(extraStartMs).toISOString() };
    }
    return undefined;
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
    const runnerCheckedIn = checkedInBibSet.has(bibKey);
    const entryResult = resultByBibMap.get(bibKey);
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
    if (nowMs - lastScanAt < 5000 && !bridgeEvent?.id) {
      setFeedback({ type: 'warning', text: `Duplicate scan: bib #${bibNumber} was just recorded at ${checkpointLabel(selectedCheckpointId)}. No new read was saved.` });
      setBibInput('');
      if (scanSource === 'keyboard') scanInputRef.current?.focus();
      return false;
    }

    const activeDequeueAt = activeDequeueAtByBib.get(bibKey) ?? 0;
    const existingForStation = readsByBibAndCheckpoint.get(scanKey) ?? [];
    const nowIso = new Date().toISOString();
    const recordedTimestamp = overrideTimestamp || nowIso;
    const incomingTsMs = Date.parse(recordedTimestamp);
    const waveStartMs = waveStartTime ? Date.parse(waveStartTime) : Number.NaN;
    const minValidStartMs = selectedCheckpointType === 'start' && !Number.isNaN(waveStartMs)
      ? waveStartMs - DEFAULT_PRE_GUN_START_GRACE_MS
      : Number.NaN;
    const incomingIsPreGunStart = selectedCheckpointType === 'start'
      && !Number.isNaN(minValidStartMs)
      && !Number.isNaN(incomingTsMs)
      && incomingTsMs < minValidStartMs;

    const priorRead = selectedCheckpointType === 'start'
      ? (incomingIsPreGunStart
          ? existingForStation[0]
          : existingForStation.find((read) => {
              if (read.clockSource === 'corral-gun-start') return false;
              const readMs = Date.parse(read.timestamp);
              return Number.isNaN(minValidStartMs) || Number.isNaN(readMs) || readMs >= minValidStartMs;
            }))
      : existingForStation.find((read) =>
          !(selectedCheckpointType === 'finish' && activeDequeueAt > 0 && new Date(read.timestamp).getTime() <= activeDequeueAt)
        );
    const isOneTimeStation = ['checkin', 'start', 'finish'].includes(selectedCheckpointType);
    if (isOneTimeStation && !priorRead && activeDequeueAt > 0 && selectedCheckpointType === 'finish') {
      inSessionRecordedKeysRef.current.delete(scanKey);
    }
    const blockedBySessionCache = isOneTimeStation
      && selectedCheckpointType !== 'start'
      && inSessionRecordedKeysRef.current.has(scanKey);
    if ((priorRead || blockedBySessionCache) && isOneTimeStation) {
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

      lastRecordedByKeyRef.current.set(scanKey, nowMs);
      if (isOneTimeStation && (selectedCheckpointType !== 'start' || !incomingIsPreGunStart)) {
        inSessionRecordedKeysRef.current.add(scanKey);
      }
      if (fixtureChipReads) {
        setFixtureAddedReads((prev) => [...prev, record]);
      } else {
        enqueueScan(record);
      }

      let appliedGearPenaltyNote = '';
      if (source !== 'vf787p' && flagNextScanGearRef.current) {
        const noteSnapshot = nextScanGearNoteRef.current;
        await applyGearPenalty(bibNumber, matchedRunner, noteSnapshot, selectedCheckpointId, { silent: true });
        appliedGearPenaltyNote = ` • +30m Gear Penalty${sanitizeMissingGearNote(noteSnapshot) ? ` (${sanitizeMissingGearNote(noteSnapshot)})` : ''}`;
        setFlagNextScanGear(false);
        setNextScanGearNote('');
      }

      const queuedOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      const skippedCheckInNote = selectedCheckpointType === 'start' && !runnerCheckedIn
        ? ' • no check-in (allowed)'
        : '';
      const gunFallbackNote = selectedCheckpointType === 'finish' && matchedRunner.startsAfterBib
        ? ` • timed from bib #${matchedRunner.startsAfterBib}'s finish`
        : selectedCheckpointType === 'finish'
        && !startCheckpointIds.some((cpId) => Boolean(hasValidStartForBib(bibKey, cpId, minValidStartMs)))
        && waveStartTime
        ? ' • official gun-time fallback'
        : '';
      setFeedback({ type: 'success', text: `${queuedOffline ? 'Saved to device queue' : 'Recorded'} ${runnerTimingName(matchedRunner)}${isUnnamedFreeSlot(matchedRunner) ? '' : ` • bib ${bibNumber}`} @ ${checkpointLabel(selectedCheckpointId)}${skippedCheckInNote}${gunFallbackNote}${appliedGearPenaltyNote}${lateForCutoff ? ' • AFTER CUTOFF' : ''}` });
      announceScanThrottled();
      setBibInput('');
      if (scanSource === 'keyboard') scanInputRef.current?.focus();
      return true;
    } finally {
      setRecording(false);
    }
  };

  const submitBridgeBatch = async (
    events: RfidBridgeEvent[],
    targetCheckpointOverride?: Checkpoint,
    bypassProcessedCache = false,
  ): Promise<{ recordedCount: number; unmatchedCount: number; skippedCount: number }> => {
    if (events.length === 0 || !can('timing.scan') || isRaceCompleted) {
      return { recordedCount: 0, unmatchedCount: 0, skippedCount: events.length };
    }
    const targetCheckpoint = targetCheckpointOverride ?? selectedCheckpoint;
    if (!targetCheckpoint) {
      return { recordedCount: 0, unmatchedCount: 0, skippedCount: events.length };
    }
    const targetIndex = orderedCheckpoints.findIndex((cp) => cp.id === targetCheckpoint.id);
    const targetType = targetIndex >= 0
      ? checkpointType(targetCheckpoint, targetIndex, orderedCheckpoints.length)
      : 'intermediate';
    const isOneTimeStation = ['checkin', 'start', 'finish'].includes(targetType);
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    const recordsToSave: ChipRead[] = [];
    const newUnmatched: UnmatchedRfidEntry[] = [];
    const batchValidBibKeys = new Set<string>();
    const batchPreGunBibKeys = new Set<string>();
    let lastRecordedRunner: RunnerProfile | undefined;
    let lastRecordedTimestamp = '';
    let skippedCount = 0;

    for (const bridgeEvent of events) {
      if (!bypassProcessedCache && processedBridgeEventsRef.current.has(bridgeEvent.id)) {
        skippedCount += 1;
        continue;
      }
      const scannedValue = normalizeScanValue(bridgeEvent.epc || '');
      if (!scannedValue) {
        skippedCount += 1;
        continue;
      }
      const matchedRunner = runnerByChipMap.get(scannedValue) || runnerByBibMap.get(scannedValue);
      if (!matchedRunner) {
        newUnmatched.push({
          id: bridgeEvent.id,
          epc: bridgeEvent.epc || scannedValue,
          antenna: bridgeEvent.antenna,
          timestamp: bridgeEvent.timestamp || nowIso,
          receivedAt: bridgeEvent.receivedAt || nowIso,
          checkpointId: targetCheckpoint.id,
          checkpointLabel: checkpointLabel(targetCheckpoint.id),
          ...(bridgeEvent.bridgeEventId ? { bridgeEventId: bridgeEvent.bridgeEventId } : {}),
          ...(bridgeEvent.readerSequence !== undefined ? { readerSequence: bridgeEvent.readerSequence } : {}),
          ...(bridgeEvent.monotonicTicks ? { monotonicTicks: bridgeEvent.monotonicTicks } : {}),
          ...(bridgeEvent.monotonicFrequency ? { monotonicFrequency: bridgeEvent.monotonicFrequency } : {}),
          ...(bridgeEvent.clockSource ? { clockSource: bridgeEvent.clockSource } : {}),
        });
        continue;
      }

      const bibNumber = matchedRunner.bibNumber;
      const bibKey = normalizeScanValue(bibNumber);
      const entryResult = resultByBibMap.get(bibKey);
      if (matchedRunner.startsAfterBib && targetType !== 'checkin' && !entryResult?.sequenceStartTime) {
        skippedCount += 1;
        continue;
      }
      const waveStartTime = matchedRunner.startsAfterBib
        ? entryResult?.sequenceStartTime
        : getWaveStartTime(effectiveRace, matchedRunner.distance, runnerEntryCategory(matchedRunner));
      const recordedTimestamp = bridgeEvent.timestamp || nowIso;
      const incomingTsMs = Date.parse(recordedTimestamp);
      if (matchedRunner.startsAfterBib && targetType !== 'checkin' && waveStartTime && incomingTsMs < Date.parse(waveStartTime)) {
        skippedCount += 1;
        continue;
      }

      const scanKey = `${bibKey}|${targetCheckpoint.id}`;
      const waveStartMs = waveStartTime ? Date.parse(waveStartTime) : Number.NaN;
      const minValidStartMs = targetType === 'start' && !Number.isNaN(waveStartMs)
        ? waveStartMs - DEFAULT_PRE_GUN_START_GRACE_MS
        : Number.NaN;
      const incomingIsPreGunStart = targetType === 'start'
        && !Number.isNaN(minValidStartMs)
        && !Number.isNaN(incomingTsMs)
        && incomingTsMs < minValidStartMs;

      if (isOneTimeStation) {
        if (batchValidBibKeys.has(bibKey)) {
          skippedCount += 1;
          continue;
        }
        if (incomingIsPreGunStart && batchPreGunBibKeys.has(bibKey)) {
          skippedCount += 1;
          continue;
        }
        const existingForStation = readsByBibAndCheckpoint.get(scanKey) ?? [];
        const activeDequeueAt = activeDequeueAtByBib.get(bibKey) ?? 0;
        const priorRead = targetType === 'start'
          ? (incomingIsPreGunStart
              ? existingForStation[0]
              : existingForStation.find((read) => {
                  if (read.clockSource === 'corral-gun-start') return false;
                  const readMs = Date.parse(read.timestamp);
                  return Number.isNaN(minValidStartMs) || Number.isNaN(readMs) || readMs >= minValidStartMs;
                }))
          : existingForStation.find((read) =>
              !(targetType === 'finish' && activeDequeueAt > 0 && new Date(read.timestamp).getTime() <= activeDequeueAt)
            );
        const cachedStartMs = targetType === 'start' ? recordedStartTimestampsRef.current.get(scanKey) : undefined;
        const blockedByCachedStart = targetType === 'start'
          && cachedStartMs !== undefined
          && (incomingIsPreGunStart || Number.isNaN(minValidStartMs) || cachedStartMs >= minValidStartMs);
        if (priorRead || blockedByCachedStart || (targetType !== 'start' && inSessionRecordedKeysRef.current.has(scanKey))) {
          skippedCount += 1;
          continue;
        }
      }

      const scannedChip = !!matchedRunner.chipId && normalizeScanValue(matchedRunner.chipId) === scannedValue;
      const record: ChipRead = {
        id: buildChipReadId({
          raceId: race.id,
          bibNumber,
          checkpointId: targetCheckpoint.id,
          uniqueSuffix: bridgeEvent.id,
        }),
        raceId: race.id,
        bibNumber,
        ...(scannedChip ? { chipId: matchedRunner.chipId } : {}),
        checkpointId: targetCheckpoint.id,
        timestamp: recordedTimestamp,
        bridgeEventId: bridgeEvent.id,
        antenna: bridgeEvent.antenna,
        clockSource: bridgeEvent.clockSource || 'bridge-receipt',
        ...(bridgeEvent.readerSequence !== undefined ? { readerSequence: bridgeEvent.readerSequence } : {}),
        ...(bridgeEvent.monotonicTicks ? { monotonicTicks: bridgeEvent.monotonicTicks } : {}),
        ...(bridgeEvent.monotonicFrequency ? { monotonicFrequency: bridgeEvent.monotonicFrequency } : {}),
        source: 'rfid-bridge',
        recordedBy: uid,
        createdAt: nowIso,
      };
      recordsToSave.push(record);
      lastRecordedRunner = matchedRunner;
      lastRecordedTimestamp = recordedTimestamp;
      lastRecordedByKeyRef.current.set(scanKey, nowMs);

      if (isOneTimeStation) {
        if (incomingIsPreGunStart) {
          batchPreGunBibKeys.add(bibKey);
          if (targetType === 'start' && !recordedStartTimestampsRef.current.has(scanKey) && Number.isFinite(incomingTsMs)) {
            recordedStartTimestampsRef.current.set(scanKey, incomingTsMs);
          }
        } else {
          batchValidBibKeys.add(bibKey);
          if (targetType === 'start') {
            recordedStartTimestampsRef.current.set(scanKey, Number.isFinite(incomingTsMs) ? incomingTsMs : nowMs);
          } else {
            inSessionRecordedKeysRef.current.add(scanKey);
          }
        }
      }
    }

    if (newUnmatched.length > 0) {
      setUnmatchedEpcs((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const fresh = newUnmatched.filter((item) => !existingIds.has(item.id));
        if (fresh.length === 0) return prev;
        return [...fresh.reverse(), ...prev].slice(0, 200);
      });
    }

    if (recordsToSave.length > 0) {
      enqueueScanBatch(recordsToSave);
      const queuedOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      if (recordsToSave.length === 1 && lastRecordedRunner) {
        setFeedback({
          type: 'success',
          text: `${queuedOffline ? 'Saved to device queue' : 'Recorded'} ${runnerTimingName(lastRecordedRunner)}${isUnnamedFreeSlot(lastRecordedRunner) ? '' : ` • bib ${lastRecordedRunner.bibNumber}`} @ ${checkpointLabel(targetCheckpoint.id)} (${formatClockTime(lastRecordedTimestamp)})`,
        });
      } else {
        setFeedback({
          type: 'success',
          text: `${queuedOffline ? 'Queued' : 'Recorded'} ${recordsToSave.length} runners @ ${checkpointLabel(targetCheckpoint.id)}`,
        });
      }
      announceScanThrottled();
    } else if (newUnmatched.length > 0) {
      setFeedback({
        type: 'warning',
        text: `${newUnmatched.length} unmatched RFID tag(s) saved to queue at original crossing time.`,
      });
    }

    return {
      recordedCount: recordsToSave.length,
      unmatchedCount: newUnmatched.length,
      skippedCount,
    };
  };

  const recoverStartWindow = async (distance: string, waveStartIso: string) => {
    if (!startCheckpoint) {
      notify({ tone: 'error', title: 'No Start checkpoint', message: 'Configure a Start checkpoint in Race Setup first.' });
      return;
    }
    if (isRaceCompleted) {
      notify({ tone: 'info', title: 'Race timing closed', message: 'Reopen timing before recovering missed start scans.' });
      return;
    }
    const waveMs = Date.parse(waveStartIso);
    if (Number.isNaN(waveMs)) {
      notify({ tone: 'error', title: 'Gun time missing', message: `Start the ${distance} wave before running WAL recovery.` });
      return;
    }
    const fromIso = new Date(waveMs - 5000).toISOString();
    const toIso = new Date().toISOString();
    try {
      const response = await authenticatedFetch(
        `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&afterTimestamp=${encodeURIComponent(fromIso)}&beforeTimestamp=${encodeURIComponent(toIso)}`,
        { cache: 'no-store' },
      );
      if (!response.ok) {
        throw new Error(`Local RFID server returned HTTP ${response.status}.`);
      }
      const payload = await response.json() as { events?: RfidBridgeEvent[] };
      const allWindowEvents = payload.events || [];
      const waveEvents = allWindowEvents.filter((ev) => {
        const epcKey = normalizeScanValue(ev.epc || '');
        const matched = runnerByChipMap.get(epcKey) || runnerByBibMap.get(epcKey);
        return !matched || runnerWaveLabel(matched) === distance;
      });
      const outcome = await submitBridgeBatchRef.current(waveEvents, startCheckpoint, true);
      if (outcome.recordedCount > 0) {
        notify({
          tone: 'success',
          title: `Recovered ${outcome.recordedCount} start scan(s)`,
          message: `${distance} crossings replayed from local RFID WAL at original timestamps.`,
        });
      } else if (outcome.unmatchedCount > 0) {
        notify({
          tone: 'info',
          title: `${outcome.unmatchedCount} unassigned tag(s) found`,
          message: 'Open Record Splits to assign those tags in the Unmatched RFID queue.',
        });
      } else {
        notify({
          tone: 'info',
          title: 'Start window up to date',
          message: `Checked ${waveEvents.length} raw bridge sighting(s); no missing ${distance} start scans found in the local WAL. Use Start in corral (gun) for runners missed by the mat.`,
        });
      }
    } catch (err: unknown) {
      notify({
        tone: 'error',
        title: 'WAL recovery unavailable',
        message: err instanceof Error ? err.message : 'Connect to the local RacePulse Timing Station server to replay raw RFID sightings.',
      });
    }
  };

  const manualStartCorralRunners = async (options: {
    distanceWave?: string;
    targetBibs?: string[];
    allowPending?: boolean;
  }): Promise<{ startedCount: number; skippedAlreadyStarted: number; skippedNoGunTime: number }> => {
    if (!can('timing.scan') || !can('timing.manual')) {
      notify({ tone: 'error', title: 'Manual timing disabled', message: 'Manual timing permission is required to start corral runners.' });
      return { startedCount: 0, skippedAlreadyStarted: 0, skippedNoGunTime: 0 };
    }
    if (isRaceCompleted) {
      notify({ tone: 'info', title: 'Race timing closed', message: 'Reopen timing before manually starting runners.' });
      return { startedCount: 0, skippedAlreadyStarted: 0, skippedNoGunTime: 0 };
    }
    if (!startCheckpoint) {
      notify({ tone: 'error', title: 'No Start checkpoint', message: 'Configure a Start checkpoint in Race Setup first.' });
      return { startedCount: 0, skippedAlreadyStarted: 0, skippedNoGunTime: 0 };
    }

    const outcome = buildCorralGunStartReads({
      race: effectiveRace,
      runners: runnerProfiles,
      startCheckpointId: startCheckpoint.id,
      startCheckpointIds,
      checkInCheckpointId: checkInCheckpoint?.id,
      chipReads,
      results,
      recordedBy: uid,
      ...options,
    });

    if (outcome.records.length === 0) {
      if (outcome.skippedNoGunTime > 0) {
        notify({
          tone: 'info',
          title: 'Gun start required',
          message: options.distanceWave
            ? `Fire the ${options.distanceWave} gun start before manually starting runners.`
            : 'Fire the wave gun start before manually starting runners.',
        });
      } else {
        notify({
          tone: 'info',
          title: 'No corral runners to start',
          message: 'All selected runners are already started, on course, or not checked in.',
        });
      }
      return {
        startedCount: 0,
        skippedAlreadyStarted: outcome.skippedAlreadyStarted,
        skippedNoGunTime: outcome.skippedNoGunTime,
      };
    }

    if (fixtureChipReads) {
      setFixtureAddedReads((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const fresh = outcome.records.filter((rec) => !existingIds.has(rec.id));
        return fresh.length > 0 ? [...prev, ...fresh] : prev;
      });
    } else {
      enqueueScanBatch(outcome.records);
    }

    const nowMs = Date.now();
    for (const record of outcome.records) {
      lastRecordedByKeyRef.current.set(`${normalizeScanValue(record.bibNumber)}|${record.checkpointId}`, nowMs);
    }
    announceScanThrottled();

    if (outcome.records.length === 1) {
      const record = outcome.records[0];
      const startedRunner = runnerByBibMap.get(normalizeScanValue(record.bibNumber));
      const runnerLabel = startedRunner ? runnerTimingName(startedRunner) : `Bib #${record.bibNumber}`;
      const waveLabel = options.distanceWave || (startedRunner ? runnerWaveLabel(startedRunner) : 'wave');
      notify({
        tone: 'success',
        title: `${runnerLabel} (#${record.bibNumber}) started`,
        message: `Anchored to ${waveLabel} gun time (${formatClockTime(record.timestamp)}). Any later RFID start crossing will still upgrade to chip time.`,
      });
    } else {
      const gunLabel = formatClockTime(outcome.waveStartTime || outcome.records[0].timestamp);
      notify({
        tone: 'success',
        title: `Started ${outcome.records.length} corral runners`,
        message: `All ${outcome.records.length} in ${options.distanceWave || 'wave'} anchored to gun time (${gunLabel}). Any later RFID start crossing will still upgrade to chip time.`,
      });
    }

    return {
      startedCount: outcome.records.length,
      skippedAlreadyStarted: outcome.skippedAlreadyStarted,
      skippedNoGunTime: outcome.skippedNoGunTime,
    };
  };

  // The reader bridge sends raw EPC sightings to the local RacePulse server.
  // Keep streaming via authenticated fetch-SSE (with polling fallback) while armed,
  // advancing the monotonic afterSeq cursor only after durable local enqueue.
  useEffect(() => {
    submitReadRef.current = submitRead;
    submitBridgeBatchRef.current = submitBridgeBatch;
  });

  // Dedicated O(1) Deque processor for Record Splits: buffers manual keyboard,
  // camera QR, and VF-787P bridge reads and drains sequentially in bounded chunks.
  useEffect(() => {
    const processor = createSplitDequeProcessor<QueuedSplitWork>({
      maxQueueSize: 4096,
      maxBatchSize: 64,
      onSnapshot: (snapshot) => {
        setDequeStats((prev) =>
          prev.queued === snapshot.queued
          && prev.processing === snapshot.processing
          && prev.processedTotal === snapshot.processedTotal
          && prev.dropped === snapshot.dropped
            ? prev
            : snapshot,
        );
      },
      onBatch: async (batch) => {
        // Coalesce contiguous bridge items into one submitBridgeBatch call for max throughput.
        let pendingBridge: RfidBridgeEvent[] = [];
        let pendingBypass = false;
        const flushBridge = async () => {
          if (pendingBridge.length === 0) return;
          const toRun = pendingBridge;
          const bypass = pendingBypass;
          pendingBridge = [];
          pendingBypass = false;
          await submitBridgeBatchRef.current(toRun, undefined, bypass);
        };
        for (const item of batch) {
          if (item.kind === 'bridge') {
            if (pendingBridge.length > 0 && pendingBypass !== item.bypassProcessed) {
              await flushBridge();
            }
            pendingBypass = item.bypassProcessed;
            for (const ev of item.events) pendingBridge.push(ev);
          } else {
            await flushBridge();
            await submitReadRef.current(item.scanRaw, item.timestamp, item.source);
          }
        }
        await flushBridge();
      },
    });
    splitDequeRef.current = processor;
    return () => {
      processor.dispose();
      if (splitDequeRef.current === processor) {
        splitDequeRef.current = null;
      }
    };
  }, [race.id]);

  // Automatically bind an active race and sync rich status summary to the local Timing Station server when opened on localhost or private LAN.
  const bridgeSummaryPayload = useMemo(
    () => buildBridgeSummaryPayload({
      race: effectiveRace,
      activeCheckpoint: selectedCheckpoint?.label || stationName,
      operatorLabel: 'Timing Console',
      counts: {
        registered: runnerProfiles.length,
        checkedIn: checkInCount,
        started: startedCount,
        finished: finishedCount,
      },
    }),
    [effectiveRace, selectedCheckpoint?.label, stationName, runnerProfiles.length, checkInCount, startedCount, finishedCount],
  );
  const bridgeSummaryPayloadRef = useRef(bridgeSummaryPayload);
  bridgeSummaryPayloadRef.current = bridgeSummaryPayload;

  useEffect(() => {
    if (!race?.id || typeof window === 'undefined') return;
    const host = window.location.hostname.toLowerCase();
    const isLocalOrLan = host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host === '[::1]'
      || /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
      || /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host);
    if (!isLocalOrLan) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void authenticatedFetch('/api/bridge/bind-race', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bridgeSummaryPayloadRef.current),
        signal: controller.signal,
      }).catch(() => undefined);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [race?.id, bridgeSummaryPayload]);

  // Poll connected Timing Station read-only spool summary so Timing Console can
  // display a live one-click "Transfer Queued Scans (N)" button when connected.
  const canTimingScan = can('timing.scan');
  useEffect(() => {
    if (!race?.id || !canTimingScan || typeof window === 'undefined') {
      setStationSpoolSummary(null);
      return;
    }
    const host = window.location.hostname.toLowerCase();
    const isLocalOrLan = host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host === '[::1]'
      || /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
      || /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host);
    if (!isLocalOrLan && !lanConnected) {
      setStationSpoolSummary(null);
      return;
    }

    let cancelled = false;
    const pollSummary = async () => {
      if (cancelled || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
      try {
        const res = await authenticatedFetch(
          `/api/bridge/spool/summary?raceId=${encodeURIComponent(race.id)}`,
          { cache: 'no-store' },
        );
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) return;
        const data = (await res.json()) as Partial<StationSpoolSummary>;
        if (!cancelled && typeof data.totalCount === 'number') {
          setStationSpoolSummary({
            available: Boolean(data.available),
            spoolCount: Number(data.spoolCount || 0),
            deadLetterCount: Number(data.deadLetterCount || 0),
            totalCount: Number(data.totalCount || 0),
            malformedLines: Number(data.malformedLines || 0),
            fileBytes: Number(data.fileBytes || 0),
            serverWalCount: Number(data.serverWalCount || 0),
            spoolDirLabel: typeof data.spoolDirLabel === 'string' ? data.spoolDirLabel : '',
          });
        }
      } catch {
        // Cloud-only session or offline Timing Station: stay silent.
      }
    };

    void pollSummary();
    const timer = window.setInterval(() => { void pollSummary(); }, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [race?.id, lanConnected, canTimingScan]);

  useEffect(() => {
    if (!selectedCheckpointId || scanSource !== 'vf787p' || !scannerArmed || isRaceCompleted) {
      setBridgeEndpointReady(false);
      return;
    }

    let active = true;
    let consecutiveFailures = 0;
    const controller = new AbortController();
    let bound = false;
    const seqStorageKey = `racepulse_bridge_seq_v1:${race.id}:${selectedCheckpointId}`;
    let afterSeq: number | null = null;
    if (typeof sessionStorage !== 'undefined') {
      const saved = sessionStorage.getItem(seqStorageKey);
      if (saved !== null && /^\d+$/.test(saved)) {
        afterSeq = Number(saved);
      }
    }
    setBridgeEndpointReady(false);
    setBridgeConnectionMessage('Connecting to the local Timing Station…');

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

    const sleepWithAbort = (ms: number) => new Promise<void>((resolve) => {
      if (!active || controller.signal.aborted) {
        resolve();
        return;
      }
      const id = window.setTimeout(() => {
        controller.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        window.clearTimeout(id);
        resolve();
      };
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });

    const ingestBridgeEvents = async (events: RfidBridgeEvent[], latestSeq?: number, bypassProcessed = false) => {
      if (!active) return;
      const fresh = bypassProcessed
        ? events
        : events.filter((ev) => !processedBridgeEventsRef.current.has(ev.id));
      if (fresh.length > 0) {
        if (splitDequeRef.current) {
          splitDequeRef.current.enqueue({ kind: 'bridge', events: fresh, bypassProcessed });
          await splitDequeRef.current.whenIdle();
        } else {
          await submitBridgeBatchRef.current(fresh, undefined, bypassProcessed);
        }
        const cache = processedBridgeEventsRef.current;
        for (const ev of fresh) {
          cache.add(ev.id);
        }
        if (cache.size > 50_000) {
          let toEvict = cache.size - 25_000;
          for (const key of cache) {
            cache.delete(key);
            toEvict -= 1;
            if (toEvict <= 0) break;
          }
        }
      }
      if (typeof latestSeq === 'number' && Number.isFinite(latestSeq) && afterSeq !== null && latestSeq < afterSeq) {
        saveSeqCursor(0);
      }
      let maxSeq = afterSeq ?? 0;
      for (const ev of events) {
        const seq = Number(ev.serverSeq);
        if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
      }
      if (typeof latestSeq === 'number' && Number.isFinite(latestSeq) && latestSeq > maxSeq) {
        maxSeq = latestSeq;
      }
      if (maxSeq > (afterSeq ?? 0) || afterSeq === null) {
        saveSeqCursor(maxSeq);
      }
    };

    const run = async () => {
      while (active && !controller.signal.aborted) {
        try {
          if (afterSeq === null) {
            const headRes = await authenticatedFetch(
              `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&headOnly=1`,
              { cache: 'no-store', signal: controller.signal },
            );
            const headCt = headRes.headers.get('content-type') || '';
            if (!headRes.ok || !headCt.includes('application/json')) {
              consecutiveFailures += 1;
              if (active) {
                setBridgeEndpointReady(false);
                setBridgeConnectionMessage(headRes.status === 401 || headRes.status === 403
                  ? 'Sign in with an account that can scan for this race.'
                  : 'Open this race using Open Timing Console in the Windows Timing Station.');
              }
              await sleepWithAbort(computeBackoffMs(consecutiveFailures - 1, {
                baseMs: 1000,
                maxMs: 30_000,
                jitterRatio: 0.2,
                retryAfterSec: headRes.status === 429 ? parseRetryAfterSeconds(headRes) : 0,
              }));
              continue;
            }
            const headPayload = await headRes.json() as { latestSeq?: number };
            saveSeqCursor(Number.isFinite(Number(headPayload.latestSeq)) ? Number(headPayload.latestSeq) : 0);
          }

          if (!active || controller.signal.aborted) break;
          if (!bound) {
            const binding = await authenticatedFetch('/api/bridge/bind-race', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(bridgeSummaryPayloadRef.current),
              signal: controller.signal,
            });
            const result = await binding.json().catch(() => null) as { success?: boolean; bridgeRaceId?: string; bridgeConfigured?: boolean } | null;
            if (!active || controller.signal.aborted) break;
            if (!binding.ok || !result?.success || result.bridgeRaceId !== race.id || result.bridgeConfigured === false) {
              consecutiveFailures += 1;
              setBridgeEndpointReady(false);
              setBridgeConnectionMessage(!binding.ok || !result?.success
                ? 'Could not connect this race to the Timing Station. Check your sign-in and reopen from the Windows app.'
                : result.bridgeRaceId !== race.id
                  ? 'Timing Station is set to another race. Clear Active Race ID and restart the local server.'
                  : 'Restart local RacePulse from the Windows Timing Station to load its bridge key.');
              await sleepWithAbort(computeBackoffMs(consecutiveFailures - 1, {
                baseMs: 1000,
                maxMs: 30_000,
                jitterRatio: 0.2,
                retryAfterSec: parseRetryAfterSeconds(binding),
              }));
              continue;
            }
            bound = true;
          }

          // One-shot start-window replay when armed from Start Roll Call so runners
          // crossing right on the horn are never skipped by headOnly=1.
          if (replayAfterTimestampRef.current) {
            const replayIso = replayAfterTimestampRef.current;
            replayAfterTimestampRef.current = null;
            const replayRes = await authenticatedFetch(
              `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&afterTimestamp=${encodeURIComponent(replayIso)}`,
              { cache: 'no-store', signal: controller.signal },
            );
            const replayCt = replayRes.headers.get('content-type') || '';
            if (replayRes.ok && replayCt.includes('application/json')) {
              const replayPayload = await replayRes.json() as { events?: RfidBridgeEvent[]; latestSeq?: number };
              await ingestBridgeEvents(replayPayload.events || [], replayPayload.latestSeq, true);
              setBridgeEndpointReady(true);
            }
          }

          // Primary transport: authenticated fetch SSE stream.
          const streamResult = await consumeAuthenticatedRfidStream({
            url: `/api/rfid-events/stream?raceId=${encodeURIComponent(race.id)}&afterSeq=${encodeURIComponent(String(afterSeq ?? 0))}`,
            fetcher: (input, init) => authenticatedFetch(input, init),
            signal: controller.signal,
            onReady: (latestSeq) => {
              if (!active) return;
              consecutiveFailures = 0;
              setBridgeEndpointReady(true);
              if (typeof latestSeq === 'number' && Number.isFinite(latestSeq)) {
                if (afterSeq === null) {
                  saveSeqCursor(latestSeq);
                } else if (latestSeq < afterSeq) {
                  saveSeqCursor(0);
                  if (latestSeq > 0) {
                    void (async () => {
                      try {
                        const catchUpRes = await authenticatedFetch(
                          `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&afterSeq=0`,
                          { cache: 'no-store', signal: controller.signal },
                        );
                        const catchUpCt = catchUpRes.headers.get('content-type') || '';
                        if (active && catchUpRes.ok && catchUpCt.includes('application/json')) {
                          const payload = await catchUpRes.json() as { events?: RfidBridgeEvent[]; latestSeq?: number };
                          await ingestBridgeEvents(payload.events || [], payload.latestSeq);
                        }
                      } catch {
                        // Retry on next reconnect or manual recovery.
                      }
                    })();
                  }
                }
              }
            },
            onEvents: async (events, latestSeq) => {
              consecutiveFailures = 0;
              if (active) setBridgeEndpointReady(true);
              await ingestBridgeEvents(events, latestSeq);
            },
          });

          if (!active || controller.signal.aborted) break;
          if (streamResult.ok) {
            // Stream closed gracefully (e.g., 30-min server TTL); reconnect immediately.
            consecutiveFailures = 0;
            await sleepWithAbort(250);
            continue;
          }

          // Fallback polling when SSE stream is unavailable (e.g., 404/proxy buffering).
          const pollRes = await authenticatedFetch(
            `/api/rfid-events?raceId=${encodeURIComponent(race.id)}&afterSeq=${encodeURIComponent(String(afterSeq ?? 0))}`,
            { cache: 'no-store', signal: controller.signal },
          );
          const pollCt = pollRes.headers.get('content-type') || '';
          if (pollRes.ok && pollCt.includes('application/json')) {
            const payload = await pollRes.json() as { events?: RfidBridgeEvent[]; latestSeq?: number };
            if (!active) break;
            consecutiveFailures = 0;
            setBridgeEndpointReady(true);
            await ingestBridgeEvents(payload.events || [], payload.latestSeq);
            const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
            await sleepWithAbort(isHidden ? 1200 : 400);
            continue;
          }

          consecutiveFailures += 1;
          bound = false;
          if (active) {
            setBridgeEndpointReady(false);
            setBridgeConnectionMessage('Scan connection interrupted. Reconnecting…');
          }
          const retryAfter = pollRes.status === 429
            ? parseRetryAfterSeconds(pollRes)
            : pollRes.status === 401 || pollRes.status === 403
              ? 30
              : 0;
          await sleepWithAbort(computeBackoffMs(consecutiveFailures - 1, {
            baseMs: 1000,
            maxMs: 30_000,
            jitterRatio: 0.2,
            retryAfterSec: retryAfter,
          }));
        } catch {
          if (!active || controller.signal.aborted) break;
          consecutiveFailures += 1;
          bound = false;
          if (active) {
            setBridgeEndpointReady(false);
            setBridgeConnectionMessage('Could not reach the local Timing Station. Reconnecting…');
          }
          await sleepWithAbort(computeBackoffMs(consecutiveFailures - 1, {
            baseMs: 1000,
            maxMs: 30_000,
            jitterRatio: 0.2,
          }));
        }
      }
    };

    void run();
    return () => {
      active = false;
      controller.abort();
    };
  }, [race.id, scanSource, selectedCheckpointId, scannerArmed, isRaceCompleted]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = bibInput.trim();
    if (!raw) {
      setFeedback({ type: 'error', text: 'Scan an RFID chip or enter a bib number.' });
      return;
    }
    const capturedAt = new Date().toISOString();
    setBibInput('');
    if (scanSource === 'keyboard') scanInputRef.current?.focus();
    if (splitDequeRef.current) {
      splitDequeRef.current.enqueue({ kind: 'single', scanRaw: raw, timestamp: capturedAt, source: 'keyboard' });
    } else {
      void submitRead(raw, capturedAt, 'keyboard');
    }
  };

  const [recentlyDequeued, setRecentlyDequeued] = useState<DequeuedFinisherRecord[]>([]);
  const [busyFinisherBib, setBusyFinisherBib] = useState<string | null>(null);
  const [swapSourceRead, setSwapSourceRead] = useState<ChipRead | null>(null);
  const [swappingTimes, setSwappingTimes] = useState(false);
  const [swapQuickPickId, setSwapQuickPickId] = useState('');

  const canSwitchReadTimes = (authority || can('timing.correct')) && can('timing.scan');
  const swapCandidates = useMemo(
    () => (swapSourceRead ? findSwapCandidatesForRead(swapSourceRead, chipReads) : []),
    [swapSourceRead, chipReads],
  );

  useEffect(() => {
    if (isRaceCompleted || mode !== 'record') {
      setSwapSourceRead(null);
      setSwapQuickPickId('');
      return;
    }
    if (swapSourceRead && !chipReads.some((read) => read.id === swapSourceRead.id)) {
      setSwapSourceRead(null);
      setSwapQuickPickId('');
    }
  }, [chipReads, isRaceCompleted, mode, race.id, swapSourceRead]);

  const startSwitchRead = (read: ChipRead) => {
    if (!canSwitchReadTimes || swappingTimes) return;
    if (isRaceCompleted) {
      notify({
        tone: 'info',
        title: 'Timing is locked',
        message: 'Reopen race timing first to switch runner times.',
      });
      return;
    }
    if (swapSourceRead?.id === read.id) {
      setSwapSourceRead(null);
      setSwapQuickPickId('');
      return;
    }
    setSwapSourceRead(read);
    setSwapQuickPickId('');
  };

  const executeTimeSwap = async (readA: ChipRead, readB: ChipRead) => {
    if (!canSwitchReadTimes || swappingTimes || isRaceCompleted) return;
    if (readA.checkpointId !== readB.checkpointId) {
      notify({
        tone: 'error',
        title: 'Checkpoint mismatch',
        message: 'Both runners must belong to the same checkpoint to switch times.',
      });
      return;
    }
    if (normalizeBib(readA.bibNumber) === normalizeBib(readB.bibNumber)) return;

    const stationLabel = checkpointLabel(readA.checkpointId);
    const runnerA = runnerByBibMap.get(normalizeBib(readA.bibNumber));
    const runnerB = runnerByBibMap.get(normalizeBib(readB.bibNumber));
    const nameA = runnerTimingName(runnerA, readA.bibNumber);
    const nameB = runnerTimingName(runnerB, readB.bibNumber);
    const timeA = formatClockTime(readA.timestamp);
    const timeB = formatClockTime(readB.timestamp);

    const approved = await confirm({
      title: `Switch ${stationLabel} times: Bib #${readA.bibNumber} & Bib #${readB.bibNumber}?`,
      message: `#${readA.bibNumber} (${nameA}): ${timeA} -> ${timeB} | #${readB.bibNumber} (${nameB}): ${timeB} -> ${timeA}.`,
      confirmLabel: 'Switch times',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSwappingTimes(true);
    try {
      const swapPlan = buildSwappedChipReads({
        readA,
        readB,
        recordedBy: uid,
        runnerAChipId: runnerA?.chipId,
        runnerBChipId: runnerB?.chipId,
      });

      if (fixtureChipReads && onFixtureChipReadsChange) {
        onFixtureChipReadsChange(applyChipReadSwapToList(chipReads, swapPlan));
      } else {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'chipReads', readA.id));
        batch.delete(doc(db, 'chipReads', readB.id));
        batch.set(doc(db, 'chipReads', swapPlan.nextReadA.id), swapPlan.nextReadA);
        batch.set(doc(db, 'chipReads', swapPlan.nextReadB.id), swapPlan.nextReadB);
        await batch.commit();

        discardQueuedScan(readA.id);
        discardQueuedScan(readB.id);
        void authenticatedFetch(`/api/chip-reads/${encodeURIComponent(readA.id)}?raceId=${encodeURIComponent(race.id)}`, { method: 'DELETE' }).catch(() => undefined);
        void authenticatedFetch(`/api/chip-reads/${encodeURIComponent(readB.id)}?raceId=${encodeURIComponent(race.id)}`, { method: 'DELETE' }).catch(() => undefined);
        void authenticatedFetch('/api/chip-reads/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chipReads: [swapPlan.nextReadA, swapPlan.nextReadB] }),
        }).catch(() => undefined);
      }

      const scanKeyA = `${normalizeScanValue(readA.bibNumber)}|${readA.checkpointId}`;
      const scanKeyB = `${normalizeScanValue(readB.bibNumber)}|${readB.checkpointId}`;
      inSessionRecordedKeysRef.current.delete(scanKeyA);
      inSessionRecordedKeysRef.current.delete(scanKeyB);
      lastRecordedByKeyRef.current.delete(scanKeyA);
      lastRecordedByKeyRef.current.delete(scanKeyB);

      setSwapSourceRead(null);
      setSwapQuickPickId('');
      setFeedback({
        type: 'success',
        text: `Switched ${stationLabel} times between Bib #${readA.bibNumber} (${nameA}) and Bib #${readB.bibNumber} (${nameB}).`,
      });
      notify({
        tone: 'success',
        title: `Switched ${stationLabel} times`,
        message: `Bib #${readA.bibNumber} (${timeB}) and Bib #${readB.bibNumber} (${timeA}) updated.`,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Could not switch runner times right now.';
      setFeedback({ type: 'error', text: msg });
      notify({
        tone: 'error',
        title: 'Switch times failed',
        message: msg,
      });
    } finally {
      setSwappingTimes(false);
    }
  };

  const deleteChipReadEverywhere = async (readId: string) => {
    if (fixtureChipReads && onFixtureChipReadsChange) {
      onFixtureChipReadsChange(chipReads.filter((r) => r.id !== readId));
      return;
    }
    discardQueuedScan(readId);
    await deleteDoc(doc(db, 'chipReads', readId));
    void authenticatedFetch(`/api/chip-reads/${encodeURIComponent(readId)}?raceId=${encodeURIComponent(race.id)}`, { method: 'DELETE' }).catch(() => undefined);
  };

  const undoTimingRead = async (read: ChipRead) => {
    if (!authority && !can('timing.correct')) return;
    const stationLabel = checkpointLabel(read.checkpointId);
    const runner = runnerProfiles.find((profile) => normalizeScanValue(profile.bibNumber) === normalizeScanValue(read.bibNumber));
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
      const scanKey = `${normalizeScanValue(read.bibNumber)}|${read.checkpointId}`;
      inSessionRecordedKeysRef.current.delete(scanKey);
      lastRecordedByKeyRef.current.delete(scanKey);
      recordedStartTimestampsRef.current.delete(scanKey);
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
    const bibKey = normalizeScanValue(bibNumber);
    const finishReads = chipReads.filter(
      (read) => normalizeScanValue(read.bibNumber) === bibKey && read.checkpointId === finishCheckpoint.id,
    );
    const controlReads = chipReads.filter(
      (read) => normalizeScanValue(read.bibNumber) === bibKey && ['__dq__', '__reinstate__', '__dequeue__', '__restore__'].includes(read.checkpointId),
    );
    const finishScanKey = `${bibKey}|${finishCheckpoint.id}`;
    inSessionRecordedKeysRef.current.delete(finishScanKey);
    lastRecordedByKeyRef.current.delete(finishScanKey);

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

  const applyGearPenalty = async (
    bibNumber: string,
    runnerProfile?: RunnerProfile,
    missingGearNote?: string,
    checkpointId?: string,
    options?: { silent?: boolean },
  ) => {
    if (!canManageFinishers) return;
    const runnerName = runnerTimingName(runnerProfile, bibNumber);
    const cleanNote = sanitizeMissingGearNote(missingGearNote);
    const bibKey = normalizeScanValue(bibNumber);

    setBusyFinisherBib(bibNumber);
    try {
      const existingControls = chipReads.filter(
        (read) =>
          normalizeScanValue(read.bibNumber) === bibKey
          && (read.checkpointId === MANDATORY_GEAR_CHECKPOINT_ID || read.checkpointId === MANDATORY_GEAR_CLEAR_CHECKPOINT_ID),
      );
      const markerIso = nextControlTimestamp(existingControls);
      const penaltyEntry: MandatoryGearPenalty = {
        penaltySeconds: MANDATORY_GEAR_PENALTY_SECONDS,
        penaltyLabel: MANDATORY_GEAR_PENALTY_LABEL,
        ...(cleanNote ? { missingGearNote: cleanNote } : {}),
        ...(checkpointId ? { checkpointId } : {}),
        flaggedAt: markerIso,
      };
      const penaltyRecord: ChipRead = {
        id: safeControlReadId('gear', race.id, `${bibNumber}_${Date.now()}`),
        raceId: race.id,
        bibNumber,
        ...(cleanNote ? { chipId: cleanNote } : {}),
        checkpointId: MANDATORY_GEAR_CHECKPOINT_ID,
        timestamp: markerIso,
        clockSource: `gear-penalty:${MANDATORY_GEAR_PENALTY_SECONDS}`,
        source: 'manual',
        recordedBy: uid,
        createdAt: markerIso,
      };

      setLocalGearPenalties((prev) => ({ ...prev, [bibNumber]: penaltyEntry }));

      if (fixtureChipReads) {
        setFixtureAddedReads((prev) => [...prev, penaltyRecord]);
      } else {
        const clearReads = existingControls.filter((read) => read.checkpointId === MANDATORY_GEAR_CLEAR_CHECKPOINT_ID);
        if (authority || can('timing.correct')) {
          for (const read of clearReads) {
            await deleteChipReadEverywhere(read.id);
          }
        }

        let persisted = false;
        if (!isRaceCompleted && can('timing.scan')) {
          enqueueScan(penaltyRecord);
          persisted = true;
        }

        const nextPenalties: Record<string, MandatoryGearPenalty> = {
          ...(effectiveRace.gearPenalties || {}),
          [bibNumber]: penaltyEntry,
        };
        if (persisted) {
          void updateDoc(doc(db, 'races', race.id), { gearPenalties: nextPenalties }).catch(() => undefined);
        } else {
          await updateDoc(doc(db, 'races', race.id), { gearPenalties: nextPenalties });
        }
      }

      if (!options?.silent) {
        notify({
          tone: 'info',
          title: `Gear penalty applied to Bib #${bibNumber}`,
          message: `${runnerName}: +00:30:00 (${MANDATORY_GEAR_PENALTY_LABEL})${cleanNote ? ` - Missing: ${cleanNote}` : ''}. Raw timestamps preserved.`,
        });
      }
    } catch (error: any) {
      notify({
        tone: 'error',
        title: 'Could not apply mandatory gear penalty',
        message: error.message || 'Check your connection and timing permissions.',
      });
    } finally {
      setBusyFinisherBib(null);
    }
  };

  const removeGearPenalty = async (bibNumber: string, runnerProfile?: RunnerProfile) => {
    if (!canManageFinishers) return;
    const runnerName = runnerTimingName(runnerProfile, bibNumber);
    const bibKey = normalizeScanValue(bibNumber);

    setBusyFinisherBib(bibNumber);
    try {
      const existingPenaltyReads = chipReads.filter(
        (read) =>
          normalizeScanValue(read.bibNumber) === bibKey
          && read.checkpointId === MANDATORY_GEAR_CHECKPOINT_ID,
      );
      const markerIso = nextControlTimestamp(existingPenaltyReads);
      const clearRecord: ChipRead = {
        id: safeControlReadId('gclr', race.id, `${bibNumber}_${Date.now()}`),
        raceId: race.id,
        bibNumber,
        checkpointId: MANDATORY_GEAR_CLEAR_CHECKPOINT_ID,
        timestamp: markerIso,
        source: 'manual',
        recordedBy: uid,
        createdAt: markerIso,
      };

      setLocalGearPenalties((prev) => ({ ...prev, [bibNumber]: null }));

      if (fixtureChipReads) {
        setFixtureAddedReads((prev) => [...prev, clearRecord]);
      } else {
        let persisted = false;
        if (authority || can('timing.correct')) {
          for (const read of existingPenaltyReads) {
            await deleteChipReadEverywhere(read.id);
          }
          persisted = existingPenaltyReads.length > 0;
        } else if (!isRaceCompleted && can('timing.scan')) {
          enqueueScan(clearRecord);
          persisted = true;
        }

        const nextPenalties: Record<string, MandatoryGearPenalty> = { ...(effectiveRace.gearPenalties || {}) };
        delete nextPenalties[bibNumber];
        delete nextPenalties[bibNumber.toUpperCase()];
        if (persisted) {
          void updateDoc(doc(db, 'races', race.id), { gearPenalties: nextPenalties }).catch(() => undefined);
        } else {
          await updateDoc(doc(db, 'races', race.id), { gearPenalties: nextPenalties });
        }
      }

      notify({
        tone: 'success',
        title: `Gear penalty removed for Bib #${bibNumber}`,
        message: `${runnerName} restored to unpenalized Official Time.`,
      });
    } catch (error: any) {
      notify({
        tone: 'error',
        title: 'Could not remove mandatory gear penalty',
        message: error.message || 'Check your connection and timing permissions.',
      });
    } finally {
      setBusyFinisherBib(null);
    }
  };

  const togglePenaltyAffectsCutoff = async (enabled: boolean) => {
    setLocalPenaltyAffectsCutoff(enabled);
    if (!fixtureChipReads) {
      await updateDoc(doc(db, 'races', race.id), { penaltyAffectsCutoff: enabled });
    }
    notify({
      tone: 'info',
      title: enabled ? 'Gear penalty counts toward cut-off' : 'Gear penalty adjusts rank only',
      message: enabled
        ? 'Finishers pushed past the category cut-off by +00:30:00 are now marked Over Cut-Off (DNF).'
        : 'Borderline finishers stay ranked with +00:30:00 applied to Official Time.',
    });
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
    const capturedAt = new Date().toISOString();
    if (splitDequeRef.current) {
      splitDequeRef.current.enqueue({ kind: 'single', scanRaw: bib, timestamp: capturedAt, source: 'camera' });
      return true;
    }
    return submitRead(bib, capturedAt, 'camera');
  };

  const searchResults = useMemo(() => {
    const term = normalizeScanValue(runnerSearch);
    if (!term) return [];
    return runnerProfiles
      .filter((runner) => isUnnamedFreeSlot(runner)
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
      .filter((runner) => isUnnamedFreeSlot(runner)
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
  const checkInFromMobile = async (runner: RunnerProfile, gearOptions?: CheckInGearOptions) => {
    if (!can('timing.scan')) return;
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'Race timing is closed. Reopen timing first before checking in another runner.' });
      return;
    }
    if (!checkInCheckpoint) {
      setFeedback({ type: 'error', text: 'This race has no Check-In checkpoint yet. Add one in Race Setup before using Mobile Check-In.' });
      return;
    }
    const previousRead = chipReads.find(
      (read) => normalizeScanValue(read.bibNumber) === normalizeScanValue(runner.bibNumber)
        && read.checkpointId === checkInCheckpoint.id,
    );
    if (previousRead) {
      setFeedback({ type: 'warning', text: `${runnerTimingName(runner)}${isUnnamedFreeSlot(runner) ? '' : ` • bib ${runner.bibNumber}`} is already checked in at ${formatClockTime(previousRead.timestamp)}.` });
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
      if (fixtureChipReads) {
        setFixtureAddedReads((prev) => [...prev, record]);
      } else {
        enqueueScan(record);
      }
      if (gearOptions?.withoutMandatoryGear) {
        await applyGearPenalty(runner.bibNumber, runner, gearOptions.missingGearNote, checkInCheckpoint.id, { silent: true });
      }
      const queuedOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      const penaltySuffix = gearOptions?.withoutMandatoryGear
        ? ` • +30m Gear Penalty${sanitizeMissingGearNote(gearOptions.missingGearNote) ? ` (${sanitizeMissingGearNote(gearOptions.missingGearNote)})` : ''}`
        : '';
      setFeedback({ type: 'success', text: `${queuedOffline ? 'Saved to this device' : 'Checked in'} ${runnerTimingName(runner)}${isUnnamedFreeSlot(runner) ? '' : ` • bib ${runner.bibNumber}`}${penaltySuffix}.` });
      announceSuccessfulScan();
    } finally {
      setMobileCheckInBib(null);
    }
  };

  const handleCommitSpoolImport = (records: ChipRead[], unmatchedEntries: UnmatchedRfidEntry[]): number => {
    if (!can('timing.scan') || isRaceCompleted) {
      return 0;
    }

    let queuedCount = 0;
    if (records.length > 0) {
      if (fixtureChipReads) {
        const existingIds = new Set(chipReads.map((r) => r.id));
        const fresh = records.filter((rec) => !existingIds.has(rec.id));
        queuedCount = fresh.length;
        if (fresh.length > 0) {
          setFixtureAddedReads((prev) => {
            const seen = new Set(prev.map((r) => r.id));
            const toAppend = fresh.filter((rec) => !seen.has(rec.id));
            return toAppend.length > 0 ? [...prev, ...toAppend] : prev;
          });
        }
      } else {
        queuedCount = enqueueScanBatch(records);
      }

      const nowMs = Date.now();
      for (const rec of records) {
        const key = `${normalizeScanValue(rec.bibNumber)}|${rec.checkpointId}`;
        lastRecordedByKeyRef.current.set(key, nowMs);
        if (rec.bridgeEventId) {
          processedBridgeEventsRef.current.add(rec.bridgeEventId);
        }
      }
      announceScanThrottled();
    }

    if (unmatchedEntries.length > 0) {
      setUnmatchedEpcs((prev) => {
        const existingEpcs = new Set(prev.map((item) => normalizeScanValue(item.epc)));
        const existingIds = new Set(prev.map((item) => item.id));
        const fresh = unmatchedEntries.filter(
          (item) => !existingIds.has(item.id) && !existingEpcs.has(normalizeScanValue(item.epc)),
        );
        if (fresh.length === 0) return prev;
        return [...fresh, ...prev].slice(0, 500);
      });
    }

    if (queuedCount > 0) {
      setFeedback({
        type: 'success',
        text: `Recovered ${queuedCount} scan${queuedCount === 1 ? '' : 's'} from spool (original timestamps preserved; source spool untouched).`,
      });
    } else if (unmatchedEntries.length > 0) {
      setFeedback({
        type: 'warning',
        text: `Queued ${unmatchedEntries.length} unmatched RFID tag${unmatchedEntries.length === 1 ? '' : 's'} at original crossing time.`,
      });
    }

    return queuedCount;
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

  const recentReads = useMemo(() => {
    const withTime: Array<{ read: ChipRead; createdAtMs: number }> = [];
    for (const r of chipReads) {
      if (isControlCheckpointId(r.checkpointId)) {
        continue;
      }
      const parsed = Date.parse(r.createdAt);
      withTime.push({ read: r, createdAtMs: Number.isNaN(parsed) ? 0 : parsed });
    }
    withTime.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return withTime.slice(0, 15).map((entry) => entry.read);
  }, [chipReads]);

  const visibleLiveResults = useMemo(
    () => results.slice(0, liveResultsLimit),
    [results, liveResultsLimit],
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
      const finishedRace = { ...effectiveRace, completedAt };
      const batch = writeBatch(db);
      batch.update(doc(db, 'races', race.id), { completedAt, registrationOpen: false });
      batch.set(
        doc(db, 'liveResults', race.id),
        buildPublicLiveResultsSnapshot({
          race: finishedRace,
          runnerProfiles,
          chipReads,
          results,
          updatedAt: completedAt,
          completed: true,
          canPublishTiming: true,
          hasWaveStarted: true,
          startCheckpointIds,
          leaders: publicLeaders,
          officialResults: publicOfficialResults,
        }),
      );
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
    if (chipReadsLoading || Boolean(runnerProfilesError)) {
      const msg = runnerProfilesError
        ? 'Could not republish while the runner roster has a sync error. Refresh and try again.'
        : 'Timing scans are still loading. Wait a moment and click Republish again.';
      setFeedback({ type: 'warning', text: msg });
      notify({ tone: 'info', title: 'Waiting for race data', message: msg });
      return;
    }
    setUpdatingRaceStatus(true);
    try {
      const updatedAt = new Date().toISOString();
      await setDoc(
        doc(db, 'liveResults', race.id),
        buildPublicLiveResultsSnapshot({
          race: effectiveRace,
          runnerProfiles,
          chipReads,
          results,
          updatedAt,
          completed: true,
          canPublishTiming: true,
          hasWaveStarted: true,
          startCheckpointIds,
          leaders: publicLeaders,
          officialResults: publicOfficialResults,
          dnfResults: publicDnfResults,
        }),
      );
      const successText = `Published ${finishedCount} official finisher${finishedCount === 1 ? '' : 's'} to the public results page.`;
      setFeedback({ type: 'success', text: successText });
      notify({ tone: 'success', title: 'Final results republished', message: successText });
    } catch (error: any) {
      const errText = error.message || 'Could not republish results. Please try again.';
      setFeedback({ type: 'error', text: errText });
      notify({ tone: 'error', title: 'Republish failed', message: errText });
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

  const canPaymentsTab = can('payment.confirm') || can('revenue.view');
  const preRaceSubTabs = getSubTabsForWorkspace('pre-race', { canPayments: canPaymentsTab });
  const workspaceIcons: Record<TimingWorkspaceId, typeof Radio> = {
    'pre-race': Users2,
    'start-line': Flag,
    'live-timing': Radio,
    results: Trophy,
  };
  const subTabIcons: Record<TimingConsoleMode, typeof Radio> = {
    roster: Users2,
    assign: Cpu,
    'mobile-checkin': Smartphone,
    payments: CheckCircle2,
    'zone-test': Headphones,
    rollcall: ListChecks,
    record: Radio,
    rankings: Trophy,
  };

  const persistFixtureRunnerEdit = fixtureRunners
    ? async ({ runner, setFields, clearFields }: RunnerEditPersistPayload) => {
        const nextProfiles = runnerProfiles.map((candidate) =>
          candidate.uid === runner.uid
            ? applyRunnerEditToProfile(candidate, setFields, clearFields)
            : candidate,
        );
        setRunnerProfiles(nextProfiles);
        onFixtureRunnersChange?.(nextProfiles);
      }
    : undefined;

  const syncCompletedRaceAfterRunnerEdit = async (
    payload: RunnerEditPersistPayload,
  ): Promise<'live' | 'republished' | 'needs-republish'> => {
    if (!isRaceCompleted) return 'live';
    if (fixtureRunners) return 'live';
    if (!can('results.publish') || chipReadsLoading || Boolean(runnerProfilesError) || chipReads.length === 0) {
      return 'needs-republish';
    }
    try {
      const nextProfiles = runnerProfiles.map((candidate) =>
        candidate.uid === payload.runner.uid
          ? applyRunnerEditToProfile(candidate, payload.setFields, payload.clearFields)
          : candidate,
      );
      const nextResults = computeResults(
        effectiveRace.checkpoints,
        chipReads,
        nextProfiles,
        effectiveRace.ageCategories || [],
        effectiveRace,
      );
      const summary = buildPublicLiveResultsSnapshot({
        race: effectiveRace,
        runnerProfiles: nextProfiles,
        chipReads,
        results: nextResults,
        updatedAt: new Date().toISOString(),
        completed: true,
        canPublishTiming: true,
        hasWaveStarted: true,
        startCheckpointIds,
      });
      await setDoc(doc(db, 'liveResults', race.id), summary);
      return 'republished';
    } catch (error) {
      console.warn('Automatic republish after runner edit failed:', error);
      return 'needs-republish';
    }
  };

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
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowRaceDetailsPopover((open) => !open)}
                aria-expanded={showRaceDetailsPopover}
                aria-label="Race details"
                className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl border border-white/15 bg-white/10 hover:bg-white/15 text-xs font-semibold text-white/90 transition-colors shrink-0"
              >
                <span>Details</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showRaceDetailsPopover ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              {showRaceDetailsPopover && (
                <div className="absolute left-0 top-13 z-50 w-72 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-2xl p-3.5 space-y-2.5 text-[var(--text-primary)]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{effectiveRace.name}</p>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        {effectiveRace.date || 'Date not set'} · {effectiveRace.distances.length} distance{effectiveRace.distances.length === 1 ? '' : 's'}
                      </p>
                    </div>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                      isRaceCompleted
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : hasWaveStarted
                          ? 'bg-red-600/15 text-red-700 dark:text-red-300'
                          : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                    }`}>
                      {isRaceCompleted ? 'Completed' : hasWaveStarted ? 'Live' : 'Pre-Race'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 text-center text-xs font-mono tabular-nums">
                    <div className="glass-inset rounded-lg py-1.5">
                      <span className="font-sans text-[10px] text-[var(--text-secondary)] block">Runners</span>
                      <strong>{runnerProfiles.length}</strong>
                    </div>
                    <div className="glass-inset rounded-lg py-1.5">
                      <span className="font-sans text-[10px] text-[var(--text-secondary)] block">Checked In</span>
                      <strong>{checkInCount}</strong>
                    </div>
                    <div className="glass-inset rounded-lg py-1.5">
                      <span className="font-sans text-[10px] text-[var(--text-secondary)] block">Finished</span>
                      <strong>{finishedCount}</strong>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-default)] text-xs">
                    <span className="text-[var(--text-secondary)]">
                      Public Hub: <strong className="text-[var(--text-primary)]">{effectiveRace.liveBroadcastEnabled ? 'Live' : 'Standard'}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowRaceDetailsPopover(false);
                        selectMode('zone-test');
                      }}
                      className="text-xs font-semibold text-sky-700 dark:text-sky-300 hover:underline"
                    >
                      Test Chip Audio
                    </button>
                  </div>
                </div>
              )}
            </div>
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
          <GunStartHeaderIndicator
            race={effectiveRace}
            runners={runnerProfiles}
            variant="header"
            autoArmEnabled={autoArmRfidAtTMinus5}
            canStartWave={can('timing.start')}
            onOpenRaceStart={() => setMode('rollcall')}
            onQuickStartWave={(waveKey) => { void quickStartWaveFromHeader(waveKey); }}
          />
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
          {can('timing.scan') && stationSpoolSummary && stationSpoolSummary.totalCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setAutoLoadSpoolFromStation(true);
                setShowSpoolImportModal(true);
              }}
              className="inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 min-h-11 rounded-xl border border-emerald-400/45 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 tabular-nums transition-colors shrink-0"
              title="Transfer queued Timing Station scans into the system without deleting the spool"
            >
              <Database className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Transfer {stationSpoolSummary.totalCount.toLocaleString()}</span>
            </button>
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
          <button
            type="button"
            onClick={() => setShowDiagnosticsDrawer(true)}
            aria-label="Open timing diagnostics"
            title="Technical Diagnostics & Queue Inspector"
            className="w-11 h-11 shrink-0 rounded-xl border border-white/15 bg-white/10 text-white/90 hover:text-white hover:border-white/35 flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
          >
            <Settings className="w-4 h-4" aria-hidden="true" />
          </button>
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

        <div className="space-y-3">
          <GunStartHeaderIndicator
            race={effectiveRace}
            runners={runnerProfiles}
            variant="card"
            autoArmEnabled={autoArmRfidAtTMinus5}
            canStartWave={can('timing.start')}
            onOpenRaceStart={() => setMode('rollcall')}
            onQuickStartWave={(waveKey) => { void quickStartWaveFromHeader(waveKey); }}
          />
          <div className="grid grid-cols-1 min-[480px]:grid-cols-[1fr_auto] items-center gap-3">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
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
              <button
                type="button"
                onClick={() => setShowDiagnosticsDrawer(true)}
                aria-label="Open timing diagnostics"
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 min-h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Settings className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Diagnostics</span>
              </button>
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
      </div>

      {/* 4-Workspace Lifecycle Navigation + Contextual Sub-Tabs */}
      <div className="glass-panel rounded-2xl px-3 py-2 lg:rounded-none lg:border-x-0 lg:border-t-0 lg:border-b lg:border-[var(--border-default)] lg:bg-[var(--surface-card)] lg:shadow-none lg:px-4 lg:py-2 space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-3">
          <div ref={modeRibbonScrollRef} className="w-full racepulse-horizontal-scroll touch-pan-x md:flex-1 md:min-w-0">
            <div role="tablist" aria-label="Race lifecycle workspaces" className="flex min-w-max items-center gap-1.5 py-0.5">
              {TIMING_WORKSPACES.map(({ id, label, shortLabel }) => {
                const active = activeWorkspace === id;
                const Icon = workspaceIcons[id];
                return (
                  <button
                    key={id}
                    ref={(node) => { modeTabRefs.current[id] = node; }}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={label}
                    title={label}
                    onClick={() => selectWorkspace(id)}
                    className={`flex items-center justify-center md:justify-start gap-2 whitespace-nowrap shrink-0 min-w-11 min-h-11 px-3.5 rounded-xl text-xs font-semibold uppercase tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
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

        {activeWorkspace === 'pre-race' && preRaceSubTabs.length > 0 && (
          <div className="w-full racepulse-horizontal-scroll touch-pan-x border-t border-[var(--border-default)] pt-2">
            <div role="tablist" aria-label="Before race tools" className="flex min-w-max items-center gap-1.5">
              {preRaceSubTabs.map(({ key, label, shortLabel }) => {
                const active = mode === key;
                const Icon = subTabIcons[key];
                return (
                  <button
                    key={key}
                    ref={(node) => { modeTabRefs.current[key] = node; }}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectMode(key)}
                    className={`flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-10 px-3 rounded-lg text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      active
                        ? 'bg-[var(--text-primary)] text-[var(--surface-card)]'
                        : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span className="sm:hidden">{shortLabel}</span>
                    <span className="hidden sm:inline">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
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

      {mode === 'zone-test' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <ZoneAlignmentPanel raceId={race.id} lanConnected={Boolean(lanConnected)} />
        </div>
      )}

      {mode === 'assign' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <ChipAssignmentPanel
            race={race}
            runnerProfiles={runnerProfiles}
            chipReads={chipReads}
            onPersistRunnerEdit={persistFixtureRunnerEdit}
            onRunnerEditSaved={syncCompletedRaceAfterRunnerEdit}
          />
        </div>
      )}

      {mode === 'mobile-checkin' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <MobileCheckInPanel
            raceId={race.id}
            raceName={race.name}
            raceDistances={race.distances}
            runners={runnerProfiles}
            chipReads={chipReads}
            checkInCheckpoint={checkInCheckpoint}
            checkedInCount={checkInCount}
            raceCompleted={isRaceCompleted}
            checkingBib={mobileCheckInBib}
            feedback={feedback}
            gearPenaltiesByBib={gearPenaltiesByBib}
            onCheckIn={checkInFromMobile}
            onUpdateGearPenalty={async (runner, enabled, note) => {
              if (enabled) {
                await applyGearPenalty(runner.bibNumber, runner, note, checkInCheckpoint?.id);
              } else {
                await removeGearPenalty(runner.bibNumber, runner);
              }
            }}
            canUndoCheckIn={authority || can('timing.correct')}
            onUndoCheckIn={undoTimingRead}
          />
        </div>
      )}

      {mode === 'roster' && (
        <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 px-0 py-0 lg:p-4 lg:overflow-hidden">
          <div className="order-2 lg:order-1 flex flex-col lg:min-h-0 lg:flex-1">
            <RunnerRosterPanel
              race={race}
              runnerProfiles={runnerProfiles}
              chipReads={chipReads}
              checkInCheckpoint={checkInCheckpoint}
            />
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
            race={effectiveRace}
            results={results}
            runnerProfiles={runnerProfiles}
            chipReads={chipReads}
            recentlyDequeued={recentlyDequeued}
            busyFinisherBib={busyFinisherBib}
            onDequeueFinisher={dequeueFinisher}
            onDisqualifyFinisher={disqualifyFinisher}
            onReinstateFinisher={reinstateFinisher}
            onSetGearPenalty={async (result, note) => {
              await applyGearPenalty(result.bibNumber, result.runnerProfile, note, finishCheckpoint?.id);
            }}
            onClearGearPenalty={async (result) => {
              await removeGearPenalty(result.bibNumber, result.runnerProfile);
            }}
            onTogglePenaltyAffectsCutoff={togglePenaltyAffectsCutoff}
            onRestoreDequeued={restoreDequeuedFinisher}
            onDismissDequeued={(bibNumber) => setRecentlyDequeued((current) => current.filter((item) => item.bibNumber !== bibNumber))}
            onPersistRunnerEdit={persistFixtureRunnerEdit}
            onRunnerEditSaved={syncCompletedRaceAfterRunnerEdit}
          />
        </div>
      )}

      {mode === 'rollcall' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <StartRollCallPanel
            race={effectiveRace}
            runnerProfiles={runnerProfiles}
            chipReads={chipReads}
            results={results}
            startCheckpointId={startCheckpoint?.id}
            startCheckpointIds={startCheckpointIds}
            checkInCheckpointId={checkInCheckpoint?.id}
            autoArmRfidOnGunStart={autoArmRfidAtTMinus5}
            onToggleAutoArmRfid={handleToggleAutoArmRfid}
            autoArmStatusText={autoArmStatusText}
            onOpenStartScanner={openStartScanner}
            onWaveUpdate={applyLocalWaveOverride}
            onSaveWaveTimingSettings={async (waveKey, settings) => {
              const nextMap: Record<string, WaveTimingSettings> = {
                ...(effectiveRace.waveTimingSettings || {}),
                [waveKey]: settings,
              };
              setLocalWaveTimingSettings((prev) => ({ ...prev, [waveKey]: settings }));
              if (!fixtureRunners) {
                await updateDoc(doc(db, 'races', race.id), { waveTimingSettings: nextMap });
              }
            }}
            onRecoverStartWindow={recoverStartWindow}
            onManualStartCorral={manualStartCorralRunners}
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
                scanSource === 'keyboard' || (scannerArmed && bridgeEndpointReady)
                  ? 'bg-emerald-500/10 border-emerald-700/30 text-emerald-700 dark:text-emerald-400'
                  : 'bg-amber-500/10 border-amber-700/30 text-amber-800 dark:text-amber-300'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full ${scanSource === 'keyboard' || (scannerArmed && bridgeEndpointReady) ? 'bg-emerald-600 dark:bg-emerald-400 animate-pulse' : 'bg-amber-600 dark:bg-amber-400'}`} />
                {scanSource === 'keyboard' ? 'Keyboard Ready' : scannerArmed && bridgeEndpointReady ? 'RFID Ready' : scannerArmed ? 'RFID Connecting' : 'RFID Paused'}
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
                  setScannerArmed(selectedCheckpointType === 'checkin' && !isRaceCompleted);
                  setFeedback(null);
                }}
                className={`min-w-0 min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors flex items-center gap-2 ${
                  scanSource === 'vf787p'
                    ? 'border-sky-700/45 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Radio className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{selectedCheckpointType === 'checkin' ? 'RFID Check-in' : 'VF-787P Bridge'}</span>
              </button>
            </div>

            {scanSource === 'vf787p' && (
              <div className={`rounded-xl border px-3 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 ${
                scannerArmed && bridgeEndpointReady
                  ? 'border-emerald-700/35 bg-emerald-500/10'
                  : 'border-amber-700/35 bg-amber-500/10'
              }`}>
                <p role="status" className={`text-xs font-semibold min-w-0 ${scannerArmed && bridgeEndpointReady ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-800 dark:text-amber-300'}`}>
                  {scannerArmed ? bridgeEndpointReady ? `Ready to scan at ${stationName}` : bridgeConnectionMessage : `RFID paused at ${stationName}`}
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
                  {isRaceCompleted ? 'Closed' : scannerArmed ? 'Pause' : selectedCheckpointType === 'checkin' ? 'Resume Check-in' : `Arm ${stationName}`}
                </button>
              </div>
            )}

            {can('timing.scan') && (
              <button
                type="button"
                onClick={() => {
                  const hasStationQueue = Boolean(
                    stationSpoolSummary && (stationSpoolSummary.totalCount > 0 || stationSpoolSummary.serverWalCount > 0),
                  );
                  setAutoLoadSpoolFromStation(hasStationQueue || lanConnected === true);
                  setShowSpoolImportModal(true);
                }}
                className={`min-h-11 w-full rounded-xl border px-3 py-2 text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                  stationSpoolSummary && stationSpoolSummary.totalCount > 0
                    ? 'border-emerald-700/45 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200'
                    : 'border-[var(--border-strong)] bg-[var(--surface-inset)] hover:border-red-600/50 hover:text-red-700 dark:hover:text-red-400 text-[var(--text-primary)]'
                }`}
              >
                <Database className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {stationSpoolSummary && stationSpoolSummary.totalCount > 0
                    ? `Transfer Queued Scans (${stationSpoolSummary.totalCount.toLocaleString()})`
                    : 'Transfer Queued Scans'}
                </span>
              </button>
            )}

            {(selectedCheckpointType === 'checkin' || selectedCheckpoint?.cutoffMinutes) && (() => {
              const checkInByDistance = selectedCheckpointType === 'checkin'
                ? buildDistanceCheckInSummaries(
                    runnerProfiles,
                    buildCheckInReadMap(chipReads, checkInCheckpoint?.id),
                    race.distances,
                    { includeEmptyConfiguredDistances: true },
                  )
                : [];
              return (
              <div className="glass-inset px-3 py-2 text-xs space-y-2 tabular-nums">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {selectedCheckpointType === 'checkin' && (
                    <span className="font-semibold text-[var(--text-primary)]">{checkInCount} / {runnerProfiles.length} checked in</span>
                  )}
                  {selectedCheckpoint?.cutoffMinutes && (
                    <span className="font-semibold text-amber-800 dark:text-amber-300">Cutoff: {selectedCheckpoint.cutoffMinutes} min from wave gun</span>
                  )}
                </div>
                {checkInByDistance.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {checkInByDistance.map((summary) => (
                      <button
                        key={summary.distance}
                        type="button"
                        onClick={() => setMode('mobile-checkin')}
                        title="Open Check-In Tracker"
                        className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/40 px-2 py-1 text-xs font-mono font-semibold text-[var(--text-primary)] transition-colors"
                      >
                        {summary.distance}: {summary.checkedIn}/{summary.total}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              );
            })()}
          </section>

          {/* Left 64% Desktop / Flow Below Capture Terminal on Mobile: Remaining Counter + Live Reads + Live Results */}
          <section className="order-3 lg:order-none lg:col-start-1 lg:row-start-1 lg:row-span-2 flex flex-col gap-3 lg:min-h-0 lg:flex-1">
            {remainingByCategory.categories.length > 0 && (
              <div
                aria-label="Remaining runners on course by category"
                className="glass-panel px-3 py-2.5 space-y-2 shrink-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Remaining on Course by Category
                  </span>
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                    <span className="font-semibold text-[var(--text-primary)]">
                      {remainingByCategory.totalRemainingOnCourse} remaining
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      &bull; {remainingByCategory.totalFinished}/{remainingByCategory.totalRegistered} fin
                    </span>
                    {(dequeStats.queued > 0 || dequeStats.processing || dequeStats.processedTotal > 0) && (
                      <span
                        className={`px-2 py-0.5 rounded-full border text-xs font-semibold ${
                          dequeStats.queued > 0 || dequeStats.processing
                            ? 'border-sky-700/35 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                            : 'border-emerald-700/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        Deque {dequeStats.queued > 0 ? `${dequeStats.queued} buffered` : `${dequeStats.processedTotal} ok`}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {remainingByCategory.categories.map((cat) => (
                    <div
                      key={cat.key}
                      className={`rounded-xl border px-3 py-1.5 flex items-center gap-2 text-xs tabular-nums ${
                        cat.remainingOnCourse > 0
                          ? 'border-amber-700/35 bg-amber-500/10'
                          : cat.finished > 0 && cat.registered > 0
                            ? 'border-emerald-700/30 bg-emerald-500/10'
                            : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
                      }`}
                    >
                      <span className="font-semibold text-[var(--text-primary)]">{cat.label}</span>
                      <span
                        className={`font-mono font-semibold ${
                          cat.remainingOnCourse > 0
                            ? 'text-amber-800 dark:text-amber-300'
                            : cat.finished > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {cat.remainingOnCourse} left
                      </span>
                      <span className="font-mono text-[var(--text-secondary)]">
                        ({cat.finished}/{cat.registered} fin{cat.flaggedFinished > 0 ? `, ${cat.flaggedFinished} flag` : ''})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {swapSourceRead && (() => {
              const sourceRunner = runnerByBibMap.get(normalizeBib(swapSourceRead.bibNumber));
              const sourceName = runnerTimingName(sourceRunner, swapSourceRead.bibNumber);
              const sourceStation = checkpointLabel(swapSourceRead.checkpointId);
              const pickedTarget = swapCandidates.find((candidate) => candidate.id === swapQuickPickId);
              return (
                <div
                  role="region"
                  aria-label="Active runner time switch"
                  className="glass-panel border border-red-700/40 bg-red-500/5 p-3 flex flex-col gap-2 shrink-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="w-8 h-8 rounded-lg bg-red-700 text-white flex items-center justify-center shrink-0">
                        <ArrowLeftRight className="w-4 h-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          Switching {sourceStation} time from #{swapSourceRead.bibNumber} ({sourceName})
                        </p>
                        <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums truncate">
                          Selected time: {formatClockTime(swapSourceRead.timestamp)} · Click Swap here on another {sourceStation} runner
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={swappingTimes}
                      onClick={() => {
                        setSwapSourceRead(null);
                        setSwapQuickPickId('');
                      }}
                      className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" /> Cancel
                    </button>
                  </div>
                  {swapCandidates.length > 0 ? (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <select
                        aria-label={`Choose ${sourceStation} runner to switch time with`}
                        value={swapQuickPickId}
                        disabled={swappingTimes}
                        onChange={(e) => setSwapQuickPickId(e.target.value)}
                        className="min-h-11 flex-1 min-w-0 glass-inset px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                      >
                        <option value="">Or pick any {sourceStation} runner to swap with...</option>
                        {swapCandidates.map((candidate) => {
                          const candidateRunner = runnerByBibMap.get(normalizeBib(candidate.bibNumber));
                          const candidateName = runnerTimingName(candidateRunner, candidate.bibNumber);
                          return (
                            <option key={candidate.id} value={candidate.id}>
                              #{candidate.bibNumber} · {candidateName} ({formatClockTime(candidate.timestamp)})
                            </option>
                          );
                        })}
                      </select>
                      <button
                        type="button"
                        disabled={!pickedTarget || swappingTimes}
                        onClick={() => {
                          if (pickedTarget) void executeTimeSwap(swapSourceRead, pickedTarget);
                        }}
                        className="min-h-11 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold uppercase tracking-wider disabled:opacity-50 shrink-0"
                      >
                        {swappingTimes ? 'Switching...' : 'Swap Selected'}
                      </button>
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--text-secondary)]">
                      No other {sourceStation} runner has a scan yet to swap with.
                    </p>
                  )}
                </div>
              );
            })()}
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
                  {recentReads.map((r) => {
                    const matchedRunner = runnerByBibMap.get(normalizeScanValue(r.bibNumber));
                    const runnerName = matchedRunner ? (isUnnamedFreeSlot(matchedRunner) ? 'Free Slot' : matchedRunner.fullName) : '';
                    const stationLabel = checkpointLabel(r.checkpointId);
                    const isSwapSource = swapSourceRead?.id === r.id;
                    const isSwapTarget = Boolean(
                      swapSourceRead &&
                      !isSwapSource &&
                      swapSourceRead.checkpointId === r.checkpointId &&
                      normalizeBib(swapSourceRead.bibNumber) !== normalizeBib(r.bibNumber),
                    );
                    const isSwapIncompatible = Boolean(swapSourceRead && !isSwapSource && !isSwapTarget);
                    return (
                      <div
                        key={r.id}
                        className={`flex flex-col 2xl:flex-row 2xl:items-center justify-between gap-2 glass-inset px-3 py-2 text-xs ${
                          isSwapSource ? 'border border-red-700 bg-red-500/10' : isSwapTarget ? 'border border-emerald-700/45' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono font-semibold text-[var(--text-primary)] shrink-0">#{r.bibNumber}</span>
                            {r.source === 'rfid-bridge' && <Cpu className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-label="RFID scan" />}
                            {matchedRunner ? (
                              <FreeSlotName runner={matchedRunner} fallbackBib={r.bibNumber} nameClassName="font-semibold text-[var(--text-primary)] truncate" />
                            ) : (
                              <span className="text-[var(--text-secondary)] truncate">{stationLabel}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 min-w-0">
                            {runnerName && (
                              <span className="text-[var(--text-secondary)] truncate">{stationLabel}</span>
                            )}
                            <span className="font-mono text-[var(--text-secondary)] tabular-nums truncate">{formatClockTime(r.timestamp)}</span>
                          </div>
                        </div>
                        {(canSwitchReadTimes || authority || can('timing.correct')) && (
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {canSwitchReadTimes && (
                              <button
                                type="button"
                                disabled={isRaceCompleted || swappingTimes || isSwapIncompatible}
                                aria-pressed={isSwapSource}
                                onClick={() => {
                                  if (isSwapTarget && swapSourceRead) {
                                    void executeTimeSwap(swapSourceRead, r);
                                  } else {
                                    startSwitchRead(r);
                                  }
                                }}
                                title={
                                  isRaceCompleted
                                    ? 'Reopen timing to switch times'
                                    : isSwapSource
                                      ? `Cancel switching Bib #${r.bibNumber}`
                                      : isSwapTarget && swapSourceRead
                                        ? `Swap ${stationLabel} time between Bib #${swapSourceRead.bibNumber} and Bib #${r.bibNumber}`
                                        : isSwapIncompatible
                                          ? 'Select a runner from the same checkpoint'
                                          : `Switch ${stationLabel} time for Bib #${r.bibNumber} with another runner`
                                }
                                aria-label={
                                  isSwapTarget && swapSourceRead
                                    ? `Swap ${stationLabel} time for Bib #${r.bibNumber} with Bib #${swapSourceRead.bibNumber}`
                                    : isSwapSource
                                      ? `Cancel time switch for Bib #${r.bibNumber}`
                                      : `Switch ${stationLabel} time for Bib #${r.bibNumber}`
                                }
                                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold uppercase tracking-wider transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-45 flex items-center gap-1 ${
                                  isSwapSource
                                    ? 'border-red-700 bg-red-700 text-white hover:bg-red-600'
                                    : isSwapTarget
                                      ? 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-600'
                                      : 'border-[var(--border-default)] text-[var(--text-primary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400'
                                }`}
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{isSwapSource ? 'Selected' : isSwapTarget ? 'Swap here' : 'Switch'}</span>
                              </button>
                            )}
                            {(authority || can('timing.correct')) && (
                              <button
                                type="button"
                                onClick={() => { void undoTimingRead(r); }}
                                className="min-h-11 rounded-xl border border-amber-700/35 bg-amber-500/10 px-3 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 transition hover:bg-amber-500 hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 flex items-center gap-1"
                                title={`Undo ${stationLabel} timing read for Bib #${r.bibNumber}`}
                              >
                                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> Undo
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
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
                  {visibleLiveResults.map((r) => {
                    const splitIds = new Set(r.splits.map((split) => split.checkpointId));
                    const missingCheckpoints = orderedCheckpoints
                      .filter((checkpoint) => !splitIds.has(checkpoint.id))
                      .map((checkpoint) => checkpointLabel(checkpoint.id));
                    const anomalies = !r.disqualified ? finisherAnomalyLabels(r) : [];
                    const busy = busyFinisherBib === r.bibNumber;
                    const finishRead =
                      !r.disqualified && r.finishTime && finishCheckpoint
                        ? resolveFinishReadForResult(r, chipReads, finishCheckpoint.id)
                        : undefined;
                    const isResultSwapSource = Boolean(finishRead && swapSourceRead?.id === finishRead.id);
                    const isResultSwapTarget = Boolean(
                      finishRead &&
                      swapSourceRead &&
                      !isResultSwapSource &&
                      swapSourceRead.checkpointId === finishRead.checkpointId &&
                      normalizeBib(swapSourceRead.bibNumber) !== normalizeBib(finishRead.bibNumber),
                    );
                    const isResultSwapIncompatible = Boolean(finishRead && swapSourceRead && !isResultSwapSource && !isResultSwapTarget);
                    return (
                      <div
                        key={r.bibNumber}
                        className={`flex flex-col 2xl:flex-row 2xl:items-center justify-between glass-inset px-3 py-2 text-xs gap-2 ${
                          isResultSwapSource ? 'border border-red-700 bg-red-500/10' : isResultSwapTarget ? 'border border-emerald-700/45' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-baseline gap-2 min-w-0">
                            <span className={`font-mono font-semibold shrink-0 tabular-nums ${r.disqualified || r.cutoffExceeded ? 'text-rose-700 dark:text-rose-400' : 'text-red-700 dark:text-red-400'}`}>
                              {r.disqualified ? 'DQ' : r.cutoffExceeded ? 'CUT-OFF' : r.rank ? `#${r.rank}` : '--'}
                            </span>
                            <FreeSlotName
                              runner={r.runnerProfile}
                              fallbackBib={r.bibNumber}
                              nameClassName={`font-semibold truncate ${r.disqualified ? 'line-through text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'}`}
                            />
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                            <span className="text-[var(--text-secondary)] font-mono">#{r.bibNumber}</span>
                            <span className={`font-mono font-semibold tabular-nums ${r.disqualified ? 'line-through text-[var(--text-secondary)]' : r.finishTime ? 'text-[var(--text-primary)]' : 'text-amber-800 dark:text-amber-300'}`}>
                              {r.finishTime ? formatRaceTime(r.finishTime) : (missingCheckpoints.length ? `Miss: ${missingCheckpoints.join(', ')}` : 'Review')}
                            </span>
                            <GearPenaltyBadge
                              penaltySeconds={r.penaltySeconds}
                              penaltyLabel={r.penaltyLabel}
                              missingGearNote={r.missingGearNote}
                            />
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
                        {(canSwitchReadTimes || canManageFinishers) && (
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {canSwitchReadTimes && finishRead && (
                              <button
                                type="button"
                                disabled={isRaceCompleted || swappingTimes || busy || isResultSwapIncompatible}
                                aria-pressed={isResultSwapSource}
                                onClick={() => {
                                  if (isResultSwapTarget && swapSourceRead) {
                                    void executeTimeSwap(swapSourceRead, finishRead);
                                  } else {
                                    startSwitchRead(finishRead);
                                  }
                                }}
                                title={
                                  isRaceCompleted
                                    ? 'Reopen timing to switch times'
                                    : isResultSwapSource
                                      ? `Cancel switching Bib #${r.bibNumber}`
                                      : isResultSwapTarget && swapSourceRead
                                        ? `Swap Finish time between Bib #${swapSourceRead.bibNumber} and Bib #${r.bibNumber}`
                                        : isResultSwapIncompatible
                                          ? 'Select a Finish read to swap Finish times'
                                          : `Switch Finish time for Bib #${r.bibNumber} with another runner`
                                }
                                aria-label={
                                  isResultSwapTarget && swapSourceRead
                                    ? `Swap Finish time for Bib #${r.bibNumber} with Bib #${swapSourceRead.bibNumber}`
                                    : isResultSwapSource
                                      ? `Cancel Finish time switch for Bib #${r.bibNumber}`
                                      : `Switch Finish time for Bib #${r.bibNumber}`
                                }
                                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold uppercase tracking-wider transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-45 flex items-center gap-1 ${
                                  isResultSwapSource
                                    ? 'border-red-700 bg-red-700 text-white hover:bg-red-600'
                                    : isResultSwapTarget
                                      ? 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-600'
                                      : 'border-[var(--border-default)] text-[var(--text-primary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400'
                                }`}
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{isResultSwapSource ? 'Selected' : isResultSwapTarget ? 'Swap here' : 'Switch'}</span>
                              </button>
                            )}
                            {canManageFinishers && r.disqualified && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => { void reinstateFinisher(r); }}
                                className="min-h-11 rounded-xl border border-emerald-700/35 bg-emerald-500/10 px-3 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 transition hover:bg-emerald-700 hover:text-white disabled:opacity-50"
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
                                className="min-h-11 rounded-xl border border-amber-700/35 bg-amber-500/10 px-3 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 transition hover:bg-amber-500 hover:text-black disabled:opacity-50"
                                title={`Dequeue finish scan for Bib #${r.bibNumber}`}
                              >
                                Dequeue
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {results.length > liveResultsLimit && (
                    <button
                      type="button"
                      onClick={() => setLiveResultsLimit((prev) => prev + 60)}
                      className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      Show 60 more ({results.length - liveResultsLimit} remaining)
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Bottom-Right Desktop / Flow Below Station on Mobile: Scan Terminal + Lookup */}
          <section className="order-2 lg:order-none lg:col-start-2 lg:row-start-2 flex flex-col gap-3 lg:min-h-0 lg:overflow-y-auto">
            {pendingScanCount > 0 && (
              <div className="px-4 py-3 rounded-xl border border-amber-700/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-start gap-2 min-w-0">
                  <WifiOff className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span><strong>{pendingScanCount} scan{pendingScanCount === 1 ? '' : 's'} saved locally.</strong> Draining to database automatically.</span>
                </div>
                <button
                  type="button"
                  onClick={() => { void retryScanSync(); }}
                  className="min-h-9 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shrink-0 transition-colors"
                >
                  Sync now
                </button>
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
                    disabled={scanSource !== 'keyboard'}
                    className="min-h-12 w-full glass-inset px-4 py-3 text-sm sm:text-base font-semibold font-mono tracking-normal sm:tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60 disabled:opacity-50"
                  />
                  {bibSuggestions.length > 0 && (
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

                {can('timing.scan') && (
                  <MandatoryGearPenaltyControl
                    idPrefix="checkpoint-capture"
                    compact
                    checked={flagNextScanGear}
                    note={nextScanGearNote}
                    onCheckedChange={setFlagNextScanGear}
                    onNoteChange={setNextScanGearNote}
                    disabled={isRaceCompleted}
                  />
                )}

                <div className="grid grid-cols-1 min-[340px]:grid-cols-[minmax(0,1fr)_auto] gap-2">
                  <button
                    type="submit"
                    disabled={scanSource !== 'keyboard'}
                    className="min-h-11 text-xs font-semibold uppercase tracking-wider px-3 sm:px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    {dequeStats.processing ? <RefreshCw className="w-4 h-4 animate-spin shrink-0" /> : <Clock className="w-4 h-4 shrink-0" />} <span className="truncate">{actionLabel}</span>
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
                      const alreadyCheckedIn = chipReads.some((read) => normalizeScanValue(read.bibNumber) === normalizeScanValue(runner.bibNumber) && read.checkpointId === checkInCheckpoint?.id);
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

      {showSpoolImportModal && (
        <SpoolImportModal
          race={effectiveRace}
          checkpoints={orderedCheckpoints}
          initialCheckpointId={selectedCheckpointId}
          runners={runnerProfiles}
          existingChipReads={chipReads}
          recordedBy={uid}
          isRaceCompleted={isRaceCompleted}
          canReopenTiming={can('timing.reopen')}
          lanConnected={lanConnected}
          stationSpoolSummary={stationSpoolSummary}
          autoLoadFromStation={autoLoadSpoolFromStation}
          pendingScanIds={pendingScanIds}
          queueError={queueError}
          onReopenTiming={reopenTiming}
          onCommitSpoolImport={handleCommitSpoolImport}
          onRetryDatabaseSync={retryScanSync}
          onClose={() => {
            setShowSpoolImportModal(false);
            setAutoLoadSpoolFromStation(false);
          }}
        />
      )}

      <TechnicalDiagnosticsDrawer
        open={showDiagnosticsDrawer}
        onClose={() => setShowDiagnosticsDrawer(false)}
        raceId={race.id}
        raceName={effectiveRace.name}
        lanConnected={Boolean(lanConnected)}
        bridgeEndpointReady={bridgeEndpointReady}
        bridgeConnectionMessage={bridgeConnectionMessage}
        pendingScanCount={pendingScanCount}
        queueError={queueError}
        dequeStats={dequeStats}
        stationSpoolSummary={stationSpoolSummary}
        livePayloadBytes={livePayloadBytes}
        canScan={can('timing.scan')}
        onOpenSpoolImport={() => {
          const hasStationQueue = Boolean(
            stationSpoolSummary && (stationSpoolSummary.totalCount > 0 || stationSpoolSummary.serverWalCount > 0),
          );
          setAutoLoadSpoolFromStation(hasStationQueue || lanConnected === true);
          setShowSpoolImportModal(true);
        }}
        onOpenZoneTest={() => selectMode('zone-test')}
      />
    </div>
  );
}
