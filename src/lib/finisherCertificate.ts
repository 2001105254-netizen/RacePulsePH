import type { jsPDF as JsPDFInstance } from 'jspdf';
import { Gender, Race, RaceEntryCategory, RunnerProfile, RunnerResult } from '../types';
import { computeRunnerPace } from './liveRankings';
import {
  MANDATORY_GEAR_PENALTY_LABEL,
  buildResultVerificationUrl,
  formatCertificateClockDuration,
  formatPenaltyDuration,
  formatPenaltyNoticeLabel,
  sanitizeMissingGearNote,
} from './penalties';
import { formatClockTime, formatRaceTime, parseRaceDurationSeconds } from './preciseTime';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerDivisionLabel, runnerEntryCategory } from './raceEntry';
import { checkpointAppliesToDistance, checkpointType, getWaveStartTime } from './timing';

export type CertificateStatus = 'finisher' | 'dnf' | 'dns' | 'disqualified' | 'pending';

export interface CertificateEvaluation {
  eligible: boolean;
  isDnf: boolean;
  isDns: boolean;
  status: CertificateStatus;
  reason?: string;
  lastCheckpointLabel?: string;
  lastCheckpointTime?: string;
  checkpointsCompleted: number;
  totalCheckpoints: number;
  startedAt?: string;
}

export interface CertificateOptions {
  forceDnf?: boolean;
  dnfReason?: string;
  lastCheckpointLabel?: string;
  lastCheckpointTime?: string;
  checkpointsCompleted?: number;
  totalCheckpoints?: number;
  logoDataUrl?: string | null;
  verificationOrigin?: string;
}

export type CertificateRunner = Pick<RunnerProfile, 'fullName' | 'bibNumber' | 'distance'> & {
  isFreeSlot?: boolean;
  entryCategory?: RaceEntryCategory;
  gender?: Gender;
};

export interface FinisherCertificateViewModel {
  hasPenalty: boolean;
  penaltySeconds: number;
  penaltyLabel?: string;
  missingGearNote?: string;
  primaryStatLabel: string;
  primaryStatValue: string;
  timeBreakdownSubLine: string;
  secondaryChipTimeLine: string | null;
  penaltyNoticeBadge: string | null;
  averagePace: string;
  movingPace?: string;
  overallRankLabel: string;
  genderRankLabel: string;
  ageRankLabel: string;
  ageCategoryLabel: string;
  verificationUrl: string;
}

const CERTIFICATE_LOGO_PATH = '/assets/racepulse-mark-192.png';

let cachedLogoDataUrl: string | null | undefined;

function sanitizeAsciiLabel(value: string): string {
  return value.replaceAll('\u2014', '--').trim();
}

function safeFilename(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'certificate';
}

function parseIsoTimestampMs(value?: string): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatCertificateDate(value?: string): string {
  if (!value) return 'Official Event';
  const pureDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (pureDate) {
    const year = Number(pureDate[1]);
    const month = Number(pureDate[2]) - 1;
    const day = Number(pureDate[3]);
    const utcDate = new Date(Date.UTC(year, month, day));
    if (Number.isFinite(utcDate.getTime())) {
      return new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(utcDate);
    }
  }
  const ms = parseIsoTimestampMs(value);
  if (ms !== undefined) {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(ms));
  }
  return sanitizeAsciiLabel(value);
}

function formatSafeClockTime(value?: string | null): string {
  if (!value) return '--';
  const formatted = formatClockTime(value);
  return sanitizeAsciiLabel(formatted) || '--';
}

export function hasAnyRaceDayScan(
  race: Pick<Race, 'checkpoints'>,
  result: RunnerResult | null | undefined,
): boolean {
  if (!result) return false;
  if (result.finishTime) return true;
  if (result.corralVerified) return true;
  if (
    result.startStatus === 'scanned' ||
    result.startStatus === 'course-fallback' ||
    result.startStatus === 'corral-fallback'
  ) {
    return true;
  }
  const orderedCheckpoints = [...(race.checkpoints || [])].sort((a, b) => a.order - b.order);
  const finishCheckpointIds = new Set(
    orderedCheckpoints
      .filter((cp, index) => checkpointType(cp, index, orderedCheckpoints.length) === 'finish')
      .map((cp) => cp.id),
  );
  const validSplits = (result.splits ?? []).filter((split) => !finishCheckpointIds.has(split.checkpointId));
  return validSplits.length > 0;
}

function resolveCertificateDistanceKm(
  race: Pick<Race, 'distances'>,
  rawDistance?: string,
): number | undefined {
  if (!rawDistance) return undefined;
  const cleanedBase = rawDistance
    .replace(/\s+(solo|duo|trio|group)(\s+free slots?)?$/i, '')
    .trim()
    .toLowerCase();
  const configured = race.distances?.find(
    (item) =>
      item.label.trim().toLowerCase() === cleanedBase
      || item.label.trim().toLowerCase() === rawDistance.trim().toLowerCase(),
  );
  if (configured && Number.isFinite(configured.km) && configured.km > 0) {
    return configured.km;
  }
  const match = /(\d+(?:\.\d+)?)\s*(?:k|km)\b/i.exec(rawDistance.trim());
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function inferCertificateGender(
  runner: CertificateRunner,
  result: RunnerResult | null | undefined,
): Gender | undefined {
  if (runner.gender === 'male' || runner.gender === 'female') return runner.gender;
  const profileGender = result?.runnerProfile?.gender;
  if (profileGender === 'male' || profileGender === 'female') return profileGender;
  const label = result?.categoryLabel?.trim().toLowerCase() || '';
  if (label.startsWith('female') || /\bfemale\b/.test(label)) return 'female';
  if (label.startsWith('male') || /\bmale\b/.test(label)) return 'male';
  return undefined;
}

export function buildFinisherCertificateViewModel(
  race: Pick<Race, 'id' | 'distances'>,
  runner: CertificateRunner,
  result: RunnerResult | null | undefined,
  options?: Pick<CertificateOptions, 'verificationOrigin'>,
): FinisherCertificateViewModel {
  const penaltySeconds =
    result?.penaltySeconds && Number.isFinite(result.penaltySeconds) && result.penaltySeconds > 0
      ? Math.round(result.penaltySeconds)
      : 0;
  const hasPenalty = penaltySeconds > 0;
  const penaltyLabel = hasPenalty
    ? sanitizeAsciiLabel(result?.penaltyLabel || MANDATORY_GEAR_PENALTY_LABEL)
    : undefined;
  const missingGearNote = hasPenalty ? sanitizeMissingGearNote(result?.missingGearNote) : undefined;

  const primaryStatLabel = result?.finishReviewRequired ? 'PROVISIONAL TIME' : 'OFFICIAL TIME';
  const primaryStatValue = formatCertificateClockDuration(result?.finishTime);

  const rawTimeSource = result?.rawFinishTime || result?.gunTime || result?.finishTime;
  const rawTimeDisplay = formatCertificateClockDuration(rawTimeSource);
  const chipTimeDisplay = result?.chipTime ? formatCertificateClockDuration(result.chipTime) : undefined;
  const gunTimeDisplay = result?.gunTime ? formatCertificateClockDuration(result.gunTime) : undefined;

  const timeBreakdownSubLine = hasPenalty
    ? `Raw Time: ${rawTimeDisplay}  \u2022  Penalty: ${formatPenaltyDuration(penaltySeconds)}`
    : chipTimeDisplay
      ? `Chip Time: ${chipTimeDisplay}`
      : gunTimeDisplay
        ? `Gun Time: ${gunTimeDisplay}`
        : 'Verified RacePulse Timing';

  const secondaryChipTimeLine = hasPenalty && chipTimeDisplay ? `Chip Time: ${chipTimeDisplay}` : null;
  const penaltyNoticeBadge = hasPenalty ? formatPenaltyNoticeLabel(penaltySeconds, penaltyLabel) : null;

  const distanceKm = resolveCertificateDistanceKm(race, runner.distance);
  const officialSeconds =
    typeof result?.finishSeconds === 'number' && Number.isFinite(result.finishSeconds) && result.finishSeconds > 0
      ? result.finishSeconds
      : parseRaceDurationSeconds(result?.finishTime) ?? undefined;
  const rawSeconds =
    typeof result?.rawFinishSeconds === 'number' && Number.isFinite(result.rawFinishSeconds) && result.rawFinishSeconds > 0
      ? result.rawFinishSeconds
      : parseRaceDurationSeconds(rawTimeSource) ?? undefined;

  const averagePace = computeRunnerPace(officialSeconds, distanceKm) || '--';
  const movingPace = hasPenalty ? (computeRunnerPace(rawSeconds, distanceKm) || undefined) : undefined;

  const isPodiumIneligible = Boolean(result?.podiumIneligible);
  const overallRankNum = isPodiumIneligible ? undefined : (result?.overallRank ?? result?.rank);
  const overallRankLabel =
    !isPodiumIneligible && typeof overallRankNum === 'number' && Number.isFinite(overallRankNum) && overallRankNum > 0
      ? `#${overallRankNum}`
      : isPodiumIneligible
        ? 'Unranked'
        : '--';

  const gender = inferCertificateGender(runner, result);
  const genderRankLabel =
    !isPodiumIneligible && typeof result?.genderRank === 'number' && Number.isFinite(result.genderRank)
      ? `${gender === 'female' ? 'F ' : gender === 'male' ? 'M ' : ''}#${result.genderRank}`
      : '--';

  const ageRankLabel =
    !isPodiumIneligible && typeof result?.categoryRank === 'number' && Number.isFinite(result.categoryRank)
      ? `#${result.categoryRank}`
      : '--';
  const ageCategoryLabel = isPodiumIneligible
    ? sanitizeAsciiLabel(result?.podiumIneligibleReason || 'Not eligible for podium')
    : result?.categoryLabel
      ? sanitizeAsciiLabel(result.categoryLabel)
      : 'Open';

  const verificationUrl = buildResultVerificationUrl(race.id, runner.bibNumber, options?.verificationOrigin);

  return {
    hasPenalty,
    penaltySeconds,
    penaltyLabel,
    missingGearNote,
    primaryStatLabel,
    primaryStatValue,
    timeBreakdownSubLine,
    secondaryChipTimeLine,
    penaltyNoticeBadge,
    averagePace,
    movingPace,
    overallRankLabel,
    genderRankLabel,
    ageRankLabel,
    ageCategoryLabel,
    verificationUrl,
  };
}

async function drawVectorQrCode(
  pdf: JsPDFInstance,
  value: string,
  x: number,
  y: number,
  sizeMm: number,
): Promise<boolean> {
  try {
    const [{ default: React }, { renderToStaticMarkup }, { QRCodeSVG }] = await Promise.all([
      import('react'),
      import('react-dom/server'),
      import('qrcode.react'),
    ]);
    const svgMarkup = renderToStaticMarkup(
      React.createElement(QRCodeSVG, {
        value,
        size: 128,
        level: 'M',
        marginSize: 2,
        bgColor: '#FFFFFF',
        fgColor: '#111827',
      }),
    );
    const viewBoxMatch = /viewBox="0 0 (\d+) (\d+)"/.exec(svgMarkup);
    const numCells = viewBoxMatch ? Number(viewBoxMatch[1]) : 0;
    if (!Number.isFinite(numCells) || numCells <= 0) return false;

    const pathMatches = [...svgMarkup.matchAll(/<path[^>]*\bd="([^"]+)"/g)];
    const fgPath = pathMatches[1]?.[1] || pathMatches[0]?.[1];
    if (!fgPath) return false;

    const cellMm = sizeMm / numCells;
    pdf.setFillColor(255, 255, 255);
    pdf.rect(x, y, sizeMm, sizeMm, 'F');
    pdf.setFillColor(17, 24, 39);

    const runPattern = /M(\d+)[,\s]+(\d+)\s*h(\d+)v1H\1z/g;
    let drawnRuns = 0;
    let match: RegExpExecArray | null;
    while ((match = runPattern.exec(fgPath)) !== null) {
      const col = Number(match[1]);
      const row = Number(match[2]);
      const span = Number(match[3]);
      if (span <= 0) continue;
      // Add a tiny sub-millimeter bleed (0.015mm) so PDF viewers never show hairline seams between adjacent runs.
      pdf.rect(x + col * cellMm, y + row * cellMm, span * cellMm + 0.015, cellMm + 0.015, 'F');
      drawnRuns += 1;
    }
    return drawnRuns > 0;
  } catch {
    return false;
  }
}

export function evaluateCertificateEligibility(
  race: Pick<Race, 'checkpoints' | 'completedAt' | 'gunStartTime' | 'waveStartTimes' | 'finishReviewWindowMs'>,
  runner: Pick<CertificateRunner, 'bibNumber' | 'distance' | 'entryCategory'> | undefined,
  result: RunnerResult | null | undefined,
  options?: CertificateOptions,
): CertificateEvaluation {
  const orderedCheckpoints = [...(race.checkpoints || [])].filter((cp) => checkpointAppliesToDistance(cp, runner?.distance || result?.runnerProfile?.distance || '')).sort((a, b) => a.order - b.order);
  const totalCheckpoints = options?.totalCheckpoints ?? orderedCheckpoints.length;
  const rawSplits = result?.splits ?? [];
  const finishCheckpointIds = new Set(
    orderedCheckpoints
      .filter((cp, index) => checkpointType(cp, index, orderedCheckpoints.length) === 'finish')
      .map((cp) => cp.id),
  );
  // Ignore unvalidated finish scans on runners without a valid finishTime so
  // DNF records never report "Last: Finish" or inflate completed checkpoints.
  const splits = result?.finishTime
    ? rawSplits
    : rawSplits.filter((split) => !finishCheckpointIds.has(split.checkpointId));
  const splitByCheckpointId = new Map(splits.map((split) => [split.checkpointId, split]));

  let matchedLastCpLabel: string | undefined;
  let matchedLastCpTime: string | undefined;
  for (let i = orderedCheckpoints.length - 1; i >= 0; i -= 1) {
    const cp = orderedCheckpoints[i];
    const split = splitByCheckpointId.get(cp.id);
    if (split) {
      matchedLastCpLabel = cp.label;
      matchedLastCpTime = split.timestamp;
      break;
    }
  }
  if (!matchedLastCpTime && splits.length > 0) {
    const fallbackSplit = splits[splits.length - 1];
    matchedLastCpTime = fallbackSplit.timestamp;
    matchedLastCpLabel =
      orderedCheckpoints.find((cp) => cp.id === fallbackSplit.checkpointId)?.label ?? fallbackSplit.checkpointId;
  }

  const lastCheckpointLabel = options?.lastCheckpointLabel ?? matchedLastCpLabel;
  const lastCheckpointTime = options?.lastCheckpointTime ?? matchedLastCpTime;
  const checkpointsCompleted = options?.checkpointsCompleted ?? splits.length;

  const entryCategory = runner ? runnerEntryCategory(runner) : 'solo';
  const waveStartTime = runner
    ? getWaveStartTime(race, runner.distance, entryCategory)
    : (race.gunStartTime || undefined);
  const startCheckpoint = orderedCheckpoints.find(
    (cp, index) => checkpointType(cp, index, orderedCheckpoints.length) === 'start',
  );
  const startSplitTime = startCheckpoint ? splitByCheckpointId.get(startCheckpoint.id)?.timestamp : undefined;
  const startedAt = startSplitTime || result?.sequenceStartTime || waveStartTime;

  const baseFields = {
    lastCheckpointLabel,
    lastCheckpointTime,
    checkpointsCompleted,
    totalCheckpoints,
    startedAt,
  };

  if (result?.disqualified) {
    return {
      eligible: true,
      isDnf: true,
      isDns: false,
      status: 'disqualified',
      reason: sanitizeAsciiLabel(result.dqReason || options?.dnfReason || 'Disqualified by race official'),
      ...baseFields,
    };
  }

  if (result?.cutoffExceeded) {
    const cutoffText = result.cutoffMinutes ? `${result.cutoffMinutes}m ` : '';
    const defaultCutoffReason = result.cutoffExceededByPenalty
      ? `Exceeded ${cutoffText}category cut-off after +30:00 mandatory gear penalty`
      : `Exceeded ${cutoffText}category cut-off`;
    return {
      eligible: true,
      isDnf: true,
      isDns: false,
      status: 'dnf',
      reason: sanitizeAsciiLabel(options?.dnfReason || defaultCutoffReason),
      ...baseFields,
    };
  }

  if (result?.finishTime && !options?.forceDnf) {
    return {
      eligible: true,
      isDnf: false,
      isDns: false,
      status: 'finisher',
      ...baseFields,
    };
  }

  if (options?.forceDnf) {
    return {
      eligible: true,
      isDnf: true,
      isDns: false,
      status: 'dnf',
      reason: sanitizeAsciiLabel(options.dnfReason || 'Did Not Finish'),
      ...baseFields,
    };
  }

  const waveStartMs = parseIsoTimestampMs(waveStartTime);
  const hasStartedCourseOrCorral =
    splits.length > 0 ||
    Boolean(result?.corralVerified) ||
    result?.startStatus === 'scanned' ||
    result?.startStatus === 'course-fallback' ||
    result?.startStatus === 'corral-fallback';

  // Check intermediate checkpoint cutoffs against both recorded late splits
  // and elapsed time since the runner's wave gun start.
  if (waveStartMs !== undefined) {
    const nowMs = Date.now();
    for (let index = 0; index < orderedCheckpoints.length; index += 1) {
      const cp = orderedCheckpoints[index];
      const cpKind = checkpointType(cp, index, orderedCheckpoints.length);
      if (cpKind !== 'intermediate' || !cp.cutoffMinutes || cp.cutoffMinutes <= 0) continue;

      const cutoffDeadlineMs = waveStartMs + cp.cutoffMinutes * 60_000;
      const split = splitByCheckpointId.get(cp.id);
      const splitMs = parseIsoTimestampMs(split?.timestamp);
      if (splitMs !== undefined && splitMs > cutoffDeadlineMs) {
        return {
          eligible: true,
          isDnf: true,
          isDns: false,
          status: 'dnf',
          reason: `Missed ${cp.label} cutoff (${cp.cutoffMinutes}m)`,
          ...baseFields,
        };
      }

      if (!split && hasStartedCourseOrCorral && nowMs > cutoffDeadlineMs) {
        return {
          eligible: true,
          isDnf: true,
          isDns: false,
          status: 'dnf',
          reason: `Missed ${cp.label} cutoff (${cp.cutoffMinutes}m)`,
          ...baseFields,
        };
      }
    }
  }

  if (race.completedAt) {
    if (!hasStartedCourseOrCorral) {
      return {
        eligible: false,
        isDnf: false,
        isDns: true,
        status: 'dns',
        reason: 'No race-day scan recorded',
        ...baseFields,
      };
    }
    return {
      eligible: true,
      isDnf: true,
      isDns: false,
      status: 'dnf',
      reason: sanitizeAsciiLabel(options?.dnfReason || 'Did not reach finish line before race closure'),
      ...baseFields,
    };
  }

  return {
    eligible: false,
    isDnf: false,
    isDns: false,
    status: 'pending',
    ...baseFields,
  };
}

async function loadCertificateLogo(overrideDataUrl?: string | null): Promise<string | null> {
  if (overrideDataUrl !== undefined) return overrideDataUrl;
  if (cachedLogoDataUrl !== undefined) return cachedLogoDataUrl;
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    cachedLogoDataUrl = null;
    return null;
  }

  cachedLogoDataUrl = await new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 2500);
    img.onload = () => {
      clearTimeout(timer);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 192;
        canvas.height = img.naturalHeight || 192;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = CERTIFICATE_LOGO_PATH;
  });

  return cachedLogoDataUrl;
}

function rotateStampPoint(cx: number, cy: number, lx: number, ly: number, rad: number): [number, number] {
  return [
    cx + lx * Math.cos(rad) + ly * Math.sin(rad),
    cy - lx * Math.sin(rad) + ly * Math.cos(rad),
  ];
}

function drawRotatedBox(pdf: JsPDFInstance, cx: number, cy: number, width: number, height: number, rad: number): void {
  const hw = width / 2;
  const hh = height / 2;
  const p0 = rotateStampPoint(cx, cy, -hw, -hh, rad);
  const p1 = rotateStampPoint(cx, cy, hw, -hh, rad);
  const p2 = rotateStampPoint(cx, cy, hw, hh, rad);
  const p3 = rotateStampPoint(cx, cy, -hw, hh, rad);
  pdf.lines(
    [
      [p1[0] - p0[0], p1[1] - p0[1]],
      [p2[0] - p1[0], p2[1] - p1[1]],
      [p3[0] - p2[0], p3[1] - p2[1]],
    ],
    p0[0],
    p0[1],
    [1, 1],
    'S',
    true,
  );
}

function drawDnfStamp(pdf: JsPDFInstance, status: CertificateStatus): void {
  const cx = 245;
  const cy = 91;
  const angleDeg = 16;
  const rad = (angleDeg * Math.PI) / 180;
  const hasGState = typeof (pdf as unknown as { GState?: unknown }).GState === 'function';

  if (hasGState) {
    pdf.saveGraphicsState();
    const GStateCtor = (pdf as unknown as { GState: new (opts: { opacity: number }) => unknown }).GState;
    pdf.setGState(new GStateCtor({ opacity: 0.9 }));
  }

  pdf.setDrawColor(185, 28, 28);
  pdf.setTextColor(185, 28, 28);

  pdf.setLineWidth(1.3);
  drawRotatedBox(pdf, cx, cy, 50, 23, rad);

  pdf.setLineWidth(0.45);
  drawRotatedBox(pdf, cx, cy, 46, 19, rad);

  const mainPos = rotateStampPoint(cx, cy, 0, -1.6, rad);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(26);
  pdf.text('DNF', mainPos[0], mainPos[1], {
    angle: angleDeg,
    align: 'center',
    baseline: 'middle',
  });

  const subPos = rotateStampPoint(cx, cy, 0, 6.2, rad);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(6.8);
  pdf.text(status === 'disqualified' ? 'DISQUALIFIED - DNF' : 'DID NOT FINISH', subPos[0], subPos[1], {
    angle: angleDeg,
    align: 'center',
    baseline: 'middle',
  });

  if (hasGState) {
    pdf.restoreGraphicsState();
  }
}

function fitRunnerNameLines(pdf: JsPDFInstance, name: string, maxWidth: number): { lines: string[]; fontSize: number } {
  pdf.setFont('times', 'bold');
  const candidateSizes = [27, 23, 19, 16];
  for (const size of candidateSizes) {
    pdf.setFontSize(size);
    if (pdf.getTextWidth(name) <= maxWidth) {
      return { lines: [name], fontSize: size };
    }
  }
  const wrappedSize = 16;
  pdf.setFontSize(wrappedSize);
  const wrapped = pdf.splitTextToSize(name, maxWidth) as string[];
  return { lines: wrapped.slice(0, 2), fontSize: wrappedSize };
}

export async function createFinisherCertificate(
  race: Race,
  runner: CertificateRunner,
  result: RunnerResult | null | undefined,
  options?: CertificateOptions,
): Promise<JsPDFInstance | null> {
  const evaluation = evaluateCertificateEligibility(race, runner, result, options);
  if (!evaluation.eligible) return null;

  const [logo, { jsPDF }] = await Promise.all([
    loadCertificateLogo(options?.logoDataUrl),
    import('jspdf'),
  ]);

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const cx = 148.5;
  const formattedEventDate = formatCertificateDate(race.date);
  const bibText = sanitizeAsciiLabel(runner.bibNumber || 'N/A').toUpperCase();
  const unnamedFreeSlot = isUnnamedFreeSlot(runner);
  const displayName = sanitizeAsciiLabel(
    unnamedFreeSlot
      ? (evaluation.isDnf ? `Bib #${bibText} Participant` : `Bib #${bibText} Finisher`)
      : (runner.fullName || `Bib #${bibText}`),
  ).toUpperCase();
  const raceTitle = sanitizeAsciiLabel(race.name || 'RacePulse Official Event');
  const rawDistance = (runner.distance || '').replace(/\s+free\s+slots?$/i, '').trim();
  const hasEmbeddedDivision = /\b(solo|duo|trio|group)\b/i.test(rawDistance);
  const baseDistance =
    sanitizeAsciiLabel(rawDistance.replace(/\s+(solo|duo|trio|group)$/i, '')).toUpperCase() || 'OPEN';
  const divisionText = sanitizeAsciiLabel(
    hasEmbeddedDivision ? rawDistance : runnerDivisionLabel(runner),
  ).toUpperCase();
  const detectedEntryLabel = /\bduo\b/i.test(rawDistance)
    ? 'Duo Division'
    : /\btrio\b/i.test(rawDistance)
      ? 'Trio Division'
      : /\bgroup\b/i.test(rawDistance)
        ? 'Group Division'
        : `${entryCategoryLabels[runnerEntryCategory(runner)]} Division`;
  const entryLabel = unnamedFreeSlot ? 'Free Slot Entry' : detectedEntryLabel;

  // 1. Archival paper base and double border frame
  pdf.setFillColor(250, 248, 245);
  pdf.rect(0, 0, 297, 210, 'F');

  pdf.setDrawColor(30, 35, 42);
  pdf.setLineWidth(0.9);
  pdf.rect(8, 8, 281, 194);

  pdf.setDrawColor(184, 155, 106);
  pdf.setLineWidth(0.35);
  pdf.rect(11, 11, 275, 188);

  // Subtle crimson corner brackets
  pdf.setDrawColor(185, 28, 28);
  pdf.setLineWidth(0.8);
  const arm = 6;
  pdf.line(12.5, 12.5 + arm, 12.5, 12.5);
  pdf.line(12.5, 12.5, 12.5 + arm, 12.5);
  pdf.line(284.5 - arm, 12.5, 284.5, 12.5);
  pdf.line(284.5, 12.5, 284.5, 12.5 + arm);
  pdf.line(12.5, 197.5 - arm, 12.5, 197.5);
  pdf.line(12.5, 197.5, 12.5 + arm, 197.5);
  pdf.line(284.5 - arm, 197.5, 284.5, 197.5);
  pdf.line(284.5, 197.5, 284.5, 197.5 - arm);

  // 2. Dark charcoal header plate + RacePulse crimson underline
  pdf.setFillColor(24, 24, 27);
  pdf.rect(16, 15, 265, 30, 'F');
  pdf.setFillColor(185, 28, 28);
  pdf.rect(16, 45, 265, 1.3, 'F');

  pdf.setFillColor(17, 19, 23);
  pdf.setDrawColor(63, 63, 70);
  pdf.setLineWidth(0.35);
  pdf.rect(21, 19, 22, 22, 'FD');

  if (logo) {
    pdf.addImage(logo, 'PNG', 22.5, 20.5, 19, 19);
  } else {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(14);
    pdf.setTextColor(255, 255, 255);
    pdf.text('R', 28.2, 33.2, { align: 'center' });
    pdf.setTextColor(239, 68, 68);
    pdf.text('P', 35.8, 33.2, { align: 'center' });
  }

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.setTextColor(255, 255, 255);
  pdf.text('RACEPULSE PH', 48, 28.5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.8);
  pdf.setTextColor(212, 212, 216);
  pdf.text('OFFICIAL TIMING & RACE VERIFICATION', 48, 34.5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  pdf.setTextColor(212, 212, 216);
  pdf.text(formattedEventDate.toUpperCase(), 275, 27, { align: 'right' });

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(11);
  pdf.setTextColor(255, 255, 255);
  pdf.text(`BIB #${bibText}`, 275, 35.5, { align: 'right' });

  // 3. Certificate Title & Citation Header
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  if (evaluation.isDnf) {
    pdf.setTextColor(113, 113, 122);
    pdf.text('OFFICIAL PARTICIPATION RECORD', cx, 55, { align: 'center' });
  } else {
    pdf.setTextColor(185, 28, 28);
    pdf.text('OFFICIAL FINISHER RECORD', cx, 55, { align: 'center' });
  }

  pdf.setFont('times', 'bold');
  pdf.setFontSize(24.5);
  pdf.setTextColor(17, 24, 39);
  pdf.text('CERTIFICATE OF COMPLETION', cx, 65, { align: 'center' });

  pdf.setDrawColor(212, 212, 216);
  pdf.setLineWidth(0.35);
  pdf.line(cx - 56, 68.5, cx + 56, 68.5);
  pdf.setDrawColor(185, 28, 28);
  pdf.setLineWidth(0.9);
  pdf.line(cx - 14, 68.5, cx + 14, 68.5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.6);
  pdf.setTextColor(82, 82, 91);
  pdf.text(
    evaluation.isDnf ? 'THIS RECORDS THE OFFICIAL PARTICIPATION OF' : 'THIS CERTIFIES THAT',
    cx,
    75.5,
    { align: 'center' },
  );

  // 4. Runner Name Block
  const nameMaxWidth = evaluation.isDnf ? 136 : 228;
  const { lines: nameLines, fontSize: nameFontSize } = fitRunnerNameLines(pdf, displayName, nameMaxWidth);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(nameFontSize);
  pdf.setTextColor(15, 23, 42);

  let dividerY = 93.5;
  if (nameLines.length === 1) {
    pdf.text(nameLines[0], cx, 88.5, { align: 'center' });
    dividerY = 93.5;
  } else {
    pdf.text(nameLines[0], cx, 85, { align: 'center' });
    pdf.text(nameLines[1], cx, 92, { align: 'center' });
    dividerY = 96.5;
  }

  pdf.setDrawColor(212, 212, 216);
  pdf.setLineWidth(0.35);
  pdf.line(cx - 58, dividerY, cx + 58, dividerY);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.4);
  pdf.setTextColor(82, 82, 91);
  pdf.text(`${divisionText}  |  BIB #${bibText}`, cx, dividerY + 5, { align: 'center' });

  const citationText = evaluation.isDnf
    ? `participated in ${raceTitle} (did not complete full course)`
    : `successfully completed ${raceTitle}`;
  pdf.setFont('times', 'italic');
  pdf.setFontSize(10.8);
  pdf.setTextColor(39, 39, 42);
  const citationLines = (pdf.splitTextToSize(citationText, evaluation.isDnf ? 148 : 220) as string[]).slice(0, 2);
  citationLines.forEach((line, idx) => {
    pdf.text(line, cx, dividerY + 11 + idx * 4.8, { align: 'center' });
  });

  // 5. Zone 3: Timing & Rank Grid (Conditionally formatted for Standard vs Penalized Finisher or DNF)
  if (evaluation.isDnf) {
    const cardTop = 127;
    const cardHeight = 36;
    const cardWidth = 62.5;
    const cardGap = 5;

    const drawCardShell = (colIndex: number, accentCrimson = false) => {
      const x = 16 + colIndex * (cardWidth + cardGap);
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(212, 212, 216);
      pdf.setLineWidth(0.35);
      pdf.rect(x, cardTop, cardWidth, cardHeight, 'FD');

      if (accentCrimson) {
        pdf.setFillColor(185, 28, 28);
      } else {
        pdf.setFillColor(24, 24, 27);
      }
      pdf.rect(x, cardTop, cardWidth, 1.5, 'F');
      return { x, centerX: x + cardWidth / 2 };
    };

    // Card 1: Distance / Division
    {
      const { centerX } = drawCardShell(0, false);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.2);
      pdf.setTextColor(113, 113, 122);
      pdf.text('DISTANCE / DIVISION', centerX, cardTop + 8.5, { align: 'center' });

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(baseDistance.length > 10 ? 12 : 15);
      pdf.setTextColor(15, 23, 42);
      pdf.text(baseDistance, centerX, cardTop + 19.5, { align: 'center' });

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.8);
      pdf.setTextColor(82, 82, 91);
      pdf.text(entryLabel, centerX, cardTop + 29, { align: 'center' });
    }

    // Card 2: Finish Status (DNF / DQ)
    {
      const { centerX } = drawCardShell(1, true);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.2);
      pdf.setTextColor(113, 113, 122);
      pdf.text('FINISH STATUS', centerX, cardTop + 8.5, { align: 'center' });

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(16);
      pdf.setTextColor(185, 28, 28);
      pdf.text(evaluation.status === 'disqualified' ? 'DQ' : 'DNF', centerX, cardTop + 19.5, { align: 'center' });

      const reasonLines = (pdf.splitTextToSize(evaluation.reason || 'Did Not Finish', cardWidth - 8) as string[]).slice(0, 2);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.2);
      pdf.setTextColor(82, 82, 91);
      reasonLines.forEach((line, idx) => {
        pdf.text(line, centerX, cardTop + 26.8 + idx * 3.8, { align: 'center' });
      });
    }

    // Card 3: Course Progress
    {
      const { centerX } = drawCardShell(2, false);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.2);
      pdf.setTextColor(113, 113, 122);
      pdf.text('COURSE PROGRESS', centerX, cardTop + 8.5, { align: 'center' });

      const progressText =
        evaluation.totalCheckpoints > 0
          ? `${evaluation.checkpointsCompleted}/${evaluation.totalCheckpoints} CPs`
          : `${evaluation.checkpointsCompleted} Splits`;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(14);
      pdf.setTextColor(15, 23, 42);
      pdf.text(progressText, centerX, cardTop + 19.5, { align: 'center' });

      const lastLabel = evaluation.lastCheckpointLabel
        ? `Last: ${sanitizeAsciiLabel(evaluation.lastCheckpointLabel)}`
        : 'No timing split recorded';
      const lastLines = (pdf.splitTextToSize(lastLabel, cardWidth - 8) as string[]).slice(0, 2);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.2);
      pdf.setTextColor(82, 82, 91);
      lastLines.forEach((line, idx) => {
        pdf.text(line, centerX, cardTop + 26.8 + idx * 3.8, { align: 'center' });
      });
    }

    // Card 4: Event Date
    {
      const { centerX } = drawCardShell(3, false);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.2);
      pdf.setTextColor(113, 113, 122);
      pdf.text('EVENT DATE', centerX, cardTop + 8.5, { align: 'center' });

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(formattedEventDate.length > 13 ? 11.5 : 13.5);
      pdf.setTextColor(15, 23, 42);
      pdf.text(formattedEventDate, centerX, cardTop + 19.5, { align: 'center' });

      const card4Sub = evaluation.lastCheckpointTime
        ? `Last scan ${formatSafeClockTime(evaluation.lastCheckpointTime)}`
        : 'Non-Finisher Record';
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.4);
      pdf.setTextColor(82, 82, 91);
      pdf.text(card4Sub, centerX, cardTop + 29, { align: 'center' });
    }
  } else {
    const vm = buildFinisherCertificateViewModel(race, runner, result, options);
    const zoneTop = 120;
    const zoneHeight = 47;

    // Module A: Primary Official Time Hero Card (x=16..130, w=114)
    {
      const heroX = 16;
      const heroW = 114;
      const heroCx = heroX + heroW / 2;

      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(vm.hasPenalty ? 234 : 212, vm.hasPenalty ? 88 : 212, vm.hasPenalty ? 12 : 216);
      pdf.setLineWidth(vm.hasPenalty ? 0.5 : 0.35);
      pdf.rect(heroX, zoneTop, heroW, zoneHeight, 'FD');

      if (vm.hasPenalty) {
        pdf.setFillColor(234, 88, 12);
      } else {
        pdf.setFillColor(24, 24, 27);
      }
      pdf.rect(heroX, zoneTop, heroW, 1.8, 'F');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.4);
      pdf.setTextColor(113, 113, 122);
      pdf.text(vm.primaryStatLabel, heroCx, zoneTop + 7.5, { align: 'center' });

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(22);
      pdf.setTextColor(15, 23, 42);
      pdf.text(vm.primaryStatValue, heroCx, vm.hasPenalty ? zoneTop + 17.5 : zoneTop + 20, { align: 'center' });

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8);
      pdf.setTextColor(82, 82, 91);
      pdf.text(vm.timeBreakdownSubLine, heroCx, vm.hasPenalty ? zoneTop + 24.5 : zoneTop + 29.5, { align: 'center' });

      if (vm.hasPenalty && vm.penaltyNoticeBadge) {
        // Coral/amber outline pill below time breakdown
        const pillX = heroX + 5;
        const pillY = zoneTop + 28.5;
        const pillW = heroW - 10;
        const pillH = 8.4;
        pdf.setFillColor(255, 247, 237);
        pdf.setDrawColor(234, 88, 12);
        pdf.setLineWidth(0.55);
        pdf.roundedRect(pillX, pillY, pillW, pillH, 4.2, 4.2, 'FD');

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(6.2);
        pdf.setTextColor(194, 65, 12);
        pdf.text(vm.penaltyNoticeBadge, heroCx, pillY + 5.4, { align: 'center' });

        const footerNoteParts: string[] = [];
        if (vm.missingGearNote) footerNoteParts.push(`Missing: ${vm.missingGearNote}`);
        if (vm.secondaryChipTimeLine) footerNoteParts.push(vm.secondaryChipTimeLine);
        if (footerNoteParts.length > 0) {
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(6.7);
          pdf.setTextColor(113, 113, 122);
          const fitted = (pdf.splitTextToSize(footerNoteParts.join('  \u2022  '), heroW - 8) as string[])[0];
          pdf.text(fitted, heroCx, zoneTop + 42.8, { align: 'center' });
        }
      } else {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7.5);
        pdf.setTextColor(113, 113, 122);
        pdf.text(`${baseDistance}  \u2022  ${entryLabel}`, heroCx, zoneTop + 38.5, { align: 'center' });
      }
    }

    // Module B: 2x2 Pace & Standings Grid (x=134..238, w=104)
    {
      const gridX = 134;
      const cellW = 50;
      const cellH = 22;
      const colGap = 4;
      const rowGap = 3;

      const statCells = [
        {
          col: 0,
          row: 0,
          label: 'AVERAGE PACE',
          value: vm.averagePace,
          sub: vm.hasPenalty ? 'Adjusted official pace' : `${baseDistance} official pace`,
        },
        {
          col: 1,
          row: 0,
          label: 'OVERALL RANK',
          value: vm.overallRankLabel,
          sub: divisionText,
        },
        {
          col: 0,
          row: 1,
          label: 'GENDER RANK',
          value: vm.genderRankLabel,
          sub: vm.hasPenalty ? 'Adjusted standing' : 'Gender standing',
        },
        {
          col: 1,
          row: 1,
          label: 'AGE RANK',
          value: vm.ageRankLabel,
          sub: vm.ageCategoryLabel,
        },
      ];

      for (const cell of statCells) {
        const x = gridX + cell.col * (cellW + colGap);
        const y = zoneTop + cell.row * (cellH + rowGap);
        const cellCx = x + cellW / 2;

        pdf.setFillColor(255, 255, 255);
        pdf.setDrawColor(212, 212, 216);
        pdf.setLineWidth(0.35);
        pdf.rect(x, y, cellW, cellH, 'FD');

        pdf.setFillColor(24, 24, 27);
        pdf.rect(x, y, cellW, 1.3, 'F');

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(6.6);
        pdf.setTextColor(113, 113, 122);
        pdf.text(cell.label, cellCx, y + 6.2, { align: 'center' });

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(cell.value.length > 9 ? 11 : 13);
        pdf.setTextColor(15, 23, 42);
        pdf.text(cell.value, cellCx, y + 13.8, { align: 'center' });

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(6.6);
        pdf.setTextColor(82, 82, 91);
        const subLine = (pdf.splitTextToSize(cell.sub, cellW - 6) as string[])[0] || '';
        pdf.text(subLine, cellCx, y + 19.2, { align: 'center' });
      }
    }

    // Module C: QR Result Verification Card (x=242..281, w=39)
    {
      const qrBoxX = 242;
      const qrBoxW = 39;
      const qrBoxCx = qrBoxX + qrBoxW / 2;

      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(212, 212, 216);
      pdf.setLineWidth(0.35);
      pdf.rect(qrBoxX, zoneTop, qrBoxW, zoneHeight, 'FD');

      pdf.setFillColor(185, 28, 28);
      pdf.rect(qrBoxX, zoneTop, qrBoxW, 1.8, 'F');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(6.4);
      pdf.setTextColor(113, 113, 122);
      pdf.text('VERIFY RESULT', qrBoxCx, zoneTop + 6.6, { align: 'center' });

      const qrSizeMm = 27.5;
      const qrDrawX = qrBoxCx - qrSizeMm / 2;
      const qrDrawY = zoneTop + 8.8;
      await drawVectorQrCode(pdf, vm.verificationUrl, qrDrawX, qrDrawY, qrSizeMm);
      pdf.link(qrBoxX, zoneTop, qrBoxW, zoneHeight, { url: vm.verificationUrl });

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(6);
      pdf.setTextColor(63, 63, 70);
      pdf.text(vm.hasPenalty ? 'SPLITS + GEAR LOG' : 'LIVE SPLIT RECORD', qrBoxCx, zoneTop + 40.5, { align: 'center' });

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(5.6);
      pdf.setTextColor(113, 113, 122);
      pdf.text('Scan QR to verify', qrBoxCx, zoneTop + 44.2, { align: 'center' });
    }
  }

  // 6. Footer Bar & Signature Line (y=172..194)
  pdf.setDrawColor(228, 228, 231);
  pdf.setLineWidth(0.35);
  pdf.line(16, 172, 281, 172);

  pdf.setDrawColor(113, 113, 122);
  pdf.setLineWidth(0.4);
  pdf.line(18, 182.5, 72, 182.5);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(63, 63, 70);
  pdf.text('RACE TIMING DIRECTOR', 18, 187);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(113, 113, 122);
  pdf.text('RacePulse PH Official Timing', 18, 191);

  const issuedDate = formatCertificateDate(new Date().toISOString().slice(0, 10));
  pdf.setFont('times', 'italic');
  pdf.setFontSize(9.5);
  pdf.setTextColor(82, 82, 91);
  pdf.text('Happy running ka Racepulse!', cx, 182.5, { align: 'center' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(113, 113, 122);
  pdf.text(`Issued ${issuedDate}`, cx, 188.5, { align: 'center' });

  const raceTag = safeFilename(race.id || race.name).slice(0, 8).toUpperCase();
  const certId = `CERT-${raceTag}-${safeFilename(bibText).toUpperCase()}`;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.2);
  pdf.setTextColor(63, 63, 70);
  pdf.text(certId, 279, 182.5, { align: 'right' });

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.4);
  if (evaluation.isDnf) {
    pdf.setTextColor(185, 28, 28);
    pdf.text(evaluation.status === 'disqualified' ? 'STATUS: DISQUALIFIED (DNF)' : 'STATUS: DID NOT FINISH (DNF)', 279, 188.5, {
      align: 'right',
    });
  } else {
    pdf.setTextColor(21, 128, 61);
    pdf.text('STATUS: OFFICIAL FINISHER', 279, 188.5, { align: 'right' });
  }

  // 7. Overlay angled official DNF rubber stamp on top when runner did not finish
  if (evaluation.isDnf) {
    drawDnfStamp(pdf, evaluation.status);
  }

  return pdf;
}

export async function downloadFinisherCertificate(
  race: Race,
  runner: CertificateRunner,
  result: RunnerResult | null | undefined,
  options?: CertificateOptions,
): Promise<void> {
  const evaluation = evaluateCertificateEligibility(race, runner, result, options);
  const pdf = await createFinisherCertificate(race, runner, result, options);
  if (!pdf) return;
  const suffix = evaluation.isDnf ? 'dnf-certificate' : 'finisher-certificate';
  pdf.save(`${safeFilename(race.name)}-${safeFilename(runner.bibNumber)}-${suffix}.pdf`);
}
