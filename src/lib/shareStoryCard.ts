import { BADGE_TIER_META, computeRunXpBreakdown } from './badges/progression';
import type { AthleteProgression, BadgeDefinition, RunXpBreakdown, UserBadgeAward } from './badges/types';
import type { RewindSlide } from './rewind/computeRunnerRewind';
import type { RecordedRunSummary } from './runs/types';

export type StoryCardFormat = 'story' | 'square';
export type StoryCardTheme = 'crimson' | 'midnight' | 'sunrise';

export interface StoryCardStatItem {
  label: string;
  value: string;
}

export interface StoryCardModel {
  kind: 'run' | 'badge' | 'rewind';
  eyebrow: string;
  title: string;
  heroLabel: string;
  heroValue: string;
  subtitle: string;
  stats: StoryCardStatItem[];
  prestigeBadge: string;
  runnerName: string;
  polyline?: Array<[number, number]>;
  accentColor?: string;
}

function formatDurationCompact(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatPaceCompact(sec: number | null): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '--:-- /km';
  const rounded = Math.round(sec);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')} /km`;
}

export function buildStoryCardModel(
  input:
    | {
        kind: 'run';
        run: RecordedRunSummary;
        xpBreakdown?: RunXpBreakdown | null;
        progression: AthleteProgression;
        runnerName: string;
      }
    | {
        kind: 'badge';
        badge: BadgeDefinition;
        award: UserBadgeAward;
        progression: AthleteProgression;
        runnerName: string;
      }
    | {
        kind: 'rewind';
        slide: RewindSlide;
        progression: AthleteProgression;
        runnerName: string;
      },
): StoryCardModel {
  const prestigeBadge = `Lv ${input.progression.level} · ${input.progression.rankTitle}`;

  if (input.kind === 'run') {
    const breakdown = input.xpBreakdown ?? computeRunXpBreakdown(input.run);
    const km = (input.run.distanceM / 1000).toFixed(2);
    return {
      kind: 'run',
      eyebrow: input.run.courseRef
        ? `${input.run.courseRef.raceName} (${input.run.courseRef.distanceLabel})`
        : 'Verified GPS Run',
      title: input.run.title || 'Recorded Run',
      heroLabel: 'DISTANCE',
      heroValue: `${km} km`,
      subtitle: `${breakdown.paceTierLabel} · Earned +${breakdown.totalXp} XP`,
      stats: [
        { label: 'MOVING TIME', value: formatDurationCompact(input.run.movingTimeMs) },
        { label: 'AVG PACE', value: formatPaceCompact(input.run.avgPaceSecPerKm) },
        { label: 'ELEV GAIN', value: `+${Math.round(input.run.elevationGainM)} m` },
        { label: 'SPEED BONUS', value: `+${breakdown.speedBonusXp} XP` },
      ],
      prestigeBadge,
      runnerName: input.runnerName,
      polyline: input.run.previewPolyline,
    };
  }

  if (input.kind === 'badge') {
    const tierLabel =
      input.badge.customTierLabel?.trim() ||
      BADGE_TIER_META[input.badge.tier]?.label ||
      input.badge.tier;
    return {
      kind: 'badge',
      eyebrow: `${tierLabel} Trophy Unlocked`,
      title: input.badge.name,
      heroLabel: 'REWARD',
      heroValue: `+${input.award.xpAwarded} XP`,
      subtitle: input.badge.description,
      stats: [
        { label: 'TIER', value: tierLabel.toUpperCase() },
        { label: 'TOTAL XP', value: input.progression.totalXp.toLocaleString('en-US') },
        { label: 'TROPHIES', value: `${input.progression.badgesCount}` },
        { label: 'STREAK', value: `${input.progression.runStreakWeeks} wk` },
      ],
      prestigeBadge,
      runnerName: input.runnerName,
      accentColor: input.badge.primaryColor,
    };
  }

  return {
    kind: 'rewind',
    eyebrow: `Running Rewind · ${input.slide.kicker}`,
    title: input.slide.title,
    heroLabel: 'HIGHLIGHT',
    heroValue: input.slide.headlineStat,
    subtitle: input.slide.subtitle,
    stats: input.slide.stats.slice(0, 4).map((s) => ({
      label: s.label.toUpperCase(),
      value: s.value,
    })),
    prestigeBadge,
    runnerName: input.runnerName,
  };
}

const THEME_PALETTES: Record<
  StoryCardTheme,
  { bgTop: string; bgBottom: string; accent: string; surface: string; border: string; text: string; muted: string }
> = {
  crimson: {
    bgTop: '#1A080C',
    bgBottom: '#0B0B0F',
    accent: '#DC2626',
    surface: 'rgba(255,255,255,0.06)',
    border: 'rgba(255,255,255,0.14)',
    text: '#FFFFFF',
    muted: '#A1A1AA',
  },
  midnight: {
    bgTop: '#0B1324',
    bgBottom: '#07090F',
    accent: '#0EA5E9',
    surface: 'rgba(255,255,255,0.06)',
    border: 'rgba(56,189,248,0.22)',
    text: '#F8FAFC',
    muted: '#94A3B8',
  },
  sunrise: {
    bgTop: '#2B1406',
    bgBottom: '#110C09',
    accent: '#F59E0B',
    surface: 'rgba(255,255,255,0.07)',
    border: 'rgba(251,191,36,0.26)',
    text: '#FFFBEB',
    muted: '#D6D3D1',
  },
};

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function renderStoryCardToCanvas(
  canvas: HTMLCanvasElement,
  model: StoryCardModel,
  options: { format: StoryCardFormat; theme: StoryCardTheme },
): void {
  const width = 1080;
  const height = options.format === 'story' ? 1920 : 1080;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const palette = THEME_PALETTES[options.theme];
  const accent = model.accentColor || palette.accent;
  const isStory = options.format === 'story';

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, palette.bgTop);
  grad.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Topographic background contour arcs
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 6; i += 1) {
    ctx.beginPath();
    ctx.ellipse(width * 0.8, height * 0.25, 220 + i * 95, 160 + i * 70, -0.35, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  const padX = 76;
  const topY = isStory ? 120 : 72;

  // Brand + Prestige Pill
  ctx.fillStyle = accent;
  ctx.font = '700 32px Inter, system-ui, sans-serif';
  ctx.fillText('RACEPULSEPH', padX, topY);

  ctx.font = '600 26px Inter, system-ui, sans-serif';
  const pillText = model.prestigeBadge;
  const pillW = ctx.measureText(pillText).width + 44;
  ctx.fillStyle = palette.surface;
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  drawRoundRect(ctx, width - padX - pillW, topY - 36, pillW, 52, 26);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = palette.text;
  ctx.fillText(pillText, width - padX - pillW + 22, topY - 2);

  // Eyebrow + Title
  let cursorY = topY + (isStory ? 120 : 86);
  ctx.fillStyle = accent;
  ctx.font = '600 28px Inter, system-ui, sans-serif';
  ctx.fillText(model.eyebrow.toUpperCase(), padX, cursorY);

  cursorY += 58;
  ctx.fillStyle = palette.text;
  ctx.font = '700 54px Inter, system-ui, sans-serif';
  const titleText = model.title.length > 28 ? `${model.title.slice(0, 27)}...` : model.title;
  ctx.fillText(titleText, padX, cursorY);

  // Route polyline artwork when available
  if (model.polyline && model.polyline.length >= 2) {
    const boxY = cursorY + 44;
    const boxH = isStory ? 440 : 210;
    const boxW = width - padX * 2;
    ctx.fillStyle = palette.surface;
    ctx.strokeStyle = palette.border;
    drawRoundRect(ctx, padX, boxY, boxW, boxH, 28);
    ctx.fill();
    ctx.stroke();

    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of model.polyline) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    const spanX = Math.max(0.0005, maxLon - minLon);
    const spanY = Math.max(0.0005, maxLat - minLat);
    const innerPad = 48;
    const scale = Math.min((boxW - innerPad * 2) / spanX, (boxH - innerPad * 2) / spanY);
    const drawnW = spanX * scale;
    const drawnH = spanY * scale;
    const offsetX = padX + (boxW - drawnW) / 2;
    const offsetY = boxY + (boxH - drawnH) / 2;

    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    model.polyline.forEach(([lon, lat], i) => {
      const px = offsetX + (lon - minLon) * scale;
      const py = offsetY + drawnH - (lat - minLat) * scale;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
    cursorY = boxY + boxH + 64;
  } else {
    cursorY += isStory ? 180 : 88;
  }

  // Hero Metric
  ctx.fillStyle = palette.muted;
  ctx.font = '600 26px Inter, system-ui, sans-serif';
  ctx.fillText(model.heroLabel, padX, cursorY);

  cursorY += 108;
  ctx.fillStyle = palette.text;
  ctx.font = '800 112px Inter, system-ui, sans-serif';
  ctx.fillText(model.heroValue, padX, cursorY);

  cursorY += 48;
  ctx.fillStyle = palette.muted;
  ctx.font = '500 28px Inter, system-ui, sans-serif';
  const subText = model.subtitle.length > 52 ? `${model.subtitle.slice(0, 51)}...` : model.subtitle;
  ctx.fillText(subText, padX, cursorY);

  // 2x2 Stats Grid
  const gridY = cursorY + 48;
  const cols = 2;
  const gap = 24;
  const cellW = (width - padX * 2 - gap) / cols;
  const cellH = isStory ? 164 : 122;

  model.stats.slice(0, 4).forEach((stat, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = padX + col * (cellW + gap);
    const y = gridY + row * (cellH + gap);

    ctx.fillStyle = palette.surface;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    drawRoundRect(ctx, x, y, cellW, cellH, 22);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = palette.muted;
    ctx.font = '600 22px Inter, system-ui, sans-serif';
    ctx.fillText(stat.label, x + 28, y + 46);

    ctx.fillStyle = palette.text;
    ctx.font = '700 40px Inter, system-ui, sans-serif';
    ctx.fillText(stat.value, x + 28, y + (isStory ? 112 : 94));
  });

  // Footer
  const footerY = height - 64;
  ctx.fillStyle = palette.text;
  ctx.font = '600 28px Inter, system-ui, sans-serif';
  ctx.fillText(model.runnerName, padX, footerY - 34);
  ctx.fillStyle = palette.muted;
  ctx.font = '500 24px Inter, system-ui, sans-serif';
  ctx.fillText('RacePulsePH · Happy running ka Racepulse!', padX, footerY);
}

export async function exportStoryCardPngBlob(
  model: StoryCardModel,
  options: { format: StoryCardFormat; theme: StoryCardTheme },
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  renderStoryCardToCanvas(canvas, model, options);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Unable to generate PNG image.'));
    }, 'image/png');
  });
}
