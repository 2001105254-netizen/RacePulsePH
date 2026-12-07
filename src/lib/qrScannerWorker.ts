import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import zxingReaderWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import {
  detectQrFinderCandidates,
  measureCenterLuminance,
  normalizeQrDetectionBounds,
  type NormalizedQrBounds,
} from './qrScannerEngine';

export interface QrWorkerScanRequest {
  id: number;
  bitmap: ImageBitmap;
  includeCenterCropAssist: boolean;
  includeFinderPreDetect: boolean;
  measureLuminance: boolean;
  skipFullZxingDecode: boolean;
}

export interface QrWorkerScanResponse {
  id: number;
  kind: 'decoded' | 'candidate' | 'none';
  rawValue?: string;
  bounds: NormalizedQrBounds | null;
  engine: 'zxing-wasm' | 'finder-11311' | 'none';
  fromCenterCrop: boolean;
  avgLuminance?: number;
}

const ZXING_FAST_LIVE_OPTIONS: ReaderOptions = {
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

const ZXING_ROI_DEEP_OPTIONS: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: false,
  binarizer: 'LocalAverage',
  returnErrors: true,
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

function mapRegionBoundsToFull(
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

const workCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : null;
const workCtx = workCanvas ? workCanvas.getContext('2d', { willReadFrequently: true }) : null;

async function runZxingPass(
  bitmap: ImageBitmap,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxDim: number,
  options: ReaderOptions,
  fromCenterCrop: boolean,
): Promise<{
  kind: 'decoded' | 'candidate' | 'none';
  rawValue?: string;
  bounds: NormalizedQrBounds | null;
  imageData?: ImageData;
  dw: number;
  dh: number;
}> {
  if (!workCanvas || !workCtx || sw <= 0 || sh <= 0) {
    return { kind: 'none', bounds: null, dw: 0, dh: 0 };
  }
  ensureZxingConfigured();
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  if (workCanvas.width !== dw || workCanvas.height !== dh) {
    workCanvas.width = dw;
    workCanvas.height = dh;
  }
  workCtx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
  const imageData = workCtx.getImageData(0, 0, dw, dh);
  const results = await readBarcodes(imageData, options);

  const validHit = results.find((item) => item.isValid && item.text.trim());
  if (validHit) {
    const localBounds = normalizeQrDetectionBounds({ position: validHit.position }, dw, dh);
    return {
      kind: 'decoded',
      rawValue: validHit.text.trim(),
      bounds: mapRegionBoundsToFull(localBounds, sx, sy, sw / dw, sh / dh, bitmap.width, bitmap.height),
      imageData,
      dw,
      dh,
    };
  }

  // returnErrors: true surfaces located-but-unreadable QR positions so Auto-Zoom engages before full decode.
  const partialHit = results.find((item) => item.position);
  if (partialHit?.position) {
    const localBounds = normalizeQrDetectionBounds({ position: partialHit.position }, dw, dh);
    const fullBounds = mapRegionBoundsToFull(localBounds, sx, sy, sw / dw, sh / dh, bitmap.width, bitmap.height);
    if (fullBounds) {
      return {
        kind: 'candidate',
        bounds: fullBounds,
        imageData,
        dw,
        dh,
      };
    }
  }

  return { kind: 'none', bounds: null, imageData, dw, dh };
}

function runFinderAndLumaPass(
  bitmap: ImageBitmap,
  includeFinderPreDetect: boolean,
  measureLuminance: boolean,
): { bounds: NormalizedQrBounds | null; avgLuminance?: number } {
  if (!workCanvas || !workCtx) return { bounds: null };
  const scale = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height));
  const dw = Math.max(32, Math.round(bitmap.width * scale));
  const dh = Math.max(32, Math.round(bitmap.height * scale));
  if (workCanvas.width !== dw || workCanvas.height !== dh) {
    workCanvas.width = dw;
    workCanvas.height = dh;
  }
  workCtx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, 0, 0, dw, dh);
  const smallData = workCtx.getImageData(0, 0, dw, dh);
  const avgLuminance = measureLuminance ? measureCenterLuminance(smallData.data, dw, dh) : undefined;

  if (!includeFinderPreDetect) {
    return { bounds: null, avgLuminance };
  }

  const localBounds = detectQrFinderCandidates(smallData.data, dw, dh);
  const fullBounds = mapRegionBoundsToFull(
    localBounds,
    0,
    0,
    bitmap.width / dw,
    bitmap.height / dh,
    bitmap.width,
    bitmap.height,
  );
  return { bounds: fullBounds, avgLuminance };
}

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<QrWorkerScanRequest>) => void) | null;
  postMessage: (message: QrWorkerScanResponse) => void;
};

workerScope.onmessage = async (event: MessageEvent<QrWorkerScanRequest>) => {
  const {
    id,
    bitmap,
    includeCenterCropAssist,
    includeFinderPreDetect,
    measureLuminance,
    skipFullZxingDecode,
  } = event.data;

  try {
    let avgLuminance: number | undefined;

    if (!skipFullZxingDecode) {
      const fullRes = await runZxingPass(
        bitmap,
        0,
        0,
        bitmap.width,
        bitmap.height,
        840,
        ZXING_FAST_LIVE_OPTIONS,
        false,
      );
      if (measureLuminance && fullRes.imageData) {
        avgLuminance = measureCenterLuminance(fullRes.imageData.data, fullRes.dw, fullRes.dh);
      }
      if (fullRes.kind !== 'none') {
        workerScope.postMessage({
          id,
          kind: fullRes.kind,
          rawValue: fullRes.rawValue,
          bounds: fullRes.bounds,
          engine: 'zxing-wasm',
          fromCenterCrop: false,
          avgLuminance,
        });
        return;
      }
    }

    if (includeCenterCropAssist) {
      const cropW = Math.round(bitmap.width * 0.52);
      const cropH = Math.round(bitmap.height * 0.52);
      const cropX = Math.round((bitmap.width - cropW) / 2);
      const cropY = Math.round((bitmap.height - cropH) / 2);
      const cropRes = await runZxingPass(
        bitmap,
        cropX,
        cropY,
        cropW,
        cropH,
        720,
        ZXING_ROI_DEEP_OPTIONS,
        true,
      );
      if (cropRes.kind !== 'none') {
        workerScope.postMessage({
          id,
          kind: cropRes.kind,
          rawValue: cropRes.rawValue,
          bounds: cropRes.bounds,
          engine: 'zxing-wasm',
          fromCenterCrop: true,
          avgLuminance,
        });
        return;
      }
    }

    if (includeFinderPreDetect || (measureLuminance && avgLuminance === undefined)) {
      const pre = runFinderAndLumaPass(
        bitmap,
        includeFinderPreDetect,
        measureLuminance && avgLuminance === undefined,
      );
      if (pre.avgLuminance !== undefined) avgLuminance = pre.avgLuminance;
      if (pre.bounds) {
        workerScope.postMessage({
          id,
          kind: 'candidate',
          bounds: pre.bounds,
          engine: 'finder-11311',
          fromCenterCrop: false,
          avgLuminance,
        });
        return;
      }
    }

    workerScope.postMessage({
      id,
      kind: 'none',
      bounds: null,
      engine: 'none',
      fromCenterCrop: false,
      avgLuminance,
    });
  } catch {
    workerScope.postMessage({
      id,
      kind: 'none',
      bounds: null,
      engine: 'none',
      fromCenterCrop: false,
    });
  } finally {
    try {
      bitmap.close();
    } catch {
      // Bitmap already closed
    }
  }
};
