package com.racepulseph.app;

import androidx.annotation.NonNull;
import com.google.android.gms.wearable.MessageEvent;
import com.google.android.gms.wearable.WearableListenerService;
import java.nio.charset.StandardCharsets;

/**
 * Receives commands and GPS checkpoint crossing events from paired Wear OS watches
 * even when the phone app is backgrounded in a runner's vest or pocket.
 */
public class WearPhoneListenerService extends WearableListenerService {

    @Override
    public void onMessageReceived(@NonNull MessageEvent messageEvent) {
        String path = messageEvent.getPath();
        String payload = new String(messageEvent.getData(), StandardCharsets.UTF_8);

        if (WearSyncPlugin.PATH_WATCH_COMMAND.equals(path)) {
            WearSyncPlugin.dispatchWatchCommand(payload);
        } else if (WearSyncPlugin.PATH_WATCH_CHECKPOINT_PASS.equals(path)) {
            WearSyncPlugin.dispatchWatchCheckpointPass(payload);
        } else if (WearSyncPlugin.PATH_WATCH_BEACON.equals(path)) {
            WearSyncPlugin.dispatchWatchBeacon(payload);
        } else {
            super.onMessageReceived(messageEvent);
        }
    }
}
