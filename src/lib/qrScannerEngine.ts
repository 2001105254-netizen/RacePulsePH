export interface QrPoint {
  x: number;
  y: number;
}

export interface NormalizedQrBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  fillRatio: number;
  points: QrPoint[];
}

export interface RawQrBoundsInput {
  boundingBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  cornerPoints?: ReadonlyArray<{ x: number; y: number }>;
  position?: {
    topLeft: QrPoint;
    topRight: QrPoint;
    bottomRight: QrPoint;
    bottomLeft: QrPoint;
  };
}

export interface ZoomCapabilities {
  min: number;
  max: number;
  step?: number;
}

export interface AutoZoomDecision {
  shouldUpdate: boolean;
  nextZoom: number;
}

export type ScannerHudPhase = 'searching' | 'locking' | 'too-close' | 'low-light' | 'decoded';

export interface ScannerHudState {
  phase: ScannerHudPhase;
  label: string;
  suggestTorch: boolean;
}

const REAR_CAMERA_RE = /\b(back|rear|environment|world)\b/i;
const PRIMARY_REAR_RE = /\b(main|primary|standard|camera2?\s*0)\b/i;
const FRONT_CAMERA_RE = /\b(front|user|selfie|facetime|integrated|webcam|hd user)\b/i;
const AUXILIARY_LENS_RE = /\b(ultra[\s-]*wide|ultrawide|0\.5x|0\.6x|wide[\s-]*angle|macro|tele|telephoto|depth|tof|infrared|ir\b|virtual|obs)\b/i;
const AUTOFOCUS_RE = /\b(auto[\s-]*focus|af)\b/i;

export function scoreVideoInputDevice(device: { deviceId: string; label?: string }): number {
  const label = (device.label || '').trim();
  if (!label) return 0;

  let score = 0;
  if (REAR_CAMERA_RE.test(label)) score += 100;
  if (PRIMARY_REAR_RE.test(label)) score += 25;
  if (AUTOFOCUS_RE.test(label)) score += 10;
  if (FRONT_CAMERA_RE.test(label)) score -= 120;
  if (AUXILIARY_LENS_RE.test(label)) score -= 50;
  return score;
}

export function selectPreferredCameraDevice<T extends { deviceId: string; label?: string }>(
  devices: ReadonlyArray<T>,
): T | undefined {
  let best: T | undefined;
  let bestScore = 0;

  for (const device of devices) {
    if (!device.deviceId) continue;
    const score = scoreVideoInputDevice(device);
    if (score > bestScore) {
      bestScore = score;
      best = device;
    }
  }

  return best;
}

export function buildOptimalVideoConstraints(deviceId?: string): MediaTrackConstraints {
  const base: MediaTrackConstraints = {
    width: { ideal: 1920, min: 640 },
    height: { ideal: 1080, min: 480 },
    frameRate: { ideal: 30, min: 15 },
  };
  if (deviceId) {
    return {
      ...base,
      deviceId: { exact: deviceId },
    };
  }
  return {
    ...base,
    facingMode: { ideal: 'environment' },
  };
}

export function normalizeQrDetectionBounds(
  raw: RawQrBoundsInput,
  frameWidth: number,
  frameHeight: number,
): NormalizedQrBounds | null {
  if (!Number.isFinite(frameWidth) || !Number.isFinite(frameHeight) || frameWidth <= 0 || frameHeight <= 0) {
    return null;
  }

  let points: QrPoint[] = [];
  if (raw.position) {
    points = [
      raw.position.topLeft,
      raw.position.topRight,
      raw.position.bottomRight,
      raw.position.bottomLeft,
    ].map((pt) => ({ x: pt.x, y: pt.y }));
  } else if (raw.cornerPoints && raw.cornerPoints.length >= 4) {
    points = raw.cornerPoints.slice(0, 4).map((pt) => ({ x: pt.x, y: pt.y }));
  }

  let x = 0;
  let y = 0;
  let width = 0;
  let height = 0;

  if (points.length >= 4) {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    x = minX;
    y = minY;
    width = Math.max(0, maxX - minX);
    height = Math.max(0, maxY - minY);
  } else if (raw.boundingBox) {
    x = raw.boundingBox.x;
    y = raw.boundingBox.y;
    width = Math.max(0, raw.boundingBox.width);
    height = Math.max(0, raw.boundingBox.height);
    points = [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
  } else {
    return null;
  }

  if (width <= 0 || height <= 0) return null;

  const fillRatio = Math.min(1, Math.max(width / frameWidth, height / frameHeight));
  return {
    x,
    y,
    width,
    height,
    centerX: x + width / 2,
    centerY: y + height / 2,
    fillRatio,
    points,
  };
}

function snapZoomToCapabilities(zoom: number, capabilities: ZoomCapabilities, maxAutoZoom: number): number {
  const minZoom = Math.max(1, capabilities.min);
  const hardMax = Math.max(minZoom, Math.min(capabilities.max, maxAutoZoom));
  const clamped = Math.min(hardMax, Math.max(minZoom, zoom));
  const step = capabilities.step && capabilities.step > 0 ? capabilities.step : 0.1;
  const snapped = minZoom + Math.round((clamped - minZoom) / step) * step;
  return Number(Math.min(hardMax, Math.max(minZoom, snapped)).toFixed(2));
}

export function computeAutoZoomTarget(params: {
  bounds: NormalizedQrBounds;
  currentZoom: number;
  capabilities: ZoomCapabilities;
  targetFillRatio?: number;
  minTriggerFillRatio?: number;
  hysteresis?: number;
  maxAutoZoom?: number;
  maxStepFactor?: number;
  lastZoomChangeAtMs?: number;
  nowMs?: number;
  zoomCooldownMs?: number;
}): AutoZoomDecision {
  const {
    bounds,
    currentZoom,
    capabilities,
    targetFillRatio = 0.42,
    minTriggerFillRatio = 0.32,
    hysteresis = 0.15,
    maxAutoZoom = 4.0,
    maxStepFactor = 1.65,
    lastZoomChangeAtMs,
    nowMs,
    zoomCooldownMs = 240,
  } = params;

  if (!Number.isFinite(currentZoom) || currentZoom <= 0) {
    return { shouldUpdate: false, nextZoom: Math.max(1, capabilities.min) };
  }

  // Respect autofocus settle window between consecutive hardware zoom commands.
  if (
    lastZoomChangeAtMs !== undefined
    && nowMs !== undefined
    && nowMs - lastZoomChangeAtMs < zoomCooldownMs
  ) {
    return { shouldUpdate: false, nextZoom: currentZoom };
  }

  // Already comfortably sized in frame: hold steady to avoid autofocus hunt.
  if (bounds.fillRatio >= minTriggerFillRatio) {
    return { shouldUpdate: false, nextZoom: currentZoom };
  }

  const effectiveFill = Math.max(bounds.fillRatio, 0.06);
  const idealZoom = currentZoom * (targetFillRatio / effectiveFill);
  // Damp single-step zoom jumps so mobile continuous autofocus tracks cleanly.
  const dampedZoom = Math.min(idealZoom, currentZoom * Math.max(1.1, maxStepFactor));
  const nextZoom = snapZoomToCapabilities(dampedZoom, capabilities, maxAutoZoom);

  if (Math.abs(nextZoom - currentZoom) < hysteresis) {
    return { shouldUpdate: false, nextZoom: currentZoom };
  }

  return { shouldUpdate: true, nextZoom };
}

export function mapFramePointsToViewport(params: {
  points: ReadonlyArray<QrPoint>;
  frameWidth: number;
  frameHeight: number;
  viewWidth: number;
  viewHeight: number;
  digitalZoom?: number;
}): QrPoint[] {
  const { points, frameWidth, frameHeight, viewWidth, viewHeight, digitalZoom = 1 } = params;
  if (frameWidth <= 0 || frameHeight <= 0 || viewWidth <= 0 || viewHeight <= 0) {
    return [];
  }

  const coverScale = Math.max(viewWidth / frameWidth, viewHeight / frameHeight);
  const renderedWidth = frameWidth * coverScale;
  const renderedHeight = frameHeight * coverScale;
  const offsetX = (viewWidth - renderedWidth) / 2;
  const offsetY = (viewHeight - renderedHeight) / 2;
  const centerX = viewWidth / 2;
  const centerY = viewHeight / 2;
  const zoom = Math.max(1, digitalZoom);

  return points.map((pt) => {
    const baseX = pt.x * coverScale + offsetX;
    const baseY = pt.y * coverScale + offsetY;
    return {
      x: Number((centerX + (baseX - centerX) * zoom).toFixed(2)),
      y: Number((centerY + (baseY - centerY) * zoom).toFixed(2)),
    };
  });
}

export function shouldResetAutoZoom(params: {
  currentZoom: number;
  baseZoom: number;
  lastDetectionAtMs: number;
  nowMs: number;
  idleResetMs?: number;
}): boolean {
  const { currentZoom, baseZoom, lastDetectionAtMs, nowMs, idleResetMs = 2600 } = params;
  if (currentZoom <= baseZoom + 0.05) return false;
  return nowMs - lastDetectionAtMs >= idleResetMs;
}

/**
 * Measures average Rec.709 luminance (0..255) over the centered 60% target region
 * using a fast strided sample for ambient low-light torch detection.
 */
export function measureCenterLuminance(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return 128;
  const xStart = Math.floor(width * 0.2);
  const xEnd = Math.max(xStart + 1, Math.floor(width * 0.8));
  const yStart = Math.floor(height * 0.2);
  const yEnd = Math.max(yStart + 1, Math.floor(height * 0.8));
  const stepX = Math.max(1, Math.floor((xEnd - xStart) / 32));
  const stepY = Math.max(1, Math.floor((yEnd - yStart) / 32));

  let sum = 0;
  let count = 0;
  for (let y = yStart; y < yEnd; y += stepY) {
    const rowOff = y * width;
    for (let x = xStart; x < xEnd; x += stepX) {
      const off = (rowOff + x) * 4;
      sum += 0.2126 * rgba[off] + 0.7152 * rgba[off + 1] + 0.0722 * rgba[off + 2];
      count += 1;
    }
  }
  return count > 0 ? Math.round(sum / count) : 128;
}

function matchesFinderRatio(c0: number, c1: number, c2: number, c3: number, c4: number): boolean {
  const total = c0 + c1 + c2 + c3 + c4;
  if (total < 7) return false;
  const moduleSize = total / 7;
  const maxVariance = moduleSize * 0.55;
  return (
    Math.abs(moduleSize - c0) <= maxVariance
    && Math.abs(moduleSize - c1) <= maxVariance
    && Math.abs(3 * moduleSize - c2) <= 3 * maxVariance
    && Math.abs(moduleSize - c3) <= maxVariance
    && Math.abs(moduleSize - c4) <= maxVariance
  );
}

interface FinderCluster {
  x: number;
  y: number;
  moduleSize: number;
  hits: number;
}

/**
 * Lightweight ISO/IEC 18004 1:1:3:1:1 finder-pattern localizer.
 * Detects distant QR codes BEFORE full module decoding succeeds so Auto-Zoom
 * can immediately magnify the camera lens onto a runner's bib from 1.5-2.5m away.
 */
export function detectQrFinderCandidates(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): NormalizedQrBounds | null {
  if (width < 28 || height < 28 || rgba.length < width * height * 4) return null;

  // Build compact grayscale plane & global adaptive midpoint threshold.
  const totalPixels = width * height;
  const gray = new Uint8Array(totalPixels);
  let minLuma = 255;
  let maxLuma = 0;
  let lumaSum = 0;
  for (let i = 0; i < totalPixels; i += 1) {
    const off = i * 4;
    const l = (rgba[off] * 77 + rgba[off + 1] * 150 + rgba[off + 2] * 29) >> 8;
    gray[i] = l;
    lumaSum += l;
    if (l < minLuma) minLuma = l;
    if (l > maxLuma) maxLuma = l;
  }

  // Reject flat / low-contrast uniform frames quickly.
  if (maxLuma - minLuma < 28) return null;
  const meanLuma = lumaSum / totalPixels;
  const threshold = Math.round((meanLuma + (minLuma + maxLuma) / 2) / 2);

  const isDark = (x: number, y: number): boolean => gray[y * width + x] < threshold;

  const crossCheckVertical = (centerX: number, startY: number, maxCount: number, originalTotal: number): number | null => {
    const cx = Math.round(centerX);
    if (cx < 0 || cx >= width) return null;

    let y = startY;
    let c2Up = 0;
    while (y >= 0 && isDark(cx, y)) { c2Up += 1; y -= 1; }
    if (y < 0) return null;

    let c1 = 0;
    while (y >= 0 && !isDark(cx, y) && c1 <= maxCount) { c1 += 1; y -= 1; }
    if (y < 0 || c1 === 0 || c1 > maxCount) return null;

    let c0 = 0;
    while (y >= 0 && isDark(cx, y) && c0 <= maxCount) { c0 += 1; y -= 1; }
    if (c0 === 0 || c0 > maxCount) return null;

    y = startY + 1;
    let c2Down = 0;
    while (y < height && isDark(cx, y)) { c2Down += 1; y += 1; }
    if (y >= height) return null;

    let c3 = 0;
    while (y < height && !isDark(cx, y) && c3 <= maxCount) { c3 += 1; y += 1; }
    if (y >= height || c3 === 0 || c3 > maxCount) return null;

    let c4 = 0;
    while (y < height && isDark(cx, y) && c4 <= maxCount) { c4 += 1; y += 1; }
    if (c4 === 0 || c4 > maxCount) return null;

    const c2 = c2Up + c2Down;
    const verticalTotal = c0 + c1 + c2 + c3 + c4;
    if (5 * Math.abs(verticalTotal - originalTotal) >= 2 * originalTotal) return null;
    if (!matchesFinderRatio(c0, c1, c2, c3, c4)) return null;

    return y - c4 - c3 - c2 / 2;
  };

  const clusters: FinderCluster[] = [];
  const rowStep = Math.max(1, Math.floor(height / 140));

  for (let y = rowStep; y < height - rowStep; y += rowStep) {
    const counts = [0, 0, 0, 0, 0];
    let state = 0;

    for (let x = 0; x < width; x += 1) {
      if (isDark(x, y)) {
        if ((state & 1) === 1) state += 1;
        counts[state] += 1;
      } else if ((state & 1) === 0) {
        if (state === 4) {
          if (matchesFinderRatio(counts[0], counts[1], counts[2], counts[3], counts[4])) {
            const total = counts[0] + counts[1] + counts[2] + counts[3] + counts[4];
            const centerX = x - counts[4] - counts[3] - counts[2] / 2;
            const centerY = crossCheckVertical(centerX, y, counts[2], total);
            if (centerY !== null) {
              const moduleSize = total / 7;
              let merged = false;
              for (const cluster of clusters) {
                const distLimit = Math.max(4, moduleSize * 2.5);
                if (
                  Math.abs(cluster.x - centerX) <= distLimit
                  && Math.abs(cluster.y - centerY) <= distLimit
                  && Math.abs(cluster.moduleSize - moduleSize) <= Math.max(1.5, moduleSize * 0.5)
                ) {
                  const nextHits = cluster.hits + 1;
                  cluster.x = (cluster.x * cluster.hits + centerX) / nextHits;
                  cluster.y = (cluster.y * cluster.hits + centerY) / nextHits;
                  cluster.moduleSize = (cluster.moduleSize * cluster.hits + moduleSize) / nextHits;
                  cluster.hits = nextHits;
                  merged = true;
                  break;
                }
              }
              if (!merged && clusters.length < 24) {
                clusters.push({ x: centerX, y: centerY, moduleSize, hits: 1 });
              }
            }
          }
          counts[0] = counts[2];
          counts[1] = counts[3];
          counts[2] = counts[4];
          counts[3] = 1;
          counts[4] = 0;
          state = 3;
        } else {
          state += 1;
          counts[state] += 1;
        }
      } else {
        counts[state] += 1;
      }
    }
  }

  if (clusters.length < 2) return null;

  // Sort strongest finder clusters first and match consistent QR module-size constellations.
  clusters.sort((a, b) => b.hits - a.hits);

  let bestGroup: FinderCluster[] = [];
  for (let i = 0; i < clusters.length; i += 1) {
    const anchor = clusters[i];
    const group = [anchor];
    for (let j = 0; j < clusters.length; j += 1) {
      if (i === j) continue;
      const other = clusters[j];
      const modRatio = Math.max(anchor.moduleSize, other.moduleSize) / Math.max(0.5, Math.min(anchor.moduleSize, other.moduleSize));
      if (modRatio > 1.65) continue;
      const dist = Math.hypot(anchor.x - other.x, anchor.y - other.y);
      const avgMod = (anchor.moduleSize + other.moduleSize) / 2;
      if (dist >= avgMod * 5 && dist <= avgMod * 42) {
        group.push(other);
      }
    }
    if (group.length > bestGroup.length) {
      bestGroup = group;
    }
  }

  if (bestGroup.length < 2) return null;

  const topFinders = bestGroup.slice(0, 3);
  const avgModule = topFinders.reduce((sum, item) => sum + item.moduleSize, 0) / topFinders.length;
  const pad = avgModule * 3.5;

  const minX = Math.max(0, Math.min(...topFinders.map((c) => c.x)) - pad);
  const maxX = Math.min(width, Math.max(...topFinders.map((c) => c.x)) + pad);
  const minY = Math.max(0, Math.min(...topFinders.map((c) => c.y)) - pad);
  const maxY = Math.min(height, Math.max(...topFinders.map((c) => c.y)) + pad);

  // If only 2 finders were visible on a single side, square the candidate box to avoid sliver aspect ratio.
  let boxW = maxX - minX;
  let boxH = maxY - minY;
  const side = Math.max(boxW, boxH);
  if (side < 14) return null;
  if (boxW < side * 0.65) boxW = side;
  if (boxH < side * 0.65) boxH = side;

  const clampedX = Math.max(0, Math.min(width - boxW, minX));
  const clampedY = Math.max(0, Math.min(height - boxH, minY));

  return normalizeQrDetectionBounds(
    { boundingBox: { x: clampedX, y: clampedY, width: boxW, height: boxH } },
    width,
    height,
  );
}

export function resolveScannerHudState(params: {
  reticleLocked: boolean;
  candidateDetected: boolean;
  autoZoomEngaged: boolean;
  currentZoom: number;
  fillRatio: number;
  lowLight: boolean;
  torchSupported: boolean;
  torchOn: boolean;
}): ScannerHudState {
  const {
    reticleLocked,
    candidateDetected,
    autoZoomEngaged,
    currentZoom,
    fillRatio,
    lowLight,
    torchSupported,
    torchOn,
  } = params;

  if (reticleLocked) {
    return {
      phase: 'decoded',
      label: 'QR code captured',
      suggestTorch: false,
    };
  }
  if (fillRatio > 0.78) {
    return {
      phase: 'too-close',
      label: 'Move slightly back',
      suggestTorch: false,
    };
  }
  if (candidateDetected || autoZoomEngaged) {
    return {
      phase: 'locking',
      label: currentZoom > 1.05
        ? `QR spotted · Auto-zoom ${currentZoom.toFixed(1)}x`
        : 'QR spotted · Focusing...',
      suggestTorch: false,
    };
  }
  if (lowLight && torchSupported && !torchOn) {
    return {
      phase: 'low-light',
      label: 'Low light detected · Tap flashlight',
      suggestTorch: true,
    };
  }
  return {
    phase: 'searching',
    label: 'Align runner bib QR inside frame',
    suggestTorch: false,
  };
}
