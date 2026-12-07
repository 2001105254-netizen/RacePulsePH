import { Capacitor } from '@capacitor/core';
import { Geolocation, type Position } from '@capacitor/geolocation';

export interface DeviceRawFix {
  latitude: number;
  longitude: number;
  accuracyM: number;
  altitudeM?: number;
  speedMps?: number;
  headingDeg?: number;
  timestamp: number;
  provider: 'native-gnss' | 'web-geolocation';
}

export interface DeviceLocationError {
  code: number;
  message: string;
}

export interface WatchDeviceLocationOptions {
  enableHighAccuracy?: boolean;
  timeoutMs?: number;
  maximumAgeMs?: number;
  onFix: (fix: DeviceRawFix) => void;
  onError?: (err: DeviceLocationError) => void;
  onStatusNotice?: (notice: string) => void;
}

export function normalizeLocationError(err: unknown): DeviceLocationError {
  const obj = typeof err === 'object' && err !== null ? (err as { code?: unknown; message?: unknown }) : null;
  const rawCode = obj?.code;
  const rawMsg =
    typeof obj?.message === 'string'
      ? obj.message
      : err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : '';
  const combined = `${typeof rawCode === 'string' ? rawCode : ''} ${rawMsg}`.toLowerCase();

  if (typeof rawCode === 'number' && (rawCode === 1 || rawCode === 2 || rawCode === 3)) {
    if (rawCode === 2 && /disabled|not enabled|services/.test(combined)) {
      return {
        code: 2,
        message: 'Turn on Location (GPS) in your device quick settings, then tap Retry.',
      };
    }
    return {
      code: rawCode,
      message: rawMsg || 'Waiting for clear GPS satellite lock. Keep moving or step outdoors.',
    };
  }

  if (/denied|permission/.test(combined)) {
    return {
      code: 1,
      message: rawMsg || 'Location permission was denied. Enable location access to see your spot on the map.',
    };
  }
  if (/timeout|timed out/.test(combined)) {
    return {
      code: 3,
      message: rawMsg || 'Still searching for GPS. Step outdoors or near a window.',
    };
  }
  if (/disabled|not enabled|services/.test(combined)) {
    return {
      code: 2,
      message: 'Turn on Location (GPS) in your device quick settings, then tap Retry.',
    };
  }
  return {
    code: 2,
    message: rawMsg || 'Location is unavailable right now. Check GPS settings and tap Retry.',
  };
}

/**
 * Checks whether device or browser geolocation is available in the current environment.
 */
export function isGeolocationAvailable(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  return typeof navigator !== 'undefined' && 'geolocation' in navigator;
}

/**
 * Checks location permission status without triggering an active OS permission prompt.
 */
export async function checkDeviceLocationPermission(): Promise<'granted' | 'denied' | 'prompt'> {
  if (Capacitor.isNativePlatform()) {
    try {
      const check = await Geolocation.checkPermissions();
      if (check.location === 'granted' || check.coarseLocation === 'granted') return 'granted';
      if (check.location === 'denied' && (check.coarseLocation === 'denied' || !check.coarseLocation)) {
        return 'denied';
      }
      return 'prompt';
    } catch {
      return 'prompt';
    }
  }

  if (typeof navigator !== 'undefined' && 'permissions' in navigator && navigator.permissions?.query) {
    try {
      const result = await navigator.permissions.query({ name: 'geolocation' });
      return result.state;
    } catch {
      return 'prompt';
    }
  }

  return 'prompt';
}

/**
 * Requests fine GNSS location permission across Capacitor Android and modern Web browsers.
 */
export async function requestDeviceLocationPermission(): Promise<'granted' | 'denied' | 'prompt'> {
  if (Capacitor.isNativePlatform()) {
    try {
      const check = await Geolocation.checkPermissions();
      if (check.location === 'granted' || check.coarseLocation === 'granted') return 'granted';
      const req = await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] });
      return req.location === 'granted' || req.coarseLocation === 'granted' ? 'granted' : 'denied';
    } catch {
      return 'denied';
    }
  }

  if (typeof navigator !== 'undefined' && 'permissions' in navigator && navigator.permissions?.query) {
    try {
      const result = await navigator.permissions.query({ name: 'geolocation' });
      return result.state;
    } catch {
      return 'prompt';
    }
  }

  return 'prompt';
}

/**
 * Starts continuous high-accuracy GNSS tracking using native Capacitor FusedLocationProviderClient
 * on Android or high-accuracy watchPosition on modern browsers.
 *
 * Returns an idempotent cleanup function that terminates the watch stream.
 */
export function watchDeviceLocation(options: WatchDeviceLocationOptions): () => void {
  let isCancelled = false;
  let nativeWatchId: string | null = null;
  let webWatchId: number | null = null;
  let hasReceivedFix = false;

  const handleFix = (fix: DeviceRawFix) => {
    if (isCancelled) return;
    hasReceivedFix = true;
    options.onFix(fix);
  };

  const handleError = (err: DeviceLocationError) => {
    if (isCancelled) return;
    options.onError?.(err);
  };

  if (Capacitor.isNativePlatform()) {
    // 1. Android Native FusedLocationProviderClient via Capacitor
    void (async () => {
      try {
        let effectivePerm = await Geolocation.checkPermissions();
        if (effectivePerm.location !== 'granted' && effectivePerm.coarseLocation !== 'granted') {
          effectivePerm = await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] });
          if (effectivePerm.location !== 'granted' && effectivePerm.coarseLocation !== 'granted') {
            handleError({
              code: 1,
              message: 'Location permission denied. Enable Precise Location in Android Settings for RacePulsePH.',
            });
            return;
          }
        }

        if (effectivePerm.location !== 'granted' && effectivePerm.coarseLocation === 'granted') {
          options.onStatusNotice?.(
            'Precise location is off, so your position is approximate. Turn on Precise Location for RacePulsePH in Android settings.',
          );
        }

        if (isCancelled) return;

        // Obtain fast initial cached fix if available
        try {
          const initialPos = await Geolocation.getCurrentPosition({
            enableHighAccuracy: false,
            maximumAge: 60000,
            timeout: 4000,
          });
          if (!isCancelled && initialPos?.coords) {
            handleFix({
              latitude: initialPos.coords.latitude,
              longitude: initialPos.coords.longitude,
              accuracyM: initialPos.coords.accuracy || 999,
              altitudeM: initialPos.coords.altitude ?? undefined,
              speedMps: initialPos.coords.speed ?? undefined,
              headingDeg: initialPos.coords.heading ?? undefined,
              timestamp: initialPos.timestamp || Date.now(),
              provider: 'native-gnss',
            });
          }
        } catch {
          // Cached fix is optional; continuous watch will deliver live satellites
        }

        if (isCancelled) return;

        // Continuous high-precision hardware GNSS stream (1000ms updates)
        nativeWatchId = await Geolocation.watchPosition(
          {
            enableHighAccuracy: options.enableHighAccuracy ?? true,
            timeout: options.timeoutMs ?? 15000,
            maximumAge: options.maximumAgeMs ?? 0,
            interval: 1000,
            minimumUpdateInterval: 1000,
            enableLocationFallback: true,
          },
          (pos: Position | null, err) => {
            if (isCancelled) return;
            if (err) {
              handleError(normalizeLocationError(err));
              return;
            }
            if (pos?.coords) {
              handleFix({
                latitude: pos.coords.latitude,
                longitude: pos.coords.longitude,
                accuracyM: pos.coords.accuracy || 999,
                altitudeM: pos.coords.altitude ?? undefined,
                speedMps: pos.coords.speed ?? undefined,
                headingDeg: pos.coords.heading ?? undefined,
                timestamp: pos.timestamp || Date.now(),
                provider: 'native-gnss',
              });
            }
          },
        );
        if (isCancelled && nativeWatchId) {
          const watchToClear = nativeWatchId;
          nativeWatchId = null;
          void Geolocation.clearWatch({ id: watchToClear }).catch(() => {});
          return;
        }
      } catch (err: unknown) {
        if (!isCancelled) {
          handleError(normalizeLocationError(err));
        }
      }
    })();

    return () => {
      isCancelled = true;
      if (nativeWatchId) {
        void Geolocation.clearWatch({ id: nativeWatchId }).catch(() => {});
        nativeWatchId = null;
      }
    };
  }

  // 2. Web Browser Geolocation fallback
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    handleError({
      code: 2,
      message: 'Device location is not supported in this browser.',
    });
    return () => {};
  }

  // Quick coarse cached lock to center map immediately while hardware GNSS powers up
  navigator.geolocation.getCurrentPosition(
    (coarsePos) => {
      if (isCancelled || hasReceivedFix) return;
      handleFix({
        latitude: coarsePos.coords.latitude,
        longitude: coarsePos.coords.longitude,
        accuracyM: coarsePos.coords.accuracy || 999,
        altitudeM: coarsePos.coords.altitude ?? undefined,
        speedMps: coarsePos.coords.speed ?? undefined,
        headingDeg: coarsePos.coords.heading ?? undefined,
        timestamp: coarsePos.timestamp || Date.now(),
        provider: 'web-geolocation',
      });
    },
    () => {},
    { enableHighAccuracy: false, maximumAge: 120000, timeout: 3500 },
  );

  let preFixTimeoutCount = 0;
  let usingHighAccuracy = options.enableHighAccuracy ?? true;

  const startWebWatch = (highAccuracy: boolean, timeoutMs: number, maximumAgeMs: number) => {
    if (webWatchId !== null) {
      navigator.geolocation.clearWatch(webWatchId);
      webWatchId = null;
    }
    webWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (isCancelled) return;
        handleFix({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyM: pos.coords.accuracy || 999,
          altitudeM: pos.coords.altitude ?? undefined,
          speedMps: pos.coords.speed ?? undefined,
          headingDeg: pos.coords.heading ?? undefined,
          timestamp: pos.timestamp || Date.now(),
          provider: 'web-geolocation',
        });
      },
      (err) => {
        if (isCancelled) return;
        if (err.code === 1) {
          handleError({
            code: 1,
            message: 'Location permission was denied. Allow location in your browser address bar.',
          });
          return;
        }
        if (err.code === 3) {
          if (!hasReceivedFix) {
            preFixTimeoutCount += 1;
            if (preFixTimeoutCount >= 2 && usingHighAccuracy) {
              usingHighAccuracy = false;
              options.onStatusNotice?.('Using network location until GPS locks.');
              startWebWatch(false, 30000, 60000);
              return;
            }
          }
          if (hasReceivedFix) {
            options.onStatusNotice?.('Waiting for next GNSS fix (signal momentarily weak)...');
            return;
          }
          options.onStatusNotice?.('Still searching for GPS. Step outdoors or near a window.');
          handleError(normalizeLocationError(err));
          return;
        }
        if (hasReceivedFix) {
          // Minor momentary timeout while moving under canopy
          options.onStatusNotice?.('Waiting for next GNSS fix (signal momentarily weak)...');
          return;
        }
        handleError(normalizeLocationError(err));
      },
      {
        enableHighAccuracy: highAccuracy,
        timeout: timeoutMs,
        maximumAge: maximumAgeMs,
      },
    );
  };

  // Primary continuous high-accuracy watch
  startWebWatch(
    usingHighAccuracy,
    options.timeoutMs ?? 15000,
    options.maximumAgeMs ?? 0,
  );

  return () => {
    isCancelled = true;
    if (webWatchId !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(webWatchId);
      webWatchId = null;
    }
  };
}
