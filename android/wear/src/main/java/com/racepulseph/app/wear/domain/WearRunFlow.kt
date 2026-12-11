package com.racepulseph.app.wear.domain

import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

enum class WearRunStage {
    CALIBRATING,
    RECORDING,
    PAUSED,
    SUMMARY,
}

data class WearRunSummary(
    val courseTitle: String,
    val distanceLabel: String,
    val distanceKmText: String,
    val durationText: String,
    val avgPaceText: String,
    val checkpointsText: String,
    val hasPendingSync: Boolean,
    val pendingSyncCount: Int,
)

/**
 * Pure Strava-style Wear OS session lifecycle reducer and telemetry formatters.
 * Lifecycle: CALIBRATING (Pre-run Start) -> RECORDING <-> PAUSED (3-page Pager: Controls | Map | Stats)
 * -> SUMMARY (Post-run Sync Card) -> CALIBRATING.
 */
object WearRunFlow {

    fun onStart(current: WearRunStage): WearRunStage = when (current) {
        WearRunStage.CALIBRATING, WearRunStage.SUMMARY -> WearRunStage.RECORDING
        else -> current
    }

    fun onPause(current: WearRunStage): WearRunStage =
        if (current == WearRunStage.RECORDING) WearRunStage.PAUSED else current

    fun onResume(current: WearRunStage): WearRunStage =
        if (current == WearRunStage.PAUSED) WearRunStage.RECORDING else current

    fun onFinish(current: WearRunStage): WearRunStage = when (current) {
        WearRunStage.RECORDING, WearRunStage.PAUSED -> WearRunStage.SUMMARY
        else -> current
    }

    fun onDismissSummary(current: WearRunStage): WearRunStage =
        if (current == WearRunStage.SUMMARY) WearRunStage.CALIBRATING else current

    fun buildSummary(
        courseName: String?,
        distanceLabel: String?,
        distanceM: Double,
        elapsedMs: Long,
        passedCheckpointCount: Int,
        totalCheckpointCount: Int,
        pendingSyncCount: Int,
    ): WearRunSummary {
        val safeDistM = if (distanceM.isFinite() && distanceM > 0.0) distanceM else 0.0
        val safeElapsedMs = max(0L, elapsedMs)
        val safePassed = max(0, passedCheckpointCount)
        val safeTotal = max(0, totalCheckpointCount)
        val safePending = max(0, pendingSyncCount)
        val avgSpeedMps = if (safeDistM >= 10.0 && safeElapsedMs >= 1000L) {
            safeDistM / (safeElapsedMs / 1000.0)
        } else {
            0.0
        }
        return WearRunSummary(
            courseTitle = courseName?.takeIf { it.isNotBlank() } ?: "Free Trail Run",
            distanceLabel = distanceLabel?.takeIf { it.isNotBlank() } ?: "RUN",
            distanceKmText = String.format(Locale.US, "%.2f", safeDistM / 1000.0),
            durationText = formatDuration(safeElapsedMs),
            avgPaceText = formatPace(avgSpeedMps),
            checkpointsText = if (safeTotal > 0) "$safePassed/$safeTotal" else "$safePassed",
            hasPendingSync = safePending > 0,
            pendingSyncCount = safePending,
        )
    }

    fun findNextCheckpoint(
        course: WearCourseContext?,
        passedIds: Set<String>,
        currentChainageM: Double,
    ): WearCheckpoint? {
        val checkpoints = course?.checkpoints.orEmpty()
        if (checkpoints.isEmpty()) return null
        val safeChainage = if (currentChainageM.isFinite()) currentChainageM else 0.0
        return checkpoints
            .filter { !passedIds.contains(it.id) && it.chainageM >= safeChainage - 50.0 }
            .minByOrNull { it.chainageM }
            ?: checkpoints.firstOrNull { !passedIds.contains(it.id) }
    }

    fun formatPace(speedMps: Double): String {
        if (!speedMps.isFinite() || speedMps < 0.45) return "--:--"
        val secPerKm = (1000.0 / speedMps).roundToInt()
        return String.format(Locale.US, "%d:%02d", secPerKm / 60, secPerKm % 60)
    }

    fun formatDuration(elapsedMs: Long): String {
        val totalSec = max(0L, elapsedMs / 1000L)
        val hrs = totalSec / 3600L
        val mins = (totalSec % 3600L) / 60L
        val secs = totalSec % 60L
        return if (hrs > 0L) {
            String.format(Locale.US, "%d:%02d:%02d", hrs, mins, secs)
        } else {
            String.format(Locale.US, "%02d:%02d", mins, secs)
        }
    }
}
