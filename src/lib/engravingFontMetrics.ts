import type { EngravingTextItem } from './engravingLayout';

/**
 * Browser font metrics for the engraving preview. LightBurn sizes text by
 * capital-letter height, so we measure each font's cap height once and scale
 * the on-screen font so a capital "H" is exactly `heightMm` tall.
 */

const FALLBACK_CAP_RATIO = 0.716; // Arial cap height / em size
const MEASURE_PX = 200;

let measureCtx: CanvasRenderingContext2D | null | undefined;
const capRatioCache = new Map<string, number>();
const installedCache = new Map<string, boolean>();

function getCtx(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  try {
    measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

export function engravingCssFontFamily(family: string): string {
  const safe = family.replace(/["\\]/g, '').trim() || 'Arial';
  return `"${safe}", Arial, sans-serif`;
}

function canvasFont(item: Pick<EngravingTextItem, 'fontFamily' | 'bold' | 'italic'>, px: number): string {
  return `${item.italic ? 'italic ' : ''}${item.bold ? '700' : '400'} ${px}px ${engravingCssFontFamily(item.fontFamily)}`;
}

/** Cap height divided by font size for this font/weight/style. */
export function getCapHeightRatio(item: Pick<EngravingTextItem, 'fontFamily' | 'bold' | 'italic'>): number {
  const key = canvasFont(item, MEASURE_PX);
  const cached = capRatioCache.get(key);
  if (cached) return cached;
  const ctx = getCtx();
  let ratio = FALLBACK_CAP_RATIO;
  if (ctx) {
    ctx.font = key;
    const metrics = ctx.measureText('H');
    const ascent = metrics.actualBoundingBoxAscent;
    if (Number.isFinite(ascent) && ascent > MEASURE_PX * 0.3 && ascent < MEASURE_PX * 1.2) {
      ratio = ascent / MEASURE_PX;
    }
  }
  capRatioCache.set(key, ratio);
  return ratio;
}

/** On-screen font size (mm) that produces the requested LightBurn cap height. */
export function getPreviewFontSizeMm(item: Pick<EngravingTextItem, 'fontFamily' | 'bold' | 'italic'>, heightMm: number): number {
  return heightMm / getCapHeightRatio(item);
}

/** Text width in mm at the given LightBurn cap height, or null when canvas is unavailable. */
export function measureEngravingTextMm(item: EngravingTextItem, text: string, heightMm: number): number | null {
  const ctx = getCtx();
  if (!ctx) return null;
  ctx.font = canvasFont(item, MEASURE_PX);
  const widthPx = ctx.measureText(text).width;
  if (!Number.isFinite(widthPx)) return null;
  return (widthPx / MEASURE_PX) * getPreviewFontSizeMm(item, heightMm);
}

/** Detect whether a font is really installed by comparing against generic fallbacks. */
export function isEngravingFontInstalled(family: string): boolean {
  const name = family.replace(/["\\]/g, '').trim();
  if (!name) return false;
  const cached = installedCache.get(name);
  if (cached !== undefined) return cached;
  const ctx = getCtx();
  if (!ctx) return true;
  const sample = 'mmmmmmmmmmlliWW0123456789';
  let installed = false;
  for (const generic of ['monospace', 'serif', 'sans-serif']) {
    ctx.font = `72px ${generic}`;
    const base = ctx.measureText(sample).width;
    ctx.font = `72px "${name}", ${generic}`;
    if (ctx.measureText(sample).width !== base) {
      installed = true;
      break;
    }
  }
  installedCache.set(name, installed);
  return installed;
}

/**
 * Copy text even on plain-HTTP LAN stations where navigator.clipboard is not
 * available. The fallback textarea is mounted inside `host` because content
 * outside an open modal <dialog> is inert and cannot be selected.
 */
export async function copyEngravingText(text: string, host?: HTMLElement | null): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof window !== 'undefined' && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  if (typeof document === 'undefined') return false;
  const parent = host || document.body;
  const previousFocus = document.activeElement as HTMLElement | null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  parent.appendChild(area);
  area.focus({ preventScroll: true });
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  parent.removeChild(area);
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  return ok;
}
