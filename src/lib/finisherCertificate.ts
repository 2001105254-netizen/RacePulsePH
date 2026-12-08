import type { jsPDF as JsPDFInstance } from 'jspdf';
import { Race, RaceEntryCategory, RunnerProfile, RunnerResult } from '../types';
import { formatClockTime, formatRaceTime } from './preciseTime';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerDivisionLabel, runnerEntryCategory } from './raceEntry';
import { checkpointType, getWaveStartTime } from './timing';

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
}

export type CertificateRunner = Pick<RunnerProfile, 'fullName' | 'bibNumber' | 'distance'> & {
  isFreeSlot?: boolean;
  entryCategory?: RaceEntryCategory;
};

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

function formatSafeRaceTime(value?: string | null): string {
  if (!value) return '--';
  const formatted = formatRaceTime(value);
  return sanitizeAsciiLabel(formatted) || '--';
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

export function evaluateCertificateEligibility(
  race: Pick<Race, 'checkpoints' | 'completedAt' | 'gunStartTime' | 'waveStartTimes' | 'finishReviewWindowMs'>,
  runner: Pick<CertificateRunner, 'bibNumber' | 'distance' | 'entryCategory'> | undefined,
  result: RunnerResult | null | undefined,
  options?: CertificateOptions,
): CertificateEvaluation {
  const orderedCheckpoints = [...(race.checkpoints || [])].sort((a, b) => a.order - b.order);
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

  // Soft paper tint behind the stamp so it reads with crisp official ink contrast.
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
  // Top-left
  pdf.line(12.5, 12.5 + arm, 12.5, 12.5);
  pdf.line(12.5, 12.5, 12.5 + arm, 12.5);
  // Top-right
  pdf.line(284.5 - arm, 12.5, 284.5, 12.5);
  pdf.line(284.5, 12.5, 284.5, 12.5 + arm);
  // Bottom-left
  pdf.line(12.5, 197.5 - arm, 12.5, 197.5);
  pdf.line(12.5, 197.5, 12.5 + arm, 197.5);
  // Bottom-right
  pdf.line(284.5 - arm, 197.5, 284.5, 197.5);
  pdf.line(284.5, 197.5, 284.5, 197.5 - arm);

  // 2. Dark charcoal header plate + RacePulse crimson underline
  pdf.setFillColor(24, 24, 27);
  pdf.rect(16, 15, 265, 30, 'F');
  pdf.setFillColor(185, 28, 28);
  pdf.rect(16, 45, 265, 1.3, 'F');

  // Emblem frame inside header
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
    pdf.text('OFFICIAL PARTICIPATION RECORD', cx, 55.5, { align: 'center' });
  } else {
    pdf.setTextColor(185, 28, 28);
    pdf.text('OFFICIAL FINISHER RECORD', cx, 55.5, { align: 'center' });
  }

  pdf.setFont('times', 'bold');
  pdf.setFontSize(25);
  pdf.setTextColor(17, 24, 39);
  pdf.text('CERTIFICATE OF COMPLETION', cx, 66, { align: 'center' });

  // Divided accent underline
  pdf.setDrawColor(212, 212, 216);
  pdf.setLineWidth(0.35);
  pdf.line(cx - 56, 70, cx + 56, 70);
  pdf.setDrawColor(185, 28, 28);
  pdf.setLineWidth(0.9);
  pdf.line(cx - 14, 70, cx + 14, 70);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.8);
  pdf.setTextColor(82, 82, 91);
  pdf.text(
    evaluation.isDnf ? 'THIS RECORDS THE OFFICIAL PARTICIPATION OF' : 'THIS CERTIFIES THAT',
    cx,
    77.5,
    { align: 'center' },
  );

  // 4. Runner Name Block (safely bounded when DNF stamp sits at right)
  const nameMaxWidth = evaluation.isDnf ? 136 : 228;
  const { lines: nameLines, fontSize: nameFontSize } = fitRunnerNameLines(pdf, displayName, nameMaxWidth);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(nameFontSize);
  pdf.setTextColor(15, 23, 42);

  let dividerY = 97;
  if (nameLines.length === 1) {
    pdf.text(nameLines[0], cx, 91, { align: 'center' });
    dividerY = 96.5;
  } else {
    pdf.text(nameLines[0], cx, 87.5, { align: 'center' });
    pdf.text(nameLines[1], cx, 95, { align: 'center' });
    dividerY = 100.5;
  }

  pdf.setDrawColor(212, 212, 216);
  pdf.setLineWidth(0.35);
  pdf.line(cx - 58, dividerY, cx + 58, dividerY);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(82, 82, 91);
  pdf.text(`${divisionText}  |  BIB #${bibText}`, cx, dividerY + 5.5, { align: 'center' });

  const citationText = evaluation.isDnf
    ? `participated in ${raceTitle} (did not complete full course)`
    : `successfully completed ${raceTitle}`;
  pdf.setFont('times', 'italic');
  pdf.setFontSize(11);
  pdf.setTextColor(39, 39, 42);
  const citationLines = (pdf.splitTextToSize(citationText, evaluation.isDnf ? 148 : 220) as string[]).slice(0, 2);
  citationLines.forEach((line, idx) => {
    pdf.text(line, cx, dividerY + 12 + idx * 5.2, { align: 'center' });
  });

  // 5. Four Telemetry Cards (y=127..163, x=16..281)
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

  // Card 2: Official Time OR Finish Status (DNF)
  {
    const { centerX } = drawCardShell(1, evaluation.isDnf);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.2);
    pdf.setTextColor(113, 113, 122);
    pdf.text(evaluation.isDnf ? 'FINISH STATUS' : 'OFFICIAL TIME', centerX, cardTop + 8.5, { align: 'center' });

    if (evaluation.isDnf) {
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
    } else {
      const timeVal = formatSafeRaceTime(result?.finishTime);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(timeVal.length > 11 ? 13 : 15);
      pdf.setTextColor(15, 23, 42);
      pdf.text(timeVal, centerX, cardTop + 19.5, { align: 'center' });

      const methodLabel =
        result?.timingMethod === 'chip'
          ? 'Chip timing'
          : result?.timingMethod === 'transition'
            ? 'Relay transition'
            : 'Gun timing';
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.8);
      pdf.setTextColor(82, 82, 91);
      pdf.text(methodLabel, centerX, cardTop + 29, { align: 'center' });
    }
  }

  // Card 3: Official Ranking OR Course Progress
  {
    const { centerX } = drawCardShell(2, false);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.2);
    pdf.setTextColor(113, 113, 122);
    pdf.text(evaluation.isDnf ? 'COURSE PROGRESS' : 'OFFICIAL RANKING', centerX, cardTop + 8.5, { align: 'center' });

    if (evaluation.isDnf) {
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
    } else {
      const isPodiumIneligible = Boolean(result?.podiumIneligible);
      const rankNum = isPodiumIneligible ? undefined : (result?.overallRank ?? result?.rank);
      const rankText =
        !isPodiumIneligible && typeof rankNum === 'number' && Number.isFinite(rankNum) && rankNum > 0
          ? `#${rankNum}`
          : 'Unranked';
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(isPodiumIneligible ? 13.5 : 15);
      pdf.setTextColor(15, 23, 42);
      pdf.text(rankText, centerX, isPodiumIneligible ? cardTop + 17.5 : cardTop + 19.5, { align: 'center' });

      const rankSub = isPodiumIneligible
        ? sanitizeAsciiLabel(result?.podiumIneligibleReason || 'Not eligible for podium')
        : result?.categoryLabel && typeof result?.categoryRank === 'number'
          ? `${sanitizeAsciiLabel(result.categoryLabel)} (#${result.categoryRank})`
          : `${sanitizeAsciiLabel(rawDistance || 'Open')} Overall`;
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(isPodiumIneligible ? 6.6 : 7.4);
      pdf.setTextColor(isPodiumIneligible ? 146 : 82, isPodiumIneligible ? 64 : 82, isPodiumIneligible ? 14 : 91);
      const subLines = (pdf.splitTextToSize(rankSub, cardWidth - 7) as string[]).slice(0, isPodiumIneligible ? 3 : 2);
      const subStartY = isPodiumIneligible ? cardTop + 23.5 : cardTop + 27.5;
      const subStepY = isPodiumIneligible ? 3.4 : 3.8;
      subLines.forEach((line, idx) => {
        pdf.text(line, centerX, subStartY + idx * subStepY, { align: 'center' });
      });
    }
  }

  // Card 4: Event Date & Verification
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

    const card4Sub = evaluation.isDnf
      ? (evaluation.lastCheckpointTime ? `Last scan ${formatSafeClockTime(evaluation.lastCheckpointTime)}` : 'Non-Finisher Record')
      : 'Status: Verified Finisher';
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.4);
    pdf.setTextColor(82, 82, 91);
    pdf.text(card4Sub, centerX, cardTop + 29, { align: 'center' });
  }

  // 6. Footer Bar & Signature Line (y=170..194)
  pdf.setDrawColor(228, 228, 231);
  pdf.setLineWidth(0.35);
  pdf.line(16, 170, 281, 170);

  // Left signature block
  pdf.setDrawColor(113, 113, 122);
  pdf.setLineWidth(0.4);
  pdf.line(18, 181.5, 72, 181.5);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(63, 63, 70);
  pdf.text('RACE TIMING DIRECTOR', 18, 186);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(113, 113, 122);
  pdf.text('RacePulse PH Official Timing', 18, 190);

  // Center brand sign-off
  const issuedDate = formatCertificateDate(new Date().toISOString().slice(0, 10));
  pdf.setFont('times', 'italic');
  pdf.setFontSize(9.5);
  pdf.setTextColor(82, 82, 91);
  pdf.text('Happy running ka Racepulse!', cx, 181.5, { align: 'center' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(113, 113, 122);
  pdf.text(`Issued ${issuedDate}`, cx, 187.5, { align: 'center' });

  // Right verification badge
  const raceTag = safeFilename(race.id || race.name).slice(0, 8).toUpperCase();
  const certId = `CERT-${raceTag}-${safeFilename(bibText).toUpperCase()}`;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.2);
  pdf.setTextColor(63, 63, 70);
  pdf.text(certId, 279, 181.5, { align: 'right' });

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.4);
  if (evaluation.isDnf) {
    pdf.setTextColor(185, 28, 28);
    pdf.text(evaluation.status === 'disqualified' ? 'STATUS: DISQUALIFIED (DNF)' : 'STATUS: DID NOT FINISH (DNF)', 279, 187.5, {
      align: 'right',
    });
  } else {
    pdf.setTextColor(21, 128, 61);
    pdf.text('STATUS: OFFICIAL FINISHER', 279, 187.5, { align: 'right' });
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
