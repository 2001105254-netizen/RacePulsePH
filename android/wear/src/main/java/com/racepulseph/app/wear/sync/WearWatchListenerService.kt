package com.racepulseph.app.wear.sync

import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService
import java.nio.charset.StandardCharsets

/**
 * Listens for GPX course updates and live state sync packets pushed from the paired
 * RacePulsePH phone app via Google Play Services Wearable Data Layer.
 */
class WearWatchListenerService : WearableListenerService() {

    override fun onDataChanged(dataEvents: DataEventBuffer) {
        for (event in dataEvents) {
            if (event.type != DataEvent.TYPE_CHANGED) continue
            if (event.dataItem.uri.path == WearDataLayerRepository.PATH_COURSE_CONTEXT) {
                val dataMap = DataMapItem.fromDataItem(event.dataItem).dataMap
                val payloadJson = dataMap.getString("payloadJson")
                if (!payloadJson.isNullOrBlank()) {
                    WearDataLayerRepository.onCoursePayloadReceived(this, payloadJson)
                }
            }
        }
    }

    override fun onMessageReceived(messageEvent: MessageEvent) {
        if (messageEvent.path == WearDataLayerRepository.PATH_LIVE_STATE) {
            val payload = String(messageEvent.data, StandardCharsets.UTF_8)
            WearDataLayerRepository.onLiveStateReceived(payload)
            WearDataLayerRepository.flushPendingCheckpoints(this)
        } else {
            super.onMessageReceived(messageEvent)
        }
    }
}
