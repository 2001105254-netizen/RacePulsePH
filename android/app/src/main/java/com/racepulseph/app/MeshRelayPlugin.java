package com.racepulseph.app;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.AdvertisingSet;
import android.bluetooth.le.AdvertisingSetCallback;
import android.bluetooth.le.AdvertisingSetParameters;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.ParcelUuid;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

/**
 * Native Android BLE Opportunistic Mesh Relay plugin (grounded in TeamPhone 2017,
 * Offline Finding Network / ElastiCast INFOCOM 2023, and LifeLink ECMI 2026).
 *
 * Broadcasts compact signed runner GPS beacons via BLE Service Data and passively
 * collects beacons from nearby runners and Wear OS smartwatches with zero cellular
 * or internet connectivity.
 */
@CapacitorPlugin(
    name = "MeshRelay",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_ADVERTISE
            }
        ),
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION
            }
        )
    }
)
public class MeshRelayPlugin extends Plugin {

    private static final ParcelUuid SERVICE_UUID = new ParcelUuid(
        UUID.fromString("0000fd91-0000-1000-8000-00805f9b34fb")
    );
    private static final String EVENT_PEER_BEACON = "peerBeaconReceived";

    private final Object lock = new Object();
    @Nullable
    private BluetoothLeAdvertiser advertiser;
    @Nullable
    private BluetoothLeScanner scanner;
    @Nullable
    private AdvertisingSet activeAdvertisingSet;
    private boolean scanning = false;
    private boolean advertising = false;
    @Nullable
    private String currentBeaconWire = null;

    private final ScanCallback scanCallback = new ScanCallback() {
        @Override
        public void onScanResult(int callbackType, ScanResult result) {
            handleScanResult(result);
        }

        @Override
        public void onBatchScanResults(List<ScanResult> results) {
            for (ScanResult result : results) {
                handleScanResult(result);
            }
        }
    };

    private final AdvertiseCallback legacyAdvertiseCallback = new AdvertiseCallback() {
        @Override
        public void onStartSuccess(AdvertiseSettings settingsInEffect) {
            synchronized (lock) {
                advertising = true;
            }
        }

        @Override
        public void onStartFailure(int errorCode) {
            synchronized (lock) {
                advertising = false;
            }
        }
    };

    @Nullable
    private AdvertisingSetCallback extendedAdvertiseCallback;

    private void handleScanResult(@Nullable ScanResult result) {
        if (result == null) return;
        ScanRecord record = result.getScanRecord();
        if (record == null) return;
        byte[] payload = record.getServiceData(SERVICE_UUID);
        if (payload == null || payload.length == 0 || payload.length > 512) return;
        String wire = new String(payload, StandardCharsets.UTF_8).trim();
        if (wire.isEmpty()) return;
        synchronized (lock) {
            if (wire.equals(currentBeaconWire)) {
                return;
            }
        }
        JSObject event = new JSObject();
        event.put("wire", wire);
        event.put("rssi", result.getRssi());
        event.put("receivedAtMs", System.currentTimeMillis());
        notifyListeners(EVENT_PEER_BEACON, event);
    }

    private boolean hasBlePermissions(@NonNull Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN)
                == PackageManager.PERMISSION_GRANTED
                && ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_ADVERTISE)
                == PackageManager.PERMISSION_GRANTED;
        }
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    @Nullable
    private BluetoothAdapter getBluetoothAdapter(@NonNull Context context) {
        BluetoothManager manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        return manager != null ? manager.getAdapter() : null;
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        Context context = getContext();
        JSObject ret = new JSObject();
        if (context == null) {
            ret.put("available", false);
            ret.put("permissionsGranted", false);
            ret.put("advertising", false);
            ret.put("scanning", false);
            call.resolve(ret);
            return;
        }
        BluetoothAdapter adapter = getBluetoothAdapter(context);
        boolean ready = adapter != null && adapter.isEnabled();
        boolean perms = hasBlePermissions(context);
        boolean extendedSupported = ready
            && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && adapter.isLeExtendedAdvertisingSupported();
        synchronized (lock) {
            ret.put("available", ready && adapter.getBluetoothLeScanner() != null);
            ret.put("permissionsGranted", perms);
            ret.put("extendedAdvertisingSupported", extendedSupported);
            ret.put("advertising", advertising);
            ret.put("scanning", scanning);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void requestRelayPermissions(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            call.resolve(ret);
            return;
        }
        if (hasBlePermissions(context)) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            requestPermissionForAlias("bluetooth", call, "bluetoothPermissionCallback");
        } else {
            requestPermissionForAlias("location", call, "bluetoothPermissionCallback");
        }
    }

    @PermissionCallback
    private void bluetoothPermissionCallback(PluginCall call) {
        Context context = getContext();
        JSObject ret = new JSObject();
        ret.put("granted", context != null && hasBlePermissions(context));
        call.resolve(ret);
    }

    @PluginMethod
    public void startRelay(PluginCall call) {
        Context context = getContext();
        String wire = call.getString("beaconWire", "");
        int intervalMs = call.getInt("intervalMs", 15_000);
        if (context == null || !hasBlePermissions(context)) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("reason", "permissions_missing");
            call.resolve(ret);
            return;
        }
        BluetoothAdapter adapter = getBluetoothAdapter(context);
        if (adapter == null || !adapter.isEnabled()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("reason", "bluetooth_disabled");
            call.resolve(ret);
            return;
        }
        startScanningInternal(adapter);
        if (wire != null && !wire.isEmpty()) {
            startAdvertisingInternal(adapter, wire, intervalMs);
        }
        JSObject ret = new JSObject();
        synchronized (lock) {
            ret.put("started", scanning || advertising);
            ret.put("scanning", scanning);
            ret.put("advertising", advertising);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void updateBeacon(PluginCall call) {
        Context context = getContext();
        String wire = call.getString("beaconWire", "");
        int intervalMs = call.getInt("intervalMs", 15_000);
        if (context == null || wire == null || wire.isEmpty() || !hasBlePermissions(context)) {
            JSObject ret = new JSObject();
            ret.put("updated", false);
            call.resolve(ret);
            return;
        }
        BluetoothAdapter adapter = getBluetoothAdapter(context);
        if (adapter == null || !adapter.isEnabled()) {
            JSObject ret = new JSObject();
            ret.put("updated", false);
            call.resolve(ret);
            return;
        }
        startAdvertisingInternal(adapter, wire, intervalMs);
        JSObject ret = new JSObject();
        synchronized (lock) {
            ret.put("updated", advertising);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void stopRelay(PluginCall call) {
        stopAllInternal();
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    private void startScanningInternal(@NonNull BluetoothAdapter adapter) {
        synchronized (lock) {
            if (scanning) return;
            scanner = adapter.getBluetoothLeScanner();
            if (scanner == null) return;
            try {
                ScanFilter filter = new ScanFilter.Builder().setServiceUuid(SERVICE_UUID).build();
                ScanSettings settings = new ScanSettings.Builder()
                    .setScanMode(ScanSettings.SCAN_MODE_LOW_POWER)
                    .build();
                scanner.startScan(Collections.singletonList(filter), settings, scanCallback);
                scanning = true;
            } catch (SecurityException | IllegalStateException ignored) {
                scanning = false;
            }
        }
    }

    private void startAdvertisingInternal(@NonNull BluetoothAdapter adapter, @NonNull String wire, int intervalMs) {
        byte[] bytes = wire.getBytes(StandardCharsets.UTF_8);
        synchronized (lock) {
            stopAdvertisingLocked();
            currentBeaconWire = wire;
            advertiser = adapter.getBluetoothLeAdvertiser();
            if (advertiser == null) return;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && adapter.isLeExtendedAdvertisingSupported() && bytes.length <= 230) {
                    int advInterval = intervalMs <= 5_000
                        ? AdvertisingSetParameters.INTERVAL_LOW
                        : intervalMs >= 30_000
                            ? AdvertisingSetParameters.INTERVAL_HIGH
                            : AdvertisingSetParameters.INTERVAL_MEDIUM;
                    AdvertisingSetParameters params = new AdvertisingSetParameters.Builder()
                        .setLegacyMode(false)
                        .setConnectable(false)
                        .setScannable(false)
                        .setInterval(advInterval)
                        .setTxPowerLevel(AdvertisingSetParameters.TX_POWER_MEDIUM)
                        .build();
                    AdvertiseData data = new AdvertiseData.Builder()
                        .setIncludeDeviceName(false)
                        .addServiceUuid(SERVICE_UUID)
                        .addServiceData(SERVICE_UUID, bytes)
                        .build();
                    extendedAdvertiseCallback = new AdvertisingSetCallback() {
                        @Override
                        public void onAdvertisingSetStarted(AdvertisingSet advertisingSet, int txPower, int status) {
                            synchronized (lock) {
                                if (status == AdvertisingSetCallback.ADVERTISE_SUCCESS) {
                                    activeAdvertisingSet = advertisingSet;
                                    advertising = true;
                                } else {
                                    advertising = false;
                                }
                            }
                        }

                        @Override
                        public void onAdvertisingSetStopped(AdvertisingSet advertisingSet) {
                            synchronized (lock) {
                                activeAdvertisingSet = null;
                                advertising = false;
                            }
                        }
                    };
                    advertiser.startAdvertisingSet(params, data, null, null, null, extendedAdvertiseCallback);
                    advertising = true;
                } else if (bytes.length <= 24) {
                    AdvertiseSettings settings = new AdvertiseSettings.Builder()
                        .setAdvertiseMode(intervalMs <= 5_000 ? AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY : AdvertiseSettings.ADVERTISE_MODE_LOW_POWER)
                        .setConnectable(false)
                        .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
                        .build();
                    AdvertiseData data = new AdvertiseData.Builder()
                        .setIncludeDeviceName(false)
                        .addServiceUuid(SERVICE_UUID)
                        .addServiceData(SERVICE_UUID, bytes)
                        .build();
                    advertiser.startAdvertising(settings, data, legacyAdvertiseCallback);
                }
            } catch (SecurityException | IllegalStateException | IllegalArgumentException ignored) {
                advertising = false;
            }
        }
    }

    private void stopAdvertisingLocked() {
        if (advertiser != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && extendedAdvertiseCallback != null) {
                    advertiser.stopAdvertisingSet(extendedAdvertiseCallback);
                }
                advertiser.stopAdvertising(legacyAdvertiseCallback);
            } catch (SecurityException | IllegalStateException ignored) {
                // Best-effort BLE stop
            }
        }
        extendedAdvertiseCallback = null;
        activeAdvertisingSet = null;
        advertising = false;
    }

    private void stopAllInternal() {
        synchronized (lock) {
            stopAdvertisingLocked();
            if (scanner != null && scanning) {
                try {
                    scanner.stopScan(scanCallback);
                } catch (SecurityException | IllegalStateException ignored) {
                    // Best-effort BLE scan stop
                }
            }
            scanning = false;
            currentBeaconWire = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopAllInternal();
        super.handleOnDestroy();
    }
}
