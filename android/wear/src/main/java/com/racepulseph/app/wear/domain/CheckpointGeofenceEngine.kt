package com.racepulseph.app.wear.domain

import kotlin.math.max
import kotlin.math.min

data class WearCheckpointPass(
    val raceId: String,
    val publicationId: String?,
    val checkpointId: String,
    val markerName: String,
    val lat: Double,
    val lon: Double,
    val rawLat: Double,
    val rawLon: Double,
    val accuracyM: Double,
    val chainageM: Double,
    val headingDeg: Double?,
    val crossedAtMs: Long,
)

data class WearWatchBeacon(
    val raceId: String,
    val publicationId: String?,
    val lat: Double,
    val lon: Double,
    val accuracyM: Double,
    val fixAtMs: Long,
    val onCourse: Boolean,
    val chainageM: Double?,
    val batteryPct: Int?,
)

/**
 * Battery- and safety-adaptive smartwatch GPS beacon cadence (ElastiCast INFOCOM 2023;
 * Hochreiter ECSA-12 2025): 5s off-course burst, 30s low-battery or power-saver mode,
 * and 15s default on-course interval.
 */
object WatchBeaconCadence {
    const val OFF_COURSE_INTERVAL_MS = 5_000L
    const val LOW_POWER_INTERVAL_MS = 30_000L
    const val DEFAULT_INTERVAL_MS = 15_000L

    fun computeIntervalMs(
        onCourse: Boolean,
        batteryPct: Int? = null,
        lowPowerMode: Boolean = false,
    ): Long {
        if (!onCourse) return OFF_COURSE_INTERVAL_MS
        if (lowPowerMode) return LOW_POWER_INTERVAL_MS
        if (batteryPct != null && batteryPct in 0..20) return LOW_POWER_INTERVAL_MS
        return DEFAULT_INTERVAL_MS
    }

    fun shouldEmitBeacon(
        lastEmitMs: Long,
        nowMs: Long,
        onCourse: Boolean,
        batteryPct: Int? = null,
        lowPowerMode: Boolean = false,
    ): Boolean {
        if (lastEmitMs <= 0L) return true
        val intervalMs = computeIntervalMs(onCourse, batteryPct, lowPowerMode)
        return (nowMs - lastEmitMs) >= intervalMs
    }
}

class CheckpointGeofenceEngine(
    private val baseRadiusM: Double = 35.0,
) {
    private val triggeredIds = LinkedHashSet<String>()
    private var lastChainageM: Double? = null

    fun reset() {
        triggeredIds.clear()
        lastChainageM = null
    }

    fun passedIds(): Set<String> = triggeredIds.toSet()

    fun evaluate(
        course: WearCourseContext,
        snappedLat: Double,
        snappedLon: Double,
        rawLat: Double,
        rawLon: Double,
        accuracyM: Double,
        chainageM: Double?,
        onCourse: Boolean,
        headingDeg: Double?,
        timestampMs: Long,
    ): List<WearCheckpointPass> {
        val triggered = ArrayList<WearCheckpointPass>()
        if (accuracyM.isFinite() && accuracyM <= 65.0) {
            val effectiveRadius = min(60.0, max(baseRadiusM, baseRadiusM + min(20.0, accuracyM * 0.35)))
            for (cp in course.checkpoints) {
                // Start and Finish timing is strictly RFID scanner only; GPS/GPX triggers intermediate checkpoints only.
                val normalizedKind = cp.kind.trim().lowercase()
                if (normalizedKind == "start" || normalizedKind == "finish") continue
                if (triggeredIds.contains(cp.id)) continue
                val distM = GpsRouteMatcher.haversineMeters(rawLat, rawLon, cp.lat, cp.lon)
                val insideGeofence = distM <= effectiveRadius
                val crossedChainage =
                    onCourse &&
                        chainageM != null &&
                        lastChainageM != null &&
                        lastChainageM!! < cp.chainageM &&
                        chainageM >= cp.chainageM &&
                        chainageM <= cp.chainageM + 65.0 &&
                        distM <= 90.0

                if (insideGeofence || crossedChainage) {
                    triggeredIds.add(cp.id)
                    triggered.add(
                        WearCheckpointPass(
                            raceId = course.raceId,
                            publicationId = course.publicationId,
                            checkpointId = cp.id,
                            markerName = cp.label,
                            lat = snappedLat,
                            lon = snappedLon,
                            rawLat = rawLat,
                            rawLon = rawLon,
                            accuracyM = accuracyM,
                            chainageM = chainageM ?: cp.chainageM,
                            headingDeg = headingDeg,
                            crossedAtMs = timestampMs,
                        ),
                    )
                }
            }
        }
        if (chainageM != null && chainageM.isFinite()) {
            lastChainageM = chainageM
        }
        return triggered
    }
}
