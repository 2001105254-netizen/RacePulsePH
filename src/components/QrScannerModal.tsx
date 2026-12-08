import React, { useCallback, useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Flashlight,
  FlashlightOff,
  Focus,
  Image as ImageIcon,
  Keyboard,
  RefreshCw,
  ShieldAlert,
  SwitchCamera,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  buildOptimalVideoConstraints,
  computeAutoZoomTarget,
  mapFramePointsToViewport,
  resolveScannerHudState,
  selectPreferredCameraDevice,
  shouldResetAutoZoom,
  type QrPoint,
  type ZoomCapabilities,
} from '../lib/qrScannerEngine';
import {
  createQrLiveScannerSession,
  decodeQrFromImageFile,
  playQrScanFeedback,
  type QrLiveScannerSession,
} from '../lib/qrScannerRuntime';
import DialogSurface from './ui/DialogSurface';

interface QrScannerModalProps {
  onClose: () => void;
  onScanSuccess: (text: string) => Promise<boolean>;
  successMessage: string;
  errorMessage: string;
  title?: string;
  subtitle?: string;
  instructions?: string;
  manualPlaceholder?: string;
}

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
  focusMode?: string[];
}

const DIGITAL_FALLBACK_CAPS: ZoomCapabilities = { min: 1, max: 3, step: 0.1 };
const MIN_SCAN_INTERVAL_MS = 65;
const DUPLICATE_SCAN_COOLDOWN_MS = 2200;
const AUTO_ZOOM_IDLE_RESET_MS = 2600;
const RETICLE_FADE_MS = 480;
const LOW_LIGHT_LUMA_THRESHOLD = 52;
const LOW_LIGHT_SUSTAIN_MS = 1600;

export default function QrScannerModal({
  onClose,
  onScanSuccess,
  successMessage,
  errorMessage,
  title = 'Live QR Scanner',
  subtitle = 'READY TO SCAN',
  instructions = 'Point your camera at the QR code. Auto-zoom magnifies distant runner bibs automatically.',
  manualPlaceholder = 'Paste race link or QR text (e.g. RPCHIPv1|...)',
}: QrScannerModalProps) {
  const maskId = useId();
  const [cameraActive, setCameraActive] = useState(false);
  const [permissionError, setPermissionError] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [scannerAttempt, setScannerAttempt] = useState(0);
  const [localFileError, setLocalFileError] = useState('');
  const [scanningFile, setScanningFile] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualValue, setManualValue] = useState('');
  const [submittingManual, setSubmittingManual] = useState(false);

  const [engineBadge, setEngineBadge] = useState('');
  const [autoZoomEnabled, setAutoZoomEnabled] = useState(true);
  const [hardwareZoomCaps, setHardwareZoomCaps] = useState<ZoomCapabilities | null>(null);
  const [currentZoom, setCurrentZoom] = useState(1);
  const [autoZoomEngaged, setAutoZoomEngaged] = useState(false);
  const [lowLightDetected, setLowLightDetected] = useState(false);

  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string>('');

  const [reticlePoints, setReticlePoints] = useState<QrPoint[]>([]);
  const [reticleLocked, setReticleLocked] = useState(false);
  const [candidateDetected, setCandidateDetected] = useState(false);
  const [lastFillRatio, setLastFillRatio] = useState(0);
  const [srAnnouncement, setSrAnnouncement] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const sessionRef = useRef<QrLiveScannerSession | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);

  const onScanSuccessRef = useRef(onScanSuccess);
  onScanSuccessRef.current = onScanSuccess;

  const autoZoomEnabledRef = useRef(autoZoomEnabled);
  autoZoomEnabledRef.current = autoZoomEnabled;

  const hardwareZoomCapsRef = useRef<ZoomCapabilities | null>(hardwareZoomCaps);
  hardwareZoomCapsRef.current = hardwareZoomCaps;

  const currentZoomRef = useRef(currentZoom);
  currentZoomRef.current = currentZoom;

  const inFlightCallbackRef = useRef(false);
  const lastScannedRef = useRef<{ code: string; at: number } | null>(null);
  const lastDetectionAtRef = useRef<number>(0);
  const lastZoomChangeAtRef = useRef<number>(0);
  const lowLightSinceRef = useRef<number>(0);
  const preferredSwitchDoneRef = useRef(false);

  // Touch pinch-to-zoom & double-tap zoom tracking on viewfinder
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const lastTapAtRef = useRef<number>(0);

  const effectiveZoomCaps = hardwareZoomCaps || DIGITAL_FALLBACK_CAPS;
  const usesDigitalZoom = !hardwareZoomCaps;

  const applyZoomLevel = useCallback(async (nextZoom: number, fromAutoZoom: boolean) => {
    const caps = hardwareZoomCapsRef.current || DIGITAL_FALLBACK_CAPS;
    const clamped = Number(Math.min(caps.max, Math.max(caps.min, nextZoom)).toFixed(2));
    currentZoomRef.current = clamped;
    lastZoomChangeAtRef.current = performance.now();
    setCurrentZoom(clamped);
    setAutoZoomEngaged(fromAutoZoom && clamped > caps.min + 0.05);

    const track = trackRef.current;
    if (track && hardwareZoomCapsRef.current) {
      try {
        await track.applyConstraints({
          advanced: [{ zoom: clamped } as MediaTrackConstraintSet],
        });
      } catch {
        // Ignore transient camera driver constraint rejection mid-focus
      }
    }
  }, []);

  const stopMediaStream = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Track already stopped
        }
      }
      streamRef.current = null;
    }
    trackRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (manualOpen) {
      window.setTimeout(() => manualInputRef.current?.focus(), 60);
    }
  }, [manualOpen]);

  useEffect(() => {
    let cancelled = false;
    let frameHandle = 0;
    let usingVfc = false;
    let decodingFrame = false;
    let lastScanAt = 0;
    let frameCounter = 0;

    const startCamera = async () => {
      setCameraActive(false);
      setPermissionError(false);
      setCameraError('');
      setTorchOn(false);
      setLowLightDetected(false);
      lowLightSinceRef.current = 0;
      setReticlePoints([]);
      setReticleLocked(false);
      setCandidateDetected(false);
      setLastFillRatio(0);

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraError('Live camera feed is unavailable on this device. Use Camera Photo or Gallery below.');
        return;
      }

      try {
        const constraints: MediaStreamConstraints = {
          audio: false,
          video: buildOptimalVideoConstraints(activeDeviceId || undefined),
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const videoTrack = stream.getVideoTracks()[0] || null;
        trackRef.current = videoTrack;

        // Enumerate devices post-permission to select the sharpest primary rear lens.
        try {
          const allDevices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
          if (!cancelled) {
            setCameras(videoInputs);
            const currentId = videoTrack?.getSettings?.().deviceId || activeDeviceId;
            if (!activeDeviceId && !preferredSwitchDoneRef.current && videoInputs.length > 1) {
              const preferred = selectPreferredCameraDevice(videoInputs);
              if (preferred && preferred.deviceId && preferred.deviceId !== currentId) {
                preferredSwitchDoneRef.current = true;
                stopMediaStream();
                setActiveDeviceId(preferred.deviceId);
                return;
              }
            }
            if (currentId && !activeDeviceId) {
              setActiveDeviceId(currentId);
            }
          }
        } catch {
          // Optional on restricted webviews
        }

        // Apply continuous autofocus + inspect hardware zoom & torch capabilities.
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          const caps = videoTrack.getCapabilities() as ExtendedTrackCapabilities;
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            void videoTrack
              .applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
              .catch(() => undefined);
          }

          if (caps.zoom && Number.isFinite(caps.zoom.min) && Number.isFinite(caps.zoom.max) && caps.zoom.max > caps.zoom.min) {
            const zoomCaps: ZoomCapabilities = {
              min: caps.zoom.min,
              max: caps.zoom.max,
              step: caps.zoom.step || 0.1,
            };
            hardwareZoomCapsRef.current = zoomCaps;
            setHardwareZoomCaps(zoomCaps);
            const initialZoom = Math.max(zoomCaps.min, Math.min(zoomCaps.max, 1));
            currentZoomRef.current = initialZoom;
            setCurrentZoom(initialZoom);
          } else {
            hardwareZoomCapsRef.current = null;
            setHardwareZoomCaps(null);
            currentZoomRef.current = 1;
            setCurrentZoom(1);
          }

          setTorchSupported(Boolean(caps.torch));
        } else {
          hardwareZoomCapsRef.current = null;
          setHardwareZoomCaps(null);
          setTorchSupported(false);
          currentZoomRef.current = 1;
          setCurrentZoom(1);
        }

        const videoEl = videoRef.current;
        if (!videoEl) return;
        videoEl.srcObject = stream;
        await videoEl.play();
        if (cancelled) return;

        const session = await createQrLiveScannerSession();
        if (cancelled) {
          session.dispose();
          return;
        }
        sessionRef.current = session;
        setEngineBadge(
          session.engineName === 'native'
            ? session.offMainThread ? 'Native GPU + Worker' : 'Native GPU'
            : session.offMainThread ? 'ZXing WASM Worker' : 'ZXing WASM',
        );
        setCameraActive(true);
        setSrAnnouncement('QR camera active. Point camera at a runner bib QR code.');

        const scheduleNextFrame = (cb: (now: number) => void) => {
          const v = videoRef.current;
          if (v && typeof v.requestVideoFrameCallback === 'function') {
            usingVfc = true;
            frameHandle = v.requestVideoFrameCallback((ts) => cb(ts));
          } else {
            usingVfc = false;
            frameHandle = window.requestAnimationFrame(cb);
          }
        };

        const tick = (now: number) => {
          if (cancelled) return;
          scheduleNextFrame(tick);

          const video = videoRef.current;
          const activeSession = sessionRef.current;
          if (!video || !activeSession || video.readyState < 2 || decodingFrame) return;

          if (lastDetectionAtRef.current > 0 && now - lastDetectionAtRef.current > RETICLE_FADE_MS) {
            setReticlePoints((prev) => (prev.length > 0 ? [] : prev));
            setReticleLocked(false);
            setCandidateDetected(false);
            setLastFillRatio(0);
          }

          // Smoothly glide back to wide 1x after runner steps away.
          if (autoZoomEnabledRef.current && lastDetectionAtRef.current > 0) {
            const caps = hardwareZoomCapsRef.current || DIGITAL_FALLBACK_CAPS;
            if (
              shouldResetAutoZoom({
                currentZoom: currentZoomRef.current,
                baseZoom: caps.min,
                lastDetectionAtMs: lastDetectionAtRef.current,
                nowMs: now,
                idleResetMs: AUTO_ZOOM_IDLE_RESET_MS,
              })
            ) {
              void applyZoomLevel(caps.min, false);
            }
          }

          if (now - lastScanAt < MIN_SCAN_INTERVAL_MS) return;
          lastScanAt = now;
          frameCounter += 1;
          decodingFrame = true;

          // Schedule alternating ROI crop assist, 1:1:3:1:1 finder pre-detection, and ambient luma metering.
          const includeCenterCropAssist = frameCounter % 2 === 0;
          const includeFinderPreDetect = autoZoomEnabledRef.current && frameCounter % 3 === 1;
          const measureLuminance = frameCounter % 10 === 1;

          void activeSession
            .detectFromVideo(video, {
              includeCenterCropAssist,
              includeFinderPreDetect,
              measureLuminance,
            })
            .then(async (outcome) => {
              if (cancelled) return;
              const detectedAt = performance.now();

              if (outcome.avgLuminance !== undefined) {
                if (outcome.avgLuminance < LOW_LIGHT_LUMA_THRESHOLD) {
                  if (lowLightSinceRef.current === 0) {
                    lowLightSinceRef.current = detectedAt;
                  } else if (detectedAt - lowLightSinceRef.current >= LOW_LIGHT_SUSTAIN_MS) {
                    setLowLightDetected(true);
                  }
                } else {
                  lowLightSinceRef.current = 0;
                  setLowLightDetected(false);
                }
              }

              const detection = outcome.detection;
              if (!detection) return;

              lastDetectionAtRef.current = detectedAt;

              if (detection.bounds && viewportRef.current) {
                const rect = viewportRef.current.getBoundingClientRect();
                const digitalScale = hardwareZoomCapsRef.current ? 1 : currentZoomRef.current;
                const mapped = mapFramePointsToViewport({
                  points: detection.bounds.points,
                  frameWidth: video.videoWidth,
                  frameHeight: video.videoHeight,
                  viewWidth: rect.width,
                  viewHeight: rect.height,
                  digitalZoom: digitalScale,
                });
                setReticlePoints(mapped);
                setLastFillRatio(detection.bounds.fillRatio);

                if (autoZoomEnabledRef.current) {
                  const caps = hardwareZoomCapsRef.current || DIGITAL_FALLBACK_CAPS;
                  const decision = computeAutoZoomTarget({
                    bounds: detection.bounds,
                    currentZoom: currentZoomRef.current,
                    capabilities: caps,
                    lastZoomChangeAtMs: lastZoomChangeAtRef.current,
                    nowMs: detectedAt,
                  });
                  if (decision.shouldUpdate) {
                    void applyZoomLevel(decision.nextZoom, true);
                  }
                }
              }

              // Pre-decode candidate (1:1:3:1:1 finder pattern or partial ZXing hit): lock reticle & zoom in first!
              if (detection.kind === 'candidate') {
                setCandidateDetected(true);
                setReticleLocked(false);
                return;
              }

              const normalized = (detection.rawValue || '').trim();
              if (!normalized || inFlightCallbackRef.current) return;
              const wallNow = Date.now();
              if (
                lastScannedRef.current
                && lastScannedRef.current.code === normalized
                && wallNow - lastScannedRef.current.at < DUPLICATE_SCAN_COOLDOWN_MS
              ) {
                return;
              }

              inFlightCallbackRef.current = true;
              lastScannedRef.current = { code: normalized, at: wallNow };
              setCandidateDetected(false);
              setReticleLocked(true);
              setSrAnnouncement('QR code scanned successfully.');
              playQrScanFeedback();
              try {
                await onScanSuccessRef.current(normalized);
              } finally {
                inFlightCallbackRef.current = false;
              }
            })
            .catch(() => undefined)
            .finally(() => {
              decodingFrame = false;
            });
        };

        scheduleNextFrame(tick);
      } catch (err: unknown) {
        if (cancelled) return;
        setCameraActive(false);
        const errorName = err instanceof Error ? err.name : '';
        const errMsg = String(err || '');
        if (
          errorName === 'NotAllowedError'
          || errMsg.includes('NotAllowedError')
          || /permission denied/i.test(errMsg)
        ) {
          setPermissionError(true);
        } else {
          setCameraError('Could not start the rear camera. Retry below, or capture a photo of the QR code.');
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      const v = videoRef.current;
      if (frameHandle) {
        if (usingVfc && v && typeof v.cancelVideoFrameCallback === 'function') {
          v.cancelVideoFrameCallback(frameHandle);
        } else {
          window.cancelAnimationFrame(frameHandle);
        }
      }
      if (sessionRef.current) {
        sessionRef.current.dispose();
        sessionRef.current = null;
      }
      stopMediaStream();
    };
  }, [activeDeviceId, applyZoomLevel, scannerAttempt, stopMediaStream]);

  const handleToggleTorch = async () => {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleSwitchCamera = () => {
    if (cameras.length < 2) return;
    const currentIndex = cameras.findIndex((cam) => cam.deviceId === activeDeviceId);
    const nextCamera = cameras[(currentIndex + 1) % cameras.length];
    if (nextCamera?.deviceId) {
      preferredSwitchDoneRef.current = true;
      setActiveDeviceId(nextCamera.deviceId);
    }
  };

  const handleManualZoom = (value: number) => {
    setAutoZoomEnabled(false);
    void applyZoomLevel(value, false);
  };

  const handleViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!cameraActive) return;
    if ((e.target as HTMLElement | null)?.closest('button, input, label, a')) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const [a, b] = Array.from(activePointersRef.current.values());
      pinchRef.current = {
        startDist: Math.max(12, Math.hypot(b.x - a.x, b.y - a.y)),
        startZoom: currentZoomRef.current,
      };
      return;
    }

    // Double-tap viewfinder toggles between 1x and 2x zoom cleanly.
    const now = performance.now();
    if (activePointersRef.current.size === 1 && now - lastTapAtRef.current < 280) {
      lastTapAtRef.current = 0;
      const caps = hardwareZoomCapsRef.current || DIGITAL_FALLBACK_CAPS;
      const target = currentZoomRef.current > caps.min + 0.35 ? caps.min : Math.min(caps.max, 2);
      setAutoZoomEnabled(target <= caps.min + 0.05);
      void applyZoomLevel(target, false);
    } else {
      lastTapAtRef.current = now;
    }
  };

  const handleViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const nextZoom = pinchRef.current.startZoom * (dist / pinchRef.current.startDist);
      setAutoZoomEnabled(false);
      void applyZoomLevel(nextZoom, false);
    }
  };

  const handleViewportPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalFileError('');
    setScanningFile(true);

    try {
      const decoded = await decodeQrFromImageFile(file);
      if (!decoded) {
        setLocalFileError('No QR code found in that photo. Move closer and avoid glare.');
        return;
      }
      playQrScanFeedback();
      setSrAnnouncement('QR code read from image.');
      const success = await onScanSuccessRef.current(decoded);
      if (!success) {
        setLocalFileError('QR code scanned, but it does not match this event format.');
      }
    } catch {
      setLocalFileError('Could not read that image. Try capturing a clearer photo.');
    } finally {
      setScanningFile(false);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualValue.trim();
    if (!trimmed) {
      setLocalFileError('Enter a RacePulse link or QR text first.');
      return;
    }
    setLocalFileError('');
    setSubmittingManual(true);
    try {
      const ok = await onScanSuccessRef.current(trimmed);
      if (ok) {
        setManualValue('');
        setManualOpen(false);
      }
    } finally {
      setSubmittingManual(false);
    }
  };

  const hudState = resolveScannerHudState({
    reticleLocked,
    candidateDetected,
    autoZoomEngaged,
    currentZoom,
    fillRatio: lastFillRatio,
    lowLight: lowLightDetected,
    torchSupported,
    torchOn,
  });

  const zoomPresets = [1, 2, 3].filter(
    (preset) => preset >= effectiveZoomCaps.min && preset <= effectiveZoomCaps.max,
  );
  const polygonPointsAttr = reticlePoints.map((pt) => `${pt.x},${pt.y}`).join(' ');

  const bracketToneClass =
    hudState.phase === 'decoded'
      ? 'border-emerald-400 scale-95'
      : hudState.phase === 'locking' || hudState.phase === 'too-close'
        ? 'border-amber-400 scale-[0.98]'
        : 'border-white/90 scale-100';

  const statusDotClass =
    !cameraActive
      ? permissionError || cameraError
        ? 'bg-red-500'
        : 'bg-zinc-400'
      : hudState.phase === 'decoded'
        ? 'bg-emerald-400'
        : hudState.phase === 'locking' || hudState.phase === 'low-light'
          ? 'bg-amber-400'
          : 'bg-emerald-400';

  return (
    <DialogSurface
      variant="sheet"
      dismissOnBackdropClick
      maxWidthCss="30rem"
      titleId="qr-scanner-modal-title"
      onRequestClose={onClose}
      className="sm:!h-fit"
      bodyClassName="flex flex-col p-0 overflow-hidden"
    >
      {/* Screen-reader live region for scan feedback */}
      <span className="sr-only" role="status" aria-live="assertive">
        {srAnnouncement}
      </span>

      <div className="flex flex-col bg-[var(--surface-card)]">
        {/* Full-Bleed Camera-Native Viewfinder Stage */}
        <div
          ref={viewportRef}
          aria-label="QR code camera viewfinder"
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleViewportPointerMove}
          onPointerUp={handleViewportPointerUp}
          onPointerCancel={handleViewportPointerUp}
          style={cameraActive ? { touchAction: 'none' } : undefined}
          className="relative w-full aspect-[4/3] sm:aspect-[16/12] bg-zinc-950 overflow-hidden select-none"
        >
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className="w-full h-full object-cover transition-transform duration-200 ease-out motion-reduce:transition-none"
            style={usesDigitalZoom && currentZoom > 1 ? { transform: `scale(${currentZoom})` } : undefined}
          />

          {/* Top Scrim + Floating Camera Header */}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-zinc-950/85 via-zinc-950/45 to-transparent px-4 pt-3 pb-6 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                <h2
                  id="qr-scanner-modal-title"
                  className="text-sm sm:text-base font-display font-semibold tracking-tight text-white truncate"
                >
                  {title}
                </h2>
              </div>
              <p className="mt-0.5 text-xs font-mono text-zinc-300 truncate">
                {subtitle}
              </p>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close QR scanner"
              className="pointer-events-auto min-h-12 min-w-12 rounded-xl bg-zinc-950/80 border border-white/15 hover:bg-zinc-900 text-white flex items-center justify-center shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {/* Precision Vignette Mask & Dynamic Target Reticle (Live Feed) */}
          {cameraActive && (
            <>
              <svg
                className="pointer-events-none absolute inset-0 z-10 w-full h-full"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <defs>
                  <mask id={maskId}>
                    <rect width="100" height="100" fill="white" />
                    <rect x="21" y="16" width="58" height="48" rx="6" ry="6" fill="black" />
                  </mask>
                </defs>
                <rect width="100" height="100" fill="rgba(9, 9, 11, 0.44)" mask={`url(#${maskId})`} />
              </svg>

              {/* Corner L-Brackets */}
              <div className="pointer-events-none absolute inset-x-0 top-[16%] h-[48%] z-10 flex items-center justify-center">
                <div
                  className={`relative w-[58%] h-full transition-transform duration-200 ease-out motion-reduce:transition-none ${
                    hudState.phase === 'decoded' ? 'scale-95' : 'scale-100'
                  }`}
                >
                  <span className={`absolute top-0 left-0 w-7 h-7 border-t-[3px] border-l-[3px] rounded-tl-xl transition-colors duration-200 ${bracketToneClass}`} />
                  <span className={`absolute top-0 right-0 w-7 h-7 border-t-[3px] border-r-[3px] rounded-tr-xl transition-colors duration-200 ${bracketToneClass}`} />
                  <span className={`absolute bottom-0 left-0 w-7 h-7 border-b-[3px] border-l-[3px] rounded-bl-xl transition-colors duration-200 ${bracketToneClass}`} />
                  <span className={`absolute bottom-0 right-0 w-7 h-7 border-b-[3px] border-r-[3px] rounded-br-xl transition-colors duration-200 ${bracketToneClass}`} />
                </div>
              </div>

              {/* Exact Detected QR Polygon Overlay */}
              {reticlePoints.length >= 4 && (
                <svg className="pointer-events-none absolute inset-0 z-20 w-full h-full" aria-hidden="true">
                  <polygon
                    points={polygonPointsAttr}
                    fill={reticleLocked ? 'rgba(16, 185, 129, 0.24)' : 'rgba(245, 158, 11, 0.18)'}
                    stroke={reticleLocked ? '#34d399' : '#fbbf24'}
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </svg>
              )}

              {/* Bottom Scrim + Dynamic Guidance Chip + Thumb-Zone Camera Controls */}
              <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-zinc-950/90 via-zinc-950/55 to-transparent px-3 pt-8 pb-3 space-y-2.5">
                <div className="flex justify-center pointer-events-none">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold tabular-nums ${
                      hudState.phase === 'decoded'
                        ? 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200'
                        : hudState.phase === 'locking' || hudState.phase === 'low-light' || hudState.phase === 'too-close'
                          ? 'bg-amber-950/90 border-amber-400/50 text-amber-200'
                          : 'bg-zinc-950/85 border-white/15 text-white'
                    }`}
                  >
                    {hudState.phase === 'decoded' && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                    {hudState.phase === 'locking' && <ZoomIn className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                    <span>{hudState.label}</span>
                  </span>
                </div>

                {/* Floating Thumb-Zone Controls */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <button
                      type="button"
                      aria-pressed={autoZoomEnabled}
                      onClick={() => {
                        const next = !autoZoomEnabled;
                        setAutoZoomEnabled(next);
                        if (next) {
                          void applyZoomLevel(effectiveZoomCaps.min, false);
                        }
                      }}
                      className={`min-h-11 rounded-xl border px-3 text-xs font-semibold inline-flex items-center gap-1.5 tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                        autoZoomEnabled
                          ? 'border-red-500/70 bg-red-700 text-white'
                          : 'border-white/20 bg-zinc-950/80 text-zinc-200 hover:bg-zinc-900'
                      }`}
                    >
                      <Focus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{autoZoomEnabled ? `Auto ${currentZoom.toFixed(1)}x` : `Manual ${currentZoom.toFixed(1)}x`}</span>
                    </button>

                    <div role="group" aria-label="Zoom presets" className="flex items-center gap-1">
                      {zoomPresets.map((preset) => {
                        const active = Math.abs(currentZoom - preset) < 0.15;
                        return (
                          <button
                            key={preset}
                            type="button"
                            aria-pressed={active}
                            onClick={() => handleManualZoom(preset)}
                            className={`min-h-11 min-w-11 rounded-xl border px-2 text-xs font-mono font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                              active
                                ? 'border-white/60 bg-white text-zinc-950'
                                : 'border-white/15 bg-zinc-950/75 text-zinc-200 hover:bg-zinc-900'
                            }`}
                          >
                            {preset}x
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {torchSupported && (
                      <button
                        type="button"
                        onClick={() => { void handleToggleTorch(); }}
                        aria-label={torchOn ? 'Turn flashlight off' : 'Turn flashlight on'}
                        aria-pressed={torchOn}
                        className={`min-h-12 min-w-12 rounded-xl border flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                          torchOn
                            ? 'bg-amber-400 border-amber-300 text-zinc-950'
                            : hudState.suggestTorch
                              ? 'bg-amber-500/25 border-amber-400 text-amber-200 hover:bg-amber-500/35'
                              : 'bg-zinc-950/80 border-white/15 text-white hover:bg-zinc-900'
                        }`}
                      >
                        {torchOn ? <Flashlight className="w-5 h-5" aria-hidden="true" /> : <FlashlightOff className="w-5 h-5" aria-hidden="true" />}
                      </button>
                    )}

                    {cameras.length > 1 && (
                      <button
                        type="button"
                        onClick={handleSwitchCamera}
                        aria-label="Switch camera lens"
                        className="min-h-12 min-w-12 rounded-xl border border-white/15 bg-zinc-950/80 hover:bg-zinc-900 text-white flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                      >
                        <SwitchCamera className="w-5 h-5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Startup / Permission Denied / Error State Overlay */}
          {!cameraActive && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center text-center px-6 pt-12 pb-4 bg-zinc-950/90">
              <div className="mb-3 flex items-center justify-center w-12 h-12 rounded-2xl bg-zinc-900 border border-white/15">
                {permissionError ? (
                  <ShieldAlert className="w-6 h-6 text-red-400" aria-hidden="true" />
                ) : (
                  <Camera className="w-6 h-6 text-zinc-200" aria-hidden="true" />
                )}
              </div>
              {permissionError ? (
                <div className="space-y-2 max-w-xs">
                  <p className="text-sm font-semibold text-white">Camera access is blocked</p>
                  <p className="text-xs text-zinc-300 leading-relaxed">
                    Allow camera access in your device or browser settings to scan live, or choose Camera Photo or Gallery below.
                  </p>
                </div>
              ) : (
                <div className="space-y-2 max-w-xs">
                  <p className="text-sm font-semibold text-white">
                    {cameraError ? 'Camera unavailable' : 'Starting rear camera...'}
                  </p>
                  <p className="text-xs text-zinc-300 leading-relaxed">
                    {cameraError || instructions}
                  </p>
                  {cameraError && (
                    <button
                      type="button"
                      onClick={() => setScannerAttempt((attempt) => attempt + 1)}
                      className="mt-2 min-h-11 rounded-xl bg-red-700 hover:bg-red-600 px-4 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    >
                      <RefreshCw className="w-4 h-4" aria-hidden="true" />
                      <span>Retry camera</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Dock: Alerts + 3 Ergonomic Quick Actions + Inline Manual Entry */}
        <div className="p-4 space-y-3 bg-[var(--surface-card)] border-t border-[var(--border-default)]">
          {/* Status / Error Feedback Banners */}
          {successMessage && (
            <div role="status" className="w-full text-xs text-emerald-800 dark:text-emerald-300 font-semibold px-3 py-2.5 bg-emerald-500/10 border border-emerald-700/30 rounded-xl flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{successMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div role="alert" className="w-full text-xs text-red-700 dark:text-red-400 font-semibold px-3 py-2.5 bg-red-500/10 border border-red-700/30 rounded-xl flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          {localFileError && (
            <div role="alert" className="w-full text-xs text-amber-900 dark:text-amber-300 font-semibold px-3 py-2.5 bg-amber-500/10 border border-amber-700/30 rounded-xl flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{localFileError}</span>
            </div>
          )}

          {/* Ergonomic 3-Tool Action Dock (48px+ WCAG Touch Targets) */}
          <div className="grid grid-cols-3 gap-2">
            <label className="min-h-12 flex flex-col sm:flex-row items-center justify-center gap-1.5 rounded-xl border border-red-700/35 bg-red-600/10 hover:bg-red-600/15 px-2.5 py-2 cursor-pointer transition-colors select-none text-center">
              <Camera className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold text-red-700 dark:text-red-300 leading-tight">
                {scanningFile ? 'Reading...' : 'Camera Photo'}
              </span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={scanningFile}
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>

            <label className="min-h-12 flex flex-col sm:flex-row items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] px-2.5 py-2 cursor-pointer transition-colors select-none text-center">
              <ImageIcon className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold text-[var(--text-primary)] leading-tight">
                Gallery
              </span>
              <input
                type="file"
                accept="image/*"
                disabled={scanningFile}
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>

            <button
              type="button"
              aria-expanded={manualOpen}
              onClick={() => setManualOpen((prev) => !prev)}
              className={`min-h-12 flex flex-col sm:flex-row items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 transition-colors text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                manualOpen
                  ? 'border-red-700 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
              }`}
            >
              <Keyboard className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold leading-tight">Type Code</span>
            </button>
          </div>

          {/* Inline Manual Entry Drawer */}
          {manualOpen && (
            <form onSubmit={handleManualSubmit} className="flex flex-col sm:flex-row gap-2 pt-1">
              <input
                ref={manualInputRef}
                type="text"
                value={manualValue}
                onChange={(e) => setManualValue(e.target.value)}
                placeholder={manualPlaceholder}
                aria-label="Manual QR code text or registration link"
                className="min-w-0 flex-1 min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
              />
              <button
                type="submit"
                disabled={submittingManual}
                className="min-h-11 shrink-0 rounded-xl bg-red-700 hover:bg-red-600 text-white px-4 text-xs font-semibold disabled:opacity-60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
              >
                {submittingManual ? 'Checking...' : 'Submit'}
              </button>
            </form>
          )}

          {/* Concise Contextual Footer Readout */}
          <p className="text-xs text-[var(--text-secondary)] text-center leading-normal">
            {cameraActive
              ? `${engineBadge ? `${engineBadge} · ` : ''}${usesDigitalZoom ? 'Digital' : 'Optical'} ${currentZoom.toFixed(1)}x · Pinch or double-tap to zoom`
              : instructions}
          </p>
        </div>
      </div>
    </DialogSurface>
  );
}
