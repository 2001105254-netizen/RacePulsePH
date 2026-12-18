export type EngravingStatus = 'queued' | 'inprogress' | 'ready' | 'completed';

export interface EngravingOrder {
  id: string; // Normalized race bib number used as the reference code (legacy orders may retain an earlier short code)
  runnerName: string;
  bibNumber: string;
  distance: string; // Specific kilometer label e.g. "3KM", "5KM", "10KM", "16KM", "21KM", "42KM", or custom numeric KM such as "50KM"
  finishingTime: string; // format "HH:MM:SS.cc" (2 decimal places, e.g. "02:45:10.00")
  status: EngravingStatus;
  createdAt: string; // RFC3339
  updatedAt: string; // RFC3339
  rank?: string; // e.g. "23rd Overall", "Age Group 1st"
  customInscription?: string; // e.g. "Chicago Marathon 2026"
  ownerUid?: string; // the runner account that submitted this, if signed in
}

export interface EngravingStats {
  total: number;
  queued: number;
  inprogress: number;
  ready: number;
  completed: number;
  byDistance: Record<string, number>;
}

export type UserRole = 'superadmin' | 'admin' | 'organizer' | 'runner';

export interface UserProfile {
  accessRemoved?: boolean;
  uid: string;
  email: string;
  displayName: string;
  firstName?: string;
  middleInitial?: string;
  lastName?: string;
  role: UserRole;
  approved: boolean; // superadmin, admin & runner: true. organizer needs Super Admin approval.
  createdAt: string;
  // A unique, lowercase sign-in handle. Legacy accounts may not have one yet
  // and can continue using their email until they add it in Profile settings.
  username?: string;
  nickname?: string;
  photoURL?: string; // small base64 data URI, resized client-side before saving
  coverURL?: string; // small base64 cover banner URI, resized client-side before saving
  coverPreset?: string; // preset banner theme key ('crimson-track', 'midnight-elevation', etc.)
  bio?: string;
  location?: string;
  runClub?: string;
  favoriteDistance?: string;
  socialLink?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  shirtSize?: string;
  medicalNotes?: string;
  over13Confirmed?: boolean;
  termsAcceptedAt?: string;
  marketingOptIn?: boolean;
  marketingUpdatedAt?: string;
  weightKg?: number | null;
  heightCm?: number | null;
  onboardingSteps?: string[];
  primaryClubId?: string | null;
  allowMessageRequests?: boolean;
  division?: 'open' | 'male' | 'female';
  ageGroup?: 'unspecified' | 'u18' | '18-29' | '30-39' | '40-49' | '50-59' | '60-69' | '70+';
  leaderboardOptIn?: boolean;
}

// Deliberately separate from UserProfile: this is the small, consent-based
// profile card a runner may share only with accepted friends. It never carries
// email, emergency details, medical notes, payment, or account role data.
export interface FriendProfile {
  uid: string;
  username: string;
  displayName: string;
  nickname?: string;
  photoURL?: string;
  updatedAt: string;
}

export interface FriendActivityRace {
  raceId: string;
  raceName: string;
  date: string;
  distance: string;
}

export interface FriendActivity {
  uid: string;
  recentRaces: FriendActivityRace[];
  updatedAt: string;
}

export type CheckpointType = 'checkin' | 'start' | 'intermediate' | 'finish';

export interface Checkpoint {
  /** Route-owned intermediate checkpoint; shared manual timing stations omit this. */
  routeCheckpoint?: { distanceId: string; distanceLabel: string; markerId: string; chainageM: number };
  id: string; // e.g. 'start', '5k', '10k', 'finish'
  label: string;
  order: number;
  // Legacy checkpoints without a type use their first/last position as Start/Finish.
  type?: CheckpointType;
  // When false, missing this intermediate checkpoint does not flag the runner.
  // Omitted values default to true for backward compatibility.
  mandatory?: boolean;
  // Optional hard cutoff, measured from the runner's distance wave start. Only
  // applies to intermediate checkpoints; late scans remain recorded for auditability.
  cutoffMinutes?: number;
}

export type Gender = 'male' | 'female';

export interface AgeCategory {
  id: string;
  label: string; // e.g. "Male 18-29", "Female 30-39"
  gender: Gender;
  minAge: number;
  maxAge: number;
}

export interface RaceDistance {
  id: string;
  km: number;
  label: string; // auto-derived, e.g. "5K", "21K"
  price: number; // registration fee in pesos, set independently per distance
  // Non-sensitive flag indicating at least one active fixed-peso coupon exists
  // in races/{raceId}/coupons for this distance (codes stay private).
  hasCoupons?: boolean;
  // Optional scheduled start/finish wall-clock times in 24h "HH:mm" format.
  startTime?: string;
  finishTime?: string;
  // Optional final category cut-off in minutes from wave gun start.
  cutoffMinutes?: number;
}

export interface RaceDistanceCoupon {
  id: string;
  raceId: string;
  distanceId: string;
  distanceLabel: string;
  code: string;
  discountCentavos: number;
  discountAmount: number;
  active: boolean;
  maxUses: number | null;
  usedCount: number;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WaveTimingSettings {
  preStartLeadMinutes?: number;
  autoArmStartRfid: boolean;
  autoArmLeadSeconds: number;
  lateStartWindowMinutes: number;
  autoArmFinishAfterLateWindow: boolean;
  minExpectedFinishMinutes?: number;
}

export interface WaveTimingConfig {
  waveId: string; // e.g., "15k-solo"
  distanceLabel: string; // e.g., "15K Solo"
  scheduledGunTimeIso: string; // ISO-8601 timestamp
  preStartLeadMs: number; // Pre-start readiness alert window
  autoArmRfidStart: boolean; // Toggle automatic Start RFID arming
  rfidAutoArmLeadMs: number; // Replaces global DEFAULT_RFID_AUTO_ARM_LEAD_MS
  lateFlagThresholdMs: number; // Default: 600_000 (10 minutes)
  autoArmFinishAfterLate: boolean;
  minExpectedFinishMs?: number; // Safety floor against accidental early finish scans
}

export type WaveReadinessPhase = 'STANDBY' | 'PRE_START_READY' | 'START_WINDOW_OPEN' | 'FINISH_ARMED';

export type SequenceAnomalyCode = 'MISSING_CHECKIN' | 'LATE_NO_START' | 'OUT_OF_SEQUENCE';

export interface MandatoryGearPenalty {
  penaltySeconds: number;
  penaltyLabel: string;
  missingGearNote?: string;
  checkpointId?: string;
  flaggedAt?: string;
}

// A team category shares one bib/chip and produces one official result. Old
// races without this setting remain Solo-only for full backward compatibility.
export type RaceEntryCategory = 'solo' | 'duo' | 'trio' | 'group';

export type RaceBibFont = 'display' | 'sans' | 'mono' | 'condensed' | 'custom';

export interface RaceBibCustomFont {
  // Stable generated family name used by the browser canvas and bib preview.
  family: string;
  // Firebase Storage download URL. The font asset is not stored in Firestore.
  url: string;
  name: string;
}

export interface RaceBibCustomField {
  id: string;
  label: string;
  sourceColumn: string;
  valueSource?: 'bib-number' | 'roster-column';
  x: number;
  y: number;
  size: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  font: RaceBibFont;
  shadowEnabled: boolean;
}

export interface RaceBibLayout {
  bibNumberX: number;
  bibNumberY: number;
  // Optional duplicate of the bib number, normally positioned in the lower
  // section so the detached raffle stub keeps a matching ticket number.
  raffleNumberX?: number;
  raffleNumberY?: number;
  // The bib QR carries the race ID and bib number for camera-based staff
  // check-in. Its white backing keeps it readable over colourful artwork.
  qrCodeX?: number;
  qrCodeY?: number;
  qrCodeSize?: number;
  runnerNameX: number;
  runnerNameY: number;
  // Sizes use container-width units (cqw), so the same layout scales neatly
  // in the organizer preview, runner PWA, and downloaded bib image.
  bibNumberSize?: number;
  raffleNumberSize?: number;
  runnerNameSize?: number;
  bibNumberColor?: string;
  raffleNumberColor?: string;
  runnerNameColor?: string;
  // Outline widths use container-width units (cqw), matching the text sizes.
  // A value of 0 keeps the legacy no-outline appearance.
  bibNumberStrokeColor?: string;
  raffleNumberStrokeColor?: string;
  bibNumberStrokeWidth?: number;
  raffleNumberStrokeWidth?: number;
  runnerNameStrokeColor?: string;
  runnerNameStrokeWidth?: number;
  // Legacy bibs keep their existing printed shadow unless an organizer turns
  // it off for a clean flat-text treatment.
  bibNumberShadowEnabled?: boolean;
  raffleNumberShadowEnabled?: boolean;
  runnerNameShadowEnabled?: boolean;
  bibNumberFont?: RaceBibFont;
  raffleNumberFont?: RaceBibFont;
  runnerNameFont?: RaceBibFont;
}

// A race can use a different blank bib artwork for each distance. Each
// distance template inherits the race-wide text placement unless its own
// layout is supplied later.
export interface RaceBibTemplate {
  image: string;
  layout?: RaceBibLayout;
}

export type RaceMode = 'onsite' | 'virtual';

export type VirtualProofStatus = 'draft' | 'submitted' | 'verified' | 'rejected';

export interface VirtualProofPhoto {
  url: string;
  capturedAt: string; // RFC3339 timestamp captured by the in-app camera or extracted from photo metadata
  captureSource: 'camera' | 'upload';
  stampedText: string; // Timestamp text burned into the proof image
  latitude?: number;
  longitude?: number;
}

export interface VirtualProofSubmission {
  id: string; // `${uid}_${raceId}`
  raceId: string;
  uid: string;
  bibNumber: string;
  runnerName: string;
  distance: string;
  entryCategory?: RaceEntryCategory;
  startPhoto?: VirtualProofPhoto;
  finishPhoto?: VirtualProofPhoto;
  startTimestamp?: string; // RFC3339 identified from startPhoto
  finishTimestamp?: string; // RFC3339 identified from finishPhoto
  officialSeconds?: number; // Computed finishTimestamp - startTimestamp in seconds
  officialTime?: string; // Formatted HH:MM:SS.cc official elapsed time
  status: VirtualProofStatus;
  submittedAt?: string;
  reviewedAt?: string;
  reviewedBy?: string;
  reviewNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Race {
  // 'onsite' (default) uses RFID/manual checkpoints and the Live Timing Console.
  // 'virtual' disables the timing system and lets runners upload timestamped Start & Finish proof photos.
  raceMode?: RaceMode;
  virtualWindowStart?: string; // YYYY-MM-DD optional virtual run window start
  virtualWindowEnd?: string; // YYYY-MM-DD optional virtual run window end
  finishReviewWindowMs?: number;
  disqualifiedBibs?: Record<string, string>;
  // Finishers who completed the course and appear in official results with their
  // time, but are excluded from overall/category/special podiums (e.g. sub-runners).
  podiumIneligibleBibs?: Record<string, string>;
  // Non-destructive mandatory gear penalties keyed by bib number.
  gearPenalties?: Record<string, MandatoryGearPenalty>;
  // When true, +30:00 mandatory gear penalties can push a borderline finisher past final category cut-off.
  penaltyAffectsCutoff?: boolean;
  id: string;
  name: string;
  date: string;
  checkpoints: Checkpoint[];
  ageCategories: AgeCategory[];
  distances: RaceDistance[];
  entryCategories?: RaceEntryCategory[];
  inclusions: string[];
  createdBy: string;
  // Approved organizer account IDs that can jointly operate this event. The
  // creator remains the primary owner and cannot be changed by collaborators.
  organizerIds?: string[];
  createdAt: string;
  // Legacy races without this field remain open until their race date.
  registrationOpen?: boolean;
  registrationCloseDate?: string; // YYYY-MM-DD; defaults to the race date
  // Optional external registration redirection. When enabled, clicking Register
  // and opening ?register=<raceId> redirect to registrationRedirectUrl instead
  // of RacePulsePH's built-in registration and payment flow.
  registrationRedirectEnabled?: boolean;
  registrationRedirectUrl?: string;
  // Paid registrations use a hosted PayMongo Checkout session. Keeping this
  // opt-in per race means existing/free events retain the current fast flow.
  onlinePaymentEnabled?: boolean;
  paymentFeeMode?: 'absorbed' | 'passed_on';
  // Temporary cash / GCash / bank-transfer flow. The organizer verifies a
  // pending registration manually before race day; no payment proof is stored
  // in the public race document.
  manualPaymentEnabled?: boolean;
  manualPaymentInstructions?: string;
  // Optional organizer-uploaded GCash / QRPh code displayed only when the
  // race uses the temporary manual-payment flow.
  manualPaymentQrImage?: string;
  gunStartTime?: string; // RFC3339, set when the race-in-charge fires the official start
  // RFC3339 start time per distance label (e.g. "10K", "5K"). Falls back to
  // gunStartTime for legacy races and races with one shared start.
  waveStartTimes?: Record<string, string>;
  // Per-distance roll-call settings controlling RFID gun-start auto-arm,
  // configurable late-start flag window (default 10 min), and automatic Finish arming.
  waveTimingSettings?: Record<string, WaveTimingSettings>;
  // Optional organizer-confirmed Female Overall order per Solo division
  // (for example { "5K Solo": ["5-154", "5-157", "5-145"] }).
  femaleOverallRankOverrides?: Record<string, string[]>;
  // Set explicitly by the organizer after the last timing check. This is the
  // source of truth for moving an event to Done Races; it does not depend on
  // waiting for the calendar date to roll over.
  completedAt?: string; // RFC3339
  // Public live-race presentation. The video and route remain optional so an
  // organizer can enable a live leaderboard even without a stream provider.
  liveBroadcastEnabled?: boolean;
  livestreamUrl?: string;
  routeMapUrl?: string;
  // Organizer-uploaded GPX route. The file lives in Storage so long tracks
  // never inflate the Firestore race document.
  routeGpxUrl?: string;
  routeGpxFileName?: string;
  routeGpxUploadedAt?: string;
  posterImage?: string; // small base64 data URI, resized client-side before saving
  // Optional visual preview for a shirt, medal, kit, or another race inclusion.
  inclusionImage?: string;
  // Optional blank race-bib artwork. The runner's name and bib number are
  // overlaid on this template using the organizer-configured positions.
  raceBibTemplateImage?: string;
  raceBibLayout?: RaceBibLayout;
  raceBibShowRaffleNumber?: boolean;
  raceBibShowQrCode?: boolean;
  raceBibCustomFont?: RaceBibCustomFont;
  // Keyed by the distance label stored on registrations (for example, "5K").
  // Falls back to the original single raceBibTemplateImage for old races.
  raceBibTemplatesByDistance?: Record<string, RaceBibTemplate>;
  // Optional artwork for Solo, Duo, Trio, or Group entries. This takes
  // priority over a distance template, then falls back to the default bib.
  raceBibTemplatesByEntryCategory?: Partial<Record<RaceEntryCategory, RaceBibTemplate>>;
  // Optional recognition awards, selected from completed Solo finishers per
  // distance and gender. These never replace normal age-category standings.
  youngestRunnerAwardEnabled?: boolean;
  oldestRunnerAwardEnabled?: boolean;
  // Teaser mode: renders as a Mystery Race card with masked poster and hidden
  // distances, inclusions, and route. Registration stays locked until disabled.
  isMysteryRace?: boolean;
  // Private Test Run mode: visible only to creator, assigned organizer team,
  // admins, superadmins, and the assigned testRunnerUid; excluded from public stats and badges.
  isTestRace?: boolean;
  // Opaque UID of the single runner/admin/superadmin assigned to test this Test Run.
  // Stored as UID only (no PII) because races/{raceId} is publicly readable.
  testRunnerUid?: string;
}

export interface PublicLeaderboardSplit {
  checkpointId: string;
  label: string;
  timestamp: string;
}

export interface PublicLeaderboardEntry {
  bibNumber: string;
  fullName: string;
  // A late/on-site entry can be created before the runner details are known.
  // Public and timing views deliberately identify it by bib only.
  isFreeSlot?: boolean;
  distance: string;
  // `rank` stays for backwards compatibility with already-published result
  // documents. It is the official overall rank for this race division.
  rank: number;
  overallRank?: number;
  gender?: Gender;
  genderRank?: number;
  categoryRank?: number;
  categoryLabel?: string;
  specialAgeAwards?: string[];
  podiumIneligible?: boolean;
  podiumIneligibleReason?: string;
  timingMethod?: 'chip' | 'gun' | 'transition' | 'virtual';
  sequenceStartTime?: string;
  // Both elapsed views are published for transparent certificates. `finishTime`
  // remains the official result (including any time penalty).
  chipTime?: string;
  gunTime?: string;
  rawFinishTime?: string;
  finishTime: string;
  penaltySeconds?: number;
  penaltyLabel?: string;
  missingGearNote?: string;
  splits?: PublicLeaderboardSplit[];
  finishReviewRequired?: boolean;
  disqualified?: boolean;
  dqReason?: string;
  missingStartScan?: boolean;
  missingIntermediateLabels?: string[];
}

// Safe, non-financial, non-PII aggregate race analytics published with
// liveResults so public visitors see full performance, demographic, and
// operational readiness metrics without reading private roster or payment data.
export interface PublicRaceStats {
  headcount: number;
  dnsCount: number;
  dnfCount: number;
  dqCount: number;
  fastestSeconds?: number;
  medianSeconds?: number;
  p90Seconds?: number;
  slowestSeconds?: number;
  peakBucketLabel?: string;
  peakBucketCount?: number;
  finishBuckets: Array<{ label: string; count: number; startMin: number }>;
  registrationVelocity: {
    recent7dCount: number;
    series: number[];
    labels: string[];
  };
  timingMix: {
    chip: number;
    gun: number;
    transition: number;
    rfidReads: number;
    manualReads: number;
    rfidSharePct: number;
    unmatchedScans: number;
    reviewFlagged: number;
    missingStart: number;
    missingIntermediate: number;
  };
  genderSplit: Array<{
    id: 'male' | 'female';
    label: string;
    registered: number;
    finished: number;
    pct: number;
    fastestSeconds?: number;
    medianSeconds?: number;
    avgPaceSecPerKm?: number;
  }>;
  genderByDistance: Array<{
    distanceLabel: string;
    maleCount: number;
    femaleCount: number;
    total: number;
  }>;
  ageSummary: {
    medianAge: number | null;
    meanAge: number | null;
    minAge: number | null;
    maxAge: number | null;
    youthUnder18: number;
    masters50Plus: number;
    knownAgeCount: number;
    undisclosedCount: number;
  };
  usingCustomAgeCuts: boolean;
  ageCuts: Array<{
    id: string;
    label: string;
    gender: 'all' | 'male' | 'female';
    count: number;
    pct: number;
    fastestSeconds?: number;
    medianSeconds?: number;
  }>;
  entryFormats: Array<{
    category: string;
    label: string;
    entriesCount: number;
    headcount: number;
    sharePct: number;
  }>;
  shirtInventory: Array<{
    size: string;
    orderedCount: number;
    claimedCount: number;
    unclaimedCount: number;
    claimRatePct: number;
  }>;
  checkpoints: Array<{
    id: string;
    label: string;
    type: CheckpointType;
    scanCount: number;
    uniqueBibs: number;
    pctOfRegistered: number;
    cutoffMinutes?: number;
  }>;
  readiness: {
    bibsAssigned: number;
    bibsAssignedPct: number;
    chipsAssigned: number;
    chipsAssignedPct: number;
    kitsClaimed: number;
    kitsClaimedPct: number;
    emergencyContactPct: number;
    shirtSizePct: number;
    under13Count: number;
    under13ConsentCount: number;
    marketingOptInPct: number;
    freeSlotCount: number;
    relayLinksCount: number;
    brokenRelayLinksCount: number;
    unmappedDistanceCount: number;
    waveStartsConfigured: number;
    waveStartsTotal: number;
  };
  byDistance: Array<{
    label: string;
    km: number;
    registered: number;
    started: number;
    finished: number;
    dns: number;
    dnf: number;
    dq: number;
    finishRatePct: number;
    fastestSeconds?: number;
    medianSeconds?: number;
    p90Seconds?: number;
    slowestSeconds?: number;
    avgPaceSecPerKm?: number;
    chipTimed: number;
    gunTimed: number;
    transitionTimed: number;
    bibsAssigned: number;
    taggedOrClaimed: number;
  }>;
}

export interface PublicDnfEntry {
  bibNumber: string;
  fullName: string;
  isFreeSlot?: boolean;
  distance: string;
  entryCategory?: RaceEntryCategory;
  status: 'dnf' | 'disqualified' | 'dns';
  reason: string;
  lastCheckpointLabel?: string;
  lastCheckpointTime?: string;
  checkpointsCompleted?: number;
  totalCheckpoints?: number;
  startedAt?: string;
  rawFinishTime?: string;
  finishTime?: string;
  penaltySeconds?: number;
  penaltyLabel?: string;
  missingGearNote?: string;
}

// Deliberately contains only publishable result data. Raw chip reads remain
// private to operators and each individual runner under Firestore rules.
export interface PublicLiveResults {
  raceId: string;
  raceName: string;
  updatedAt: string;
  status: 'upcoming' | 'live' | 'completed';
  totalRegistered: number;
  totalStarted: number;
  totalFinished: number;
  leaders: PublicLeaderboardEntry[];
  // Every completed finisher, ordered by distance and official rank. This is
  // the public result feed; checkpoint scans remain private.
  officialResults: PublicLeaderboardEntry[];
  officialResultsTruncated?: boolean;
  // Published non-finishers (DNF or disqualified) on completed events so
  // participants can download an official DNF Certificate with stamp.
  dnfResults?: PublicDnfEntry[];
  // Optional non-financial, non-PII aggregate telemetry snapshot.
  publicStats?: PublicRaceStats;
}

export interface RunnerProfile {
  uid: string;
  raceId: string;
  fullName: string;
  firstName?: string;
  middleInitial?: string;
  lastName?: string;
  bibNumber: string;
  // Temporary print-job values used by Race Bib Studio custom text layers.
  raceBibCustomValues?: Record<string, string>;
  chipId?: string; // RFID tag UID, once real hardware is assigned
  // Set by the race-kit desk only after the runner has physically received
  // their kit (bib/shirt/timing chip as applicable).
  kitClaimedAt?: string;
  // Legacy/boolean flag used by check-in summaries alongside kitClaimedAt.
  kitClaimed?: boolean;
  // Race-specific apparel choice. A runner can choose a different shirt size
  // for each event without changing their general account preference.
  shirtSize?: string;
  distance: string;
  entryCategory?: RaceEntryCategory;
  // An organizer links separate bibs for consecutive entries. This entry's
  // clock starts at the previous bib's validated finish, not its wave start.
  startsAfterBib?: string;
  teamName?: string;
  teamMembers?: string[];
  gender: Gender;
  age: number;
  // Group roster sheets may intentionally omit individual ages. Firestore
  // still stores a schema-safe numeric fallback, while this flag ensures it
  // is never presented as a real age or used for a division.
  ageNotProvided?: boolean;
  ageCategoryOverrideId?: string;
  // Verifiable parental/guardian consent metadata when participant age is under 13.
  parentalConsentConfirmed?: boolean;
  parentalGuardianName?: string;
  parentalGuardianRelationship?: string;
  termsAcceptedAt?: string;
  marketingOptIn?: boolean;
  // A pre-created, anonymous race-day place. It uses a normal unique bib but
  // must never be placed in a gender/age category.
  isFreeSlot?: boolean;
  // Seeded test participant created automatically for Test Race simulation.
  isTestRunner?: boolean;
  // Stored on the race registration (not the public leaderboard) so the race
  // organizer has the correct emergency contact for this specific event.
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  // Optional runner medical note (allergies, asthma inhaler, etc.) visible only to race staff.
  medicalNotes?: string;
  // Written only by the trusted payment webhook after PayMongo confirms a
  // successful charge. Browser code must never mark its own registration paid.
  paymentStatus?: 'pending' | 'paid';
  paymentId?: string;
  paymentMethod?: string;
  paymentAmount?: number;
  amountCentavos?: number;
  couponCode?: string;
  originalAmount?: number;
  originalAmountCentavos?: number;
  discountAmount?: number;
  discountCentavos?: number;
  // Required for a manual GCash/bank/cash-transfer reservation. The organizer
  // checks this against the actual payment dashboard before confirming paid.
  paymentReference?: string;
  paymentPaidAt?: string;
  createdAt: string;
}

export type ChipReadSource = 'manual' | 'rfid-bridge' | 'gps-checkpoint';

export interface ChipRead {
  bridgeEventId?: string;
  antenna?: number;
  readerSequence?: number;
  monotonicTicks?: string;
  monotonicFrequency?: string;
  clockSource?: string;
  gpsAccuracyM?: number;
  gpsDistanceM?: number;
  snappedChainageM?: number;

  id: string;
  raceId: string;
  bibNumber: string;
  chipId?: string;
  checkpointId: string;
  timestamp: string; // RFC3339, when the runner crossed
  source: ChipReadSource;
  recordedBy: string; // uid, or 'system' for a hardware bridge
  createdAt: string;
}

export interface RunnerSplit {
  checkpointId: string;
  timestamp: string;
  source?: ChipReadSource;
}

/**
 * Live runner position and latest checkpoint envelope designed for the future
 * Public Live Race Hub live-runner-names map without requiring schema migrations.
 */
export type LiveTrackingTransport =
  | 'cloud'
  | 'lan-relay'
  | 'dtn-backfill'
  | 'peer-mesh-relay'
  | 'rfid-checkpoint';

export interface LiveRunnerPresence {
  id: string;
  raceId: string;
  bibNumber: string;
  displayName: string;
  distance: string;
  lat: number;
  lon: number;
  chainageM?: number | null;
  headingDeg?: number | null;
  lastCheckpointId?: string;
  lastCheckpointLabel?: string;
  lastCheckpointCrossedAt?: string;
  source: ChipReadSource;
  transport?: LiveTrackingTransport;
  relayHopCount?: number;
  relayedByUid?: string;
  originSource?: 'phone-gps' | 'watch-gps';
  updatedAt: string;
  fixAt?: string;
  onCourse?: boolean | null;
  publicationId?: string;
  accuracyM?: number;
  trail?: Array<{ lat: number; lon: number; fixAt?: string }>;
  shareLive?: boolean;
  finished?: boolean;
  passedCheckpointIds?: string[];
}

export type RunnerCourseStatus = 'finished' | 'disqualified' | 'on-course' | 'in-corral' | 'pending';

export type SequenceFlag = 'missing_checkin' | 'missing_start' | 'out_of_order' | 'late_without_start';

export interface RunnerResult {
  bibNumber: string;
  runnerProfile?: RunnerProfile;
  splits: RunnerSplit[];
  finishReviewRequired?: boolean;
  disqualified?: boolean;
  dqReason?: string;
  missingStartScan?: boolean;
  sequenceStatus?: 'valid' | 'flagged';
  sequenceFlags?: SequenceFlag[];
  lateWithoutStartScan?: boolean;
  ignoredPreGunStartReads?: number;
  corralVerified?: boolean;
  startStatus?: 'scanned' | 'corral-fallback' | 'course-fallback' | 'pending';
  courseStatus?: RunnerCourseStatus;
  missingIntermediateLabels?: string[];
  finishTime?: string; // formatted HH:MM:SSfffff elapsed official time (includes any active penalty)
  finishSeconds?: number;
  finishTicks?: bigint;
  rawFinishTime?: string; // untouched pre-penalty elapsed time for auditability
  rawFinishSeconds?: number;
  rawFinishTicks?: bigint;
  penaltySeconds?: number;
  penaltyLabel?: string;
  missingGearNote?: string;
  penaltyCheckpointId?: string;
  cutoffMinutes?: number;
  cutoffExceeded?: boolean;
  cutoffExceededByPenalty?: boolean;
  implausibleFinishFlag?: boolean;
  ignoredPreStartFinishReads?: number;
  // Preserve the actual crossing order when results have the same displayed
  // elapsed second. This is used only as a deterministic ranking tie-break.
  finishReadAt?: string;
  finishReadRecordedAt?: string;
  // Kept independently so a certificate can show both elapsed measurements.
  // Chip time exists only if the runner has a valid individual Start read.
  chipTime?: string;
  chipSeconds?: number;
  gunTime?: string;
  gunSeconds?: number;
  // `rank` remains the legacy/display alias for overallRank. Overall rank is
  // within the same distance and Solo/Duo/Trio division; category rank is
  // within the organizer-configured gender/age bracket of that division.
  rank?: number;
  overallRank?: number;
  genderRank?: number;
  categoryRank?: number;
  categoryLabel?: string;
  specialAgeAwards?: string[];
  podiumIneligible?: boolean;
  podiumIneligibleReason?: string;
  // Roll Call gun time is the official basis for a normal wave. A transition
  // entry starts at the prior entry's validated finish; chip is legacy fallback.
  timingMethod?: 'chip' | 'gun' | 'transition' | 'virtual';
  sequenceStartTime?: string;
}

// ========== RUNNER HIGHLIGHTS MARQUEE (THE PODIUM PULSE SYSTEM) ==========

export type HighlightEntryMode = 'solo' | 'duo' | 'group';

export type HighlightGroupPhotoLayout = 'collage' | 'single';

export interface HighlightGroupMember {
  name: string;
  bibNumber?: string;
  photoUrl?: string;
  uid?: string;
}

export type HighlightPlacement =
  | '1st'
  | '2nd'
  | '3rd'
  | 'Top 10'
  | 'Finisher'
  | 'Record Holder';

export type HighlightBorderPreset =
  | 'liquid-gold'
  | 'cyber-hud'
  | 'sonic-wave'
  | 'holo-foil'
  | 'carbon-minimal'
  | 'neon-circuit'
  | 'obsidian-chrome'
  | 'crimson-inferno'
  | 'aurora-borealis'
  | 'vintage-prestige'
  | 'titanium-blade'
  | 'emerald-matrix';

export type HighlightCornerGeometry =
  | 'rounded'
  | 'sharp'
  | 'tactical'
  | 'hex-crest'
  | 'ticket-notch';

export type HighlightSurfaceFinish =
  | 'matte'
  | 'glossy'
  | 'topo'
  | 'carbon-weave'
  | 'halftone';

export type HighlightCardEffect =
  | 'sheen-sweep'
  | 'prism-glint'
  | 'ember-rise'
  | 'radar-scan'
  | 'pulse-aura'
  | 'none';

export type HighlightHeaderStyle =
  | 'crown-bezel'
  | 'floating-notch'
  | 'bottom-dock';

export type HighlightCardLayoutMode = 'card' | 'pill';

export type HighlightHoverBehavior = 'stop' | 'slow' | 'keep';

export type HighlightFlowDirection = 'left' | 'right';

export interface HighlightParticipatedEvent {
  raceId?: string;
  raceName: string;
  raceDate: string;
  distance: string;
  placement: HighlightPlacement | string;
  chipTime?: string;
  pace?: string;
  bibNumber?: string;
  rank?: number;
}

export interface RunnerHighlight {
  id: string;
  mode: HighlightEntryMode;
  runnerName: string;
  bibNumber: string;
  partnerName?: string;
  partnerBibNumber?: string;
  photoUrl: string;
  partnerPhotoUrl?: string;
  teamName?: string;
  groupPhotoLayout?: HighlightGroupPhotoLayout;
  groupMembers?: HighlightGroupMember[];
  placement: HighlightPlacement | string;
  distance: string;
  chipTime: string;
  gunTime?: string;
  pace: string;
  splitPace?: string;
  soloSplitTime?: string;
  partnerSplitTime?: string;
  combinedAvgPace?: string;
  raceId?: string;
  raceName: string;
  raceCode?: string;
  raceDate: string;
  runClub?: string;
  borderPreset: HighlightBorderPreset;
  cornerGeometry: HighlightCornerGeometry;
  accentColor: string;
  secondaryAccentColor?: string;
  glowIntensity: number;
  surfaceFinish: HighlightSurfaceFinish;
  cardEffect?: HighlightCardEffect;
  headerStyle?: HighlightHeaderStyle;
  borderWidthPx?: number;
  scrimStrength?: number;
  badgeStamp?: string;
  achievements?: string[];
  participatedEvents?: HighlightParticipatedEvent[];
  pinned?: boolean;
  expiresAt?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HighlightsMarqueeConfig {
  speedPxPerSec: number;
  hoverBehavior: HighlightHoverBehavior;
  direction: HighlightFlowDirection;
  layoutMode: HighlightCardLayoutMode;
  cardGapPx: number;
  edgeFadePx: number;
  pinPodiumFirst: boolean;
  filterRaceId: string;
  hideExpired: boolean;
  updatedAt?: string;
  updatedBy?: string;
}
