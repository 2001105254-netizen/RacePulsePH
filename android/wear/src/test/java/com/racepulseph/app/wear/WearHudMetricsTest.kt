package com.racepulseph.app.wear

import com.racepulseph.app.wear.domain.PaceEffortZone
import com.racepulseph.app.wear.domain.WearCheckpoint
import com.racepulseph.app.wear.domain.WearCourseContext
import com.racepulseph.app.wear.domain.WearHudMetrics
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WearHudMetricsTest {

    @Test
    fun shortestAngularDeltaWrapsCleanlyAcrossNorth() {
        assertEquals(10.0, WearHudMetrics.shortestAngularDeltaDeg(355.0, 5.0), 1e-6)
        assertEquals(-10.0, WearHudMetrics.shortestAngularDeltaDeg(5.0, 355.0), 1e-6)
        assertEquals(0.0, WearHudMetrics.shortestAngularDeltaDeg(90.0, 90.0), 1e-6)
        assertEquals(365.0, WearHudMetrics.advanceContinuousAngle(355.0, 5.0), 1e-6)
        assertEquals(-5.0, WearHudMetrics.advanceContinuousAngle(5.0, 355.0), 1e-6)
    }

    @Test
    fun paceEffortZoneClassifiesRunningSpeedsCorrectly() {
        assertEquals(PaceEffortZone.IDLE, WearHudMetrics.classifyPaceZone(0.1).zone)
        assertEquals(PaceEffortZone.EASY, WearHudMetrics.classifyPaceZone(2.3).zone)
        assertEquals(PaceEffortZone.TEMPO, WearHudMetrics.classifyPaceZone(3.09).zone)
        assertEquals(PaceEffortZone.THRESHOLD, WearHudMetrics.classifyPaceZone(3.55).zone)
        assertEquals(PaceEffortZone.SPRINT, WearHudMetrics.classifyPaceZone(4.35).zone)
        assertTrue(WearHudMetrics.classifyPaceZone(3.09).normalizedFill in 0.45f..0.75f)
    }

    @Test
    fun pagerDepthTransformPeaksAtCenterAndScalesSmoothlyOnEdges() {
        val center = WearHudMetrics.computePagerDepthTransform(0f)
        assertEquals(1f, center.scale, 1e-5f)
        assertEquals(1f, center.alpha, 1e-5f)
        assertEquals(0f, center.rotationYDeg, 1e-5f)

        val offRight = WearHudMetrics.computePagerDepthTransform(1f)
        assertTrue(offRight.scale in 0.82f..0.90f)
        assertTrue(offRight.alpha in 0.25f..0.45f)
        assertTrue(offRight.rotationYDeg < 0f)

        val offLeft = WearHudMetrics.computePagerDepthTransform(-1f)
        assertEquals(offRight.scale, offLeft.scale, 1e-5f)
        assertTrue(offLeft.rotationYDeg > 0f)
    }

    @Test
    fun checkpointArcFractionsProjectWithinUnitRange() {
        val course = WearCourseContext(
            raceId = "r1",
            raceName = "Malaybalay Capitol Loop",
            distanceId = "d-5k",
            distanceLabel = "5K",
            totalDistanceM = 5000.0,
            polyline = emptyList(),
            checkpoints = listOf(
                WearCheckpoint("cp-start", "Start", 8.15, 125.12, 0.0, true, "start"),
                WearCheckpoint("cp-1", "Brgy 9", 8.156, 125.13, 1500.0, true, "timing"),
                WearCheckpoint("cp-2", "Capitol", 8.163, 125.128, 3000.0, true, "timing"),
                WearCheckpoint("cp-fin", "Finish", 8.152, 125.125, 5000.0, true, "finish"),
            ),
        )
        val pips = WearHudMetrics.computeCheckpointArcPips(course, setOf("cp-start", "cp-1"))
        assertEquals(4, pips.size)
        assertEquals(0.0f, pips[0].fraction, 1e-4f)
        assertTrue(pips[0].passed)
        assertEquals(0.30f, pips[1].fraction, 1e-4f)
        assertTrue(pips[1].passed)
        assertEquals(0.60f, pips[2].fraction, 1e-4f)
        assertTrue(!pips[2].passed)
        assertEquals(1.0f, pips[3].fraction, 1e-4f)
        assertTrue(pips[3].isFinish)
    }

    @Test
    fun holdToFinishProgressClampsDeterministically() {
        assertEquals(0f, WearHudMetrics.computeHoldProgress(0L, 900L), 1e-5f)
        assertEquals(0.5f, WearHudMetrics.computeHoldProgress(450L, 900L), 1e-5f)
        assertEquals(1f, WearHudMetrics.computeHoldProgress(1200L, 900L), 1e-5f)
        assertEquals(0f, WearHudMetrics.computeHoldProgress(-50L, 900L), 1e-5f)
    }
}
