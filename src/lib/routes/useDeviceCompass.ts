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

/**
 * Streams live true/magnetic compass heading from native Android Rotation Vector sensors
 * (via RunTrackingPlugin) when running in Capacitor Android, or from browser
 * DeviceOrientationEvent (with iOS permission request + screen orientation compensation) on Web.
 */
export function useDeviceCompass(enabled: boolean): DeviceCompassReading & {
  requestPermission: () => Promise<boolean>;
} {
  const [reading, setReading] = useState<DeviceCompassReading>({
    headingDeg: null,
    accuracy: 'unavailable',
    supported: false,
    permissionState: 'prompt',
    updatedAtMs: 0,
  });
  const [webPermissionGranted, setWebPermissionGranted] = useState<boolean>(() => {
    if (Capacitor.isNativePlatform()) return true;
    if (typeof window === 'undefined') return false;
    const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventStatic | undefined;
    return Boolean(ctor && typeof ctor.requestPermission !== 'function');
  });
  const lastEmitAtRef = useRef(0);

  const requestPermission = useCallback(async (): Promise<boolean> => {
    if (Capacitor.isNativePlatform()) return true;
    if (typeof window === 'undefined') return false;
    const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventStatic | undefined;
    if (!ctor) return false;
    if (typeof ctor.requestPermission !== 'function') {
      setWebPermissionGranted(true);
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
            setReading({
              headingDeg: normalizeAngleDeg(ev.headingDeg),
              accuracy: ev.accuracy ?? 'medium',
              supported: true,
              permissionState: 'granted',
              updatedAtMs: ev.timestamp || Date.now(),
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
      if (now - lastEmitAtRef.current < 80) return; // Cap React state churn at ~12 Hz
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
      setReading({
        headingDeg: Math.round(normalizeAngleDeg(rawHeading) * 10) / 10,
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
