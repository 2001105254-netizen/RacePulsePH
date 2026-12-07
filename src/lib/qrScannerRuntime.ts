import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import zxingReaderWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import {
  detectQrFinderCandidates,
  measureCenterLuminance,
  normalizeQrDetectionBounds,
  type NormalizedQrBounds,
} from './qrScannerEngine';
import type { QrWorkerScanRequest, QrWorkerScanResponse } from './qrScannerWorker';

export interface QrDetectionResult {
  kind: 'decoded' | 'candidate';
  rawValue?: string;
  bounds: NormalizedQrBounds | null;
  engine: 'native' | 'zxing-wasm' | 'finder-11311';
  fromCenterCrop: boolean;
  avgLuminance?: number;
}

export interface QrFrameScanOutcome {
  detection: QrDetectionResult | null;
  avgLuminance?: number;
}

interface NativeDetectedBarcode {
  rawValue?: string;
  boundingBox?: { x: number; y: number; width: number; height: number };
  cornerPoints?: Array<{ x: number; y: number }>;
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<NativeDetectedBarcode[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

const ZXING_FALLBACK_LIVE_OPTIONS: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: false,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  downscaleThreshold: 720,
  downscaleFactor: 2,
  binarizer: 'LocalAverage',
  returnErrors: true,
  maxNumberOfSymbols: 1,
};

const ZXING_FILE_LOCAL_OPTIONS: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  downscaleThreshold: 960,
  downscaleFactor: 2,
  tryDenoise: true,
  binarizer: 'LocalAverage',
  maxNumberOfSymbols: 1,
};

const ZXING_FILE_GLOBAL_OPTIONS: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  binarizer: 'GlobalHistogram',
  maxNumberOfSymbols: 1,
};

let zxingPrepared = false;

function ensureZxingConfigured(): void {
  if (zxingPrepared) return;
  zxingPrepared = true;
  prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) => {
        if (path.endsWith('.wasm')) return zxingReaderWasmUrl;
        return `${prefix}${path}`;
      },
    },
  });
}

let cachedNativeSupportPromise: Promise<boolean> | null = null;

async function isNativeBarcodeDetectorAvailable(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorConstructor }).BarcodeDetector;
  if (!ctor) return false;
  if (!cachedNativeSupportPromise) {
    cachedNativeSupportPromise = (async () => {
      try {
        if (typeof ctor.getSupportedFormats === 'function') {
          const formats = await ctor.getSupportedFormats();
          return Array.isArray(formats) && formats.includes('qr_code');
        }
        return true;
      } catch {
        return false;
      }
    })();
  }
  return cachedNativeSupportPromise;
}

function createNativeDetector(): NativeBarcodeDetector | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorConstructor }).BarcodeDetector;
  if (!ctor) return null;
  try {
    return new ctor({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

function offsetBounds(
  bounds: NormalizedQrBounds | null,
  offsetX: number,
  offsetY: number,
  scaleX: number,
  scaleY: number,
  fullWidth: number,
  fullHeight: number,
): NormalizedQrBounds | null {
  if (!bounds) return null;
  const mappedPoints = bounds.points.map((pt) => ({
    x: offsetX + pt.x * scaleX,
    y: offsetY + pt.y * scaleY,
  }));
  const xs = mappedPoints.map((pt) => pt.x);
  const ys = mappedPoints.map((pt) => pt.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  return {
    x: minX,
    y: minY,
    width,
    height,
    centerX: minX + width / 2,
    centerY: minY + height / 2,
    fillRatio: Math.min(1, Math.max(width / fullWidth, height / fullHeight)),
    points: mappedPoints,
  };
}

export interface QrLiveScannerSession {
  readonly engineName: 'native' | 'zxing-wasm';
  readonly offMainThread: boolean;
  detectFromVideo: (
    video: HTMLVideoElement,
    options: {
      includeCenterCropAssist: boolean;
      includeFinderPreDetect: boolean;
      measureLuminance: boolean;
    },
  ) => Promise<QrFrameScanOutcome>;
  dispose: () => void;
}

export async function createQrLiveScannerSession(): Promise<QrLiveScannerSession> {
  const nativeSupported = await isNativeBarcodeDetectorAvailable();
  const nativeDetector = nativeSupported ? createNativeDetector() : null;

  // Spawn dedicated ES module Web Worker when OffscreenCanvas + createImageBitmap are supported.
  let worker: Worker | null = null;
  let workerSeq = 0;
  const pendingWorkerCalls = new Map<number, (response: QrWorkerScanResponse) => void>();

  const supportsWorkerPipeline =
    typeof Worker !== 'undefined'
    && typeof OffscreenCanvas !== 'undefined'
    && typeof createImageBitmap === 'function';

  if (supportsWorkerPipeline) {
    try {
      worker = new Worker(new URL('./qrScannerWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<QrWorkerScanResponse>) => {
        const resolver = pendingWorkerCalls.get(event.data.id);
        if (resolver) {
          pendingWorkerCalls.delete(event.data.id);
          resolver(event.data);
        }
      };
      worker.onerror = () => {
        for (const resolver of pendingWorkerCalls.values()) {
          resolver({ id: -1, kind: 'none', bounds: null, engine: 'none', fromCenterCrop: false });
        }
        pendingWorkerCalls.clear();
        worker?.terminate();
        worker = null;
      };
    } catch {
      worker = null;
    }
  }

  if (!nativeDetector && !worker) {
    ensureZxingConfigured();
  }

  const fallbackCanvas = document.createElement('canvas');
  const fallbackCtx = fallbackCanvas.getContext('2d', { willReadFrequently: true });

  const runWorkerScan = async (
    video: HTMLVideoElement,
    params: {
      includeCenterCropAssist: boolean;
      includeFinderPreDetect: boolean;
      measureLuminance: boolean;
      skipFullZxingDecode: boolean;
    },
  ): Promise<QrFrameScanOutcome> => {
    if (!worker) return { detection: null };
    const bitmap = await createImageBitmap(video);
    const id = ++workerSeq;

    const response = await new Promise<QrWorkerScanResponse>((resolve) => {
      pendingWorkerCalls.set(id, resolve);
      const payload: QrWorkerScanRequest = {
        id,
        bitmap,
        includeCenterCropAssist: params.includeCenterCropAssist,
        includeFinderPreDetect: params.includeFinderPreDetect,
        measureLuminance: params.measureLuminance,
        skipFullZxingDecode: params.skipFullZxingDecode,
      };
      worker!.postMessage(payload, [bitmap]);
    });

    if (response.kind === 'none' || response.engine === 'none') {
      return { detection: null, avgLuminance: response.avgLuminance };
    }

    return {
      detection: {
        kind: response.kind,
        rawValue: response.rawValue,
        bounds: response.bounds,
        engine: response.engine,
        fromCenterCrop: response.fromCenterCrop,
        avgLuminance: response.avgLuminance,
      },
      avgLuminance: response.avgLuminance,
    };
  };

  const runMainThreadFallback = async (
    video: HTMLVideoElement,
    params: {
      includeCenterCropAssist: boolean;
      includeFinderPreDetect: boolean;
      measureLuminance: boolean;
      skipFullZxingDecode: boolean;
    },
  ): Promise<QrFrameScanOutcome> => {
    if (!fallbackCtx) return { detection: null };
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let avgLuminance: number | undefined;

    if (!params.skipFullZxingDecode) {
      ensureZxingConfigured();
      const scale = Math.min(1, 840 / Math.max(vw, vh));
      const dw = Math.max(1, Math.round(vw * scale));
      const dh = Math.max(1, Math.round(vh * scale));
      if (fallbackCanvas.width !== dw || fallbackCanvas.height !== dh) {
        fallbackCanvas.width = dw;
        fallbackCanvas.height = dh;
      }
      fallbackCtx.drawImage(video, 0, 0, vw, vh, 0, 0, dw, dh);
      const imageData = fallbackCtx.getImageData(0, 0, dw, dh);
      if (params.measureLuminance) {
        avgLuminance = measureCenterLuminance(imageData.data, dw, dh);
      }
      const results = await readBarcodes(imageData, ZXING_FALLBACK_LIVE_OPTIONS);
      const hit = results.find((item) => item.isValid && item.text.trim());
      if (hit) {
        const localBounds = normalizeQrDetectionBounds({ position: hit.position }, dw, dh);
        return {
          detection: {
            kind: 'decoded',
            rawValue: hit.text.trim(),
            bounds: offsetBounds(localBounds, 0, 0, vw / dw, vh / dh, vw, vh),
            engine: 'zxing-wasm',
            fromCenterCrop: false,
            avgLuminance,
          },
          avgLuminance,
        };
      }
      const partial = results.find((item) => item.position);
      if (partial?.position) {
        const localBounds = normalizeQrDetectionBounds({ position: partial.position }, dw, dh);
        return {
          detection: {
            kind: 'candidate',
            bounds: offsetBounds(localBounds, 0, 0, vw / dw, vh / dh, vw, vh),
            engine: 'zxing-wasm',
            fromCenterCrop: false,
            avgLuminance,
          },
          avgLuminance,
        };
      }
    }

    if (params.includeFinderPreDetect || (params.measureLuminance && avgLuminance === undefined)) {
      const scale = Math.min(1, 320 / Math.max(vw, vh));
      const dw = Math.max(32, Math.round(vw * scale));
      const dh = Math.max(32, Math.round(vh * scale));
      if (fallbackCanvas.width !== dw || fallbackCanvas.height !== dh) {
        fallbackCanvas.width = dw;
        fallbackCanvas.height = dh;
      }
      fallbackCtx.drawImage(video, 0, 0, vw, vh, 0, 0, dw, dh);
      const smallData = fallbackCtx.getImageData(0, 0, dw, dh);
      if (params.measureLuminance && avgLuminance === undefined) {
        avgLuminance = measureCenterLuminance(smallData.data, dw, dh);
      }
      if (params.includeFinderPreDetect) {
        const localBounds = detectQrFinderCandidates(smallData.data, dw, dh);
        if (localBounds) {
          return {
            detection: {
              kind: 'candidate',
              bounds: offsetBounds(localBounds, 0, 0, vw / dw, vh / dh, vw, vh),
              engine: 'finder-11311',
              fromCenterCrop: false,
              avgLuminance,
            },
            avgLuminance,
          };
        }
      }
    }

    return { detection: null, avgLuminance };
  };

  return {
    engineName: nativeDetector ? 'native' : 'zxing-wasm',
    offMainThread: Boolean(worker),
    detectFromVideo: async (video, options) => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return { detection: null };

      // 1. Primary ultra-fast GPU native BarcodeDetector pass (~2-5ms)
      if (nativeDetector) {
        try {
          const detected = await nativeDetector.detect(video);
          const hit = detected.find((item) => typeof item.rawValue === 'string' && item.rawValue.trim());
          if (hit?.rawValue) {
            const bounds = normalizeQrDetectionBounds(
              { boundingBox: hit.boundingBox, cornerPoints: hit.cornerPoints },
              vw,
              vh,
            );
            return {
              detection: {
                kind: 'decoded',
                rawValue: hit.rawValue.trim(),
                bounds,
                engine: 'native',
                fromCenterCrop: false,
              },
            };
          }
        } catch {
          // Transient video frame read issue; continue cleanly to worker/WASM pass
        }
      }

      // 2. Off-main-thread Web Worker (or fallback) for:
      //    - Full WASM decode (when BarcodeDetector absent)
      //    - High-res centered ROI crop assist (distant runner bibs)
      //    - Pre-decode candidate detection (zxing returnErrors + ISO 18004 1:1:3:1:1 finder patterns)
      //    - Ambient center-frame luminance metering for smart flashlight prompt
      const needsSecondaryPass =
        !nativeDetector
        || options.includeCenterCropAssist
        || options.includeFinderPreDetect
        || options.measureLuminance;

      if (!needsSecondaryPass) {
        return { detection: null };
      }

      const passParams = {
        includeCenterCropAssist: options.includeCenterCropAssist,
        includeFinderPreDetect: options.includeFinderPreDetect,
        measureLuminance: options.measureLuminance,
        skipFullZxingDecode: Boolean(nativeDetector),
      };

      if (worker) {
        return runWorkerScan(video, passParams);
      }
      return runMainThreadFallback(video, passParams);
    },
    dispose: () => {
      if (worker) {
        for (const resolver of pendingWorkerCalls.values()) {
          resolver({ id: -1, kind: 'none', bounds: null, engine: 'none', fromCenterCrop: false });
        }
        pendingWorkerCalls.clear();
        worker.terminate();
        worker = null;
      }
      fallbackCanvas.width = 0;
      fallbackCanvas.height = 0;
    },
  };
}

async function decodeFileToCanvas(file: File, maxEdge = 1920): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      try {
        const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return canvas;
      } finally {
        bitmap.close();
      }
    } catch {
      // Fall back to HTMLImageElement for browsers lacking createImageBitmap options
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image.'));
      el.src = objectUrl;
    });
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  const canvas = await decodeFileToCanvas(file, 1920);
  try {
    const nativeSupported = await isNativeBarcodeDetectorAvailable();
    if (nativeSupported) {
      const detector = createNativeDetector();
      if (detector) {
        try {
          const detected = await detector.detect(canvas);
          const hit = detected.find((item) => typeof item.rawValue === 'string' && item.rawValue.trim());
          if (hit?.rawValue) return hit.rawValue.trim();
        } catch {
          // Continue to zxing-wasm
        }
      }
    }

    ensureZxingConfigured();
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    // Try LocalAverage + morphological denoise first (best for shadows/crumpled bibs).
    const localResults = await readBarcodes(imageData, ZXING_FILE_LOCAL_OPTIONS);
    const localHit = localResults.find((item) => item.isValid && item.text.trim());
    if (localHit) return localHit.text.trim();

    // Fallback to GlobalHistogram binarizer for high-glare / backlit phone screens.
    const globalResults = await readBarcodes(imageData, ZXING_FILE_GLOBAL_OPTIONS);
    const globalHit = globalResults.find((item) => item.isValid && item.text.trim());
    return globalHit ? globalHit.text.trim() : null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function playQrScanFeedback(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(35);
    }
  } catch {
    // Vibration unavailable or blocked
  }
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046, ctx.currentTime);
    osc.frequency.setValueAtTime(1318, ctx.currentTime + 0.055);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.13);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
    osc.onended = () => { void ctx.close().catch(() => undefined); };
  } catch {
    // Audio playback blocked without user gesture
  }
}
