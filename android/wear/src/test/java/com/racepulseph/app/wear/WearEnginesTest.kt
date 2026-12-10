package com.racepulseph.app.wear.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class WearEnginesTest {

    private fun buildTestCourse(): WearCourseContext {
        val pts = GpsRouteMatcher.withCumulativeChainage(
            listOf(
                GeoPoint(14.5500, 121.0500),
                GeoPoint(14.5500, 121.0510),
                GeoPoint(14.5500, 121.0520),
                GeoPoint(14.5510, 121.0520),
            ),
        )
        return WearCourseContext(
            raceId = "race_1",
            raceName = "Baguio 21K",
            distanceId = "21k",
            distanceLabel = "21K",
            publicationId = "pub_21k",
            totalDistanceM = pts.last().chainageM,
            routeSnapEnabled = true,
            polyline = pts,
            checkpoints = listOf(
                WearCheckpoint("cp_1", "5K Aid", 14.5500, 121.0510, pts[1].chainageM, true),
            ),
        )
    }

    @Test
    fun calibrationAlignsOntoNearbyGpxRouteAfterThreeSteadyFixes() {
        val course = buildTestCourse()
        val samples = listOf(
            CalibrationSample(14.55012, 121.0504, 7.0, 1000L),
            CalibrationSample(14.55013, 121.05041, 6.0, 2000L),
            CalibrationSample(14.550125, 121.050405, 6.0, 3000L),
        )
        val snap = GpsRouteMatcher.evaluateCalibration(samples, course)
        assertEquals(CalibrationPhase.CALIBRATED, snap.phase)
        assertTrue(snap.isReady)
        assertTrue(snap.routeAligned)
        assertNotNull(snap.snappedLat)
        assertTrue(abs(snap.snappedLat!! - 14.5500) < 0.00005)
    }

    @Test
    fun routeProjectionHysteresisPreventsCorridorFlicker() {
        val course = buildTestCourse()
        val stayOn = GpsRouteMatcher.projectToRoute(
            course.polyline,
            lat = 14.55052,
            lon = 121.0505,
            accuracyM = 8.0,
            wasOnCourse = true,
        )
        val stayOff = GpsRouteMatcher.projectToRoute(
            course.polyline,
            lat = 14.55052,
            lon = 121.0505,
            accuracyM = 8.0,
            wasOnCourse = false,
        )
        assertNotNull(stayOn)
        assertNotNull(stayOff)
        assertTrue(stayOn!!.onCourse)
        assertFalse(stayOff!!.onCourse)
    }

    @Test
    fun compassFusionHandlesWraparoundAndSuppressesFerrousInterferenceWhenRunning() {
        assertEquals(10.0, CompassHeadingEngine.shortestAngleDeltaDeg(355.0, 5.0), 0.01)
        assertEquals("NE", CompassHeadingEngine.cardinalLabel(44.0))

        var state = FusedHeadingState()
        state = CompassHeadingEngine.update(
            state,
            compassHeadingDeg = 90.0,
            compassAccuracy = CompassAccuracy.HIGH,
            gpsHeadingDeg = null,
            speedMps = 0.0,
        )
        assertEquals(90.0, state.headingDeg!!, 0.1)
        assertEquals(HeadingSource.COMPASS, state.source)

        repeat(8) {
            state = CompassHeadingEngine.update(
                state,
                compassHeadingDeg = 135.0,
                compassAccuracy = CompassAccuracy.MEDIUM,
                gpsHeadingDeg = 0.0,
                gpsAccuracyM = 6.0,
                speedMps = 3.4,
            )
        }
        assertTrue(abs(CompassHeadingEngine.shortestAngleDeltaDeg(state.headingDeg!!, 0.0)) <= 12.0)
        assertEquals(HeadingSource.FUSED, state.source)
    }

    @Test
    fun checkpointGeofenceTriggersOnceAndDeduplicates() {
        val course = buildTestCourse()
        val engine = CheckpointGeofenceEngine()

        val first = engine.evaluate(
            course = course,
            snappedLat = 14.5500,
            snappedLon = 121.0500,
            rawLat = 14.5500,
            rawLon = 121.0500,
            accuracyM = 6.0,
            chainageM = 0.0,
            onCourse = true,
            headingDeg = 90.0,
            timestampMs = 1000L,
        )
        assertTrue(first.isEmpty())

        val second = engine.evaluate(
            course = course,
            snappedLat = 14.5500,
            snappedLon = 121.05101,
            rawLat = 14.55004,
            rawLon = 121.05102,
            accuracyM = 6.0,
            chainageM = 110.0,
            onCourse = true,
            headingDeg = 90.0,
            timestampMs = 20000L,
        )
        assertEquals(1, second.size)
        assertEquals("cp_1", second[0].checkpointId)

        val duplicate = engine.evaluate(
            course = course,
            snappedLat = 14.5500,
            snappedLon = 121.05102,
            rawLat = 14.55001,
            rawLon = 121.05101,
            accuracyM = 6.0,
            chainageM = 112.0,
            onCourse = true,
            headingDeg = 90.0,
            timestampMs = 22000L,
        )
        assertTrue(duplicate.isEmpty())
    }

    @Test
    fun checkpointGeofenceSkipsStartAndFinishMarkersAndOnlyTriggersIntermediate() {
        val pts = GpsRouteMatcher.withCumulativeChainage(
            listOf(
                GeoPoint(14.5500, 121.0500),
                GeoPoint(14.5500, 121.0510),
                GeoPoint(14.5500, 121.0520),
            ),
        )
        val course = WearCourseContext(
            raceId = "race_split",
            raceName = "Trail 10K",
            distanceId = "10k",
            distanceLabel = "10K",
            publicationId = "pub_10k",
            totalDistanceM = pts.last().chainageM,
            routeSnapEnabled = true,
            polyline = pts,
            checkpoints = listOf(
                WearCheckpoint("start", "Start", 14.5500, 121.0500, 0.0, true, kind = "start"),
                WearCheckpoint("cp_mid", "Mid CP", 14.5500, 121.0510, pts[1].chainageM, true, kind = "checkpoint"),
                WearCheckpoint("finish", "Finish", 14.5500, 121.0520, pts[2].chainageM, true, kind = "finish"),
            ),
        )
        val engine = CheckpointGeofenceEngine()

        // Crossing Start coordinate must NOT trigger a GPS pass (RFID only)
        val atStart = engine.evaluate(course, 14.5500, 121.0500, 14.5500, 121.0500, 5.0, 0.0, true, 90.0, 1000L)
        assertTrue(atStart.isEmpty())

        // Crossing Intermediate checkpoint triggers once
        val atMid = engine.evaluate(course, 14.5500, 121.0510, 14.5500, 121.0510, 5.0, pts[1].chainageM, true, 90.0, 10000L)
        assertEquals(1, atMid.size)
        assertEquals("cp_mid", atMid[0].checkpointId)

        // Crossing Finish coordinate must NOT trigger a GPS pass (RFID only)
        val atFinish = engine.evaluate(course, 14.5500, 121.0520, 14.5500, 121.0520, 5.0, pts[2].chainageM, true, 90.0, 20000L)
        assertTrue(atFinish.isEmpty())
    }

    @Test
    fun watchBeaconCadenceAdaptsToOffCourseAndLowBattery() {
        assertEquals(WatchBeaconCadence.OFF_COURSE_INTERVAL_MS, WatchBeaconCadence.computeIntervalMs(onCourse = false, batteryPct = 85, lowPowerMode = false))
        assertEquals(WatchBeaconCadence.LOW_POWER_INTERVAL_MS, WatchBeaconCadence.computeIntervalMs(onCourse = true, batteryPct = 18, lowPowerMode = false))
        assertEquals(WatchBeaconCadence.LOW_POWER_INTERVAL_MS, WatchBeaconCadence.computeIntervalMs(onCourse = true, batteryPct = 70, lowPowerMode = true))
        assertEquals(WatchBeaconCadence.DEFAULT_INTERVAL_MS, WatchBeaconCadence.computeIntervalMs(onCourse = true, batteryPct = 70, lowPowerMode = false))

        assertTrue(WatchBeaconCadence.shouldEmitBeacon(0L, 1_000L, onCourse = true, batteryPct = 80))
        assertFalse(WatchBeaconCadence.shouldEmitBeacon(1_000L, 10_000L, onCourse = true, batteryPct = 80))
        assertTrue(WatchBeaconCadence.shouldEmitBeacon(1_000L, 6_000L, onCourse = false, batteryPct = 80))
        assertFalse(WatchBeaconCadence.shouldEmitBeacon(1_000L, 20_000L, onCourse = true, batteryPct = 15))
        assertTrue(WatchBeaconCadence.shouldEmitBeacon(1_000L, 31_000L, onCourse = true, batteryPct = 15))
    }
}
