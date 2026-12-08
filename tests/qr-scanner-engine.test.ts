import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOptimalVideoConstraints,
  computeAutoZoomTarget,
  detectQrFinderCandidates,
  mapFramePointsToViewport,
  measureCenterLuminance,
  normalizeQrDetectionBounds,
  resolveScannerHudState,
  scoreVideoInputDevice,
  selectPreferredCameraDevice,
  shouldResetAutoZoom,
} from '../src/lib/qrScannerEngine.ts';

test('selectPreferredCameraDevice picks primary rear lens over front, ultra-wide, macro, and telephoto cameras', () => {
  const devices = [
    { deviceId: 'cam-front', label: 'camera2 1, facing front' },
    { deviceId: 'cam-uw', label: 'camera2 2, facing back ultra-wide 0.5x' },
    { deviceId: 'cam-macro', label: 'Back Macro Camera' },
    { deviceId: 'cam-main', label: 'camera2 0, facing back' },
    { deviceId: 'cam-tele', label: 'Back Telephoto 3x' },
  ];

  const chosen = selectPreferredCameraDevice(devices);
  assert.equal(chosen?.deviceId, 'cam-main');
  assert.ok(scoreVideoInputDevice(devices[3]) > scoreVideoInputDevice(devices[1]));
  assert.ok(scoreVideoInputDevice(devices[3]) > scoreVideoInputDevice(devices[2]));
  assert.ok(scoreVideoInputDevice(devices[3]) > scoreVideoInputDevice(devices[0]));

  // Unlabelled devices should defer to facingMode: environment instead of guessing wrong lens
  assert.equal(selectPreferredCameraDevice([{ deviceId: 'unknown-1', label: '' }]), undefined);
});

test('buildOptimalVideoConstraints requests HD rear feed and exact deviceId when provided', () => {
  const fallback = buildOptimalVideoConstraints();
  assert.deepEqual(fallback.facingMode, { ideal: 'environment' });
  assert.deepEqual(fallback.width, { ideal: 1920, min: 640 });
  assert.deepEqual(fallback.height, { ideal: 1080, min: 480 });

  const explicit = buildOptimalVideoConstraints('cam-main');
  assert.deepEqual(explicit.deviceId, { exact: 'cam-main' });
  assert.equal(explicit.facingMode, undefined);
});

test('normalizeQrDetectionBounds handles both native BarcodeDetector boxes and ZXing-WASM corner positions', () => {
  const fromNative = normalizeQrDetectionBounds(
    {
      boundingBox: { x: 400, y: 200, width: 160, height: 160 },
      cornerPoints: [
        { x: 400, y: 200 },
        { x: 560, y: 200 },
        { x: 560, y: 360 },
        { x: 400, y: 360 },
      ],
    },
    1280,
    720,
  );
  assert.ok(fromNative);
  assert.equal(fromNative.width, 160);
  assert.equal(fromNative.height, 160);
  assert.equal(fromNative.centerX, 480);
  assert.equal(fromNative.centerY, 280);
  // max(160/1280 = 0.125, 160/720 = 0.2222)
  assert.ok(Math.abs(fromNative.fillRatio - 160 / 720) < 0.001);

  const fromZxing = normalizeQrDetectionBounds(
    {
      position: {
        topLeft: { x: 100, y: 120 },
        topRight: { x: 220, y: 110 },
        bottomRight: { x: 230, y: 230 },
        bottomLeft: { x: 110, y: 240 },
      },
    },
    1000,
    1000,
  );
  assert.ok(fromZxing);
  assert.equal(fromZxing.x, 100);
  assert.equal(fromZxing.y, 110);
  assert.equal(fromZxing.width, 130);
  assert.equal(fromZxing.height, 130);
  assert.equal(fromZxing.points.length, 4);
  assert.ok(Math.abs(fromZxing.fillRatio - 0.13) < 0.001);
});

test('computeAutoZoomTarget zooms in smoothly with step damping, clamps to hardware limits, and avoids jitter', () => {
  const distantBounds = normalizeQrDetectionBounds(
    { boundingBox: { x: 580, y: 300, width: 120, height: 120 } },
    1280,
    720,
  )!;

  // fillRatio = 120 / 720 = 0.1667 -> target 0.42 -> desired ~2.52x, smoothly damped on first step (<= 1.7x)
  const step1 = computeAutoZoomTarget({
    bounds: distantBounds,
    currentZoom: 1,
    capabilities: { min: 1, max: 5, step: 0.1 },
  });
  assert.equal(step1.shouldUpdate, true);
  assert.ok(step1.nextZoom >= 1.5 && step1.nextZoom <= 1.75, `expected damped first step ~1.65x, got ${step1.nextZoom}`);

  // Second step from 1.65x with same apparent fillRatio moves further toward target without overshoot
  const step2 = computeAutoZoomTarget({
    bounds: distantBounds,
    currentZoom: step1.nextZoom,
    capabilities: { min: 1, max: 5, step: 0.1 },
  });
  assert.equal(step2.shouldUpdate, true);
  assert.ok(step2.nextZoom > step1.nextZoom && step2.nextZoom <= 2.8, `expected progressive step2, got ${step2.nextZoom}`);

  // Cooldown guard prevents rapid autofocus hunting between zoom steps
  const duringCooldown = computeAutoZoomTarget({
    bounds: distantBounds,
    currentZoom: 1,
    capabilities: { min: 1, max: 5, step: 0.1 },
    lastZoomChangeAtMs: 1000,
    nowMs: 1120,
    zoomCooldownMs: 240,
  });
  assert.equal(duringCooldown.shouldUpdate, false);

  // Already close enough (>= 0.32 fill ratio): hold steady
  const closeBounds = normalizeQrDetectionBounds(
    { boundingBox: { x: 300, y: 150, width: 320, height: 320 } },
    1280,
    720,
  )!;
  const hold = computeAutoZoomTarget({
    bounds: closeBounds,
    currentZoom: 2.0,
    capabilities: { min: 1, max: 5, step: 0.1 },
  });
  assert.equal(hold.shouldUpdate, false);
  assert.equal(hold.nextZoom, 2.0);

  // Respects device max zoom capability when already near ceiling
  const tinyBounds = normalizeQrDetectionBounds(
    { boundingBox: { x: 600, y: 340, width: 36, height: 36 } },
    1280,
    720,
  )!;
  const capped = computeAutoZoomTarget({
    bounds: tinyBounds,
    currentZoom: 2.2,
    capabilities: { min: 1, max: 3, step: 0.5 },
  });
  assert.equal(capped.shouldUpdate, true);
  assert.equal(capped.nextZoom, 3);
});

test('mapFramePointsToViewport aligns object-fit cover video coordinates and digital zoom into SVG overlay space', () => {
  // 1600x800 landscape video rendered inside a 400x400 square cover viewport:
  // scale = max(400/1600, 400/800) = 0.5 -> scaled frame = 800x400 -> offsetX = -200, offsetY = 0
  const mapped = mapFramePointsToViewport({
    points: [
      { x: 800, y: 400 }, // exact frame center -> should map to (200, 200)
      { x: 1000, y: 600 }, // (+200, +200) in frame -> (+100, +100) at 1x -> (300, 300)
    ],
    frameWidth: 1600,
    frameHeight: 800,
    viewWidth: 400,
    viewHeight: 400,
    digitalZoom: 1,
  });
  assert.deepEqual(mapped[0], { x: 200, y: 200 });
  assert.deepEqual(mapped[1], { x: 300, y: 300 });

  // At 2x CSS digital zoom centered at (200, 200), (300, 300) moves to (400, 400)
  const mappedZoomed = mapFramePointsToViewport({
    points: [{ x: 1000, y: 600 }],
    frameWidth: 1600,
    frameHeight: 800,
    viewWidth: 400,
    viewHeight: 400,
    digitalZoom: 2,
  });
  assert.deepEqual(mappedZoomed[0], { x: 400, y: 400 });
});

test('shouldResetAutoZoom resets zoomed camera back to wide 1x after idle period', () => {
  assert.equal(
    shouldResetAutoZoom({ currentZoom: 2.4, baseZoom: 1, lastDetectionAtMs: 1000, nowMs: 2500, idleResetMs: 2600 }),
    false,
  );
  assert.equal(
    shouldResetAutoZoom({ currentZoom: 2.4, baseZoom: 1, lastDetectionAtMs: 1000, nowMs: 3700, idleResetMs: 2600 }),
    true,
  );
  assert.equal(
    shouldResetAutoZoom({ currentZoom: 1.0, baseZoom: 1, lastDetectionAtMs: 1000, nowMs: 9000, idleResetMs: 2600 }),
    false,
  );
});

function drawQrFinderPattern(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  originX: number,
  originY: number,
  modulePx: number,
) {
  // ISO/IEC 18004 7x7 finder pattern: outer black ring (0,6), white ring (1,5), inner 3x3 black core (2..4)
  for (let my = 0; my < 7; my += 1) {
    for (let mx = 0; mx < 7; mx += 1) {
      const isOuter = mx === 0 || mx === 6 || my === 0 || my === 6;
      const isCenter = mx >= 2 && mx <= 4 && my >= 2 && my <= 4;
      const val = isOuter || isCenter ? 15 : 245;
      for (let dy = 0; dy < modulePx; dy += 1) {
        for (let dx = 0; dx < modulePx; dx += 1) {
          const px = originX + mx * modulePx + dx;
          const py = originY + my * modulePx + dy;
          if (px < 0 || py < 0 || px >= width || py >= height) continue;
          const off = (py * width + px) * 4;
          data[off] = val;
          data[off + 1] = val;
          data[off + 2] = val;
          data[off + 3] = 255;
        }
      }
    }
  }
}

test('detectQrFinderCandidates locates distant 1:1:3:1:1 QR finder patterns prior to decode and rejects blank frames', () => {
  const width = 320;
  const height = 240;

  // Blank white frame -> no candidate
  const blank = new Uint8ClampedArray(width * height * 4).fill(240);
  assert.equal(detectQrFinderCandidates(blank, width, height), null);

  // Synthetic distant QR code (21x21 modules at 2px/module = 42x42 px inside 320x240 frame, ~17.5% height)
  const frame = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < frame.length; i += 4) {
    frame[i] = 235;
    frame[i + 1] = 235;
    frame[i + 2] = 235;
    frame[i + 3] = 255;
  }
  const qrX = 135;
  const qrY = 95;
  const m = 2;
  drawQrFinderPattern(frame, width, height, qrX, qrY, m); // top-left
  drawQrFinderPattern(frame, width, height, qrX + 14 * m, qrY, m); // top-right
  drawQrFinderPattern(frame, width, height, qrX, qrY + 14 * m, m); // bottom-left

  const candidate = detectQrFinderCandidates(frame, width, height);
  assert.ok(candidate, 'expected distant 3-finder QR candidate bounding box');
  assert.ok(candidate.x >= qrX - 6 && candidate.x <= qrX + 6, `x=${candidate.x}`);
  assert.ok(candidate.y >= qrY - 6 && candidate.y <= qrY + 6, `y=${candidate.y}`);
  assert.ok(candidate.width >= 34 && candidate.width <= 52, `width=${candidate.width}`);
  assert.ok(candidate.fillRatio > 0.12 && candidate.fillRatio < 0.28, `fillRatio=${candidate.fillRatio}`);
});

test('measureCenterLuminance detects pre-dawn low light vs daylight frames', () => {
  const w = 80;
  const h = 60;
  const dark = new Uint8ClampedArray(w * h * 4);
  const bright = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < dark.length; i += 4) {
    dark[i] = 24;
    dark[i + 1] = 28;
    dark[i + 2] = 32;
    dark[i + 3] = 255;
    bright[i] = 210;
    bright[i + 1] = 205;
    bright[i + 2] = 195;
    bright[i + 3] = 255;
  }
  assert.ok(measureCenterLuminance(dark, w, h) < 40);
  assert.ok(measureCenterLuminance(bright, w, h) > 190);
});

test('resolveScannerHudState produces clear, em-dash-free guidance across scanner states', () => {
  const locked = resolveScannerHudState({
    reticleLocked: true,
    candidateDetected: false,
    autoZoomEngaged: true,
    currentZoom: 2.1,
    fillRatio: 0.45,
    lowLight: false,
    torchSupported: true,
    torchOn: false,
  });
  assert.equal(locked.phase, 'decoded');
  assert.equal(locked.label.includes('\u2014'), false);

  const locking = resolveScannerHudState({
    reticleLocked: false,
    candidateDetected: true,
    autoZoomEngaged: true,
    currentZoom: 1.8,
    fillRatio: 0.16,
    lowLight: false,
    torchSupported: true,
    torchOn: false,
  });
  assert.equal(locking.phase, 'locking');
  assert.ok(locking.label.includes('1.8x'));

  const dark = resolveScannerHudState({
    reticleLocked: false,
    candidateDetected: false,
    autoZoomEngaged: false,
    currentZoom: 1,
    fillRatio: 0,
    lowLight: true,
    torchSupported: true,
    torchOn: false,
  });
  assert.equal(dark.phase, 'low-light');
  assert.equal(dark.suggestTorch, true);
});
