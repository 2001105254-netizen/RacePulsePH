import { useAccess, useScopedRaces, authenticatedFetch } from '../lib/access';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, getDoc, onSnapshot, setDoc, updateDoc, deleteField, deleteDoc, getDocs, query, runTransaction, where, writeBatch, type UpdateData } from 'firebase/firestore';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { auth, db } from '../firebase';
import { storage } from '../firebaseStorage';
import { dataUrlToImageBlob, imageExtensionForMime, resizeImageToDataUrl, resizeImageToDataUrlContain } from '../lib/image';
import {
  attachSavedStudioRouteToRace,
  getPublishedCoursesForRace,
  getRouteStoreSnapshot,
  refreshRemotePresets,
  subscribePublishedCatalog,
  subscribeRacePublishedCourses,
  subscribeRouteStore,
  type RouteWorkspaceStore,
} from '../lib/routes/routeStore';
import {
  collectSavedStudioRoutes,
  formatSavedRouteOptionLabel,
  sortSavedRoutesForDistance,
  type SavedStudioRouteOption,
} from '../lib/routes/savedRoutes';
import type { PublishedRaceRoute, RaceRouteCatalogEntry } from '../lib/routes/types';
import { AgeCategory, Checkpoint, CheckpointType, Gender, Race, RaceBibCustomFont, RaceBibFont, RaceBibTemplate, RaceDistance, RaceDistanceCoupon, RaceEntryCategory, RaceMode, RunnerProfile, UserProfile, UserRole } from '../types';
import { isVirtualRace } from '../lib/virtualRace';
import {
  buildCouponBatchOperations,
  computeFixedCouponTotals,
  pesosToCentavos,
  validateDistanceCouponDrafts,
  type DistanceCouponDraft,
} from '../lib/coupons';
import { entryCategoryLabels, parseFreeSlotNames, raceEntryCategories } from '../lib/raceEntry';
import {
  MAX_REGISTRATION_REDIRECT_URL_LENGTH,
  RACE_SETUP_OPERATIONAL_KEYS,
  buildRaceSetupUpdatePatch,
  getRaceRegistrationRedirectUrl,
  validateRegistrationRedirectConfig,
} from '../lib/raceRegistration';
import { FreeSlotName } from './ui/FreeSlotName';
import { generateRunnerRosterPdf } from '../lib/runnerReport';
import { generateRaceBibsPdf } from '../lib/raceBibPdf';
import { hasRaceBibTemplate } from '../lib/raceBib';
import {
  computeCutoffMinutesFromTimes,
  formatDistanceClockTime,
  formatDurationHoursMinutes,
  isOvernightDistanceWindow,
  isValidClockTimeHm,
} from '../lib/distanceSchedule';
import { ensureRaceBibCustomFont, raceBibFontFamily } from '../lib/raceBibFont';
import { canDeleteTestRace, isTestRace as isTestRaceDoc, resolveAssignedTestRunnerUid } from '../lib/raceModes';
import { deleteTestRace, removeSeededTestRaceRunnerIfUnused, seedTestRaceRunner } from '../lib/testRaceSeed';
import { AccountRequestError, searchRunnerFriends } from '../lib/accountSecurity';
import { useAndroidBackHandler } from '../lib/capacitorAndroid';
import { useFormDraft } from '../hooks/useFormDraft';
import { AdminPageHeader, AdminPageShell } from './admin/AdminPageChrome';
import { DatePicker } from './ui/DatePicker';
import DialogSurface from './ui/DialogSurface';
import DraftStatusBanner from './ui/DraftStatusBanner';
import { useFeedback } from './ui/FeedbackProvider';
import { Select, type SelectBadgeTone, type SelectOption } from './ui/Select';
import { QRCodeSVG } from 'qrcode.react';
import { Flag, Trash2, Plus, Save, Pencil, RefreshCw, Users2, FileDown, ImagePlus, X, QrCode, Copy, Download, MapPinned, Search, Upload, Eye, UserCheck, Tag, ExternalLink, Camera, Radio } from 'lucide-react';

interface CheckpointDraft {
  routeCheckpoint?: Checkpoint['routeCheckpoint'];
  id: string;
  label: string;
  type: CheckpointType;
  mandatory: boolean;
  cutoffMinutes: string;
}

const SETUP_SECTIONS = [
  { id: 'details', title: 'Event details', description: 'Name, date, visibility and organizer team.' },
  { id: 'distances', title: 'Distances & categories', description: 'Distances, prices, wave schedules, cutoffs and awards.' },
  { id: 'courses', title: 'Courses & checkpoints', description: 'Publish a GPX course for each distance and manage race timing gates.' },
  { id: 'registration', title: 'Registration & payment', description: 'Registration availability, links and payment methods.' },
  { id: 'artwork', title: 'Poster & inclusions', description: 'Event artwork, race kits and inclusions.' },
  { id: 'bibs', title: 'Bib designs', description: 'Default, distance and entry-category bib templates.' },
] as const;
type SetupSectionId = typeof SETUP_SECTIONS[number]['id'];

function SetupSection({ id, active, children }: { id: SetupSectionId; active: SetupSectionId; children: React.ReactNode }) {
  return <div data-setup-section={id} hidden={active !== id} className="min-w-0 space-y-4">{children}</div>;
}

function checkpointDraft(cp: Checkpoint, index: number, total: number): CheckpointDraft {
  return { id: cp.id, label: cp.label, type: cp.type || (index === 0 ? 'start' : index === total - 1 ? 'finish' : 'intermediate'), mandatory: cp.mandatory !== false, cutoffMinutes: cp.cutoffMinutes ? String(cp.cutoffMinutes) : '', ...(cp.routeCheckpoint ? { routeCheckpoint: cp.routeCheckpoint } : {}) };
}

function mergeRouteCheckpointDrafts(drafts: CheckpointDraft[], checkpoints: Checkpoint[], baseline: Checkpoint[] = []): CheckpointDraft[] {
  const ordered = [...checkpoints].sort((a, b) => a.order - b.order);
  const byId = new Map(drafts.map((cp) => [cp.id, cp]));
  const routeRows = ordered.filter((cp) => cp.routeCheckpoint).map((cp) => {
    const current = checkpointDraft(cp, 0, 3);
    const local = byId.get(cp.id);
    const previous = baseline.find((item) => item.id === cp.id);
    return local && previous ? { ...current, mandatory: local.mandatory !== (previous.mandatory !== false) ? local.mandatory : current.mandatory, cutoffMinutes: local.cutoffMinutes !== (previous.cutoffMinutes ? String(previous.cutoffMinutes) : '') ? local.cutoffMinutes : current.cutoffMinutes } : current;
  });
  const routeById = new Map(routeRows.map((cp) => [cp.id, cp]));
  const currentIds = new Set(ordered.map((cp) => cp.id));
  const merged = ordered.flatMap((cp) => {
    const row = routeById.get(cp.id) || byId.get(cp.id) || (!baseline.some((item) => item.id === cp.id) ? checkpointDraft(cp, ordered.indexOf(cp), ordered.length) : undefined);
    return row ? [row] : [];
  });
  const newManual = drafts.filter((cp) => !cp.routeCheckpoint && !currentIds.has(cp.id));
  const finishIndex = merged.findIndex((cp) => cp.type === 'finish');
  return finishIndex < 0 ? [...merged, ...newManual] : [...merged.slice(0, finishIndex), ...newManual, ...merged.slice(finishIndex)];
}

function emptyCheckpointDrafts(): CheckpointDraft[] {
  return [
    { id: 'checkin', label: 'Check-In', type: 'checkin', mandatory: false, cutoffMinutes: '' },
    { id: 'start', label: 'Start', type: 'start', mandatory: true, cutoffMinutes: '' },
    { id: 'finish', label: 'Finish', type: 'finish', mandatory: true, cutoffMinutes: '' },
  ];
}

interface AgeCategoryDraft {
  id: string;
  gender: Gender;
  minAge: number;
  maxAge: number;
  // The gender is prepended automatically, e.g. “Male 20 & Below”.
  labelSuffix: string;
}

function draftToAgeCategory(d: AgeCategoryDraft): AgeCategory {
  const genderLabel = d.gender === 'male' ? 'Male' : 'Female';
  const rangeLabel = d.labelSuffix.trim() || `${d.minAge}-${d.maxAge}`;
  return { id: d.id, gender: d.gender, minAge: d.minAge, maxAge: d.maxAge, label: `${genderLabel} ${rangeLabel}` };
}

function ageCategoryLabelSuffix(category: AgeCategory): string {
  return category.label.replace(/^(Male|Female)\s+/i, '') || `${category.minAge}-${category.maxAge}`;
}

interface DistanceDraft {
  id: string;
  km: number;
  price: number;
  startTime: string;
  finishTime: string;
  cutoffMinutes: string;
  coupons: DistanceCouponDraft[];
}

function draftToDistance(d: DistanceDraft): RaceDistance {
  const startTime = d.startTime.trim();
  const finishTime = d.finishTime.trim();
  const hasValidStart = isValidClockTimeHm(startTime);
  const hasValidFinish = isValidClockTimeHm(finishTime);
  const explicitCutoff = Number(d.cutoffMinutes);
  const derivedCutoff = hasValidStart && hasValidFinish
    ? computeCutoffMinutesFromTimes(startTime, finishTime)
    : undefined;
  const resolvedCutoff = d.cutoffMinutes.trim() && Number.isFinite(explicitCutoff) && explicitCutoff > 0
    ? Math.round(explicitCutoff)
    : derivedCutoff;
  const hasActiveCoupons = (d.coupons || []).some((coupon) => coupon.active && coupon.code.trim().length >= 3);
  return {
    id: d.id,
    km: d.km,
    price: d.price,
    label: `${d.km}K`,
    ...(hasActiveCoupons ? { hasCoupons: true } : {}),
    ...(hasValidStart ? { startTime } : {}),
    ...(hasValidFinish ? { finishTime } : {}),
    ...(resolvedCutoff !== undefined && resolvedCutoff > 0 ? { cutoffMinutes: resolvedCutoff } : {}),
  };
}

interface InclusionDraft {
  id: string;
  text: string;
}

function formatPriceRange(distances: RaceDistance[] | undefined): string {
  if (!distances || distances.length === 0) return 'No pricing set';
  const prices = distances.map((d) => d.price || 0);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return min === max ? `₱${min.toFixed(0)}` : `₱${min.toFixed(0)}-₱${max.toFixed(0)}`;
}

function freeSlotCounterId(raceId: string, distanceLabel: string, entryCategory: RaceEntryCategory): string {
  // Free slots intentionally share the matching category counter with normal
  // registrations. That keeps Solo, Duo, Trio, and Group bibs unique.
  return `${raceId}_${distanceLabel}_${entryCategory}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

function normalizeBib(value: string): string {
  return value.trim().replace(/^#\s*/, '').replace(/\s+/g, '').toUpperCase();
}

async function reserveFreeSlotBibs(race: Race, distance: RaceDistance, entryCategory: RaceEntryCategory, count: number, usedBibs: Set<string>): Promise<string[]> {
  const counterRef = doc(db, 'bibCounters', freeSlotCounterId(race.id, distance.label, entryCategory));
  return runTransaction(db, async (transaction) => {
    const counter = await transaction.get(counterRef);
    let sequence = Number(counter.exists() ? counter.data().count : 0) || 0;
    const bibs: string[] = [];
    while (bibs.length < count) {
      sequence += 1;
      const suffix = entryCategory === 'duo' ? 'D' : entryCategory === 'trio' ? 'T' : entryCategory === 'group' ? 'G' : '';
      const prefix = suffix ? `${distance.km}-${suffix}` : String(distance.km);
      const bib = `${prefix}-${String(sequence).padStart(3, '0')}`;
      if (!usedBibs.has(normalizeBib(bib))) {
        usedBibs.add(normalizeBib(bib));
        bibs.push(bib);
      }
    }
    transaction.set(counterRef, { count: sequence, raceId: race.id });
    return bibs;
  });
}

export interface RaceSetupLaunchRequest {
  mode: 'create' | 'edit';
  raceId?: string;
  nonce: number;
}

interface RaceSetupDraftData {
  name: string;
  date: string;
  raceMode: RaceMode;
  virtualWindowStart: string;
  virtualWindowEnd: string;
  registrationOpen: boolean;
  registrationCloseDate: string;
  registrationRedirectEnabled: boolean;
  registrationRedirectUrl: string;
  isMysteryRace: boolean;
  isTestRace: boolean;
  testRunnerUid: string;
  onlinePaymentEnabled: boolean;
  paymentFeeMode: 'absorbed' | 'passed_on';
  manualPaymentEnabled: boolean;
  manualPaymentInstructions: string;
  manualPaymentQrImage: string;
  organizerIds: string[];
  checkpoints: CheckpointDraft[];
  ageCategories: AgeCategoryDraft[];
  youngestRunnerAwardEnabled: boolean;
  oldestRunnerAwardEnabled: boolean;
  penaltyAffectsCutoff: boolean;
  distances: DistanceDraft[];
  entryCategories: RaceEntryCategory[];
  inclusions: InclusionDraft[];
  posterImage: string;
  routeGpxUrl: string;
  routeGpxFileName: string;
  inclusionImage: string;
  raceBibTemplateImage: string;
  raceBibTemplatesByDistance: Record<string, RaceBibTemplate>;
  raceBibTemplatesByEntryCategory: Partial<Record<RaceEntryCategory, RaceBibTemplate>>;
  raceBibCustomFont?: RaceBibCustomFont;
  bibNumberX: number;
  bibNumberY: number;
  showRaffleNumber: boolean;
  showQrCode: boolean;
  raffleNumberX: number;
  raffleNumberY: number;
  raffleNumberSize: number;
  raffleNumberColor: string;
  raffleNumberStrokeColor: string;
  raffleNumberStrokeWidth: number;
  raffleNumberFont: RaceBibFont;
  qrCodeX: number;
  qrCodeY: number;
  qrCodeSize: number;
  runnerNameX: number;
  runnerNameY: number;
  bibNumberSize: number;
  runnerNameSize: number;
  bibNumberColor: string;
  runnerNameColor: string;
  bibNumberStrokeColor: string;
  runnerNameStrokeColor: string;
  bibNumberStrokeWidth: number;
  runnerNameStrokeWidth: number;
  bibNumberFont: RaceBibFont;
  runnerNameFont: RaceBibFont;
}

interface RaceSetupPanelProps {
  uid: string;
  actorDisplayName?: string;
  // Admin sees/edits every organizer's races; an Organizer only sees/edits their own.
  canSeeAllRaces: boolean;
  canDeleteRaces: boolean;
  launchRequest?: RaceSetupLaunchRequest | null;
  fixtureRaces?: Race[];
  onSimulateRunnerPage?: (race: Race) => void;
}

interface ResolvedTestRunnerAccount {
  uid: string;
  displayName: string;
  email?: string;
  username?: string;
  role?: UserRole;
}

function testRunnerRoleBadge(role?: UserRole): { badge?: string; badgeTone?: SelectBadgeTone } {
  switch (role) {
    case 'superadmin':
      return { badge: 'Super Admin', badgeTone: 'danger' };
    case 'admin':
      return { badge: 'Admin', badgeTone: 'warning' };
    case 'organizer':
      return { badge: 'Organizer', badgeTone: 'info' };
    case 'runner':
      return { badge: 'Runner', badgeTone: 'success' };
    default:
      return {};
  }
}

// Shared by both the Admin "Race Setup" tab and the Organizer dashboard - organizers
// need to be able to stand up a race day-of without waiting on an Admin.
export default function RaceSetupPanel({ uid, actorDisplayName, canSeeAllRaces, canDeleteRaces, launchRequest, fixtureRaces, onSimulateRunnerPage }: RaceSetupPanelProps) {
  const { can, inScope, authority, role, version } = useAccess();
  const { confirm, notify } = useFeedback();
  // `profile.uid` comes from Firestore and can be stale on older accounts.
  // Storage rules always compare against Firebase Auth's real UID, so never
  // build an upload path from a profile field alone.
  const actorUid = auth.currentUser?.uid || uid;
  const isE2e = import.meta.env.DEV && uid.startsWith('e2e-');
  const settingsAllowed = ['race.edit','race.categories','race.registration','race.artwork','race.bibs','race.team','payment.configure'].some(can);
  const scopedRaces = useScopedRaces(!fixtureRaces && !isE2e);
  const races = fixtureRaces ?? scopedRaces;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeSetupSection, setActiveSetupSection] = useState<SetupSectionId>('details');
  const setupNavigationRef = useRef<HTMLElement>(null);
  const goToSetupSection = (id: SetupSectionId) => {
    setActiveSetupSection(id);
    requestAnimationFrame(() => setupNavigationRef.current?.scrollIntoView({ block: 'start' }));
  };
  const [deletingRaceId, setDeletingRaceId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [raceMode, setRaceMode] = useState<RaceMode>('onsite');
  const [virtualWindowStart, setVirtualWindowStart] = useState('');
  const [virtualWindowEnd, setVirtualWindowEnd] = useState('');
  const [registrationOpen, setRegistrationOpen] = useState(true);
  const [registrationCloseDate, setRegistrationCloseDate] = useState('');
  const [registrationRedirectEnabled, setRegistrationRedirectEnabled] = useState(false);
  const [registrationRedirectUrl, setRegistrationRedirectUrl] = useState('');
  const [redirectUrlTouched, setRedirectUrlTouched] = useState(false);
  const [isMysteryRace, setIsMysteryRace] = useState(false);
  const [isTestRace, setIsTestRace] = useState(false);
  const [testRunnerUid, setTestRunnerUid] = useState('');
  const [assignableUsers, setAssignableUsers] = useState<UserProfile[]>([]);
  const [testRunnerSearchQuery, setTestRunnerSearchQuery] = useState('');
  const [testRunnerSearchBusy, setTestRunnerSearchBusy] = useState(false);
  const [testRunnerSearchError, setTestRunnerSearchError] = useState('');
  const [testRunnerSearchResults, setTestRunnerSearchResults] = useState<ResolvedTestRunnerAccount[]>([]);
  const [resolvedTestRunners, setResolvedTestRunners] = useState<Record<string, ResolvedTestRunnerAccount>>({});
  const canViewUsers = authority || can('users.view');
  const [onlinePaymentEnabled, setOnlinePaymentEnabled] = useState(false);
  const [paymentFeeMode, setPaymentFeeMode] = useState<'absorbed' | 'passed_on'>('absorbed');
  const [manualPaymentEnabled, setManualPaymentEnabled] = useState(false);
  const [manualPaymentInstructions, setManualPaymentInstructions] = useState('');
  const [manualPaymentQrImage, setManualPaymentQrImage] = useState('');
  const [manualPaymentQrUploading, setManualPaymentQrUploading] = useState(false);
  const [organizerIds, setOrganizerIds] = useState<string[]>([]);
  const [approvedOrganizers, setApprovedOrganizers] = useState<UserProfile[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointDraft[]>(emptyCheckpointDrafts());
  const checkpointBaselineRef = useRef<Checkpoint[]>([]);
  const editedRaceCheckpoints = races.find((race) => race.id === editingId)?.checkpoints;
  useEffect(() => {
    if (!editingId || !editedRaceCheckpoints) return;
    const baseline = checkpointBaselineRef.current;
    checkpointBaselineRef.current = editedRaceCheckpoints;
    setCheckpoints((previous) => {
      const next = mergeRouteCheckpointDrafts(previous, editedRaceCheckpoints, baseline);
      return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
    });
  }, [editingId, editedRaceCheckpoints]);
  const [ageCategories, setAgeCategories] = useState<AgeCategoryDraft[]>([]);
  const [youngestRunnerAwardEnabled, setYoungestRunnerAwardEnabled] = useState(false);
  const [oldestRunnerAwardEnabled, setOldestRunnerAwardEnabled] = useState(false);
  const [penaltyAffectsCutoff, setPenaltyAffectsCutoff] = useState(false);
  const [distances, setDistances] = useState<DistanceDraft[]>([]);
  const [expandedCouponDistanceIds, setExpandedCouponDistanceIds] = useState<Record<string, boolean>>({});
  const [loadedCoupons, setLoadedCoupons] = useState<RaceDistanceCoupon[]>([]);
  const [couponsLoading, setCouponsLoading] = useState(false);
  const [entryCategories, setEntryCategories] = useState<RaceEntryCategory[]>(['solo']);
  const [inclusions, setInclusions] = useState<InclusionDraft[]>([]);
  const [posterImage, setPosterImage] = useState('');
  const [posterUploading, setPosterUploading] = useState(false);
  const [routeGpxUrl, setRouteGpxUrl] = useState('');
  const [routeGpxFileName, setRouteGpxFileName] = useState('');
  const [routeGpxFile, setRouteGpxFile] = useState<File | null>(null);
  const [inclusionImage, setInclusionImage] = useState('');
  const [inclusionUploading, setInclusionUploading] = useState(false);
  const [raceBibTemplateImage, setRaceBibTemplateImage] = useState('');
  const [raceBibTemplatesByDistance, setRaceBibTemplatesByDistance] = useState<Record<string, RaceBibTemplate>>({});
  const [raceBibTemplatesByEntryCategory, setRaceBibTemplatesByEntryCategory] = useState<Partial<Record<RaceEntryCategory, RaceBibTemplate>>>({});
  const [raceBibUploading, setRaceBibUploading] = useState(false);
  const [raceBibCustomFont, setRaceBibCustomFont] = useState<RaceBibCustomFont | undefined>(undefined);
  const [raceBibFontUploading, setRaceBibFontUploading] = useState(false);
  const [bibNumberX, setBibNumberX] = useState(50);
  const [bibNumberY, setBibNumberY] = useState(48);
  const [showRaffleNumber, setShowRaffleNumber] = useState(false);
  const [showQrCode, setShowQrCode] = useState(false);
  const [raffleNumberX, setRaffleNumberX] = useState(50);
  const [raffleNumberY, setRaffleNumberY] = useState(88);
  const [raffleNumberSize, setRaffleNumberSize] = useState(7);
  const [raffleNumberColor, setRaffleNumberColor] = useState('#FFFFFF');
  const [raffleNumberStrokeColor, setRaffleNumberStrokeColor] = useState('#000000');
  const [raffleNumberStrokeWidth, setRaffleNumberStrokeWidth] = useState(0);
  const [raffleNumberFont, setRaffleNumberFont] = useState<RaceBibFont>('mono');
  const [qrCodeX, setQrCodeX] = useState(90);
  const [qrCodeY, setQrCodeY] = useState(84);
  const [qrCodeSize, setQrCodeSize] = useState(14);
  const [runnerNameX, setRunnerNameX] = useState(50);
  const [runnerNameY, setRunnerNameY] = useState(70);
  const [bibNumberSize, setBibNumberSize] = useState(12);
  const [runnerNameSize, setRunnerNameSize] = useState(5);
  const [bibNumberColor, setBibNumberColor] = useState('#FFFFFF');
  const [runnerNameColor, setRunnerNameColor] = useState('#FFFFFF');
  const [bibNumberStrokeColor, setBibNumberStrokeColor] = useState('#000000');
  const [runnerNameStrokeColor, setRunnerNameStrokeColor] = useState('#000000');
  const [bibNumberStrokeWidth, setBibNumberStrokeWidth] = useState(0);
  const [runnerNameStrokeWidth, setRunnerNameStrokeWidth] = useState(0);
  const [bibNumberFont, setBibNumberFont] = useState<RaceBibFont>('mono');
  const [runnerNameFont, setRunnerNameFont] = useState<RaceBibFont>('display');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reportBusyRaceId, setReportBusyRaceId] = useState<string | null>(null);
  const [raceBibPdfBusyRaceId, setRaceBibPdfBusyRaceId] = useState<string | null>(null);
  const [seedingRaceId, setSeedingRaceId] = useState<string | null>(null);
  const [bibDownloadRace, setBibDownloadRace] = useState<Race | null>(null);
  const [qrRace, setQrRace] = useState<Race | null>(null);
  const [freeSlotRace, setFreeSlotRace] = useState<Race | null>(null);
  const [attachedCourses, setAttachedCourses] = useState<PublishedRaceRoute[]>([]);
  const [routeStoreState, setRouteStoreState] = useState<RouteWorkspaceStore>(() => getRouteStoreSnapshot());
  const [publishedCatalog, setPublishedCatalog] = useState<RaceRouteCatalogEntry[]>([]);
  const [selectedSavedRouteByDistance, setSelectedSavedRouteByDistance] = useState<Record<string, string>>({});
  const [pendingCourseAttachments, setPendingCourseAttachments] = useState<Record<string, string>>({});
  const [replacingCourseDistanceId, setReplacingCourseDistanceId] = useState<string | null>(null);
  const [attachingDistanceId, setAttachingDistanceId] = useState<string | null>(null);
  const [courseFreezeReason, setCourseFreezeReason] = useState('');
  const [raceSearch, setRaceSearch] = useState('');

  const setupSnapshot = useMemo<RaceSetupDraftData>(
    () => ({
      name,
      date,
      raceMode,
      virtualWindowStart,
      virtualWindowEnd,
      registrationOpen,
      registrationCloseDate,
      registrationRedirectEnabled,
      registrationRedirectUrl,
      isMysteryRace,
      isTestRace,
      testRunnerUid,
      onlinePaymentEnabled,
      paymentFeeMode,
      manualPaymentEnabled,
      manualPaymentInstructions,
      manualPaymentQrImage,
      organizerIds,
      checkpoints,
      ageCategories,
      youngestRunnerAwardEnabled,
      oldestRunnerAwardEnabled,
      penaltyAffectsCutoff,
      distances,
      entryCategories,
      inclusions,
      posterImage,
      routeGpxUrl,
      routeGpxFileName,
      inclusionImage,
      raceBibTemplateImage,
      raceBibTemplatesByDistance,
      raceBibTemplatesByEntryCategory,
      raceBibCustomFont,
      bibNumberX,
      bibNumberY,
      showRaffleNumber,
      showQrCode,
      raffleNumberX,
      raffleNumberY,
      raffleNumberSize,
      raffleNumberColor,
      raffleNumberStrokeColor,
      raffleNumberStrokeWidth,
      raffleNumberFont,
      qrCodeX,
      qrCodeY,
      qrCodeSize,
      runnerNameX,
      runnerNameY,
      bibNumberSize,
      runnerNameSize,
      bibNumberColor,
      runnerNameColor,
      bibNumberStrokeColor,
      runnerNameStrokeColor,
      bibNumberStrokeWidth,
      runnerNameStrokeWidth,
      bibNumberFont,
      runnerNameFont,
    }),
    [
      name,
      date,
      raceMode,
      virtualWindowStart,
      virtualWindowEnd,
      registrationOpen,
      registrationCloseDate,
      registrationRedirectEnabled,
      registrationRedirectUrl,
      isMysteryRace,
      isTestRace,
      testRunnerUid,
      onlinePaymentEnabled,
      paymentFeeMode,
      manualPaymentEnabled,
      manualPaymentInstructions,
      manualPaymentQrImage,
      organizerIds,
      checkpoints,
      ageCategories,
      youngestRunnerAwardEnabled,
      oldestRunnerAwardEnabled,
      penaltyAffectsCutoff,
      distances,
      entryCategories,
      inclusions,
      posterImage,
      routeGpxUrl,
      routeGpxFileName,
      inclusionImage,
      raceBibTemplateImage,
      raceBibTemplatesByDistance,
      raceBibTemplatesByEntryCategory,
      raceBibCustomFont,
      bibNumberX,
      bibNumberY,
      showRaffleNumber,
      showQrCode,
      raffleNumberX,
      raffleNumberY,
      raffleNumberSize,
      raffleNumberColor,
      raffleNumberStrokeColor,
      raffleNumberStrokeWidth,
      raffleNumberFont,
      qrCodeX,
      qrCodeY,
      qrCodeSize,
      runnerNameX,
      runnerNameY,
      bibNumberSize,
      runnerNameSize,
      bibNumberColor,
      runnerNameColor,
      bibNumberStrokeColor,
      runnerNameStrokeColor,
      bibNumberStrokeWidth,
      runnerNameStrokeWidth,
      bibNumberFont,
      runnerNameFont,
    ],
  );
  const [cleanSnapshotJson, setCleanSnapshotJson] = useState<string>(() => JSON.stringify(setupSnapshot));
  const isRaceDraftDirty = useMemo(
    () => JSON.stringify(setupSnapshot) !== cleanSnapshotJson,
    [setupSnapshot, cleanSnapshotJson],
  );
  const isRaceDraftDirtyRef = useRef(isRaceDraftDirty);
  isRaceDraftDirtyRef.current = isRaceDraftDirty;
  const setupSnapshotRef = useRef(setupSnapshot);
  setupSnapshotRef.current = setupSnapshot;
  const canEditSetup = editingId ? settingsAllowed : can('race.create');
  const raceSetupDraft = useFormDraft<RaceSetupDraftData>({
    uid: actorUid,
    scope: 'race-setup',
    entityKey: editingId || 'new',
    data: setupSnapshot,
    isDirty: canEditSetup && isRaceDraftDirty,
    label: name.trim() || (editingId ? editingId : 'New race'),
    enabled: canEditSetup,
    onRestore: (restored) => {
      setName(restored.name ?? '');
      setDate(restored.date || new Date().toISOString().slice(0, 10));
      setRaceMode(restored.raceMode === 'virtual' ? 'virtual' : 'onsite');
      setVirtualWindowStart(restored.virtualWindowStart ?? '');
      setVirtualWindowEnd(restored.virtualWindowEnd ?? '');
      setRegistrationOpen(restored.registrationOpen !== false);
      setRegistrationCloseDate(restored.registrationCloseDate ?? '');
      setRegistrationRedirectEnabled(restored.registrationRedirectEnabled === true);
      setRegistrationRedirectUrl(restored.registrationRedirectUrl ?? '');
      setRedirectUrlTouched(false);
      setIsMysteryRace(restored.isMysteryRace === true);
      setIsTestRace(restored.isTestRace === true);
      setTestRunnerUid(typeof restored.testRunnerUid === 'string' ? restored.testRunnerUid : '');
      setOnlinePaymentEnabled(restored.onlinePaymentEnabled === true);
      setPaymentFeeMode(restored.paymentFeeMode || 'absorbed');
      setManualPaymentEnabled(restored.manualPaymentEnabled === true);
      setManualPaymentInstructions(restored.manualPaymentInstructions ?? '');
      setManualPaymentQrImage(restored.manualPaymentQrImage ?? '');
      setOrganizerIds(Array.isArray(restored.organizerIds) ? restored.organizerIds : []);
      setCheckpoints(
        Array.isArray(restored.checkpoints) && restored.checkpoints.length >= 2
          ? restored.checkpoints.map((cp) => ({
              ...cp,
              mandatory: cp.mandatory !== false,
            }))
          : emptyCheckpointDrafts(),
      );
      setAgeCategories(Array.isArray(restored.ageCategories) ? restored.ageCategories : []);
      setYoungestRunnerAwardEnabled(restored.youngestRunnerAwardEnabled === true);
      setOldestRunnerAwardEnabled(restored.oldestRunnerAwardEnabled === true);
      setPenaltyAffectsCutoff(restored.penaltyAffectsCutoff === true);
      setDistances(
        Array.isArray(restored.distances)
          ? restored.distances.map((d) => ({
              ...d,
              startTime: typeof d.startTime === 'string' ? d.startTime : '',
              finishTime: typeof d.finishTime === 'string' ? d.finishTime : '',
              cutoffMinutes: typeof d.cutoffMinutes === 'string' ? d.cutoffMinutes : '',
              coupons: Array.isArray(d.coupons)
                ? d.coupons.map((c) => ({
                    id: c.id || `cpn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    code: typeof c.code === 'string' ? c.code : '',
                    discountAmount: typeof c.discountAmount === 'string' ? c.discountAmount : String(c.discountAmount ?? ''),
                    maxUses: typeof c.maxUses === 'string' ? c.maxUses : '',
                    expiresAt: typeof c.expiresAt === 'string' ? c.expiresAt : '',
                    active: c.active !== false,
                    ...(typeof c.usedCount === 'number' ? { usedCount: c.usedCount } : {}),
                    ...(typeof c.savedDocId === 'string' ? { savedDocId: c.savedDocId } : {}),
                  }))
                : [],
            }))
          : [],
      );
      setEntryCategories(
        Array.isArray(restored.entryCategories) && restored.entryCategories.length > 0
          ? restored.entryCategories
          : ['solo'],
      );
      setInclusions(Array.isArray(restored.inclusions) ? restored.inclusions : []);
      setPosterImage(restored.posterImage ?? '');
      setRouteGpxUrl(restored.routeGpxUrl ?? '');
      setRouteGpxFileName(restored.routeGpxFileName ?? '');
      setInclusionImage(restored.inclusionImage ?? '');
      setRaceBibTemplateImage(restored.raceBibTemplateImage ?? '');
      setRaceBibTemplatesByDistance(restored.raceBibTemplatesByDistance ?? {});
      setRaceBibTemplatesByEntryCategory(restored.raceBibTemplatesByEntryCategory ?? {});
      setRaceBibCustomFont(restored.raceBibCustomFont);
      setBibNumberX(restored.bibNumberX ?? 50);
      setBibNumberY(restored.bibNumberY ?? 48);
      setShowRaffleNumber(restored.showRaffleNumber === true);
      setShowQrCode(restored.showQrCode === true);
      setRaffleNumberX(restored.raffleNumberX ?? 50);
      setRaffleNumberY(restored.raffleNumberY ?? 88);
      setRaffleNumberSize(restored.raffleNumberSize ?? 7);
      setRaffleNumberColor(restored.raffleNumberColor ?? '#FFFFFF');
      setRaffleNumberStrokeColor(restored.raffleNumberStrokeColor ?? '#000000');
      setRaffleNumberStrokeWidth(restored.raffleNumberStrokeWidth ?? 0);
      setRaffleNumberFont(restored.raffleNumberFont ?? 'mono');
      setQrCodeX(restored.qrCodeX ?? 90);
      setQrCodeY(restored.qrCodeY ?? 84);
      setQrCodeSize(restored.qrCodeSize ?? 14);
      setRunnerNameX(restored.runnerNameX ?? 50);
      setRunnerNameY(restored.runnerNameY ?? 70);
      setBibNumberSize(restored.bibNumberSize ?? 12);
      setRunnerNameSize(restored.runnerNameSize ?? 5);
      setBibNumberColor(restored.bibNumberColor ?? '#FFFFFF');
      setRunnerNameColor(restored.runnerNameColor ?? '#FFFFFF');
      setBibNumberStrokeColor(restored.bibNumberStrokeColor ?? '#000000');
      setRunnerNameStrokeColor(restored.runnerNameStrokeColor ?? '#000000');
      setBibNumberStrokeWidth(restored.bibNumberStrokeWidth ?? 0);
      setRunnerNameStrokeWidth(restored.runnerNameStrokeWidth ?? 0);
      setBibNumberFont(restored.bibNumberFont ?? 'mono');
      setRunnerNameFont(restored.runnerNameFont ?? 'display');
      setError('');
    },
  });

  const canViewRoutes = can('routes.view');

  useEffect(() => {
    if (!canViewRoutes) return;
    const unsubStore = subscribeRouteStore(setRouteStoreState);
    if (isE2e) {
      return unsubStore;
    }
    const unsubCatalog = subscribePublishedCatalog(setPublishedCatalog);
    void refreshRemotePresets();
    return () => {
      unsubStore();
      unsubCatalog();
    };
  }, [canViewRoutes, isE2e]);

  useEffect(() => {
    if (!editingId) {
      setAttachedCourses([]);
      return;
    }
    if (isE2e) {
      setAttachedCourses(getPublishedCoursesForRace(editingId));
      return;
    }
    return subscribeRacePublishedCourses(editingId, setAttachedCourses);
  }, [editingId, isE2e, routeStoreState]);

  useEffect(() => {
    const validIds = new Set(distances.map((d) => d.id));
    setPendingCourseAttachments((prev) => {
      const next = Object.fromEntries(Object.entries(prev).filter(([distanceId]) => validIds.has(distanceId)));
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  }, [distances]);

  useEffect(() => {
    if (isE2e || !editingId || !can('payment.configure')) {
      setLoadedCoupons([]);
      setCouponsLoading(false);
      return;
    }
    let cancelled = false;
    setCouponsLoading(true);
    void getDocs(collection(db, 'races', editingId, 'coupons'))
      .then((snapshot) => {
        if (cancelled) return;
        const fetched: RaceDistanceCoupon[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as RaceDistanceCoupon;
          fetched.push({ ...data, id: data.id || docSnap.id });
        });
        const wasClean = !isRaceDraftDirtyRef.current;
        setLoadedCoupons(fetched);
        setDistances((prev) => {
          const nextDistances = prev.map((dist) => {
            const label = `${dist.km}K`;
            const matching = fetched
              .filter((c) => c.distanceId === dist.id || c.distanceLabel === label)
              .sort((a, b) => a.code.localeCompare(b.code))
              .map<DistanceCouponDraft>((c) => ({
                id: c.id,
                savedDocId: c.id,
                code: c.code,
                discountAmount: String(c.discountAmount),
                maxUses: c.maxUses !== null && c.maxUses !== undefined ? String(c.maxUses) : '',
                expiresAt: c.expiresAt || '',
                active: c.active !== false,
                usedCount: c.usedCount ?? 0,
              }));
            return { ...dist, coupons: matching };
          });
          if (wasClean) {
            setCleanSnapshotJson(
              JSON.stringify({
                ...setupSnapshotRef.current,
                distances: nextDistances,
              } satisfies RaceSetupDraftData),
            );
          }
          return nextDistances;
        });
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('Unable to load race discount coupons:', err?.message || err);
        }
      })
      .finally(() => {
        if (!cancelled) setCouponsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editingId, isE2e, version]);

  useAndroidBackHandler(Boolean(qrRace), () => setQrRace(null));
  useAndroidBackHandler(Boolean(bibDownloadRace), () => {
    if (!raceBibPdfBusyRaceId) setBibDownloadRace(null);
  });
  const posterInputRef = useRef<HTMLInputElement>(null);
  const routeGpxInputRef = useRef<HTMLInputElement>(null);
  const inclusionInputRef = useRef<HTMLInputElement>(null);
  const raceBibInputRef = useRef<HTMLInputElement>(null);
  const raceBibFontInputRef = useRef<HTMLInputElement>(null);
  const raceBibDistanceInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const raceBibEntryCategoryInputRefs = useRef<Partial<Record<RaceEntryCategory, HTMLInputElement | null>>>({});
  const manualPaymentQrInputRef = useRef<HTMLInputElement>(null);
  const registrationQrRef = useRef<SVGSVGElement>(null);



  useEffect(() => {
    if (isE2e || !can('race.team')) { setApprovedOrganizers([]); return; }
    const organizersQuery = query(
      collection(db, 'users'),
      where('role', '==', 'organizer'),
      where('approved', '==', true),
    );
    return onSnapshot(organizersQuery, (snapshot) => {
      const list = snapshot.docs
        .map((docSnap) => docSnap.data() as UserProfile)
        .filter((organizer) => organizer.uid !== actorUid)
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
      setApprovedOrganizers(list);
    }, (err) => console.warn('Organizer team directory listener failed:', err.message));
  }, [actorUid, isE2e]);

  const hasAnyTestRace = isTestRace || races.some((r) => r.isTestRace === true);
  useEffect(() => {
    if (isE2e || !canViewUsers || !hasAnyTestRace) {
      setAssignableUsers([]);
      return;
    }
    const roleRank: Record<string, number> = { superadmin: 0, admin: 1, organizer: 2, runner: 3 };
    return onSnapshot(
      collection(db, 'users'),
      (snapshot) => {
        const list: UserProfile[] = [];
        snapshot.forEach((docSnap) => {
          const user = docSnap.data() as UserProfile;
          const uidValue = (user.uid || docSnap.id).trim();
          if (!uidValue || user.accessRemoved) return;
          list.push({ ...user, uid: uidValue });
        });
        list.sort((a, b) => {
          if (a.uid === actorUid && b.uid !== actorUid) return -1;
          if (b.uid === actorUid && a.uid !== actorUid) return 1;
          const ra = roleRank[a.role] ?? 9;
          const rb = roleRank[b.role] ?? 9;
          if (ra !== rb) return ra - rb;
          return (a.displayName || '').localeCompare(b.displayName || '');
        });
        setAssignableUsers(list);
      },
      (err) => console.warn('Assignable test runner directory listener failed:', err.message),
    );
  }, [actorUid, canViewUsers, hasAnyTestRace, isE2e]);

  const testRunnerLookupMap = useMemo(() => {
    const map = new Map<string, ResolvedTestRunnerAccount>();
    if (actorUid) {
      map.set(actorUid, {
        uid: actorUid,
        displayName: actorDisplayName?.trim() || 'Your account',
      });
    }
    for (const org of approvedOrganizers) {
      if (!org.uid) continue;
      map.set(org.uid, {
        uid: org.uid,
        displayName: org.displayName || org.email || org.uid,
        email: org.email,
        username: org.username,
        role: org.role,
      });
    }
    for (const item of Object.values(resolvedTestRunners)) {
      if (!item.uid) continue;
      const existingItem = map.get(item.uid);
      map.set(item.uid, { ...existingItem, ...item });
    }
    for (const item of testRunnerSearchResults) {
      if (!item.uid) continue;
      const existingItem = map.get(item.uid);
      map.set(item.uid, { ...existingItem, ...item });
    }
    for (const user of assignableUsers) {
      if (!user.uid) continue;
      map.set(user.uid, {
        uid: user.uid,
        displayName: user.displayName || user.email || user.uid,
        email: user.email,
        username: user.username,
        role: user.role,
      });
    }
    return map;
  }, [actorDisplayName, actorUid, approvedOrganizers, assignableUsers, resolvedTestRunners, testRunnerSearchResults]);

  const unresolvedTestRunnerTargets = useMemo(() => {
    const missing = new Map<string, string | undefined>();
    const activeTarget = testRunnerUid.trim();
    if (isTestRace && activeTarget && !testRunnerLookupMap.has(activeTarget)) {
      missing.set(activeTarget, editingId || undefined);
    }
    for (const race of races) {
      if (!race.isTestRace) continue;
      const uidForRace = resolveAssignedTestRunnerUid(race);
      if (uidForRace && !testRunnerLookupMap.has(uidForRace) && !missing.has(uidForRace)) {
        missing.set(uidForRace, race.id);
      }
    }
    return Array.from(missing.entries());
  }, [editingId, isTestRace, races, testRunnerLookupMap, testRunnerUid]);

  useEffect(() => {
    if (isE2e || unresolvedTestRunnerTargets.length === 0) return;
    let cancelled = false;
    void Promise.all(
      unresolvedTestRunnerTargets.map(async ([targetUid, raceIdHint]) => {
        try {
          const publicSnap = await getDoc(doc(db, 'publicProfiles', targetUid));
          if (publicSnap.exists()) {
            const data = publicSnap.data() as { displayName?: string; username?: string };
            return {
              uid: targetUid,
              displayName: (data.displayName || data.username || `Account ${targetUid.slice(0, 8)}...`).trim(),
              username: data.username,
            } satisfies ResolvedTestRunnerAccount;
          }
          if (raceIdHint) {
            const runnerSnap = await getDoc(doc(db, 'runners', `${targetUid}_${raceIdHint}`));
            if (runnerSnap.exists()) {
              const data = runnerSnap.data() as Partial<RunnerProfile>;
              const cleaned = (data.fullName || '').replace(/\s*\(Test Runner\)\s*$/i, '').trim();
              if (cleaned) {
                return { uid: targetUid, displayName: cleaned } satisfies ResolvedTestRunnerAccount;
              }
            }
          }
        } catch {
          // Non-fatal fallback; keep UID short label if profile cannot be read.
        }
        return null;
      }),
    ).then((resolved) => {
      if (cancelled) return;
      const additions: Record<string, ResolvedTestRunnerAccount> = {};
      for (const item of resolved) {
        if (item) additions[item.uid] = item;
      }
      if (Object.keys(additions).length > 0) {
        setResolvedTestRunners((prev) => ({ ...prev, ...additions }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isE2e, unresolvedTestRunnerTargets]);

  const testRunnerSelectOptions = useMemo<SelectOption[]>(() => {
    const roleRank: Record<string, number> = { superadmin: 0, admin: 1, organizer: 2, runner: 3 };
    const entries = Array.from(testRunnerLookupMap.values()).sort((a, b) => {
      if (a.uid === actorUid && b.uid !== actorUid) return -1;
      if (b.uid === actorUid && a.uid !== actorUid) return 1;
      const ra = a.role ? (roleRank[a.role] ?? 9) : 9;
      const rb = b.role ? (roleRank[b.role] ?? 9) : 9;
      if (ra !== rb) return ra - rb;
      return a.displayName.localeCompare(b.displayName);
    });
    return entries.map((account) => {
      const { badge, badgeTone } = testRunnerRoleBadge(account.role);
      return {
        value: account.uid,
        label: account.uid === actorUid ? `${account.displayName} (You)` : account.displayName,
        sublabel: account.email || (account.username ? `@${account.username}` : undefined),
        badge,
        badgeTone,
      };
    });
  }, [actorUid, testRunnerLookupMap]);

  const handleTestRunnerSearch = async () => {
    const normalized = testRunnerSearchQuery.trim().replace(/^@+/, '').toLowerCase();
    if (!normalized) {
      setTestRunnerSearchError('Enter a name or @username to find an account.');
      return;
    }
    setTestRunnerSearchBusy(true);
    setTestRunnerSearchError('');
    try {
      const matches = await searchRunnerFriends(normalized);
      const mapped: ResolvedTestRunnerAccount[] = matches.map((item) => ({
        uid: item.uid,
        displayName: item.displayName || item.username || item.uid,
        username: item.username,
      }));
      setTestRunnerSearchResults(mapped);
      if (mapped.length === 0) {
        setTestRunnerSearchError('No matching account found. Try their exact @username.');
      }
    } catch (err) {
      if (err instanceof AccountRequestError && err.status === 404 && /^[a-z0-9][a-z0-9_.-]{1,63}$/.test(normalized)) {
        try {
          const directorySnap = await getDoc(doc(db, 'friendDirectory', normalized));
          if (directorySnap.exists()) {
            const data = directorySnap.data() as { uid?: string; displayName?: string; username?: string };
            if (data.uid) {
              setTestRunnerSearchResults([{
                uid: data.uid,
                displayName: data.displayName || data.username || data.uid,
                username: data.username || normalized,
              }]);
              return;
            }
          }
          setTestRunnerSearchResults([]);
          setTestRunnerSearchError('No account found for that @username.');
          return;
        } catch {
          // Fall through to standard error feedback below.
        }
      }
      setTestRunnerSearchError(err instanceof Error && err.message ? err.message : 'Unable to search accounts right now.');
    } finally {
      setTestRunnerSearchBusy(false);
    }
  };

  const resetForm = () => {
    const freshDate = new Date().toISOString().slice(0, 10);
    setEditingId(null);
    setActiveSetupSection('details');
    setName('');
    setDate(freshDate);
    setRaceMode('onsite');
    setVirtualWindowStart('');
    setVirtualWindowEnd('');
    setRegistrationOpen(true);
    setRegistrationCloseDate('');
    setRegistrationRedirectEnabled(false);
    setRegistrationRedirectUrl('');
    setRedirectUrlTouched(false);
    setIsMysteryRace(false);
    setIsTestRace(false);
    setTestRunnerUid('');
    setTestRunnerSearchQuery('');
    setTestRunnerSearchError('');
    setTestRunnerSearchResults([]);
    setOnlinePaymentEnabled(false);
    setPaymentFeeMode('absorbed');
    setManualPaymentEnabled(false);
    setManualPaymentInstructions('');
    setManualPaymentQrImage('');
    setOrganizerIds([]);
    setCheckpoints(emptyCheckpointDrafts());
    setAgeCategories([]);
    setYoungestRunnerAwardEnabled(false);
    setOldestRunnerAwardEnabled(false);
    setPenaltyAffectsCutoff(false);
    setDistances([]);
    setExpandedCouponDistanceIds({});
    setLoadedCoupons([]);
    setEntryCategories(['solo']);
    setInclusions([]);
    setPosterImage('');
    setRouteGpxUrl('');
    setRouteGpxFileName('');
    setRouteGpxFile(null);
    setInclusionImage('');
    setRaceBibTemplateImage('');
    setRaceBibTemplatesByDistance({});
    setRaceBibTemplatesByEntryCategory({});
    setRaceBibCustomFont(undefined);
    setBibNumberX(50);
    setBibNumberY(48);
    setShowRaffleNumber(false);
    setShowQrCode(false);
    setRaffleNumberX(50);
    setRaffleNumberY(88);
    setRaffleNumberSize(7);
    setRaffleNumberColor('#FFFFFF');
    setRaffleNumberStrokeColor('#000000');
    setRaffleNumberStrokeWidth(0);
    setRaffleNumberFont('mono');
    setQrCodeX(90);
    setQrCodeY(84);
    setQrCodeSize(14);
    setRunnerNameX(50);
    setRunnerNameY(70);
    setBibNumberSize(12);
    setRunnerNameSize(5);
    setBibNumberColor('#FFFFFF');
    setRunnerNameColor('#FFFFFF');
    setBibNumberStrokeColor('#000000');
    setRunnerNameStrokeColor('#000000');
    setBibNumberStrokeWidth(0);
    setRunnerNameStrokeWidth(0);
    setBibNumberFont('mono');
    setRunnerNameFont('display');
    setSelectedSavedRouteByDistance({});
    setPendingCourseAttachments({});
    setReplacingCourseDistanceId(null);
    setCourseFreezeReason('');
    setError('');
    setCleanSnapshotJson(
      JSON.stringify({
        name: '',
        date: freshDate,
        raceMode: 'onsite',
        virtualWindowStart: '',
        virtualWindowEnd: '',
        registrationOpen: true,
        registrationCloseDate: '',
        registrationRedirectEnabled: false,
        registrationRedirectUrl: '',
        isMysteryRace: false,
        isTestRace: false,
        testRunnerUid: '',
        onlinePaymentEnabled: false,
        paymentFeeMode: 'absorbed',
        manualPaymentEnabled: false,
        manualPaymentInstructions: '',
        manualPaymentQrImage: '',
        organizerIds: [],
        checkpoints: emptyCheckpointDrafts(),
        ageCategories: [],
        youngestRunnerAwardEnabled: false,
        oldestRunnerAwardEnabled: false,
        penaltyAffectsCutoff: false,
        distances: [],
        entryCategories: ['solo'],
        inclusions: [],
        posterImage: '',
        routeGpxUrl: '',
        routeGpxFileName: '',
        inclusionImage: '',
        raceBibTemplateImage: '',
        raceBibTemplatesByDistance: {},
        raceBibTemplatesByEntryCategory: {},
        raceBibCustomFont: undefined,
        bibNumberX: 50,
        bibNumberY: 48,
        showRaffleNumber: false,
        showQrCode: false,
        raffleNumberX: 50,
        raffleNumberY: 88,
        raffleNumberSize: 7,
        raffleNumberColor: '#FFFFFF',
        raffleNumberStrokeColor: '#000000',
        raffleNumberStrokeWidth: 0,
        raffleNumberFont: 'mono',
        qrCodeX: 90,
        qrCodeY: 84,
        qrCodeSize: 14,
        runnerNameX: 50,
        runnerNameY: 70,
        bibNumberSize: 12,
        runnerNameSize: 5,
        bibNumberColor: '#FFFFFF',
        runnerNameColor: '#FFFFFF',
        bibNumberStrokeColor: '#000000',
        runnerNameStrokeColor: '#000000',
        bibNumberStrokeWidth: 0,
        runnerNameStrokeWidth: 0,
        bibNumberFont: 'mono',
        runnerNameFont: 'display',
      } satisfies RaceSetupDraftData),
    );
  };

  const handledLaunchRef = useRef<number>(0);
  const editingIdRef = useRef<string | null>(editingId);
  editingIdRef.current = editingId;

  useAndroidBackHandler(Boolean(editingId), resetForm);

  useEffect(() => {
    const handleBack = (event: Event) => {
      const hardware = event instanceof CustomEvent && Boolean(event.detail?.hardware);
      if (hardware) {
        if (event.defaultPrevented || !editingIdRef.current) return;
        event.preventDefault();
      }
      resetForm();
    };
    window.addEventListener('racepulse:back', handleBack);
    return () => window.removeEventListener('racepulse:back', handleBack);
  }, []);

  const loadForEdit = (race: Race, section: SetupSectionId = 'details') => {
    checkpointBaselineRef.current = race.checkpoints;
    const ordered = [...race.checkpoints].sort((a, b) => a.order - b.order);
    const nextCheckpoints = ordered.map((c, index) => checkpointDraft(c, index, ordered.length));
    const nextAgeCategories = (race.ageCategories || []).map((c) => ({
      id: c.id,
      gender: c.gender,
      minAge: c.minAge,
      maxAge: c.maxAge,
      labelSuffix: ageCategoryLabelSuffix(c),
    }));
    const nextDistances = (race.distances || [])
      .sort((a, b) => a.km - b.km)
      .map((d) => ({
        id: d.id,
        km: d.km,
        price: d.price || 0,
        startTime: d.startTime || '',
        finishTime: d.finishTime || '',
        cutoffMinutes: d.cutoffMinutes ? String(d.cutoffMinutes) : '',
        coupons: [] as DistanceCouponDraft[],
      }));
    const nextEntryCategories = raceEntryCategories(race);
    const nextInclusions = (race.inclusions || []).map((text, idx) => ({
      id: `incl_${idx}_${race.id}`,
      text,
    }));
    const nextOrganizers = (race.organizerIds || []).filter(
      (organizerId) => organizerId !== race.createdBy,
    );
    const editSnapshot: RaceSetupDraftData = {
      name: race.name,
      date: race.date,
      raceMode: isVirtualRace(race) ? 'virtual' : 'onsite',
      virtualWindowStart: race.virtualWindowStart || '',
      virtualWindowEnd: race.virtualWindowEnd || '',
      registrationOpen: race.registrationOpen !== false,
      registrationCloseDate: race.registrationCloseDate || '',
      registrationRedirectEnabled: race.registrationRedirectEnabled === true,
      registrationRedirectUrl: race.registrationRedirectUrl || '',
      isMysteryRace: race.isMysteryRace === true,
      isTestRace: race.isTestRace === true,
      testRunnerUid: race.testRunnerUid?.trim() || (race.isTestRace ? race.createdBy : ''),
      onlinePaymentEnabled: race.onlinePaymentEnabled === true,
      paymentFeeMode: race.paymentFeeMode || 'absorbed',
      manualPaymentEnabled: race.manualPaymentEnabled === true,
      manualPaymentInstructions: race.manualPaymentInstructions || '',
      manualPaymentQrImage: race.manualPaymentQrImage || '',
      organizerIds: nextOrganizers,
      checkpoints: nextCheckpoints,
      ageCategories: nextAgeCategories,
      youngestRunnerAwardEnabled: race.youngestRunnerAwardEnabled === true,
      oldestRunnerAwardEnabled: race.oldestRunnerAwardEnabled === true,
      penaltyAffectsCutoff: race.penaltyAffectsCutoff === true,
      distances: nextDistances,
      entryCategories: nextEntryCategories,
      inclusions: nextInclusions,
      posterImage: race.posterImage || '',
      routeGpxUrl: race.routeGpxUrl || '',
      routeGpxFileName: race.routeGpxFileName || '',
      inclusionImage: race.inclusionImage || '',
      raceBibTemplateImage: race.raceBibTemplateImage || '',
      raceBibTemplatesByDistance: race.raceBibTemplatesByDistance || {},
      raceBibTemplatesByEntryCategory: race.raceBibTemplatesByEntryCategory || {},
      raceBibCustomFont: race.raceBibCustomFont,
      bibNumberX: race.raceBibLayout?.bibNumberX ?? 50,
      bibNumberY: race.raceBibLayout?.bibNumberY ?? 48,
      showRaffleNumber: race.raceBibShowRaffleNumber === true,
      showQrCode: race.raceBibShowQrCode === true,
      raffleNumberX: race.raceBibLayout?.raffleNumberX ?? 50,
      raffleNumberY: race.raceBibLayout?.raffleNumberY ?? 88,
      raffleNumberSize: race.raceBibLayout?.raffleNumberSize ?? 7,
      raffleNumberColor: race.raceBibLayout?.raffleNumberColor ?? '#FFFFFF',
      raffleNumberStrokeColor: race.raceBibLayout?.raffleNumberStrokeColor ?? '#000000',
      raffleNumberStrokeWidth: race.raceBibLayout?.raffleNumberStrokeWidth ?? 0,
      raffleNumberFont: race.raceBibLayout?.raffleNumberFont ?? 'mono',
      qrCodeX: race.raceBibLayout?.qrCodeX ?? 90,
      qrCodeY: race.raceBibLayout?.qrCodeY ?? 84,
      qrCodeSize: race.raceBibLayout?.qrCodeSize ?? 14,
      runnerNameX: race.raceBibLayout?.runnerNameX ?? 50,
      runnerNameY: race.raceBibLayout?.runnerNameY ?? 70,
      bibNumberSize: race.raceBibLayout?.bibNumberSize ?? 12,
      runnerNameSize: race.raceBibLayout?.runnerNameSize ?? 5,
      bibNumberColor: race.raceBibLayout?.bibNumberColor ?? '#FFFFFF',
      runnerNameColor: race.raceBibLayout?.runnerNameColor ?? '#FFFFFF',
      bibNumberStrokeColor: race.raceBibLayout?.bibNumberStrokeColor ?? '#000000',
      runnerNameStrokeColor: race.raceBibLayout?.runnerNameStrokeColor ?? '#000000',
      bibNumberStrokeWidth: race.raceBibLayout?.bibNumberStrokeWidth ?? 0,
      runnerNameStrokeWidth: race.raceBibLayout?.runnerNameStrokeWidth ?? 0,
      bibNumberFont: race.raceBibLayout?.bibNumberFont ?? 'mono',
      runnerNameFont: race.raceBibLayout?.runnerNameFont ?? 'display',
    };

    setEditingId(race.id);
    setActiveSetupSection(section);
    setName(editSnapshot.name);
    setDate(editSnapshot.date);
    setRaceMode(editSnapshot.raceMode);
    setVirtualWindowStart(editSnapshot.virtualWindowStart);
    setVirtualWindowEnd(editSnapshot.virtualWindowEnd);
    setRegistrationOpen(editSnapshot.registrationOpen);
    setRegistrationCloseDate(editSnapshot.registrationCloseDate);
    setRegistrationRedirectEnabled(editSnapshot.registrationRedirectEnabled);
    setRegistrationRedirectUrl(editSnapshot.registrationRedirectUrl);
    setRedirectUrlTouched(false);
    setIsMysteryRace(editSnapshot.isMysteryRace);
    setIsTestRace(editSnapshot.isTestRace);
    setTestRunnerUid(editSnapshot.testRunnerUid);
    setTestRunnerSearchQuery('');
    setTestRunnerSearchError('');
    setTestRunnerSearchResults([]);
    setOnlinePaymentEnabled(editSnapshot.onlinePaymentEnabled);
    setPaymentFeeMode(editSnapshot.paymentFeeMode);
    setManualPaymentEnabled(editSnapshot.manualPaymentEnabled);
    setManualPaymentInstructions(editSnapshot.manualPaymentInstructions);
    setManualPaymentQrImage(editSnapshot.manualPaymentQrImage);
    setOrganizerIds(editSnapshot.organizerIds);
    setCheckpoints(editSnapshot.checkpoints);
    setAgeCategories(editSnapshot.ageCategories);
    setYoungestRunnerAwardEnabled(editSnapshot.youngestRunnerAwardEnabled);
    setOldestRunnerAwardEnabled(editSnapshot.oldestRunnerAwardEnabled);
    setPenaltyAffectsCutoff(editSnapshot.penaltyAffectsCutoff);
    setDistances(editSnapshot.distances);
    setExpandedCouponDistanceIds({});
    setLoadedCoupons([]);
    setEntryCategories(editSnapshot.entryCategories);
    setInclusions(editSnapshot.inclusions);
    setPosterImage(editSnapshot.posterImage);
    setRouteGpxUrl(editSnapshot.routeGpxUrl);
    setRouteGpxFileName(editSnapshot.routeGpxFileName);
    setRouteGpxFile(null);
    setInclusionImage(editSnapshot.inclusionImage);
    setRaceBibTemplateImage(editSnapshot.raceBibTemplateImage);
    setRaceBibTemplatesByDistance(editSnapshot.raceBibTemplatesByDistance);
    setRaceBibTemplatesByEntryCategory(editSnapshot.raceBibTemplatesByEntryCategory);
    setRaceBibCustomFont(editSnapshot.raceBibCustomFont);
    void ensureRaceBibCustomFont(race.raceBibCustomFont).catch((err) => console.warn('Unable to load custom race bib font:', err));
    setBibNumberX(editSnapshot.bibNumberX);
    setBibNumberY(editSnapshot.bibNumberY);
    setShowRaffleNumber(editSnapshot.showRaffleNumber);
    setShowQrCode(editSnapshot.showQrCode);
    setRaffleNumberX(editSnapshot.raffleNumberX);
    setRaffleNumberY(editSnapshot.raffleNumberY);
    setRaffleNumberSize(editSnapshot.raffleNumberSize);
    setRaffleNumberColor(editSnapshot.raffleNumberColor);
    setRaffleNumberStrokeColor(editSnapshot.raffleNumberStrokeColor);
    setRaffleNumberStrokeWidth(editSnapshot.raffleNumberStrokeWidth);
    setRaffleNumberFont(editSnapshot.raffleNumberFont);
    setQrCodeX(editSnapshot.qrCodeX);
    setQrCodeY(editSnapshot.qrCodeY);
    setQrCodeSize(editSnapshot.qrCodeSize);
    setRunnerNameX(editSnapshot.runnerNameX);
    setRunnerNameY(editSnapshot.runnerNameY);
    setBibNumberSize(editSnapshot.bibNumberSize);
    setRunnerNameSize(editSnapshot.runnerNameSize);
    setBibNumberColor(editSnapshot.bibNumberColor);
    setRunnerNameColor(editSnapshot.runnerNameColor);
    setBibNumberStrokeColor(editSnapshot.bibNumberStrokeColor);
    setRunnerNameStrokeColor(editSnapshot.runnerNameStrokeColor);
    setBibNumberStrokeWidth(editSnapshot.bibNumberStrokeWidth);
    setRunnerNameStrokeWidth(editSnapshot.runnerNameStrokeWidth);
    setBibNumberFont(editSnapshot.bibNumberFont);
    setRunnerNameFont(editSnapshot.runnerNameFont);
    setSelectedSavedRouteByDistance({});
    setPendingCourseAttachments({});
    setReplacingCourseDistanceId(null);
    setCourseFreezeReason('');
    setError('');
    setCleanSnapshotJson(JSON.stringify(editSnapshot));
  };

  useEffect(() => {
    if (!launchRequest || launchRequest.nonce === handledLaunchRef.current) return;
    if (launchRequest.mode === 'create') {
      handledLaunchRef.current = launchRequest.nonce;
      resetForm();
      return;
    }
    if (launchRequest.mode === 'edit' && launchRequest.raceId) {
      const target = races.find((race) => race.id === launchRequest.raceId);
      if (target) {
        handledLaunchRef.current = launchRequest.nonce;
        loadForEdit(target);
      }
    }
  }, [launchRequest, races]);

  const handlePosterSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPosterUploading(true);
    setError('');
    try {
      const dataUrl = await resizeImageToDataUrl(file, 800, 450, 0.78);
      setPosterImage(dataUrl);
    } catch (err: any) {
      setError(err.message || 'Failed to process the poster image.');
    } finally {
      setPosterUploading(false);
    }
  };

  const handleRouteGpxSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const isGpx = file.name.toLowerCase().endsWith('.gpx');
    if (!isGpx) {
      setError('Upload a GPX route file with a .gpx extension.');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setError('Keep the GPX route file under 50 MB.');
      return;
    }
    setError('');
    setRouteGpxFile(file);
    setRouteGpxFileName(file.name);
  };

  const handleInclusionImageSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setInclusionUploading(true);
    setError('');
    try {
      setInclusionImage(await resizeImageToDataUrlContain(file, 1000, 1000, 0.82));
    } catch (err: any) {
      setError(err.message || 'Failed to process the inclusion image.');
    } finally {
      setInclusionUploading(false);
    }
  };

  const handleRaceBibTemplateSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRaceBibUploading(true);
    setError('');
    try {
      // The race-bib PDF places two landscape bibs on one A4 sheet. Keep the
      // uploaded artwork at the same 3:2 ratio used by that print layout.
      setRaceBibTemplateImage(await resizeImageToDataUrl(file, 1200, 800, 0.82));
    } catch (err: any) {
      setError(err.message || 'Failed to process the race bib template.');
    } finally {
      setRaceBibUploading(false);
    }
  };

  const handleDistanceRaceBibTemplateSelected = async (distanceLabel: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRaceBibUploading(true);
    setError('');
    try {
      const image = await resizeImageToDataUrl(file, 1200, 800, 0.82);
      setRaceBibTemplatesByDistance((current) => ({ ...current, [distanceLabel]: { image } }));
    } catch (err: any) {
      setError(err.message || `Failed to process the ${distanceLabel} race bib template.`);
    } finally {
      setRaceBibUploading(false);
    }
  };

  const handleEntryCategoryRaceBibTemplateSelected = async (entryCategory: RaceEntryCategory, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRaceBibUploading(true);
    setError('');
    try {
      const image = await resizeImageToDataUrl(file, 1200, 800, 0.82);
      setRaceBibTemplatesByEntryCategory((current) => ({ ...current, [entryCategory]: { image } }));
    } catch (err: any) {
      setError(err.message || `Failed to process the ${entryCategoryLabels[entryCategory]} race bib template.`);
    } finally {
      setRaceBibUploading(false);
    }
  };

  const handleRaceBibFontSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (!extension || !['woff2', 'woff', 'ttf', 'otf'].includes(extension)) {
      setError('Upload a font file in WOFF2, WOFF, TTF, or OTF format.');
      return;
    }
    if (file.size > 1_500_000) {
      setError('Keep the custom font under 1.5 MB. WOFF2 is recommended for the best print and download speed.');
      return;
    }
    setRaceBibFontUploading(true);
    setError('');
    try {
      const stamp = Date.now();
      const family = `RacePulseCustom_${stamp}`;
      const path = `race-bib-fonts/${actorUid}/${stamp}.${extension}`;
      const fontRef = storageRef(storage, path);
      await uploadBytes(fontRef, file, { contentType: file.type || 'font/woff2' });
      const customFont: RaceBibCustomFont = { family, url: await getDownloadURL(fontRef), name: file.name };
      await ensureRaceBibCustomFont(customFont);
      setRaceBibCustomFont(customFont);
    } catch (err: any) {
      console.warn('Failed to upload custom race bib font:', err);
      setError(err.message || 'Could not upload the custom font. Please try again.');
    } finally {
      setRaceBibFontUploading(false);
    }
  };

  const handleManualPaymentQrSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select an image file for the payment QR code.');
      return;
    }
    setManualPaymentQrUploading(true);
    setError('');
    try {
      // Keep the whole QR square intact and small enough for a Firestore race doc.
      setManualPaymentQrImage(await resizeImageToDataUrlContain(file, 640, 640, 0.92));
    } catch (err: any) {
      setError(err.message || 'Failed to process the payment QR image.');
    } finally {
      setManualPaymentQrUploading(false);
    }
  };

  const addCheckpoint = () => setCheckpoints((prev) => [...prev.slice(0, -1), { id: `cp_${Date.now()}`, label: '', type: 'intermediate', mandatory: true, cutoffMinutes: '' }, prev[prev.length - 1]]);
  const removeCheckpoint = (idx: number) => setCheckpoints((prev) => prev.filter((_, i) => i !== idx));
  const updateCheckpoint = (idx: number, patch: Partial<CheckpointDraft>) =>
    setCheckpoints((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));

  const addAgeCategory = () =>
    setAgeCategories((prev) => [...prev, { id: `age_${Date.now()}`, gender: 'male', minAge: 18, maxAge: 29, labelSuffix: '18-29' }]);
  const addAgeCategoryPreset = (minAge: number, maxAge: number, labelSuffix: string) => {
    setAgeCategories((prev) => {
      const next = [...prev];
      (['male', 'female'] as Gender[]).forEach((gender) => {
        if (!next.some((category) => category.gender === gender && category.minAge === minAge && category.maxAge === maxAge)) {
          next.push({ id: `age_${gender}_${minAge}_${maxAge}_${Date.now()}`, gender, minAge, maxAge, labelSuffix });
        }
      });
      return next;
    });
  };
  const addStandardTenYearBrackets = () => {
    const brackets: Array<[number, number, string]> = [
      [18, 29, '18-29'],
      [30, 39, '30-39'],
      [40, 49, '40-49'],
      [50, 59, '50-59'],
      [60, 120, '60 & Above'],
    ];
    setAgeCategories((prev) => {
      const next = [...prev];
      const stamp = Date.now();
      for (const [minAge, maxAge, labelSuffix] of brackets) {
        (['male', 'female'] as Gender[]).forEach((gender) => {
          if (!next.some((category) => category.gender === gender && category.minAge === minAge && category.maxAge === maxAge)) {
            next.push({ id: `age_${gender}_${minAge}_${maxAge}_${stamp}`, gender, minAge, maxAge, labelSuffix });
          }
        });
      }
      return next;
    });
  };
  const removeAgeCategory = (idx: number) => setAgeCategories((prev) => prev.filter((_, i) => i !== idx));
  const updateAgeCategory = (idx: number, patch: Partial<AgeCategoryDraft>) =>
    setAgeCategories((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));

  const addDistance = () => setDistances((prev) => [...prev, { id: `dist_${Date.now()}`, km: 5, price: 0, startTime: '', finishTime: '', cutoffMinutes: '', coupons: [] }]);
  const removeDistance = (idx: number) => {
    const targetId = distances[idx]?.id;
    setDistances((prev) => prev.filter((_, i) => i !== idx));
    if (targetId) {
      setExpandedCouponDistanceIds((prev) => {
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
    }
  };
  const updateDistanceKm = (idx: number, km: number) =>
    setDistances((prev) => prev.map((d, i) => (i === idx ? { ...d, km } : d)));
  const updateDistancePrice = (idx: number, price: number) =>
    setDistances((prev) => prev.map((d, i) => (i === idx ? { ...d, price } : d)));
  const updateDistanceStartTime = (idx: number, startTime: string) =>
    setDistances((prev) => prev.map((d, i) => (i === idx ? { ...d, startTime } : d)));
  const updateDistanceFinishTime = (idx: number, finishTime: string) =>
    setDistances((prev) => prev.map((d, i) => (i === idx ? { ...d, finishTime } : d)));
  const updateDistanceCutoff = (idx: number, cutoffMinutes: string) =>
    setDistances((prev) => prev.map((d, i) => (i === idx ? { ...d, cutoffMinutes } : d)));

  const createEmptyCouponDraft = (): DistanceCouponDraft => ({
    id: `cpn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    code: '',
    discountAmount: '',
    maxUses: '',
    expiresAt: '',
    active: true,
  });

  const toggleDistanceCouponsPanel = (idx: number) => {
    const target = distances[idx];
    if (!target) return;
    const currentlyOpen = Boolean(expandedCouponDistanceIds[target.id]);
    setExpandedCouponDistanceIds((prev) => ({ ...prev, [target.id]: !currentlyOpen }));
    if (!currentlyOpen && target.coupons.length === 0 && target.price > 0) {
      setDistances((prev) =>
        prev.map((d, i) => (i === idx ? { ...d, coupons: [createEmptyCouponDraft()] } : d)),
      );
    }
  };

  const addDistanceCoupon = (idx: number) => {
    setDistances((prev) =>
      prev.map((d, i) => (i === idx ? { ...d, coupons: [...d.coupons, createEmptyCouponDraft()] } : d)),
    );
  };

  const updateDistanceCoupon = (
    distIdx: number,
    couponIdx: number,
    patch: Partial<DistanceCouponDraft>,
  ) => {
    setDistances((prev) =>
      prev.map((d, i) =>
        i === distIdx
          ? {
              ...d,
              coupons: d.coupons.map((coupon, j) => (j === couponIdx ? { ...coupon, ...patch } : coupon)),
            }
          : d,
      ),
    );
  };

  const removeDistanceCoupon = (distIdx: number, couponIdx: number) => {
    setDistances((prev) =>
      prev.map((d, i) =>
        i === distIdx ? { ...d, coupons: d.coupons.filter((_, j) => j !== couponIdx) } : d,
      ),
    );
  };

  const addInclusion = () => setInclusions((prev) => [...prev, { id: `incl_${Date.now()}`, text: '' }]);
  const removeInclusion = (idx: number) => setInclusions((prev) => prev.filter((_, i) => i !== idx));
  const updateInclusionText = (idx: number, text: string) =>
    setInclusions((prev) => prev.map((i, idx2) => (idx2 === idx ? { ...i, text } : i)));

  // Images used to be embedded as base64 strings in the race document. A few
  // separate bib designs can easily push a Firestore document past its 1 MiB
  // limit, so keep the files in Storage and retain only their download URLs.
  // Existing base64 artwork is migrated the next time its race is saved.
  const storeRaceImage = async (image: string, raceId: string, assetName: string, existingImage = ''): Promise<string> => {
    const permission = assetName.startsWith('bib-') ? 'race.bibs' : assetName === 'payment-qr' ? 'payment.configure' : 'race.artwork';
    if (!can(permission) && (editingId || permission === 'payment.configure')) return image;
    // Legacy races can still contain a base64 image in Firestore. Do not try
    // to migrate that image again when the organizer only changes a price,
    // date, or another non-artwork setting. It stays untouched until they
    // intentionally choose a replacement image.
    if (image === existingImage) return image;
    if (!image || !image.startsWith('data:')) return image;

    const blob = dataUrlToImageBlob(image);

    const safeName = assetName.replace(/[^a-z0-9_-]/gi, '_').toLowerCase();
    const ext = imageExtensionForMime(blob.type);
    const fileRef = storageRef(storage, `race-assets/${actorUid}/${raceId}/${safeName}-${Date.now()}.${ext}`);
    await uploadBytes(fileRef, blob, {
      contentType: blob.type || 'image/jpeg',
      cacheControl: 'public,max-age=31536000,immutable',
    });
    return getDownloadURL(fileRef);
  };

  const storeRouteGpx = async (raceId: string): Promise<string> => {
    if (!routeGpxFile) return routeGpxUrl;
    if (editingId && !can('race.artwork')) return routeGpxUrl;
    const { parseGpxRoute } = await import('../lib/gpxRoute');
    parseGpxRoute(await routeGpxFile.text());
    const fileRef = storageRef(storage, `race-assets/${actorUid}/${raceId}/route-${Date.now()}.gpx`);
    await uploadBytes(fileRef, routeGpxFile, {
      contentType: 'application/gpx+xml',
      cacheControl: 'public,max-age=31536000,immutable',
    });
    return getDownloadURL(fileRef);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId && !can('race.create')) return setError('Race creation is disabled for your account.');
    setError('');
    if (!name.trim()) return setError('Race name is required.');
    if (checkpoints.length < 2) return setError('At least a Start and Finish checkpoint are required.');
    if (checkpoints.some((c) => !c.label.trim())) return setError('Every checkpoint needs a label.');
    if (checkpoints.filter((c) => c.type === 'start').length !== 1) return setError('Exactly one Start checkpoint is required.');
    if (checkpoints.filter((c) => c.type === 'finish').length !== 1) return setError('Exactly one Finish checkpoint is required.');
    if (checkpoints.filter((c) => c.type === 'checkin').length > 1) return setError('Only one Check-In checkpoint is allowed.');
    if (checkpoints.some((c) => (c.type === 'intermediate' || c.type === 'finish') && c.cutoffMinutes && (!Number.isFinite(Number(c.cutoffMinutes)) || Number(c.cutoffMinutes) <= 0))) return setError('Checkpoint cutoff minutes must be greater than zero.');
    if (distances.some((d) => d.cutoffMinutes.trim() && (!Number.isFinite(Number(d.cutoffMinutes)) || Number(d.cutoffMinutes) <= 0))) return setError('Distance cutoff minutes must be greater than zero.');
    if (distances.some((d) => (d.startTime.trim() && !isValidClockTimeHm(d.startTime)) || (d.finishTime.trim() && !isValidClockTimeHm(d.finishTime)))) {
      return setError('Distance start and finish times must be valid HH:MM clock times.');
    }
    const startIndex = checkpoints.findIndex((c) => c.type === 'start');
    const finishIndex = checkpoints.findIndex((c) => c.type === 'finish');
    const checkInIndex = checkpoints.findIndex((c) => c.type === 'checkin');
    if (finishIndex < startIndex) return setError('Finish must come after Start.');
    if (checkInIndex !== -1 && checkInIndex > startIndex) return setError('Check-In must come before Start.');
    if (checkpoints.some((checkpoint, index) => checkpoint.type === 'intermediate' && (index < startIndex || index > finishIndex))) return setError('Intermediate checkpoints must be between Start and Finish.');
    if (ageCategories.some((c) => c.minAge > c.maxAge)) return setError('An age category\'s minimum age cannot be greater than its maximum.');
    if (distances.some((d) => !d.km || d.km <= 0)) return setError('Every distance needs a kilometer value greater than 0.');
    if (distances.some((d) => d.price < 0)) return setError('A distance\'s price cannot be negative.');
    const distanceLabels = distances.map((d) => `${d.km}K`);
    if (new Set(distanceLabels).size !== distanceLabels.length) {
      return setError('Each race distance must have a unique kilometer value.');
    }
    const couponValidation = validateDistanceCouponDrafts(
      distances.map((d) => ({
        id: d.id,
        label: `${d.km}K`,
        price: d.price,
        coupons: d.coupons,
      })),
      { onlinePaymentEnabled },
    );
    if (!couponValidation.ok) return setError(couponValidation.error);
    if (entryCategories.length === 0) return setError('Choose at least one entry category.');
    if (registrationCloseDate && registrationCloseDate > date) return setError('Registration closing date cannot be after the race date.');
    const redirectValidation = validateRegistrationRedirectConfig(
      registrationRedirectEnabled,
      registrationRedirectUrl,
    );
    if (!redirectValidation.ok) {
      setRedirectUrlTouched(true);
      return setError(redirectValidation.error);
    }
    if (raceMode === 'virtual' && virtualWindowStart && virtualWindowEnd && virtualWindowEnd < virtualWindowStart) {
      return setError('Virtual run end date cannot be earlier than the start date.');
    }
    if (!registrationRedirectEnabled && (onlinePaymentEnabled || manualPaymentEnabled) && !distances.some((distance) => distance.price > 0)) return setError('Set a price on at least one distance before enabling payment.');
    if (!registrationRedirectEnabled && manualPaymentEnabled && !manualPaymentInstructions.trim()) return setError('Add payment instructions for runners (for example, Cash, GCash, or bank-transfer details).');

    setSaving(true);
    try {
      const raceId = editingId || `race_${Date.now()}`;
      const existing = editingId ? races.find((r) => r.id === editingId) : undefined;
      const primaryOrganizerId = existing?.createdBy || actorUid;
      const teamOrganizerIds = [...new Set(organizerIds)]
        .filter((organizerId) => organizerId && organizerId !== primaryOrganizerId)
        .slice(0, 20);
      const savedDistances = [...distances].sort((a, b) => a.km - b.km).map(draftToDistance);
      const [storedPosterImage, storedRouteGpxUrl, storedInclusionImage, storedManualPaymentQrImage, storedRaceBibTemplateImage] = await Promise.all([
        storeRaceImage(posterImage, raceId, 'poster', existing?.posterImage),
        storeRouteGpx(raceId),
        storeRaceImage(inclusionImage, raceId, 'inclusion', existing?.inclusionImage),
        storeRaceImage(manualPaymentQrImage, raceId, 'payment-qr', existing?.manualPaymentQrImage),
        storeRaceImage(raceBibTemplateImage, raceId, 'bib-default', existing?.raceBibTemplateImage),
      ]);
      // Ignore templates from a distance that an organizer has removed before
      // saving. Matching uses the runner's stored distance label, e.g. "12K".
      // Upload only fresh base64 data; already-stored asset URLs are retained.
      const savedDistanceBibTemplates = Object.fromEntries(await Promise.all(
        savedDistances
          .filter((distance) => raceBibTemplatesByDistance[distance.label]?.image)
          .map(async (distance) => {
            const template = raceBibTemplatesByDistance[distance.label];
            return [distance.label, {
              ...template,
              image: await storeRaceImage(template.image, raceId, `bib-${distance.label}`, existing?.raceBibTemplatesByDistance?.[distance.label]?.image),
            }] as const;
          }),
      )) as Record<string, RaceBibTemplate>;
      const savedEntryCategoryBibTemplates = Object.fromEntries(await Promise.all(
        entryCategories
          .filter((entryCategory) => raceBibTemplatesByEntryCategory[entryCategory]?.image)
          .map(async (entryCategory) => {
            const template = raceBibTemplatesByEntryCategory[entryCategory]!;
            return [entryCategory, {
              ...template,
              image: await storeRaceImage(template.image, raceId, `bib-${entryCategory}`, existing?.raceBibTemplatesByEntryCategory?.[entryCategory]?.image),
            }] as const;
          }),
      )) as Partial<Record<RaceEntryCategory, RaceBibTemplate>>;
      const effectiveTestRunnerUid = isTestRace ? (testRunnerUid.trim() || actorUid) : '';
      const effectiveCheckpoints = checkpoints
        // Virtual runners never pass a staffed Check-In desk.
        .filter((c) => raceMode !== 'virtual' || c.type !== 'checkin')
        .map((c, idx) => ({
          id: c.id,
          label: c.label.trim(),
          order: idx,
          type: c.type,
          ...(c.routeCheckpoint ? { routeCheckpoint: c.routeCheckpoint } : {}),
          ...(c.type === 'intermediate' ? { mandatory: c.mandatory !== false } : {}),
          ...((c.type === 'intermediate' || c.type === 'finish') && c.cutoffMinutes ? { cutoffMinutes: Number(c.cutoffMinutes) } : {}),
        }));
      const record: Race = {
        id: raceId,
        name: name.trim(),
        date,
        ...(raceMode === 'virtual' ? {
          raceMode: 'virtual' as RaceMode,
          ...(virtualWindowStart ? { virtualWindowStart } : {}),
          ...(virtualWindowEnd ? { virtualWindowEnd } : {}),
        } : { raceMode: 'onsite' as RaceMode }),
        registrationOpen,
        ...(registrationRedirectEnabled ? { registrationRedirectEnabled: true } : {}),
        ...(redirectValidation.normalizedUrl ? { registrationRedirectUrl: redirectValidation.normalizedUrl } : {}),
        ...(isMysteryRace ? { isMysteryRace: true } : {}),
        ...(isTestRace ? { isTestRace: true, testRunnerUid: effectiveTestRunnerUid } : {}),
        onlinePaymentEnabled,
        paymentFeeMode,
        manualPaymentEnabled,
        ...(manualPaymentEnabled ? {
          manualPaymentInstructions: manualPaymentInstructions.trim(),
          ...(storedManualPaymentQrImage ? { manualPaymentQrImage: storedManualPaymentQrImage } : {}),
        } : {}),
        ...(registrationCloseDate ? { registrationCloseDate } : {}),
        checkpoints: effectiveCheckpoints,
        ageCategories: ageCategories.map(draftToAgeCategory),
        ...(youngestRunnerAwardEnabled ? { youngestRunnerAwardEnabled: true } : {}),
        ...(oldestRunnerAwardEnabled ? { oldestRunnerAwardEnabled: true } : {}),
        penaltyAffectsCutoff,
        distances: savedDistances,
        entryCategories,
        inclusions: inclusions.map((i) => i.text.trim()).filter(Boolean),
        createdBy: primaryOrganizerId,
        ...(teamOrganizerIds.length ? { organizerIds: teamOrganizerIds } : {}),
        createdAt: existing?.createdAt || new Date().toISOString(),
        ...(existing?.gunStartTime ? { gunStartTime: existing.gunStartTime } : {}),
        ...(existing?.waveStartTimes ? { waveStartTimes: existing.waveStartTimes } : {}),
        ...(existing?.liveBroadcastEnabled ? { liveBroadcastEnabled: true } : {}),
        ...(existing?.livestreamUrl ? { livestreamUrl: existing.livestreamUrl } : {}),
        ...(existing?.routeMapUrl ? { routeMapUrl: existing.routeMapUrl } : {}),
        ...(storedPosterImage ? { posterImage: storedPosterImage } : {}),
        ...(storedRouteGpxUrl ? {
          routeGpxUrl: storedRouteGpxUrl,
          routeGpxFileName: routeGpxFileName || existing?.routeGpxFileName || 'race-route.gpx',
          routeGpxUploadedAt: routeGpxFile ? new Date().toISOString() : existing?.routeGpxUploadedAt || new Date().toISOString(),
        } : {}),
        ...(storedInclusionImage ? { inclusionImage: storedInclusionImage } : {}),
        ...(storedRaceBibTemplateImage ? { raceBibTemplateImage: storedRaceBibTemplateImage } : {}),
        ...(raceBibCustomFont ? { raceBibCustomFont } : {}),
        ...(storedRaceBibTemplateImage || Object.keys(savedDistanceBibTemplates).length || Object.keys(savedEntryCategoryBibTemplates).length ? {
          raceBibLayout: { bibNumberX, bibNumberY, raffleNumberX, raffleNumberY, qrCodeX, qrCodeY, qrCodeSize, runnerNameX, runnerNameY, bibNumberSize, raffleNumberSize, runnerNameSize, bibNumberColor, raffleNumberColor, runnerNameColor, bibNumberStrokeColor, raffleNumberStrokeColor, runnerNameStrokeColor, bibNumberStrokeWidth, raffleNumberStrokeWidth, runnerNameStrokeWidth, bibNumberFont, raffleNumberFont, runnerNameFont },
        } : {}),
        ...(showRaffleNumber ? { raceBibShowRaffleNumber: true } : {}),
        ...(showQrCode ? { raceBibShowQrCode: true } : {}),
        ...(Object.keys(savedDistanceBibTemplates).length ? { raceBibTemplatesByDistance: savedDistanceBibTemplates } : {}),
        ...(Object.keys(savedEntryCategoryBibTemplates).length ? { raceBibTemplatesByEntryCategory: savedEntryCategoryBibTemplates } : {}),
      };
      if (existing) {
        // Patch only changed settings; never overwrite a concurrent start, finish,
        // timing penalty/ineligibility map, or publication, and never patch
        // payment.configure-owned keys when the caller lacks payment.configure.
        const patch = buildRaceSetupUpdatePatch(existing, record, {
          operationalKeys: RACE_SETUP_OPERATIONAL_KEYS,
          canConfigurePayments: can('payment.configure'),
          deleteSentinel: deleteField(),
        });
        if (Object.keys(patch).length) await runTransaction(db, async (transaction) => {
          const raceRef = doc(db, 'races', raceId);
          const latest = await transaction.get(raceRef);
          if (!latest.exists()) throw new Error('Race no longer exists.');
          if ('checkpoints' in patch) {
            const merged = mergeRouteCheckpointDrafts(checkpoints, (latest.data() as Race).checkpoints, checkpointBaselineRef.current);
            patch.checkpoints = merged.map((cp, order) => ({ id: cp.id, label: cp.label.trim(), type: cp.type, order, ...(cp.routeCheckpoint ? { routeCheckpoint: cp.routeCheckpoint } : {}), ...(cp.type === 'intermediate' ? { mandatory: cp.mandatory } : {}), ...((cp.type === 'intermediate' || cp.type === 'finish') && cp.cutoffMinutes ? { cutoffMinutes: Number(cp.cutoffMinutes) } : {}) }));
          }
          transaction.update(raceRef, patch as UpdateData<Race>);
        });
      } else await setDoc(doc(db, 'races', raceId), record);

      const canSaveCoupons = can('payment.configure');
      if (canSaveCoupons && !isE2e) {
        const couponOps = buildCouponBatchOperations({
          raceId,
          existingCoupons: editingId ? loadedCoupons : [],
          distances: distances.map((d) => ({
            id: d.id,
            label: `${d.km}K`,
            price: d.price,
            coupons: d.coupons,
          })),
          nowIso: new Date().toISOString(),
        });
        const totalOps = couponOps.creates.length + couponOps.updates.length + couponOps.deletes.length;
        if (totalOps > 0) {
          const batch = writeBatch(db);
          for (const created of couponOps.creates) {
            batch.set(doc(db, 'races', raceId, 'coupons', created.id), created);
          }
          for (const updated of couponOps.updates) {
            batch.update(doc(db, 'races', raceId, 'coupons', updated.id), updated.patch);
          }
          for (const removedId of couponOps.deletes) {
            batch.delete(doc(db, 'races', raceId, 'coupons', removedId));
          }
          await batch.commit();
        }
      }

      if (record.isTestRace === true && !isE2e) {
        const previousTestRunnerUid = existing?.isTestRace
          ? (existing.testRunnerUid?.trim() || existing.createdBy)
          : '';
        const assignedAccount = testRunnerLookupMap.get(effectiveTestRunnerUid);
        const assignedName = assignedAccount?.displayName || (effectiveTestRunnerUid === actorUid ? actorDisplayName : '') || 'Assigned Test Runner';
        try {
          const seeded = await seedTestRaceRunner({
            race: record,
            targetUid: effectiveTestRunnerUid,
            targetDisplayName: assignedName,
          });
          if (previousTestRunnerUid && previousTestRunnerUid !== effectiveTestRunnerUid) {
            try {
              await removeSeededTestRaceRunnerIfUnused(raceId, previousTestRunnerUid);
            } catch {
              // Best-effort cleanup when reassigning the test runner.
            }
          }
          notify({
            tone: 'success',
            title: seeded.created ? 'Test run ready' : 'Test run updated',
            message: seeded.created
              ? `Assigned ${assignedName} as Test Runner (Bib #${seeded.runner.bibNumber}).`
              : `Test Runner for ${assignedName} already active on Bib #${seeded.runner.bibNumber}.`,
          });
        } catch (seedErr) {
          console.warn('Test run saved, but seeding test runner failed:', seedErr);
          notify({
            tone: 'error',
            title: 'Race saved, test runner not seeded',
            message: seedErr instanceof Error && seedErr.message ? seedErr.message : 'Click Seed Runner on the race card to retry.',
          });
        }
      }

      if (canAttachSavedCourses) {
        const savedDistanceIds = new Set(savedDistances.map((distance) => distance.id));
        const queuedEntries = Object.entries(pendingCourseAttachments)
          .filter(([distanceId, optionKey]) => savedDistanceIds.has(distanceId) && savedRouteByKey.get(optionKey)?.readyToAttach);
        if (queuedEntries.length > 0) {
          let attachedCount = 0;
          const attachFailures: string[] = [];
          const targetStarted = Boolean(
            existing &&
              (existing.gunStartTime || existing.completedAt || (existing.waveStartTimes && Object.keys(existing.waveStartTimes).length > 0)),
          );
          for (const [distanceId, optionKey] of queuedEntries) {
            const option = savedRouteByKey.get(optionKey);
            if (!option) continue;
            try {
              await attachSavedStudioRouteToRace({
                actorUid,
                actorName: actorDisplayName?.trim() || 'Organizer',
                race: record,
                distanceId,
                option,
                overrideFreeze: targetStarted,
                reason: courseFreezeReason.trim() || undefined,
              });
              attachedCount += 1;
            } catch (attachErr) {
              const distLabel = savedDistances.find((d) => d.id === distanceId)?.label || distanceId;
              attachFailures.push(`${distLabel}: ${attachErr instanceof Error ? attachErr.message : 'Attach failed'}`);
            }
          }
          setPendingCourseAttachments({});
          setSelectedSavedRouteByDistance({});
          setCourseFreezeReason('');
          if (attachedCount > 0 || attachFailures.length > 0) {
            notify({
              tone: attachFailures.length > 0 ? 'info' : 'success',
              title: attachFailures.length > 0 ? 'Race saved with course warnings' : 'Saved routes attached',
              message:
                attachFailures.length > 0
                  ? `${attachedCount} course(s) attached. Could not attach: ${attachFailures.join('; ')}`
                  : `${attachedCount} saved Route Studio ${attachedCount === 1 ? 'course was' : 'courses were'} attached and published.`,
            });
          }
        }
      }

      raceSetupDraft.clearCurrentDraft();
      if (!existing) {
        loadForEdit(record, 'courses');
        notify({ tone: 'success', title: 'Event created', message: 'Attach and publish the GPS course for each race distance, or return to the event list.' });
      } else resetForm();
    } catch (err: any) {
      setError(err.message || 'Failed to save race.');
    } finally {
      setSaving(false);
    }
  };

  const canDeleteTest = (race: Race) =>
    canDeleteTestRace(race, {
      uid: actorUid,
      role,
      isSuperAdmin: authority,
      canEditRace: can('race.edit'),
      inScope: inScope(race),
    });

  const handleDelete = async (race: Race) => {
    if (deletingRaceId) return;
    const deletingTestRun = isTestRaceDoc(race);
    const confirmed = await confirm(
      deletingTestRun
        ? {
            title: 'Delete Test Run?',
            message: `Permanently delete "${race.name}" along with its seeded test runner, test checkpoint scans, and test live results? This cannot be undone.`,
            confirmLabel: 'Delete Test Run',
            cancelLabel: 'Keep Test Run',
            destructive: true,
          }
        : {
            title: 'Delete this race?',
            message: 'Already-recorded chip reads are kept, but this race setup will be removed permanently.',
            confirmLabel: 'Delete race',
            cancelLabel: 'Keep race',
            destructive: true,
          },
    );
    if (!confirmed) return;
    setDeletingRaceId(race.id);
    try {
      if (!isE2e) {
        if (deletingTestRun) {
          await deleteTestRace(race);
        } else {
          await deleteDoc(doc(db, 'races', race.id));
        }
      }
      if (editingId === race.id) {
        raceSetupDraft.clearCurrentDraft();
        resetForm();
      }
      notify({
        title: deletingTestRun ? 'Test Run deleted' : 'Race deleted',
        message: deletingTestRun ? `"${race.name}" and its sandbox test data were removed.` : undefined,
        tone: 'success',
      });
    } catch (err) {
      console.warn('Failed to delete race:', err);
      notify({
        title: deletingTestRun ? 'Failed to delete Test Run' : 'Failed to delete race',
        message: err instanceof Error ? err.message : 'Please try again.',
        tone: 'error',
      });
    } finally {
      setDeletingRaceId(null);
    }
  };

  const handleSeedTestRunner = async (race: Race) => {
    setSeedingRaceId(race.id);
    const targetUid = resolveAssignedTestRunnerUid(race) || actorUid;
    const assignedAccount = testRunnerLookupMap.get(targetUid);
    const targetDisplayName = assignedAccount?.displayName || (targetUid === actorUid ? actorDisplayName : '') || 'Test Runner';
    try {
      const seeded = await seedTestRaceRunner({
        race,
        targetUid,
        targetDisplayName,
      });
      notify({
        tone: 'success',
        title: seeded.created ? 'Test Runner seeded' : 'Test Runner already exists',
        message: `Linked to ${targetDisplayName} on Bib #${seeded.runner.bibNumber}.`,
      });
    } catch (err) {
      console.warn('Failed to seed test runner:', err);
      notify({
        tone: 'error',
        title: 'Could not seed test runner',
        message: err instanceof Error && err.message ? err.message : 'Please try again.',
      });
    } finally {
      setSeedingRaceId(null);
    }
  };

  const handleGenerateRunnerReport = async (race: Race) => {
    setReportBusyRaceId(race.id);
    try {
      const snapshot = await getDocs(query(collection(db, 'runners'), where('raceId', '==', race.id)));
      const runners: RunnerProfile[] = [];
      snapshot.forEach((docSnap) => runners.push(docSnap.data() as RunnerProfile));

      if (!(await generateRunnerRosterPdf(race, runners))) {
        notify({ title: 'No registered runners for this race yet.', tone: 'info' });
      }
    } catch (err) {
      console.warn('Failed to generate runner report:', err);
      notify({
        title: 'Failed to generate runner report',
        message: 'Please try again.',
        tone: 'error',
      });
    } finally {
      setReportBusyRaceId(null);
    }
  };

  const handleGenerateRaceBibs = async (race: Race, distanceLabel?: string) => {
    if (!hasRaceBibTemplate(race)) {
      notify({
        title: 'Upload a blank race bib layout first',
        message: 'Upload and save at least one blank race bib layout before exporting PDFs.',
        tone: 'info',
      });
      return;
    }
    setRaceBibPdfBusyRaceId(race.id);
    try {
      const snapshot = await getDocs(query(collection(db, 'runners'), where('raceId', '==', race.id)));
      const runners: RunnerProfile[] = [];
      snapshot.forEach((docSnap) => runners.push(docSnap.data() as RunnerProfile));
      const selectedRunners = distanceLabel ? runners.filter((runner) => runner.distance === distanceLabel) : runners;
      const count = await generateRaceBibsPdf(race, selectedRunners, distanceLabel);
      if (!count) {
        notify({
          title: distanceLabel ? `No registered runners for ${distanceLabel} yet.` : 'No registered runners for this race yet.',
          tone: 'info',
        });
      }
    } catch (err) {
      console.warn('Failed to generate race bib PDF:', err);
      const detail = err instanceof Error ? err.message : 'Please try again.';
      notify({
        title: `Failed to prepare the ${distanceLabel || 'all-race-bibs'} PDF`,
        message: detail,
        tone: 'error',
      });
    } finally {
      setRaceBibPdfBusyRaceId(null);
    }
  };

  const registrationUrl = (raceId: string) => `https://racepulseph.com/?register=${encodeURIComponent(raceId)}`;

  const copyRegistrationUrl = async () => {
    if (!qrRace) return;
    const url = registrationUrl(qrRace.id);
    try {
      await navigator.clipboard.writeText(url);
      notify({ title: 'Registration link copied', tone: 'success' });
    } catch {
      notify({ title: 'Copy link manually', message: url, tone: 'info' });
    }
  };

  const downloadRegistrationQr = () => {
    if (!qrRace || !registrationQrRef.current) return;
    const source = new XMLSerializer().serializeToString(registrationQrRef.current);
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n${source}`;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${qrRace.name.replace(/[^a-z0-9]+/gi, '-').replace(/(^-|-$)/g, '').toLowerCase() || 'race'}-registration-qr.svg`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const editingRace = editingId ? races.find((race) => race.id === editingId) : undefined;
  const canAttachSavedCourses = can('routes.view') && can('routes.assign') && can('routes.publish');
  const savedStudioRoutes = useMemo<SavedStudioRouteOption[]>(
    () => collectSavedStudioRoutes(routeStoreState, publishedCatalog),
    [routeStoreState, publishedCatalog],
  );
  const savedRouteByKey = useMemo(
    () => new Map(savedStudioRoutes.map((route) => [route.key, route])),
    [savedStudioRoutes],
  );
  const editingRaceTimingStarted = Boolean(
    editingRace &&
      (editingRace.gunStartTime ||
        editingRace.completedAt ||
        (editingRace.waveStartTimes && Object.keys(editingRace.waveStartTimes).length > 0)),
  );
  const sortedDraftDistances = useMemo(
    () => [...distances].sort((a, b) => a.km - b.km),
    [distances],
  );
  const unsavedDraftDistances = useMemo(() => {
    if (!editingRace) return sortedDraftDistances;
    const savedIds = new Set(editingRace.distances.map((distance) => distance.id));
    return sortedDraftDistances.filter((distance) => !savedIds.has(distance.id));
  }, [editingRace, sortedDraftDistances]);

  const handleAttachSavedCourseNow = async (distanceId: string, optionKey: string) => {
    if (!editingRace || !canAttachSavedCourses || attachingDistanceId) return;
    const option = savedRouteByKey.get(optionKey);
    if (!option) {
      notify({ tone: 'error', title: 'Select a saved route', message: 'Choose a valid Route Studio course first.' });
      return;
    }
    if (!option.readyToAttach) {
      notify({
        tone: 'error',
        title: 'Route is incomplete',
        message: option.readinessIssue || 'Open this route in Route Studio and add Start and Finish markers first.',
      });
      return;
    }
    if (editingRaceTimingStarted && !courseFreezeReason.trim()) {
      notify({
        tone: 'error',
        title: 'Override reason required',
        message: 'Race timing has started. Enter a short correction reason before attaching or replacing a course.',
      });
      return;
    }

    setAttachingDistanceId(distanceId);
    try {
      const res = await attachSavedStudioRouteToRace({
        actorUid,
        actorName: actorDisplayName?.trim() || 'Organizer',
        race: editingRace,
        distanceId,
        option,
        overrideFreeze: editingRaceTimingStarted,
        reason: courseFreezeReason.trim() || undefined,
      });
      setReplacingCourseDistanceId(null);
      setCourseFreezeReason('');
      setSelectedSavedRouteByDistance((prev) => {
        const next = { ...prev };
        delete next[distanceId];
        return next;
      });
      if (isE2e) {
        setAttachedCourses(getPublishedCoursesForRace(editingRace.id));
      }
      notify({
        tone: res.cloudSync.state === 'failed' ? 'info' : 'success',
        title: res.cloudSync.state === 'failed' ? 'Attached locally (sync warning)' : 'Course attached and published',
        message:
          res.cloudSync.state === 'failed'
            ? res.cloudSync.message || `Attached "${option.title}" to ${res.publication.distanceLabel}, but cloud sync failed.`
            : `"${option.title}" is now published on ${res.publication.distanceLabel} (v${res.publication.versionNumber}).`,
      });
    } catch (attachErr) {
      notify({
        tone: 'error',
        title: 'Could not attach route',
        message: attachErr instanceof Error ? attachErr.message : 'Try again or inspect the route in Route Studio.',
      });
    } finally {
      setAttachingDistanceId(null);
    }
  };
  const redirectValidationState = useMemo(
    () => validateRegistrationRedirectConfig(registrationRedirectEnabled, registrationRedirectUrl),
    [registrationRedirectEnabled, registrationRedirectUrl],
  );
  const showRedirectUrlError = redirectUrlTouched && !redirectValidationState.ok;
  const previewRedirectUrl =
    redirectValidationState.ok && redirectValidationState.normalizedUrl
      ? redirectValidationState.normalizedUrl
      : undefined;
  const qrRedirectUrl = qrRace ? getRaceRegistrationRedirectUrl(qrRace) : undefined;
  const canManageOrganizerTeam = can('race.team') && (!editingRace || authority || editingRace.createdBy === actorUid);
  const filteredRaces = useMemo(() => {
    const term = raceSearch.trim().toLowerCase();
    if (!term) return races;
    return races.filter(
      (r) =>
        r.name.toLowerCase().includes(term) ||
        r.date.toLowerCase().includes(term) ||
        r.id.toLowerCase().includes(term),
    );
  }, [races, raceSearch]);

  return (
    <AdminPageShell>
      <AdminPageHeader
        icon={<Flag className="w-5 h-5" aria-hidden="true" />}
        title="Race Setup"
        subtitle="Configure event dates, distances, checkpoints, payment rules, inclusions, and race bib layouts."
        actions={
          editingId && can('race.create') ? (
            <button
              type="button"
              onClick={resetForm}
              className="min-h-11 px-4 py-2 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition"
            >
              <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Create New Race</span>
            </button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start min-w-0">
        <div className="xl:col-span-8 min-w-0 glass-panel p-4 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold font-display text-[var(--text-primary)] flex items-center gap-2">
              <Flag className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
              <span>{editingId ? `Edit ${editingRace?.name || 'Race'}` : 'Create Race'}</span>
            </h2>
            {editingId && (
              <span className="font-mono text-xs text-[var(--text-secondary)] truncate">{editingId}</span>
            )}
          </div>

          {canEditSetup && (
            <DraftStatusBanner
              isOnline={raceSetupDraft.isOnline}
              isDirty={isRaceDraftDirty}
              lastSavedAt={raceSetupDraft.lastSavedAt}
              hadOmittedLocalBinary={raceSetupDraft.hadOmittedLocalBinary}
              pendingRecovery={raceSetupDraft.pendingRecovery}
              otherSavedDrafts={raceSetupDraft.otherSavedDrafts}
              entityNoun="race"
              onRestore={(targetKey) => {
                if (targetKey === 'new' && editingId !== null) {
                  resetForm();
                  raceSetupDraft.restoreDraft('new');
                } else {
                  raceSetupDraft.restoreDraft(targetKey);
                }
              }}
              onDiscard={(targetKey) => raceSetupDraft.discardDraft(targetKey)}
            />
          )}

        <form hidden={!editingId && !can('race.create')} onSubmit={handleSave} onInvalidCapture={(event) => {
          const field = event.target as HTMLElement;
          const firstInvalid = event.currentTarget.querySelector('input:invalid, select:invalid, textarea:invalid');
          event.preventDefault();
          if (field !== firstInvalid) return;
          const section = field.closest<HTMLElement>('[data-setup-section]')?.dataset.setupSection as SetupSectionId | undefined;
          if (section) setActiveSetupSection(section);
          requestAnimationFrame(() => { field.focus(); field.scrollIntoView({ block: 'center' }); });
          setError((field as HTMLInputElement).validationMessage || 'Check the highlighted field before saving.');
        }} className="space-y-4 min-w-0">
          <nav ref={setupNavigationRef} aria-label="Event maker sections" className="grid grid-cols-2 sm:grid-cols-3 gap-2 border-b border-[var(--border-default)] pb-4 scroll-mt-4">
            {SETUP_SECTIONS.map((section, index) => (
              <button key={section.id} type="button" aria-current={activeSetupSection === section.id ? 'step' : undefined} onClick={() => setActiveSetupSection(section.id)} className={`min-h-12 min-w-0 rounded-lg border px-3 py-2 text-left text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${activeSetupSection === section.id ? 'border-red-600 bg-red-700 text-white' : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50'}`}>
                <span className="mr-2 tabular-nums">{index + 1}.</span>{section.title}
              </button>
            ))}
          </nav>
          <div className="pb-2">
            <h3 className="text-xl font-semibold text-[var(--text-primary)]">{SETUP_SECTIONS.find((section) => section.id === activeSetupSection)?.title}</h3>
            <p className="text-sm text-[var(--text-secondary)] mt-1">{SETUP_SECTIONS.find((section) => section.id === activeSetupSection)?.description}</p>
          </div>
          <SetupSection id="details" active={activeSetupSection}>
          <div>
            <label htmlFor="race-setup-name" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Race Name</label>
            <input
              id="race-setup-name"
              disabled={(!!editingId && !can('race.edit'))}
              type="text"
              required
              aria-invalid={error && !name.trim() ? 'true' : 'false'}
              aria-describedby={error ? 'race-setup-form-error' : undefined}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full min-h-11 glass-inset px-4 py-3 text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
              placeholder="EX: ANNUAL MARATHON CHAMPIONSHIP"
            />
          </div>
          <div>
            <label htmlFor="race-setup-date" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Race Date</label>
            <DatePicker
              id="race-setup-date"
              disabled={!!editingId && !can('race.edit')}
              required
              clearable={false}
              aria-invalid={error && !date.trim() ? 'true' : 'false'}
              aria-describedby={error ? 'race-setup-form-error' : undefined}
              value={date}
              onChange={setDate}
              surface="inset"
              size="lg"
              placeholder="Select race date"
            />
          </div>
          <div className="glass-inset p-3 space-y-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Race Format</p>
              <p className="text-xs text-[var(--text-secondary)] mt-1">Choose whether this event uses the on-site timing system or runs as a Virtual Race with timestamped photo proofs.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Race format">
              <button
                type="button"
                role="radio"
                aria-checked={raceMode === 'onsite'}
                disabled={(!!editingId && !can('race.edit'))}
                onClick={() => setRaceMode('onsite')}
                className={`min-h-11 rounded-xl border p-3 text-left transition flex items-start gap-3 disabled:opacity-50 ${
                  raceMode === 'onsite'
                    ? 'border-red-600 bg-red-600/10 text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-red-500/40'
                }`}
              >
                <Radio className={`w-4 h-4 mt-0.5 shrink-0 ${raceMode === 'onsite' ? 'text-red-600 dark:text-red-400' : 'text-[var(--text-secondary)]'}`} aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-[var(--text-primary)]">On-Site Race</span>
                  <span className="block text-xs text-[var(--text-secondary)] mt-0.5">Live timing console, gun start, and RFID or manual checkpoints.</span>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={raceMode === 'virtual'}
                disabled={(!!editingId && !can('race.edit'))}
                onClick={() => {
                  setRaceMode('virtual');
                  // Virtual runners have no Check-In desk; keep Start, Finish and
                  // every GPS course checkpoint the organizer already configured.
                  setCheckpoints((current) => current.filter((cp) => cp.type !== 'checkin'));
                }}
                className={`min-h-11 rounded-xl border p-3 text-left transition flex items-start gap-3 disabled:opacity-50 ${
                  raceMode === 'virtual'
                    ? 'border-red-600 bg-red-600/10 text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-red-500/40'
                }`}
              >
                <Camera className={`w-4 h-4 mt-0.5 shrink-0 ${raceMode === 'virtual' ? 'text-red-600 dark:text-red-400' : 'text-[var(--text-secondary)]'}`} aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-[var(--text-primary)]">Virtual Race</span>
                  <span className="block text-xs text-[var(--text-secondary)] mt-0.5">No timing hardware. Runners run your course on their own time with a Race Bib, timestamped photos and phone GPS.</span>
                </span>
              </button>
            </div>
            {raceMode === 'virtual' && (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  Valid only on the <strong className="text-[var(--text-primary)]">Race Date</strong> above (12:00 AM to 11:59 PM PHT). There is no gun start or finish line: runners can start and finish anytime on that day. They must turn on GPS and use the in-app camera for their Start and Finish photos, and any route checkpoints ping automatically as they pass.
                </p>
              </div>
            )}
          </div>

          </SetupSection>
          <SetupSection id="registration" active={activeSetupSection}>

          <div className="glass-inset p-3 space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span>
                <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Registration status</span>
                <span className="block text-xs text-[var(--text-secondary)] mt-1">Only open races appear on the public registration page.</span>
              </span>
              <input disabled={(!!editingId && !can('race.registration'))}
                type="checkbox"
                checked={registrationOpen}
                onChange={(e) => setRegistrationOpen(e.target.checked)}
                className="rp-checkbox shrink-0"
              />
            </label>
            <div>
              <label htmlFor="race-setup-close-date" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Registration closes on <span className="normal-case font-normal text-[var(--text-secondary)]">(optional)</span></label>
              <DatePicker
                id="race-setup-close-date"
                value={registrationCloseDate}
                max={date || undefined}
                onChange={setRegistrationCloseDate}
                disabled={(!registrationOpen) || (!!editingId && !can('race.registration'))}
                clearable
                surface="inset"
                size="md"
                placeholder="No closing date"
                triggerClassName="text-xs"
              />
            </div>
            <div className="border-t border-[var(--border-default)] pt-3 space-y-2.5">
              <label htmlFor="race-setup-redirect-enabled" className="flex items-center justify-between gap-3 cursor-pointer">
                <span>
                  <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Use external registration link</span>
                  <span className="block text-xs text-[var(--text-secondary)] mt-1">When checked, clicking Register and scanning the event QR redirect runners to the link below instead of RacePulsePH&apos;s built-in registration form.</span>
                </span>
                <input
                  id="race-setup-redirect-enabled"
                  name="registrationRedirectEnabled"
                  disabled={!!editingId && !can('race.registration')}
                  type="checkbox"
                  checked={registrationRedirectEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setRegistrationRedirectEnabled(checked);
                    if (!checked) setRedirectUrlTouched(false);
                  }}
                  className="rp-checkbox shrink-0"
                />
              </label>
              {(registrationRedirectEnabled || registrationRedirectUrl.trim().length > 0) && (
                <div className="space-y-1.5">
                  <label htmlFor="race-setup-redirect-url" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                    Redirection link{' '}
                    {registrationRedirectEnabled ? (
                      <span className="normal-case font-normal text-red-700 dark:text-red-400">(required while checked)</span>
                    ) : (
                      <span className="normal-case font-normal text-[var(--text-secondary)]">(saved for when redirection is checked)</span>
                    )}
                  </label>
                  <p id="race-setup-redirect-hint" className="text-xs text-[var(--text-secondary)]">
                    Enter a full http:// or https:// registration URL (for example, https://partner.example.ph/register).
                  </p>
                  <input
                    id="race-setup-redirect-url"
                    name="registrationRedirectUrl"
                    type="url"
                    inputMode="url"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={MAX_REGISTRATION_REDIRECT_URL_LENGTH}
                    required={registrationRedirectEnabled}
                    disabled={!!editingId && !can('race.registration')}
                    value={registrationRedirectUrl}
                    onChange={(e) => {
                      setRegistrationRedirectUrl(e.target.value);
                      if (redirectUrlTouched && validateRegistrationRedirectConfig(registrationRedirectEnabled, e.target.value).ok) {
                        setRedirectUrlTouched(false);
                      }
                    }}
                    onBlur={() => {
                      if (registrationRedirectEnabled || registrationRedirectUrl.trim().length > 0) {
                        setRedirectUrlTouched(true);
                      }
                    }}
                    aria-invalid={showRedirectUrlError ? 'true' : 'false'}
                    aria-describedby={
                      showRedirectUrlError
                        ? 'race-setup-redirect-hint race-setup-redirect-error'
                        : 'race-setup-redirect-hint'
                    }
                    placeholder="https://example.com/register"
                    className={`w-full min-h-11 glass-inset px-3 py-2 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50 disabled:opacity-50 ${
                      showRedirectUrlError ? 'border-red-600 dark:border-red-500' : ''
                    }`}
                  />
                  {showRedirectUrlError && !redirectValidationState.ok && (
                    <p id="race-setup-redirect-error" role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">
                      {redirectValidationState.error}
                    </p>
                  )}
                  {previewRedirectUrl && (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-xs text-[var(--text-secondary)] truncate">
                        {registrationRedirectEnabled ? 'Active destination ready' : 'Saved destination (inactive)'}
                      </span>
                      <a
                        href={previewRedirectUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-red-700 hover:border-red-600/50 dark:text-red-400 shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Test link</span>
                        <span className="sr-only"> (opens in a new tab)</span>
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          </SetupSection>
          <SetupSection id="details" active={activeSetupSection}>
          <div className="glass-inset p-3 space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span>
                <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Mystery race</span>
                <span className="block text-xs text-[var(--text-secondary)] mt-1">Show as a Mystery Race teaser card with a masked poster and hidden distances, inclusions, and route. Registration stays locked until you turn this off.</span>
              </span>
              <input
                disabled={!!editingId && !can('race.edit')}
                type="checkbox"
                checked={isMysteryRace}
                onChange={(e) => setIsMysteryRace(e.target.checked)}
                className="rp-checkbox shrink-0"
              />
            </label>
            <div className="border-t border-[var(--border-default)] pt-3 space-y-2.5">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span>
                  <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Test run (Runner simulator)</span>
                  <span className="block text-xs text-[var(--text-secondary)] mt-1">Hide from public pages, regular runners, stats, and badges. Only the organizer team, admins, and the assigned test runner can view this event, labeled as Test Run.</span>
                </span>
                <input
                  disabled={!!editingId && !can('race.edit')}
                  type="checkbox"
                  checked={isTestRace}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIsTestRace(checked);
                    if (checked && !testRunnerUid.trim()) {
                      setTestRunnerUid(actorUid);
                    }
                  }}
                  className="rp-checkbox shrink-0"
                />
              </label>
              {isTestRace && (() => {
                const effectiveRunnerUid = testRunnerUid.trim() || actorUid;
                const assignedRunner = testRunnerLookupMap.get(effectiveRunnerUid);
                const assignedRunnerLabel = assignedRunner?.displayName
                  || (effectiveRunnerUid === actorUid ? actorDisplayName : '')
                  || `Account ${effectiveRunnerUid.slice(0, 8)}...`;
                return (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-3 text-xs space-y-2.5">
                    <div className="space-y-1">
                      <p className="font-semibold text-[var(--text-primary)]">
                        Test Run sandbox settings
                      </p>
                      <p className="text-[var(--text-secondary)]">
                        Organizer: <strong className="text-[var(--text-primary)]">{actorDisplayName || 'Your account'}</strong> (plus any team members below).
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="race-setup-test-runner" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                        Assigned test runner
                      </label>
                      <Select
                        id="race-setup-test-runner"
                        aria-label="Assigned test runner"
                        value={effectiveRunnerUid}
                        onChange={(selectedUid) => {
                          if (selectedUid) setTestRunnerUid(selectedUid);
                        }}
                        disabled={!!editingId && !can('race.edit')}
                        searchable={testRunnerSelectOptions.length >= 6}
                        searchPlaceholder="Filter accounts by name, email, or role..."
                        surface="card"
                        size="md"
                        triggerClassName="text-xs"
                        options={testRunnerSelectOptions}
                      />
                      {!canViewUsers && (
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={testRunnerSearchQuery}
                              disabled={!!editingId && !can('race.edit')}
                              onChange={(e) => {
                                setTestRunnerSearchQuery(e.target.value);
                                if (testRunnerSearchError) setTestRunnerSearchError('');
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleTestRunnerSearch();
                                }
                              }}
                              placeholder="Search runner or admin by name or @username"
                              aria-label="Search runner or admin by name or username"
                              className="flex-1 min-w-0 min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                            />
                            <button
                              type="button"
                              disabled={testRunnerSearchBusy || (!!editingId && !can('race.edit'))}
                              onClick={() => void handleTestRunnerSearch()}
                              className="min-h-11 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              {testRunnerSearchBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Search className="w-3.5 h-3.5" aria-hidden="true" />}
                              <span>Search</span>
                            </button>
                          </div>
                          {testRunnerSearchError && (
                            <p className="text-xs text-red-700 dark:text-red-400">{testRunnerSearchError}</p>
                          )}
                          {testRunnerSearchResults.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {testRunnerSearchResults.map((candidate) => {
                                const isChosen = effectiveRunnerUid === candidate.uid;
                                return (
                                  <button
                                    key={candidate.uid}
                                    type="button"
                                    disabled={!!editingId && !can('race.edit')}
                                    onClick={() => setTestRunnerUid(candidate.uid)}
                                    className={`min-h-10 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                                      isChosen
                                        ? 'border-amber-600 bg-amber-600 text-white'
                                        : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-amber-500/50'
                                    }`}
                                  >
                                    {candidate.displayName}{candidate.username ? ` (@${candidate.username})` : ''}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    <p className="text-[var(--text-secondary)]">
                      Runner: <strong className="text-[var(--text-primary)]">1 Test Runner</strong> registration linked to <strong className="text-[var(--text-primary)]">{assignedRunnerLabel}</strong> for Runner Page and Timing simulation.
                    </p>
                    {editingId && (() => {
                      const editingRace = races.find((r) => r.id === editingId);
                      if (!editingRace || !canDeleteTest(editingRace)) return null;
                      return (
                        <div className="pt-2 border-t border-amber-500/25 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[var(--text-secondary)]">
                            Finished testing? Remove this Test Run and all sandbox scans.
                          </span>
                          <button
                            type="button"
                            disabled={deletingRaceId === editingRace.id}
                            onClick={() => void handleDelete(editingRace)}
                            className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-red-600/35 bg-red-600/10 hover:bg-red-700 hover:text-white px-3 text-xs font-semibold text-red-700 dark:text-red-300 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {deletingRaceId === editingRace.id ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            <span>{deletingRaceId === editingRace.id ? 'Deleting...' : 'Delete Test Run'}</span>
                          </button>
                        </div>
                      );
                    })()}
                  </div>
                );
              })()}
            </div>
          </div>

          <div className="glass-inset p-3 space-y-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Organizer team</p>
              <p className="text-xs text-[var(--text-secondary)] mt-1">{canManageOrganizerTeam ? 'Add approved organizers who can edit this race, view registrations, assign chips, and run timing. The account that created the race remains the primary owner.' : 'You are a collaborator on this race. The primary organizer manages the organizer team.'}</p>
            </div>
            <Select
              aria-label="Add an approved organizer"
              value=""
              placeholder={approvedOrganizers.length ? 'Add an approved organizer...' : 'No other approved organizer accounts available'}
              onChange={(organizerId) => {
                if (organizerId) setOrganizerIds((current) => current.includes(organizerId) ? current : [...current, organizerId]);
              }}
              disabled={(!canManageOrganizerTeam || organizerIds.length >= 20) || (!!editingId && !can('race.team'))}
              searchable={approvedOrganizers.length >= 6}
              searchPlaceholder="Filter approved organizers..."
              surface="card"
              size="md"
              triggerClassName="text-xs"
              options={approvedOrganizers
                .filter((organizer) => !organizerIds.includes(organizer.uid))
                .map((organizer) => ({
                  value: organizer.uid,
                  label: `${organizer.displayName} (${organizer.email})`,
                }))}
            />
            {organizerIds.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {organizerIds.map((organizerId) => {
                  const organizer = approvedOrganizers.find((candidate) => candidate.uid === organizerId);
                  const label = organizer ? `${organizer.displayName} (${organizer.email})` : `Organizer account ${organizerId.slice(0, 8)}...`;
                  return (
                    <span key={organizerId} className="inline-flex items-center gap-2 rounded-full border border-red-500/25 bg-red-500/10 pl-3 pr-1 py-1 text-xs font-semibold text-[var(--text-primary)]">
                      {label}
                      <button type="button" disabled={(!canManageOrganizerTeam) || (!!editingId && !can('race.team'))} onClick={() => setOrganizerIds((current) => current.filter((id) => id !== organizerId))} className="min-h-8 min-w-8 flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition disabled:opacity-60" aria-label={canManageOrganizerTeam ? `Remove ${label}` : 'Only the primary organizer can change the team'} title={canManageOrganizerTeam ? `Remove ${label}` : 'Only the primary organizer can change the team'}>
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[var(--text-secondary)]">Only you can manage this race right now.</p>
            )}
          </div>
          <div className="glass-inset p-3 space-y-3">
            {registrationRedirectEnabled && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-[var(--text-secondary)]">
                <p className="font-semibold text-[var(--text-primary)]">In-app payments bypassed</p>
                <p className="mt-0.5">Online and manual payments on RacePulsePH are bypassed while external registration redirection is checked. Your saved payment settings stay intact if you turn redirection off later.</p>
              </div>
            )}
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span>
                <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Online payment</span>
                <span className="block text-xs text-[var(--text-secondary)] mt-1">Collect paid registrations securely through PayMongo. A bib is issued only after payment is confirmed.</span>
              </span>
              <input disabled={registrationRedirectEnabled || !can('payment.configure')}
                type="checkbox"
                checked={onlinePaymentEnabled}
                onChange={(e) => {
                  setOnlinePaymentEnabled(e.target.checked);
                  if (e.target.checked) setManualPaymentEnabled(false);
                }}
                className="rp-checkbox shrink-0"
              />
            </label>
            {onlinePaymentEnabled && (
              <div className="space-y-2">
                <label htmlFor="race-setup-fee-mode" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Payment processing fee</label>
                <Select
                  id="race-setup-fee-mode"
                  disabled={!can('payment.configure')}
                  value={paymentFeeMode}
                  onChange={(value) => setPaymentFeeMode(value as 'absorbed' | 'passed_on')}
                  surface="card"
                  size="md"
                  triggerClassName="text-xs"
                  options={[
                    { value: 'absorbed', label: 'Organizer absorbs the fee: runner pays the listed price' },
                    { value: 'passed_on', label: "Pass fee to runner: checkout adds PayMongo's fee" },
                  ]}
                />
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  PayMongo creates each runner&apos;s checkout link automatically for both fee modes. Want to redirect runners to your own external registration link instead?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      const target = document.getElementById('race-setup-redirect-enabled');
                      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      target?.focus();
                    }}
                    className="inline-flex items-center min-h-11 lg:min-h-7 py-0.5 font-semibold text-red-700 dark:text-red-400 underline underline-offset-2 hover:text-red-600 dark:hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 rounded cursor-pointer"
                  >
                    Jump to External registration link
                  </button>
                </p>
              </div>
            )}
            <div className="border-t border-[var(--border-default)] pt-3">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span>
                  <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Manual payment</span>
                  <span className="block text-xs text-[var(--text-secondary)] mt-1">For Cash, GCash, or bank transfer while PayMongo is pending. Runners register as pending until you mark payment received.</span>
                </span>
                <input disabled={registrationRedirectEnabled || !can('payment.configure')}
                  type="checkbox"
                  checked={manualPaymentEnabled}
                  onChange={(e) => {
                    setManualPaymentEnabled(e.target.checked);
                    if (e.target.checked) setOnlinePaymentEnabled(false);
                  }}
                  className="rp-checkbox shrink-0"
                />
              </label>
              {manualPaymentEnabled && (
                <div className="mt-3 space-y-3">
                  <label htmlFor="race-setup-manual-instructions" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Instructions shown to runners</label>
                  <textarea
                    id="race-setup-manual-instructions"
                    disabled={!can('payment.configure')}
                    value={manualPaymentInstructions}
                    onChange={(e) => setManualPaymentInstructions(e.target.value)}
                    maxLength={500}
                    rows={3}
                    placeholder="EX: Pay via GCash to JUAN DELA CRUZ, 09XX XXX XXXX. Put your full name and race distance in the message. Cash payments accepted at the organizer's office."
                    className="w-full glass-inset px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50 resize-y"
                  />
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-2">Only add a payment destination you are authorized to publish. Confirm each payment in Assign Chips before releasing the race kit.</p>
                  <div className="border-t border-[var(--border-default)] pt-3">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">GCash / QRPh code <span className="normal-case font-normal text-[var(--text-secondary)]">(optional)</span></label>
                    <p className="text-xs text-[var(--text-secondary)] mb-2">Upload the organizer’s official payment QR. Runners can scan it directly during registration.</p>
                    <input disabled={!can('payment.configure')} ref={manualPaymentQrInputRef} type="file" accept="image/*" onChange={handleManualPaymentQrSelected} className="hidden" />
                    {manualPaymentQrImage ? (
                      <div className="relative w-44 max-w-full rounded-[16px] overflow-hidden border border-[var(--border-default)] bg-white p-2">
                        <img src={manualPaymentQrImage} alt="Manual payment QR code preview" className="w-full aspect-square object-contain" />
                        <button disabled={!can('payment.configure')} type="button" onClick={() => setManualPaymentQrImage('')} className="absolute top-2 right-2 min-h-11 min-w-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center transition" aria-label="Remove payment QR" title="Remove payment QR"><X className="w-4 h-4" aria-hidden="true" /></button>
                        <button disabled={!can('payment.configure')} type="button" onClick={() => manualPaymentQrInputRef.current?.click()} className="absolute bottom-2 right-2 min-h-11 text-xs font-semibold uppercase tracking-wide px-3 py-2 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center gap-1 transition"><ImagePlus className="w-3.5 h-3.5" aria-hidden="true" /> Change</button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => manualPaymentQrInputRef.current?.click()} disabled={manualPaymentQrUploading || !can('payment.configure')} className="w-full max-w-xs aspect-square rounded-[16px] border-2 border-dashed border-[var(--border-default)] flex flex-col items-center justify-center gap-2 text-[var(--text-secondary)] hover:text-amber-700 dark:hover:text-amber-400 hover:border-amber-500/40 transition disabled:opacity-60">
                        {manualPaymentQrUploading ? <RefreshCw className="w-6 h-6 animate-spin" /> : <ImagePlus className="w-6 h-6" />}
                        <span className="text-xs font-semibold uppercase tracking-wide">{manualPaymentQrUploading ? 'Processing...' : 'Upload GCash / QRPh Code'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          </SetupSection>
          <SetupSection id="artwork" active={activeSetupSection}>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Event Poster</label>
            <p className="text-xs text-[var(--text-secondary)] mb-2">Shown on the race card runners see when browsing events - a good poster gets more registrations.</p>
            <input disabled={(!!editingId && !can('race.artwork'))} ref={posterInputRef} type="file" accept="image/*" onChange={handlePosterSelected} className="hidden" />
            {posterImage ? (
              <div className="relative rounded-[16px] overflow-hidden border border-[var(--border-default)]">
                <img src={posterImage} alt="Race poster preview" className="w-full aspect-[16/9] object-cover" />
                <button disabled={(!!editingId && !can('race.artwork'))}
                  type="button"
                  onClick={() => setPosterImage('')}
                  className="absolute top-2 right-2 min-h-11 min-w-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center transition"
                  aria-label="Remove poster"
                  title="Remove poster"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
                <button disabled={(!!editingId && !can('race.artwork'))}
                  type="button"
                  onClick={() => posterInputRef.current?.click()}
                  className="absolute bottom-2 right-2 min-h-11 text-xs font-semibold uppercase tracking-wide px-3 py-2 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center gap-2 transition disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" /> Change
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => posterInputRef.current?.click()}
                disabled={(posterUploading) || (!!editingId && !can('race.artwork'))}
                className="w-full aspect-[16/9] rounded-[16px] border-2 border-dashed border-[var(--border-default)] flex flex-col items-center justify-center gap-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 transition disabled:opacity-60"
              >
                {posterUploading ? <RefreshCw className="w-6 h-6 animate-spin" /> : <ImagePlus className="w-6 h-6" />}
                <span className="text-xs font-semibold uppercase tracking-wide">{posterUploading ? 'Processing...' : 'Upload Poster Image'}</span>
              </button>
            )}
          </div>

          </SetupSection>
          <SetupSection id="courses" active={activeSetupSection}>
          <div className="rounded-[16px] border border-[var(--border-default)] bg-[var(--surface-inset)]/40 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-red-500/10 text-red-700 dark:text-red-400"><MapPinned className="h-5 w-5" /></span>
                <div>
                  <h4 className="text-base font-semibold text-[var(--text-primary)]">GPS race courses</h4>
                  <p className="mt-1 text-sm text-[var(--text-secondary)]">Publish a course for each race distance. Runners select their course in Participation, follow the GPX line and record checkpoints during the race.</p>
                </div>
              </div>
              {can('routes.view') && (can('routes.assign') || can('routes.edit') || can('routes.create')) && (
                <a
                  href={editingId ? `/route-studio?raceId=${encodeURIComponent(editingId)}` : '/route-studio'}
                  onClick={(e) => {
                    e.preventDefault();
                    window.dispatchEvent(
                      new CustomEvent('racepulse:navigate', {
                        detail: { url: editingId ? `/route-studio?raceId=${encodeURIComponent(editingId)}` : '/route-studio' },
                      }),
                    );
                  }}
                  className="inline-flex min-h-11 shrink-0 items-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-red-700 hover:border-red-600/50 dark:text-red-400"
                >
                  {editingId ? 'Open Route Studio' : 'Prepare route in Route Studio'}
                </a>
              )}
            </div>
            <p className="mt-3 text-xs text-[var(--text-secondary)]">GPS lock: within 45 to 55 m of the route, with an exit buffer up to 68 m. Checkpoints use a 35 to 60 m detection zone and require the correct section of the course.</p>
            {!editingId && (
              <div className="mt-3 space-y-2.5">
                {canAttachSavedCourses && savedStudioRoutes.length > 0 ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">Saved Route Studio routes</p>
                      <span className="text-xs text-[var(--text-secondary)]">
                        {savedStudioRoutes.length} {savedStudioRoutes.length === 1 ? 'route' : 'routes'} available. Selected routes attach automatically when you create the race.
                      </span>
                    </div>
                    {sortedDraftDistances.length > 0 ? (
                      <div className="space-y-2">
                        {sortedDraftDistances.map((distance) => {
                          const distLabel = `${distance.km}K`;
                          const sortedOptions = sortSavedRoutesForDistance(savedStudioRoutes, distance.km);
                          const queuedKey = pendingCourseAttachments[distance.id] || '';
                          const queuedRoute = queuedKey ? savedRouteByKey.get(queuedKey) : undefined;
                          const selectedKey = selectedSavedRouteByDistance[distance.id] ?? queuedKey ?? '';
                          const selectedOption = selectedKey ? savedRouteByKey.get(selectedKey) : undefined;
                          const isQueuedSame = Boolean(queuedKey && queuedKey === selectedKey);
                          return (
                            <div
                              key={distance.id}
                              className="flex flex-col gap-2.5 rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-[var(--text-primary)]">{distLabel}</p>
                                {queuedRoute ? (
                                  <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                                    Queued for creation: {queuedRoute.title} ({(queuedRoute.distanceM / 1000).toFixed(2)} km)
                                  </p>
                                ) : (
                                  <p className="text-xs text-[var(--text-secondary)]">No saved route queued yet</p>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                                <select
                                  aria-label={`Saved route for ${distLabel}`}
                                  value={selectedKey}
                                  onChange={(event) => {
                                    const nextKey = event.target.value;
                                    setSelectedSavedRouteByDistance((prev) => ({ ...prev, [distance.id]: nextKey }));
                                  }}
                                  className="min-h-11 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-page)] px-3 text-xs text-[var(--text-primary)] sm:w-64"
                                >
                                  <option value="">Choose saved Route Studio course...</option>
                                  {sortedOptions.map((option) => (
                                    <option key={option.key} value={option.key} disabled={!option.readyToAttach}>
                                      {formatSavedRouteOptionLabel(option)}
                                    </option>
                                  ))}
                                </select>
                                {queuedRoute && (isQueuedSame || !selectedKey) ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPendingCourseAttachments((prev) => {
                                        const next = { ...prev };
                                        delete next[distance.id];
                                        return next;
                                      });
                                      setSelectedSavedRouteByDistance((prev) => {
                                        const next = { ...prev };
                                        delete next[distance.id];
                                        return next;
                                      });
                                    }}
                                    className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-red-500/35 px-3 text-xs font-semibold text-red-700 hover:bg-red-500/10 dark:text-red-400"
                                  >
                                    Remove
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!selectedOption?.readyToAttach}
                                    onClick={() => {
                                      if (!selectedOption?.readyToAttach) return;
                                      setPendingCourseAttachments((prev) => ({ ...prev, [distance.id]: selectedOption.key }));
                                    }}
                                    className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-red-600/40 bg-red-600/10 px-3 text-xs font-semibold text-red-700 transition hover:bg-red-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 dark:text-red-400"
                                  >
                                    Queue route
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                        Add race distances in Distances &amp; categories first, then attach any of your {savedStudioRoutes.length} saved Route Studio {savedStudioRoutes.length === 1 ? 'route' : 'routes'} before creating the event.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-sm font-semibold text-[var(--text-primary)]">
                    Save the event and its distances first to attach published courses, or save a reusable course in Route Studio to attach it during setup.
                  </p>
                )}
              </div>
            )}
            {editingId && (
              <div className="mt-3 space-y-2">
                {editingRaceTimingStarted && canAttachSavedCourses && savedStudioRoutes.length > 0 && (
                  <div className="rounded-[12px] border border-amber-500/35 bg-amber-500/10 p-3 text-xs space-y-2">
                    <p className="font-semibold text-amber-800 dark:text-amber-300">
                      Race timing has started. Enter an override reason before attaching or swapping a saved course.
                    </p>
                    <input
                      type="text"
                      value={courseFreezeReason}
                      onChange={(event) => setCourseFreezeReason(event.target.value)}
                      placeholder="Override reason (for example, pre-gun route fix)"
                      className="min-h-11 w-full rounded-lg border border-amber-500/40 bg-[var(--surface-page)] px-3 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                )}
                {attachedCourses.length > 0 ? (
                  attachedCourses.map((course) => {
                    const isReplacing = replacingCourseDistanceId === course.distanceId;
                    const sortedOptions = sortSavedRoutesForDistance(savedStudioRoutes, course.advertisedKm, editingId);
                    const selectedReplaceKey = selectedSavedRouteByDistance[course.distanceId] || '';
                    const selectedReplaceOption = selectedReplaceKey ? savedRouteByKey.get(selectedReplaceKey) : undefined;
                    const isBusy = attachingDistanceId === course.distanceId;
                    return (
                      <div
                        key={course.id}
                        className="space-y-2 rounded-[12px] border border-emerald-500/25 bg-emerald-500/5 px-3 py-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--text-primary)]">
                              {course.distanceLabel} · {(course.measuredDistanceM / 1000).toFixed(2)} km · +{Math.round(course.elevationGainM)} m gain
                            </p>
                            <p className="text-[var(--text-secondary)]">
                              Published v{course.versionNumber} · Visible to all runners on event details
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {canAttachSavedCourses && savedStudioRoutes.length > 0 && (
                              <button
                                type="button"
                                disabled={Boolean(attachingDistanceId)}
                                onClick={() => setReplacingCourseDistanceId((prev) => (prev === course.distanceId ? null : course.distanceId))}
                                className="inline-flex min-h-9 items-center rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-50"
                              >
                                {isReplacing ? 'Close picker' : 'Replace route'}
                              </button>
                            )}
                            {can('routes.view') && (can('routes.assign') || can('routes.edit')) && (
                              <a
                                href={`/route-studio?raceId=${encodeURIComponent(editingId)}&distanceId=${encodeURIComponent(course.distanceId)}`}
                                onClick={(e) => {
                                  e.preventDefault();
                                  window.dispatchEvent(
                                    new CustomEvent('racepulse:navigate', {
                                      detail: {
                                        url: `/route-studio?raceId=${encodeURIComponent(editingId)}&distanceId=${encodeURIComponent(course.distanceId)}`,
                                      },
                                    }),
                                  );
                                }}
                                className="inline-flex min-h-9 items-center rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                              >
                                Edit course
                              </a>
                            )}
                          </div>
                        </div>
                        {isReplacing && canAttachSavedCourses && savedStudioRoutes.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2 border-t border-emerald-500/20 pt-2">
                            <select
                              aria-label={`Replace saved route for ${course.distanceLabel}`}
                              value={selectedReplaceKey}
                              onChange={(event) => {
                                const nextKey = event.target.value;
                                setSelectedSavedRouteByDistance((prev) => ({ ...prev, [course.distanceId]: nextKey }));
                              }}
                              className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-page)] px-3 text-xs text-[var(--text-primary)]"
                            >
                              <option value="">Choose replacement Route Studio course...</option>
                              {sortedOptions.map((option) => (
                                <option key={option.key} value={option.key} disabled={!option.readyToAttach}>
                                  {formatSavedRouteOptionLabel(option)}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!selectedReplaceOption?.readyToAttach || isBusy}
                              onClick={() => void handleAttachSavedCourseNow(course.distanceId, selectedReplaceKey)}
                              className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-red-600/40 bg-red-600 px-3 text-xs font-semibold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {isBusy ? 'Attaching...' : 'Apply route'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <p className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                    No Route Studio course attached yet. {canAttachSavedCourses && savedStudioRoutes.length > 0 ? 'Attach a saved Route Studio route below or open Route Studio to draw a new one.' : 'Open Route Studio above to draw or import a route, tag ground surfaces (road, dirt, grass, rocky), and click Attach & Publish to Event.'}
                  </p>
                )}
                {editingRace?.distances.filter((distance) => !attachedCourses.some((course) => course.distanceId === distance.id)).map((distance) => {
                  const sortedOptions = sortSavedRoutesForDistance(savedStudioRoutes, distance.km, editingId);
                  const selectedKey = selectedSavedRouteByDistance[distance.id] || '';
                  const selectedOption = selectedKey ? savedRouteByKey.get(selectedKey) : undefined;
                  const isBusy = attachingDistanceId === distance.id;
                  return (
                    <div key={distance.id} className="flex flex-col gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-[var(--text-primary)]">{distance.label}</p>
                          <p className="text-xs text-[var(--text-secondary)]">No published course</p>
                        </div>
                        {can('routes.view') && (can('routes.assign') || can('routes.edit') || can('routes.create')) && (
                          <a
                            href={`/route-studio?raceId=${encodeURIComponent(editingId)}&distanceId=${encodeURIComponent(distance.id)}`}
                            onClick={(event) => {
                              event.preventDefault();
                              window.dispatchEvent(new CustomEvent('racepulse:navigate', { detail: { url: event.currentTarget.getAttribute('href') } }));
                            }}
                            className="inline-flex min-h-11 items-center rounded-lg border border-[var(--border-default)] px-3 text-sm font-semibold text-red-700 hover:border-red-600/50 dark:text-red-400"
                          >
                            Route Studio
                          </a>
                        )}
                      </div>
                      {canAttachSavedCourses && savedStudioRoutes.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2">
                          <select
                            aria-label={`Saved route for ${distance.label}`}
                            value={selectedKey}
                            onChange={(event) => {
                              const nextKey = event.target.value;
                              setSelectedSavedRouteByDistance((prev) => ({ ...prev, [distance.id]: nextKey }));
                            }}
                            className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-page)] px-3 text-xs text-[var(--text-primary)]"
                          >
                            <option value="">Attach saved Route Studio course...</option>
                            {sortedOptions.map((option) => (
                              <option key={option.key} value={option.key} disabled={!option.readyToAttach}>
                                {formatSavedRouteOptionLabel(option)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!selectedOption?.readyToAttach || Boolean(attachingDistanceId)}
                            onClick={() => void handleAttachSavedCourseNow(distance.id, selectedKey)}
                            className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-red-600/40 bg-red-600/10 px-3 text-xs font-semibold text-red-700 transition hover:bg-red-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 dark:text-red-400"
                          >
                            {isBusy ? 'Attaching...' : 'Attach route'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {canAttachSavedCourses && savedStudioRoutes.length > 0 && unsavedDraftDistances.map((distance) => {
                  const distLabel = `${distance.km}K`;
                  const sortedOptions = sortSavedRoutesForDistance(savedStudioRoutes, distance.km, editingId);
                  const queuedKey = pendingCourseAttachments[distance.id] || '';
                  const queuedRoute = queuedKey ? savedRouteByKey.get(queuedKey) : undefined;
                  const selectedKey = selectedSavedRouteByDistance[distance.id] ?? queuedKey ?? '';
                  const selectedOption = selectedKey ? savedRouteByKey.get(selectedKey) : undefined;
                  const isQueuedSame = Boolean(queuedKey && queuedKey === selectedKey);
                  return (
                    <div key={distance.id} className="flex flex-col gap-2 rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--surface-card)] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-[var(--text-primary)]">{distLabel} (unsaved distance)</p>
                          <p className="text-xs text-[var(--text-secondary)]">
                            {queuedRoute ? `Queued to attach on save: ${queuedRoute.title}` : 'Select a saved route to attach when you click Save Changes.'}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Saved route for unsaved ${distLabel}`}
                          value={selectedKey}
                          onChange={(event) => {
                            const nextKey = event.target.value;
                            setSelectedSavedRouteByDistance((prev) => ({ ...prev, [distance.id]: nextKey }));
                          }}
                          className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-page)] px-3 text-xs text-[var(--text-primary)]"
                        >
                          <option value="">Choose saved Route Studio course...</option>
                          {sortedOptions.map((option) => (
                            <option key={option.key} value={option.key} disabled={!option.readyToAttach}>
                              {formatSavedRouteOptionLabel(option)}
                            </option>
                          ))}
                        </select>
                        {queuedRoute && (isQueuedSame || !selectedKey) ? (
                          <button
                            type="button"
                            onClick={() => {
                              setPendingCourseAttachments((prev) => {
                                const next = { ...prev };
                                delete next[distance.id];
                                return next;
                              });
                            }}
                            className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-red-500/35 px-3 text-xs font-semibold text-red-700 hover:bg-red-500/10 dark:text-red-400"
                          >
                            Remove
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!selectedOption?.readyToAttach}
                            onClick={() => {
                              if (!selectedOption?.readyToAttach) return;
                              setPendingCourseAttachments((prev) => ({ ...prev, [distance.id]: selectedOption.key }));
                            }}
                            className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-red-600/40 bg-red-600/10 px-3 text-xs font-semibold text-red-700 transition hover:bg-red-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 dark:text-red-400"
                          >
                            Queue for save
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="border-t border-[var(--border-default)] mt-4 pt-4"><p className="text-sm font-semibold text-[var(--text-primary)]">GPX download for event page</p><p className="text-xs text-[var(--text-secondary)] mt-1">Optional file for runners to download. GPS race tracking uses the published distance course above.</p></div>
            <input disabled={(!!editingId && !can('race.artwork'))} ref={routeGpxInputRef} type="file" accept=".gpx,application/gpx+xml,application/xml,text/xml" onChange={handleRouteGpxSelected} className="hidden" />
            {routeGpxUrl || routeGpxFile ? (
              <div className="mt-4 flex flex-col gap-3 rounded-[12px] border border-emerald-500/25 bg-emerald-500/5 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--text-primary)]">{routeGpxFileName || 'race-route.gpx'}</p>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">{routeGpxFile ? 'Ready to upload when you save this race.' : 'Published for runners on the race page.'}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button type="button" disabled={(!!editingId && !can('race.artwork'))} onClick={() => routeGpxInputRef.current?.click()} className="min-h-11 rounded-lg border border-[var(--border-default)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-500/50 hover:text-red-700 dark:hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-50">Replace</button>
                  <button type="button" disabled={(!!editingId && !can('race.artwork'))} onClick={() => { setRouteGpxUrl(''); setRouteGpxFileName(''); setRouteGpxFile(null); }} className="min-h-11 rounded-lg border border-red-500/30 px-3 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50">Remove</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => routeGpxInputRef.current?.click()} disabled={(!!editingId && !can('race.artwork'))} className="mt-4 flex min-h-28 w-full flex-col items-center justify-center gap-2 rounded-[12px] border-2 border-dashed border-[var(--border-default)] px-4 text-center text-[var(--text-secondary)] transition hover:border-red-500/50 hover:text-red-700 dark:hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-50">
                <Upload className="h-5 w-5" />
                <span className="text-xs font-semibold">Upload GPX route</span>
                <span className="text-xs text-[var(--text-secondary)]">GPX only, maximum 50 MB</span>
              </button>
            )}
          </div>

          </SetupSection>
          <SetupSection id="bibs" active={activeSetupSection}>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Default Race Bib Template <span className="normal-case font-normal text-[var(--text-secondary)]">(optional)</span></label>
            <p className="text-xs text-[var(--text-secondary)] mb-2">Upload a blank horizontal bib layout as the default/fallback. RacePulse automatically adds each runner’s name and bib number after registration.</p>
            <div className="mb-3 rounded-[14px] border border-emerald-500/20 bg-emerald-500/5 px-3 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
              <span className="font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">Print standard: </span>
              Design at <strong className="text-[var(--text-primary)]">1200 × 800 px</strong> (landscape, 3:2 ratio). The All Race Bibs PDF prints <strong className="text-[var(--text-primary)]">2 borderless bibs per A4 page</strong>, each one exact half-A4 (210 × 148.5 mm) for one straight centre cut. Keep important artwork at least 40 px from the edges; upload a blank template only (no runner name or bib number).
            </div>
            <input disabled={(!!editingId && !can('race.bibs'))} ref={raceBibInputRef} type="file" accept="image/*" onChange={handleRaceBibTemplateSelected} className="hidden" />
            {raceBibTemplateImage ? (
              <div className="space-y-3">
                <div className="relative rounded-[16px] overflow-hidden border border-[var(--border-default)] bg-[var(--surface-inset)]" style={{ containerType: 'inline-size' }}>
                  <img src={raceBibTemplateImage} alt="Race bib template preview" className="w-full aspect-[3/2] object-cover" />
                  <span className="absolute -translate-x-1/2 -translate-y-1/2 leading-none font-black tracking-tight drop-shadow-[0_2px_2px_rgba(0,0,0,0.9)] whitespace-nowrap" style={{ left: `${bibNumberX}%`, top: `${bibNumberY}%`, fontSize: `${bibNumberSize}cqw`, color: bibNumberColor, fontFamily: raceBibFontFamily(bibNumberFont, raceBibCustomFont), WebkitTextStroke: `${bibNumberStrokeWidth}cqw ${bibNumberStrokeColor}`, paintOrder: 'stroke fill' }}>10-001</span>
                  {showRaffleNumber && <span className="absolute -translate-x-1/2 -translate-y-1/2 leading-none font-black tracking-tight drop-shadow-[0_2px_2px_rgba(0,0,0,0.9)] whitespace-nowrap" style={{ left: `${raffleNumberX}%`, top: `${raffleNumberY}%`, fontSize: `${raffleNumberSize}cqw`, color: raffleNumberColor, fontFamily: raceBibFontFamily(raffleNumberFont, raceBibCustomFont), WebkitTextStroke: `${raffleNumberStrokeWidth}cqw ${raffleNumberStrokeColor}`, paintOrder: 'stroke fill' }}>10-001</span>}
                  <span className="absolute -translate-x-1/2 -translate-y-1/2 leading-none font-black tracking-wide drop-shadow-[0_2px_2px_rgba(0,0,0,0.9)] whitespace-nowrap" style={{ left: `${runnerNameX}%`, top: `${runnerNameY}%`, fontSize: `${runnerNameSize}cqw`, color: runnerNameColor, fontFamily: raceBibFontFamily(runnerNameFont, raceBibCustomFont), WebkitTextStroke: `${runnerNameStrokeWidth}cqw ${runnerNameStrokeColor}`, paintOrder: 'stroke fill' }}>RUNNER NAME</span>
                  {showQrCode && <span className="absolute -translate-x-1/2 -translate-y-1/2 rounded-sm bg-white p-0.5 shadow-md" style={{ left: `${qrCodeX}%`, top: `${qrCodeY}%`, width: `${qrCodeSize}%`, aspectRatio: '1 / 1' }}><QRCodeSVG value={`RPCHIPv1|${editingId || 'race-id'}|10-001`} size={160} level="M" includeMargin className="h-full w-full" /></span>}
                  <button disabled={(!!editingId && !can('race.bibs'))} type="button" onClick={() => setRaceBibTemplateImage('')} className="absolute top-2 right-2 min-h-11 min-w-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center transition" aria-label="Remove race bib template" title="Remove race bib template"><X className="w-4 h-4" aria-hidden="true" /></button>
                  <button disabled={(!!editingId && !can('race.bibs'))} type="button" onClick={() => raceBibInputRef.current?.click()} className="absolute bottom-2 right-2 min-h-11 text-xs font-semibold uppercase tracking-wide px-3 py-2 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center gap-2 transition"><ImagePlus className="w-3.5 h-3.5" aria-hidden="true" /> Change</button>
                </div>
                <div className="glass-inset p-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)] mb-2">Bib number position</p>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">X <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={bibNumberX} onChange={(e) => setBibNumberX(Number(e.target.value))} className="flex-1 accent-red-600" /> {bibNumberX}%</label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Y <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={bibNumberY} onChange={(e) => setBibNumberY(Number(e.target.value))} className="flex-1 accent-red-600" /> {bibNumberY}%</label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Size <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="24" value={bibNumberSize} onChange={(e) => setBibNumberSize(Number(e.target.value))} className="flex-1 accent-red-600" /> {bibNumberSize}</label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Color <input disabled={(!!editingId && !can('race.bibs'))} type="color" value={bibNumberColor} onChange={(e) => setBibNumberColor(e.target.value)} className="w-11 h-11 p-1 border border-[var(--border-default)] rounded-lg cursor-pointer bg-transparent" /> <span className="font-mono">{bibNumberColor}</span></label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Border <input disabled={(!!editingId && !can('race.bibs'))} type="color" value={bibNumberStrokeColor} onChange={(e) => setBibNumberStrokeColor(e.target.value)} className="w-11 h-11 p-1 border border-[var(--border-default)] rounded-lg cursor-pointer bg-transparent" /> <span className="font-mono">{bibNumberStrokeColor}</span></label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Border thickness <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="0" max="1.5" step="0.1" value={bibNumberStrokeWidth} onChange={(e) => setBibNumberStrokeWidth(Number(e.target.value))} className="flex-1 accent-red-600" /> {bibNumberStrokeWidth.toFixed(1)}</label>
                    <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">
                      <label htmlFor="setup-bib-number-font" className="shrink-0">Font</label>
                      <Select
                        id="setup-bib-number-font"
                        disabled={(!!editingId && !can('race.bibs'))}
                        value={bibNumberFont}
                        onChange={(value) => setBibNumberFont(value as RaceBibFont)}
                        surface="card"
                        size="md"
                        className="flex-1"
                        triggerClassName="text-xs"
                        options={[
                          { value: 'mono', label: 'Timing Mono' },
                          { value: 'display', label: 'Racing Bold' },
                          { value: 'condensed', label: 'Condensed' },
                          { value: 'sans', label: 'Clean Sans' },
                          { value: 'custom', label: 'Uploaded Custom Font', disabled: !raceBibCustomFont },
                        ]}
                      />
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)] mb-2">Runner name position</p>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">X <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={runnerNameX} onChange={(e) => setRunnerNameX(Number(e.target.value))} className="flex-1 accent-red-600" /> {runnerNameX}%</label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Y <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={runnerNameY} onChange={(e) => setRunnerNameY(Number(e.target.value))} className="flex-1 accent-red-600" /> {runnerNameY}%</label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Size <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="3" max="14" value={runnerNameSize} onChange={(e) => setRunnerNameSize(Number(e.target.value))} className="flex-1 accent-red-600" /> {runnerNameSize}</label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Color <input disabled={(!!editingId && !can('race.bibs'))} type="color" value={runnerNameColor} onChange={(e) => setRunnerNameColor(e.target.value)} className="w-11 h-11 p-1 border border-[var(--border-default)] rounded-lg cursor-pointer bg-transparent" /> <span className="font-mono">{runnerNameColor}</span></label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Border <input disabled={(!!editingId && !can('race.bibs'))} type="color" value={runnerNameStrokeColor} onChange={(e) => setRunnerNameStrokeColor(e.target.value)} className="w-11 h-11 p-1 border border-[var(--border-default)] rounded-lg cursor-pointer bg-transparent" /> <span className="font-mono">{runnerNameStrokeColor}</span></label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Border thickness <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="0" max="1.5" step="0.1" value={runnerNameStrokeWidth} onChange={(e) => setRunnerNameStrokeWidth(Number(e.target.value))} className="flex-1 accent-red-600" /> {runnerNameStrokeWidth.toFixed(1)}</label>
                    <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">
                      <label htmlFor="setup-runner-name-font" className="shrink-0">Font</label>
                      <Select
                        id="setup-runner-name-font"
                        disabled={(!!editingId && !can('race.bibs'))}
                        value={runnerNameFont}
                        onChange={(value) => setRunnerNameFont(value as RaceBibFont)}
                        surface="card"
                        size="md"
                        className="flex-1"
                        triggerClassName="text-xs"
                        options={[
                          { value: 'display', label: 'Racing Bold' },
                          { value: 'sans', label: 'Clean Sans' },
                          { value: 'mono', label: 'Timing Mono' },
                          { value: 'condensed', label: 'Condensed' },
                          { value: 'custom', label: 'Uploaded Custom Font', disabled: !raceBibCustomFont },
                        ]}
                      />
                    </div>
                  </div>
                  <div className="sm:col-span-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.04] p-3">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-primary)]"><input disabled={(!!editingId && !can('race.bibs'))} type="checkbox" checked={showRaffleNumber} onChange={(e) => setShowRaffleNumber(e.target.checked)} className="rp-checkbox shrink-0" /> Print raffle number at the bottom <span className="normal-case font-medium text-[var(--text-secondary)]">(same as bib number)</span></label>
                    {showRaffleNumber && <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-widest text-amber-700 dark:text-amber-400 mb-2">Raffle number position</p>
                        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">X <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={raffleNumberX} onChange={(e) => setRaffleNumberX(Number(e.target.value))} className="flex-1 accent-amber-500" /> {raffleNumberX}%</label>
                        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Y <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={raffleNumberY} onChange={(e) => setRaffleNumberY(Number(e.target.value))} className="flex-1 accent-amber-500" /> {raffleNumberY}%</label>
                        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Size <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="3" max="16" step="0.5" value={raffleNumberSize} onChange={(e) => setRaffleNumberSize(Number(e.target.value))} className="flex-1 accent-amber-500" /> {raffleNumberSize}</label>
                        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">
                          <label htmlFor="setup-raffle-font" className="shrink-0">Font</label>
                          <Select
                            id="setup-raffle-font"
                            disabled={(!!editingId && !can('race.bibs'))}
                            value={raffleNumberFont}
                            onChange={(value) => setRaffleNumberFont(value as RaceBibFont)}
                            surface="card"
                            size="md"
                            className="flex-1"
                            triggerClassName="text-xs"
                            options={[
                              { value: 'mono', label: 'Timing Mono' },
                              { value: 'display', label: 'Racing Bold' },
                              { value: 'condensed', label: 'Condensed' },
                              { value: 'sans', label: 'Clean Sans' },
                              { value: 'custom', label: 'Uploaded Custom Font', disabled: !raceBibCustomFont },
                            ]}
                          />
                        </div>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-widest text-amber-700 dark:text-amber-400 mb-2">Raffle style</p>
                        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">Color <input disabled={(!!editingId && !can('race.bibs'))} type="color" value={raffleNumberColor} onChange={(e) => setRaffleNumberColor(e.target.value)} className="w-11 h-11 p-1 border border-[var(--border-default)] rounded-lg cursor-pointer bg-transparent" /> <span className="font-mono">{raffleNumberColor}</span></label>
                        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Border <input disabled={(!!editingId && !can('race.bibs'))} type="color" value={raffleNumberStrokeColor} onChange={(e) => setRaffleNumberStrokeColor(e.target.value)} className="w-11 h-11 p-1 border border-[var(--border-default)] rounded-lg cursor-pointer bg-transparent" /> <span className="font-mono">{raffleNumberStrokeColor}</span></label>
                        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Border thickness <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="0" max="1.5" step="0.1" value={raffleNumberStrokeWidth} onChange={(e) => setRaffleNumberStrokeWidth(Number(e.target.value))} className="flex-1 accent-amber-500" /> {raffleNumberStrokeWidth.toFixed(1)}</label>
                      </div>
                    </div>}
                  </div>
                  <div className="sm:col-span-2 rounded-xl border border-violet-500/25 bg-violet-500/[0.04] p-3">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-primary)]"><input disabled={(!!editingId && !can('race.bibs'))} type="checkbox" checked={showQrCode} onChange={(e) => setShowQrCode(e.target.checked)} className="rp-checkbox shrink-0" /> Print check-in QR code <span className="normal-case font-medium text-[var(--text-secondary)]">(staff scans this bib to check in the runner)</span></label>
                    {showQrCode && <div className="mt-3 max-w-xl">
                      <p className="text-xs font-semibold uppercase tracking-widest text-violet-700 dark:text-violet-400 mb-2">QR code position</p>
                      <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">X <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={qrCodeX} onChange={(e) => setQrCodeX(Number(e.target.value))} className="flex-1 accent-violet-500" /> {qrCodeX}%</label>
                      <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Y <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="5" max="95" value={qrCodeY} onChange={(e) => setQrCodeY(Number(e.target.value))} className="flex-1 accent-violet-500" /> {qrCodeY}%</label>
                      <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] mt-2">Size <input disabled={(!!editingId && !can('race.bibs'))} type="range" min="6" max="30" value={qrCodeSize} onChange={(e) => setQrCodeSize(Number(e.target.value))} className="flex-1 accent-violet-500" /> {qrCodeSize}%</label>
                    </div>}
                  </div>
                </div>
                <div className="border-t border-[var(--border-default)] pt-3">
                  <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)] mb-1">Custom font <span className="normal-case font-normal text-[var(--text-secondary)]">(optional)</span></p>
                  <p className="text-xs text-[var(--text-secondary)] mb-2">Upload one WOFF2, WOFF, TTF, or OTF font (max 1.5 MB), then select “Uploaded Custom Font” above. WOFF2 is recommended.</p>
                  <input disabled={(!!editingId && !can('race.bibs'))} ref={raceBibFontInputRef} type="file" accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf" onChange={(e) => void handleRaceBibFontSelected(e)} className="hidden" />
                  {raceBibCustomFont ? (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-violet-500/25 bg-violet-500/5 px-3 py-2">
                      <span className="min-w-0 text-xs font-semibold text-[var(--text-primary)] truncate">{raceBibCustomFont.name}</span>
                      <span className="flex shrink-0 gap-2"><button type="button" onClick={() => raceBibFontInputRef.current?.click()} disabled={(raceBibFontUploading) || (!!editingId && !can('race.bibs'))} className="min-h-11 px-2 text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-400 hover:underline">Replace</button><button disabled={(!!editingId && !can('race.bibs'))} type="button" onClick={() => { setRaceBibCustomFont(undefined); if (bibNumberFont === 'custom') setBibNumberFont('mono'); if (runnerNameFont === 'custom') setRunnerNameFont('display'); }} className="min-h-11 px-2 text-xs font-semibold uppercase tracking-wide text-red-700 dark:text-red-400 hover:underline">Remove</button></span>
                    </div>
                  ) : (
                    <button type="button" onClick={() => raceBibFontInputRef.current?.click()} disabled={(raceBibFontUploading) || (!!editingId && !can('race.bibs'))} className="w-full min-h-11 rounded-xl border border-dashed border-violet-500/35 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-400 hover:bg-violet-500/5 transition disabled:opacity-60">{raceBibFontUploading ? 'Uploading font...' : 'Upload Custom Font'}</button>
                  )}
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => raceBibInputRef.current?.click()} disabled={(raceBibUploading) || (!!editingId && !can('race.bibs'))} className="w-full aspect-[3/2] rounded-[16px] border-2 border-dashed border-[var(--border-default)] flex flex-col items-center justify-center gap-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 transition disabled:opacity-60">
                {raceBibUploading ? <RefreshCw className="w-6 h-6 animate-spin" /> : <ImagePlus className="w-6 h-6" />}
                <span className="text-xs font-semibold uppercase tracking-wide">{raceBibUploading ? 'Processing...' : 'Upload Bib Layout (1200 × 800 px)'}</span>
              </button>
            )}
          </div>

          <div className="border-t border-[var(--border-default)] pt-5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Different Bib Design Per Distance <span className="normal-case font-normal text-[var(--text-secondary)]">(optional)</span></label>
            <p className="text-xs text-[var(--text-secondary)] mb-3">Upload a separate blank design for 5K, 12K, 18K, and other distances. RacePulse automatically selects the correct design from the runner’s registered distance. The number/name placement above is shared by these designs.</p>
            {distances.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[var(--border-default)] px-3 py-3 text-xs text-[var(--text-secondary)]">Add your race distances first, then their individual bib upload boxes will appear here.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {[...distances].sort((a, b) => a.km - b.km).map((distance) => {
                  const label = `${distance.km}K`;
                  const template = raceBibTemplatesByDistance[label];
                  return (
                    <div key={distance.id} className="glass-inset p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[var(--text-primary)]">{label} bib design</p>
                        {template?.image && <span className="text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">Custom</span>}
                      </div>
                      <input disabled={(!!editingId && !can('race.bibs'))}
                        ref={(node) => { raceBibDistanceInputRefs.current[label] = node; }}
                        type="file"
                        accept="image/*"
                        onChange={(e) => void handleDistanceRaceBibTemplateSelected(label, e)}
                        className="hidden"
                      />
                      {template?.image ? (
                        <div className="relative overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]">
                          <img src={template.image} alt={`${label} race bib template`} className="w-full aspect-[3/2] object-cover" />
                          <button disabled={(!!editingId && !can('race.bibs'))} type="button" onClick={() => setRaceBibTemplatesByDistance((current) => { const next = { ...current }; delete next[label]; return next; })} className="absolute top-2 right-2 min-h-11 min-w-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center transition" aria-label={`Remove ${label} design`} title={`Remove ${label} design`}><X className="w-4 h-4" aria-hidden="true" /></button>
                          <button disabled={(!!editingId && !can('race.bibs'))} type="button" onClick={() => raceBibDistanceInputRefs.current[label]?.click()} className="absolute bottom-2 right-2 min-h-11 text-xs font-semibold uppercase tracking-wide px-3 py-2 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center gap-1 transition"><ImagePlus className="w-3.5 h-3.5" aria-hidden="true" /> Change</button>
                        </div>
                      ) : (
                        <button type="button" onClick={() => raceBibDistanceInputRefs.current[label]?.click()} disabled={(raceBibUploading) || (!!editingId && !can('race.bibs'))} className="w-full aspect-[3/2] rounded-xl border-2 border-dashed border-[var(--border-default)] flex flex-col items-center justify-center gap-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 transition disabled:opacity-60">
                          {raceBibUploading ? <RefreshCw className="w-5 h-5 animate-spin" /> : <ImagePlus className="w-5 h-5" />}
                          <span className="text-xs font-semibold uppercase tracking-wide">Upload {label} Design</span>
                          <span className="text-xs text-[var(--text-secondary)]">Otherwise uses default bib</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border-default)] pt-5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Different Bib Design Per Entry Category <span className="normal-case font-normal text-[var(--text-secondary)]">(optional)</span></label>
            <p className="text-xs text-[var(--text-secondary)] mb-3">Give Solo, Duo, Trio, or Group their own blank bib artwork. A category design has priority over a distance design, then falls back to the default bib. The number/name layout above stays shared.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              {entryCategories.map((entryCategory) => {
                const template = raceBibTemplatesByEntryCategory[entryCategory];
                const label = entryCategoryLabels[entryCategory];
                return (
                  <div key={entryCategory} className="glass-inset p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[var(--text-primary)]">{label} bib design</p>
                      {template?.image && <span className="text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">Custom</span>}
                    </div>
                    <input
                      disabled={(!!editingId && !can('race.bibs'))}
                      ref={(node) => { raceBibEntryCategoryInputRefs.current[entryCategory] = node; }}
                      type="file"
                      accept="image/*"
                      onChange={(e) => void handleEntryCategoryRaceBibTemplateSelected(entryCategory, e)}
                      className="hidden"
                    />
                    {template?.image ? (
                      <div className="relative overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]">
                        <img src={template.image} alt={`${label} race bib template`} className="w-full aspect-[3/2] object-cover" />
                        <button disabled={(!!editingId && !can('race.bibs'))} type="button" onClick={() => setRaceBibTemplatesByEntryCategory((current) => { const next = { ...current }; delete next[entryCategory]; return next; })} className="absolute top-2 right-2 min-h-11 min-w-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center transition" aria-label={`Remove ${label} design`} title={`Remove ${label} design`}><X className="w-4 h-4" aria-hidden="true" /></button>
                        <button disabled={(!!editingId && !can('race.bibs'))} type="button" onClick={() => raceBibEntryCategoryInputRefs.current[entryCategory]?.click()} className="absolute bottom-2 right-2 min-h-11 text-xs font-semibold uppercase tracking-wide px-3 py-2 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center gap-1 transition"><ImagePlus className="w-3.5 h-3.5" aria-hidden="true" /> Change</button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => raceBibEntryCategoryInputRefs.current[entryCategory]?.click()} disabled={(raceBibUploading) || (!!editingId && !can('race.bibs'))} className="w-full aspect-[3/2] rounded-xl border-2 border-dashed border-[var(--border-default)] flex flex-col items-center justify-center gap-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 transition disabled:opacity-60">
                        {raceBibUploading ? <RefreshCw className="w-5 h-5 animate-spin" /> : <ImagePlus className="w-5 h-5" />}
                        <span className="text-xs font-semibold uppercase tracking-wide">Upload {label} Design</span>
                        <span className="text-xs text-[var(--text-secondary)]">Overrides distance/default bib</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          </SetupSection>
          <SetupSection id="courses" active={activeSetupSection}>
          {raceMode === 'virtual' && (
            <div className="glass-inset p-3 space-y-2 border border-emerald-500/25 mb-3">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Virtual race checkpoints</p>
              </div>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                Start and Finish use the runner's in-app camera photos with GPS on (valid anytime on {date || 'the race date'}). Intermediate checkpoints published from Route Studio ping automatically when the runner's phone passes them. A missed mandatory checkpoint flags the result for your review.
              </p>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Checkpoints (in order)</label>
            <p className="text-sm text-[var(--text-secondary)] mb-3">Route Studio publishes GPS checkpoints with their exact location and distance. Set mandatory timing gates and cutoffs here. Manual timing gates do not have a GPS location until linked to the course.</p>
            <p className="text-xs text-[var(--text-secondary)] mb-2">Check-In is optional and is never used for finish time. Add cutoffs to intermediate or finish stations as minutes after the official gun start.</p>
            <div className="space-y-2">
              {checkpoints.map((cp, idx) => (
                <div key={cp.id} className="glass-inset p-3 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-mono text-[var(--text-secondary)] w-5 shrink-0">{idx + 1}.</span>
                  <Select
                    aria-label="Checkpoint type"
                    disabled={Boolean(cp.routeCheckpoint) || (!!editingId && !can('race.categories'))}
                    value={cp.type}
                    onChange={(value) => updateCheckpoint(idx, { type: value as CheckpointType, cutoffMinutes: value === 'intermediate' || value === 'finish' ? cp.cutoffMinutes : '' })}
                    surface="card"
                    size="md"
                    className="w-auto min-w-[140px]"
                    triggerClassName="text-xs uppercase tracking-wide"
                    options={[
                      { value: 'checkin', label: 'Check-In' },
                      { value: 'start', label: 'Start' },
                      { value: 'intermediate', label: 'Intermediate' },
                      { value: 'finish', label: 'Finish' },
                    ]}
                  />
                  <input disabled={Boolean(cp.routeCheckpoint) || (!!editingId && !can('race.categories'))}
                    type="text"
                    required
                    aria-label={`Checkpoint ${idx + 1} label`}
                    value={cp.label}
                    onChange={(e) => updateCheckpoint(idx, { label: e.target.value })}
                    placeholder={cp.type === 'checkin' ? 'Check-In' : cp.type === 'start' ? 'Start' : cp.type === 'finish' ? 'Finish' : `Checkpoint ${idx}`}
                    className="min-w-[8rem] min-h-11 flex-1 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                  />
                  {cp.routeCheckpoint && <span className="text-xs text-[var(--text-secondary)]">{cp.routeCheckpoint.distanceLabel} · {(cp.routeCheckpoint.chainageM / 1000).toFixed(2)} km · Route Studio</span>}
                  {(cp.type === 'intermediate' || cp.type === 'finish') && (
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)] shrink-0">
                      Cutoff
                      <input disabled={(!!editingId && !can('race.categories'))}
                        type="number"
                        aria-label={`Checkpoint ${idx + 1} cutoff minutes`}
                        min={1}
                        step={1}
                        value={cp.cutoffMinutes}
                        onChange={(e) => updateCheckpoint(idx, { cutoffMinutes: e.target.value })}
                        placeholder="min"
                        className="w-16 min-h-11 glass-inset px-2 py-2 text-xs font-mono font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                      />
                      min
                    </label>
                  )}
                  {cp.type === 'intermediate' && (
                    <label className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-[var(--text-primary)] shrink-0 cursor-pointer">
                      <input
                        disabled={(!!editingId && !can('race.categories'))}
                        type="checkbox"
                        checked={cp.mandatory !== false}
                        onChange={(e) => updateCheckpoint(idx, { mandatory: e.target.checked })}
                        className="rp-checkbox shrink-0"
                      />
                      <span>{cp.mandatory !== false ? 'Mandatory' : 'Optional'}</span>
                    </label>
                  )}
                  {!cp.routeCheckpoint && (cp.type === 'checkin' || cp.type === 'intermediate') && (
                    <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={() => removeCheckpoint(idx)} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 p-2" aria-label={`Remove checkpoint ${idx + 1}`} title="Remove checkpoint">
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={addCheckpoint} className="mt-2 min-h-11 px-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline flex items-center gap-2">
              <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add Intermediate Checkpoint
            </button>
          </div>

          </SetupSection>
          <SetupSection id="distances" active={activeSetupSection}>
          <div>
            <p className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-1">Distances (KM), Price &amp; Schedule</p>
            <p className="text-xs text-[var(--text-secondary)] mb-2">Configure start and finish times per distance. When both times are set, cutoff minutes auto-calculate if left blank.</p>
            <div className="space-y-2.5">
              {distances.map((d, idx) => {
                const derivedCutoff = isValidClockTimeHm(d.startTime) && isValidClockTimeHm(d.finishTime)
                  ? computeCutoffMinutesFromTimes(d.startTime, d.finishTime)
                  : undefined;
                const overnight = isOvernightDistanceWindow(d.startTime, d.finishTime);
                const startFormatted = formatDistanceClockTime(d.startTime);
                const finishFormatted = formatDistanceClockTime(d.finishTime);
                return (
                  <div key={d.id} className="glass-inset rounded-xl p-3 space-y-2.5">
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <input disabled={(!!editingId && !can('race.categories'))}
                        type="number"
                        required
                        aria-label={`Distance ${idx + 1} kilometers`}
                        min={1}
                        step="0.1"
                        value={d.km}
                        onChange={(e) => updateDistanceKm(idx, parseFloat(e.target.value) || 0)}
                        className="w-16 min-h-11 glass-inset px-2 py-2 text-xs font-semibold text-center text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                        title="Kilometers"
                      />
                      <span className="text-xs font-semibold text-[var(--text-secondary)] w-10 shrink-0">{draftToDistance(d).label}</span>
                      <div className="relative flex-1 min-w-[5.5rem]">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-red-700 dark:text-red-400 pointer-events-none">₱</span>
                        <input disabled={(!!editingId && !can('race.categories'))}
                          type="number"
                          required
                          aria-label={`Distance ${idx + 1} price in pesos`}
                          min={0}
                          step="0.01"
                          value={d.price === 0 ? '' : d.price}
                          onChange={(e) => updateDistancePrice(idx, parseFloat(e.target.value) || 0)}
                          placeholder="0"
                          className="w-full min-h-11 glass-inset pl-6 pr-2 py-2 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                          title="Registration price"
                        />
                      </div>
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] shrink-0">
                        <span className="sr-only">Final cutoff minutes for {draftToDistance(d).label}</span>
                        <input disabled={(!!editingId && !can('race.categories'))}
                          type="number"
                          aria-label={`Distance ${idx + 1} final cutoff minutes`}
                          min={1}
                          step={1}
                          value={d.cutoffMinutes}
                          onChange={(e) => updateDistanceCutoff(idx, e.target.value)}
                          placeholder={derivedCutoff ? String(derivedCutoff) : 'Cutoff'}
                          title="Optional final category cut-off (minutes from gun start)"
                          className="w-20 min-h-11 glass-inset px-2 py-2 text-xs font-mono font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                        />
                        <span className="text-xs text-[var(--text-secondary)]">min</span>
                      </label>
                      <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={() => removeDistance(idx)} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 p-2" aria-label={`Remove distance ${draftToDistance(d).label}`}>
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs">
                        <span className="font-semibold text-[var(--text-secondary)] shrink-0">Start time</span>
                        <input
                          disabled={(!!editingId && !can('race.categories'))}
                          type="time"
                          aria-label={`Distance ${idx + 1} start time`}
                          value={d.startTime}
                          onChange={(e) => updateDistanceStartTime(idx, e.target.value)}
                          className="min-h-9 bg-transparent font-mono font-semibold text-[var(--text-primary)] focus:outline-none"
                        />
                      </label>
                      <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs">
                        <span className="font-semibold text-[var(--text-secondary)] shrink-0">Finish time</span>
                        <input
                          disabled={(!!editingId && !can('race.categories'))}
                          type="time"
                          aria-label={`Distance ${idx + 1} finish time`}
                          value={d.finishTime}
                          onChange={(e) => updateDistanceFinishTime(idx, e.target.value)}
                          className="min-h-9 bg-transparent font-mono font-semibold text-[var(--text-primary)] focus:outline-none"
                        />
                      </label>
                    </div>
                    {(startFormatted || finishFormatted) && (
                      <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                        {startFormatted && finishFormatted
                          ? `${startFormatted} to ${finishFormatted}${overnight ? ' (+1 day)' : ''}${derivedCutoff ? ` · ${formatDurationHoursMinutes(derivedCutoff)} window` : ''}`
                          : startFormatted
                            ? `Start: ${startFormatted}`
                            : `Finish: ${finishFormatted}`}
                      </p>
                    )}
                    {(() => {
                      const distLabel = draftToDistance(d).label;
                      const isCouponDrawerOpen = Boolean(expandedCouponDistanceIds[d.id]);
                      const activeCouponCount = d.coupons.filter((c) => c.active && c.code.trim().length >= 3).length;
                      const couponEditDisabled = !can('payment.configure');
                      return (
                        <div className="border-t border-[var(--border-subtle)] pt-2.5 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <button
                              type="button"
                              disabled={couponEditDisabled}
                              aria-expanded={isCouponDrawerOpen}
                              aria-controls={`distance-coupons-${d.id}`}
                              onClick={() => toggleDistanceCouponsPanel(idx)}
                              className={`min-h-11 inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                                activeCouponCount > 0 || isCouponDrawerOpen
                                  ? 'border-red-600/40 bg-red-600/10 text-red-700 dark:text-red-400'
                                  : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-600/50 hover:text-red-700 dark:hover:text-red-400'
                              }`}
                            >
                              <Tag className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>
                                {d.coupons.length > 0
                                  ? `Discount coupons (${d.coupons.length})`
                                  : 'Discount coupon'}
                              </span>
                            </button>
                            {couponsLoading && editingId ? (
                              <span className="text-xs text-[var(--text-secondary)]">Loading coupons...</span>
                            ) : d.coupons.length > 0 ? (
                              <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                                {activeCouponCount} active
                              </span>
                            ) : null}
                          </div>

                          {isCouponDrawerOpen && (
                            <div
                              id={`distance-coupons-${d.id}`}
                              className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 space-y-3"
                            >
                              {d.price <= 0 ? (
                                <p className="text-xs text-amber-800 dark:text-amber-300">
                                  Set a registration price above ₱0 for {distLabel} before adding fixed peso coupons.
                                </p>
                              ) : (
                                <>
                                  {!onlinePaymentEnabled && !manualPaymentEnabled && (
                                    <p className="text-xs text-amber-800 dark:text-amber-300">
                                      Enable Online payment (PayMongo) or Manual payment above so runners can apply these coupons at checkout.
                                    </p>
                                  )}
                                  {d.coupons.length === 0 && (
                                    <p className="text-xs text-[var(--text-secondary)]">
                                      No discount coupons for {distLabel} yet. Add a fixed peso code below.
                                    </p>
                                  )}
                                  {d.coupons.map((coupon, cIdx) => {
                                    const parsedDiscountCentavos = pesosToCentavos(coupon.discountAmount);
                                    const priceCentavos = pesosToCentavos(d.price) ?? 0;
                                    const previewTotals =
                                      parsedDiscountCentavos !== null && parsedDiscountCentavos > 0 && priceCentavos > 0
                                        ? computeFixedCouponTotals(priceCentavos, parsedDiscountCentavos)
                                        : null;
                                    return (
                                      <div
                                        key={coupon.id}
                                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-2.5 space-y-2"
                                      >
                                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                                          <div className="sm:col-span-5">
                                            <label
                                              htmlFor={`coupon-code-${d.id}-${coupon.id}`}
                                              className="block text-xs font-semibold text-[var(--text-secondary)] mb-1"
                                            >
                                              Coupon code
                                            </label>
                                            <input
                                              id={`coupon-code-${d.id}-${coupon.id}`}
                                              disabled={couponEditDisabled}
                                              type="text"
                                              value={coupon.code}
                                              onChange={(e) =>
                                                updateDistanceCoupon(idx, cIdx, {
                                                  code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''),
                                                })
                                              }
                                              maxLength={32}
                                              placeholder="EX: EARLY21K"
                                              className="w-full min-h-11 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-xs font-mono font-semibold uppercase tracking-wide text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                                            />
                                          </div>
                                          <div className="sm:col-span-4">
                                            <label
                                              htmlFor={`coupon-amount-${d.id}-${coupon.id}`}
                                              className="block text-xs font-semibold text-[var(--text-secondary)] mb-1"
                                            >
                                              Fixed discount (₱)
                                            </label>
                                            <div className="relative">
                                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-red-700 dark:text-red-400 pointer-events-none">
                                                ₱
                                              </span>
                                              <input
                                                id={`coupon-amount-${d.id}-${coupon.id}`}
                                                disabled={couponEditDisabled}
                                                type="number"
                                                min={0.01}
                                                max={d.price > 0 ? d.price : undefined}
                                                step="0.01"
                                                value={coupon.discountAmount}
                                                onChange={(e) =>
                                                  updateDistanceCoupon(idx, cIdx, { discountAmount: e.target.value })
                                                }
                                                placeholder="200"
                                                className="w-full min-h-11 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] pl-7 pr-2 py-2 text-xs font-mono font-semibold tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                                              />
                                            </div>
                                          </div>
                                          <div className="sm:col-span-3 flex items-center justify-between sm:justify-end gap-2">
                                            <label className="inline-flex items-center gap-2 min-h-11 cursor-pointer text-xs font-semibold text-[var(--text-primary)]">
                                              <input
                                                disabled={couponEditDisabled}
                                                type="checkbox"
                                                checked={coupon.active}
                                                onChange={(e) =>
                                                  updateDistanceCoupon(idx, cIdx, { active: e.target.checked })
                                                }
                                                className="rp-checkbox shrink-0"
                                              />
                                              <span>Active</span>
                                            </label>
                                            <button
                                              disabled={couponEditDisabled}
                                              type="button"
                                              onClick={() => removeDistanceCoupon(idx, cIdx)}
                                              aria-label={`Remove ${distLabel} coupon ${coupon.code || cIdx + 1}`}
                                              title="Remove coupon"
                                              className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition"
                                            >
                                              <Trash2 className="w-4 h-4" aria-hidden="true" />
                                            </button>
                                          </div>
                                        </div>

                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                          <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs">
                                            <span className="font-semibold text-[var(--text-secondary)] shrink-0">Max uses</span>
                                            <input
                                              disabled={couponEditDisabled}
                                              type="number"
                                              min={1}
                                              max={100000}
                                              step={1}
                                              value={coupon.maxUses}
                                              onChange={(e) =>
                                                updateDistanceCoupon(idx, cIdx, { maxUses: e.target.value })
                                              }
                                              placeholder="Unlimited"
                                              aria-label={`${distLabel} coupon ${cIdx + 1} max uses`}
                                              className="w-24 min-h-9 bg-transparent text-right font-mono font-semibold tabular-nums text-[var(--text-primary)] focus:outline-none"
                                            />
                                          </label>
                                          <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-xs">
                                            <span className="font-semibold text-[var(--text-primary)] shrink-0">Expires</span>
                                            <DatePicker
                                              disabled={couponEditDisabled}
                                              value={coupon.expiresAt}
                                              onChange={(next) =>
                                                updateDistanceCoupon(idx, cIdx, { expiresAt: next })
                                              }
                                              aria-label={`${distLabel} coupon ${cIdx + 1} expiry date`}
                                              clearable
                                              surface="card"
                                              size="sm"
                                              align="right"
                                              placeholder="No expiry"
                                              className="w-40"
                                            />
                                          </div>
                                        </div>

                                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                                          <span className="font-mono tabular-nums">
                                            {previewTotals
                                              ? previewTotals.isFreeComp
                                                ? 'Runner pays ₱0.00 (Free comp)'
                                                : `Runner pays ₱${previewTotals.finalAmount.toFixed(2)} (from ₱${previewTotals.originalAmount.toFixed(2)})`
                                              : 'Enter a fixed peso discount'}
                                          </span>
                                          {typeof coupon.usedCount === 'number' && coupon.usedCount > 0 && (
                                            <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                                              {coupon.usedCount} redeemed{coupon.maxUses ? ` / ${coupon.maxUses}` : ''}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}

                                  <button
                                    disabled={couponEditDisabled}
                                    type="button"
                                    onClick={() => addDistanceCoupon(idx)}
                                    className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-red-600/35 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                                  >
                                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Add coupon for {distLabel}</span>
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
              {distances.length === 0 && (
                <p className="text-xs text-[var(--text-secondary)]">No distances yet - add the kilometer options runners can register for (e.g. 5, 10, 21, 42), each with its own price and start/finish schedule.</p>
              )}
            </div>
            <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={addDistance} className="mt-2 min-h-11 px-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline flex items-center gap-2">
              <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add Distance
            </button>
          </div>

          <div className="glass-inset p-3.5 space-y-2 border border-orange-700/25 dark:border-amber-400/25">
            <label htmlFor="race-penalty-affects-cutoff" className="flex items-start gap-3 min-h-11 cursor-pointer select-none">
              <input
                id="race-penalty-affects-cutoff"
                type="checkbox"
                disabled={Boolean(editingId && !can('race.categories') && !can('timing.correct'))}
                checked={penaltyAffectsCutoff}
                onChange={(event) => setPenaltyAffectsCutoff(event.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-[var(--border-strong)] accent-orange-600 focus:ring-2 focus:ring-orange-600/60"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                  Mandatory gear penalty (+30:00) counts toward final cut-off
                </span>
                <span className="block text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                  Off (default): +30:00 penalty adjusts Official Time and Overall/Gender/Age rankings only. On: a borderline finisher whose penalized Official Time exceeds the category cut-off is marked Over Cut-Off (DNF).
                </span>
              </span>
            </label>
          </div>

          <div className="glass-inset p-3 space-y-2">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Road Run Entry Categories</label>
              <p className="text-xs text-[var(--text-secondary)] mt-1">Duo (2), Trio (3), and Group (4) share one race bib/chip and receive one team result.</p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(['solo', 'duo', 'trio', 'group'] as RaceEntryCategory[]).map((category) => (
                <button
                  key={category}
                  type="button"
                  aria-pressed={entryCategories.includes(category)}
                  disabled={(!!editingId && !can('race.categories'))}
                  onClick={() => setEntryCategories((current) => current.includes(category) ? current.filter((item) => item !== category) : [...current, category])}
                  className={`min-h-11 cursor-pointer rounded-xl border px-2 py-2 text-center text-xs font-semibold uppercase tracking-wide transition ${entryCategories.includes(category) ? 'border-red-600/50 bg-red-500/10 text-red-700 dark:text-red-400' : 'border-[var(--border-default)] text-[var(--text-secondary)]'} disabled:opacity-50`}
                >
                  {entryCategoryLabels[category]}
                </button>
              ))}
            </div>
          </div>

          </SetupSection>
          <SetupSection id="artwork" active={activeSetupSection}>
          <div>
            <p className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Inclusions</p>
            <div className="space-y-2">
              {inclusions.map((incl, idx) => (
                <div key={incl.id} className="flex items-center gap-2">
                  <input disabled={(!!editingId && !can('race.edit'))}
                    type="text"
                    required
                    aria-label={`Inclusion ${idx + 1} text`}
                    value={incl.text}
                    onChange={(e) => updateInclusionText(idx, e.target.value)}
                    placeholder="EX: Finisher Medal"
                    className="flex-1 min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                  />
                  <button disabled={(!!editingId && !can('race.edit'))} type="button" onClick={() => removeInclusion(idx)} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 p-2" aria-label={`Remove inclusion ${idx + 1}`}>
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              ))}
              {inclusions.length === 0 && (
                <p className="text-xs text-[var(--text-secondary)]">No inclusions yet - e.g. Finisher Medal, Race Singlet, Race Kit.</p>
              )}
            </div>
            <button disabled={(!!editingId && !can('race.edit'))} type="button" onClick={addInclusion} className="mt-2 min-h-11 px-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline flex items-center gap-2">
              <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add Inclusion
            </button>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Inclusion Design Preview <span className="normal-case font-normal text-[var(--text-secondary)]">(optional)</span></label>
            <p className="text-xs text-[var(--text-secondary)] mb-2">Upload the shirt, medal, or race-kit design so runners can view it before registering.</p>
            <input disabled={(!!editingId && !can('race.artwork'))} ref={inclusionInputRef} type="file" accept="image/*" onChange={handleInclusionImageSelected} className="hidden" />
            {inclusionImage ? (
              <div className="relative rounded-[16px] overflow-hidden border border-[var(--border-default)] bg-[var(--surface-inset)]">
                <img src={inclusionImage} alt="Race inclusion preview" className="w-full aspect-square object-contain" />
                <button disabled={(!!editingId && !can('race.artwork'))}
                  type="button"
                  onClick={() => setInclusionImage('')}
                  className="absolute top-2 right-2 min-h-11 min-w-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center transition"
                  aria-label="Remove inclusion image"
                  title="Remove inclusion image"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
                <button disabled={(!!editingId && !can('race.artwork'))}
                  type="button"
                  onClick={() => inclusionInputRef.current?.click()}
                  className="absolute bottom-2 right-2 min-h-11 text-xs font-semibold uppercase tracking-wide px-3 py-2 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center gap-2 transition disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" /> Change
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => inclusionInputRef.current?.click()}
                disabled={(inclusionUploading) || (!!editingId && !can('race.artwork'))}
                className="w-full aspect-[16/9] rounded-[16px] border-2 border-dashed border-[var(--border-default)] flex flex-col items-center justify-center gap-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:border-red-500/40 transition disabled:opacity-60"
              >
                {inclusionUploading ? <RefreshCw className="w-6 h-6 animate-spin" /> : <ImagePlus className="w-6 h-6" />}
                <span className="text-xs font-semibold uppercase tracking-wide">{inclusionUploading ? 'Processing...' : 'Upload Shirt / Kit Design'}</span>
              </button>
            )}
          </div>

          </SetupSection>
          <SetupSection id="distances" active={activeSetupSection}>
          <div>
            <p className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">Age Categories (Male / Female)</p>
            <div className="space-y-2">
              {ageCategories.map((cat, idx) => (
                <div key={cat.id} className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label="Age category gender"
                    disabled={(!!editingId && !can('race.categories'))}
                    value={cat.gender}
                    onChange={(value) => updateAgeCategory(idx, { gender: value as Gender })}
                    surface="inset"
                    size="md"
                    className="w-auto min-w-[104px]"
                    triggerClassName="text-xs"
                    options={[
                      { value: 'male', label: 'Male' },
                      { value: 'female', label: 'Female' },
                    ]}
                  />
                  <input disabled={(!!editingId && !can('race.categories'))}
                    type="number"
                    required
                    aria-label={`Age category ${idx + 1} minimum age`}
                    min={1}
                    max={120}
                    value={cat.minAge}
                    onChange={(e) => updateAgeCategory(idx, { minAge: parseInt(e.target.value, 10) || 1 })}
                    className="w-16 min-h-11 glass-inset px-2 py-2 text-xs font-semibold text-center text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                  />
                  <span className="text-xs text-[var(--text-secondary)]">to</span>
                  <input disabled={(!!editingId && !can('race.categories'))}
                    type="number"
                    required
                    aria-label={`Age category ${idx + 1} maximum age`}
                    min={1}
                    max={120}
                    value={cat.maxAge}
                    onChange={(e) => updateAgeCategory(idx, { maxAge: parseInt(e.target.value, 10) || 1 })}
                    className="w-16 min-h-11 glass-inset px-2 py-2 text-xs font-semibold text-center text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                  />
                  <input disabled={(!!editingId && !can('race.categories'))}
                    type="text"
                    value={cat.labelSuffix}
                    onChange={(e) => updateAgeCategory(idx, { labelSuffix: e.target.value })}
                    className="min-w-0 min-h-11 flex-1 glass-inset px-2 py-2 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
                    placeholder="Label, e.g. 20 & Below"
                    aria-label="Age category label"
                  />
                  <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={() => removeAgeCategory(idx)} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 p-2" aria-label={`Remove age category ${idx + 1}`}>
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              ))}
              {ageCategories.length === 0 && (
                <p className="text-xs text-[var(--text-secondary)]">No age categories yet - runners will be reported as "Unclassified" until you add some.</p>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
              <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={addAgeCategory} className="min-h-11 px-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline flex items-center gap-2">
                <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add Age Category
              </button>
              <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={() => addAgeCategoryPreset(1, 20, '20 & Below')} className="min-h-11 px-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline">
                + Add 20 &amp; Below (M/F)
              </button>
              <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={() => addAgeCategoryPreset(50, 120, '50 & Above')} className="min-h-11 px-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline">
                + Add 50 &amp; Above (M/F)
              </button>
              <button disabled={(!!editingId && !can('race.categories'))} type="button" onClick={addStandardTenYearBrackets} className="min-h-11 px-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline">
                + Add Standard 10-Yr Brackets (M/F)
              </button>
            </div>
            <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">Special age awards</p>
              <p className="text-xs text-[var(--text-secondary)]">Awards one youngest and/or oldest Solo finisher per distance and gender. These do not affect Overall or normal age-category rankings.</p>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                  <input disabled={(!!editingId && !can('race.categories'))} type="checkbox" checked={youngestRunnerAwardEnabled} onChange={(event) => setYoungestRunnerAwardEnabled(event.target.checked)} className="rp-checkbox shrink-0" />
                  Youngest Runner (M/F)
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                  <input disabled={(!!editingId && !can('race.categories'))} type="checkbox" checked={oldestRunnerAwardEnabled} onChange={(event) => setOldestRunnerAwardEnabled(event.target.checked)} className="rp-checkbox shrink-0" />
                  Oldest Runner (M/F)
                </label>
              </div>
            </div>
          </div>

          </SetupSection>
          {error && <p id="race-setup-form-error" role="alert" className="text-xs text-red-700 dark:text-red-400 font-semibold">{error}</p>}

          <div className="flex flex-wrap gap-2 sticky bottom-0 z-10 bg-[var(--surface-card)] border-t border-[var(--border-default)] py-3">
            {activeSetupSection !== SETUP_SECTIONS[0].id && <button type="button" onClick={() => goToSetupSection(SETUP_SECTIONS[SETUP_SECTIONS.findIndex((section) => section.id === activeSetupSection) - 1].id)} className="flex-1 sm:flex-none min-h-11 rounded-lg border border-[var(--border-default)] px-3 text-sm font-semibold text-[var(--text-primary)]">Back</button>}
            {activeSetupSection !== SETUP_SECTIONS[SETUP_SECTIONS.length - 1].id && <button type="button" onClick={() => goToSetupSection(SETUP_SECTIONS[SETUP_SECTIONS.findIndex((section) => section.id === activeSetupSection) + 1].id)} className="flex-1 sm:flex-none min-h-11 rounded-lg border border-[var(--border-default)] px-3 text-sm font-semibold text-[var(--text-primary)]">Next section</button>}
            <button type="submit" disabled={saving}
              className="w-full sm:w-auto sm:flex-1 order-first sm:order-none min-h-11 text-xs font-semibold uppercase tracking-widest px-5 py-3 rounded-[var(--radius-control)] text-white bg-red-700 hover:bg-red-600 shadow-lg shadow-red-900/30 flex items-center justify-center gap-2 transition disabled:opacity-60">
              {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} {editingId ? 'Save Changes' : 'Create Race'}
            </button>
            {editingId && (
              <button type="button" onClick={resetForm} className="min-h-11 text-xs font-semibold uppercase tracking-wider px-4 py-3 glass-inset text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-[var(--radius-control)] transition">
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>

      <div className="xl:col-span-4 min-w-0 glass-panel p-4 sm:p-5 space-y-4 xl:sticky xl:top-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold font-display text-[var(--text-primary)]">
            {canSeeAllRaces ? `Configured Races (${races.length})` : `Your Races (${races.length})`}
          </h2>
        </div>
        {races.length > 0 && (
          <div className="relative">
            <label htmlFor="race-setup-search" className="sr-only">
              Search configured races
            </label>
            <Search
              className="w-4 h-4 text-[var(--text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="race-setup-search"
              type="search"
              value={raceSearch}
              onChange={(e) => setRaceSearch(e.target.value)}
              placeholder="Search races by name or date..."
              className="w-full min-h-11 rounded-xl border border-[var(--border-control)] bg-[var(--surface-inset)] pl-10 pr-4 text-sm text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
            />
          </div>
        )}
        <div className="space-y-2 max-h-[38rem] overflow-y-auto pr-1">
          {races.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">No races yet. Create one on the left.</p>
          ) : filteredRaces.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">No races match "{raceSearch}".</p>
          ) : (
            filteredRaces.map((race) => (
            <div key={race.id} className="glass-inset px-4 py-3.5 flex flex-col gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{race.name}</p>
                  {isVirtualRace(race) && (
                    <span className="shrink-0 inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                      <Camera className="w-3 h-3" aria-hidden="true" /> Virtual
                    </span>
                  )}
                  {race.isMysteryRace && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-violet-500/35 bg-violet-500/10 text-[11px] font-semibold text-violet-800 dark:text-violet-300">
                      Mystery
                    </span>
                  )}
                  {race.isTestRace && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                      Test Run
                    </span>
                  )}
                  {race.registrationRedirectEnabled && race.registrationRedirectUrl && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-sky-500/35 bg-sky-500/10 text-[11px] font-semibold text-sky-800 dark:text-sky-300">
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      External Link
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  {race.date} &bull; {(race.distances || []).length} distances &bull; {isVirtualRace(race) ? 'Photo proof timing' : `${race.checkpoints.length} checkpoints`} &bull; {(race.ageCategories || []).length} age categories
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  {formatPriceRange(race.distances)} &bull; {(race.inclusions || []).length} inclusions
                </p>
                {race.isTestRace && (() => {
                  const assignedUid = resolveAssignedTestRunnerUid(race);
                  const assignedName = assignedUid
                    ? (testRunnerLookupMap.get(assignedUid)?.displayName || (assignedUid === actorUid ? actorDisplayName : '') || `Account ${assignedUid.slice(0, 8)}...`)
                    : 'Organizer';
                  return (
                    <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                      Test runner: {assignedName}
                    </p>
                  );
                })()}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
                {canSeeAllRaces && (
                  <button hidden={!can('bibs.export')}
                    type="button"
                    onClick={() => setBibDownloadRace(race)}
                    disabled={(!hasRaceBibTemplate(race) || raceBibPdfBusyRaceId === race.id) || (!!editingId && !can('race.bibs'))}
                    className="min-h-11 flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] transition hover:text-red-700 dark:hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-60"
                    title={hasRaceBibTemplate(race) ? 'Download personalized race bibs by distance or for all runners (two bibs per A4 page)' : 'Upload a race bib template first'}
                  >
                    {raceBibPdfBusyRaceId === race.id ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5" />} BIB PDF
                  </button>
                )}
                <button hidden={!can('roster.export')}
                  onClick={() => handleGenerateRunnerReport(race)}
                  disabled={reportBusyRaceId === race.id}
                  className="min-h-11 min-w-11 flex items-center justify-center rounded-lg p-2 text-[var(--text-secondary)] hover:text-emerald-700 dark:hover:text-emerald-400 transition disabled:opacity-50"
                  aria-label={`Download runner report PDF for ${race.name}`}
                  title="Download runner roster and shirt-size inventory PDF"
                >
                  {reportBusyRaceId === race.id ? <RefreshCw className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
                </button>
                <button hidden={!can('race.registration')} onClick={() => setQrRace(race)} className="min-h-11 flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] transition hover:text-violet-700 dark:hover:text-violet-400" title="Show downloadable event registration QR code"><QrCode className="w-3.5 h-3.5" /> QR</button>
                <button hidden={!can('roster.slots')} onClick={() => setFreeSlotRace(race)} className="min-h-11 flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] transition hover:text-cyan-800 dark:hover:text-cyan-300" title="Create anonymous late/on-site runner slots"><Plus className="w-3.5 h-3.5" /> Slots</button>
                <button hidden={!settingsAllowed} onClick={() => loadForEdit(race)} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg p-2 text-[var(--text-secondary)] hover:text-amber-700 dark:hover:text-amber-400 transition" aria-label={`Edit ${race.name}`} title="Edit race"><Pencil className="w-4 h-4" /></button>
                {race.isTestRace && onSimulateRunnerPage && (
                  <button
                    type="button"
                    onClick={() => onSimulateRunnerPage(race)}
                    className="min-h-11 flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 hover:bg-amber-500/20 transition"
                    title="Open this Test Run inside your Runner workspace simulator"
                  >
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" /> Simulate Runner
                  </button>
                )}
                {race.isTestRace && !isE2e && (
                  <button
                    type="button"
                    disabled={seedingRaceId === race.id}
                    onClick={() => handleSeedTestRunner(race)}
                    className="min-h-11 flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] hover:text-emerald-700 dark:hover:text-emerald-400 transition disabled:opacity-50"
                    title="Ensure 1 Test Runner registration exists for the assigned test runner"
                  >
                    {seedingRaceId === race.id ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />} Seed Runner
                  </button>
                )}
                {race.isTestRace ? (
                  canDeleteTest(race) && (
                    <button
                      type="button"
                      disabled={deletingRaceId === race.id}
                      onClick={() => void handleDelete(race)}
                      className="min-h-11 inline-flex items-center gap-1.5 rounded-lg border border-red-600/35 bg-red-600/10 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-red-700 dark:text-red-300 hover:bg-red-700 hover:text-white transition disabled:opacity-50 cursor-pointer"
                      aria-label={`Delete Test Run ${race.name}`}
                      title="Delete Test Run and clean up its test data"
                    >
                      {deletingRaceId === race.id ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{deletingRaceId === race.id ? 'Deleting...' : 'Delete Test Run'}</span>
                    </button>
                  )
                ) : (
                  canDeleteRaces && (
                    <button
                      hidden={!authority}
                      disabled={deletingRaceId === race.id}
                      onClick={() => void handleDelete(race)}
                      className="min-h-11 min-w-11 flex items-center justify-center rounded-lg p-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 transition disabled:opacity-50 cursor-pointer"
                      aria-label={`Delete ${race.name}`}
                      title="Delete race"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )
                )}
              </div>
            </div>
          )))}
        </div>
        <div className="pt-3 border-t border-[var(--border-subtle)] flex items-start gap-2 text-xs text-[var(--text-secondary)]">
          <Users2 className="w-3.5 h-3.5 shrink-0 mt-1" />
          <span>The PDF starts with runner totals per distance and shirt size, then lists every runner by distance and age category.</span>
        </div>
      </div>
      </div>
      {qrRace && (
        <DialogSurface
          titleId="registration-qr-title"
          onRequestClose={() => setQrRace(null)}
          className="w-full max-w-sm rounded-[24px] border border-[var(--border-default)] bg-[var(--surface-page)] p-6 text-center shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3 text-left">
            <div>
              <h3 id="registration-qr-title" className="text-base font-semibold uppercase tracking-tight text-[var(--text-primary)]">{qrRace.name}</h3>
              <p className="mt-1 text-xs font-semibold uppercase tracking-widest text-violet-700 dark:text-violet-400">Event registration QR</p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">Scan to open this event registration form.</p>
            </div>
            <button hidden={!can('race.registration')} type="button" onClick={() => setQrRace(null)} className="min-h-11 min-w-11 flex items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:text-red-700 dark:hover:text-red-400" aria-label="Close registration QR"><X className="h-4 w-4" aria-hidden="true" /></button>
          </div>
          <div className="mx-auto mt-5 inline-block rounded-[18px] bg-white p-4 shadow-lg">
            <QRCodeSVG ref={registrationQrRef} value={registrationUrl(qrRace.id)} size={224} level="M" includeMargin />
          </div>
          <p className="mt-3 break-all rounded-xl bg-[var(--surface-inset)] px-3 py-2 font-mono text-xs text-[var(--text-secondary)]">{registrationUrl(qrRace.id)}</p>
          {qrRedirectUrl && (
            <div className="mt-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-left text-xs">
              <p className="font-semibold text-sky-900 dark:text-sky-300 inline-flex items-center gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Redirects to external link</span>
              </p>
              <p className="mt-1 break-all font-mono text-[11px] text-[var(--text-secondary)]">{qrRedirectUrl}</p>
            </div>
          )}
          <div className="mt-4 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => void copyRegistrationUrl()} className="min-h-11 flex items-center justify-center gap-2 rounded-[14px] glass-inset px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] transition hover:text-violet-700 dark:hover:text-violet-400"><Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy link</button>
            <button type="button" onClick={downloadRegistrationQr} className="min-h-11 flex items-center justify-center gap-2 rounded-[14px] bg-violet-700 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-white transition hover:bg-violet-600"><Download className="h-3.5 w-3.5" aria-hidden="true" /> Download QR</button>
          </div>
        </DialogSurface>
      )}
      {freeSlotRace && <FreeSlotsDialog race={freeSlotRace} onClose={() => setFreeSlotRace(null)} />}
      {bibDownloadRace && (
        <DialogSurface
          titleId="bib-download-title"
          onRequestClose={() => {
            if (!raceBibPdfBusyRaceId) setBibDownloadRace(null);
          }}
          className="w-full max-w-md rounded-[24px] border border-[var(--border-default)] bg-[var(--surface-page)] p-6 shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 id="bib-download-title" className="text-lg font-display font-semibold text-[var(--text-primary)]">Download Race Bibs</h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">Choose all runners or one distance. Each PDF keeps two borderless bibs per A4 page. Group members receive separate same-number bibs; attach the single RFID chip to the captain bib only.</p>
            </div>
            <button hidden={!can('bibs.export')} type="button" onClick={() => setBibDownloadRace(null)} disabled={(Boolean(raceBibPdfBusyRaceId)) || (!!editingId && !can('race.bibs'))} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg p-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 disabled:opacity-60" aria-label="Close bib download options"><X className="w-5 h-5" aria-hidden="true" /></button>
          </div>
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button hidden={!can('bibs.export')}
              type="button"
              onClick={() => void handleGenerateRaceBibs(bibDownloadRace)}
              disabled={(Boolean(raceBibPdfBusyRaceId)) || (!!editingId && !can('race.bibs'))}
              className="sm:col-span-2 min-h-11 rounded-xl bg-red-700 px-4 py-3 text-xs font-semibold uppercase tracking-widest text-white hover:bg-red-600 transition disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {raceBibPdfBusyRaceId ? <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" /> : <FileDown className="w-4 h-4" aria-hidden="true" />} Download All Race Bibs
            </button>
            {(bibDownloadRace.distances || []).map((distance) => (
              <button hidden={!can('bibs.export')}
                key={distance.id}
                type="button"
                onClick={() => void handleGenerateRaceBibs(bibDownloadRace, distance.label)}
                disabled={(Boolean(raceBibPdfBusyRaceId)) || (!!editingId && !can('race.bibs'))}
                className="min-h-11 rounded-xl border border-violet-500/35 bg-violet-500/10 px-4 py-3 text-xs font-semibold uppercase tracking-widest text-violet-700 dark:text-violet-300 hover:bg-violet-700 hover:text-white transition disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {raceBibPdfBusyRaceId ? <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" /> : <Download className="w-4 h-4" aria-hidden="true" />} {distance.label} Bibs
              </button>
            ))}
          </div>
        </DialogSurface>
      )}
    </AdminPageShell>
  );
}

interface FreeSlotsDialogProps {
  race: Race;
  onClose: () => void;
}

function FreeSlotsDialog({ race, onClose }: FreeSlotsDialogProps) {
  const { can, authority } = useAccess();
  const [distanceLabel, setDistanceLabel] = useState(race.distances[0]?.label || '');
  const supportedCategories = raceEntryCategories(race);
  const [entryCategory, setEntryCategory] = useState<RaceEntryCategory>(supportedCategories[0] || 'solo');
  const [quantity, setQuantity] = useState(1);
  const [runnerNamesInput, setRunnerNamesInput] = useState('');
  const [slots, setSlots] = useState<RunnerProfile[]>([]);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState('');

  useAndroidBackHandler(true, () => {
    if (!creating) onClose();
  });

  useEffect(() => {
    setDistanceLabel(race.distances[0]?.label || '');
    setEntryCategory(raceEntryCategories(race)[0] || 'solo');
    setQuantity(1);
    setRunnerNamesInput('');
    setMessage('');
    return onSnapshot(query(collection(db, 'runners'), where('raceId', '==', race.id)), (snapshot) => {
      const current: RunnerProfile[] = [];
      snapshot.forEach((runnerDoc) => {
        const runner = runnerDoc.data() as RunnerProfile;
        if (runner.isFreeSlot) current.push(runner);
      });
      current.sort((a, b) => a.distance.localeCompare(b.distance) || a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }));
      setSlots(current);
    }, (error) => setMessage(error.message || 'Could not load Free Slots.'));
  }, [race]);

  const createSlots = async () => {
    const distance = race.distances.find((item) => item.label === distanceLabel);
    const safeQuantity = Math.floor(Number(quantity));
    if (!distance) {
      setMessage('Choose a race distance first.');
      return;
    }
    if (!Number.isFinite(safeQuantity) || safeQuantity < 1 || safeQuantity > 100) {
      setMessage('Enter a quantity from 1 to 100.');
      return;
    }
    const parsedNames = parseFreeSlotNames(runnerNamesInput, safeQuantity);
    if (parsedNames.error) {
      setMessage(parsedNames.error);
      return;
    }
    setCreating(true);
    setMessage('');
    try {
      const snapshot = await getDocs(query(collection(db, 'runners'), where('raceId', '==', race.id)));
      const usedBibs = new Set<string>();
      snapshot.forEach((runnerDoc) => usedBibs.add(normalizeBib(String(runnerDoc.data().bibNumber || ''))));
      const bibs = await reserveFreeSlotBibs(race, distance, entryCategory, safeQuantity, usedBibs);
      const now = new Date().toISOString();
      const batch = writeBatch(db);
      bibs.forEach((bib, index) => {
        const slotUid = `free_${race.id}_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`;
        const slot: RunnerProfile = {
          uid: slotUid,
          raceId: race.id,
          fullName: parsedNames.names[index],
          bibNumber: bib,
          distance: distance.label,
          entryCategory,
          gender: 'male',
          age: 18,
          ageNotProvided: true,
          isFreeSlot: true,
          createdAt: now,
        };
        batch.set(doc(db, 'runners', `${slotUid}_${race.id}`), slot);
      });
      await batch.commit();
      setRunnerNamesInput('');
      setMessage(`${bibs.length} ${entryCategoryLabels[entryCategory]} Free Slot${bibs.length === 1 ? '' : 's'} created for ${distance.label}: ${bibs[0]}${bibs.length > 1 ? ` to ${bibs[bibs.length - 1]}` : ''}.`);
    } catch (error: any) {
      console.warn('Failed to create Free Slots:', error);
      setMessage(error?.message || 'Could not create the Free Slots. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const slotsByDivision = race.distances.flatMap((distance) => supportedCategories.map((category) => ({
    distance,
    entryCategory: category,
    slots: slots.filter((slot) => slot.distance === distance.label && (slot.entryCategory || 'solo') === category),
  }))).filter((group) => group.slots.length > 0);

  return (
    <DialogSurface
      titleId="free-slots-title"
      onRequestClose={() => {
        if (!creating) onClose();
      }}
      className="w-full max-w-lg rounded-[24px] border border-[var(--border-default)] bg-[var(--surface-page)] p-5 sm:p-6 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id="free-slots-title" className="text-lg font-display font-semibold text-[var(--text-primary)]">Free Slots</h3>
          <p className="mt-1 text-xs font-semibold uppercase tracking-widest text-cyan-800 dark:text-cyan-300">Race-day roster</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">Create named Free Slots for late, sponsor, or on-site runners. Every Free Slot requires the runner's name and displays a (Free-slot) label above their name across timing and results.</p>
        </div>
        <button type="button" onClick={onClose} disabled={creating} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg p-2 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 disabled:opacity-60" aria-label="Close Free Slots"><X className="w-5 h-5" aria-hidden="true" /></button>
      </div>

      <div className="mt-5 grid grid-cols-1 sm:grid-cols-[1fr_8.5rem_7rem] gap-2">
        <div>
          <label htmlFor="free-slots-distance" className="mb-2 block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Distance</label>
          <Select
            id="free-slots-distance"
            value={distanceLabel}
            onChange={setDistanceLabel}
            disabled={(creating) || (!can('roster.slots'))}
            surface="inset"
            size="md"
            options={race.distances.map((distance) => ({ value: distance.label, label: distance.label }))}
          />
        </div>
        <div>
          <label htmlFor="free-slots-entry-type" className="mb-2 block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Entry type</label>
          <Select
            id="free-slots-entry-type"
            value={entryCategory}
            onChange={(value) => setEntryCategory(value as RaceEntryCategory)}
            disabled={(creating) || (!can('roster.slots'))}
            surface="inset"
            size="md"
            options={supportedCategories.map((category) => ({ value: category, label: entryCategoryLabels[category] }))}
          />
        </div>
        <label className="block">
          <span className="mb-2 block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Slots</span>
          <input type="number" min="1" max="100" step="1" value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} disabled={creating} className="w-full min-h-11 glass-inset px-3 py-3 text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-cyan-500/50 disabled:opacity-50" />
        </label>
      </div>
      <label className="mt-3 block">
        <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
          {quantity > 1 ? `Runner Names (${quantity} required, one per line)` : 'Runner Name (Required)'}
        </span>
        {quantity > 1 ? (
          <textarea
            rows={Math.min(5, Math.max(2, quantity))}
            value={runnerNamesInput}
            onChange={(event) => setRunnerNamesInput(event.target.value)}
            disabled={creating}
            placeholder={'Juan Dela Cruz\nMaria Santos'}
            className="w-full glass-inset px-3 py-2.5 text-sm font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-cyan-500/50 disabled:opacity-50"
          />
        ) : (
          <input
            type="text"
            value={runnerNamesInput}
            onChange={(event) => setRunnerNamesInput(event.target.value)}
            disabled={creating}
            placeholder="Enter runner full name"
            className="w-full min-h-11 glass-inset px-3 py-2.5 text-sm font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-cyan-500/50 disabled:opacity-50"
          />
        )}
      </label>
      <button type="button" onClick={() => void createSlots()} disabled={creating || race.distances.length === 0} className="mt-3 min-h-11 flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-700 px-4 py-3 text-xs font-semibold uppercase tracking-widest text-white transition hover:bg-cyan-600 disabled:cursor-not-allowed disabled:opacity-55">
        {creating ? <RefreshCw className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />} {creating ? 'Creating slots...' : 'Create Free Slots'}
      </button>
      {message && <p role="status" className={`mt-3 rounded-xl px-3 py-2 text-xs font-semibold ${message.startsWith('Could') || message.startsWith('Choose') || message.startsWith('Enter') || message.startsWith('Expected') || message.startsWith('"') ? 'bg-red-500/10 text-red-700 dark:text-red-400' : 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'}`}>{message}</p>}

      <div className="mt-5 border-t border-[var(--border-subtle)] pt-4">
        <div className="flex items-center justify-between gap-3">
          <h4 className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">Created Free Slots</h4>
          <span className="font-mono text-xs font-semibold text-cyan-800 dark:text-cyan-300">{slots.length}</span>
        </div>
        {slots.length === 0 ? <p className="mt-3 text-xs text-[var(--text-secondary)]">No Free Slots yet.</p> : (
          <div className="mt-3 max-h-48 space-y-2 overflow-y-auto pr-1">
            {slotsByDivision.map(({ distance, entryCategory: category, slots: distanceSlots }) => (
              <div key={`${distance.id}_${category}`} className="rounded-xl glass-inset px-3 py-2 space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">{distance.label} {entryCategoryLabels[category]} &bull; {distanceSlots.length} slots</p>
                <div className="flex flex-wrap gap-2">
                  {distanceSlots.map((slot) => (
                    <span key={slot.uid} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-1 text-xs">
                      <span className="font-mono font-semibold text-[var(--text-secondary)]">#{slot.bibNumber}</span>
                      <FreeSlotName runner={slot} nameClassName="font-semibold text-[var(--text-primary)]" />
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </DialogSurface>
  );
}
