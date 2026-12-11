package com.racepulseph.app.wear.domain

import kotlin.math.abs

enum class PaceEffortZone(val label: String) {
    IDLE("READY"),
    EASY("EASY"),
    TEMPO("TEMPO"),
    THRESHOLD("FAST"),
    SPRINT("PEAK"),
}

data class PaceZoneReading(
    val zone: PaceEffortZone,
    val label: String,
    val normalizedFill: Float,
)

data class PagerDepthTransform(
    val scale: Float,
    val alpha: Float,
    val rotationYDeg: Float,
)

data class CheckpointArcPip(
    val id: String,
    val fraction: Float,
    val passed: Boolean,
    val isFinish: Boolean,
)

/**
 * Pure math utilities for Wear OS circular bezel gauges, shortest-path compass damping,
 * Strava-style pace effort arcs, 3D pager parallax, and hold-to-finish safety progress.
 */
object WearHudMetrics {

    fun shortestAngularDeltaDeg(fromDeg: Double, toDeg: Double): Double {
        if (!fromDeg.isFinite() || !toDeg.isFinite()) return 0.0
        var delta = (toDeg - fromDeg) % 360.0
        if (delta > 180.0) delta -= 360.0
        if (delta < -180.0) delta += 360.0
        return delta
    }

    fun advanceContinuousAngle(currentUnwrappedDeg: Double, targetHeadingDeg: Double): Double {
        if (!currentUnwrappedDeg.isFinite() || !targetHeadingDeg.isFinite()) return 0.0
        val normalizedCurrent = ((currentUnwrappedDeg % 360.0) + 360.0) % 360.0
        val delta = shortestAngularDeltaDeg(normalizedCurrent, targetHeadingDeg)
        return currentUnwrappedDeg + delta
    }

    fun classifyPaceZone(speedMps: Double): PaceZoneReading {
        if (!speedMps.isFinite() || speedMps < 0.45) {
            return PaceZoneReading(PaceEffortZone.IDLE, PaceEffortZone.IDLE.label, 0f)
        }
        val zone = when {
            speedMps < 2.667 -> PaceEffortZone.EASY       // slower than 6:15/km
            speedMps < 3.175 -> PaceEffortZone.TEMPO      // 5:15 to 6:15/km
            speedMps < 3.846 -> PaceEffortZone.THRESHOLD  // 4:20 to 5:15/km
            else -> PaceEffortZone.SPRINT                 // faster than 4:20/km
        }
        val normalized = ((speedMps - 1.2) / 3.4).toFloat().coerceIn(0.18f, 1.0f)
        return PaceZoneReading(zone = zone, label = zone.label, normalizedFill = normalized)
    }

    fun computePagerDepthTransform(pageOffset: Float): PagerDepthTransform {
        val clamped = if (pageOffset.isFinite()) pageOffset.coerceIn(-1.25f, 1.25f) else 0f
        val absOffset = abs(clamped).coerceIn(0f, 1f)
        return PagerDepthTransform(
            scale = 1f - (absOffset * 0.14f),
            alpha = 1f - (absOffset * 0.65f),
            rotationYDeg = -clamped * 14f,
        )
    }

    fun computeCheckpointArcPips(
        course: WearCourseContext?,
        passedIds: Set<String>,
    ): List<CheckpointArcPip> {
        val total = course?.totalDistanceM ?: 0.0
        if (course == null || !total.isFinite() || total <= 0.0) return emptyList()
        return course.checkpoints.map { cp ->
            val fraction = (cp.chainageM / total).toFloat().coerceIn(0f, 1f)
            CheckpointArcPip(
                id = cp.id,
                fraction = fraction,
                passed = passedIds.contains(cp.id),
                isFinish = cp.kind.equals("finish", ignoreCase = true),
            )
        }
    }

    fun computeHoldProgress(heldMs: Long, requiredMs: Long = 900L): Float {
        if (requiredMs <= 0L || heldMs <= 0L) return 0f
        return (heldMs.toFloat() / requiredMs.toFloat()).coerceIn(0f, 1f)
    }
}
