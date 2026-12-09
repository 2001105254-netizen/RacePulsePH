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
