export interface ImageCompressorWorkerRequest {
  id: number;
  file: Blob;
  mode: 'contain' | 'cover';
  maxWidth: number;
  maxHeight: number;
  quality: number;
  minQuality: number;
  maxBytes?: number;
  preserveTransparency: boolean;
}

export interface ImageCompressorWorkerResponse {
  id: number;
  ok: boolean;
  blob?: Blob;
  width?: number;
  height?: number;
  mimeType?: string;
  error?: string;
}

function computeContain(srcW: number, srcH: number, maxW: number, maxH: number) {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);
  const scale = Math.min(maxW / safeW, maxH / safeH, 1);
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

function computeCover(srcW: number, srcH: number, targetW: number, targetH: number) {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);
  const targetRatio = Math.max(1, targetW) / Math.max(1, targetH);
  const sourceRatio = safeW / safeH;
  let sx = 0;
  let sy = 0;
  let sw = safeW;
  let sh = safeH;
  if (sourceRatio > targetRatio) {
    sw = safeH * targetRatio;
    sx = (safeW - sw) / 2;
  } else {
    sh = safeW / targetRatio;
    sy = (safeH - sh) / 2;
  }
  return { sx, sy, sw, sh };
}

function buildQualityLadder(startQuality: number, minQuality: number): number[] {
  const top = Math.max(0.5, Math.min(0.95, startQuality || 0.85));
  const floor = Math.max(0.5, Math.min(top, minQuality || 0.80));
  const ladder: number[] = [];
  for (let q = top; q >= floor - 0.001; q -= 0.03) {
    const rounded = Math.round(Math.max(floor, q) * 100) / 100;
    if (ladder[ladder.length - 1] !== rounded) ladder.push(rounded);
  }
  if (ladder[ladder.length - 1] !== floor) {
    ladder.push(Math.round(floor * 100) / 100);
  }
  return ladder;
}

function hasAlphaChannel(canvas: OffscreenCanvas, ctx: OffscreenCanvasRenderingContext2D): boolean {
  try {
    const { width, height } = canvas;
    if (width <= 0 || height <= 0) return false;
    const data = ctx.getImageData(0, 0, width, height).data;
    for (let i = 3; i < data.length; i += 64) {
      if (data[i] < 250) return true;
    }
  } catch {
    // Ignore readback failures
  }
  return false;
}

async function drawSteppedOffscreen(
  bitmap: ImageBitmap,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetW: number,
  targetH: number,
): Promise<OffscreenCanvas> {
  let curW = Math.max(targetW, Math.round(sw));
  let curH = Math.max(targetH, Math.round(sh));

  if (curW <= targetW * 2 && curH <= targetH * 2) {
    const canvas = new OffscreenCanvas(targetW, targetH);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, targetW, targetH);
    return canvas;
  }

  let stepW = Math.max(targetW, Math.round(curW * 0.5));
  let stepH = Math.max(targetH, Math.round(curH * 0.5));
  let current = new OffscreenCanvas(stepW, stepH);
  const firstCtx = current.getContext('2d');
  if (!firstCtx) throw new Error('OffscreenCanvas 2D context unavailable.');
  firstCtx.imageSmoothingEnabled = true;
  firstCtx.imageSmoothingQuality = 'high';
  firstCtx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, stepW, stepH);

  while (stepW > targetW * 1.6 || stepH > targetH * 1.6) {
    const nextW = Math.max(targetW, Math.round(stepW * 0.5));
    const nextH = Math.max(targetH, Math.round(stepH * 0.5));
    const nextCanvas = new OffscreenCanvas(nextW, nextH);
    const nextCtx = nextCanvas.getContext('2d');
    if (!nextCtx) break;
    nextCtx.imageSmoothingEnabled = true;
    nextCtx.imageSmoothingQuality = 'high';
    nextCtx.drawImage(current, 0, 0, stepW, stepH, 0, 0, nextW, nextH);
    current = nextCanvas;
    stepW = nextW;
    stepH = nextH;
  }

  if (stepW !== targetW || stepH !== targetH) {
    const finalCanvas = new OffscreenCanvas(targetW, targetH);
    const finalCtx = finalCanvas.getContext('2d');
    if (!finalCtx) throw new Error('OffscreenCanvas 2D context unavailable.');
    finalCtx.imageSmoothingEnabled = true;
    finalCtx.imageSmoothingQuality = 'high';
    finalCtx.drawImage(current, 0, 0, stepW, stepH, 0, 0, targetW, targetH);
    return finalCanvas;
  }
  return current;
}

self.onmessage = async (event: MessageEvent<ImageCompressorWorkerRequest>) => {
  const req = event.data;
  try {
    const bitmap = await createImageBitmap(req.file, { imageOrientation: 'from-image' });
    try {
      const target = req.mode === 'cover'
        ? { width: req.maxWidth, height: req.maxHeight }
        : computeContain(bitmap.width, bitmap.height, req.maxWidth, req.maxHeight);
      const crop = req.mode === 'cover'
        ? computeCover(bitmap.width, bitmap.height, target.width, target.height)
        : { sx: 0, sy: 0, sw: bitmap.width, sh: bitmap.height };

      const canvas = await drawSteppedOffscreen(
        bitmap,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        target.width,
        target.height,
      );
      const ctx = canvas.getContext('2d');
      const alpha = Boolean(req.preserveTransparency && ctx && hasAlphaChannel(canvas, ctx));

      const ladder = buildQualityLadder(req.quality, req.minQuality);
      let mimeType: 'image/webp' | 'image/png' | 'image/jpeg' = 'image/webp';
      let blob: Blob | null = null;
      try {
        blob = await canvas.convertToBlob({ type: 'image/webp', quality: ladder[0] });
        if (blob.type !== 'image/webp') {
          blob = null;
        }
      } catch {
        blob = null;
      }

      if (!blob) {
        mimeType = alpha ? 'image/png' : 'image/jpeg';
        blob = await canvas.convertToBlob({
          type: mimeType,
          ...(mimeType === 'image/jpeg' ? { quality: ladder[0] } : {}),
        });
      }

      if (req.maxBytes && req.maxBytes > 0 && mimeType !== 'image/png' && blob.size > req.maxBytes && ladder.length > 1) {
        for (let i = 1; i < ladder.length; i += 1) {
          const candidate = await canvas.convertToBlob({ type: mimeType, quality: ladder[i] });
          blob = candidate;
          if (candidate.size <= req.maxBytes) break;
        }
      }

      const response: ImageCompressorWorkerResponse = {
        id: req.id,
        ok: true,
        blob,
        width: target.width,
        height: target.height,
        mimeType: blob.type || mimeType,
      };
      self.postMessage(response);
    } finally {
      bitmap.close();
    }
  } catch (err: unknown) {
    const response: ImageCompressorWorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker image compression failed.',
    };
    self.postMessage(response);
  }
};
