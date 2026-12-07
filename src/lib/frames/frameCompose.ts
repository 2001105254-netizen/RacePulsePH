export interface FrameWindowRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PhotoAdjustState {
  zoom: number;
  offsetX: number;
  offsetY: number;
  rotation: 0 | 90 | 180 | 270;
  fit: 'cover' | 'contain';
}

export interface ComputedPhotoPlacement {
  cx: number;
  cy: number;
  drawW: number;
  drawH: number;
  rotationRad: number;
}

export function createDefaultPhotoAdjust(): PhotoAdjustState {
  return {
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    fit: 'cover',
  };
}

/**
 * Flood-fills from the seed pixel (default center) over dark pixels connected to the center
 * window, knocking out the opaque black center of JPG frames while preserving dark corner logos.
 */
export function knockoutDarkCenter(
  img: { data: Uint8ClampedArray; width: number; height: number },
  opts?: {
    threshold?: number;
    feather?: number;
    seed?: { x: number; y: number };
    mode?: 'dark' | 'light';
  },
): number {
  const { data, width, height } = img;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return 0;

  const mode = opts?.mode ?? 'dark';
  const threshold = opts?.threshold ?? (mode === 'light' ? 215 : 40);
  const feather = Math.max(0, opts?.feather ?? 24);
  const cutoff = mode === 'light' ? Math.max(0, threshold - feather) : threshold + feather;
  const seedX = Math.max(0, Math.min(width - 1, Math.floor(opts?.seed?.x ?? width / 2)));
  const seedY = Math.max(0, Math.min(height - 1, Math.floor(opts?.seed?.y ?? height / 2)));

  const totalPixels = width * height;
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;

  const pixelLuma = (idx: number): number => {
    const off = idx * 4;
    return 0.2126 * data[off] + 0.7152 * data[off + 1] + 0.0722 * data[off + 2];
  };

  const isEligible = (luma: number): boolean =>
    mode === 'light' ? luma >= cutoff : luma <= cutoff;

  const seedIdx = seedY * width + seedX;
  if (!isEligible(pixelLuma(seedIdx))) {
    return 0;
  }

  visited[seedIdx] = 1;
  queue[tail++] = seedIdx;
  let modified = 0;

  while (head < tail) {
    const cur = queue[head++];
    const luma = pixelLuma(cur);
    const off = cur * 4;

    let targetAlpha: number;
    if (mode === 'light') {
      if (luma >= threshold) {
        targetAlpha = 0;
      } else if (feather > 0) {
        targetAlpha = Math.round((255 * (threshold - luma)) / feather);
      } else {
        targetAlpha = 255;
      }
    } else if (luma <= threshold) {
      targetAlpha = 0;
    } else if (feather > 0) {
      targetAlpha = Math.round((255 * (luma - threshold)) / feather);
    } else {
      targetAlpha = 255;
    }

    if (targetAlpha < data[off + 3]) {
      data[off + 3] = targetAlpha;
      modified += 1;
    }

    const x = cur % width;
    const y = (cur - x) / width;

    if (x > 0) {
      const left = cur - 1;
      if (!visited[left] && isEligible(pixelLuma(left))) {
        visited[left] = 1;
        queue[tail++] = left;
      }
    }
    if (x + 1 < width) {
      const right = cur + 1;
      if (!visited[right] && isEligible(pixelLuma(right))) {
        visited[right] = 1;
        queue[tail++] = right;
      }
    }
    if (y > 0) {
      const up = cur - width;
      if (!visited[up] && isEligible(pixelLuma(up))) {
        visited[up] = 1;
        queue[tail++] = up;
      }
    }
    if (y + 1 < height) {
      const down = cur + width;
      if (!visited[down] && isEligible(pixelLuma(down))) {
        visited[down] = 1;
        queue[tail++] = down;
      }
    }
  }

  return modified;
}

export function hasTransparency(data: Uint8ClampedArray, minRatio = 0.01): boolean {
  const total = Math.floor(data.length / 4);
  if (total === 0) return false;
  let transparentCount = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) {
      transparentCount += 1;
    }
  }
  return transparentCount / total >= minRatio;
}

export function findTransparentWindow(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold = 16,
): FrameWindowRect | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  const total = width * height;
  const isTransparent = (idx: number): boolean => data[idx * 4 + 3] < alphaThreshold;

  // 1. Mark all edge-connected transparent pixels (e.g., rounded outer corners) so they don't expand the cutout rect.
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueueBorder = (idx: number) => {
    if (!visited[idx] && isTransparent(idx)) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x += 1) {
    enqueueBorder(x);
    enqueueBorder((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueueBorder(y * width);
    enqueueBorder(y * width + (width - 1));
  }

  while (head < tail) {
    const cur = queue[head++];
    const x = cur % width;
    const y = (cur - x) / width;
    if (x > 0) enqueueBorder(cur - 1);
    if (x + 1 < width) enqueueBorder(cur + 1);
    if (y > 0) enqueueBorder(cur - width);
    if (y + 1 < height) enqueueBorder(cur + width);
  }

  // 2. Find the largest interior transparent connected component.
  let bestCount = 0;
  let bestMinX = width;
  let bestMinY = height;
  let bestMaxX = -1;
  let bestMaxY = -1;

  for (let start = 0; start < total; start += 1) {
    if (visited[start] || !isTransparent(start)) continue;
    head = 0;
    tail = 0;
    visited[start] = 1;
    queue[tail++] = start;

    let compCount = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    while (head < tail) {
      const cur = queue[head++];
      compCount += 1;
      const x = cur % width;
      const y = (cur - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && !visited[cur - 1] && isTransparent(cur - 1)) {
        visited[cur - 1] = 1;
        queue[tail++] = cur - 1;
      }
      if (x + 1 < width && !visited[cur + 1] && isTransparent(cur + 1)) {
        visited[cur + 1] = 1;
        queue[tail++] = cur + 1;
      }
      if (y > 0 && !visited[cur - width] && isTransparent(cur - width)) {
        visited[cur - width] = 1;
        queue[tail++] = cur - width;
      }
      if (y + 1 < height && !visited[cur + width] && isTransparent(cur + width)) {
        visited[cur + width] = 1;
        queue[tail++] = cur + width;
      }
    }

    if (compCount > bestCount) {
      bestCount = compCount;
      bestMinX = minX;
      bestMinY = minY;
      bestMaxX = maxX;
      bestMaxY = maxY;
    }
  }

  if (bestCount / total >= 0.01 && bestMaxX >= bestMinX && bestMaxY >= bestMinY) {
    return {
      x: bestMinX / width,
      y: bestMinY / height,
      w: (bestMaxX - bestMinX + 1) / width,
      h: (bestMaxY - bestMinY + 1) / height,
    };
  }

  // 3. Fallback for open-edge overlay banners whose transparent region touches the canvas border.
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      if (isTransparent(rowOff + x)) {
        count += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (count / total < 0.01 || maxX < minX || maxY < minY) {
    return null;
  }

  return {
    x: minX / width,
    y: minY / height,
    w: (maxX - minX + 1) / width,
    h: (maxY - minY + 1) / height,
  };
}

export function computePhotoPlacement(
  photoW: number,
  photoH: number,
  target: { x: number; y: number; w: number; h: number },
  adjust: PhotoAdjustState,
): ComputedPhotoPlacement {
  const safePhotoW = Math.max(1, photoW);
  const safePhotoH = Math.max(1, photoH);
  const rotated = adjust.rotation === 90 || adjust.rotation === 270;
  const effW = rotated ? safePhotoH : safePhotoW;
  const effH = rotated ? safePhotoW : safePhotoH;

  const baseScale =
    adjust.fit === 'contain'
      ? Math.min(target.w / effW, target.h / effH)
      : Math.max(target.w / effW, target.h / effH);

  const clampedZoom = Math.max(1, Math.min(5, Number.isFinite(adjust.zoom) ? adjust.zoom : 1));
  const clampedOffsetX = Math.max(-1, Math.min(1, Number.isFinite(adjust.offsetX) ? adjust.offsetX : 0));
  const clampedOffsetY = Math.max(-1, Math.min(1, Number.isFinite(adjust.offsetY) ? adjust.offsetY : 0));

  const scale = baseScale * clampedZoom;
  return {
    cx: target.x + target.w / 2 + clampedOffsetX * target.w,
    cy: target.y + target.h / 2 + clampedOffsetY * target.h,
    drawW: safePhotoW * scale,
    drawH: safePhotoH * scale,
    rotationRad: (adjust.rotation * Math.PI) / 180,
  };
}

export function slugifyFileName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'photo';
}

export function filterFramesForRace<
  T extends { raceId: string | null; visibility: string; archived: boolean },
>(frames: readonly T[], raceId: string | null | undefined): T[] {
  if (!raceId) return [];
  return frames.filter(
    (frame) =>
      frame.raceId === raceId &&
      frame.visibility === 'runners' &&
      !frame.archived,
  );
}

/**
 * Returns active runner-visible frames for a race: race-specific frames first,
 * followed by general/built-in frames (`raceId === null`) so runners can always
 * frame photos with official overlays even when a race has no custom frame yet.
 */
export function resolveRunnerFramesForRace<
  T extends { raceId: string | null; visibility: string; archived: boolean },
>(frames: readonly T[], raceId: string | null | undefined): T[] {
  const raceSpecific: T[] = [];
  const general: T[] = [];
  for (const frame of frames) {
    if (frame.visibility !== 'runners' || frame.archived) continue;
    if (raceId && frame.raceId === raceId) {
      raceSpecific.push(frame);
    } else if (frame.raceId === null) {
      general.push(frame);
    }
  }
  return [...raceSpecific, ...general];
}

export function sortFramesForRace<T extends { raceId: string | null }>(
  frames: readonly T[],
  raceId?: string | null,
): T[] {
  if (!raceId) return [...frames];
  const matching: T[] = [];
  const rest: T[] = [];
  for (const frame of frames) {
    if (frame.raceId === raceId) matching.push(frame);
    else rest.push(frame);
  }
  return [...matching, ...rest];
}

export function buildRaceFrameDefaultCaption(input: {
  raceName: string;
  distance?: string;
  finishTime?: string;
}): string {
  const dist = (input.distance || '').trim();
  const finish = (input.finishTime || '').trim();
  const race = input.raceName.trim();
  let raw = '';
  if (finish) {
    raw = `${dist ? `${dist} ` : ''}Finisher · ${finish}`;
  } else {
    raw = `${race}${dist ? ` · ${dist}` : ''}`;
  }
  return raw.replace(/\u2014/g, ', ').trim().slice(0, 60).trim();
}
