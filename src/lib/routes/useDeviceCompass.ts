import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { RunTracking } from '../runs/nativeRunTracking';
import {
  compensateHeadingForScreenOrientation,
  normalizeAngleDeg,
  type CompassAccuracyLevel,
} from './compassFusion';

export interface DeviceCompassReading {
  headingDeg: number | null;
  accuracy: CompassAccuracyLevel;
  supported: boolean;
  permissionState: 'granted' | 'prompt' | 'denied' | 'unsupported';
  updatedAtMs: number;
}

interface DeviceOrientationEventWithCompass extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}

interface DeviceOrientationEventStatic {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function getScreenOrientationAngle(): number {
  if (typeof window === 'undefined') return 0;
  const screenAngle = window.screen?.orientation?.angle;
  if (typeof screenAngle === 'number' && Number.isFinite(screenAngle)) {
    return screenAngle;
  }
  const legacyOrientation = (window as unknown as { orientation?: number }).orientation;
  return typeof legacyOrientation === 'number' && Number.isFinite(legacyOrientation)
    ? legacyOrientation
    : 0;
}

function classifyWebCompassAccuracy(webkitAcc?: number): CompassAccuracyLevel {
  if (typeof webkitAcc !== 'number' || !Number.isFinite(webkitAcc)) return 'medium';
  if (webkitAcc < 0) return 'unreliable';
  if (webkitAcc <= 15) return 'high';
  if (webkitAcc <= 35) return 'medium';
  return 'low';
}

export interface DeviceCompassOptions {
  onHeadingSample?: (sample: {
    headingDeg: number;
    accuracy: CompassAccuracyLevel;
    timestampMs: number;
  }) => void;
}

/**
 * Streams live true/magnetic compass heading from native Android Rotation Vector sensors
 * (via RunTrackingPlugin) when running in Capacitor Android, or from browser
 * DeviceOrientationEvent (with iOS permission request + screen orientation compensation) on Web.
 *
 * When `options.onHeadingSample` is provided, high-frequency heading angles are delivered
 * imperatively without triggering React state churn on every degree change.
 */
export function useDeviceCompass(
  enabled: boolean,
  options?: DeviceCompassOptions,
): DeviceCompassReading & {
  requestPermission: () => Promise<boolean>;
} {
  const [reading, setReading] = useState<DeviceCompassReading>(() => {
    if (Capacitor.isNativePlatform()) {
      return {
        headingDeg: null,
        accuracy: 'unavailable',
        supported: true,
        permissionState: 'granted',
        updatedAtMs: 0,
      };
    }
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      return {
        headingDeg: null,
        accuracy: 'unavailable',
        supported: false,
        permissionState: 'unsupported',
        updatedAtMs: 0,
      };
    }
    const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventStatic | undefined;
    const needsExplicitPrompt = Boolean(ctor && typeof ctor.requestPermission === 'function');
    return {
      headingDeg: null,
      accuracy: 'unavailable',
      supported: true,
      permissionState: needsExplicitPrompt ? 'prompt' : 'granted',
      updatedAtMs: 0,
    };
  });
  const [webPermissionGranted, setWebPermissionGranted] = useState<boolean>(() => {
    if (Capacitor.isNativePlatform()) return true;
    if (typeof window === 'undefined') return false;
    const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventStatic | undefined;
    return Boolean(ctor && typeof ctor.requestPermission !== 'function');
  });
  const lastEmitAtRef = useRef(0);
  const onHeadingSampleRef = useRef(options?.onHeadingSample);
  onHeadingSampleRef.current = options?.onHeadingSample;
  const hasStreamedHeadingRef = useRef(false);

  const requestPermission = useCallback(async (): Promise<boolean> => {
    if (Capacitor.isNativePlatform()) return true;
    if (typeof window === 'undefined') return false;
    const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventStatic | undefined;
    if (!ctor) return false;
    if (typeof ctor.requestPermission !== 'function') {
      setWebPermissionGranted(true);
      setReading((prev) => ({
        ...prev,
        supported: true,
        permissionState: 'granted',
      }));
      return true;
    }
    try {
      const result = await ctor.requestPermission();
      const granted = result === 'granted';
      setWebPermissionGranted(granted);
      setReading((prev) => ({
        ...prev,
        permissionState: granted ? 'granted' : 'denied',
      }));
      return granted;
    } catch {
      setReading((prev) => ({ ...prev, permissionState: 'denied' }));
      return false;
    }
  }, []);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return undefined;
    }

    if (Capacitor.isNativePlatform()) {
      let cancelled = false;
      let listenerHandle: PluginListenerHandle | null = null;

      void (async () => {
        try {
          listenerHandle = await RunTracking.addListener('headingUpdate', (ev) => {
            if (cancelled) return;
            if (!Number.isFinite(ev.headingDeg)) return;
            const normalized = normalizeAngleDeg(ev.headingDeg);
            const acc = ev.accuracy ?? 'medium';
            const ts = ev.timestamp || Date.now();
            const sampleCb = onHeadingSampleRef.current;
            if (sampleCb) {
              sampleCb({ headingDeg: normalized, accuracy: acc, timestampMs: ts });
              setReading((prev) => {
                if (
                  hasStreamedHeadingRef.current &&
                  prev.supported &&
                  prev.permissionState === 'granted' &&
                  prev.accuracy === acc
                ) {
                  return prev;
                }
                hasStreamedHeadingRef.current = true;
                return {
                  headingDeg: normalized,
                  accuracy: acc,
                  supported: true,
                  permissionState: 'granted',
                  updatedAtMs: ts,
                };
              });
              return;
            }
            setReading({
              headingDeg: normalized,
              accuracy: acc,
              supported: true,
              permissionState: 'granted',
              updatedAtMs: ts,
            });
          });
          if (cancelled) {
            await listenerHandle.remove().catch(() => {});
            return;
          }
          const res = await RunTracking.startCompass();
          if (!cancelled && !res.supported) {
            setReading((prev) => ({
              ...prev,
              supported: false,
              accuracy: 'unavailable',
              permissionState: 'unsupported',
            }));
          }
        } catch {
          if (!cancelled) {
            setReading((prev) => ({
              ...prev,
              supported: false,
              accuracy: 'unavailable',
              permissionState: 'unsupported',
            }));
          }
        }
      })();

      return () => {
        cancelled = true;
        if (listenerHandle) {
          void listenerHandle.remove().catch(() => {});
        }
        void RunTracking.stopCompass().catch(() => {});
      };
    }

    if (!('DeviceOrientationEvent' in window)) {
      setReading({
        headingDeg: null,
        accuracy: 'unavailable',
        supported: false,
        permissionState: 'unsupported',
        updatedAtMs: 0,
      });
      return undefined;
    }

    if (!webPermissionGranted) {
      setReading((prev) => ({
        ...prev,
        supported: true,
        permissionState: prev.permissionState === 'denied' ? 'denied' : 'prompt',
      }));
      return undefined;
    }

    const onOrientation = (ev: Event) => {
      const now = Date.now();
      const sampleCb = onHeadingSampleRef.current;
      const minIntervalMs = sampleCb ? 16 : 80;
      if (now - lastEmitAtRef.current < minIntervalMs) return;
      const oe = ev as DeviceOrientationEventWithCompass;
      let rawHeading: number | null = null;
      let acc: CompassAccuracyLevel = 'medium';

      if (typeof oe.webkitCompassHeading === 'number' && Number.isFinite(oe.webkitCompassHeading)) {
        rawHeading = oe.webkitCompassHeading;
        acc = classifyWebCompassAccuracy(oe.webkitCompassAccuracy);
      } else if (typeof oe.alpha === 'number' && Number.isFinite(oe.alpha)) {
        // W3C DeviceOrientation alpha runs counter-clockwise from north; invert to clockwise azimuth.
        const clockwise = normalizeAngleDeg(360 - oe.alpha);
        rawHeading = compensateHeadingForScreenOrientation(clockwise, getScreenOrientationAngle());
        acc = oe.absolute ? 'high' : 'medium';
      }

      if (rawHeading === null) return;
      lastEmitAtRef.current = now;
      const normalized = Math.round(normalizeAngleDeg(rawHeading) * 100) / 100;
      if (sampleCb) {
        sampleCb({ headingDeg: normalized, accuracy: acc, timestampMs: now });
        setReading((prev) => {
          if (
            hasStreamedHeadingRef.current &&
            prev.supported &&
            prev.permissionState === 'granted' &&
            prev.accuracy === acc
          ) {
            return prev;
          }
          hasStreamedHeadingRef.current = true;
          return {
            headingDeg: normalized,
            accuracy: acc,
            supported: true,
            permissionState: 'granted',
            updatedAtMs: now,
          };
        });
        return;
      }
      setReading({
        headingDeg: Math.round(normalized * 10) / 10,
        accuracy: acc,
        supported: true,
        permissionState: 'granted',
        updatedAtMs: now,
      });
    };

    const absoluteEvent = 'ondeviceorientationabsolute' in window
      ? 'deviceorientationabsolute'
      : 'deviceorientation';
    window.addEventListener(absoluteEvent, onOrientation, true);
    if (absoluteEvent !== 'deviceorientation') {
      window.addEventListener('deviceorientation', onOrientation, true);
    }

    return () => {
      window.removeEventListener(absoluteEvent, onOrientation, true);
      if (absoluteEvent !== 'deviceorientation') {
        window.removeEventListener('deviceorientation', onOrientation, true);
      }
    };
  }, [enabled, webPermissionGranted]);

  return {
    ...reading,
    requestPermission,
  };
}
