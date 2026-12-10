package com.racepulseph.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.PutDataMapRequest;
import com.google.android.gms.wearable.PutDataRequest;
import com.google.android.gms.wearable.Wearable;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Bridges RacePulsePH's Capacitor phone app with the native Wear OS runner app
 * via Google Play Services Wearable Data Layer (DataClient + MessageClient).
 */
@CapacitorPlugin(name = "WearSync")
public class WearSyncPlugin extends Plugin {

    public static final String PATH_COURSE_CONTEXT = "/racepulse/course";
    public static final String PATH_LIVE_STATE = "/racepulse/live_state";
    public static final String PATH_WATCH_COMMAND = "/racepulse/watch_command";
    public static final String PATH_WATCH_CHECKPOINT_PASS = "/racepulse/checkpoint_pass";
    public static final String PATH_WATCH_BEACON = "/racepulse/watch_beacon";

    private static final String EVENT_CONNECTION_CHANGED = "watchConnectionChanged";
    private static final String EVENT_WATCH_COMMAND = "watchCommand";
    private static final String EVENT_WATCH_CHECKPOINT = "watchCheckpointPass";
    private static final String EVENT_WATCH_BEACON = "watchBeaconReceived";

    private static final Object BRIDGE_LOCK = new Object();
    @Nullable
    private static WearSyncPlugin activeInstance;
    private static final ArrayDeque<JSObject> PENDING_CHECKPOINTS = new ArrayDeque<>();

    public static void dispatchWatchCommand(@NonNull String payloadJson) {
        JSObject obj;
        try {
            obj = new JSObject(payloadJson);
        } catch (JSONException ex) {
            obj = new JSObject();
            obj.put("command", payloadJson.trim());
            obj.put("timestamp", System.currentTimeMillis());
        }
        WearSyncPlugin target;
        synchronized (BRIDGE_LOCK) {
            target = activeInstance;
        }
        if (target != null) {
            target.notifyListeners(EVENT_WATCH_COMMAND, obj);
        }
    }

    public static void dispatchWatchCheckpointPass(@NonNull String payloadJson) {
        JSObject obj;
        try {
            obj = new JSObject(payloadJson);
        } catch (JSONException ex) {
            return;
        }
        WearSyncPlugin target;
        synchronized (BRIDGE_LOCK) {
            target = activeInstance;
            if (target == null) {
                while (PENDING_CHECKPOINTS.size() >= 32) {
                    PENDING_CHECKPOINTS.pollFirst();
                }
                PENDING_CHECKPOINTS.addLast(obj);
                return;
            }
        }
        target.notifyListeners(EVENT_WATCH_CHECKPOINT, obj);
    }

    public static void dispatchWatchBeacon(@NonNull String payloadJson) {
        JSObject obj;
        try {
            obj = new JSObject(payloadJson);
        } catch (JSONException ex) {
            return;
        }
        WearSyncPlugin target;
        synchronized (BRIDGE_LOCK) {
            target = activeInstance;
        }
        if (target != null) {
            target.notifyListeners(EVENT_WATCH_BEACON, obj);
        }
    }

    @Override
    public void load() {
        super.load();
        ArrayDeque<JSObject> buffered;
        synchronized (BRIDGE_LOCK) {
            activeInstance = this;
            buffered = new ArrayDeque<>(PENDING_CHECKPOINTS);
            PENDING_CHECKPOINTS.clear();
        }
        while (!buffered.isEmpty()) {
            notifyListeners(EVENT_WATCH_CHECKPOINT, buffered.pollFirst());
        }
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (BRIDGE_LOCK) {
            if (activeInstance == this) {
                activeInstance = null;
            }
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getConnectedWatches(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject empty = new JSObject();
            empty.put("connected", false);
            empty.put("nodeCount", 0);
            empty.put("watchNames", new JSArray());
            call.resolve(empty);
            return;
        }
        Wearable.getNodeClient(context)
            .getConnectedNodes()
            .addOnSuccessListener((nodes) -> {
                JSArray names = new JSArray();
                for (Node node : nodes) {
                    names.put(node.getDisplayName());
                }
                JSObject ret = new JSObject();
                ret.put("connected", !nodes.isEmpty());
                ret.put("nodeCount", nodes.size());
                ret.put("watchNames", names);
                call.resolve(ret);
            })
            .addOnFailureListener((err) -> {
                JSObject fallback = new JSObject();
                fallback.put("connected", false);
                fallback.put("nodeCount", 0);
                fallback.put("watchNames", new JSArray());
                call.resolve(fallback);
            });
    }

    @PluginMethod
    public void syncCourseContext(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("synced", false);
            call.resolve(ret);
            return;
        }
        JSONObject data = call.getData();
        String json = data != null ? data.toString() : "{}";
        PutDataMapRequest request = PutDataMapRequest.create(PATH_COURSE_CONTEXT);
        request.getDataMap().putString("payloadJson", json);
        request.getDataMap().putLong("updatedAtMs", System.currentTimeMillis());
        PutDataRequest putReq = request.asPutDataRequest().setUrgent();

        Wearable.getDataClient(context)
            .putDataItem(putReq)
            .addOnSuccessListener((item) -> {
                JSObject ret = new JSObject();
                ret.put("synced", true);
                call.resolve(ret);
            })
            .addOnFailureListener((err) -> {
                JSObject ret = new JSObject();
                ret.put("synced", false);
                call.resolve(ret);
            });
    }

    @PluginMethod
    public void syncLiveState(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            JSObject ret = new JSObject();
            ret.put("synced", false);
            call.resolve(ret);
            return;
        }
        JSONObject data = call.getData();
        byte[] bytes = (data != null ? data.toString() : "{}").getBytes(StandardCharsets.UTF_8);

        Wearable.getNodeClient(context)
            .getConnectedNodes()
            .addOnSuccessListener((nodes) -> {
                if (nodes.isEmpty()) {
                    JSObject ret = new JSObject();
                    ret.put("synced", false);
                    call.resolve(ret);
                    return;
                }
                for (Node node : nodes) {
                    Wearable.getMessageClient(context).sendMessage(node.getId(), PATH_LIVE_STATE, bytes);
                }
                JSObject ret = new JSObject();
                ret.put("synced", true);
                call.resolve(ret);
            })
            .addOnFailureListener((err) -> {
                JSObject ret = new JSObject();
                ret.put("synced", false);
                call.resolve(ret);
            });
    }
}
