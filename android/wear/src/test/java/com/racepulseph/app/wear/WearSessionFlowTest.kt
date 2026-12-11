package com.racepulseph.app.wear

import com.racepulseph.app.wear.domain.WearCheckpoint
import com.racepulseph.app.wear.domain.WearCourseContext
import com.racepulseph.app.wear.domain.WearRunFlow
import com.racepulseph.app.wear.domain.WearRunStage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WearSessionFlowTest {

    @Test
    fun stravaLifecycleTransitionsCleanlyThroughPreRunActivePauseSummaryAndDone() {
        assertEquals(WearRunStage.RECORDING, WearRunFlow.onStart(WearRunStage.CALIBRATING))
        assertEquals(WearRunStage.PAUSED, WearRunFlow.onPause(WearRunStage.RECORDING))
        assertEquals(WearRunStage.RECORDING, WearRunFlow.onResume(WearRunStage.PAUSED))
        assertEquals(WearRunStage.SUMMARY, WearRunFlow.onFinish(WearRunStage.RECORDING))
        assertEquals(WearRunStage.SUMMARY, WearRunFlow.onFinish(WearRunStage.PAUSED))
        assertEquals(WearRunStage.CALIBRATING, WearRunFlow.onDismissSummary(WearRunStage.SUMMARY))
    }

    @Test
    fun guardsInvalidTransitionsDeterministically() {
        assertEquals(WearRunStage.CALIBRATING, WearRunFlow.onPause(WearRunStage.CALIBRATING))
        assertEquals(WearRunStage.CALIBRATING, WearRunFlow.onFinish(WearRunStage.CALIBRATING))
        assertEquals(WearRunStage.RECORDING, WearRunFlow.onDismissSummary(WearRunStage.RECORDING))
    }

    @Test
    fun buildsAccuratePostRunSummaryAndHandlesZeroEdgeCases() {
        val summary = WearRunFlow.buildSummary(
            courseName = "Malaybalay Capitol Loop",
            distanceLabel = "5K",
            distanceM = 2850.0,
            elapsedMs = 15 * 60_000L,
            passedCheckpointCount = 2,
            totalCheckpointCount = 4,
            pendingSyncCount = 1,
        )
        assertEquals("2.85", summary.distanceKmText)
        assertEquals("15:00", summary.durationText)
        assertEquals("5:16", summary.avgPaceText)
        assertEquals("2/4", summary.checkpointsText)
        assertTrue(summary.hasPendingSync)

        val empty = WearRunFlow.buildSummary(
            courseName = null,
            distanceLabel = null,
            distanceM = Double.NaN,
            elapsedMs = -50L,
            passedCheckpointCount = 0,
            totalCheckpointCount = 0,
            pendingSyncCount = 0,
        )
        assertEquals("0.00", empty.distanceKmText)
        assertEquals("00:00", empty.durationText)
        assertEquals("--:--", empty.avgPaceText)
        assertFalse(empty.hasPendingSync)
    }

    @Test
    fun selectsNextUnpassedCheckpointAheadAlongCourse() {
        val course = WearCourseContext(
            raceId = "r1",
            raceName = "Malaybalay Capitol Loop",
            distanceId = "d5k",
            distanceLabel = "5K",
            totalDistanceM = 5748.0,
            checkpoints = listOf(
                WearCheckpoint("cp-start", "Start Arch", 8.1518, 125.1252, 0.0, true, "start"),
                WearCheckpoint("cp-1", "Barangay 9 Aid", 8.1558, 125.1292, 1450.0, true, "checkpoint"),
                WearCheckpoint("cp-2", "Capitol Grounds", 8.1636, 125.1292, 2950.0, true, "checkpoint"),
                WearCheckpoint("cp-finish", "Finish Arch", 8.1520, 125.1254, 5748.0, true, "finish"),
            ),
        )
        val next = WearRunFlow.findNextCheckpoint(course, setOf("cp-start", "cp-1"), 1900.0)
        assertEquals("cp-2", next?.id)
        val none = WearRunFlow.findNextCheckpoint(
            course,
            setOf("cp-start", "cp-1", "cp-2", "cp-finish"),
            5748.0,
        )
        assertNull(none)
    }
}
