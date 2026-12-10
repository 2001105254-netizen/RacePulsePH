package com.racepulseph.app.wear.domain

import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

data class GeoPoint(
    val lat: Double,
    val lon: Double,
    val chainageM: Double = 0.0,
)

data class WearCheckpoint(
    val id: String,
    val label: String,
    val lat: Double,
    val lon: Double,
    val chainageM: Double,
    val mandatory: Boolean = true,
    val kind: String = "checkpoint",
)

data class WearCourseContext(
    val raceId: String,
    val raceName: String,
    val distanceId: String,
    val distanceLabel: String,
    val publicationId: String? = null,
    val totalDistanceM: Double,
    val routeSnapEnabled: Boolean = true,
    val polyline: List<GeoPoint> = emptyList(),
    val checkpoints: List<WearCheckpoint> = emptyList(),
)

data class RouteProjection(
    val snappedLat: Double,
    val snappedLon: Double,
    val chainageM: Double,
    val offRouteMeters: Double,
    val onCourse: Boolean,
    val routeTangentDeg: Double?,
    val bearingToCourseDeg: Double?,
    val distanceRemainingM: Double,
    val progressPct: Double,
)

enum class CalibrationPhase {
    ACQUIRING,
    STABILIZING,
    CALIBRATED,
    CANOPY_READY,
}

data class CalibrationSample(
    val lat: Double,
    val lon: Double,
    val accuracyM: Double,
    val timestampMs: Long,
)

data class CalibrationSnapshot(
    val phase: CalibrationPhase = CalibrationPhase.ACQUIRING,
    val sampleCount: Int = 0,
    val requiredSamples: Int = 3,
    val latestAccuracyM: Double? = null,
    val clusterSpreadM: Double? = null,
    val snappedLat: Double? = null,
    val snappedLon: Double? = null,
    val offRouteMeters: Double? = null,
    val routeAligned: Boolean = false,
    val isReady: Boolean = false,
    val statusText: String = "Waiting for GNSS lock...",
)

object GpsRouteMatcher {
    private const val EARTH_RADIUS_M = 6371000.0
    private const val DEFAULT_CORRIDOR_M = 50.0
    private const val HYSTERESIS_BONUS_M = 18.0
    private const val MAX_SAMPLE_WINDOW = 6

    fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val dLat = Math.toRadians(lat2 - lat1)
        val dLon = Math.toRadians(lon2 - lon1)
        val rLat1 = Math.toRadians(lat1)
        val rLat2 = Math.toRadians(lat2)
        val a = sin(dLat / 2.0) * sin(dLat / 2.0) +
            cos(rLat1) * cos(rLat2) * sin(dLon / 2.0) * sin(dLon / 2.0)
        return 2.0 * EARTH_RADIUS_M * atan2(sqrt(a), sqrt(max(0.0, 1.0 - a)))
    }

    fun computeBearingDeg(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val rLat1 = Math.toRadians(lat1)
        val rLat2 = Math.toRadians(lat2)
        val dLon = Math.toRadians(lon2 - lon1)
        val y = sin(dLon) * cos(rLat2)
        val x = cos(rLat1) * sin(rLat2) - sin(rLat1) * cos(rLat2) * cos(dLon)
        return ((Math.toDegrees(atan2(y, x)) % 360.0) + 360.0) % 360.0
    }

    fun withCumulativeChainage(rawPoints: List<GeoPoint>): List<GeoPoint> {
        if (rawPoints.isEmpty()) return emptyList()
        val result = ArrayList<GeoPoint>(rawPoints.size)
        var acc = 0.0
        result.add(rawPoints[0].copy(chainageM = 0.0))
        for (i in 1 until rawPoints.size) {
            val prev = rawPoints[i - 1]
            val curr = rawPoints[i]
            acc += haversineMeters(prev.lat, prev.lon, curr.lat, curr.lon)
            result.add(curr.copy(chainageM = acc))
        }
        return result
    }

    fun projectToRoute(
        polyline: List<GeoPoint>,
        lat: Double,
        lon: Double,
        accuracyM: Double = 10.0,
        previousChainageM: Double? = null,
        headingDeg: Double? = null,
        wasOnCourse: Boolean = false,
    ): RouteProjection? {
        if (polyline.size < 2) return null
        val totalDistanceM = max(1.0, polyline.last().chainageM)

        var bestScore = Double.POSITIVE_INFINITY
        var bestLat = polyline[0].lat
        var bestLon = polyline[0].lon
        var bestChainage = 0.0
        var bestOffset = Double.POSITIVE_INFINITY
        var bestTangent: Double? = null

        for (i in 1 until polyline.size) {
            val a = polyline[i - 1]
            val b = polyline[i]
            val cosLat = max(0.1, cos(((a.lat + b.lat) * PI) / 360.0))
            val mPerLat = 111132.0
            val mPerLon = 111320.0 * cosLat

            val ax = a.lon * mPerLon
            val ay = a.lat * mPerLat
            val bx = b.lon * mPerLon
            val by = b.lat * mPerLat
            val px = lon * mPerLon
            val py = lat * mPerLat

            val dx = bx - ax
            val dy = by - ay
            val lenSq = dx * dx + dy * dy
            val t = if (lenSq > 0.0) max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / lenSq)) else 0.0

            val projLat = a.lat + (b.lat - a.lat) * t
            val projLon = a.lon + (b.lon - a.lon) * t
            val offsetM = haversineMeters(lat, lon, projLat, projLon)
            val chainageM = a.chainageM + (b.chainageM - a.chainageM) * t
            val segTangent = computeBearingDeg(a.lat, a.lon, b.lat, b.lon)

            var score = offsetM
            if (previousChainageM != null) {
                val delta = chainageM - previousChainageM
                if (delta in -30.0..600.0) score -= 25.0
                else if (delta < -120.0) score += 80.0
                else if (delta > 1500.0) score += 60.0
            }
            if (headingDeg != null && headingDeg.isFinite()) {
                val diff = kotlin.math.abs(CompassHeadingEngine.shortestAngleDeltaDeg(headingDeg, segTangent))
                if (diff <= 45.0) score -= 25.0
                else if (diff >= 135.0) score += 40.0
            }

            if (score < bestScore) {
                bestScore = score
                bestLat = projLat
                bestLon = projLon
                bestChainage = chainageM
                bestOffset = offsetM
                bestTangent = segTangent
            }
        }

        val baseTolerance = max(45.0, min(55.0, 35.0 + accuracyM * 0.5))
        val tolerance = if (wasOnCourse) min(68.0, baseTolerance + HYSTERESIS_BONUS_M) else baseTolerance
        val onCourse = bestOffset <= tolerance
        val remaining = max(0.0, totalDistanceM - bestChainage)
        val pct = min(100.0, max(0.0, (bestChainage / totalDistanceM) * 100.0))
        val bearingToCourse = if (!onCourse) computeBearingDeg(lat, lon, bestLat, bestLon) else null

        return RouteProjection(
            snappedLat = bestLat,
            snappedLon = bestLon,
            chainageM = bestChainage,
            offRouteMeters = bestOffset,
            onCourse = onCourse,
            routeTangentDeg = bestTangent,
            bearingToCourseDeg = bearingToCourse,
            distanceRemainingM = remaining,
            progressPct = pct,
        )
    }

    fun evaluateCalibration(
        samples: List<CalibrationSample>,
        course: WearCourseContext?,
        requiredSamples: Int = 3,
    ): CalibrationSnapshot {
        val valid = samples.filter { it.accuracyM in 1.0..80.0 }.takeLast(MAX_SAMPLE_WINDOW)
        if (valid.isEmpty()) {
            val latest = samples.lastOrNull()?.accuracyM
            return CalibrationSnapshot(
                phase = CalibrationPhase.ACQUIRING,
                latestAccuracyM = latest,
                statusText = if (latest != null) "Wide signal (±${latest.roundToInt()}m)" else "Searching for GNSS...",
            )
        }

        var wSum = 0.0
        var latSum = 0.0
        var lonSum = 0.0
        for (s in valid) {
            val acc = max(2.0, s.accuracyM)
            val w = 1.0 / (acc * acc)
            wSum += w
            latSum += s.lat * w
            lonSum += s.lon * w
        }
        val cLat = latSum / wSum
        val cLon = lonSum / wSum
        val spreadM = valid.maxOf { haversineMeters(cLat, cLon, it.lat, it.lon) }
        val avgAcc = valid.map { it.accuracyM }.average()

        val proj = if (course != null && course.polyline.size >= 2) {
            projectToRoute(course.polyline, cLat, cLon, avgAcc)
        } else null

        val hasEnough = valid.size >= requiredSamples
        val phase = when {
            hasEnough && avgAcc <= 15.0 && spreadM <= 14.0 -> CalibrationPhase.CALIBRATED
            hasEnough && avgAcc <= 35.0 && spreadM <= 24.0 -> CalibrationPhase.CANOPY_READY
            else -> CalibrationPhase.STABILIZING
        }
        val isReady = phase == CalibrationPhase.CALIBRATED || phase == CalibrationPhase.CANOPY_READY
        val aligned = proj?.onCourse == true && (proj.offRouteMeters <= DEFAULT_CORRIDOR_M)

        val statusText = when (phase) {
            CalibrationPhase.CALIBRATED ->
                if (course != null && aligned) "Aligned ±${avgAcc.roundToInt()}m"
                else if (course != null && proj != null) "GPS ready · ${proj.offRouteMeters.roundToInt()}m off route"
                else "GPS calibrated ±${avgAcc.roundToInt()}m"
            CalibrationPhase.CANOPY_READY ->
                if (course != null && aligned) "Canopy lock · Aligned"
                else "Canopy lock ±${avgAcc.roundToInt()}m"
            else -> "Stabilizing ${valid.size}/$requiredSamples (±${valid.last().accuracyM.roundToInt()}m)"
        }

        return CalibrationSnapshot(
            phase = phase,
            sampleCount = valid.size,
            requiredSamples = requiredSamples,
            latestAccuracyM = valid.last().accuracyM,
            clusterSpreadM = spreadM,
            snappedLat = proj?.snappedLat ?: cLat,
            snappedLon = proj?.snappedLon ?: cLon,
            offRouteMeters = proj?.offRouteMeters,
            routeAligned = aligned,
            isReady = isReady,
            statusText = statusText,
        )
    }
}
