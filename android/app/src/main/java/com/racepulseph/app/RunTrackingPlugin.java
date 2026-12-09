package com.racepulseph.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.ActivityResultRegistryOwner;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.common.api.ResolvableApiException;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.LocationSettingsRequest;
import com.google.android.gms.location.Priority;
import java.util.List;

@CapacitorPlugin(
    name = "RunTracking",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        ),
        @Permission(
            alias = "notifications",
            strings = {
                Manifest.permission.POST_NOTIFICATIONS
            }
        )
    }
)
public class RunTrackingPlugin extends Plugin {

    private static final String EVENT_LOCATION_FIX = "locationFix";
    private static final String EVENT_HEADING_UPDATE = "headingUpdate";
    private static final String EVENT_TRACKING_ERROR = "trackingError";
    private static final String EVENT_BUFFERED_FIXES_AVAILABLE = "bufferedFixesAvailable";
    private static final String MODE_NATIVE = "native-foreground-service";
    private static final String DEFAULT_TITLE = "RacePulsePH Run Recording";
    private static final String DEFAULT_SUBTITLE = "Tracking live GPS pace and distance";
    private static final String PREFS_NAME = "racepulse_run_tracking_prefs";
    private static final String KEY_ASKED_LOCATION = "asked_location_once";
    private static final String KEY_ASKED_NOTIFICATIONS = "asked_notifications_once";
    private static final String LOCATION_DISABLED_PROMPT_ERR =
        "LOCATION_DISABLED: Location (GPS) is turned off. Turn on Location to detect your GPS signal and record your run.";
    private static final String LOCATION_DISABLED_SETTINGS_ERR =
        "LOCATION_DISABLED: Location (GPS) is turned off. Open Location Settings to enable GPS.";

    private final RunTrackingForegroundService.FixListener fixListener = this::dispatchLocationFix;
    private final RunTrackingForegroundService.ErrorListener errorListener = this::dispatchTrackingError;
    @Nullable
    private CompassSensorManager compassManager;

    @Nullable
    private ActivityResultLauncher<IntentSenderRequest> locationSettingsLauncher;
    @Nullable
    private PluginCall pendingSettingsCall;
    private boolean pendingSettingsShouldStart = false;

    @Override
    public void load() {
        RunTrackingForegroundService.setJsBackgrounded(false);
        Activity activity = getActivity();
        if (activity instanceof ActivityResultRegistryOwner && locationSettingsLauncher == null) {
            locationSettingsLauncher = ((ActivityResultRegistryOwner) activity)
                .getActivityResultRegistry()
                .register(
                    "racepulse_location_settings",
                    new ActivityResultContracts.StartIntentSenderForResult(),
                    this::handleLocationSettingsResult
                );
        }
        if (RunTrackingForegroundService.isRunning()) {
            RunTrackingForegroundService.setFixListener(fixListener);
            RunTrackingForegroundService.setErrorListener(errorListener);
        }
    }

    @PluginMethod
    public void checkDeviceReadiness(PluginCall call) {
        call.resolve(buildReadinessObject());
    }

    @PluginMethod
    public void ensureTrackingReady(PluginCall call) {
        boolean requestNotifications = !Boolean.FALSE.equals(call.getBoolean("requestNotifications", true));
        call.getData().put("requestNotifications", requestNotifications);
        call.getData().put("_shouldStartAfterReady", false);
        beginReadinessFlow(call);
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        call.getData().put("requestNotifications", true);
        call.getData().put("_shouldStartAfterReady", true);
        beginReadinessFlow(call);
    }

    private void beginReadinessFlow(@NonNull PluginCall call) {
        if (!hasFineLocationPermission()) {
            requestPermissionForAlias("location", call, "locationPermsCallback");
            return;
        }
        continueAfterLocationPermission(call);
    }

    @PermissionCallback
    private void locationPermsCallback(PluginCall call) {
        if (call == null) {
            return;
        }
        markPermissionAsked(KEY_ASKED_LOCATION);
        if (!hasFineLocationPermission()) {
            call.reject("Precise location permission is required to detect your GPS signal and record runs.");
            return;
        }
        continueAfterLocationPermission(call);
    }

    private void continueAfterLocationPermission(@NonNull PluginCall call) {
        boolean requestNotifications = !Boolean.FALSE.equals(call.getBoolean("requestNotifications", true));
        if (requestNotifications && shouldPromptForNotifications()) {
            requestPermissionForAlias("notifications", call, "notificationsPermsCallback");
            return;
        }
        verifyDeviceLocationSettings(call);
    }

    @PermissionCallback
    private void notificationsPermsCallback(PluginCall call) {
        if (call == null) {
            return;
        }
        markPermissionAsked(KEY_ASKED_NOTIFICATIONS);
        if (!hasFineLocationPermission()) {
            call.reject("Precise location permission is required to detect your GPS signal and record runs.");
            return;
        }
        verifyDeviceLocationSettings(call);
    }

    private void verifyDeviceLocationSettings(@NonNull PluginCall call) {
        boolean shouldStart = Boolean.TRUE.equals(call.getBoolean("_shouldStartAfterReady", false));
        Context context = getContext();
        Activity activity = getActivity();

        if (activity == null) {
            if (!RunTrackingForegroundService.isDeviceLocationEnabled(context)) {
                call.reject(LOCATION_DISABLED_SETTINGS_ERR);
                return;
            }
            completeReadinessOrStart(call, shouldStart);
            return;
        }

        LocationRequest highAccuracyRequest = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000L).build();
        LocationSettingsRequest settingsRequest = new LocationSettingsRequest.Builder()
            .addLocationRequest(highAccuracyRequest)
            .setAlwaysShow(true)
            .build();

        LocationServices.getSettingsClient(activity)
            .checkLocationSettings(settingsRequest)
            .addOnSuccessListener(response -> {
                Context ctx = getContext();
                if (ctx == null || getBridge() == null) {
                    return;
                }
                if (!RunTrackingForegroundService.isDeviceLocationEnabled(ctx)) {
                    call.reject(LOCATION_DISABLED_SETTINGS_ERR);
                    return;
                }
                completeReadinessOrStart(call, shouldStart);
            })
            .addOnFailureListener(err -> {
                Context ctx = getContext();
                if (ctx == null || getBridge() == null) {
                    return;
                }
                if (err instanceof ResolvableApiException && locationSettingsLauncher != null) {
                    ResolvableApiException resolvable = (ResolvableApiException) err;
                    if (pendingSettingsCall != null && pendingSettingsCall != call) {
                        pendingSettingsCall.reject("Superseded by a newer location check.");
                    }
                    pendingSettingsCall = call;
                    pendingSettingsShouldStart = shouldStart;
                    try {
                        IntentSenderRequest intentRequest = new IntentSenderRequest.Builder(resolvable.getResolution()).build();
                        locationSettingsLauncher.launch(intentRequest);
                        return;
                    } catch (RuntimeException launchEx) {
                        pendingSettingsCall = null;
                        pendingSettingsShouldStart = false;
                        call.reject(LOCATION_DISABLED_SETTINGS_ERR, launchEx);
                        return;
                    }
                }
                if (!RunTrackingForegroundService.isDeviceLocationEnabled(ctx)) {
                    call.reject(LOCATION_DISABLED_SETTINGS_ERR);
                } else {
                    completeReadinessOrStart(call, shouldStart);
                }
            });
    }

    private void handleLocationSettingsResult(@Nullable ActivityResult result) {
        PluginCall call = pendingSettingsCall;
        boolean shouldStart = pendingSettingsShouldStart;
        pendingSettingsCall = null;
        pendingSettingsShouldStart = false;
        if (call == null) {
            return;
        }
        Context ctx = getContext();
        if (ctx == null || getBridge() == null) {
            call.reject("Plugin unavailable before location settings resolved.");
            return;
        }
        boolean enabled = RunTrackingForegroundService.isDeviceLocationEnabled(ctx);
        if (enabled) {
            completeReadinessOrStart(call, shouldStart);
        } else {
            call.reject(LOCATION_DISABLED_PROMPT_ERR);
        }
    }

    private void completeReadinessOrStart(@NonNull PluginCall call, boolean shouldStart) {
        if (shouldStart) {
            launchForegroundServiceAndResolve(call);
            return;
        }
        JSObject ret = buildReadinessObject();
        ret.put("ready", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        Activity activity = getActivity();
        Context targetContext = activity != null ? activity : getContext();
        Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
        if (activity == null) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            targetContext.startActivity(intent);
            call.resolve();
        } catch (RuntimeException ex) {
            call.reject("Unable to open Android Location Settings.", ex);
        }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Activity activity = getActivity();
        Context context = getContext();
        Context targetContext = activity != null ? activity : context;
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.fromParts("package", context.getPackageName(), null));
        if (activity == null) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            targetContext.startActivity(intent);
            call.resolve();
        } catch (RuntimeException ex) {
            call.reject("Unable to open RacePulsePH App Settings.", ex);
        }
    }

    @PluginMethod
    public void updateNotification(PluginCall call) {
        if (!RunTrackingForegroundService.isRunning()) {
            call.resolve();
            return;
        }
        String title = call.getString("title", DEFAULT_TITLE);
        String subtitle = call.getString("subtitle", DEFAULT_SUBTITLE);
        Double elapsedObj = call.getDouble("elapsedMs");
        long elapsedMs = elapsedObj != null && Double.isFinite(elapsedObj) ? Math.max(0L, elapsedObj.longValue()) : -1L;
        Double distanceObj = call.getDouble("distanceM");
        double distanceM = distanceObj != null && Double.isFinite(distanceObj) ? Math.max(0.0, distanceObj) : -1.0;

        RunTrackingForegroundService.updateNotificationInProcess(
            title != null ? title : DEFAULT_TITLE,
            subtitle != null ? subtitle : DEFAULT_SUBTITLE,
            elapsedMs,
            distanceM
        );
        call.resolve();
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        RunTrackingForegroundService.clearFixListener(fixListener);
        RunTrackingForegroundService.clearErrorListener(errorListener);
        if (compassManager != null) {
            compassManager.stop();
            compassManager = null;
        }
        RunTrackingForegroundService.setJsBackgrounded(false);
        Context context = getContext();
        context.stopService(new Intent(context, RunTrackingForegroundService.class));

        JSObject ret = new JSObject();
        ret.put("active", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void getBufferedFixes(PluginCall call) {
        List<Bundle> drained = RunTrackingForegroundService.drainBufferedFixes();
        JSArray fixes = new JSArray();
        for (Bundle bundle : drained) {
            fixes.put(RunTrackingForegroundService.bundleToJsObject(bundle));
        }
        JSObject ret = new JSObject();
        ret.put("fixes", fixes);
        call.resolve(ret);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("active", RunTrackingForegroundService.isRunning());
        ret.put("bufferedCount", RunTrackingForegroundService.getBufferedCount());
        ret.put("mode", MODE_NATIVE);
        call.resolve(ret);
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        RunTrackingForegroundService.setJsBackgrounded(true);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        RunTrackingForegroundService.setJsBackgrounded(false);
        if (RunTrackingForegroundService.isRunning()) {
            RunTrackingForegroundService.setFixListener(fixListener);
            RunTrackingForegroundService.setErrorListener(errorListener);
            int bufferedCount = RunTrackingForegroundService.getBufferedCount();
            if (bufferedCount > 0) {
                JSObject payload = new JSObject();
                payload.put("bufferedCount", bufferedCount);
                notifyListeners(EVENT_BUFFERED_FIXES_AVAILABLE, payload);
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        RunTrackingForegroundService.clearFixListener(fixListener);
        RunTrackingForegroundService.clearErrorListener(errorListener);
        if (compassManager != null) {
            compassManager.stop();
            compassManager = null;
        }
        if (locationSettingsLauncher != null) {
            locationSettingsLauncher.unregister();
            locationSettingsLauncher = null;
        }
        if (pendingSettingsCall != null) {
            pendingSettingsCall.reject("Plugin destroyed before location settings resolved.");
            pendingSettingsCall = null;
            pendingSettingsShouldStart = false;
        }
        super.handleOnDestroy();
    }

    private boolean hasFineLocationPermission() {
        return getPermissionState("location") == PermissionState.GRANTED
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasNotificationsPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true;
        }
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean shouldPromptForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || hasNotificationsPermission()) {
            return false;
        }
        boolean askedOnce = getPrefs().getBoolean(KEY_ASKED_NOTIFICATIONS, false);
        Activity activity = getActivity();
        boolean showRationale = activity != null
            && ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.POST_NOTIFICATIONS);
        return !askedOnce || showRationale;
    }

    private String resolvePermissionStatus(@NonNull String permission, @NonNull String askedKey, boolean granted) {
        if (granted) {
            return "granted";
        }
        boolean askedOnce = getPrefs().getBoolean(askedKey, false);
        Activity activity = getActivity();
        if (activity == null) {
            return "prompt";
        }
        boolean showRationale = ActivityCompat.shouldShowRequestPermissionRationale(activity, permission);
        if (askedOnce && !showRationale) {
            return "denied";
        }
        return "prompt";
    }

    private JSObject buildReadinessObject() {
        boolean locEnabled = RunTrackingForegroundService.isDeviceLocationEnabled(getContext());
        String locPerm = resolvePermissionStatus(
            Manifest.permission.ACCESS_FINE_LOCATION,
            KEY_ASKED_LOCATION,
            hasFineLocationPermission()
        );
        String notifPerm = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            ? "granted"
            : resolvePermissionStatus(
                Manifest.permission.POST_NOTIFICATIONS,
                KEY_ASKED_NOTIFICATIONS,
                hasNotificationsPermission()
            );

        JSObject ret = new JSObject();
        ret.put("locationPermission", locPerm);
        ret.put("notificationsPermission", notifPerm);
        ret.put("locationEnabled", locEnabled);
        ret.put("mode", MODE_NATIVE);
        return ret;
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private void markPermissionAsked(@NonNull String key) {
        getPrefs().edit().putBoolean(key, true).apply();
    }

    private void attachNotificationMetrics(@NonNull Intent intent, @NonNull PluginCall call) {
        Double elapsedObj = call.getDouble("elapsedMs");
        if (elapsedObj != null && Double.isFinite(elapsedObj)) {
            intent.putExtra(RunTrackingForegroundService.EXTRA_ELAPSED_MS, Math.max(0L, elapsedObj.longValue()));
        }
        Double distanceObj = call.getDouble("distanceM");
        if (distanceObj != null && Double.isFinite(distanceObj)) {
            intent.putExtra(RunTrackingForegroundService.EXTRA_DISTANCE_M, Math.max(0.0, distanceObj));
        }
    }

    private void launchForegroundServiceAndResolve(@NonNull PluginCall call) {
        if (!hasFineLocationPermission()) {
            call.reject("Precise location permission is required for background run tracking.");
            return;
        }
        if (!RunTrackingForegroundService.isDeviceLocationEnabled(getContext())) {
            call.reject(LOCATION_DISABLED_SETTINGS_ERR);
            return;
        }
        String title = call.getString("title", DEFAULT_TITLE);
        String subtitle = call.getString("subtitle", DEFAULT_SUBTITLE);

        RunTrackingForegroundService.clearBufferedFixesIfIdle();
        RunTrackingForegroundService.setJsBackgrounded(false);
        RunTrackingForegroundService.setFixListener(fixListener);
        RunTrackingForegroundService.setErrorListener(errorListener);

        Context context = getContext();
        Intent startIntent = new Intent(context, RunTrackingForegroundService.class);
        startIntent.setAction(RunTrackingForegroundService.ACTION_START);
        startIntent.putExtra(RunTrackingForegroundService.EXTRA_TITLE, title);
        startIntent.putExtra(RunTrackingForegroundService.EXTRA_SUBTITLE, subtitle);
        attachNotificationMetrics(startIntent, call);
        try {
            ContextCompat.startForegroundService(context, startIntent);
        } catch (RuntimeException ex) {
            RunTrackingForegroundService.clearFixListener(fixListener);
            RunTrackingForegroundService.clearErrorListener(errorListener);
            call.reject("Unable to start background run tracking service.", ex);
            return;
        }

        JSObject ret = new JSObject();
        ret.put("active", true);
        ret.put("mode", MODE_NATIVE);
        call.resolve(ret);
    }

    @PluginMethod
    public void startCompass(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("supported", false);
            call.resolve(ret);
            return;
        }
        if (compassManager == null) {
            compassManager = new CompassSensorManager(context);
        }
        boolean started = compassManager.start((headingDeg, accuracy, timestampMs) -> {
            JSObject obj = new JSObject();
            obj.put("headingDeg", headingDeg);
            obj.put("accuracy", accuracy);
            obj.put("timestamp", timestampMs);
            notifyListeners(EVENT_HEADING_UPDATE, obj);
        });
        JSObject ret = new JSObject();
        ret.put("supported", started);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopCompass(PluginCall call) {
        if (compassManager != null) {
            compassManager.stop();
        }
        call.resolve();
    }

    private void dispatchLocationFix(@NonNull Bundle fixBundle) {
        notifyListeners(EVENT_LOCATION_FIX, RunTrackingForegroundService.bundleToJsObject(fixBundle));
    }

    private void dispatchTrackingError(int code, @NonNull String message) {
        JSObject err = new JSObject();
        err.put("code", code);
        err.put("message", message);
        notifyListeners(EVENT_TRACKING_ERROR, err);
    }
}
