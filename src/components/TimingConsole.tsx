import { formatClockTime, formatRaceTime } from '../lib/preciseTime';
import './timing-console.css';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import { useAndroidBackHandler } from '../lib/capacitorAndroid';
import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { doc, setDoc, updateDoc, deleteDoc, writeBatch, deleteField, collection, getDocs, query, where, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { isTestRace } from '../lib/raceModes';
import {
  getSharedRaceChipReadsSnapshot,
  getSharedRaceRunnersSnapshot,
  subscribeSharedRaceChipReads,
  subscribeSharedRaceRunners,
} from '../lib/raceDataStore';
import { useDualSync } from '../lib/dualSync';
import { useAccess, useScopedRacesState, authenticatedFetch } from '../lib/access';
import { checkpointAppliesToDistance, checkpointType, computeResults, DEFAULT_PRE_GUN_START_GRACE_MS, getCheckpointByType, getCheckpointsByType, getWaveStartTime } from '../lib/timing';
import { computeRemainingRunnersByCategory } from '../lib/courseTracking';
import {
  buildCheckInReadMap,
  buildDistanceCheckInSummaries,
  isRunnerKitClaimed,
  readCheckInKitMode,
  shouldClaimKitWithCheckIn,
  writeCheckInKitMode,
  type CheckInKitMode,
} from '../lib/mobileCheckIn';
import { formatDistanceScheduleSummary } from '../lib/distanceSchedule';
import { deriveEffectiveGunStartTime, formatCountdownClock } from '../lib/gunStartClock';
import {
  DEFAULT_RFID_AUTO_ARM_LEAD_MS,
  evaluateWaveAutoArmLifecycle,
  makeAutoArmTriggerKey,
  makeFinishAutoArmTriggerKey,
  resolveSharedChuteCheckpoint,
} from '../lib/rfidAutoArm';
import {
  SEQUENCE_ANOMALY_META,
  formatSequenceAnomalyLabel,
  mapSequenceFlagsToAnomalyCodes,
} from '../lib/scanSequenceValidator';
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
  DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
  MANDATORY_GEAR_CHECKPOINT_ID,
  MANDATORY_GEAR_CLEAR_CHECKPOINT_ID,
  MANDATORY_GEAR_PENALTY_LABEL,
  MANDATORY_GEAR_PENALTY_SECONDS,
  formatPenaltyDuration,
  normalizePenaltyMinutes,
  penaltyMinutesToSeconds,
  penaltySecondsToMinutes,
  sanitizeMissingGearNote,
} from '../lib/penalties';
import { useOfflineScanQueue } from '../lib/offlineScanQueue';
import { buildChipReadId } from '../lib/chipReadId';
import { buildCorralGunStartReads } from '../lib/corralGunStart';
import { computeBackoffMs, parseRetryAfterSeconds } from '../lib/resilientFetch';
import { consumeAuthenticatedRfidStream } from '../lib/rfidStream';
import { Checkpoint, Race, ChipRead, MandatoryGearPenalty, RunnerProfile, RunnerResult, VirtualProofSubmission, WaveTimingSettings } from '../types';
import { buildVirtualRaceResults, isVirtualRace } from '../lib/virtualRace';
import VirtualProofsReviewPanel from './virtual/VirtualProofsReviewPanel';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerDivisionLabel, runnerEntryCategory, runnerWaveLabel } from '../lib/raceEntry';
import { AlertTriangle, ArrowLeft, ArrowLeftRight, BookOpen, CheckCircle2, ChevronDown, Clock, Cpu, Database, Flag, FlaskConical, Headphones, Keyboard, ListChecks, Navigation, QrCode, Radio, RefreshCw, ScanLine, Settings, Smartphone, Trophy, Undo2, Users2, Wifi, WifiOff, X } from 'lucide-react';
import type { StationSpoolSummary } from './timing/SpoolImportModal';
import type { SyntheticScenarioKind } from './timing/SandboxControlBar';
import {
  TIMING_WORKSPACES,
  buildBridgeSummaryPayload,
  getSubTabsForWorkspace,
  getWorkspaceForMode,
  type TimingConsoleMode,
  type TimingWorkspaceId,
} from '../lib/timingWorkspaces';
import RaceList from './RaceList';
import type { UnmatchedRfidEntry } from './timing/UnmatchedChipsPanel';
import {
  buildPublicLeaders,
  buildPublicLiveResultsSnapshot,
  buildPublicOfficialResults,
} from '../lib/liveResultsPayload';
import { applyRunnerEditToProfile, type RunnerEditPersistPayload } from '../lib/runnerEdit';
import { useFeedback } from './ui/FeedbackProvider';
import { ViewLoadingSkeleton } from './ui/MotionPrimitives';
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
import type { CheckInGearOptions } from './timing/MobileCheckInPanel';
import { MandatoryGearPenaltyControl } from './timing/MandatoryGearPenaltyControl';
import GearPenaltyBadge from './ui/GearPenaltyBadge';
import { FreeSlotName } from './ui/FreeSlotName';
import { GunStartHeaderIndicator } from './timing/GunStartHeaderIndicator';

const loadQrScannerModal = () => import('./QrScannerModal');
const loadSpoolImportModal = () => import('./timing/SpoolImportModal');
const loadZoneAlignmentPanel = () => import('./timing/ZoneAlignmentPanel').then((m) => ({ default: m.ZoneAlignmentPanel }));
const loadTechnicalDiagnosticsDrawer = () => import('./timing/TechnicalDiagnosticsDrawer').then((m) => ({ default: m.TechnicalDiagnosticsDrawer }));
const loadTimingGuideModal = () => import('./timing/TimingGuideModal').then((m) => ({ default: m.TimingGuideModal }));
const loadExceptionsInboxPanel = () => import('./timing/ExceptionsInboxPanel').then((m) => ({ default: m.ExceptionsInboxPanel }));
const loadSandboxControlBar = () => import('./timing/SandboxControlBar').then((m) => ({ default: m.SandboxControlBar }));
const loadTestRaceSimulationBar = () => import('./timing/TestRaceSimulationBar').then((m) => ({ default: m.TestRaceSimulationBar }));
const loadUnmatchedChipsPanel = () => import('./timing/UnmatchedChipsPanel');
const loadEntrySequencePanel = () => import('./EntrySequencePanel');
const loadMobileCheckInPanel = () => import('./timing/MobileCheckInPanel').then((m) => ({ default: m.MobileCheckInPanel }));
const loadChipAssignmentPanel = () => import('./timing/ChipAssignmentPanel').then((m) => ({ default: m.ChipAssignmentPanel }));
const loadStartRollCallPanel = () => import('./timing/StartRollCallPanel').then((m) => ({ default: m.StartRollCallPanel }));
const loadPaymentListPanel = () => import('./timing/PaymentListPanel').then((m) => ({ default: m.PaymentListPanel }));
const loadRunnerRosterPanel = () => import('./timing/RunnerRosterPanel').then((m) => ({ default: m.RunnerRosterPanel }));
const loadRaceRankingsPanel = () => import('./timing/RaceRankingsPanel').then((m) => ({ default: m.RaceRankingsPanel }));

const QrScannerModal = lazy(loadQrScannerModal);
const SpoolImportModal = lazy(loadSpoolImportModal);
const ZoneAlignmentPanel = lazy(loadZoneAlignmentPanel);
const TechnicalDiagnosticsDrawer = lazy(loadTechnicalDiagnosticsDrawer);
const TimingGuideModal = lazy(loadTimingGuideModal);
const ExceptionsInboxPanel = lazy(loadExceptionsInboxPanel);
const SandboxControlBar = lazy(loadSandboxControlBar);
const TestRaceSimulationBar = lazy(loadTestRaceSimulationBar);
const UnmatchedChipsPanel = lazy(loadUnmatchedChipsPanel);
const EntrySequencePanel = lazy(loadEntrySequencePanel);
const MobileCheckInPanel = lazy(loadMobileCheckInPanel);
const ChipAssignmentPanel = lazy(loadChipAssignmentPanel);
const StartRollCallPanel = lazy(loadStartRollCallPanel);
const PaymentListPanel = lazy(loadPaymentListPanel);
const RunnerRosterPanel = lazy(loadRunnerRosterPanel);
const RaceRankingsPanel = lazy(loadRaceRankingsPanel);

function preloadWorkspaceChunk(workspace: TimingWorkspaceId, preRaceMode: TimingConsoleMode) {
  if (workspace === 'start-line') {
    void loadStartRollCallPanel();
    return;
  }
  if (workspace === 'results') {
    void loadRaceRankingsPanel();
    return;
  }
  if (workspace === 'pre-race') {
    preloadSubTabChunk(preRaceMode);
  }
}

function preloadSubTabChunk(subMode: TimingConsoleMode) {
  switch (subMode) {
    case 'roster':
      void loadRunnerRosterPanel();
      void loadEntrySequencePanel();
      break;
    case 'assign':
      void loadChipAssignmentPanel();
      break;
    case 'mobile-checkin':
      void loadMobileCheckInPanel();
      break;
    case 'payments':
      void loadPaymentListPanel();
      break;
    case 'zone-test':
      void loadZoneAlignmentPanel();
      break;
    case 'rollcall':
      void loadStartRollCallPanel();
      break;
    case 'rankings':
      void loadRaceRankingsPanel();
      break;
    default:
      break;
  }
}

export interface TimingLaunchRequest {
  raceId: string;
  mode?: 'record' | 'roster' | 'rollcall';
  waveSettingsKey?: string;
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
  const { races, loading: racesLoading } = useScopedRacesState();
  const [activeRaceId, setActiveRaceId] = useState<string>(() => launchRequest?.raceId || localStorage.getItem('racepulse_active_race') || '');
  const activeRaceIdRef = useRef(activeRaceId);
  activeRaceIdRef.current = activeRaceId;
  useAndroidBackHandler(Boolean(activeRaceId), () => setActiveRaceId(''));
  const [pendingMode, setPendingMode] = useState<TimingConsoleMode | undefined>(() => launchRequest?.mode);
  const [pendingModeNonce, setPendingModeNonce] = useState<number>(() => launchRequest?.nonce ?? 0);
  const [pendingWaveSettingsKey, setPendingWaveSettingsKey] = useState<string | null>(() => launchRequest?.waveSettingsKey || null);
  const [pendingWaveSettingsNonce, setPendingWaveSettingsNonce] = useState<number>(() => (launchRequest?.waveSettingsKey ? launchRequest.nonce : 0));

  useEffect(() => {
    if (!launchRequest?.raceId) return;
    localStorage.setItem('racepulse_active_race', launchRequest.raceId);
    setActiveRaceId(launchRequest.raceId);
    if (launchRequest.mode) {
      setPendingMode(launchRequest.mode);
      setPendingModeNonce(launchRequest.nonce);
    }
    if (launchRequest.waveSettingsKey) {
      setPendingWaveSettingsKey(launchRequest.waveSettingsKey);
      setPendingWaveSettingsNonce(launchRequest.nonce);
    }
  }, [launchRequest?.nonce, launchRequest?.raceId, launchRequest?.mode, launchRequest?.waveSettingsKey]);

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

  if (!activeRace && activeRaceId && racesLoading) {
    return <ViewLoadingSkeleton label="Loading race timing" compact />;
  }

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
      initialWaveSettingsKey={pendingWaveSettingsKey}
      initialWaveSettingsNonce={pendingWaveSettingsNonce}
      onInitialWaveSettingsHandled={() => setPendingWaveSettingsKey(null)}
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
  initialWaveSettingsKey?: string | null;
  initialWaveSettingsNonce?: number;
  onInitialWaveSettingsHandled?: () => void;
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
  initialWaveSettingsKey,
  initialWaveSettingsNonce = 0,
  onInitialWaveSettingsHandled,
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
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [showRaceDetailsPopover, setShowRaceDetailsPopover] = useState(false);
  const raceDetailsPopoverRef = useRef<HTMLDivElement>(null);
  const [mobileHeaderExpanded, setMobileHeaderExpanded] = useState(false);
  const [livePayloadBytes, setLivePayloadBytes] = useState(0);
  const [liveFeedTab, setLiveFeedTab] = useState<'live' | 'exceptions'>('live');
  const [mobileRecordPane, setMobileRecordPane] = useState<'reads' | 'results' | 'exceptions'>('reads');
  const [remainingExpanded, setRemainingExpanded] = useState(false);
  const modeRibbonScrollRef = useRef<HTMLDivElement>(null);
  const modeTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (!showRaceDetailsPopover) return;
    const onPointerDown = (event: MouseEvent) => {
      if (raceDetailsPopoverRef.current && !raceDetailsPopoverRef.current.contains(event.target as Node)) {
        setShowRaceDetailsPopover(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowRaceDetailsPopover(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showRaceDetailsPopover]);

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
  const [checkpointMandatoryOverrides, setCheckpointMandatoryOverrides] = useState<Record<string, boolean>>({});
  const orderedCheckpoints = useMemo(
    () =>
      [...race.checkpoints]
        .sort((a, b) => a.order - b.order)
        .map((cp) =>
          cp.id in checkpointMandatoryOverrides
            ? { ...cp, mandatory: checkpointMandatoryOverrides[cp.id] }
            : cp,
        ),
    [race.checkpoints, checkpointMandatoryOverrides],
  );
  const [selectedCheckpointId, setSelectedCheckpointId] = useState(orderedCheckpoints[0]?.id || '');

  const handleToggleCheckpointMandatory = async (checkpoint: Checkpoint) => {
    if (isRaceCompleted) return;
    const nextMandatory = checkpoint.mandatory === false;
    setCheckpointMandatoryOverrides((prev) => ({ ...prev, [checkpoint.id]: nextMandatory }));
    const nextCheckpoints = orderedCheckpoints.map((cp) =>
      cp.id === checkpoint.id ? { ...cp, mandatory: nextMandatory } : cp,
    );
    if (!fixtureChipReads && !testMode) {
      try {
        await updateDoc(doc(db, 'races', race.id), { checkpoints: nextCheckpoints });
      } catch (err) {
        setCheckpointMandatoryOverrides((prev) => {
          const copy = { ...prev };
          delete copy[checkpoint.id];
          return copy;
        });
        notify({
          tone: 'error',
          title: 'Could not update checkpoint rule',
          message: err instanceof Error ? err.message : 'Check your race permissions and try again.',
        });
        return;
      }
    }
    notify({
      tone: 'info',
      title: `${checkpoint.label}: ${nextMandatory ? 'Mandatory' : 'Optional'}`,
      message: nextMandatory
        ? 'Finishers missing this checkpoint will be flagged for review.'
        : 'Missing this checkpoint will not flag finishers.',
    });
  };
  const [bibInput, setBibInput] = useState('');
  const [recording, setRecording] = useState(false);
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [showScanModal, setShowScanModal] = useState(false);
  const [scanSource, setScanSource] = useState<'keyboard' | 'vf787p'>('keyboard');
  const [runnerSearch, setRunnerSearch] = useState('');
  const [mobileCheckInBib, setMobileCheckInBib] = useState<string | null>(null);
  const [claimingKitBib, setClaimingKitBib] = useState<string | null>(null);
  const [checkInKitMode, setCheckInKitMode] = useState<CheckInKitMode>(() => readCheckInKitMode(race.id));
  const [sandboxKitOverrides, setSandboxKitOverrides] = useState<Record<string, string | null>>({});
  const [testRaceSimBusy, setTestRaceSimBusy] = useState(false);
  const [localLiveBroadcastOverride, setLocalLiveBroadcastOverride] = useState<boolean | undefined>(undefined);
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
  const sandboxAutoArmedStartKeysRef = useRef<Set<string>>(new Set());
  const sandboxAutoArmedFinishKeysRef = useRef<Set<string>>(new Set());
  const [localWaveTimingSettings, setLocalWaveTimingSettings] = useState<Record<string, WaveTimingSettings>>({});
  const [testMode, setTestMode] = useState(false);
  const [sandboxSessionId, setSandboxSessionId] = useState(() => `sbx_${Date.now().toString(36)}`);
  const [sandboxChipReads, setSandboxChipReads] = useState<ChipRead[]>([]);
  const [sandboxWaveStartTimes, setSandboxWaveStartTimes] = useState<Record<string, string>>({});
  const [sandboxWaveTimingSettings, setSandboxWaveTimingSettings] = useState<Record<string, WaveTimingSettings>>({});
  const [sandboxDisqualifiedBibs, setSandboxDisqualifiedBibs] = useState<Record<string, string>>({});
  const [sandboxSpeedMultiplier, setSandboxSpeedMultiplier] = useState<1 | 10 | 60>(1);
  const [sandboxClockOffsetMs, setSandboxClockOffsetMs] = useState(0);
  const sandboxAnchorRealMsRef = useRef(Date.now());
  const [sandboxVirtualMs, setSandboxVirtualMs] = useState(() => Date.now());
  const [sharedChuteAutoRoute, setSharedChuteAutoRoute] = useState(true);
  const [requestedWaveSettingsKey, setRequestedWaveSettingsKey] = useState<string | null>(() => initialWaveSettingsKey || null);

  useEffect(() => {
    if (initialWaveSettingsKey && initialWaveSettingsNonce > 0) {
      setRequestedWaveSettingsKey(initialWaveSettingsKey);
    }
  }, [initialWaveSettingsKey, initialWaveSettingsNonce]);

  useEffect(() => {
    if (!testMode) return;
    sandboxAnchorRealMsRef.current = Date.now();
    const timer = window.setInterval(() => {
      const nowReal = Date.now();
      const delta = Math.max(0, nowReal - sandboxAnchorRealMsRef.current);
      sandboxAnchorRealMsRef.current = nowReal;
      setSandboxVirtualMs((prev) => prev + delta * sandboxSpeedMultiplier);
    }, 250);
    return () => window.clearInterval(timer);
  }, [testMode, sandboxSpeedMultiplier]);

  const effectiveNowMs = testMode ? sandboxVirtualMs + sandboxClockOffsetMs : Date.now();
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
  const [nextScanGearPenaltyMinutes, setNextScanGearPenaltyMinutes] = useState(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
  const [nextScanGearNote, setNextScanGearNote] = useState('');
  const flagNextScanGearRef = useRef(false);
  const nextScanGearPenaltyMinutesRef = useRef(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
  const nextScanGearNoteRef = useRef('');
  flagNextScanGearRef.current = flagNextScanGear;
  nextScanGearPenaltyMinutesRef.current = nextScanGearPenaltyMinutes;
  nextScanGearNoteRef.current = nextScanGearNote;

  useEffect(() => {
    setLiveResultsLimit(60);
    setFixtureAddedReads([]);
    setLocalGearPenalties({});
    setLocalPenaltyAffectsCutoff(undefined);
    setFlagNextScanGear(false);
    setNextScanGearPenaltyMinutes(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
    setNextScanGearNote('');
    setCheckInKitMode(readCheckInKitMode(race.id));
    setSandboxKitOverrides({});
    setLocalLiveBroadcastOverride(undefined);
    setTestRaceSimBusy(false);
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
    if (testMode) {
      setSandboxWaveStartTimes((prev) => {
        const next = { ...prev };
        if (action === 'start' && startedAt) next[distance] = startedAt;
        else delete next[distance];
        return next;
      });
      void authenticatedFetch(`/api/test-runs/${encodeURIComponent(sandboxSessionId)}/waves`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raceId: race.id,
          distance,
          action,
          ...(startedAt ? { startedAt } : {}),
        }),
      }).catch(() => undefined);
      return;
    }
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
        const [waveRes, settingsRes] = await Promise.all([
          authenticatedFetch(`/api/wave-starts?raceId=${encodeURIComponent(race.id)}`, { cache: 'no-store' }).catch(() => null),
          authenticatedFetch(`/api/wave-timing-settings?raceId=${encodeURIComponent(race.id)}`, { cache: 'no-store' }).catch(() => null),
        ]);
        if (active && waveRes?.ok) {
          const payload = await waveRes.json().catch(() => null) as { waveStartTimes?: Record<string, string>; gunStartTime?: string } | null;
          if (payload?.waveStartTimes) {
            setWaveOverrides((prev) => ({
              waveStartTimes: { ...payload.waveStartTimes, ...prev.waveStartTimes },
              clearedDistances: prev.clearedDistances,
              ...(payload.gunStartTime && !prev.gunStartTime ? { gunStartTime: payload.gunStartTime } : prev.gunStartTime ? { gunStartTime: prev.gunStartTime } : {}),
            }));
          }
        }
        if (active && settingsRes?.ok) {
          const settingsPayload = await settingsRes.json().catch(() => null) as { waveTimingSettings?: Record<string, WaveTimingSettings> } | null;
          if (settingsPayload?.waveTimingSettings) {
            setLocalWaveTimingSettings((prev) => ({ ...settingsPayload.waveTimingSettings, ...prev }));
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
    const mergedWaveTimingSettings: Record<string, WaveTimingSettings> = testMode
      ? { ...(race.waveTimingSettings || {}), ...localWaveTimingSettings, ...sandboxWaveTimingSettings }
      : { ...(race.waveTimingSettings || {}), ...localWaveTimingSettings };
    const effectiveWaveStarts = testMode
      ? { ...mergedWaves, ...sandboxWaveStartTimes }
      : mergedWaves;
    const effectiveGun = testMode
      ? deriveEffectiveGunStartTime(effectiveWaveStarts, nextGun)
      : nextGun;
    const effectiveDqs = testMode
      ? { ...(race.disqualifiedBibs || {}), ...sandboxDisqualifiedBibs }
      : race.disqualifiedBibs;
    return {
      ...race,
      waveStartTimes: effectiveWaveStarts,
      ...(Object.keys(mergedWaveTimingSettings).length > 0 ? { waveTimingSettings: mergedWaveTimingSettings } : {}),
      ...(effectiveGun ? { gunStartTime: effectiveGun } : { gunStartTime: undefined }),
      ...(effectiveDqs && Object.keys(effectiveDqs).length > 0 ? { disqualifiedBibs: effectiveDqs } : {}),
      ...(Object.keys(mergedGearPenalties).length > 0 ? { gearPenalties: mergedGearPenalties } : { gearPenalties: undefined }),
      ...(localPenaltyAffectsCutoff !== undefined ? { penaltyAffectsCutoff: localPenaltyAffectsCutoff } : {}),
      ...(localLiveBroadcastOverride !== undefined ? { liveBroadcastEnabled: localLiveBroadcastOverride } : {}),
    };
  }, [race, waveOverrides, localWaveTimingSettings, sandboxWaveTimingSettings, sandboxWaveStartTimes, sandboxDisqualifiedBibs, testMode, localGearPenalties, localPenaltyAffectsCutoff, localLiveBroadcastOverride]);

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

  const initialSharedReadsSnap = useMemo(
    () => (fixtureChipReads || !can('timing.view') ? null : getSharedRaceChipReadsSnapshot(race.id)),
    [fixtureChipReads, race.id, can],
  );
  const { items: rawChipReads, loading: chipReadsLoading, lanConnected } = useDualSync<ChipRead>({
    enabled: !fixtureChipReads && can('timing.view'),
    subscribeFirestore: (onNext, onError) =>
      subscribeSharedRaceChipReads(race.id, (snap) => {
        if (snap.loaded) onNext(snap.items);
        if (snap.error) onError(new Error(snap.error));
      }),
    initialItems: initialSharedReadsSnap?.loaded ? initialSharedReadsSnap.items : [],
    initiallyLoaded: Boolean(initialSharedReadsSnap?.loaded),
    lanEndpoint: `/api/chip-reads?raceId=${encodeURIComponent(race.id)}`,
    lanResponseKey: 'chipReads',
    queryKey: race.id,
    getId: (r) => r.id,
    getUpdatedAt: (r) => r.createdAt,
  });
  const { pendingCount: pendingScanCount, pendingReads, enqueue: enqueueScan, enqueueBatch: enqueueScanBatch, flush: retryScanSync, discard: discardQueuedScan, queueError } = useOfflineScanQueue(race.id);
  const pendingScanIds = useMemo(() => new Set(pendingReads.map((r) => r.id)), [pendingReads]);
  const chipReads = useMemo(() => {
    if (testMode) {
      return sandboxChipReads.filter((read) => read.raceId === race.id);
    }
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
  }, [testMode, sandboxChipReads, fixtureChipReads, fixtureAddedReads, rawChipReads, pendingReads, race.id]);

  const [runnerProfiles, setRunnerProfiles] = useState<RunnerProfile[]>(() => {
    if (fixtureRunners) return fixtureRunners;
    const warm = getSharedRaceRunnersSnapshot(race.id);
    return warm.loaded ? warm.items : [];
  });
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
    const warm = getSharedRaceRunnersSnapshot(race.id);
    if (warm.loaded) {
      setRunnerProfiles(warm.items);
      setRunnerProfilesError('');
    }
    const unsubscribe = subscribeSharedRaceRunners(race.id, (snap) => {
      if (snap.loaded) {
        setRunnerProfiles(snap.items);
        setRunnerProfilesError('');
      } else if (snap.error) {
        console.warn('Runner profiles listener failed:', snap.error);
        setRunnerProfilesError(snap.error);
      }
    });
    return () => unsubscribe();
  }, [race.id, fixtureRunners]);

  const [virtualProofs, setVirtualProofs] = useState<VirtualProofSubmission[]>([]);
  const virtualRace = isVirtualRace(effectiveRace);

  useEffect(() => {
    if (!virtualRace || fixtureRunners) {
      setVirtualProofs([]);
      return;
    }
    const q = query(collection(db, 'virtualProofs'), where('raceId', '==', race.id));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: VirtualProofSubmission[] = [];
        snapshot.forEach((docSnap) =>
          list.push({ ...(docSnap.data() as VirtualProofSubmission), id: docSnap.id }),
        );
        setVirtualProofs(list);
      },
      (error) => {
        console.warn('Virtual proofs listener failed:', error.message);
      },
    );
    return () => unsubscribe();
  }, [race.id, virtualRace, fixtureRunners]);

  const results = useMemo(
    () =>
      virtualRace
        ? buildVirtualRaceResults(effectiveRace, runnerProfiles, virtualProofs, { chipReads })
        : computeResults(effectiveRace.checkpoints, chipReads, runnerProfiles, effectiveRace.ageCategories || [], effectiveRace),
    [virtualRace, effectiveRace, chipReads, runnerProfiles, virtualProofs]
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
  const sequenceExceptionCount = useMemo(
    () => results.reduce(
      (count, result) => count + (!result.disqualified && mapSequenceFlagsToAnomalyCodes(result).length > 0 ? 1 : 0),
      0,
    ),
    [results],
  );
  const totalExceptionAlerts = sequenceExceptionCount + unmatchedEpcs.length;
  const isRaceCompleted = !!effectiveRace.completedAt;
  const hasWaveStarted = Object.keys(effectiveRace.waveStartTimes || {}).length > 0 || !!effectiveRace.gunStartTime;
  // Pre-race chip tests must never leak into the public leaderboard. Timing
  // becomes publishable only after an official wave start, or after the
  // organizer explicitly finishes the race.
  const canPublishResults = isRaceCompleted || hasWaveStarted;
  const checkInDistanceSummaries = useMemo(
    () => (selectedCheckpointType === 'checkin'
      ? buildDistanceCheckInSummaries(
          runnerProfiles,
          buildCheckInReadMap(chipReads, checkInCheckpoint?.id),
          race.distances,
          { includeEmptyConfiguredDistances: true },
        )
      : []),
    [selectedCheckpointType, runnerProfiles, chipReads, checkInCheckpoint?.id, race.distances],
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
    // Test Mode is hard-blocked from writing to public liveResults.
    if (testMode || isRaceCompleted || !can('results.publish')) return;

    const timeout = window.setTimeout(() => {
      const leaders = buildPublicLeaders(results, effectiveRace.checkpoints);
      const officialResults = buildPublicOfficialResults(results, effectiveRace.checkpoints);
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
          leaders,
          officialResults,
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
  }, [can, canPublishResults, chipReads, finishedCount, hasWaveStarted, isRaceCompleted, effectiveRace, results, runnerProfiles, startCheckpointIds, testMode]);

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
    if (selectedCheckpointType === 'intermediate') {
      setScannerArmed(false);
      setFeedback({
        type: 'warning',
        text: 'Intermediate course checkpoints are tracked via GPS/GPX only. Select Start or Finish to arm the RFID scanner.',
      });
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
    const handleShortcuts = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const target = event.target as HTMLElement | null;
      const isEditingField = Boolean(
        target
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable),
      );
      if (event.key === '?' && !isEditingField) {
        event.preventDefault();
        setShowGuideModal(true);
        return;
      }
      if (mode !== 'record') return;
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

  const sandboxTickMs = testMode ? sandboxVirtualMs + sandboxClockOffsetMs : 0;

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
      const startTriggered = testMode ? sandboxAutoArmedStartKeysRef.current : autoArmedWaveKeysRef.current;
      const finishTriggered = testMode ? sandboxAutoArmedFinishKeysRef.current : autoArmedFinishWaveKeysRef.current;
      const nowSampleMs = testMode ? sandboxTickMs : Date.now();
      const lifecycle = evaluateWaveAutoArmLifecycle({
        globalAutoArmEnabled: autoArmRfidAtTMinus5,
        waveStartTimes: effectiveRace.waveStartTimes,
        waveTimingSettings: effectiveRace.waveTimingSettings,
        nowMs: nowSampleMs,
        triggeredStartKeys: startTriggered,
        triggeredFinishKeys: finishTriggered,
      });

      if (lifecycle.dueStartWave) {
        const due = lifecycle.dueStartWave;
        const leadMs = Math.max(0, due.waveStartMs - due.armAtMs);
        startTriggered.add(makeAutoArmTriggerKey(due.waveKey, due.waveStartIso));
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
            finishTriggered.add(makeFinishAutoArmTriggerKey(candidate.waveKey, candidate.waveStartIso));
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
    const intervalMs = testMode && sandboxSpeedMultiplier > 1 ? 250 : 1000;
    const timer = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(timer);
  }, [testMode, sandboxTickMs, sandboxSpeedMultiplier, autoArmRfidAtTMinus5, effectiveRace.waveStartTimes, effectiveRace.waveTimingSettings, isRaceCompleted, startCheckpoint, finishCheckpoint, selectedCheckpointId, can, notify]);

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

  const handleFireTestRaceGun = async (runner: RunnerProfile | null, offsetMs: number) => {
    if (!isTestRace(effectiveRace) || !can('timing.start')) return;
    setTestRaceSimBusy(true);
    try {
      const targetWaveKey = runner
        ? runnerWaveLabel(runner)
        : (effectiveRace.distances[0]?.label ? `${effectiveRace.distances[0].label} Solo` : 'Open Solo');
      const startedAt = new Date(Date.now() + offsetMs).toISOString();
      applyLocalWaveOverride(targetWaveKey, 'start', startedAt);
      const nextWaves = { ...(effectiveRace.waveStartTimes || {}), [targetWaveKey]: startedAt };
      delete nextWaves[`${targetWaveKey} Free Slots`];
      if (!fixtureChipReads) {
        await updateDoc(doc(db, 'races', race.id), {
          waveStartTimes: nextWaves,
          gunStartTime: deriveEffectiveGunStartTime(nextWaves) || startedAt,
        });
      }
      setFeedback({
        type: 'success',
        text: `Test Race gun time set for ${targetWaveKey} at ${formatClockTime(startedAt).slice(0, 8)}.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to update Test Race gun start.' });
    } finally {
      setTestRaceSimBusy(false);
    }
  };

  const handleSimulateTestRaceScan = async (runner: RunnerProfile, checkpoint: Checkpoint) => {
    if (!isTestRace(effectiveRace) || !can('timing.scan')) return;
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'Reopen timing first or reset the Test Race before simulating scans.' });
      return;
    }
    setTestRaceSimBusy(true);
    try {
      const nowIso = new Date().toISOString();
      const record: ChipRead = {
        id: buildChipReadId({
          raceId: race.id,
          bibNumber: runner.bibNumber,
          checkpointId: checkpoint.id,
          uniqueSuffix: `sim_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        }),
        raceId: race.id,
        bibNumber: runner.bibNumber,
        ...(runner.chipId ? { chipId: runner.chipId } : {}),
        checkpointId: checkpoint.id,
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
      setFeedback({
        type: 'success',
        text: `Simulated ${checkpoint.label} scan for #${runner.bibNumber} (${runnerTimingName(runner)}).`,
      });
      announceSuccessfulScan();
    } finally {
      setTestRaceSimBusy(false);
    }
  };

  const handleSimulateTestRaceFullRun = async (runner: RunnerProfile) => {
    if (!isTestRace(effectiveRace) || !can('timing.scan')) return;
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'Reopen timing first or reset the Test Race before simulating a full run.' });
      return;
    }
    const checkpoints = orderedCheckpoints.filter((cp) =>
      checkpointAppliesToDistance(cp, runner.distance),
    );
    if (checkpoints.length === 0) return;

    setTestRaceSimBusy(true);
    try {
      const nowMs = Date.now();
      const waveKey = runnerWaveLabel(runner);
      let gunIso = getWaveStartTime(effectiveRace, runner.distance, runnerEntryCategory(runner));
      let gunMs = gunIso ? Date.parse(gunIso) : Number.NaN;
      if (!Number.isFinite(gunMs)) {
        gunMs = nowMs - 15 * 60_000;
        gunIso = new Date(gunMs).toISOString();
        applyLocalWaveOverride(waveKey, 'start', gunIso);
        const nextWaves = { ...(effectiveRace.waveStartTimes || {}), [waveKey]: gunIso };
        delete nextWaves[`${waveKey} Free Slots`];
        if (!fixtureChipReads && can('timing.start')) {
          await updateDoc(doc(db, 'races', race.id), {
            waveStartTimes: nextWaves,
            gunStartTime: deriveEffectiveGunStartTime(nextWaves) || gunIso,
          });
        }
      }

      const spanMs = Math.max(60_000, nowMs - gunMs);
      const nonCheckIn = checkpoints.filter((cp) => {
        const idx = orderedCheckpoints.findIndex((item) => item.id === cp.id);
        return checkpointType(cp, idx >= 0 ? idx : 0, orderedCheckpoints.length) !== 'checkin';
      });
      const records: ChipRead[] = [];
      checkpoints.forEach((cp) => {
        const idx = orderedCheckpoints.findIndex((item) => item.id === cp.id);
        const kind = checkpointType(cp, idx >= 0 ? idx : 0, orderedCheckpoints.length);
        let tsMs = nowMs;
        if (kind === 'checkin') {
          tsMs = gunMs - 5 * 60_000;
        } else if (kind === 'start') {
          tsMs = gunMs + 2_000;
        } else if (kind === 'finish') {
          tsMs = nowMs;
        } else {
          const nonCheckInIdx = Math.max(1, nonCheckIn.findIndex((item) => item.id === cp.id));
          const stepCount = Math.max(2, nonCheckIn.length);
          tsMs = Math.round(gunMs + (spanMs * nonCheckInIdx) / stepCount);
        }
        const tsIso = new Date(tsMs).toISOString();
        records.push({
          id: buildChipReadId({
            raceId: race.id,
            bibNumber: runner.bibNumber,
            checkpointId: cp.id,
            uniqueSuffix: `full_${tsMs}_${Math.random().toString(36).slice(2, 6)}`,
          }),
          raceId: race.id,
          bibNumber: runner.bibNumber,
          ...(runner.chipId ? { chipId: runner.chipId } : {}),
          checkpointId: cp.id,
          timestamp: tsIso,
          source: 'manual',
          recordedBy: uid,
          createdAt: tsIso,
        });
      });

      if (fixtureChipReads) {
        setFixtureAddedReads((prev) => [...prev, ...records]);
      } else {
        enqueueScanBatch(records);
      }
      if (can('roster.kits') && !isRunnerKitClaimed(runner)) {
        await persistRunnerKitClaim(runner, true, new Date(gunMs - 6 * 60_000).toISOString()).catch(() => undefined);
      }
      setFeedback({
        type: 'success',
        text: `Simulated full ${checkpoints.length}-station run for #${runner.bibNumber} (${runnerTimingName(runner)}).`,
      });
      announceSuccessfulScan();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to simulate full run.' });
    } finally {
      setTestRaceSimBusy(false);
    }
  };

  const handleToggleTestRaceLiveHub = async () => {
    if (!isTestRace(effectiveRace) || !can('hub.publish')) return;
    const nextEnabled = !effectiveRace.liveBroadcastEnabled;
    setTestRaceSimBusy(true);
    try {
      setLocalLiveBroadcastOverride(nextEnabled);
      if (!fixtureChipReads) {
        await updateDoc(doc(db, 'races', race.id), { liveBroadcastEnabled: nextEnabled });
      }
      setFeedback({
        type: 'success',
        text: `Test Race Live Hub ${nextEnabled ? 'enabled' : 'disabled'}.`,
      });
    } catch (err) {
      setLocalLiveBroadcastOverride(undefined);
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Could not update Live Hub visibility.' });
    } finally {
      setTestRaceSimBusy(false);
    }
  };

  const handleResetTestRaceSimulation = async () => {
    if (!isTestRace(effectiveRace)) return;
    const approved = await confirm({
      title: 'Reset all Test Race simulation data?',
      message: 'Clears all recorded scans, gun starts, kit claims, penalties, and completion lock for this Test Race so you can run a clean simulation.',
      confirmLabel: 'Reset Test Race',
      cancelLabel: 'Cancel',
      destructive: true,
    });
    if (!approved) return;

    setTestRaceSimBusy(true);
    try {
      for (const waveKey of Object.keys(effectiveRace.waveStartTimes || {})) {
        applyLocalWaveOverride(waveKey, 'reset');
      }
      if (fixtureChipReads && onFixtureChipReadsChange) {
        onFixtureChipReadsChange([]);
        setFixtureAddedReads([]);
      } else {
        for (const read of chipReads) {
          discardQueuedScan(read.id);
        }
        const readSnap = await getDocs(query(collection(db, 'chipReads'), where('raceId', '==', race.id)));
        const docsToDelete = readSnap.docs.map((d) => d.ref);
        for (let i = 0; i < docsToDelete.length; i += 400) {
          const batch = writeBatch(db);
          docsToDelete.slice(i, i + 400).forEach((ref) => batch.delete(ref));
          await batch.commit();
        }
        await updateDoc(doc(db, 'races', race.id), {
          gunStartTime: deleteField(),
          waveStartTimes: deleteField(),
          completedAt: deleteField(),
          disqualifiedBibs: deleteField(),
          podiumIneligibleBibs: deleteField(),
          gearPenalties: deleteField(),
        });
      }
      if (fixtureRunners && onFixtureRunnersChange) {
        onFixtureRunnersChange(
          fixtureRunners.map((r) => ({ ...r, kitClaimedAt: undefined, kitClaimed: undefined })),
        );
      } else if (can('roster.kits')) {
        const claimed = runnerProfiles.filter((r) => isRunnerKitClaimed(r));
        for (let i = 0; i < claimed.length; i += 400) {
          const batch = writeBatch(db);
          claimed.slice(i, i + 400).forEach((r) => {
            batch.update(doc(db, 'runners', `${r.uid}_${race.id}`), { kitClaimedAt: deleteField() });
          });
          await batch.commit();
        }
      }
      setLocalGearPenalties({});
      setFeedback({ type: 'success', text: 'Test Race reset. Ready for a fresh simulation.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to reset Test Race data.' });
    } finally {
      setTestRaceSimBusy(false);
    }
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

  const persistSandboxScan = (record: ChipRead, runner?: RunnerProfile) => {
    setSandboxChipReads((prev) => (prev.some((r) => r.id === record.id) ? prev : [...prev, record]));
    const cpIndex = orderedCheckpoints.findIndex((c) => c.id === record.checkpointId);
    const cp = orderedCheckpoints[cpIndex];
    const cpType = cp && cpIndex >= 0 ? checkpointType(cp, cpIndex, orderedCheckpoints.length) : 'intermediate';
    void authenticatedFetch(`/api/test-runs/${encodeURIComponent(sandboxSessionId)}/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...record,
        checkpointType: cpType,
        hasCheckInCheckpoint: Boolean(checkInCheckpoint),
        hasStartCheckpoint: Boolean(startCheckpoint),
        ...(runner ? { waveKey: runnerWaveLabel(runner) } : {}),
      }),
    }).catch(() => undefined);
  };

  const handleToggleTestMode = () => {
    if (!testMode) {
      const now = Date.now();
      sandboxAnchorRealMsRef.current = now;
      setSandboxVirtualMs(now);
      setSandboxClockOffsetMs(0);
      setSandboxSpeedMultiplier(1);
      setTestMode(true);
      setFeedback({ type: 'warning', text: 'Practice Mode enabled. All test scans and clocks stay separate from live race results.' });
      return;
    }
    setTestMode(false);
    setSandboxKitOverrides({});
    setFeedback({ type: 'success', text: 'Exited Practice Mode. Returned to live race timing.' });
  };

  const handleResetSandbox = async () => {
    setSandboxChipReads([]);
    setSandboxWaveStartTimes({});
    setSandboxWaveTimingSettings({});
    setSandboxDisqualifiedBibs({});
    setSandboxKitOverrides({});
    setSandboxClockOffsetMs(0);
    setSandboxSpeedMultiplier(1);
    const now = Date.now();
    sandboxAnchorRealMsRef.current = now;
    setSandboxVirtualMs(now);
    sandboxAutoArmedStartKeysRef.current.clear();
    sandboxAutoArmedFinishKeysRef.current.clear();
    void authenticatedFetch(`/api/test-runs/${encodeURIComponent(sandboxSessionId)}/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raceId: race.id }),
    }).catch(() => undefined);
    setFeedback({ type: 'success', text: 'Practice session cleared.' });
  };

  const handleTriggerSimulatedGunStart = async () => {
    const firstRunner = runnerProfiles[0];
    const waveKey = firstRunner
      ? runnerWaveLabel(firstRunner)
      : (race.distances[0]?.label ? `${race.distances[0].label} Solo` : '15K Solo');
    const gunIso = new Date(effectiveNowMs).toISOString();
    applyLocalWaveOverride(waveKey, 'start', gunIso);
    setFeedback({ type: 'success', text: `Sandbox simulated gun start for ${waveKey} at ${formatClockTime(gunIso).slice(0, 8)}.` });
  };

  const handleInjectSyntheticScenario = async (scenario: SyntheticScenarioKind) => {
    const targetRunner = runnerProfiles[0];
    if (!targetRunner) {
      setFeedback({ type: 'warning', text: 'Add at least one runner to the roster before injecting synthetic scans.' });
      return;
    }
    const waveKey = runnerWaveLabel(targetRunner);
    const baseGunIso = getWaveStartTime(effectiveRace, targetRunner.distance, runnerEntryCategory(targetRunner))
      || new Date(effectiveNowMs - 15 * 60_000).toISOString();
    if (!getWaveStartTime(effectiveRace, targetRunner.distance, runnerEntryCategory(targetRunner))) {
      applyLocalWaveOverride(waveKey, 'start', baseGunIso);
    }
    const gunMs = Date.parse(baseGunIso);
    const checkInId = checkInCheckpoint?.id || 'checkin';
    const startId = startCheckpoint?.id || 'start';
    const finishId = finishCheckpoint?.id || 'finish';
    const suffixBase = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const mk = (cpId: string, tsMs: number, tag: string): ChipRead => ({
      id: buildChipReadId({ raceId: race.id, bibNumber: targetRunner.bibNumber, checkpointId: cpId, uniqueSuffix: `${suffixBase}_${tag}` }),
      raceId: race.id,
      bibNumber: targetRunner.bibNumber,
      checkpointId: cpId,
      timestamp: new Date(tsMs).toISOString(),
      source: 'manual',
      recordedBy: uid,
      createdAt: new Date(tsMs).toISOString(),
    });

    if (scenario === 'valid-flow') {
      if (checkInCheckpoint) persistSandboxScan(mk(checkInId, gunMs - 10 * 60_000, 'c'), targetRunner);
      if (startCheckpoint) persistSandboxScan(mk(startId, gunMs + 3_000, 's'), targetRunner);
      if (finishCheckpoint) persistSandboxScan(mk(finishId, gunMs + 42 * 60_000, 'f'), targetRunner);
      setFeedback({ type: 'success', text: `Added test Check-In to Finish run for #${targetRunner.bibNumber} in Practice Mode.` });
    } else if (scenario === 'missing-checkin') {
      if (startCheckpoint) persistSandboxScan(mk(startId, gunMs + 4_000, 's'), targetRunner);
      if (finishCheckpoint) persistSandboxScan(mk(finishId, gunMs + 44 * 60_000, 'f'), targetRunner);
      setFeedback({ type: 'warning', text: `Added test Missing Check-In scan for #${targetRunner.bibNumber} in Practice Mode.` });
    } else if (scenario === 'late-no-start') {
      if (checkInCheckpoint) persistSandboxScan(mk(checkInId, gunMs - 10 * 60_000, 'c'), targetRunner);
      if (finishCheckpoint) persistSandboxScan(mk(finishId, gunMs + 12 * 60_000, 'f'), targetRunner);
      setFeedback({ type: 'warning', text: `Added test Late without Start scan for #${targetRunner.bibNumber} in Practice Mode.` });
    } else {
      if (checkInCheckpoint) persistSandboxScan(mk(checkInId, gunMs - 5 * 60_000, 'c'), targetRunner);
      if (finishCheckpoint) persistSandboxScan(mk(finishId, gunMs + 25 * 60_000, 'f'), targetRunner);
      if (startCheckpoint) persistSandboxScan(mk(startId, gunMs + 30 * 60_000, 's'), targetRunner);
      setFeedback({ type: 'warning', text: `Added test Out of Order scan (Start after Finish) for #${targetRunner.bibNumber} in Practice Mode.` });
    }
  };

  const handleApproveExceptionWithGunTime = async (result: RunnerResult, gunIso: string) => {
    if (!startCheckpoint) return;
    const record: ChipRead = {
      id: buildChipReadId({ raceId: race.id, bibNumber: result.bibNumber, checkpointId: startCheckpoint.id, uniqueSuffix: `gun_${Date.now()}` }),
      raceId: race.id,
      bibNumber: result.bibNumber,
      ...(result.runnerProfile?.chipId ? { chipId: result.runnerProfile.chipId } : {}),
      checkpointId: startCheckpoint.id,
      timestamp: gunIso,
      clockSource: 'corral-gun-start',
      source: 'manual',
      recordedBy: uid,
      createdAt: new Date().toISOString(),
    };
    if (testMode) persistSandboxScan(record, result.runnerProfile);
    else if (fixtureChipReads) setFixtureAddedReads((prev) => [...prev, record]);
    else enqueueScan(record);
    notify({ tone: 'success', title: `Approved Bib #${result.bibNumber}`, message: `Assigned official gun start time (${formatClockTime(gunIso).slice(0, 8)}).` });
  };

  const handleBackfillExceptionScan = async (result: RunnerResult, kind: 'start' | 'checkin', timestampIso: string) => {
    const cp = kind === 'checkin' ? checkInCheckpoint : startCheckpoint;
    if (!cp) return;
    const record: ChipRead = {
      id: buildChipReadId({ raceId: race.id, bibNumber: result.bibNumber, checkpointId: cp.id, uniqueSuffix: `bf_${kind}_${Date.now()}` }),
      raceId: race.id,
      bibNumber: result.bibNumber,
      ...(result.runnerProfile?.chipId ? { chipId: result.runnerProfile.chipId } : {}),
      checkpointId: cp.id,
      timestamp: timestampIso,
      source: 'manual',
      recordedBy: uid,
      createdAt: new Date().toISOString(),
    };
    if (testMode) persistSandboxScan(record, result.runnerProfile);
    else if (fixtureChipReads) setFixtureAddedReads((prev) => [...prev, record]);
    else enqueueScan(record);
    notify({ tone: 'success', title: `Backfilled ${kind === 'checkin' ? 'Check-In' : 'Start'} for #${result.bibNumber}`, message: `Recorded at ${formatClockTime(timestampIso).slice(0, 8)}.` });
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
      if (testMode) {
        persistSandboxScan(record, matchedRunner);
      } else if (fixtureChipReads) {
        setFixtureAddedReads((prev) => [...prev, record]);
      } else {
        enqueueScan(record);
      }

      let appliedGearPenaltyNote = '';
      if (!testMode && source !== 'vf787p' && flagNextScanGearRef.current) {
        const noteSnapshot = nextScanGearNoteRef.current;
        const minutesSnapshot = normalizePenaltyMinutes(nextScanGearPenaltyMinutesRef.current);
        const secondsSnapshot = penaltyMinutesToSeconds(minutesSnapshot);
        await applyGearPenalty(bibNumber, matchedRunner, noteSnapshot, selectedCheckpointId, {
          silent: true,
          penaltySeconds: secondsSnapshot,
        });
        appliedGearPenaltyNote = ` • +${minutesSnapshot}m Gear Penalty${sanitizeMissingGearNote(noteSnapshot) ? ` (${sanitizeMissingGearNote(noteSnapshot)})` : ''}`;
        setFlagNextScanGear(false);
        setNextScanGearPenaltyMinutes(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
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
      const recordedTimestamp = bridgeEvent.timestamp || nowIso;
      const incomingTsMs = Date.parse(recordedTimestamp);

      let eventTargetCheckpoint = targetCheckpoint;
      let eventTargetType = targetType;
      if (
        sharedChuteAutoRoute
        && !targetCheckpointOverride
        && startCheckpoint
        && finishCheckpoint
        && startCheckpoint.id !== finishCheckpoint.id
        && (targetType === 'start' || targetType === 'finish')
        && Number.isFinite(incomingTsMs)
      ) {
        const runnerWave = runnerWaveLabel(matchedRunner);
        const priorStartRead = startCheckpointIds
          .flatMap((cpId) => readsByBibAndCheckpoint.get(`${bibKey}|${cpId}`) ?? [])
          .find((r) => r.clockSource !== 'corral-gun-start');
        const routeDecision = resolveSharedChuteCheckpoint({
          waveKey: runnerWave,
          scanTimestampMs: incomingTsMs,
          waveStartTimes: effectiveRace.waveStartTimes,
          waveTimingSettings: effectiveRace.waveTimingSettings,
          startCheckpointId: startCheckpoint.id,
          finishCheckpointId: finishCheckpoint.id,
          hasPriorStartScan: Boolean(priorStartRead),
          startScanMs: priorStartRead ? Date.parse(priorStartRead.timestamp) : undefined,
        });
        const routedCp = orderedCheckpoints.find((cp) => cp.id === routeDecision.checkpointId);
        if (routedCp) {
          eventTargetCheckpoint = routedCp;
          const routedIdx = orderedCheckpoints.findIndex((cp) => cp.id === routedCp.id);
          eventTargetType = routedIdx >= 0 ? checkpointType(routedCp, routedIdx, orderedCheckpoints.length) : targetType;
        }
      }
      const eventIsOneTimeStation = ['checkin', 'start', 'finish'].includes(eventTargetType);

      if (matchedRunner.startsAfterBib && eventTargetType !== 'checkin' && !entryResult?.sequenceStartTime) {
        skippedCount += 1;
        continue;
      }
      const waveStartTime = matchedRunner.startsAfterBib
        ? entryResult?.sequenceStartTime
        : getWaveStartTime(effectiveRace, matchedRunner.distance, runnerEntryCategory(matchedRunner));
      if (matchedRunner.startsAfterBib && eventTargetType !== 'checkin' && waveStartTime && incomingTsMs < Date.parse(waveStartTime)) {
        skippedCount += 1;
        continue;
      }

      const scanKey = `${bibKey}|${eventTargetCheckpoint.id}`;
      const waveStartMs = waveStartTime ? Date.parse(waveStartTime) : Number.NaN;
      const minValidStartMs = eventTargetType === 'start' && !Number.isNaN(waveStartMs)
        ? waveStartMs - DEFAULT_PRE_GUN_START_GRACE_MS
        : Number.NaN;
      const incomingIsPreGunStart = eventTargetType === 'start'
        && !Number.isNaN(minValidStartMs)
        && !Number.isNaN(incomingTsMs)
        && incomingTsMs < minValidStartMs;

      if (eventIsOneTimeStation) {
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
        const priorRead = eventTargetType === 'start'
          ? (incomingIsPreGunStart
              ? existingForStation[0]
              : existingForStation.find((read) => {
                  if (read.clockSource === 'corral-gun-start') return false;
                  const readMs = Date.parse(read.timestamp);
                  return Number.isNaN(minValidStartMs) || Number.isNaN(readMs) || readMs >= minValidStartMs;
                }))
          : existingForStation.find((read) =>
              !(eventTargetType === 'finish' && activeDequeueAt > 0 && new Date(read.timestamp).getTime() <= activeDequeueAt)
            );
        const cachedStartMs = eventTargetType === 'start' ? recordedStartTimestampsRef.current.get(scanKey) : undefined;
        const blockedByCachedStart = eventTargetType === 'start'
          && cachedStartMs !== undefined
          && (incomingIsPreGunStart || Number.isNaN(minValidStartMs) || cachedStartMs >= minValidStartMs);
        if (priorRead || blockedByCachedStart || (eventTargetType !== 'start' && inSessionRecordedKeysRef.current.has(scanKey))) {
          skippedCount += 1;
          continue;
        }
      }

      const scannedChip = !!matchedRunner.chipId && normalizeScanValue(matchedRunner.chipId) === scannedValue;
      const record: ChipRead = {
        id: buildChipReadId({
          raceId: race.id,
          bibNumber,
          checkpointId: eventTargetCheckpoint.id,
          uniqueSuffix: bridgeEvent.id,
        }),
        raceId: race.id,
        bibNumber,
        ...(scannedChip ? { chipId: matchedRunner.chipId } : {}),
        checkpointId: eventTargetCheckpoint.id,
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

      if (eventIsOneTimeStation) {
        if (incomingIsPreGunStart) {
          batchPreGunBibKeys.add(bibKey);
          if (eventTargetType === 'start' && !recordedStartTimestampsRef.current.has(scanKey) && Number.isFinite(incomingTsMs)) {
            recordedStartTimestampsRef.current.set(scanKey, incomingTsMs);
          }
        } else {
          batchValidBibKeys.add(bibKey);
          if (eventTargetType === 'start') {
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
      if (testMode) {
        for (const rec of recordsToSave) {
          const r = runnerByBibMap.get(normalizeScanValue(rec.bibNumber));
          persistSandboxScan(rec, r);
        }
      } else {
        enqueueScanBatch(recordsToSave);
      }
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

    if (testMode) {
      for (const rec of outcome.records) {
        const matched = runnerByBibMap.get(normalizeScanValue(rec.bibNumber));
        persistSandboxScan(rec, matched);
      }
    } else if (fixtureChipReads) {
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
    () => ({
      ...buildBridgeSummaryPayload({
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
      readerProfile: selectedCheckpointType === 'start' ? 'start' : 'finish',
      ...(effectiveRace.waveTimingSettings ? { waveTimingSettings: effectiveRace.waveTimingSettings } : {}),
    }),
    [effectiveRace, selectedCheckpoint?.label, selectedCheckpointType, stationName, runnerProfiles.length, checkInCount, startedCount, finishedCount],
  );
  const bridgeSummaryPayloadRef = useRef(bridgeSummaryPayload);
  bridgeSummaryPayloadRef.current = bridgeSummaryPayload;
  const bridgeSummaryDigest = useMemo(
    () => JSON.stringify(bridgeSummaryPayload),
    [bridgeSummaryPayload],
  );
  const lastBoundBridgeDigestRef = useRef('');

  useEffect(() => {
    if (!race?.id || typeof window === 'undefined') return;
    if (bridgeSummaryDigest === lastBoundBridgeDigestRef.current) return;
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
    const sentDigest = bridgeSummaryDigest;
    const timer = window.setTimeout(() => {
      void authenticatedFetch('/api/bridge/bind-race', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bridgeSummaryPayloadRef.current),
        signal: controller.signal,
      })
        .then((res) => {
          if (res?.ok) {
            lastBoundBridgeDigestRef.current = sentDigest;
          }
        })
        .catch(() => undefined);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [race?.id, bridgeSummaryDigest]);

  const raceRunnerEpcs = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const runner of runnerProfiles) {
      const epc = normalizeScanValue(runner.chipId || '');
      if (epc && !seen.has(epc)) {
        seen.add(epc);
        out.push(epc);
      }
    }
    return out;
  }, [runnerProfiles]);

  const recordedBridgeEventIds = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const read of chipReads) {
      if (read.bridgeEventId && !seen.has(read.bridgeEventId)) {
        seen.add(read.bridgeEventId);
        out.push(read.bridgeEventId);
      }
    }
    return out;
  }, [chipReads]);

  // Poll connected Timing Station read-only spool summary scoped strictly to this race
  // so queued scans only appear on the matching race and drop to 0 once transferred.
  const canTimingScan = can('timing.scan');
  useEffect(() => {
    setStationSpoolSummary(null);
    if (!race?.id || !canTimingScan || typeof window === 'undefined') {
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
        let res = await authenticatedFetch('/api/bridge/spool/summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({
            raceId: race.id,
            epcs: raceRunnerEpcs,
            recordedBridgeEventIds,
          }),
        });
        if (res.status === 404 || res.status === 405) {
          res = await authenticatedFetch(
            `/api/bridge/spool/summary?raceId=${encodeURIComponent(race.id)}`,
            { cache: 'no-store' },
          );
        }
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) return;
        const data = (await res.json()) as Partial<StationSpoolSummary>;
        if (data.raceId && data.raceId !== race.id) return;
        if (!cancelled && typeof data.totalCount === 'number') {
          setStationSpoolSummary({
            available: Boolean(data.available),
            raceId: typeof data.raceId === 'string' ? data.raceId : race.id,
            spoolCount: Number(data.spoolCount || 0),
            deadLetterCount: Number(data.deadLetterCount || 0),
            totalCount: Number(data.totalCount || 0),
            transferredCount: Number(data.transferredCount || 0),
            malformedLines: Number(data.malformedLines || 0),
            fileBytes: Number(data.fileBytes || 0),
            serverWalCount: Number(data.serverWalCount || 0),
            spoolDirLabel: typeof data.spoolDirLabel === 'string' ? data.spoolDirLabel : '',
            ...(typeof data.snapshotSignature === 'string' ? { snapshotSignature: data.snapshotSignature } : {}),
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
  }, [race?.id, lanConnected, canTimingScan, raceRunnerEpcs, recordedBridgeEventIds]);

  const acknowledgeStationSpoolTransfer = async (eventIds?: string[]) => {
    if (!race?.id || !canTimingScan) return;
    try {
      const res = await authenticatedFetch('/api/bridge/spool/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          raceId: race.id,
          epcs: raceRunnerEpcs,
          eventIds,
          ackAllMatchingForRace: true,
        }),
      });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) return;
      const data = (await res.json()) as Partial<StationSpoolSummary>;
      if (data.raceId && data.raceId !== race.id) return;
      if (typeof data.totalCount === 'number') {
        setStationSpoolSummary({
          available: Boolean(data.available),
          raceId: typeof data.raceId === 'string' ? data.raceId : race.id,
          spoolCount: Number(data.spoolCount || 0),
          deadLetterCount: Number(data.deadLetterCount || 0),
          totalCount: Number(data.totalCount || 0),
          transferredCount: Number(data.transferredCount || 0),
          malformedLines: Number(data.malformedLines || 0),
          fileBytes: Number(data.fileBytes || 0),
          serverWalCount: Number(data.serverWalCount || 0),
          spoolDirLabel: typeof data.spoolDirLabel === 'string' ? data.spoolDirLabel : '',
          ...(typeof data.snapshotSignature === 'string' ? { snapshotSignature: data.snapshotSignature } : {}),
        });
      }
    } catch {
      // Non-blocking: local DB drain already succeeded.
    }
  };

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

      if (testMode) {
        setSandboxChipReads((prev) => applyChipReadSwapToList(prev, swapPlan));
      } else if (fixtureChipReads && onFixtureChipReadsChange) {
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
    if (testMode) {
      setSandboxChipReads((prev) => prev.filter((r) => r.id !== readId));
      return;
    }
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

    if (testMode) {
      setSandboxDisqualifiedBibs((prev) => ({ ...prev, [bibNumber]: cleanReason }));
      notify({
        tone: 'info',
        title: `Sandbox: Bib #${bibNumber} marked DQ`,
        message: `${runnerName} (${division}) excluded from sandbox rankings: ${cleanReason}.`,
      });
      return;
    }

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

    if (testMode) {
      setSandboxDisqualifiedBibs((prev) => {
        const next = { ...prev };
        delete next[bibNumber];
        delete next[bibNumber.toUpperCase()];
        return next;
      });
      notify({
        tone: 'success',
        title: `Sandbox: Reinstated Bib #${bibNumber}`,
        message: `${runnerName} restored to sandbox ${division} rankings.`,
      });
      return;
    }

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
    options?: { silent?: boolean; penaltySeconds?: number },
  ) => {
    if (!canManageFinishers) return;
    const runnerName = runnerTimingName(runnerProfile, bibNumber);
    const cleanNote = sanitizeMissingGearNote(missingGearNote);
    const bibKey = normalizeScanValue(bibNumber);
    const resolvedPenaltySeconds = options?.penaltySeconds !== undefined
      ? penaltyMinutesToSeconds(penaltySecondsToMinutes(options.penaltySeconds))
      : MANDATORY_GEAR_PENALTY_SECONDS;

    setBusyFinisherBib(bibNumber);
    try {
      const existingControls = chipReads.filter(
        (read) =>
          normalizeScanValue(read.bibNumber) === bibKey
          && (read.checkpointId === MANDATORY_GEAR_CHECKPOINT_ID || read.checkpointId === MANDATORY_GEAR_CLEAR_CHECKPOINT_ID),
      );
      const markerIso = nextControlTimestamp(existingControls);
      const penaltyEntry: MandatoryGearPenalty = {
        penaltySeconds: resolvedPenaltySeconds,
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
        clockSource: `gear-penalty:${resolvedPenaltySeconds}`,
        source: 'manual',
        recordedBy: uid,
        createdAt: markerIso,
      };

      setLocalGearPenalties((prev) => ({ ...prev, [bibNumber]: penaltyEntry }));

      if (testMode) {
        setFeedback({ type: 'warning', text: 'Gear penalty updates are skipped in Test Mode Sandbox.' });
        return;
      }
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
          message: `${runnerName}: ${formatPenaltyDuration(resolvedPenaltySeconds)} (${MANDATORY_GEAR_PENALTY_LABEL})${cleanNote ? ` - Missing: ${cleanNote}` : ''}. Raw timestamps preserved.`,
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
    if (testMode) {
      setFeedback({ type: 'warning', text: 'Cut-off rule toggle is isolated in Test Mode Sandbox.' });
      return;
    }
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
  const effectiveCheckInRunners = useMemo(() => {
    if (!testMode || Object.keys(sandboxKitOverrides).length === 0) {
      return runnerProfiles;
    }
    return runnerProfiles.map((runner) => {
      const key = `${runner.uid}_${race.id}`;
      if (!(key in sandboxKitOverrides)) return runner;
      const override = sandboxKitOverrides[key];
      return {
        ...runner,
        kitClaimedAt: override ?? undefined,
        kitClaimed: Boolean(override),
      };
    });
  }, [testMode, sandboxKitOverrides, runnerProfiles, race.id]);

  const handleChangeCheckInKitMode = (nextMode: CheckInKitMode) => {
    setCheckInKitMode(nextMode);
    writeCheckInKitMode(race.id, nextMode);
  };

  const persistRunnerKitClaim = async (runner: RunnerProfile, claimed: boolean, timestampIso?: string) => {
    if (!can('roster.kits')) {
      throw new Error('You do not have permission to update race kit claims.');
    }
    if (isRaceCompleted) {
      throw new Error('Race timing is closed. Reopen timing first before changing kit claims.');
    }
    const claimIso = timestampIso || new Date().toISOString();
    const runnerKey = `${runner.uid}_${race.id}`;
    if (testMode) {
      setSandboxKitOverrides((prev) => ({
        ...prev,
        [runnerKey]: claimed ? claimIso : null,
      }));
      return;
    }
    if (fixtureRunners && onFixtureRunnersChange) {
      const next = fixtureRunners.map((item) => (
        item.uid === runner.uid && normalizeScanValue(item.bibNumber) === normalizeScanValue(runner.bibNumber)
          ? { ...item, kitClaimedAt: claimed ? claimIso : undefined, kitClaimed: claimed ? true : undefined }
          : item
      ));
      onFixtureRunnersChange(next);
      return;
    }
    await updateDoc(doc(db, 'runners', runnerKey), {
      kitClaimedAt: claimed ? claimIso : deleteField(),
    });
  };

  const toggleKitClaimFromMobile = async (runner: RunnerProfile) => {
    if (!can('roster.kits')) return;
    if (isRaceCompleted) {
      setFeedback({ type: 'warning', text: 'Race timing is closed. Reopen timing first before updating kit claims.' });
      return;
    }
    const alreadyClaimed = isRunnerKitClaimed(runner);
    const runnerLabel = runnerTimingName(runner);
    if (alreadyClaimed) {
      const approved = await confirm({
        title: `Undo kit claim for bib #${runner.bibNumber}?`,
        message: `Marks the race kit for ${runnerLabel} as unclaimed.`,
        confirmLabel: 'Mark unclaimed',
        cancelLabel: 'Keep claimed',
      });
      if (!approved) return;
    }

    setClaimingKitBib(runner.bibNumber);
    setFeedback(null);
    try {
      await persistRunnerKitClaim(runner, !alreadyClaimed);
      setFeedback({
        type: 'success',
        text: alreadyClaimed
          ? `Kit claim removed for ${runnerLabel}${isUnnamedFreeSlot(runner) ? '' : ` • bib ${runner.bibNumber}`}.`
          : `Kit claimed for ${runnerLabel}${isUnnamedFreeSlot(runner) ? '' : ` • bib ${runner.bibNumber}`}.`,
      });
      if (!alreadyClaimed) {
        announceSuccessfulScan();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update kit claim.';
      setFeedback({ type: 'error', text: message });
    } finally {
      setClaimingKitBib(null);
    }
  };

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
      if (testMode) {
        persistSandboxScan(record, runner);
      } else if (fixtureChipReads) {
        setFixtureAddedReads((prev) => [...prev, record]);
      } else {
        enqueueScan(record);
      }
      const penaltyMinutes = gearOptions?.withoutMandatoryGear
        ? normalizePenaltyMinutes(gearOptions.penaltyMinutes)
        : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES;
      if (!testMode && gearOptions?.withoutMandatoryGear) {
        await applyGearPenalty(runner.bibNumber, runner, gearOptions.missingGearNote, checkInCheckpoint.id, {
          silent: true,
          penaltySeconds: penaltyMinutesToSeconds(penaltyMinutes),
        });
      }
      const shouldAlsoClaimKit = gearOptions?.claimKit ?? shouldClaimKitWithCheckIn({
        mode: checkInKitMode,
        canManageKits: can('roster.kits'),
        runner,
      });
      let kitClaimSuffix = '';
      let kitClaimWarning = '';
      if (shouldAlsoClaimKit) {
        try {
          await persistRunnerKitClaim(runner, true, nowIso);
          kitClaimSuffix = ' + kit claimed';
        } catch (kitError) {
          const errMessage = kitError instanceof Error ? kitError.message : 'Failed to update kit claim.';
          kitClaimWarning = `Checked in ${runnerTimingName(runner)}, but kit claim could not be saved: ${errMessage}. Tap Claim kit to retry.`;
        }
      }
      const queuedOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      const penaltySuffix = gearOptions?.withoutMandatoryGear
        ? ` • +${penaltyMinutes}m Gear Penalty${sanitizeMissingGearNote(gearOptions.missingGearNote) ? ` (${sanitizeMissingGearNote(gearOptions.missingGearNote)})` : ''}`
        : '';
      if (kitClaimWarning) {
        setFeedback({ type: 'warning', text: kitClaimWarning });
      } else {
        setFeedback({ type: 'success', text: `${queuedOffline ? 'Saved to this device' : 'Checked in'} ${runnerTimingName(runner)}${isUnnamedFreeSlot(runner) ? '' : ` • bib ${runner.bibNumber}`}${kitClaimSuffix}${penaltySuffix}.` });
      }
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
    if (testMode) {
      setFeedback({ type: 'warning', text: 'Unmatched chip assignment is disabled in Test Mode Sandbox.' });
      return;
    }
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
    if (testMode) {
      setFeedback({ type: 'warning', text: 'Finish & Publish is blocked while Test Mode is active. Exit Test Mode first.' });
      return;
    }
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
    if (testMode) {
      setFeedback({ type: 'warning', text: 'Republish is blocked while Test Mode is active. Exit Test Mode first.' });
      return;
    }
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
    if (testMode) {
      setFeedback({ type: 'warning', text: 'Reopen is blocked while Test Mode is active.' });
      return;
    }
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
  const preRaceSubTabs = getSubTabsForWorkspace('pre-race', { canPayments: canPaymentsTab, isVirtual: virtualRace });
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

  const persistFixtureRunnerCreate = fixtureRunners
    ? async (newRunner: RunnerProfile) => {
        const nextProfiles = [...runnerProfiles, newRunner];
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
            <img
              src="/assets/racepulse-timing-mark-192.png"
              alt="RacePulse Timing Console"
              width={32}
              height={32}
              className="w-8 h-8 rounded-lg object-contain shrink-0"
            />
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
                ...races.map((item) => ({
                  value: item.id,
                  label: isTestRace(item) ? `[TEST] ${item.name}` : item.name,
                })),
                { value: '', label: 'All race events...' },
              ]}
            />
            {isTestRace(effectiveRace) && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-semibold text-black shrink-0">
                <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Test Race</span>
              </span>
            )}
            <div ref={raceDetailsPopoverRef} className="relative">
              <button
                type="button"
                onClick={() => setShowRaceDetailsPopover((open) => !open)}
                aria-expanded={showRaceDetailsPopover}
                aria-label="Race status and summary"
                className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl border border-white/15 bg-white/10 hover:bg-white/15 text-xs font-semibold text-white/90 transition-colors shrink-0"
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isRaceCompleted
                      ? 'bg-emerald-400'
                      : hasWaveStarted
                        ? 'bg-red-400'
                        : 'bg-sky-400'
                  }`}
                  aria-hidden="true"
                />
                <span>{isRaceCompleted ? 'Completed' : hasWaveStarted ? 'Live' : 'Pre-Race'}</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showRaceDetailsPopover ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              {showRaceDetailsPopover && (
                <div className="fixed left-16 top-16 z-50 w-72 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-2xl p-4 space-y-3 text-[var(--text-primary)]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{effectiveRace.name}</p>
                      <p className="text-xs font-normal text-[var(--text-secondary)]">
                        {effectiveRace.date || 'Date not set'} · {effectiveRace.distances.length} distance{effectiveRace.distances.length === 1 ? '' : 's'}
                      </p>
                    </div>
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-md shrink-0 ${
                      isRaceCompleted
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : hasWaveStarted
                          ? 'bg-red-600/15 text-red-700 dark:text-red-300'
                          : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                    }`}>
                      {isRaceCompleted ? 'Completed' : hasWaveStarted ? 'Live' : 'Pre-Race'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center text-xs font-mono tabular-nums">
                    <div className="glass-inset rounded-lg py-2">
                      <span className="font-sans text-xs text-[var(--text-secondary)] block">Runners</span>
                      <strong>{runnerProfiles.length}</strong>
                    </div>
                    <div className="glass-inset rounded-lg py-2">
                      <span className="font-sans text-xs text-[var(--text-secondary)] block">Checked In</span>
                      <strong>{checkInCount}</strong>
                    </div>
                    <div className="glass-inset rounded-lg py-2">
                      <span className="font-sans text-xs text-[var(--text-secondary)] block">Finished</span>
                      <strong>{finishedCount}</strong>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-default)] text-xs">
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
            <img
              src="/assets/racepulse-timing-mark-192.png"
              alt=""
              aria-hidden="true"
              width={24}
              height={24}
              className="w-6 h-6 rounded-md object-contain shrink-0"
            />
            <span className="text-sm font-semibold text-white truncate">{race.name}</span>
            {isTestRace(effectiveRace) && (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2 py-0.5 text-xs font-semibold text-black shrink-0">
                Test Race
              </span>
            )}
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
            nowMsOverride={testMode ? effectiveNowMs : undefined}
            onOpenRaceStart={() => setMode('rollcall')}
            onQuickStartWave={(waveKey) => { void quickStartWaveFromHeader(waveKey); }}
          />
          {can('timing.scan') && testMode && (
            <button
              type="button"
              onClick={handleToggleTestMode}
              aria-pressed={true}
              title="Exit Practice Mode"
              className="inline-flex items-center gap-1.5 text-xs font-sans font-semibold px-3 min-h-11 rounded-xl border border-amber-400 bg-amber-500 text-black transition-colors shrink-0"
            >
              <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Practice: ON</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowDiagnosticsDrawer(true)}
            onMouseEnter={() => { void loadTechnicalDiagnosticsDrawer(); }}
            onFocus={() => { void loadTechnicalDiagnosticsDrawer(); }}
            aria-label="Open timing tools and diagnostics"
            title="Timing Tools, Spool Transfer, Sandbox & Diagnostics"
            className={`inline-flex items-center gap-2 text-xs font-mono font-semibold px-3 min-h-11 rounded-xl border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
              lanConnected
                ? 'bg-white/10 border-white/15 text-white hover:border-white/35'
                : 'bg-red-500/15 border-red-400/35 text-red-200 hover:bg-red-500/25'
            }`}
          >
            {lanConnected
              ? <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
              : <WifiOff className="w-3.5 h-3.5 text-red-300 shrink-0" aria-hidden="true" />}
            <span>{lanConnected ? 'LAN' : 'Offline'}</span>
            {can('timing.scan') && stationSpoolSummary && stationSpoolSummary.raceId === race.id && stationSpoolSummary.totalCount > 0 && (
              <span className="rounded-md bg-emerald-500/25 border border-emerald-400/40 px-1.5 py-0.5 text-emerald-200 tabular-nums">
                {stationSpoolSummary.totalCount.toLocaleString()}
              </span>
            )}
            {pendingScanCount > 0 && (
              <span className="rounded-md bg-amber-500/25 border border-amber-400/40 px-1.5 py-0.5 text-amber-200 tabular-nums">
                {pendingScanCount}
              </span>
            )}
            <Settings className="w-3.5 h-3.5 text-white/75 shrink-0" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setShowGuideModal(true)}
            onMouseEnter={() => { void loadTimingGuideModal(); }}
            onFocus={() => { void loadTimingGuideModal(); }}
            aria-label="Open Timing Console Guide"
            title="Timing Console Guide (?)"
            className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl border border-white/15 bg-white/10 text-white/90 hover:text-white hover:border-white/35 text-xs font-semibold transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
          >
            <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Guide</span>
          </button>
          {isRaceCompleted ? (
            <>
              <button
                hidden={!can('results.publish')}
                type="button"
                onClick={() => void republishResults()}
                disabled={updatingRaceStatus}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/15 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 transition-colors shrink-0"
              >
                {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />} Republish
              </button>
              <button
                hidden={!can('timing.reopen')}
                type="button"
                onClick={() => void reopenTiming()}
                disabled={updatingRaceStatus}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 transition-colors shrink-0"
              >
                {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Reopen
              </button>
            </>
          ) : (
            <button
              hidden={!can('timing.finish')}
              type="button"
              onClick={() => void finishRace()}
              disabled={updatingRaceStatus || testMode}
              title={testMode ? 'Disabled in Test Mode' : 'Finish race and publish official results'}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-400/40 bg-red-600/20 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-red-200 hover:bg-red-700 hover:text-white disabled:opacity-50 transition-colors shrink-0"
            >
              {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Finish race
            </button>
          )}
        </div>,
        headerCtx.rightSlotEl,
      )}

      {/* Mobile-only compact race switcher & collapsible status controls */}
      <div className="timing-mobile-header lg:hidden glass-panel rounded-2xl p-3 sm:p-4 space-y-2 shrink-0">
        <div className="flex items-center gap-2">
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
              ...races.map((item) => ({
                value: item.id,
                label: isTestRace(item) ? `[TEST] ${item.name}` : item.name,
              })),
              { value: '', label: 'All race events...' },
            ]}
          />
          <button
            type="button"
            onClick={() => setShowGuideModal(true)}
            onMouseEnter={() => { void loadTimingGuideModal(); }}
            onFocus={() => { void loadTimingGuideModal(); }}
            aria-label="Open Timing Console Guide"
            title="Timing Console Guide"
            className="w-11 h-11 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50 flex items-center justify-center transition-colors"
          >
            <BookOpen className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setShowDiagnosticsDrawer(true)}
            onMouseEnter={() => { void loadTechnicalDiagnosticsDrawer(); }}
            onFocus={() => { void loadTechnicalDiagnosticsDrawer(); }}
            aria-label="Open timing tools and diagnostics"
            title="Timing Tools and Diagnostics"
            className="w-11 h-11 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50 flex items-center justify-center transition-colors relative"
          >
            {lanConnected
              ? <Wifi className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              : <WifiOff className="w-4 h-4 text-red-600 dark:text-red-400" aria-hidden="true" />}
          </button>
        </div>

        <button
          type="button"
          onClick={() => setMobileHeaderExpanded((open) => !open)}
          aria-expanded={mobileHeaderExpanded}
          className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text-primary)] transition-colors"
        >
          <span className="flex flex-wrap items-center gap-2 min-w-0">
            <span>Gun Clocks &amp; Race Actions</span>
            <span className={`font-mono px-2 py-0.5 rounded-md border ${
              isRaceCompleted
                ? 'border-emerald-700/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : hasWaveStarted
                  ? 'border-red-700/30 bg-red-600/10 text-red-700 dark:text-red-300'
                  : 'border-sky-700/30 bg-sky-500/10 text-sky-700 dark:text-sky-300'
            }`}>
              {isRaceCompleted ? 'Completed' : hasWaveStarted ? 'Live' : 'Pre-Race'}
            </span>
            {testMode && (
              <span className="font-sans px-2 py-0.5 rounded-md bg-amber-500 text-black font-semibold">
                Practice: ON
              </span>
            )}
            {pendingScanCount > 0 && (
              <span className="font-mono px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-700/35 text-amber-800 dark:text-amber-300 tabular-nums">
                {pendingScanCount} queued
              </span>
            )}
          </span>
          <ChevronDown className={`w-4 h-4 shrink-0 text-[var(--text-secondary)] transition-transform ${mobileHeaderExpanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>

        {mobileHeaderExpanded && (
          <div className="space-y-3 pt-1">
            <GunStartHeaderIndicator
              race={effectiveRace}
              runners={runnerProfiles}
              variant="card"
              autoArmEnabled={autoArmRfidAtTMinus5}
              canStartWave={can('timing.start')}
              nowMsOverride={testMode ? effectiveNowMs : undefined}
              onOpenRaceStart={() => {
                setMobileHeaderExpanded(false);
                setMode('rollcall');
              }}
              onQuickStartWave={(waveKey) => { void quickStartWaveFromHeader(waveKey); }}
            />
            <div className="flex flex-wrap items-center gap-2">
              {can('timing.scan') && (
                <button
                  type="button"
                  onClick={handleToggleTestMode}
                  aria-pressed={testMode}
                  className={`inline-flex items-center justify-center gap-1.5 text-xs font-mono font-semibold px-3 min-h-11 rounded-xl border transition-colors ${
                    testMode
                      ? 'border-amber-600 bg-amber-500 text-black'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{testMode ? 'Practice: ON' : 'Practice Mode'}</span>
                </button>
              )}
              <div className="flex flex-1 flex-wrap items-center gap-2 [&>button]:flex-1">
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
                    disabled={updatingRaceStatus || testMode}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-600/35 bg-red-600/10 px-3 min-h-11 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-50"
                  >
                    {updatingRaceStatus ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Finish race
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 4-Workspace Lifecycle Navigation + Contextual Sub-Tabs */}
      <div className="glass-panel rounded-2xl px-3 py-2 lg:rounded-none lg:border-x-0 lg:border-t-0 lg:border-b lg:border-[var(--border-default)] lg:bg-[var(--surface-card)] lg:shadow-none lg:px-4 lg:py-2 space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-3">
          <div ref={modeRibbonScrollRef} className="w-full racepulse-horizontal-scroll touch-pan-x md:flex-1 md:min-w-0">
            <div role="tablist" aria-label="Race lifecycle workspaces" className="flex min-w-max items-center gap-2 py-0.5">
              {TIMING_WORKSPACES.map(({ id, label, shortLabel }) => {
                const active = activeWorkspace === id;
                const Icon = workspaceIcons[id];
                const showAlertsBadge = id === 'live-timing' && totalExceptionAlerts > 0 && !active;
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
                    onMouseEnter={() => preloadWorkspaceChunk(id, lastPreRaceMode)}
                    onFocus={() => preloadWorkspaceChunk(id, lastPreRaceMode)}
                    className={`flex items-center justify-center md:justify-start gap-2 whitespace-nowrap shrink-0 min-w-11 min-h-11 px-3.5 rounded-xl text-xs font-semibold uppercase tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      active
                        ? 'bg-red-700 text-white shadow-sm'
                        : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="md:hidden">{shortLabel}</span>
                    <span className="hidden md:inline">{label}</span>
                    {showAlertsBadge && (
                      <span className="rounded-full bg-amber-500 text-black px-2 py-0.5 font-mono text-xs font-semibold tabular-nums">
                        {totalExceptionAlerts}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="hidden xl:flex items-center gap-2 text-xs font-mono text-[var(--text-secondary)] tabular-nums shrink-0">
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
            <div role="tablist" aria-label="Before race tools" className="flex min-w-max items-center gap-2">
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
                    onMouseEnter={() => preloadSubTabChunk(key)}
                    onFocus={() => preloadSubTabChunk(key)}
                    className={`flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-10 px-3 rounded-lg border text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      active
                        ? 'border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--surface-card)]'
                        : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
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

      {isTestRace(effectiveRace) && !testMode && (
        <Suspense fallback={null}>
          <TestRaceSimulationBar
            race={effectiveRace}
            runners={effectiveCheckInRunners}
            orderedCheckpoints={orderedCheckpoints}
            busy={testRaceSimBusy}
            canReset={authority || can('timing.reset') || can('timing.correct') || can('race.edit')}
            canToggleLiveHub={can('hub.publish')}
            canManageKits={can('roster.kits')}
            onFireGun={handleFireTestRaceGun}
            onToggleKitClaim={toggleKitClaimFromMobile}
            onSimulateScan={handleSimulateTestRaceScan}
            onSimulateFullRun={handleSimulateTestRaceFullRun}
            onToggleLiveHub={handleToggleTestRaceLiveHub}
            onResetTestRace={handleResetTestRaceSimulation}
          />
        </Suspense>
      )}

      {testMode && (
        <Suspense fallback={null}>
          <SandboxControlBar
            sessionId={sandboxSessionId}
            virtualNowMs={effectiveNowMs}
            speedMultiplier={sandboxSpeedMultiplier}
            onChangeSpeed={(nextSpeed) => {
              sandboxAnchorRealMsRef.current = Date.now();
              setSandboxSpeedMultiplier(nextSpeed);
            }}
            onAdvanceTimeMs={(deltaMs) => setSandboxClockOffsetMs((prev) => prev + deltaMs)}
            onInjectScenario={handleInjectSyntheticScenario}
            onTriggerSimulatedGunStart={handleTriggerSimulatedGunStart}
            onResetSandbox={handleResetSandbox}
            onExitTestMode={handleToggleTestMode}
          />
        </Suspense>
      )}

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
          <Suspense fallback={<ViewLoadingSkeleton label="Loading zone alignment tool" compact />}>
            <ZoneAlignmentPanel raceId={race.id} lanConnected={Boolean(lanConnected)} />
          </Suspense>
        </div>
      )}

      {mode === 'assign' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <Suspense fallback={<ViewLoadingSkeleton label="Loading chip assignment" compact />}>
            <ChipAssignmentPanel
              race={race}
              runnerProfiles={runnerProfiles}
              chipReads={chipReads}
              onPersistRunnerEdit={persistFixtureRunnerEdit}
              onRunnerEditSaved={syncCompletedRaceAfterRunnerEdit}
            />
          </Suspense>
        </div>
      )}

      {mode === 'mobile-checkin' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <Suspense fallback={<ViewLoadingSkeleton label="Loading check-in tracker" compact />}>
            <MobileCheckInPanel
              race={effectiveRace}
              raceId={race.id}
              raceName={race.name}
              raceDistances={race.distances}
              checkpoints={orderedCheckpoints}
              runners={effectiveCheckInRunners}
              chipReads={chipReads}
              checkInCheckpoint={checkInCheckpoint}
              checkedInCount={checkInCount}
              pendingScanCount={pendingScanCount}
              onRetrySync={() => { void retryScanSync(); }}
              raceCompleted={isRaceCompleted}
              checkingBib={mobileCheckInBib}
              claimingKitBib={claimingKitBib}
              kitMode={checkInKitMode}
              onKitModeChange={handleChangeCheckInKitMode}
              feedback={feedback}
              gearPenaltiesByBib={gearPenaltiesByBib}
              onCheckIn={checkInFromMobile}
              onToggleKitClaim={toggleKitClaimFromMobile}
              onUpdateGearPenalty={async (runner, enabled, note, penaltyMinutes) => {
                if (enabled) {
                  await applyGearPenalty(runner.bibNumber, runner, note, checkInCheckpoint?.id, {
                    penaltySeconds: penaltyMinutesToSeconds(penaltyMinutes),
                  });
                } else {
                  await removeGearPenalty(runner.bibNumber, runner);
                }
              }}
              canUndoCheckIn={authority || can('timing.correct')}
              onUndoCheckIn={undoTimingRead}
              onPersistRunnerEdit={persistFixtureRunnerEdit}
              onRunnerEditSaved={syncCompletedRaceAfterRunnerEdit}
              onPersistRunnerCreate={persistFixtureRunnerCreate}
            />
          </Suspense>
        </div>
      )}

      {mode === 'roster' && (
        <Suspense fallback={<ViewLoadingSkeleton label="Loading runner roster" compact />}>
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
        </Suspense>
      )}

      {mode === 'payments' && (can('payment.confirm') || can('revenue.view')) && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <Suspense fallback={<ViewLoadingSkeleton label="Loading payments list" compact />}>
            <PaymentListPanel race={race} runnerProfiles={runnerProfiles} />
          </Suspense>
        </div>
      )}

      {mode === 'rankings' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <Suspense fallback={<ViewLoadingSkeleton label="Loading race rankings" compact />}>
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
              onSetGearPenalty={async (result, note, penaltyMinutes) => {
                await applyGearPenalty(result.bibNumber, result.runnerProfile, note, finishCheckpoint?.id, {
                  penaltySeconds: penaltyMinutesToSeconds(penaltyMinutes),
                });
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
          </Suspense>
        </div>
      )}

      {mode === 'rollcall' && (
        <div className="flex flex-col px-0 py-0 lg:flex-1 lg:min-h-0 lg:p-4 lg:overflow-hidden">
          <Suspense fallback={<ViewLoadingSkeleton label="Loading start roll call" compact />}>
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
              nowMsOverride={testMode ? effectiveNowMs : undefined}
              testMode={testMode}
              initialSettingsWaveKey={requestedWaveSettingsKey}
              onInitialSettingsWaveHandled={() => {
                setRequestedWaveSettingsKey(null);
                onInitialWaveSettingsHandled?.();
              }}
              onOpenStartScanner={openStartScanner}
              onWaveUpdate={applyLocalWaveOverride}
              onSaveWaveTimingSettings={async (waveKey, settings) => {
                if (testMode) {
                  setSandboxWaveTimingSettings((prev) => ({ ...prev, [waveKey]: settings }));
                  void authenticatedFetch(`/api/test-runs/${encodeURIComponent(sandboxSessionId)}/waves`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      raceId: race.id,
                      distance: waveKey,
                      settings,
                    }),
                  }).catch(() => undefined);
                  return;
                }
                const nextMap: Record<string, WaveTimingSettings> = {
                  ...(effectiveRace.waveTimingSettings || {}),
                  [waveKey]: settings,
                };
                setLocalWaveTimingSettings((prev) => ({ ...prev, [waveKey]: settings }));
                void authenticatedFetch('/api/wave-timing-settings', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ raceId: race.id, waveKey, settings }),
                }).catch(() => undefined);
                if (!fixtureRunners) {
                  await updateDoc(doc(db, 'races', race.id), { waveTimingSettings: nextMap });
                }
              }}
              onRecoverStartWindow={recoverStartWindow}
              onManualStartCorral={manualStartCorralRunners}
            />
          </Suspense>
        </div>
      )}

      {mode === 'record' && virtualRace && (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 lg:p-5">
          <VirtualProofsReviewPanel
            race={effectiveRace}
            runners={runnerProfiles}
            proofs={virtualProofs}
            chipReads={chipReads}
            canVerify={can('timing.scan') || can('timing.correct') || can('roster.edit')}
            canPublish={can('results.publish')}
            canFinishRace={can('timing.finish')}
          />
        </div>
      )}

      {mode === 'record' && !virtualRace && (
        <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] lg:grid-rows-[minmax(0,1fr)] gap-3 px-0 py-0 lg:p-4 lg:overflow-hidden">
          {/* Left 64% Desktop / Flow Below Capture on Mobile: Course Progress + Alerts + Feeds / Exceptions */}
          <section className="order-2 lg:order-none lg:col-start-1 lg:row-start-1 flex flex-col gap-3 lg:min-h-0 lg:flex-1">
            {queueError && (
              <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400 glass-inset px-3 py-2 shrink-0">
                {queueError}
              </p>
            )}

            {remainingByCategory.categories.length > 0 && (() => {
              const allCats = remainingByCategory.categories;
              const visibleCats = remainingExpanded ? allCats : allCats.slice(0, 4);
              const hiddenCount = Math.max(0, allCats.length - visibleCats.length);
              return (
                <div
                  aria-label="Remaining runners on course by category"
                  className="glass-panel px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                    <span className="font-sans font-semibold text-[var(--text-primary)]">
                      Remaining on Course
                    </span>
                    <span className="font-semibold text-red-700 dark:text-red-400">
                      {remainingByCategory.totalRemainingOnCourse} left
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      &bull; {remainingByCategory.totalFinished}/{remainingByCategory.totalRegistered} fin
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {visibleCats.map((cat) => (
                      <span
                        key={cat.key}
                        className={`rounded-lg border px-2 py-1 flex items-center gap-1.5 text-xs font-mono tabular-nums ${
                          cat.remainingOnCourse > 0
                            ? 'border-amber-700/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                            : cat.finished > 0 && cat.registered > 0
                              ? 'border-emerald-700/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                              : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
                        }`}
                      >
                        <span className="font-sans font-semibold text-[var(--text-primary)]">{cat.label}</span>
                        <span className="font-semibold">{cat.remainingOnCourse}</span>
                      </span>
                    ))}
                    {allCats.length > 4 && (
                      <button
                        type="button"
                        onClick={() => setRemainingExpanded((prev) => !prev)}
                        className="min-h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/40 transition-colors"
                      >
                        {remainingExpanded ? 'Show less' : `+${hiddenCount} more`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {liveFeedTab === 'live' && totalExceptionAlerts > 0 && (
              <div
                role="status"
                className="rounded-2xl border border-amber-700/40 bg-amber-500/10 px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0"
              >
                <span className="text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {totalExceptionAlerts} exception{totalExceptionAlerts === 1 ? '' : 's'} need review
                    {' '}({sequenceExceptionCount} sequence{unmatchedEpcs.length > 0 ? `, ${unmatchedEpcs.length} unmatched RFID` : ''})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setLiveFeedTab('exceptions');
                    setMobileRecordPane('exceptions');
                  }}
                  onMouseEnter={() => {
                    void loadExceptionsInboxPanel();
                    void loadUnmatchedChipsPanel();
                  }}
                  onFocus={() => {
                    void loadExceptionsInboxPanel();
                    void loadUnmatchedChipsPanel();
                  }}
                  className="min-h-10 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-black text-xs font-semibold transition-colors shrink-0"
                >
                  Review Inbox
                </button>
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

            {/* Desktop xl+ Deck Mode Switcher */}
            <div className="hidden xl:flex items-center justify-between gap-2 shrink-0">
              <div role="tablist" aria-label="Timing deck view" className="flex items-center gap-2">
                <button
                  type="button"
                  role="tab"
                  aria-selected={liveFeedTab === 'live'}
                  onClick={() => setLiveFeedTab('live')}
                  className={`min-h-11 px-4 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition-colors ${
                    liveFeedTab === 'live'
                      ? 'bg-red-700 border-red-700 text-white'
                      : 'bg-[var(--surface-card)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ScanLine className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Live Feeds</span>
                  <span className={`font-mono tabular-nums ${liveFeedTab === 'live' ? 'text-white/80' : 'text-[var(--text-secondary)]'}`}>
                    ({recentReads.length}/{results.length})
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={liveFeedTab === 'exceptions'}
                  onClick={() => setLiveFeedTab('exceptions')}
                  onMouseEnter={() => {
                    void loadExceptionsInboxPanel();
                    void loadUnmatchedChipsPanel();
                  }}
                  onFocus={() => {
                    void loadExceptionsInboxPanel();
                    void loadUnmatchedChipsPanel();
                  }}
                  className={`min-h-11 px-4 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition-colors ${
                    liveFeedTab === 'exceptions'
                      ? 'bg-red-700 border-red-700 text-white'
                      : 'bg-[var(--surface-card)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Exceptions &amp; Unmatched</span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                      totalExceptionAlerts > 0
                        ? (liveFeedTab === 'exceptions' ? 'bg-white text-red-700' : 'bg-amber-500 text-black')
                        : (liveFeedTab === 'exceptions' ? 'bg-white/15 text-white' : 'bg-[var(--surface-inset)] text-[var(--text-secondary)]')
                    }`}
                  >
                    {totalExceptionAlerts}
                  </span>
                </button>
              </div>
              <span className="text-xs text-[var(--text-secondary)]">
                {liveFeedTab === 'live'
                  ? 'Switch times or undo reads on any row.'
                  : 'Approve, backfill, or bind unmatched RFID tags.'}
              </span>
            </div>

            {/* Mobile/Tablet (< xl) 3-tab Deck Switcher */}
            <div className="flex xl:hidden items-center gap-2 shrink-0 overflow-x-auto racepulse-horizontal-scroll" role="tablist" aria-label="Live timing streams">
              <button
                type="button"
                role="tab"
                aria-selected={mobileRecordPane === 'reads'}
                onClick={() => setMobileRecordPane('reads')}
                className={`flex-1 min-w-0 min-h-11 px-2.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  mobileRecordPane === 'reads'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                }`}
              >
                <ScanLine className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">Reads ({recentReads.length})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobileRecordPane === 'results'}
                onClick={() => setMobileRecordPane('results')}
                className={`flex-1 min-w-0 min-h-11 px-2.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  mobileRecordPane === 'results'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                }`}
              >
                <Trophy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">Results ({results.length})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobileRecordPane === 'exceptions'}
                onClick={() => setMobileRecordPane('exceptions')}
                onMouseEnter={() => {
                  void loadExceptionsInboxPanel();
                  void loadUnmatchedChipsPanel();
                }}
                onFocus={() => {
                  void loadExceptionsInboxPanel();
                  void loadUnmatchedChipsPanel();
                }}
                className={`flex-1 min-w-0 min-h-11 px-2.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  mobileRecordPane === 'exceptions'
                    ? 'bg-red-700 border-red-700 text-white'
                    : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">Alerts ({totalExceptionAlerts})</span>
              </button>
            </div>

            <div className="flex flex-col gap-3 lg:flex-1 lg:min-h-0">
              {/* Live Reads + Live Results Grid */}
              <div className={`${liveFeedTab === 'live' ? 'xl:grid' : 'xl:hidden'} ${mobileRecordPane === 'exceptions' ? 'hidden' : 'grid'} grid-cols-1 xl:grid-cols-2 gap-3 lg:flex-1 lg:min-h-0`}>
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
                          className={`flex flex-col xl:flex-row xl:items-center justify-between gap-2 glass-inset px-3 py-2 text-xs ${
                            isSwapSource ? 'border border-red-700 bg-red-500/10' : isSwapTarget ? 'border border-emerald-700/45' : ''
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-semibold text-[var(--text-primary)] shrink-0">#{r.bibNumber}</span>
                              {r.source === 'rfid-bridge' && <Cpu className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-label="RFID scan" />}
                              {r.source === 'gps-checkpoint' && (
                                <span
                                  title={
                                    typeof r.gpsAccuracyM === 'number'
                                      ? `GPS checkpoint trigger (±${Math.round(r.gpsAccuracyM)} m)`
                                      : 'GPS checkpoint trigger'
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-sky-600/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-sky-800 dark:text-sky-300 shrink-0"
                                >
                                  <Navigation className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                  GPS
                                </span>
                              )}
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
                                  className={`min-h-10 rounded-xl border px-2.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-45 flex items-center gap-1 ${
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
                                  className="min-h-10 rounded-xl border border-amber-700/35 bg-amber-500/10 px-2.5 text-xs font-semibold text-amber-800 dark:text-amber-300 transition hover:bg-amber-500 hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 flex items-center gap-1"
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
                      const gpsPassedSplits = r.splits.filter((split) => split.source === 'gps-checkpoint');
                      const missingCheckpoints = orderedCheckpoints
                        .filter((checkpoint, idx) => {
                          const cpKind = checkpointType(checkpoint, idx, orderedCheckpoints.length);
                          if (cpKind === 'checkin' || !checkpointAppliesToDistance(checkpoint, r.runnerProfile?.distance || '')) return false;
                          if (cpKind === 'intermediate' && checkpoint.mandatory === false) return false;
                          return !splitIds.has(checkpoint.id);
                        })
                        .map((checkpoint) => checkpointLabel(checkpoint.id));
                      const anomalies = !r.disqualified ? finisherAnomalyLabels(r) : [];
                      const exceptionCodes = !r.disqualified ? mapSequenceFlagsToAnomalyCodes(r) : [];
                      const busy = busyFinisherBib === r.bibNumber;
                      const candidateFinishReads =
                        !r.disqualified && r.finishTime && finishCheckpoint
                          ? (readsByBibAndCheckpoint.get(`${normalizeScanValue(r.bibNumber)}|${finishCheckpoint.id}`) ?? [])
                          : [];
                      const finishRead =
                        !r.disqualified && r.finishTime && finishCheckpoint
                          ? resolveFinishReadForResult(r, candidateFinishReads, finishCheckpoint.id)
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
                          className={`flex flex-col xl:flex-row xl:items-center justify-between glass-inset px-3 py-2 text-xs gap-2 ${
                            isResultSwapSource
                              ? 'border border-red-700 bg-red-500/10'
                              : isResultSwapTarget
                                ? 'border border-emerald-700/45'
                                : exceptionCodes.length > 0
                                  ? 'border border-amber-700/50 bg-amber-500/10'
                                  : ''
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
                              {gpsPassedSplits.map((split) => (
                                <span
                                  key={`${r.bibNumber}-${split.checkpointId}-gps`}
                                  title={`Passed ${checkpointLabel(split.checkpointId)} via runner GPS at ${formatClockTime(split.timestamp)}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-sky-600/35 bg-sky-500/12 px-1.5 py-0.5 text-xs font-semibold text-sky-800 dark:text-sky-300"
                                >
                                  <Navigation className="w-3 h-3 shrink-0" aria-hidden="true" />
                                  <span>GPS: {checkpointLabel(split.checkpointId)}</span>
                                </span>
                              ))}
                              {r.disqualified && r.dqReason && (
                                <span className="truncate font-semibold text-rose-700 dark:text-rose-400">DQ: {r.dqReason}</span>
                              )}
                              {exceptionCodes.map((code) => (
                                <span
                                  key={code}
                                  title={SEQUENCE_ANOMALY_META[code].description}
                                  className={`text-xs font-sans font-semibold px-2 py-0.5 rounded-full border ${
                                    code === 'OUT_OF_SEQUENCE'
                                      ? 'border-rose-700/40 bg-rose-500/15 text-rose-800 dark:text-rose-300'
                                      : 'border-amber-700/40 bg-amber-500/15 text-amber-900 dark:text-amber-200'
                                  }`}
                                >
                                  {formatSequenceAnomalyLabel(code)}
                                </span>
                              ))}
                              {anomalies.length > 0 && exceptionCodes.length === 0 && (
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
                                  className={`min-h-10 rounded-xl border px-2.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-45 flex items-center gap-1 ${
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
                                  className="min-h-10 rounded-xl border border-emerald-700/35 bg-emerald-500/10 px-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 transition hover:bg-emerald-700 hover:text-white disabled:opacity-50"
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
                                  className="min-h-10 rounded-xl border border-amber-700/35 bg-amber-500/10 px-2.5 text-xs font-semibold text-amber-800 dark:text-amber-300 transition hover:bg-amber-500 hover:text-black disabled:opacity-50"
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

              {/* Exceptions & Unmatched RFID View */}
              <div className={`${liveFeedTab === 'exceptions' ? 'xl:flex' : 'xl:hidden'} ${mobileRecordPane === 'exceptions' ? 'flex' : 'hidden'} flex-col gap-3 lg:flex-1 lg:min-h-0`}>
                {(liveFeedTab === 'exceptions' || mobileRecordPane === 'exceptions') && (
                  <Suspense fallback={<ViewLoadingSkeleton label="Loading exceptions inbox" compact />}>
                    {unmatchedEpcs.length > 0 && (
                      <UnmatchedChipsPanel
                        entries={unmatchedEpcs}
                        runners={runnerProfiles}
                        canAssignChip={can('roster.chips')}
                        onAssignAndRecord={handleAssignAndRecordUnmatched}
                        onDismiss={(entryId) => setUnmatchedEpcs((prev) => prev.filter((item) => item.id !== entryId))}
                      />
                    )}
                    <ExceptionsInboxPanel
                      race={effectiveRace}
                      results={results}
                      hasCheckInCheckpoint={Boolean(checkInCheckpoint)}
                      hasStartCheckpoint={Boolean(startCheckpoint)}
                      disabled={isRaceCompleted}
                      embeddedInTab
                      onApproveWithGunTime={handleApproveExceptionWithGunTime}
                      onBackfillScan={handleBackfillExceptionScan}
                      onMarkDq={disqualifyFinisher}
                    />
                  </Suspense>
                )}
              </div>
            </div>
          </section>

          {/* Right 36% Desktop / Top Mobile: Station Selection & Capture Terminal */}
          <section className="order-1 lg:order-none lg:col-start-2 lg:row-start-1 flex flex-col gap-3 lg:min-h-0 lg:overflow-y-auto">
            {pendingScanCount > 0 && (
              <div className="px-4 py-3 rounded-xl border border-amber-700/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-start gap-2 min-w-0">
                  <WifiOff className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span><strong>{pendingScanCount} scan{pendingScanCount === 1 ? '' : 's'} saved locally.</strong> Draining to database automatically.</span>
                </div>
                <button
                  type="button"
                  onClick={() => { void retryScanSync(); }}
                  className="min-h-10 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shrink-0 transition-colors"
                >
                  Sync now
                </button>
              </div>
            )}

            <div className="glass-panel p-4 space-y-3 shrink-0">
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
                  <span className={`w-1.5 h-1.5 rounded-full ${scanSource === 'keyboard' || (scannerArmed && bridgeEndpointReady) ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-amber-600 dark:bg-amber-400'}`} />
                  {scanSource === 'keyboard' ? 'Keyboard Ready' : scannerArmed && bridgeEndpointReady ? 'RFID Ready' : scannerArmed ? 'RFID Connecting' : 'RFID Paused'}
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {orderedCheckpoints.map((cp, index) => {
                  const phase = checkpointType(cp, index, orderedCheckpoints.length);
                  const phaseLabel =
                    phase === 'checkin'
                      ? 'Check-In'
                      : phase === 'start'
                        ? 'RFID Start'
                        : phase === 'finish'
                          ? 'RFID Finish'
                          : cp.cutoffMinutes
                            ? `${cp.cutoffMinutes}m · GPS/GPX`
                            : 'GPS/GPX';
                  const showPhaseSuffix = cp.label.trim().toLowerCase() !== phaseLabel.trim().toLowerCase();
                  return (
                    <button
                      hidden={!can('timing.scan')}
                      key={cp.id}
                      type="button"
                      onClick={() => { setSelectedCheckpointId(cp.id); setScannerArmed(false); setFeedback(null); }}
                      className={`min-h-11 max-w-full px-3 py-2 rounded-xl border text-xs font-semibold text-left transition-colors flex items-center gap-1.5 ${
                        selectedCheckpointId === cp.id
                          ? 'bg-red-700 border-red-700 text-white shadow-sm'
                          : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="truncate">{cp.label}</span>
                      {showPhaseSuffix && (
                        <span className={`shrink-0 ${selectedCheckpointId === cp.id ? 'text-white/80' : 'text-[var(--text-secondary)]'}`}>({phaseLabel})</span>
                      )}
                      {phase === 'intermediate' && cp.mandatory === false && (
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${selectedCheckpointId === cp.id ? 'bg-white/20 text-white' : 'bg-[var(--surface-card)] text-[var(--text-secondary)]'}`}>
                          Optional
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {selectedCheckpoint && selectedCheckpointType === 'intermediate' && !isRaceCompleted && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-[var(--text-primary)]">{selectedCheckpoint.label}</span>
                    <span className="ml-1.5 text-[var(--text-secondary)]">
                      {selectedCheckpoint.mandatory !== false
                        ? 'Mandatory GPS/GPX checkpoint (RFID scanner applies to Start and Finish only)'
                        : 'Optional GPS/GPX checkpoint (recorded automatically without flagging misses)'}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={selectedCheckpoint.mandatory !== false}
                    onClick={() => void handleToggleCheckpointMandatory(selectedCheckpoint)}
                    className={`min-h-9 shrink-0 rounded-lg border px-3 text-xs font-semibold cursor-pointer transition-colors ${
                      selectedCheckpoint.mandatory !== false
                        ? 'border-red-700/45 bg-red-700/12 text-red-800 dark:text-red-300 hover:bg-red-700/20'
                        : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-600/50'
                    }`}
                  >
                    {selectedCheckpoint.mandatory !== false ? 'Mandatory: ON' : 'Mandatory: OFF'}
                  </button>
                </div>
              )}

              {(effectiveRace.distances || []).some((d) => d.startTime || d.finishTime) && (
                <div className="flex flex-wrap gap-1.5">
                  {[...(effectiveRace.distances || [])]
                    .sort((a, b) => a.km - b.km)
                    .map((d) => {
                      const scheduleLabel = formatDistanceScheduleSummary(d);
                      if (!scheduleLabel) return null;
                      return (
                        <span
                          key={d.id}
                          className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 py-1 text-xs font-mono text-[var(--text-secondary)] tabular-nums"
                        >
                          <strong className="text-[var(--text-primary)]">{d.label}:</strong> {scheduleLabel}
                        </span>
                      );
                    })}
                </div>
              )}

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
                <div className="space-y-2">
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
                  {startCheckpoint && finishCheckpoint && startCheckpoint.id !== finishCheckpoint.id && (
                    <label className="flex items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sharedChuteAutoRoute}
                        onChange={(e) => setSharedChuteAutoRoute(e.target.checked)}
                        className="h-4 w-4 rounded accent-sky-600 shrink-0"
                      />
                      <span className="text-[var(--text-primary)] font-medium">
                        Shared Chute: Auto-route Start vs Finish per runner wave clock
                      </span>
                    </label>
                  )}
                </div>
              )}

              {can('timing.scan') && stationSpoolSummary && stationSpoolSummary.raceId === race.id && (stationSpoolSummary.totalCount > 0 || (stationSpoolSummary.transferredCount ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setAutoLoadSpoolFromStation(stationSpoolSummary.totalCount > 0);
                    setShowSpoolImportModal(true);
                  }}
                  onMouseEnter={() => { void loadSpoolImportModal(); }}
                  onFocus={() => { void loadSpoolImportModal(); }}
                  className={`min-h-11 w-full rounded-xl border px-3 py-2 text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                    stationSpoolSummary.totalCount > 0
                      ? 'border-emerald-700/45 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-emerald-700/40 text-[var(--text-secondary)]'
                  }`}
                >
                  <Database className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate tabular-nums">
                    {stationSpoolSummary.totalCount > 0
                      ? `Transfer ${stationSpoolSummary.totalCount.toLocaleString()} Queued Station Scans`
                      : '0 Queued Station Scans (Transferred)'}
                  </span>
                </button>
              )}

              {(selectedCheckpointType === 'checkin' || selectedCheckpoint?.cutoffMinutes) && (
                <div className="glass-inset px-3 py-2 text-xs space-y-2 tabular-nums">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {selectedCheckpointType === 'checkin' && (
                      <span className="font-semibold text-[var(--text-primary)]">{checkInCount} / {runnerProfiles.length} checked in</span>
                    )}
                    {selectedCheckpoint?.cutoffMinutes && (
                      <span className="font-semibold text-amber-800 dark:text-amber-300">Cutoff: {selectedCheckpoint.cutoffMinutes} min from wave gun</span>
                    )}
                  </div>
                  {checkInDistanceSummaries.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {checkInDistanceSummaries.map((summary) => (
                        <button
                          key={summary.distance}
                          type="button"
                          onClick={() => setMode('mobile-checkin')}
                          onMouseEnter={() => { void loadMobileCheckInPanel(); }}
                          onFocus={() => { void loadMobileCheckInPanel(); }}
                          title="Open Check-In Tracker"
                          className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/40 px-2 py-1 text-xs font-mono font-semibold text-[var(--text-primary)] transition-colors"
                        >
                          {summary.distance}: {summary.checkedIn}/{summary.total}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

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
                    penaltyMinutes={nextScanGearPenaltyMinutes}
                    onCheckedChange={setFlagNextScanGear}
                    onNoteChange={setNextScanGearNote}
                    onPenaltyMinutesChange={setNextScanGearPenaltyMinutes}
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
                    onMouseEnter={() => { void loadQrScannerModal(); }}
                    onFocus={() => { void loadQrScannerModal(); }}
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

              {selectedCheckpointType === 'checkin' && (
                <div className="hidden lg:block pt-3 border-t border-[var(--border-default)] space-y-2">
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
                        const alreadyCheckedIn = checkedInBibSet.has(normalizeScanValue(runner.bibNumber));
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
            </div>
          </section>

          {showScanModal && (
            <Suspense fallback={null}>
              <QrScannerModal
                onClose={() => setShowScanModal(false)}
                onScanSuccess={handleQrScan}
                successMessage={feedback?.type === 'success' ? feedback.text : ''}
                errorMessage={feedback?.type === 'error' ? feedback.text : ''}
                title="Checkpoint Bib Scanner"
                subtitle={`RECORDING AT ${checkpointLabel(selectedCheckpointId).toUpperCase()}`}
                instructions="Scan the runner's race bib QR code to log their time at this checkpoint."
                marshalContext={{
                  race: effectiveRace,
                  raceId: race.id,
                  checkpoints: orderedCheckpoints,
                  activeCheckpointId: selectedCheckpointId,
                  onSelectCheckpoint: (cpId) => {
                    setSelectedCheckpointId(cpId);
                    setScannerArmed(false);
                    setFeedback(null);
                  },
                  runners: runnerProfiles,
                  chipReads,
                  gearPenaltiesByBib,
                  pendingScanCount,
                  onRetrySync: () => { void retryScanSync(); },
                  raceCompleted: isRaceCompleted,
                  canUndo: authority || can('timing.correct'),
                  onUndoRead: undoTimingRead,
                  canEditGearPenalty: (can('timing.scan') || can('timing.correct')) && !isRaceCompleted,
                  onUpdateGearPenalty: async (runner, enabled, note, penaltyMinutes) => {
                    if (enabled) {
                      await applyGearPenalty(runner.bibNumber, runner, note, selectedCheckpointId, {
                        penaltySeconds: penaltyMinutesToSeconds(penaltyMinutes),
                      });
                    } else {
                      await removeGearPenalty(runner.bibNumber, runner);
                    }
                  },
                  canEditRunner: can('roster.edit') || can('roster.bibs'),
                  canEditBib: can('roster.bibs'),
                  canAdvanceBibCounter: can('roster.bibs'),
                  canAddRunner: can('roster.add'),
                  canManageKits: can('roster.kits') && !isRaceCompleted,
                  onToggleKitClaim: toggleKitClaimFromMobile,
                  onPersistRunnerEdit: persistFixtureRunnerEdit,
                  onRunnerEditSaved: syncCompletedRaceAfterRunnerEdit,
                  onPersistRunnerCreate: persistFixtureRunnerCreate,
                  onRecordRunner: async (runner) => handleQrScan(runner.bibNumber),
                }}
              />
            </Suspense>
          )}
        </div>
      )}

      {showSpoolImportModal && (
        <Suspense fallback={null}>
          <SpoolImportModal
            race={effectiveRace}
            checkpoints={orderedCheckpoints}
            initialCheckpointId={selectedCheckpointId}
            runners={runnerProfiles}
            raceRunnerEpcs={raceRunnerEpcs}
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
            onTransferDrainComplete={acknowledgeStationSpoolTransfer}
            onClose={() => {
              setShowSpoolImportModal(false);
              setAutoLoadSpoolFromStation(false);
            }}
          />
        </Suspense>
      )}

      {showDiagnosticsDrawer && (
        <Suspense fallback={null}>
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
            testMode={testMode}
            canToggleTestMode={can('timing.scan')}
            onToggleTestMode={handleToggleTestMode}
            onRetryScanSync={() => { void retryScanSync(); }}
            onOpenSpoolImport={() => {
              const hasStationQueue = Boolean(
                stationSpoolSummary
                && stationSpoolSummary.raceId === race.id
                && (stationSpoolSummary.totalCount > 0 || stationSpoolSummary.serverWalCount > 0),
              );
              setAutoLoadSpoolFromStation(hasStationQueue);
              setShowSpoolImportModal(true);
            }}
            onOpenZoneTest={() => selectMode('zone-test')}
            onOpenGuide={() => setShowGuideModal(true)}
          />
        </Suspense>
      )}

      {showGuideModal && (
        <Suspense fallback={null}>
          <TimingGuideModal
            open={showGuideModal}
            onClose={() => setShowGuideModal(false)}
            activeMode={mode}
            canPayments={canPaymentsTab}
            canScan={can('timing.scan')}
            testMode={testMode}
            onNavigateMode={selectMode}
            onOpenDiagnostics={() => setShowDiagnosticsDrawer(true)}
            onOpenSpoolImport={() => {
              const hasStationQueue = Boolean(
                stationSpoolSummary
                && stationSpoolSummary.raceId === race.id
                && (stationSpoolSummary.totalCount > 0 || stationSpoolSummary.serverWalCount > 0),
              );
              setAutoLoadSpoolFromStation(hasStationQueue);
              setShowSpoolImportModal(true);
            }}
            onToggleTestMode={handleToggleTestMode}
          />
        </Suspense>
      )}
    </div>
  );
}
