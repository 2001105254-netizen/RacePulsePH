package com.racepulseph.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import com.getcapacitor.JSObject;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.Granularity;
import com.google.android.gms.location.LocationAvailability;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import com.google.android.gms.tasks.CancellationTokenSource;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileReader;
import java.io.FileWriter;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

public class RunTrackingForegroundService extends Service {

    public interface FixListener {
        void onLocationFix(Bundle fixBundle);
    }

    public interface ErrorListener {
        void onTrackingError(int code, String message);
    }

    public static final String CHANNEL_ID = "racepulse_run_tracking";
    private static final String CHANNEL_NAME = "Run Tracking";
    private static final int NOTIFICATION_ID = 4201;
    private static final int MAX_BUFFERED_FIXES = 20_000;
    private static final long WAKE_LOCK_TIMEOUT_MS = 6L * 60L * 60L * 1000L;
    private static final long WAKE_LOCK_RENEW_THRESHOLD_MS = WAKE_LOCK_TIMEOUT_MS - (60L * 60L * 1000L);
    private static final String BUFFER_FILE_NAME = "run_tracking_buffer.ndjson";
    private static final String LOCATION_DISABLED_MSG =
        "LOCATION_DISABLED: Device Location (GPS) is turned off. Turn on Location to continue tracking.";

    public static final String ACTION_START = "com.racepulseph.app.action.RUN_TRACKING_START";
    public static final String ACTION_UPDATE_NOTIFICATION = "com.racepulseph.app.action.RUN_TRACKING_UPDATE_NOTIFICATION";
    public static final String ACTION_STOP = "com.racepulseph.app.action.RUN_TRACKING_STOP";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_SUBTITLE = "subtitle";
    public static final String EXTRA_ELAPSED_MS = "elapsedMs";
    public static final String EXTRA_DISTANCE_M = "distanceM";

    private static final long BG_FIX_NOTIFICATION_MIN_INTERVAL_MS = 15_000L;
    private static final String DEFAULT_TITLE = "RacePulsePH Run Recording";
    private static final String DEFAULT_SUBTITLE = "Tracking live GPS pace and distance";

    private static final Object STATE_LOCK = new Object();
    private static final ArrayDeque<Bundle> BUFFERED_FIXES = new ArrayDeque<>();
    private static FixListener fixListener;
    private static ErrorListener errorListener;
    private static boolean jsBackgrounded = false;
    private static boolean running = false;
    @Nullable
    private static RunTrackingForegroundService activeInstance = null;
    private static long sessionStartElapsedRealtimeMs = 0L;
    private static long sessionWallStartMs = 0L;
    private static long sessionElapsedNanos = 0L;
    private static double latestDistanceMeters = 0.0;
    private static long lastBgNotifyElapsedMs = 0L;
    @Nullable
    private static Location lastAcceptedBgLocation = null;
    @Nullable
    private static File diskBufferFile = null;
    private static boolean diskBufferLoaded = false;

    private final Object wakeLockSync = new Object();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private long wakeLockAcquiredAtElapsedMs = 0L;
    private FusedLocationProviderClient fusedClient;
    @Nullable
    private CancellationTokenSource currentLocationCts;
    private boolean locationUpdatesActive = false;
    private boolean providersReceiverRegistered = false;
    private boolean locationDisabledReported = false;
    private String currentTitle = DEFAULT_TITLE;
    private String currentSubtitle = DEFAULT_SUBTITLE;

    private void refreshBackgroundNotificationNow() {
        mainHandler.post(() -> {
            if (!isRunning() || !isJsBackgrounded() || !hasFineLocationPermission()) {
                return;
            }
            double distM;
            synchronized (STATE_LOCK) {
                distM = latestDistanceMeters;
                lastBgNotifyElapsedMs = SystemClock.elapsedRealtime();
            }
            String bgSubtitle = String.format(
                Locale.US,
                "%.2f km · Live GPS active",
                Math.max(0.0, distM) / 1000.0
            );
            currentSubtitle = bgSubtitle;
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, buildNotification(currentTitle, bgSubtitle));
            }
        });
    }

    private final BroadcastReceiver providersChangedReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!isRunning() || context == null) {
                return;
            }
            if (!isDeviceLocationEnabled(context)) {
                reportLocationDisabledIfNeeded();
            } else {
                locationDisabledReported = false;
            }
        }
    };

    private final LocationCallback locationCallback = new LocationCallback() {
        @Override
        public void onLocationResult(@NonNull LocationResult locationResult) {
            locationDisabledReported = false;
            for (Location location : locationResult.getLocations()) {
                handleIncomingLocation(location);
            }
        }

        @Override
        public void onLocationAvailability(@NonNull LocationAvailability availability) {
            if (isRunning() && !availability.isLocationAvailable() && !isDeviceLocationEnabled(RunTrackingForegroundService.this)) {
                reportLocationDisabledIfNeeded();
            } else if (availability.isLocationAvailable()) {
                locationDisabledReported = false;
            }
        }
    };

    public static boolean isDeviceLocationEnabled(@NonNull Context context) {
        LocationManager lm = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) {
            return false;
        }
        return LocationManagerCompat.isLocationEnabled(lm);
    }

    private void reportLocationDisabledIfNeeded() {
        if (locationDisabledReported) {
            return;
        }
        locationDisabledReported = true;
        dispatchTrackingError(2, LOCATION_DISABLED_MSG);
    }

    public static void setErrorListener(@Nullable ErrorListener listener) {
        synchronized (STATE_LOCK) {
            errorListener = listener;
        }
    }

    public static void clearErrorListener(@Nullable ErrorListener listener) {
        synchronized (STATE_LOCK) {
            if (listener == null || errorListener == listener) {
                errorListener = null;
            }
        }
    }

    private static void dispatchTrackingError(int code, @NonNull String message) {
        ErrorListener target;
        synchronized (STATE_LOCK) {
            target = errorListener;
        }
        if (target != null) {
            target.onTrackingError(code, message);
        }
    }

    public static void setFixListener(@Nullable FixListener listener) {
        synchronized (STATE_LOCK) {
            fixListener = listener;
        }
    }

    public static void clearFixListener(@Nullable FixListener listener) {
        synchronized (STATE_LOCK) {
            if (listener == null || fixListener == listener) {
                fixListener = null;
            }
        }
    }

    public static void setJsBackgrounded(boolean backgrounded) {
        RunTrackingForegroundService inst;
        boolean isActive;
        synchronized (STATE_LOCK) {
            jsBackgrounded = backgrounded;
            inst = activeInstance;
            isActive = running;
        }
        if (inst != null && backgrounded && isActive) {
            inst.refreshBackgroundNotificationNow();
        }
    }

    private static boolean isJsBackgrounded() {
        synchronized (STATE_LOCK) {
            return jsBackgrounded;
        }
    }

    public static void updateNotificationInProcess(
        @NonNull String title,
        @NonNull String subtitle,
        long elapsedMs,
        double distanceM
    ) {
        RunTrackingForegroundService inst;
        synchronized (STATE_LOCK) {
            if (!running || activeInstance == null) {
                return;
            }
            inst = activeInstance;
            if (elapsedMs >= 0L) {
                sessionStartElapsedRealtimeMs = SystemClock.elapsedRealtime() - elapsedMs;
            }
            if (distanceM >= 0.0 && Double.isFinite(distanceM)) {
                latestDistanceMeters = distanceM;
            }
        }
        inst.mainHandler.post(() -> {
            if (!isRunning() || !inst.hasFineLocationPermission()) {
                return;
            }
            if (!title.isEmpty()) {
                inst.currentTitle = title;
            }
            if (!subtitle.isEmpty()) {
                inst.currentSubtitle = subtitle;
            }
            NotificationManager nm = (NotificationManager) inst.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, inst.buildNotification(inst.currentTitle, inst.currentSubtitle));
            }
        });
    }

    public static boolean isRunning() {
        synchronized (STATE_LOCK) {
            return running;
        }
    }

    public static int getBufferedCount() {
        synchronized (STATE_LOCK) {
            loadPersistedFixesLocked();
            return BUFFERED_FIXES.size();
        }
    }

    public static List<Bundle> drainBufferedFixes() {
        synchronized (STATE_LOCK) {
            loadPersistedFixesLocked();
            List<Bundle> drained = new ArrayList<>(BUFFERED_FIXES.size());
            while (!BUFFERED_FIXES.isEmpty()) {
                drained.add(BUFFERED_FIXES.pollFirst());
            }
            clearPersistedFixesLocked();
            return drained;
        }
    }

    public static void clearBufferedFixesIfIdle() {
        synchronized (STATE_LOCK) {
            if (!running) {
                BUFFERED_FIXES.clear();
                clearPersistedFixesLocked();
            }
        }
    }

    private static void initDiskBuffer(@NonNull Context context) {
        synchronized (STATE_LOCK) {
            if (diskBufferFile == null) {
                diskBufferFile = new File(context.getFilesDir(), BUFFER_FILE_NAME);
            }
            loadPersistedFixesLocked();
        }
    }

    private static void loadPersistedFixesLocked() {
        if (diskBufferLoaded || diskBufferFile == null || !diskBufferFile.exists()) {
            diskBufferLoaded = true;
            return;
        }
        diskBufferLoaded = true;
        try (BufferedReader reader = new BufferedReader(new FileReader(diskBufferFile))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.trim().isEmpty()) continue;
                try {
                    JSONObject obj = new JSONObject(line);
                    if (!obj.has("latitude") || !obj.has("longitude")) continue;
                    Bundle b = new Bundle();
                    b.putDouble("latitude", obj.getDouble("latitude"));
                    b.putDouble("longitude", obj.getDouble("longitude"));
                    b.putDouble("accuracyM", obj.optDouble("accuracyM", 999.0));
                    if (!obj.isNull("altitudeM")) b.putDouble("altitudeM", obj.getDouble("altitudeM"));
                    if (!obj.isNull("speedMps")) b.putDouble("speedMps", obj.getDouble("speedMps"));
                    if (!obj.isNull("headingDeg")) b.putDouble("headingDeg", obj.getDouble("headingDeg"));
                    b.putLong("timestamp", obj.optLong("timestamp", System.currentTimeMillis()));
                    b.putString("provider", obj.optString("provider", "native-foreground-gnss"));
                    while (BUFFERED_FIXES.size() >= MAX_BUFFERED_FIXES) {
                        BUFFERED_FIXES.pollFirst();
                    }
                    BUFFERED_FIXES.addLast(b);
                } catch (Exception ignoredLine) {
                    // Skip malformed partial crash line.
                }
            }
        } catch (IOException ignored) {
            // Best-effort crash recovery reload.
        }
    }

    private static void persistFixToDiskLocked(@NonNull Bundle bundle) {
        if (diskBufferFile == null) {
            return;
        }
        try {
            JSONObject obj = new JSONObject();
            obj.put("latitude", bundle.getDouble("latitude"));
            obj.put("longitude", bundle.getDouble("longitude"));
            obj.put("accuracyM", bundle.getDouble("accuracyM", 999.0));
            if (bundle.containsKey("altitudeM")) obj.put("altitudeM", bundle.getDouble("altitudeM"));
            if (bundle.containsKey("speedMps")) obj.put("speedMps", bundle.getDouble("speedMps"));
            if (bundle.containsKey("headingDeg")) obj.put("headingDeg", bundle.getDouble("headingDeg"));
            obj.put("timestamp", bundle.getLong("timestamp"));
            obj.put("provider", bundle.getString("provider", "native-foreground-gnss"));
            try (BufferedWriter writer = new BufferedWriter(new FileWriter(diskBufferFile, true))) {
                writer.write(obj.toString());
                writer.newLine();
            }
        } catch (Exception ignored) {
            // Disk spool is best-effort alongside memory ring buffer.
        }
    }

    private static void clearPersistedFixesLocked() {
        if (diskBufferFile == null || !diskBufferFile.exists()) {
            return;
        }
        try (FileWriter truncator = new FileWriter(diskBufferFile, false)) {
            truncator.write("");
        } catch (IOException ignored) {
            // Ignore truncate failure.
        }
    }

    public static JSObject bundleToJsObject(@NonNull Bundle bundle) {
        JSObject obj = new JSObject();
        obj.put("latitude", bundle.getDouble("latitude"));
        obj.put("longitude", bundle.getDouble("longitude"));
        obj.put("accuracyM", bundle.getDouble("accuracyM", 999.0));
        obj.put("altitudeM", bundle.containsKey("altitudeM") ? bundle.getDouble("altitudeM") : JSONObject.NULL);
        obj.put("speedMps", bundle.containsKey("speedMps") ? bundle.getDouble("speedMps") : JSONObject.NULL);
        obj.put("headingDeg", bundle.containsKey("headingDeg") ? bundle.getDouble("headingDeg") : JSONObject.NULL);
        obj.put("timestamp", bundle.getLong("timestamp"));
        obj.put("provider", bundle.getString("provider", "native-foreground-gnss"));
        return obj;
    }

    private static void handleIncomingLocation(@Nullable Location location) {
        if (location == null) {
            return;
        }
        double lat = location.getLatitude();
        double lon = location.getLongitude();
        if (!Double.isFinite(lat) || !Double.isFinite(lon)) {
            return;
        }

        Bundle fixBundle = toFixBundle(location);
        FixListener liveTarget = null;
        RunTrackingForegroundService bgRefreshTarget = null;
        synchronized (STATE_LOCK) {
            if (!running) {
                return;
            }
            if (jsBackgrounded) {
                float acc = location.hasAccuracy() && Float.isFinite(location.getAccuracy())
                    ? location.getAccuracy()
                    : 999f;
                if (acc <= 35f) {
                    if (lastAcceptedBgLocation != null) {
                        float stepM = lastAcceptedBgLocation.distanceTo(location);
                        if (Float.isFinite(stepM) && stepM >= 2.5f && stepM <= 150f) {
                            latestDistanceMeters += stepM;
                        }
                    }
                    lastAcceptedBgLocation = new Location(location);
                }
            } else {
                lastAcceptedBgLocation = new Location(location);
            }
            // Drain any screen-off backlog before resuming live emission so fixes remain FIFO-ordered.
            if (fixListener != null && !jsBackgrounded && BUFFERED_FIXES.isEmpty()) {
                liveTarget = fixListener;
            } else {
                while (BUFFERED_FIXES.size() >= MAX_BUFFERED_FIXES) {
                    BUFFERED_FIXES.pollFirst();
                }
                BUFFERED_FIXES.addLast(fixBundle);
                persistFixToDiskLocked(fixBundle);
                if (activeInstance != null && jsBackgrounded) {
                    long nowElapsed = SystemClock.elapsedRealtime();
                    if (nowElapsed - lastBgNotifyElapsedMs >= BG_FIX_NOTIFICATION_MIN_INTERVAL_MS) {
                        lastBgNotifyElapsedMs = nowElapsed;
                        bgRefreshTarget = activeInstance;
                    }
                }
            }
        }
        if (activeInstance != null) {
            activeInstance.renewWakeLockIfNeeded();
        }
        if (liveTarget != null) {
            liveTarget.onLocationFix(fixBundle);
        } else if (bgRefreshTarget != null) {
            bgRefreshTarget.refreshBackgroundNotificationNow();
        }
    }

    private static Bundle toFixBundle(@NonNull Location location) {
        Bundle bundle = new Bundle();
        bundle.putDouble("latitude", location.getLatitude());
        bundle.putDouble("longitude", location.getLongitude());
        double accuracyM = location.hasAccuracy() && Float.isFinite(location.getAccuracy())
            ? location.getAccuracy()
            : 999.0;
        bundle.putDouble("accuracyM", accuracyM);

        if (location.hasAltitude() && Double.isFinite(location.getAltitude())) {
            bundle.putDouble("altitudeM", location.getAltitude());
        }
        if (location.hasSpeed() && Float.isFinite(location.getSpeed())) {
            bundle.putDouble("speedMps", location.getSpeed());
        }
        if (location.hasBearing() && Float.isFinite(location.getBearing())) {
            bundle.putDouble("headingDeg", location.getBearing());
        }

        long timestamp = 0L;
        long fixElapsedNanos = location.getElapsedRealtimeNanos();
        synchronized (STATE_LOCK) {
            if (sessionElapsedNanos > 0L && sessionWallStartMs > 0L && fixElapsedNanos >= sessionElapsedNanos) {
                long deltaMs = (fixElapsedNanos - sessionElapsedNanos) / 1_000_000L;
                if (deltaMs >= 0L && deltaMs < 7L * 24L * 60L * 60L * 1000L) {
                    timestamp = sessionWallStartMs + deltaMs;
                }
            }
        }
        if (timestamp <= 0L) {
            timestamp = location.getTime() > 0L ? location.getTime() : System.currentTimeMillis();
        }
        bundle.putLong("timestamp", timestamp);
        bundle.putString("provider", "native-foreground-gnss");
        return bundle;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        initDiskBuffer(this);
        createNotificationChannel();
        fusedClient = LocationServices.getFusedLocationProviderClient(this);
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (intent == null) {
            if (!isRunning()) {
                stopSelf();
            }
            return START_NOT_STICKY;
        }
        String action = intent.getAction() != null ? intent.getAction() : ACTION_START;

        if (ACTION_STOP.equals(action)) {
            shutdownService(true);
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE_NOTIFICATION.equals(action)) {
            if (!isRunning() || !hasFineLocationPermission()) {
                stopSelf();
                return START_NOT_STICKY;
            }
            applyNotificationExtras(intent);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, buildNotification(currentTitle, currentSubtitle));
            }
            return START_NOT_STICKY;
        }

        // Android 14+ throws SecurityException if a location FGS starts without ACCESS_FINE_LOCATION.
        if (!hasFineLocationPermission()) {
            shutdownService(false);
            return START_NOT_STICKY;
        }

        boolean startingFreshRun;
        synchronized (STATE_LOCK) {
            startingFreshRun = !running;
            if (startingFreshRun) {
                BUFFERED_FIXES.clear();
                clearPersistedFixesLocked();
            }
        }
        if (startingFreshRun) {
            currentTitle = DEFAULT_TITLE;
            currentSubtitle = DEFAULT_SUBTITLE;
            synchronized (STATE_LOCK) {
                sessionStartElapsedRealtimeMs = SystemClock.elapsedRealtime();
                sessionWallStartMs = System.currentTimeMillis();
                sessionElapsedNanos = SystemClock.elapsedRealtimeNanos();
                latestDistanceMeters = 0.0;
                lastBgNotifyElapsedMs = 0L;
                lastAcceptedBgLocation = null;
            }
        }
        applyNotificationExtras(intent);

        Notification notification = buildNotification(currentTitle, currentSubtitle);

        int foregroundType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            : 0;
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, foregroundType);
        } catch (SecurityException | IllegalStateException ex) {
            shutdownService(false);
            return START_NOT_STICKY;
        }

        synchronized (STATE_LOCK) {
            running = true;
            activeInstance = this;
        }
        locationDisabledReported = false;
        registerProvidersReceiver();
        acquireWakeLock();
        if (!startLocationUpdates()) {
            shutdownService(true);
            return START_NOT_STICKY;
        }
        if (isJsBackgrounded()) {
            refreshBackgroundNotificationNow();
        }

        return START_REDELIVER_INTENT;
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        unregisterProvidersReceiver();
        stopLocationUpdates();
        releaseWakeLock();
        synchronized (STATE_LOCK) {
            running = false;
            if (activeInstance == this) {
                activeInstance = null;
            }
        }
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIFICATION_ID);
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void applyNotificationExtras(@Nullable Intent intent) {
        if (intent == null) {
            return;
        }
        String nextTitle = intent.getStringExtra(EXTRA_TITLE);
        String nextSubtitle = intent.getStringExtra(EXTRA_SUBTITLE);
        if (nextTitle != null && !nextTitle.isEmpty()) {
            currentTitle = nextTitle;
        }
        if (nextSubtitle != null && !nextSubtitle.isEmpty()) {
            currentSubtitle = nextSubtitle;
        }
        if (intent.hasExtra(EXTRA_ELAPSED_MS)) {
            long elapsedMs = Math.max(0L, intent.getLongExtra(EXTRA_ELAPSED_MS, 0L));
            synchronized (STATE_LOCK) {
                sessionStartElapsedRealtimeMs = SystemClock.elapsedRealtime() - elapsedMs;
            }
        }
        if (intent.hasExtra(EXTRA_DISTANCE_M)) {
            double distanceM = Math.max(0.0, intent.getDoubleExtra(EXTRA_DISTANCE_M, 0.0));
            synchronized (STATE_LOCK) {
                latestDistanceMeters = distanceM;
            }
        }
    }

    private boolean hasFineLocationPermission() {
        return ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean startLocationUpdates() {
        if (fusedClient == null) {
            fusedClient = LocationServices.getFusedLocationProviderClient(this);
        }
        if (locationUpdatesActive) {
            return true;
        }
        if (!hasFineLocationPermission()) {
            return false;
        }

        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000L)
            .setGranularity(Granularity.GRANULARITY_FINE)
            .setMinUpdateIntervalMillis(1000L)
            .setMinUpdateDistanceMeters(0f)
            .setWaitForAccurateLocation(false)
            .build();
        try {
            fusedClient.requestLocationUpdates(request, locationCallback, Looper.getMainLooper());
            locationUpdatesActive = true;
            if (currentLocationCts != null) {
                currentLocationCts.cancel();
            }
            currentLocationCts = new CancellationTokenSource();
            fusedClient
                .getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, currentLocationCts.getToken())
                .addOnSuccessListener((location) -> {
                    if (locationUpdatesActive && location != null) {
                        handleIncomingLocation(location);
                    }
                });
            return true;
        } catch (SecurityException ex) {
            locationUpdatesActive = false;
            return false;
        }
    }

    private void stopLocationUpdates() {
        if (currentLocationCts != null) {
            currentLocationCts.cancel();
            currentLocationCts = null;
        }
        if (fusedClient != null && locationUpdatesActive) {
            fusedClient.removeLocationUpdates(locationCallback);
        }
        locationUpdatesActive = false;
    }

    private void shutdownService(boolean stopForegroundNotification) {
        mainHandler.removeCallbacksAndMessages(null);
        unregisterProvidersReceiver();
        stopLocationUpdates();
        releaseWakeLock();
        synchronized (STATE_LOCK) {
            running = false;
            if (activeInstance == this) {
                activeInstance = null;
            }
        }
        if (stopForegroundNotification) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(NOTIFICATION_ID);
            }
        }
        stopSelf();
    }

    private void registerProvidersReceiver() {
        if (providersReceiverRegistered) {
            return;
        }
        try {
            IntentFilter filter = new IntentFilter(LocationManager.PROVIDERS_CHANGED_ACTION);
            ContextCompat.registerReceiver(
                this,
                providersChangedReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            );
            providersReceiverRegistered = true;
        } catch (RuntimeException ignored) {
            providersReceiverRegistered = false;
        }
    }

    private void unregisterProvidersReceiver() {
        if (!providersReceiverRegistered) {
            return;
        }
        try {
            unregisterReceiver(providersChangedReceiver);
        } catch (IllegalArgumentException ignored) {
            // Receiver already unregistered.
        }
        providersReceiverRegistered = false;
    }

    private void acquireWakeLock() {
        synchronized (wakeLockSync) {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK,
                        "RacePulsePH::RunTrackingWakeLock"
                    );
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
                wakeLockAcquiredAtElapsedMs = SystemClock.elapsedRealtime();
            }
        }
    }

    private void renewWakeLockIfNeeded() {
        synchronized (wakeLockSync) {
            if (wakeLock == null) {
                return;
            }
            long now = SystemClock.elapsedRealtime();
            if (!wakeLock.isHeld() || (wakeLockAcquiredAtElapsedMs > 0L && now - wakeLockAcquiredAtElapsedMs >= WAKE_LOCK_RENEW_THRESHOLD_MS)) {
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
                wakeLockAcquiredAtElapsedMs = now;
            }
        }
    }

    private void releaseWakeLock() {
        synchronized (wakeLockSync) {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (RuntimeException ignored) {
                    // WakeLock may already be released after its 6h safety timeout.
                }
            }
            wakeLock = null;
            wakeLockAcquiredAtElapsedMs = 0L;
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Active GPS run tracking updates");
            channel.setShowBadge(false);
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String title, String subtitle) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );

        long currentElapsedMs;
        synchronized (STATE_LOCK) {
            currentElapsedMs = sessionStartElapsedRealtimeMs > 0L
                ? Math.max(0L, SystemClock.elapsedRealtime() - sessionStartElapsedRealtimeMs)
                : 0L;
        }
        long startWallMs = System.currentTimeMillis() - currentElapsedMs;

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(true)
            .setWhen(startWallMs)
            .setUsesChronometer(true)
            .setCategory(NotificationCompat.CATEGORY_WORKOUT)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(contentIntent)
            .build();
    }
}
