package com.racepulseph.app.wear.sync

import android.content.Context
import com.google.android.gms.wearable.Wearable
import com.racepulseph.app.wear.domain.GeoPoint
import com.racepulseph.app.wear.domain.GpsRouteMatcher
import com.racepulseph.app.wear.domain.WearCheckpoint
import com.racepulseph.app.wear.domain.WearCheckpointPass
import com.racepulseph.app.wear.domain.WearCourseContext
import com.racepulseph.app.wear.domain.WearWatchBeacon
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.time.Instant

data class PhoneMirrorSnapshot(
    val status: String = "setup",
    val elapsedMs: Long = 0L,
    val distanceM: Double = 0.0,
    val paceSecPerKm: Double? = null,
    val headingDeg: Double? = null,
    val onCourse: Boolean = true,
    val offRouteMeters: Double? = null,
    val nextCheckpointLabel: String? = null,
    val nextCheckpointDistM: Double? = null,
    val passedCheckpointIds: Set<String> = emptySet(),
    val updatedAtMs: Long = 0L,
)

object WearDataLayerRepository {
    const val PATH_COURSE_CONTEXT = "/racepulse/course"
    const val PATH_LIVE_STATE = "/racepulse/live_state"
    const val PATH_WATCH_COMMAND = "/racepulse/watch_command"
    const val PATH_WATCH_CHECKPOINT_PASS = "/racepulse/checkpoint_pass"
    const val PATH_WATCH_BEACON = "/racepulse/watch_beacon"

    private const val PREFS_NAME = "racepulse_wear_sync"
    private const val KEY_COURSE_JSON = "synced_course_json"
    private const val KEY_PENDING_CHECKPOINTS = "pending_checkpoint_passes"
    private const val KEY_PENDING_WATCH_BEACON = "pending_watch_beacon"

    private val _course = MutableStateFlow<WearCourseContext?>(null)
    val course: StateFlow<WearCourseContext?> = _course.asStateFlow()

    private val _phoneMirror = MutableStateFlow<PhoneMirrorSnapshot?>(null)
    val phoneMirror: StateFlow<PhoneMirrorSnapshot?> = _phoneMirror.asStateFlow()

    private val _pendingCheckpointCount = MutableStateFlow(0)
    val pendingCheckpointCount: StateFlow<Int> = _pendingCheckpointCount.asStateFlow()

    fun init(context: Context) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val savedCourse = prefs.getString(KEY_COURSE_JSON, null)
        if (!savedCourse.isNullOrBlank()) {
            parseCourseJson(savedCourse)?.let { _course.value = it }
        }
        _pendingCheckpointCount.value = loadPendingQueue(context).length()
        flushPendingCheckpoints(context)
    }

    fun onCoursePayloadReceived(context: Context, payloadJson: String) {
        val parsed = parseCourseJson(payloadJson) ?: return
        _course.value = parsed
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_COURSE_JSON, payloadJson)
            .apply()
    }

    fun onLiveStateReceived(payloadJson: String) {
        runCatching {
            val obj = JSONObject(payloadJson)
            val passedArr = obj.optJSONArray("passedCheckpointIds")
            val passed = LinkedHashSet<String>()
            if (passedArr != null) {
                for (i in 0 until passedArr.length()) {
                    val id = passedArr.optString(i, "")
                    if (id.isNotBlank()) passed.add(id)
                }
            }
            _phoneMirror.value = PhoneMirrorSnapshot(
                status = obj.optString("status", "setup"),
                elapsedMs = obj.optLong("elapsedMs", 0L),
                distanceM = obj.optDouble("distanceM", 0.0),
                paceSecPerKm = if (obj.isNull("paceSecPerKm")) null else obj.optDouble("paceSecPerKm"),
                headingDeg = if (obj.isNull("headingDeg")) null else obj.optDouble("headingDeg"),
                onCourse = obj.optBoolean("onCourse", true),
                offRouteMeters = if (obj.isNull("offRouteMeters")) null else obj.optDouble("offRouteMeters"),
                nextCheckpointLabel = obj.optString("nextCheckpointLabel").takeIf { it.isNotBlank() && it != "null" },
                nextCheckpointDistM = if (obj.isNull("nextCheckpointDistM")) null else obj.optDouble("nextCheckpointDistM"),
                passedCheckpointIds = passed,
                updatedAtMs = System.currentTimeMillis(),
            )
        }
    }

    fun sendWatchCommand(context: Context, command: String) {
        val payload = JSONObject().apply {
            put("command", command)
            put("timestamp", System.currentTimeMillis())
        }.toString().toByteArray(StandardCharsets.UTF_8)

        Wearable.getNodeClient(context.applicationContext)
            .connectedNodes
            .addOnSuccessListener { nodes ->
                for (node in nodes) {
                    Wearable.getMessageClient(context.applicationContext)
                        .sendMessage(node.id, PATH_WATCH_COMMAND, payload)
                }
            }
    }

    fun sendOrQueueCheckpointPass(context: Context, pass: WearCheckpointPass) {
        val appCtx = context.applicationContext
        val obj = JSONObject().apply {
            put("raceId", pass.raceId)
            if (!pass.publicationId.isNullOrBlank()) put("publicationId", pass.publicationId)
            put("checkpointId", pass.checkpointId)
            put("markerName", pass.markerName)
            put("lat", pass.lat)
            put("lon", pass.lon)
            put("rawLat", pass.rawLat)
            put("rawLon", pass.rawLon)
            put("accuracyM", pass.accuracyM)
            put("chainageM", pass.chainageM)
            if (pass.headingDeg != null && pass.headingDeg.isFinite()) put("headingDeg", pass.headingDeg)
            put("crossedAt", Instant.ofEpochMilli(pass.crossedAtMs).toString())
        }

        val queue = loadPendingQueue(appCtx)
        queue.put(obj)
        savePendingQueue(appCtx, queue)
        flushPendingCheckpoints(appCtx)
    }

    fun sendWatchBeacon(context: Context, beacon: WearWatchBeacon) {
        val appCtx = context.applicationContext
        val payloadObj = JSONObject().apply {
            put("raceId", beacon.raceId)
            if (!beacon.publicationId.isNullOrBlank()) put("publicationId", beacon.publicationId)
            put("lat", beacon.lat)
            put("lon", beacon.lon)
            put("accuracyM", beacon.accuracyM)
            put("fixAtMs", beacon.fixAtMs)
            put("onCourse", beacon.onCourse)
            if (beacon.chainageM != null && beacon.chainageM.isFinite() && beacon.chainageM >= 0.0) {
                put("chainageM", beacon.chainageM)
            }
            if (beacon.batteryPct != null && beacon.batteryPct in 0..100) {
                put("batteryPct", beacon.batteryPct)
            }
        }
        val payloadJson = payloadObj.toString()
        appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PENDING_WATCH_BEACON, payloadJson)
            .apply()
        flushPendingWatchBeacon(appCtx)
    }

    fun flushPendingWatchBeacon(context: Context) {
        val appCtx = context.applicationContext
        val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val pendingJson = prefs.getString(KEY_PENDING_WATCH_BEACON, null) ?: return
        if (pendingJson.isBlank()) return
        val bytes = pendingJson.toByteArray(StandardCharsets.UTF_8)

        Wearable.getNodeClient(appCtx)
            .connectedNodes
            .addOnSuccessListener { nodes ->
                val targetNode = nodes.firstOrNull() ?: return@addOnSuccessListener
                Wearable.getMessageClient(appCtx)
                    .sendMessage(targetNode.id, PATH_WATCH_BEACON, bytes)
                    .addOnSuccessListener {
                        if (prefs.getString(KEY_PENDING_WATCH_BEACON, null) == pendingJson) {
                            prefs.edit().remove(KEY_PENDING_WATCH_BEACON).apply()
                        }
                    }
            }
    }

    fun flushPendingCheckpoints(context: Context) {
        val appCtx = context.applicationContext
        flushPendingWatchBeacon(appCtx)
        val queue = loadPendingQueue(appCtx)
        if (queue.length() == 0) {
            _pendingCheckpointCount.value = 0
            return
        }

        Wearable.getNodeClient(appCtx)
            .connectedNodes
            .addOnSuccessListener { nodes ->
                val targetNode = nodes.firstOrNull() ?: return@addOnSuccessListener
                val client = Wearable.getMessageClient(appCtx)
                var dispatched = 0
                for (i in 0 until queue.length()) {
                    val item = queue.optJSONObject(i) ?: continue
                    val bytes = item.toString().toByteArray(StandardCharsets.UTF_8)
                    client.sendMessage(targetNode.id, PATH_WATCH_CHECKPOINT_PASS, bytes)
                    dispatched += 1
                }
                if (dispatched == queue.length()) {
                    savePendingQueue(appCtx, JSONArray())
                }
            }
    }

    private fun loadPendingQueue(context: Context): JSONArray {
        val raw = context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_PENDING_CHECKPOINTS, null)
        if (raw.isNullOrBlank()) return JSONArray()
        return runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
    }

    private fun savePendingQueue(context: Context, arr: JSONArray) {
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PENDING_CHECKPOINTS, arr.toString())
            .apply()
        _pendingCheckpointCount.value = arr.length()
    }

    fun parseCourseJson(rawJson: String): WearCourseContext? = runCatching {
        val obj = JSONObject(rawJson)
        val raceId = obj.optString("raceId", "").trim()
        if (raceId.isEmpty()) return null
        val polyArr = obj.optJSONArray("polyline") ?: JSONArray()
        val rawPts = ArrayList<GeoPoint>(polyArr.length())
        for (i in 0 until polyArr.length()) {
            val pair = polyArr.optJSONArray(i) ?: continue
            if (pair.length() < 2) continue
            val lat = pair.optDouble(0, Double.NaN)
            val lon = pair.optDouble(1, Double.NaN)
            if (lat.isFinite() && lon.isFinite()) {
                rawPts.add(GeoPoint(lat, lon))
            }
        }
        val polyline = GpsRouteMatcher.withCumulativeChainage(rawPts)

        val cpArr = obj.optJSONArray("checkpoints") ?: JSONArray()
        val checkpoints = ArrayList<WearCheckpoint>(cpArr.length())
        for (i in 0 until cpArr.length()) {
            val cp = cpArr.optJSONObject(i) ?: continue
            val id = cp.optString("id", "").trim()
            val lat = cp.optDouble("lat", Double.NaN)
            val lon = cp.optDouble("lon", Double.NaN)
            if (id.isEmpty() || !lat.isFinite() || !lon.isFinite()) continue
            checkpoints.add(
                WearCheckpoint(
                    id = id,
                    label = cp.optString("label", id),
                    lat = lat,
                    lon = lon,
                    chainageM = cp.optDouble("chainageM", 0.0),
                    mandatory = cp.optBoolean("mandatory", true),
                    kind = cp.optString("kind", "checkpoint").ifBlank { "checkpoint" },
                ),
            )
        }

        WearCourseContext(
            raceId = raceId,
            raceName = obj.optString("raceName", "Race Course"),
            distanceId = obj.optString("distanceId", ""),
            distanceLabel = obj.optString("distanceLabel", ""),
            publicationId = obj.optString("publicationId").takeIf { it.isNotBlank() && it != "null" },
            totalDistanceM = obj.optDouble("totalDistanceM", polyline.lastOrNull()?.chainageM ?: 0.0),
            routeSnapEnabled = obj.optBoolean("routeSnapEnabled", true),
            polyline = polyline,
            checkpoints = checkpoints,
        )
    }.getOrNull()
}
