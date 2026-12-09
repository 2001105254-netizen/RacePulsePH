package com.racepulseph.app.wear.domain

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class CompassAccuracy {
    HIGH,
    MEDIUM,
    LOW,
    UNRELIABLE,
    UNAVAILABLE,
}

enum class HeadingSource {
    COMPASS,
    GPS,
    FUSED,
    ROUTE_TANGENT,
    NONE,
}

data class FusedHeadingState(
    val headingDeg: Double? = null,
    val compassHeadingDeg: Double? = null,
    val gpsHeadingDeg: Double? = null,
    val compassAccuracy: CompassAccuracy = CompassAccuracy.UNAVAILABLE,
    val source: HeadingSource = HeadingSource.NONE,
    val needsCalibration: Boolean = false,
)

object CompassHeadingEngine {
    private const val COMPASS_ONLY_MAX_SPEED_MPS = 0.8
    private const val FULL_GPS_BLEND_SPEED_MPS = 2.6
    private const val MAX_GPS_WEIGHT = 0.88
    private const val COMPASS_EMA_ALPHA = 0.28
    private const val MOVING_EMA_ALPHA = 0.36
    private val CARDINALS = arrayOf("N", "NE", "E", "SE", "S", "SW", "W", "NW")

    fun normalizeAngleDeg(deg: Double): Double {
        if (!deg.isFinite()) return 0.0
        val wrapped = ((deg % 360.0) + 360.0) % 360.0
        return if (wrapped == 360.0) 0.0 else wrapped
    }

    fun shortestAngleDeltaDeg(fromDeg: Double, toDeg: Double): Double {
        val a = normalizeAngleDeg(fromDeg)
        val b = normalizeAngleDeg(toDeg)
        var delta = b - a
        if (delta > 180.0) delta -= 360.0
        if (delta <= -180.0) delta += 360.0
        return delta
    }

    fun circularLerpDeg(fromDeg: Double, toDeg: Double, weight: Double): Double {
        val w = max(0.0, min(1.0, weight))
        val delta = shortestAngleDeltaDeg(fromDeg, toDeg)
        return normalizeAngleDeg(fromDeg + delta * w)
    }

    fun cardinalLabel(headingDeg: Double?): String {
        if (headingDeg == null || !headingDeg.isFinite()) return "--"
        val idx = (normalizeAngleDeg(headingDeg) / 45.0).roundToInt() % 8
        return CARDINALS[idx]
    }

    fun update(
        prev: FusedHeadingState,
        compassHeadingDeg: Double? = null,
        compassAccuracy: CompassAccuracy = prev.compassAccuracy,
        gpsHeadingDeg: Double? = null,
        gpsAccuracyM: Double = 15.0,
        speedMps: Double = 0.0,
        routeTangentDeg: Double? = null,
    ): FusedHeadingState {
        val hasCompass = compassHeadingDeg != null && compassHeadingDeg.isFinite()
        val compassUsable =
            hasCompass && compassAccuracy != CompassAccuracy.UNRELIABLE && compassAccuracy != CompassAccuracy.UNAVAILABLE
        val normCompass = if (hasCompass) normalizeAngleDeg(compassHeadingDeg!!) else prev.compassHeadingDeg

        val safeSpeed = if (speedMps.isFinite() && speedMps >= 0.0) speedMps else 0.0
        val hasGps = gpsHeadingDeg != null && gpsHeadingDeg.isFinite()
        val gpsUsable = hasGps && safeSpeed >= COMPASS_ONLY_MAX_SPEED_MPS && gpsAccuracyM <= 45.0
        val normGps = if (hasGps) normalizeAngleDeg(gpsHeadingDeg!!) else prev.gpsHeadingDeg

        val needsCal = compassAccuracy == CompassAccuracy.UNRELIABLE || compassAccuracy == CompassAccuracy.LOW

        val targetDeg: Double
        val source: HeadingSource
        val alpha: Double

        when {
            compassUsable && gpsUsable -> {
                val speedRatio = max(
                    0.0,
                    min(1.0, (safeSpeed - COMPASS_ONLY_MAX_SPEED_MPS) / (FULL_GPS_BLEND_SPEED_MPS - COMPASS_ONLY_MAX_SPEED_MPS)),
                )
                val trustScale = when (compassAccuracy) {
                    CompassAccuracy.HIGH -> 1.0
                    CompassAccuracy.MEDIUM -> 0.7
                    else -> 0.35
                }
                val divergence = abs(shortestAngleDeltaDeg(normCompass!!, normGps!!))
                val anomalyBoost =
                    if (safeSpeed >= 1.8 && gpsAccuracyM <= 15.0 && divergence >= 45.0) {
                        min(0.14, ((divergence - 45.0) / 90.0) * 0.14)
                    } else 0.0
                val gpsWeight = min(0.97, speedRatio * MAX_GPS_WEIGHT + (1.0 - trustScale) * 0.25 + anomalyBoost)
                targetDeg = circularLerpDeg(normCompass, normGps, gpsWeight)
                source = HeadingSource.FUSED
                alpha = MOVING_EMA_ALPHA
            }
            gpsUsable -> {
                targetDeg = normGps!!
                source = HeadingSource.GPS
                alpha = MOVING_EMA_ALPHA
            }
            compassUsable -> {
                targetDeg = normCompass!!
                source = HeadingSource.COMPASS
                alpha = COMPASS_EMA_ALPHA
            }
            routeTangentDeg != null && routeTangentDeg.isFinite() -> {
                targetDeg = normalizeAngleDeg(routeTangentDeg)
                source = HeadingSource.ROUTE_TANGENT
                alpha = 0.5
            }
            else -> {
                return prev.copy(compassAccuracy = compassAccuracy, needsCalibration = needsCal)
            }
        }

        val smoothed = if (prev.headingDeg == null || prev.source == HeadingSource.NONE) {
            targetDeg
        } else {
            circularLerpDeg(prev.headingDeg, targetDeg, alpha)
        }

        return FusedHeadingState(
            headingDeg = (normalizeAngleDeg(smoothed) * 10.0).roundToInt() / 10.0,
            compassHeadingDeg = normCompass,
            gpsHeadingDeg = normGps,
            compassAccuracy = compassAccuracy,
            source = source,
            needsCalibration = needsCal,
        )
    }
}
