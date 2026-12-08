// High-efficiency client-side image compression keeping crisp perceptual quality.
// Prefers WebP (30-45% smaller than JPEG at matched visual fidelity, with alpha
// support), falls back cleanly to JPEG/PNG when WebP encoding is unavailable,
// and uses multi-step high-quality resampling when shrinking large camera photos.

export interface ImageCompressionOptions {
  quality?: number;
  maxBytes?: number;
  minQuality?: number;
  preserveTransparency?: boolean;
  useWebWorker?: boolean;
  maxWidthOrHeight?: number;
}

export function computeContainDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const safeW = Math.max(1, sourceWidth);
  const safeH = Math.max(1, sourceHeight);
  const scale = Math.min(maxWidth / safeW, maxHeight / safeH, 1);
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

export function computeCoverCrop(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const safeW = Math.max(1, sourceWidth);
  const safeH = Math.max(1, sourceHeight);
  const targetRatio = Math.max(1, targetWidth) / Math.max(1, targetHeight);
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

export function choosePreferredImageMime(params: {
  supportsWebp: boolean;
  hasAlpha: boolean;
}): 'image/webp' | 'image/png' | 'image/jpeg' {
  if (params.supportsWebp) return 'image/webp';
  return params.hasAlpha ? 'image/png' : 'image/jpeg';
}

export function buildAdaptiveQualityLadder(startQuality = 0.88, minQuality = 0.80): number[] {
  const top = Math.max(0.5, Math.min(0.95, Number(startQuality) || 0.88));
  const floor = Math.max(0.5, Math.min(top, Number(minQuality) || 0.80));
  const ladder: number[] = [];
  for (let q = top; q >= floor - 0.001; q -= 0.03) {
    const rounded = Math.round(Math.max(floor, q) * 100) / 100;
    if (ladder[ladder.length - 1] !== rounded) {
      ladder.push(rounded);
    }
  }
  if (ladder[ladder.length - 1] !== floor) {
    ladder.push(Math.round(floor * 100) / 100);
  }
  return ladder;
}

let cachedWebpSupport: boolean | null = null;

function browserSupportsWebpEncode(): boolean {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  if (typeof document === 'undefined') {
    cachedWebpSupport = false;
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    cachedWebpSupport = probe.toDataURL('image/webp', 0.88).startsWith('data:image/webp');
  } catch {
    cachedWebpSupport = false;
  }
  return cachedWebpSupport;
}

function canvasHasTransparency(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): boolean {
  try {
    const { width, height } = canvas;
    if (width <= 0 || height <= 0) return false;
    const data = ctx.getImageData(0, 0, width, height).data;
    // Sample every 16th pixel for speed while reliably spotting transparent logos/PNGs.
    for (let i = 3; i < data.length; i += 64) {
      if (data[i] < 250) return true;
    }
  } catch {
    // Tainted or unsupported context; assume opaque.
  }
  return false;
}

function loadFileToImageSource(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file).then(
      (bitmap) => ({
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => {
          try {
            bitmap.close();
          } catch {
            // Already released.
          }
        },
      }),
      () => loadFileViaHtmlImage(file),
    );
  }
  return loadFileViaHtmlImage(file);
}

function loadFileViaHtmlImage(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}> {
  return new Promise((resolve, reject) => {
    const objectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : null;

    const img = new Image();
    img.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load the selected image.'));
    };
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        release: () => {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        },
      });
    };

    if (objectUrl) {
      img.src = objectUrl;
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.onload = () => {
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

function drawHighQualityStepped(
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetWidth: number,
  targetHeight: number,
): HTMLCanvasElement {
  // Multi-step halving downscale prevents aliasing/blur when shrinking 4K phone photos.
  let currentCanvas = document.createElement('canvas');
  let curW = Math.max(targetWidth, Math.round(sw));
  let curH = Math.max(targetHeight, Math.round(sh));

  const needsMultiStep = curW > targetWidth * 2 || curH > targetHeight * 2;
  if (!needsMultiStep) {
    currentCanvas.width = targetWidth;
    currentCanvas.height = targetHeight;
    const ctx = currentCanvas.getContext('2d');
    if (!ctx) throw new Error('Image processing is not supported in this browser.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight);
    return currentCanvas;
  }

  let stepW = Math.max(targetWidth, Math.round(curW * 0.5));
  let stepH = Math.max(targetHeight, Math.round(curH * 0.5));
  currentCanvas.width = stepW;
  currentCanvas.height = stepH;
  const firstCtx = currentCanvas.getContext('2d');
  if (!firstCtx) throw new Error('Image processing is not supported in this browser.');
  firstCtx.imageSmoothingEnabled = true;
  firstCtx.imageSmoothingQuality = 'high';
  firstCtx.drawImage(source, sx, sy, sw, sh, 0, 0, stepW, stepH);

  while (stepW > targetWidth * 1.6 || stepH > targetHeight * 1.6) {
    const nextW = Math.max(targetWidth, Math.round(stepW * 0.5));
    const nextH = Math.max(targetHeight, Math.round(stepH * 0.5));
    const nextCanvas = document.createElement('canvas');
    nextCanvas.width = nextW;
    nextCanvas.height = nextH;
    const nextCtx = nextCanvas.getContext('2d');
    if (!nextCtx) break;
    nextCtx.imageSmoothingEnabled = true;
    nextCtx.imageSmoothingQuality = 'high';
    nextCtx.drawImage(currentCanvas, 0, 0, stepW, stepH, 0, 0, nextW, nextH);
    currentCanvas = nextCanvas;
    stepW = nextW;
    stepH = nextH;
  }

  if (stepW !== targetWidth || stepH !== targetHeight) {
    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = targetWidth;
    finalCanvas.height = targetHeight;
    const finalCtx = finalCanvas.getContext('2d');
    if (!finalCtx) throw new Error('Image processing is not supported in this browser.');
    finalCtx.imageSmoothingEnabled = true;
    finalCtx.imageSmoothingQuality = 'high';
    finalCtx.drawImage(currentCanvas, 0, 0, stepW, stepH, 0, 0, targetWidth, targetHeight);
    return finalCanvas;
  }
  return currentCanvas;
}

function encodeCanvasPerceptuallyLossless(
  canvas: HTMLCanvasElement,
  options: ImageCompressionOptions = {},
): string {
  const ctx = canvas.getContext('2d');
  const preserveTransparency = options.preserveTransparency !== false;
  const hasAlpha = Boolean(preserveTransparency && ctx && canvasHasTransparency(canvas, ctx));
  const mime = choosePreferredImageMime({
    supportsWebp: browserSupportsWebpEncode(),
    hasAlpha,
  });
  const startQuality = options.quality ?? 0.88;
  const minQuality = options.minQuality ?? 0.80;
  const ladder = mime === 'image/png' ? [1] : buildAdaptiveQualityLadder(startQuality, minQuality);

  let best = canvas.toDataURL(mime, ladder[0]);
  if (options.maxBytes && options.maxBytes > 0 && ladder.length > 1) {
    for (let i = 0; i < ladder.length; i += 1) {
      const candidate = i === 0 ? best : canvas.toDataURL(mime, ladder[i]);
      best = candidate;
      const estimatedBytes = Math.ceil((candidate.length * 3) / 4);
      if (estimatedBytes <= options.maxBytes) {
        break;
      }
    }
  }
  return best;
}

// Crops and compresses an image client-side with perceptually lossless WebP-first
// quality (falling back cleanly to JPEG/PNG), keeping Firestore/Storage uploads
// crisp while shrinking payload sizes 60-80% in a non-blocking Web Worker.
let sharedImageWorker: Worker | null = null;
let workerRequestSeq = 0;
const pendingWorkerRequests = new Map<
  number,
  { resolve: (res: { blob: Blob; width: number; height: number; mimeType: string }) => void; reject: (err: Error) => void }
>();

function getOrCreateImageWorker(): Worker | null {
  if (
    typeof Worker === 'undefined'
    || typeof OffscreenCanvas === 'undefined'
    || typeof createImageBitmap !== 'function'
  ) {
    return null;
  }
  if (sharedImageWorker) return sharedImageWorker;
  try {
    const worker = new Worker(new URL('./workers/imageCompressor.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; blob?: Blob; width?: number; height?: number; mimeType?: string; error?: string }>) => {
      const data = event.data;
      const pending = pendingWorkerRequests.get(data.id);
      if (!pending) return;
      pendingWorkerRequests.delete(data.id);
      if (data.ok && data.blob) {
        pending.resolve({
          blob: data.blob,
          width: data.width || 0,
          height: data.height || 0,
          mimeType: data.mimeType || data.blob.type || 'image/webp',
        });
      } else {
        pending.reject(new Error(data.error || 'Worker image compression failed.'));
      }
    };
    worker.onerror = () => {
      for (const pending of pendingWorkerRequests.values()) {
        pending.reject(new Error('Image compression worker crashed.'));
      }
      pendingWorkerRequests.clear();
      sharedImageWorker = null;
    };
    sharedImageWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to encode compressed image.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(blob);
  });
}

async function runWorkerCompression(params: {
  file: Blob;
  mode: 'contain' | 'cover';
  maxWidth: number;
  maxHeight: number;
  options: ImageCompressionOptions;
}): Promise<{ blob: Blob; width: number; height: number; mimeType: string } | null> {
  if (params.options.useWebWorker === false) return null;
  const worker = getOrCreateImageWorker();
  if (!worker) return null;
  const id = ++workerRequestSeq;
  return new Promise((resolve) => {
    pendingWorkerRequests.set(id, {
      resolve: (res) => resolve(res),
      reject: () => resolve(null),
    });
    worker.postMessage({
      id,
      file: params.file,
      mode: params.mode,
      maxWidth: params.maxWidth,
      maxHeight: params.maxHeight,
      quality: params.options.quality ?? 0.85,
      minQuality: params.options.minQuality ?? 0.80,
      ...(params.options.maxBytes ? { maxBytes: params.options.maxBytes } : {}),
      preserveTransparency: params.options.preserveTransparency !== false,
    });
  });
}

export async function compressImageInWorker(
  file: File | Blob,
  options: ImageCompressionOptions = {},
): Promise<{ blob: Blob; dataUrl: string; width: number; height: number; mimeType: string }> {
  const maxDim = Math.max(64, Math.round(options.maxWidthOrHeight ?? 1920));
  const workerRes = await runWorkerCompression({
    file,
    mode: 'contain',
    maxWidth: maxDim,
    maxHeight: maxDim,
    options: { quality: 0.85, ...options },
  });
  if (workerRes) {
    const dataUrl = await blobToDataUrl(workerRes.blob);
    return { ...workerRes, dataUrl };
  }
  const asFile = file instanceof File ? file : new File([file], 'upload.webp', { type: file.type || 'image/jpeg' });
  const dataUrl = await resizeImageToDataUrlContain(asFile, maxDim, maxDim, { quality: 0.85, ...options, useWebWorker: false });
  const blob = dataUrlToImageBlob(dataUrl);
  const loaded = await loadFileToImageSource(asFile);
  try {
    const dims = computeContainDimensions(loaded.width, loaded.height, maxDim, maxDim);
    return { blob, dataUrl, width: dims.width, height: dims.height, mimeType: blob.type };
  } finally {
    loaded.release();
  }
}

export async function resizeImageToDataUrl(
  file: File,
  width: number,
  height: number,
  qualityOrOptions: number | ImageCompressionOptions = 0.88,
): Promise<string> {
  const opts: ImageCompressionOptions = typeof qualityOrOptions === 'number'
    ? { quality: Math.max(0.84, qualityOrOptions) }
    : qualityOrOptions;
  const workerRes = await runWorkerCompression({
    file,
    mode: 'cover',
    maxWidth: width,
    maxHeight: height,
    options: opts,
  });
  if (workerRes) {
    return blobToDataUrl(workerRes.blob);
  }
  const loaded = await loadFileToImageSource(file);
  try {
    const { sx, sy, sw, sh } = computeCoverCrop(loaded.width, loaded.height, width, height);
    const canvas = drawHighQualityStepped(loaded.source, sx, sy, sw, sh, width, height);
    return encodeCanvasPerceptuallyLossless(canvas, opts);
  } finally {
    loaded.release();
  }
}

// Downsizes and compresses an image while preserving every edge of the source artwork.
export async function resizeImageToDataUrlContain(
  file: File,
  maxWidth: number,
  maxHeight: number,
  qualityOrOptions: number | ImageCompressionOptions = 0.88,
): Promise<string> {
  const opts: ImageCompressionOptions = typeof qualityOrOptions === 'number'
    ? { quality: Math.max(0.84, qualityOrOptions) }
    : qualityOrOptions;
  const workerRes = await runWorkerCompression({
    file,
    mode: 'contain',
    maxWidth,
    maxHeight,
    options: opts,
  });
  if (workerRes) {
    return blobToDataUrl(workerRes.blob);
  }
  const loaded = await loadFileToImageSource(file);
  try {
    const { width, height } = computeContainDimensions(loaded.width, loaded.height, maxWidth, maxHeight);
    const canvas = drawHighQualityStepped(loaded.source, 0, 0, loaded.width, loaded.height, width, height);
    return encodeCanvasPerceptuallyLossless(canvas, opts);
  } finally {
    loaded.release();
  }
}

export async function compressImageToBlob(
  file: File,
  maxWidth: number,
  maxHeight: number,
  options: ImageCompressionOptions = {},
): Promise<Blob> {
  const workerRes = await runWorkerCompression({
    file,
    mode: 'contain',
    maxWidth,
    maxHeight,
    options,
  });
  if (workerRes) {
    return workerRes.blob;
  }
  const dataUrl = await resizeImageToDataUrlContain(file, maxWidth, maxHeight, { ...options, useWebWorker: false });
  return dataUrlToImageBlob(dataUrl);
}

const IMAGE_EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

export function imageExtensionForMime(mimeType: string): string {
  return IMAGE_EXTENSION_BY_MIME[mimeType.trim().toLowerCase()] || 'jpg';
}

// Decodes an image data URI directly into a Blob without calling fetch(),
// which avoids CSP connect-src blocks against `data:` URLs on deployed sites.
export function dataUrlToImageBlob(dataUrl: string): Blob {
  const commaIndex = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || commaIndex === -1) {
    throw new Error('The selected race artwork is not a valid image.');
  }
  const header = dataUrl.slice(5, commaIndex);
  const body = dataUrl.slice(commaIndex + 1);
  const isBase64 = /;base64$/i.test(header);
  const mimeType =
    header.replace(/;base64$/i, '').split(';')[0].trim().toLowerCase() || 'image/jpeg';
  if (!(mimeType in IMAGE_EXTENSION_BY_MIME)) {
    throw new Error('The selected race artwork is not a valid image.');
  }
  let bytes: Uint8Array<ArrayBuffer>;
  if (isBase64) {
    const binary = atob(body.replace(/\s+/g, ''));
    bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
  } else {
    const decoded = new TextEncoder().encode(decodeURIComponent(body));
    bytes = new Uint8Array(new ArrayBuffer(decoded.length));
    bytes.set(decoded);
  }
  return new Blob([bytes], { type: mimeType });
}
