import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, MapPin, RefreshCw, RotateCcw, SwitchCamera, X, AlertTriangle, Clock } from 'lucide-react';
import DialogSurface from '../ui/DialogSurface';
import {
  formatVirtualTimestampWatermark,
  stampPhotoWithTimestamp,
  type StampedPhotoOutput,
} from '../../lib/virtualRace';

export interface VirtualCameraCaptureResult extends StampedPhotoOutput {
  captureSource: 'camera';
  latitude: number;
  longitude: number;
}

interface VirtualProofCameraModalProps {
  stage: 'start' | 'finish';
  raceName: string;
  bibNumber: string;
  runnerName?: string;
  onCapture: (result: VirtualCameraCaptureResult) => Promise<void> | void;
  onClose: () => void;
}

export default function VirtualProofCameraModal({
  stage,
  raceName,
  bibNumber,
  runnerName,
  onCapture,
  onClose,
}: VirtualProofCameraModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraState, setCameraState] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const [cameraError, setCameraError] = useState<string>('');
  const [liveClock, setLiveClock] = useState<string>(() =>
    formatVirtualTimestampWatermark(new Date().toISOString()),
  );
  const [coords, setCoords] = useState<{ latitude: number; longitude: number; accuracy?: number } | undefined>(undefined);
  const [gpsState, setGpsState] = useState<'acquiring' | 'locked' | 'error'>('acquiring');
  const [gpsError, setGpsError] = useState<string>('');
  const [gpsRetryNonce, setGpsRetryNonce] = useState(0);
  const [preview, setPreview] = useState<VirtualCameraCaptureResult | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Tick live HUD clock every 500ms while camera is open
  useEffect(() => {
    const id = window.setInterval(() => {
      setLiveClock(formatVirtualTimestampWatermark(new Date().toISOString()));
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  // Mandatory GPS lock: watchPosition keeps retrying/updating while the camera is open.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsState('error');
      setGpsError('GPS is not supported on this device/browser.');
      return;
    }
    setGpsState('acquiring');
    setGpsError('');
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setCoords({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy),
        });
        setGpsState('locked');
        setGpsError('');
      },
      (err) => {
        setGpsState('error');
        setGpsError(
          err.code === err.PERMISSION_DENIED
            ? 'Location permission is required. Turn on GPS and allow Location access, then tap Retry GPS.'
            : 'GPS signal unavailable. Move to an open area, turn on Location/GPS, and tap Retry GPS.',
        );
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 5_000 },
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [gpsRetryNonce]);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      stopStream();
      setCameraState('starting');
      setCameraError('');
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraState('unavailable');
        setCameraError('In-app camera is required but not supported in this browser. Open RacePulse on a device with a camera.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCameraState('ready');
      } catch (err: unknown) {
        setCameraState('unavailable');
        const message =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Camera permission was blocked. Allow camera access in your device settings and tap Retry Camera.'
            : 'Unable to start the in-app camera on this device. Check camera permissions and tap Retry Camera.';
        setCameraError(message);
      }
    },
    [stopStream],
  );

  useEffect(() => {
    if (preview) {
      stopStream();
      return;
    }
    void startCamera(facingMode);
    return () => stopStream();
  }, [facingMode, preview, startCamera, stopStream]);

  const handleSnapPhoto = async () => {
    const video = videoRef.current;
    if (!video || cameraState !== 'ready' || capturing) return;
    if (!coords) {
      setCameraError('GPS must be turned on and locked before capturing your proof photo.');
      return;
    }
    setCapturing(true);
    setCameraError('');
    try {
      const capturedAt = new Date().toISOString();
      const stamped = await stampPhotoWithTimestamp(video, {
        capturedAt,
        stage,
        raceName,
        bibNumber,
        runnerName,
        captureSource: 'camera',
        coords,
      });
      setPreview({
        ...stamped,
        captureSource: 'camera',
        latitude: coords.latitude,
        longitude: coords.longitude,
      });
    } catch (err: unknown) {
      setCameraError(err instanceof Error ? err.message : 'Failed to capture timestamped photo.');
    } finally {
      setCapturing(false);
    }
  };

  const handleConfirm = async () => {
    if (!preview || submitting) return;
    setSubmitting(true);
    setCameraError('');
    try {
      await onCapture(preview);
      onClose();
    } catch (err: unknown) {
      setCameraError(err instanceof Error ? err.message : 'Could not save proof photo.');
    } finally {
      setSubmitting(false);
    }
  };

  const stageTitle = stage === 'start' ? 'Start Proof Camera' : 'Finish Proof Camera';
  const stageBadgeClass =
    stage === 'start'
      ? 'bg-emerald-600 text-white'
      : 'bg-red-600 text-white';

  return (
    <DialogSurface
      titleId="virtual-proof-camera-title"
      onRequestClose={onClose}
      maxWidthCss="32rem"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${stageBadgeClass}`}>
                {stage === 'start' ? 'Start Proof' : 'Finish Proof'}
              </span>
              <span className="text-xs font-mono font-semibold text-[var(--text-secondary)]">
                Bib #{bibNumber}
              </span>
            </div>
            <h3
              id="virtual-proof-camera-title"
              className="mt-1 text-base font-semibold font-display uppercase tracking-tight text-[var(--text-primary)] truncate"
            >
              {stageTitle}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] truncate">{raceName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {preview ? (
          <div className="space-y-3">
            <div className="relative overflow-hidden rounded-2xl border border-[var(--border-default)] bg-black">
              <img
                src={preview.dataUrl}
                alt={`Timestamped ${stage} proof preview`}
                className="w-full max-h-[60vh] object-contain block mx-auto"
              />
            </div>
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-300">
                <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                Timestamp stamped
              </span>
              <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                {preview.stampedText}
              </span>
            </div>
            {cameraError && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{cameraError}</span>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setPreview(null)}
                className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] hover:bg-[var(--surface-card)] transition flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                Retake
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirm}
                className="min-h-11 rounded-xl bg-red-600 hover:bg-red-700 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white transition flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                    Uploading...
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" aria-hidden="true" />
                    Save {stage === 'start' ? 'Start' : 'Finish'} Proof
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="relative overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[#0c0c0f] aspect-[4/3] flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className={`w-full h-full object-cover ${cameraState === 'ready' ? 'block' : 'hidden'}`}
              />

              {cameraState === 'starting' && (
                <div className="flex flex-col items-center gap-2 text-zinc-300 text-xs">
                  <RefreshCw className="w-6 h-6 animate-spin" aria-hidden="true" />
                  <span>Starting timestamp camera...</span>
                </div>
              )}

              {cameraState === 'unavailable' && (
                <div className="p-6 text-center space-y-3 max-w-xs">
                  <Camera className="w-8 h-8 text-zinc-400 mx-auto" aria-hidden="true" />
                  <p className="text-xs text-zinc-300 leading-relaxed">{cameraError}</p>
                  <button
                    type="button"
                    onClick={() => void startCamera(facingMode)}
                    className="min-h-11 rounded-xl bg-red-600 hover:bg-red-700 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white transition inline-flex items-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                    Retry Camera
                  </button>
                </div>
              )}

              {cameraState === 'ready' && (
                <>
                  <button
                    type="button"
                    onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                    aria-label="Switch camera"
                    title="Switch camera"
                    className="absolute top-3 right-3 min-h-11 min-w-11 rounded-full bg-black/65 hover:bg-black/85 text-white flex items-center justify-center transition"
                  >
                    <SwitchCamera className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent px-4 pt-6 pb-3 text-white">
                    <div className="flex items-center gap-2 text-[11px] font-mono font-semibold">
                      <span className={`rounded px-1.5 py-0.5 ${stageBadgeClass}`}>
                        {stage === 'start' ? 'START PROOF' : 'FINISH PROOF'}
                      </span>
                      <span className="text-white/80">LIVE TIMESTAMP</span>
                    </div>
                    <p className="mt-1 font-mono text-base font-semibold tracking-tight tabular-nums">
                      {liveClock}
                    </p>
                    <p className="text-[11px] text-white/80 truncate">
                      {raceName} | Bib #{bibNumber}
                    </p>
                    <p className="text-[11px] text-white/80 truncate">
                      {coords
                        ? `GPS locked (±${coords.accuracy ?? '?'}m): ${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}`
                        : 'Acquiring GPS location...'}
                    </p>
                  </div>
                </>
              )}
            </div>

            {/* Mandatory GPS status bar */}
            <div className={`rounded-xl border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
              gpsState === 'locked'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : gpsState === 'error'
                  ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
            }`}>
              <span className="flex items-center gap-2 min-w-0">
                <MapPin className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {gpsState === 'locked'
                    ? `GPS Ready (${coords?.latitude.toFixed(5)}, ${coords?.longitude.toFixed(5)})`
                    : gpsState === 'error'
                      ? gpsError || 'GPS is required to capture proof.'
                      : 'Turning on GPS... please wait for location lock.'}
                </span>
              </span>
              {gpsState !== 'locked' && (
                <button
                  type="button"
                  onClick={() => setGpsRetryNonce((n) => n + 1)}
                  className="shrink-0 rounded-lg border border-current px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider hover:opacity-80"
                >
                  Retry GPS
                </button>
              )}
            </div>

            {cameraError && cameraState === 'ready' && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{cameraError}</span>
              </div>
            )}

            {cameraState === 'ready' && (
              <button
                type="button"
                disabled={capturing || gpsState !== 'locked' || !coords}
                onClick={handleSnapPhoto}
                className="w-full min-h-11 rounded-xl bg-red-600 hover:bg-red-700 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {capturing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                    Stamping...
                  </>
                ) : gpsState !== 'locked' ? (
                  <>
                    <MapPin className="w-4 h-4" aria-hidden="true" />
                    Waiting for GPS Lock...
                  </>
                ) : (
                  <>
                    <Camera className="w-4 h-4" aria-hidden="true" />
                    Capture {stage === 'start' ? 'Start' : 'Finish'} Photo
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>
    </DialogSurface>
  );
}
