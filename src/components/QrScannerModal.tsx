import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  CloudOff,
  Image as ImageIcon,
  Keyboard,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  SwitchCamera,
  Volume2,
  VolumeX,
  X,
  Zap,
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
  QR_SCANNER_VIEWFINDER_SPEC,
  countStationScans,
  evaluateMarshalScan,
  formatMarshalWallClock,
  normalizeMarshalCode,
  parseQrBibPayload,
  readScannerSoundEnabled,
  writeScannerSoundEnabled,
  type MarshalScanEvaluation,
} from '../lib/qrScannerMarshal';
import {
  createQrLiveScannerSession,
  decodeQrFromImageFile,
  playQrScanFeedback,
  type QrLiveScannerSession,
} from '../lib/qrScannerRuntime';
import { isUnnamedFreeSlot } from '../lib/raceEntry';
import type { ChipRead, RunnerProfile } from '../types';
import QrScannerMarshalDetails, {
  type QrScannerMarshalContext,
} from './QrScannerMarshalDetails';
import DialogSurface from './ui/DialogSurface';
import './qr-scanner.css';

export type { QrScannerMarshalContext };

interface QrScannerModalProps {
  onClose: () => void;
  onScanSuccess: (text: string) => Promise<boolean>;
  successMessage: string;
  errorMessage: string;
  title?: string;
  subtitle?: string;
  instructions?: string;
  manualPlaceholder?: string;
  marshalContext?: QrScannerMarshalContext;
}

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
  focusMode?: string[];
}

const DIGITAL_FALLBACK_CAPS: ZoomCapabilities = { min: 1, max: 3, step: 0.1 };
const MIN_SCAN_INTERVAL_MS = 65;
const LIVE_FRAME_DEBOUNCE_MS = 2200;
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
  marshalContext,
}: QrScannerModalProps) {
  const isMarshalMode = Boolean(marshalContext);

  const [cameraActive, setCameraActive] = useState(false);
  const [permissionError, setPermissionError] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [scannerAttempt, setScannerAttempt] = useState(0);
  const [localFileError, setLocalFileError] = useState('');
  const [scanningFile, setScanningFile] = useState(false);

  const [activeDockTool, setActiveDockTool] = useState<'none' | 'manual' | 'roster'>('none');
  const [manualValue, setManualValue] = useState('');
  const [submittingManual, setSubmittingManual] = useState(false);
  const [rosterQuery, setRosterQuery] = useState('');
  const [checkpointMenuOpen, setCheckpointMenuOpen] = useState(false);

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => readScannerSoundEnabled());
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  const [activeScan, setActiveScan] = useState<MarshalScanEvaluation | null>(null);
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
  const rosterSearchRef = useRef<HTMLInputElement | null>(null);

  const onScanSuccessRef = useRef(onScanSuccess);
  onScanSuccessRef.current = onScanSuccess;

  const marshalContextRef = useRef(marshalContext);
  marshalContextRef.current = marshalContext;

  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const browserOnlineRef = useRef(browserOnline);
  browserOnlineRef.current = browserOnline;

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

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const lastTapAtRef = useRef<number>(0);

  const effectiveZoomCaps = hardwareZoomCaps || DIGITAL_FALLBACK_CAPS;
  const usesDigitalZoom = !hardwareZoomCaps;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOnline = () => setBrowserOnline(true);
    const handleOffline = () => setBrowserOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (activeDockTool === 'manual') {
      window.setTimeout(() => manualInputRef.current?.focus(), 50);
    } else if (activeDockTool === 'roster') {
      window.setTimeout(() => rosterSearchRef.current?.focus(), 50);
    }
  }, [activeDockTool]);

  const effectiveOnline =
    (marshalContext?.isOnline ?? true) && browserOnline;

  const pendingScanCount = marshalContext?.pendingScanCount ?? 0;

  const activeCheckpoint = useMemo(
    () =>
      marshalContext?.checkpoints.find(
        (cp) => cp.id === marshalContext.activeCheckpointId,
      ),
    [marshalContext?.checkpoints, marshalContext?.activeCheckpointId],
  );

  const activeCheckpointLabel = (
    activeCheckpoint?.label ||
    (isMarshalMode ? 'Checkpoint' : title)
  ).trim();

  const stationScanCount = useMemo(
    () =>
      marshalContext
        ? countStationScans(marshalContext.chipReads, marshalContext.activeCheckpointId)
        : 0,
    [marshalContext],
  );

  const canSwitchCheckpoint = Boolean(
    marshalContext
    && marshalContext.checkpoints.length > 1
    && marshalContext.onSelectCheckpoint,
  );

  const processScannedCode = useCallback(async (rawText: string): Promise<boolean> => {
    const ctx = marshalContextRef.current;
    if (!ctx) {
      if (soundEnabledRef.current) playQrScanFeedback();
      return onScanSuccessRef.current(rawText);
    }

    const parsed = parseQrBibPayload(rawText, ctx.raceId);
    if (!parsed.ok) {
      setLocalFileError(parsed.message);
      setSrAnnouncement(parsed.message);
      return false;
    }

    setLocalFileError('');
    const evaluation = evaluateMarshalScan({
      scannedValue: parsed.value,
      runners: ctx.runners,
      chipReads: ctx.chipReads,
      checkpoints: ctx.checkpoints,
      activeCheckpointId: ctx.activeCheckpointId,
      gearPenaltiesByBib: ctx.gearPenaltiesByBib,
      nowMs: Date.now(),
      isOnline: (ctx.isOnline ?? true) && browserOnlineRef.current,
    });

    setActiveScan(evaluation);
    setActiveDockTool('none');
    setSrAnnouncement(evaluation.bannerText);

    if (soundEnabledRef.current) {
      playQrScanFeedback();
    }

    if (!evaluation.shouldRecord || !evaluation.runner) {
      return evaluation.kind === 'duplicate-cooldown';
    }

    if (ctx.onRecordRunner) {
      return ctx.onRecordRunner(evaluation.runner);
    }
    return onScanSuccessRef.current(rawText);
  }, []);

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
        setCameraError('Live camera feed is unavailable on this device. Use Enter Bib # or Photo below.');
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

        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          const caps = videoTrack.getCapabilities() as ExtendedTrackCapabilities;
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            void videoTrack
              .applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
              .catch(() => undefined);
          }

          if (
            caps.zoom
            && Number.isFinite(caps.zoom.min)
            && Number.isFinite(caps.zoom.max)
            && caps.zoom.max > caps.zoom.min
          ) {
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
        setSrAnnouncement('QR camera active. Align runner bib QR inside the square.');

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
                && wallNow - lastScannedRef.current.at < LIVE_FRAME_DEBOUNCE_MS
              ) {
                return;
              }

              inFlightCallbackRef.current = true;
              lastScannedRef.current = { code: normalized, at: wallNow };
              setCandidateDetected(false);
              setReticleLocked(true);
              try {
                await processScannedCode(normalized);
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
          setCameraError('Rear camera unavailable. Retry or use Enter Bib # / Photo below.');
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
  }, [activeDeviceId, applyZoomLevel, processScannedCode, scannerAttempt, stopMediaStream]);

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

  const handleToggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      writeScannerSoundEnabled(next);
      return next;
    });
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
    if ((e.target as HTMLElement | null)?.closest('button, input, label, a, [role="listbox"]')) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const [a, b] = Array.from(activePointersRef.current.values());
      pinchRef.current = {
        startDist: Math.max(12, Math.hypot(b.x - a.x, b.y - a.y)),
        startZoom: currentZoomRef.current,
      };
      return;
    }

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
      setSrAnnouncement('QR code read from image.');
      const success = await processScannedCode(decoded);
      if (!success && !isMarshalMode) {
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
      setLocalFileError(isMarshalMode ? 'Enter a bib number or QR text first.' : 'Enter a RacePulse link or QR text first.');
      return;
    }
    setLocalFileError('');
    setSubmittingManual(true);
    try {
      await processScannedCode(trimmed);
      setManualValue('');
      setActiveDockTool('none');
    } finally {
      setSubmittingManual(false);
    }
  };

  const handleSelectRecentRunner = (runner: RunnerProfile, read: ChipRead) => {
    if (!marshalContext) return;
    const bibKey = normalizeMarshalCode(runner.bibNumber);
    const gearPenalty = marshalContext.gearPenaltiesByBib?.get(bibKey);
    const cpLabel = activeCheckpointLabel;
    setActiveScan({
      kind: gearPenalty ? 'missing-gear' : 'recorded',
      shouldRecord: false,
      bibNumber: runner.bibNumber,
      runner,
      priorRead: read,
      missingStart: false,
      gearPenalty,
      queuedOffline: false,
      checkpointId: read.checkpointId,
      checkpointLabel: cpLabel,
      timestampIso: read.timestamp,
      bannerText: `RECORDED AT ${cpLabel.toUpperCase()} · ${formatMarshalWallClock(read.timestamp)}`,
      squareBadgeText: 'QR CAPTURED',
    });
    setActiveDockTool('none');
  };

  const manualSuggestions = useMemo(() => {
    if (!marshalContext) return [];
    const term = normalizeMarshalCode(manualValue);
    if (!term) return [];
    return marshalContext.runners
      .filter((r) =>
        normalizeMarshalCode(r.bibNumber).includes(term)
        || (!isUnnamedFreeSlot(r) && r.fullName.toUpperCase().includes(term)),
      )
      .sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }))
      .slice(0, 5);
  }, [manualValue, marshalContext]);

  const filteredRoster = useMemo(() => {
    if (!marshalContext) return [];
    const term = normalizeMarshalCode(rosterQuery);
    const sorted = [...marshalContext.runners].sort((a, b) =>
      a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }),
    );
    if (!term) return sorted.slice(0, 60);
    return sorted
      .filter((r) =>
        normalizeMarshalCode(r.bibNumber).includes(term)
        || (!isUnnamedFreeSlot(r) && r.fullName.toUpperCase().includes(term))
        || (r.chipId ? normalizeMarshalCode(r.chipId).includes(term) : false),
      )
      .slice(0, 60);
  }, [marshalContext, rosterQuery]);

  const scannedBibSetAtStation = useMemo(() => {
    const set = new Set<string>();
    if (!marshalContext) return set;
    for (const read of marshalContext.chipReads) {
      if (read.checkpointId === marshalContext.activeCheckpointId) {
        set.add(normalizeMarshalCode(read.bibNumber));
      }
    }
    return set;
  }, [marshalContext]);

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

  // Determine target square frame visual state
  const squareTone: 'idle' | 'emerald' | 'amber' | 'crimson' = (() => {
    if (activeScan && activeScan.kind !== 'standby') {
      if (activeScan.kind === 'unregistered' || activeScan.kind === 'missing-gear') return 'crimson';
      if (activeScan.kind === 'duplicate-cooldown' || activeScan.kind === 'missing-start') return 'amber';
      return 'emerald';
    }
    if (hudState.phase === 'decoded') return 'emerald';
    if (hudState.phase === 'locking' || hudState.phase === 'too-close' || hudState.phase === 'low-light') {
      return 'amber';
    }
    return 'idle';
  })();

  const bracketToneClass =
    squareTone === 'emerald'
      ? 'border-emerald-400'
      : squareTone === 'amber'
        ? 'border-amber-400'
        : squareTone === 'crimson'
          ? 'border-red-500'
          : 'border-white/90';

  const squareGlowClass =
    squareTone === 'emerald'
      ? 'ring-2 ring-emerald-400/70 shadow-[0_0_26px_rgba(16,185,129,0.34)]'
      : squareTone === 'amber'
        ? 'ring-2 ring-amber-400/70 shadow-[0_0_24px_rgba(245,158,11,0.30)]'
        : squareTone === 'crimson'
          ? 'ring-2 ring-red-500/75 shadow-[0_0_24px_rgba(239,68,68,0.32)]'
          : 'ring-1 ring-white/20';

  const squareBottomBadge = (() => {
    if (activeScan && activeScan.kind !== 'standby') {
      return {
        text: activeScan.squareBadgeText,
        tone: squareTone === 'idle' ? 'emerald' : squareTone,
      };
    }
    if (hudState.phase === 'decoded') {
      return { text: 'QR CAPTURED', tone: 'emerald' as const };
    }
    return null;
  })();

  const topGuideLabel =
    hudState.phase === 'locking' || hudState.phase === 'too-close' || hudState.phase === 'low-light'
      ? hudState.label.toUpperCase()
      : 'ALIGN BIB QR INSIDE SQUARE';

  return (
    <DialogSurface
      variant="modal"
      dismissOnBackdropClick
      titleId="qr-scanner-modal-title"
      onRequestClose={onClose}
      className="rp-qr-scanner-dialog"
    >
      <span className="sr-only" role="status" aria-live="assertive">
        {srAnnouncement}
      </span>
      <h1 id="qr-scanner-modal-title" className="sr-only">
        {isMarshalMode ? `${activeCheckpointLabel} QR Scanner` : title}
      </h1>

      <div className="flex flex-col h-full min-h-0 bg-[var(--surface-card)]">
        {/* UPPER OPTICAL STAGE: Floating Header + 28px Clearance + 184x184 Square Target + Optical Controls */}
        <div
          ref={viewportRef}
          aria-label="QR code camera viewfinder"
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleViewportPointerMove}
          onPointerUp={handleViewportPointerUp}
          onPointerCancel={handleViewportPointerUp}
          style={cameraActive ? { touchAction: 'none' } : undefined}
          className="relative shrink-0 bg-[#090a0c] text-white overflow-hidden select-none"
        >
          {/* Live Camera Video Layer */}
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`absolute inset-0 w-full h-full object-cover transition-transform duration-200 ease-out motion-reduce:transition-none ${
              cameraActive ? 'opacity-100' : 'opacity-0'
            }`}
            style={
              usesDigitalZoom && currentZoom > 1
                ? { transform: `scale(${currentZoom})` }
                : undefined
            }
          />

          {/* Exact Detected QR Polygon Overlay */}
          {cameraActive && reticlePoints.length >= 4 && (
            <svg
              className="pointer-events-none absolute inset-0 z-20 w-full h-full"
              aria-hidden="true"
            >
              <polygon
                points={polygonPointsAttr}
                fill={reticleLocked ? 'rgba(16, 185, 129, 0.24)' : 'rgba(245, 158, 11, 0.18)'}
                stroke={reticleLocked ? '#34d399' : '#fbbf24'}
                strokeWidth="3"
                strokeLinejoin="round"
              />
            </svg>
          )}

          {/* Top Floating Header Bar */}
          <div className="rp-qr-optical-header relative z-30 px-3 pb-1 flex items-center justify-between gap-2 bg-gradient-to-b from-[#090a0c]/90 via-[#090a0c]/60 to-transparent">
            {/* Left: Checkpoint Selector Pill (or Title Pill in generic mode) */}
            <div className="relative min-w-0">
              {canSwitchCheckpoint ? (
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={checkpointMenuOpen}
                  onClick={() => setCheckpointMenuOpen((prev) => !prev)}
                  className="min-h-10 max-w-[152px] rounded-full border border-white/15 bg-zinc-900/90 hover:bg-zinc-800 px-3 py-1.5 text-xs font-display font-semibold uppercase tracking-wider text-white inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                >
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
                  <span className="truncate text-xs font-semibold">
                    {activeCheckpointLabel}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 text-zinc-300 transition-transform ${
                      checkpointMenuOpen ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <div className="min-h-10 max-w-[180px] rounded-full border border-white/15 bg-zinc-900/90 px-3 py-1.5 inline-flex items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      isMarshalMode || cameraActive
                        ? 'bg-emerald-400'
                        : permissionError || cameraError
                          ? 'bg-red-500'
                          : 'bg-zinc-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span
                    className="text-xs font-display font-semibold uppercase tracking-wider text-white truncate"
                  >
                    {activeCheckpointLabel}
                  </span>
                </div>
              )}

              {checkpointMenuOpen && canSwitchCheckpoint && marshalContext && (
                <div
                  role="listbox"
                  aria-label="Select scanning checkpoint"
                  className="absolute left-0 top-full mt-1.5 w-52 rounded-2xl border border-white/15 bg-zinc-950/98 p-1.5 shadow-xl z-40 space-y-1"
                >
                  {marshalContext.checkpoints.map((cp) => {
                    const selected = cp.id === marshalContext.activeCheckpointId;
                    return (
                      <button
                        key={cp.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          marshalContext.onSelectCheckpoint?.(cp.id);
                          setCheckpointMenuOpen(false);
                          setActiveScan(null);
                        }}
                        className={`w-full min-h-10 rounded-xl px-3 py-1.5 text-left text-xs font-semibold flex items-center justify-between gap-2 transition-colors ${
                          selected
                            ? 'bg-red-600 text-white'
                            : 'text-zinc-200 hover:bg-zinc-800'
                        }`}
                      >
                        <span className="truncate">{cp.label}</span>
                        <span className="font-mono text-[11px] opacity-80 tabular-nums shrink-0">
                          {countStationScans(marshalContext.chipReads, cp.id)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Center: Station Count + Sync Status Pill */}
            {isMarshalMode ? (
              effectiveOnline && pendingScanCount === 0 ? (
                <div
                  data-sync-status="synced"
                  className="min-h-10 rounded-full border border-white/15 bg-zinc-900/90 px-3 py-1.5 text-xs font-mono font-semibold inline-flex items-center gap-1.5 tabular-nums shrink-0"
                >
                  <span className="text-white">{stationScanCount}</span>
                  <span className="text-zinc-500" aria-hidden="true">·</span>
                  <Zap className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  <span className="text-emerald-300">Synced</span>
                </div>
              ) : (
                <button
                  type="button"
                  data-sync-status="offline"
                  disabled={!marshalContext?.onRetrySync}
                  onClick={() => marshalContext?.onRetrySync?.()}
                  aria-label="Offline queue status"
                  className="min-h-10 rounded-full border border-amber-400/45 bg-amber-950/90 hover:bg-amber-900/90 px-3 py-1.5 text-xs font-mono font-semibold inline-flex items-center gap-1.5 tabular-nums text-amber-200 shrink-0 disabled:cursor-default"
                >
                  <span className="text-white">{stationScanCount}</span>
                  <span className="text-amber-400/70" aria-hidden="true">·</span>
                  <CloudOff className="w-3.5 h-3.5 text-amber-300 shrink-0" aria-hidden="true" />
                  <span>
                    {pendingScanCount > 0 ? `${pendingScanCount} Queued` : 'Offline'}
                  </span>
                </button>
              )
            ) : (
              <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-300 truncate">
                {subtitle}
              </span>
            )}

            {/* Right: Circular Close Button */}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close QR scanner"
              className="min-h-11 min-w-11 w-11 h-11 rounded-full border border-white/15 bg-zinc-900/90 hover:bg-zinc-800 text-white flex items-center justify-center shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {/* 28px Safe Clearance + Centered 184x184 1:1 Square Target + Right Optical Rail + Zoom Strip */}
          <div
            className="relative z-20 flex flex-col items-center px-3 pb-2.5"
            style={{ paddingTop: `${QR_SCANNER_VIEWFINDER_SPEC.SAFE_TOP_CLEARANCE_PX}px` }}
            data-safe-clearance={QR_SCANNER_VIEWFINDER_SPEC.SAFE_TOP_CLEARANCE_PX}
          >
            {/* Micro alignment caption */}
            <p className="mb-1.5 text-[11px] font-mono font-semibold uppercase tracking-[0.14em] text-zinc-300 text-center">
              {topGuideLabel}
            </p>

            {/* Target Square Row with Right-Side Vertical Camera Controls */}
            <div className="relative w-full flex items-center justify-center">
              {/* Exact 184x184px 1:1 Square QR Viewfinder */}
              <div
                data-qr-target-square="184"
                style={{
                  width: `${QR_SCANNER_VIEWFINDER_SPEC.SQUARE_TARGET_SIZE_PX}px`,
                  height: `${QR_SCANNER_VIEWFINDER_SPEC.SQUARE_TARGET_SIZE_PX}px`,
                }}
                className={`relative rounded-2xl shrink-0 transition-shadow duration-200 ${squareGlowClass} ${
                  cameraActive ? 'shadow-[0_0_0_9999px_rgba(9,10,12,0.52)]' : 'bg-zinc-950/90'
                }`}
              >
                {/* Corner L-Brackets */}
                <span className={`pointer-events-none absolute -top-0.5 -left-0.5 w-7 h-7 border-t-[3px] border-l-[3px] rounded-tl-2xl transition-colors duration-200 ${bracketToneClass}`} />
                <span className={`pointer-events-none absolute -top-0.5 -right-0.5 w-7 h-7 border-t-[3px] border-r-[3px] rounded-tr-2xl transition-colors duration-200 ${bracketToneClass}`} />
                <span className={`pointer-events-none absolute -bottom-0.5 -left-0.5 w-7 h-7 border-b-[3px] border-l-[3px] rounded-bl-2xl transition-colors duration-200 ${bracketToneClass}`} />
                <span className={`pointer-events-none absolute -bottom-0.5 -right-0.5 w-7 h-7 border-b-[3px] border-r-[3px] rounded-br-2xl transition-colors duration-200 ${bracketToneClass}`} />

                {/* Animated Scan Laser inside Square */}
                {cameraActive && (
                  <div className="pointer-events-none absolute inset-3 overflow-hidden flex items-center justify-center">
                    <span
                      className={`rp-qr-scan-laser block w-full h-[2px] rounded-full ${
                        squareTone === 'amber'
                          ? 'bg-amber-400'
                          : squareTone === 'crimson'
                            ? 'bg-red-500'
                            : 'bg-emerald-400'
                      }`}
                    />
                  </div>
                )}

                {/* Camera Offline / Permission Fallback neatly contained inside 184x184 Square */}
                {!cameraActive && (
                  <div className="absolute inset-2 rounded-xl bg-zinc-950/92 flex flex-col items-center justify-center text-center px-3 gap-2">
                    {permissionError ? (
                      <ShieldAlert className="w-6 h-6 text-red-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <Camera className="w-6 h-6 text-zinc-300 shrink-0" aria-hidden="true" />
                    )}
                    <p className="text-xs font-semibold text-white leading-snug">
                      {permissionError
                        ? 'Camera blocked'
                        : cameraError
                          ? 'Camera off'
                          : 'Starting camera...'}
                    </p>
                    {(cameraError || permissionError) && (
                      <button
                        type="button"
                        onClick={() => setScannerAttempt((attempt) => attempt + 1)}
                        className="min-h-8 rounded-lg bg-red-600 hover:bg-red-700 px-2.5 text-[11px] font-semibold text-white inline-flex items-center gap-1 transition-colors"
                      >
                        <RefreshCw className="w-3 h-3" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Bottom-Edge Capture Status Pill */}
                {squareBottomBadge && (
                  <div className="pointer-events-none absolute inset-x-0 -bottom-3 flex justify-center z-20">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-mono font-semibold uppercase tracking-wider shadow-md ${
                        squareBottomBadge.tone === 'amber'
                          ? 'bg-amber-400 text-zinc-950'
                          : squareBottomBadge.tone === 'crimson'
                            ? 'bg-red-600 text-white'
                            : 'bg-emerald-500 text-zinc-950'
                      }`}
                    >
                      {squareBottomBadge.tone === 'emerald' && (
                        <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />
                      )}
                      {squareBottomBadge.tone === 'amber' && (
                        <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                      )}
                      {squareBottomBadge.tone === 'crimson' && (
                        <ShieldAlert className="w-3 h-3 shrink-0" aria-hidden="true" />
                      )}
                      <span>{squareBottomBadge.text}</span>
                    </span>
                  </div>
                )}
              </div>

              {/* Right-Side Floating Vertical Optical Rail (Torch / Sound / Switch Camera) */}
              <div className="absolute right-0 top-1/2 -translate-y-1/2 flex flex-col items-center gap-2 z-30">
                <button
                  type="button"
                  disabled={!torchSupported}
                  onClick={() => { void handleToggleTorch(); }}
                  aria-label={
                    !torchSupported
                      ? 'Flashlight unavailable on this lens'
                      : torchOn
                        ? 'Turn flashlight off'
                        : 'Turn flashlight on'
                  }
                  aria-pressed={torchOn}
                  className={`w-11 h-11 rounded-full border flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-40 disabled:cursor-not-allowed ${
                    torchOn
                      ? 'bg-amber-400 border-amber-300 text-zinc-950'
                      : hudState.suggestTorch
                        ? 'bg-amber-500/25 border-amber-400 text-amber-200 hover:bg-amber-500/35'
                        : 'bg-zinc-900/90 border-white/15 text-white hover:bg-zinc-800'
                  }`}
                >
                  <Zap className="w-4 h-4" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={handleToggleSound}
                  aria-label={soundEnabled ? 'Mute scan beep' : 'Enable scan beep'}
                  aria-pressed={soundEnabled}
                  className={`w-11 h-11 rounded-full border flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                    soundEnabled
                      ? 'bg-zinc-900/90 border-emerald-400/50 text-emerald-400 hover:bg-zinc-800'
                      : 'bg-zinc-900/90 border-white/15 text-zinc-400 hover:bg-zinc-800'
                  }`}
                >
                  {soundEnabled ? (
                    <Volume2 className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <VolumeX className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={cameras.length < 2}
                  onClick={handleSwitchCamera}
                  aria-label={cameras.length < 2 ? 'Only one camera lens available' : 'Switch camera lens'}
                  className="w-11 h-11 rounded-full border border-white/15 bg-zinc-900/90 hover:bg-zinc-800 text-white flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <SwitchCamera className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Zoom Control Pill Bar Below 184x184 Square */}
            <div className="mt-4 inline-flex items-center gap-1 rounded-full border border-white/12 bg-zinc-950/90 p-1">
              <div role="group" aria-label="Zoom presets" className="inline-flex items-center gap-0.5">
                {zoomPresets.map((preset) => {
                  const active = !autoZoomEnabled && Math.abs(currentZoom - preset) < 0.15;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleManualZoom(preset)}
                      className={`min-h-9 min-w-10 rounded-full px-2.5 text-xs font-mono font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                        active
                          ? 'bg-zinc-700 text-white'
                          : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'
                      }`}
                    >
                      {preset}x
                    </button>
                  );
                })}
              </div>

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
                className={`min-h-9 rounded-full px-3 text-xs font-mono font-semibold inline-flex items-center gap-1.5 tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
                  autoZoomEnabled
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Auto {currentZoom.toFixed(1)}x</span>
              </button>
            </div>
          </div>
        </div>

        {/* PERMANENT BELOW-TARGET STAGE: Scanned Runner Details, Inline Drawers, or Standard Feedback */}
        <div className="rp-qr-details-scroll flex-1 min-h-0 overflow-y-auto overscroll-y-contain border-t border-[var(--border-default)] bg-[var(--surface-page)]">
          {/* Global Scan / Photo Decode Error Alerts */}
          {(localFileError || (!isMarshalMode && (errorMessage || successMessage))) && (
            <div className="px-3.5 pt-3 space-y-2">
              {!isMarshalMode && successMessage && (
                <div
                  role="status"
                  className="w-full text-xs text-emerald-800 dark:text-emerald-300 font-semibold px-3 py-2.5 bg-emerald-500/10 border border-emerald-700/30 rounded-xl flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{successMessage}</span>
                </div>
              )}
              {!isMarshalMode && errorMessage && (
                <div
                  role="alert"
                  className="w-full text-xs text-red-700 dark:text-red-400 font-semibold px-3 py-2.5 bg-red-500/10 border border-red-700/30 rounded-xl flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{errorMessage}</span>
                </div>
              )}
              {localFileError && (
                <div
                  role="alert"
                  className="w-full text-xs text-amber-900 dark:text-amber-300 font-semibold px-3 py-2.5 bg-amber-500/10 border border-amber-700/30 rounded-xl flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{localFileError}</span>
                </div>
              )}
            </div>
          )}

          {/* Inline Manual Bib / QR Code Drawer */}
          {activeDockTool === 'manual' && (
            <div className="p-3.5 border-b border-[var(--border-default)] bg-[var(--surface-card)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                  {isMarshalMode ? `Enter Bib # (${activeCheckpointLabel})` : 'Enter QR Code or Race Link'}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveDockTool('none')}
                  aria-label="Close manual entry"
                  className="min-h-8 min-w-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] inline-flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
              <form onSubmit={handleManualSubmit} className="flex gap-2">
                <input
                  ref={manualInputRef}
                  type="text"
                  value={manualValue}
                  onChange={(e) => setManualValue(e.target.value)}
                  placeholder={isMarshalMode ? 'Bib # (e.g. 104) or RFID / QR text' : manualPlaceholder}
                  aria-label={isMarshalMode ? 'Runner bib number or QR text' : 'Manual QR code text or registration link'}
                  className="min-w-0 flex-1 min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-mono font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                />
                <button
                  type="submit"
                  disabled={submittingManual}
                  className="min-h-11 shrink-0 rounded-xl bg-red-600 hover:bg-red-700 text-white px-4 text-xs font-semibold disabled:opacity-60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                >
                  {submittingManual ? 'Checking...' : isMarshalMode ? 'Record' : 'Submit'}
                </button>
              </form>
              {manualSuggestions.length > 0 && (
                <ul role="list" className="space-y-1">
                  {manualSuggestions.map((runner) => (
                    <li key={`${runner.uid}_${runner.bibNumber}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setManualValue('');
                          void processScannedCode(runner.bibNumber);
                        }}
                        className="w-full min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] hover:border-red-600/45 px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs transition-colors"
                      >
                        <span className="font-mono font-semibold text-[var(--text-primary)] shrink-0">
                          #{runner.bibNumber}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text-primary)]">
                          {isUnnamedFreeSlot(runner) ? `Free Slot #${runner.bibNumber}` : runner.fullName}
                        </span>
                        <span className="text-[11px] font-semibold text-[var(--text-secondary)] shrink-0">
                          {runner.distance}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* In-Scanner Searchable Roster Drawer (Marshal Mode) */}
          {isMarshalMode && marshalContext && activeDockTool === 'roster' ? (
            <div className="p-3.5 space-y-2.5" data-scanner-drawer="roster">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                  Race Roster ({marshalContext.runners.length})
                </p>
                <button
                  type="button"
                  onClick={() => setActiveDockTool('none')}
                  className="min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Back to Details
                </button>
              </div>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]"
                  aria-hidden="true"
                />
                <input
                  ref={rosterSearchRef}
                  type="search"
                  value={rosterQuery}
                  onChange={(e) => setRosterQuery(e.target.value)}
                  placeholder="Search bib #, runner name, or RFID hex"
                  aria-label="Search race roster"
                  className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] pl-9 pr-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                />
              </div>
              {filteredRoster.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--text-secondary)]">
                  No runner matches &ldquo;{rosterQuery}&rdquo;.
                </p>
              ) : (
                <ul role="list" className="space-y-1.5">
                  {filteredRoster.map((runner) => {
                    const bibKey = normalizeMarshalCode(runner.bibNumber);
                    const alreadyScanned = scannedBibSetAtStation.has(bibKey);
                    return (
                      <li key={`${runner.uid}_${runner.bibNumber}`}>
                        <button
                          type="button"
                          onClick={() => {
                            void processScannedCode(runner.bibNumber);
                          }}
                          className={`w-full min-h-11 rounded-xl border px-3 py-2 flex items-center justify-between gap-2.5 text-left transition-colors ${
                            alreadyScanned
                              ? 'border-emerald-700/35 bg-emerald-500/10 hover:bg-emerald-500/15'
                              : 'border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/45 hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <span className="font-mono text-xs font-semibold text-[var(--text-primary)] shrink-0">
                            #{runner.bibNumber}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {isUnnamedFreeSlot(runner) ? `Free Slot #${runner.bibNumber}` : runner.fullName}
                            </p>
                            <p className="text-[11px] text-[var(--text-secondary)] truncate">
                              {runner.distance}
                            </p>
                          </div>
                          <span
                            className={`text-[11px] font-semibold uppercase tracking-wider shrink-0 ${
                              alreadyScanned
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {alreadyScanned ? 'Recorded' : 'Scan'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : isMarshalMode && marshalContext ? (
            <QrScannerMarshalDetails
              context={marshalContext}
              activeScan={activeScan}
              onSelectRecentRunner={handleSelectRecentRunner}
              onClearToStandby={() => setActiveScan(null)}
              onRunnerCreated={(created) => {
                void processScannedCode(created.bibNumber);
              }}
              onRunnerUpdated={(nextBib) => {
                setActiveScan((prev) => (prev ? { ...prev, bibNumber: nextBib } : prev));
              }}
            />
          ) : (
            /* Standard Non-Marshal Scanner Details Panel (Runner / Engraving / Kit Desk) */
            <div className="p-4 space-y-3">
              <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3.5 space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                  {title}
                </p>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {instructions}
                </p>
                {cameraActive && (
                  <p className="pt-1 text-[11px] font-mono text-[var(--text-secondary)]">
                    {engineBadge ? `${engineBadge} · ` : ''}
                    {usesDigitalZoom ? 'Digital' : 'Optical'} {currentZoom.toFixed(1)}x · Pinch or double-tap to zoom
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* STICKY BOTTOM UTILITY DOCK */}
        <div className="rp-qr-dock shrink-0 border-t border-[var(--border-default)] bg-[var(--surface-card)] pt-2.5">
          {isMarshalMode ? (
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                aria-expanded={activeDockTool === 'manual'}
                onClick={() =>
                  setActiveDockTool((prev) => (prev === 'manual' ? 'none' : 'manual'))
                }
                className={`min-h-11 rounded-xl border px-2.5 py-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                  activeDockTool === 'manual'
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                }`}
              >
                <Keyboard
                  className={`w-4 h-4 shrink-0 ${activeDockTool === 'manual' ? 'text-white' : 'text-red-600 dark:text-red-400'}`}
                  aria-hidden="true"
                />
                <span className="truncate">Enter Bib #</span>
              </button>

              <label className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] px-2.5 py-2 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors select-none">
                <ImageIcon className="w-4 h-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                <span className="truncate">{scanningFile ? 'Reading...' : 'Photo'}</span>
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
                aria-expanded={activeDockTool === 'roster'}
                onClick={() =>
                  setActiveDockTool((prev) => (prev === 'roster' ? 'none' : 'roster'))
                }
                className={`min-h-11 rounded-xl border px-2.5 py-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                  activeDockTool === 'roster'
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                }`}
              >
                <ClipboardList className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">Roster</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <label className="min-h-11 rounded-xl border border-red-600/35 bg-red-600/10 hover:bg-red-600/15 px-2.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors select-none">
                <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{scanningFile ? 'Reading...' : 'Camera Photo'}</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={scanningFile}
                  onChange={handleFileUpload}
                  className="sr-only"
                />
              </label>

              <label className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] px-2.5 py-2 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors select-none">
                <ImageIcon className="w-4 h-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                <span className="truncate">Gallery</span>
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
                aria-expanded={activeDockTool === 'manual'}
                onClick={() =>
                  setActiveDockTool((prev) => (prev === 'manual' ? 'none' : 'manual'))
                }
                className={`min-h-11 rounded-xl border px-2.5 py-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                  activeDockTool === 'manual'
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                }`}
              >
                <Keyboard className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">Type Code</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </DialogSurface>
  );
}
