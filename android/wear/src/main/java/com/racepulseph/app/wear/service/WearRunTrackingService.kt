package com.racepulseph.app.wear.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.Granularity
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.racepulseph.app.wear.MainActivity
import com.racepulseph.app.wear.domain.CalibrationSample
import com.racepulseph.app.wear.domain.CalibrationSnapshot
import com.racepulseph.app.wear.domain.CheckpointGeofenceEngine
import com.racepulseph.app.wear.domain.CompassAccuracy
import com.racepulseph.app.wear.domain.CompassHeadingEngine
import com.racepulseph.app.wear.domain.FusedHeadingState
import com.racepulseph.app.wear.domain.GeoPoint
import com.racepulseph.app.wear.domain.GpsRouteMatcher
import com.racepulseph.app.wear.domain.RouteProjection
import com.racepulseph.app.wear.domain.WatchBeaconCadence
import com.racepulseph.app.wear.domain.WearRunFlow
import com.racepulseph.app.wear.domain.WearRunSummary
import com.racepulseph.app.wear.domain.WearWatchBeacon
import com.racepulseph.app.wear.sync.WearDataLayerRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.math.max

enum class WearRunPhase {
    CALIBRATING,
    RECORDING,
    PAUSED,
    SUMMARY,
}

data class WearRunUiState(
    val phase: WearRunPhase = WearRunPhase.CALIBRATING,
    val calibration: CalibrationSnapshot = CalibrationSnapshot(),
    val heading: FusedHeadingState = FusedHeadingState(),
    val currentPosition: GeoPoint? = null,
    val accuracyM: Double? = null,
    val trailPoints: List<GeoPoint> = emptyList(),
    val projection: RouteProjection? = null,
    val routeSnapEnabled: Boolean = true,
    val distanceM: Double = 0.0,
    val elapsedMs: Long = 0L,
    val speedMps: Double = 0.0,
    val passedCheckpointIds: Set<String> = emptySet(),
    val lastCheckpointBanner: String? = null,
    val summary: WearRunSummary? = null,
)

class WearRunTrackingService : Service(), SensorEventListener {

    companion object {
        const val ACTION_START_CALIBRATION = "com.racepulseph.app.wear.START_CALIBRATION"
        const val ACTION_RECALIBRATE = "com.racepulseph.app.wear.RECALIBRATE"
        const val ACTION_START_RUN = "com.racepulseph.app.wear.START_RUN"
        const val ACTION_PAUSE_RUN = "com.racepulseph.app.wear.PAUSE_RUN"
        const val ACTION_RESUME_RUN = "com.racepulseph.app.wear.RESUME_RUN"
        const val ACTION_FINISH_RUN = "com.racepulseph.app.wear.FINISH_RUN"
        const val ACTION_DISMISS_SUMMARY = "com.racepulseph.app.wear.DISMISS_SUMMARY"
        const val ACTION_STOP_RUN = "com.racepulseph.app.wear.STOP_RUN"
        const val ACTION_TOGGLE_ROUTE_SNAP = "com.racepulseph.app.wear.TOGGLE_ROUTE_SNAP"

        private const val CHANNEL_ID = "racepulse_wear_tracking"
        private const val NOTIFICATION_ID = 5201

        private val _uiState = MutableStateFlow(WearRunUiState())
        val uiState: StateFlow<WearRunUiState> = _uiState.asStateFlow()
    }

    private lateinit var fusedClient: FusedLocationProviderClient
    private var sensorManager: SensorManager? = null
    private var rotationSensor: Sensor? = null
    private var magneticSensor: Sensor? = null
    private var wakeLock: PowerManager.WakeLock? = null

    private val rotationMatrix = FloatArray(9)
    private val orientationAngles = FloatArray(3)
    private var compassAccuracy = CompassAccuracy.MEDIUM
    private var lastCompassEmitElapsedMs = 0L

    private val calibrationSamples = ArrayList<CalibrationSample>()
    private val trailBuffer = ArrayList<GeoPoint>()
    private val checkpointEngine = CheckpointGeofenceEngine()

    private var runStartedElapsedMs = 0L
    private var pausedAtElapsedMs = 0L
    private var accumulatedPausedMs = 0L
    private var lastSnappedPoint: GeoPoint? = null
    private var lastChainageM: Double? = null
    private var lastWatchBeaconEmitMs: Long = 0L
    private var wasOnCourse = false
    private var locationActive = false

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            for (loc in result.locations) {
                handleLocation(loc)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        WearDataLayerRepository.init(this)
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        sensorManager = getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        rotationSensor = sensorManager?.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        magneticSensor = sensorManager?.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD)
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START_CALIBRATION -> beginCalibration()
            ACTION_RECALIBRATE -> {
                calibrationSamples.clear()
                val course = WearDataLayerRepository.course.value
                _uiState.value = _uiState.value.copy(
                    calibration = GpsRouteMatcher.evaluateCalibration(emptyList(), course),
                )
                ensureSensorsAndLocation()
            }
            ACTION_START_RUN -> startRecording()
            ACTION_PAUSE_RUN -> pauseRecording()
            ACTION_RESUME_RUN -> resumeRecording()
            ACTION_TOGGLE_ROUTE_SNAP -> {
                val next = !_uiState.value.routeSnapEnabled
                _uiState.value = _uiState.value.copy(routeSnapEnabled = next)
            }
            ACTION_FINISH_RUN -> finishRecordingToSummary()
            ACTION_DISMISS_SUMMARY -> {
                stopTrackingCompletely()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP_RUN -> {
                stopTrackingCompletely()
                stopSelf()
                return START_NOT_STICKY
            }
            else -> beginCalibration()
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        stopTrackingCompletely()
        super.onDestroy()
    }

    private fun beginCalibration() {
        if (!hasFineLocationPermission()) return
        startForegroundSafe("Calibrating GPS & Compass")
        ensureSensorsAndLocation()
        val course = WearDataLayerRepository.course.value
        _uiState.value = _uiState.value.copy(
            phase = WearRunPhase.CALIBRATING,
            calibration = GpsRouteMatcher.evaluateCalibration(calibrationSamples, course),
        )
    }

    private fun startRecording() {
        if (!hasFineLocationPermission()) return
        startForegroundSafe("Tracking live trail run")
        ensureSensorsAndLocation()
        acquireWakeLock()
        trailBuffer.clear()
        checkpointEngine.reset()
        lastSnappedPoint = null
        lastChainageM = null
        lastWatchBeaconEmitMs = 0L
        wasOnCourse = _uiState.value.calibration.routeAligned
        runStartedElapsedMs = SystemClock.elapsedRealtime()
        accumulatedPausedMs = 0L
        pausedAtElapsedMs = 0L

        val initialAnchor = _uiState.value.calibration.let { cal ->
            if (cal.snappedLat != null && cal.snappedLon != null) {
                GeoPoint(cal.snappedLat, cal.snappedLon)
            } else null
        }
        if (initialAnchor != null) {
            trailBuffer.add(initialAnchor)
            lastSnappedPoint = initialAnchor
        }

        _uiState.value = _uiState.value.copy(
            phase = WearRunPhase.RECORDING,
            distanceM = 0.0,
            elapsedMs = 0L,
            trailPoints = trailBuffer.toList(),
            passedCheckpointIds = emptySet(),
            lastCheckpointBanner = null,
            summary = null,
        )
        WearDataLayerRepository.sendWatchCommand(this, "start")
    }

    private fun pauseRecording() {
        if (_uiState.value.phase != WearRunPhase.RECORDING) return
        pausedAtElapsedMs = SystemClock.elapsedRealtime()
        val elapsed = computeElapsedMs(pausedAtElapsedMs)
        _uiState.value = _uiState.value.copy(
            phase = WearRunPhase.PAUSED,
            elapsedMs = elapsed,
        )
        WearDataLayerRepository.sendWatchCommand(this, "pause")
    }

    private fun resumeRecording() {
        if (_uiState.value.phase != WearRunPhase.PAUSED) return
        if (pausedAtElapsedMs > 0L) {
            accumulatedPausedMs += max(0L, SystemClock.elapsedRealtime() - pausedAtElapsedMs)
            pausedAtElapsedMs = 0L
        }
        _uiState.value = _uiState.value.copy(phase = WearRunPhase.RECORDING)
        WearDataLayerRepository.sendWatchCommand(this, "resume")
    }

    private fun finishRecordingToSummary() {
        val state = _uiState.value
        if (state.phase != WearRunPhase.RECORDING && state.phase != WearRunPhase.PAUSED) return
        val finalElapsed = if (state.phase == WearRunPhase.PAUSED) state.elapsedMs else computeElapsedMs(SystemClock.elapsedRealtime())
        if (locationActive) {
            fusedClient.removeLocationUpdates(locationCallback)
            locationActive = false
        }
        sensorManager?.unregisterListener(this)
        releaseWakeLock()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)

        val course = WearDataLayerRepository.course.value
        val summary = WearRunFlow.buildSummary(
            courseName = course?.raceName,
            distanceLabel = course?.distanceLabel,
            distanceM = state.distanceM,
            elapsedMs = finalElapsed,
            passedCheckpointCount = state.passedCheckpointIds.size,
            totalCheckpointCount = course?.checkpoints?.size ?: 0,
            pendingSyncCount = WearDataLayerRepository.pendingCheckpointCount.value,
        )
        _uiState.value = state.copy(
            phase = WearRunPhase.SUMMARY,
            elapsedMs = finalElapsed,
            summary = summary,
        )
        WearDataLayerRepository.sendWatchCommand(this, "finish")
    }

    private fun stopTrackingCompletely() {
        if (locationActive) {
            fusedClient.removeLocationUpdates(locationCallback)
            locationActive = false
        }
        sensorManager?.unregisterListener(this)
        releaseWakeLock()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        _uiState.value = _uiState.value.copy(phase = WearRunPhase.CALIBRATING, summary = null)
    }

    private fun handleLocation(location: Location) {
        val lat = location.latitude
        val lon = location.longitude
        if (!lat.isFinite() || !lon.isFinite()) return
        val accuracyM = if (location.hasAccuracy()) location.accuracy.toDouble() else 999.0
        val speedMps = if (location.hasSpeed()) location.speed.toDouble() else 0.0
        val gpsHeading = if (location.hasBearing()) location.bearing.toDouble() else null
        val nowMs = System.currentTimeMillis()
        val course = WearDataLayerRepository.course.value
        val state = _uiState.value

        if (state.phase == WearRunPhase.CALIBRATING) {
            calibrationSamples.add(CalibrationSample(lat, lon, accuracyM, nowMs))
            if (calibrationSamples.size > 8) calibrationSamples.removeAt(0)
            val cal = GpsRouteMatcher.evaluateCalibration(calibrationSamples, course)
            val nextHeading = CompassHeadingEngine.update(
                prev = state.heading,
                gpsHeadingDeg = gpsHeading,
                gpsAccuracyM = accuracyM,
                speedMps = speedMps,
            )
            _uiState.value = state.copy(
                calibration = cal,
                heading = nextHeading,
                accuracyM = accuracyM,
                currentPosition = GeoPoint(cal.snappedLat ?: lat, cal.snappedLon ?: lon),
            )
            return
        }

        if (state.phase != WearRunPhase.RECORDING) return
        if (accuracyM > 65.0) return

        val projection = if (course != null && course.polyline.size >= 2) {
            GpsRouteMatcher.projectToRoute(
                polyline = course.polyline,
                lat = lat,
                lon = lon,
                accuracyM = accuracyM,
                previousChainageM = lastChainageM,
                headingDeg = state.heading.headingDeg ?: gpsHeading,
                wasOnCourse = wasOnCourse,
            )
        } else null

        val snap = state.routeSnapEnabled && projection?.onCourse == true
        val effLat = if (snap) projection!!.snappedLat else lat
        val effLon = if (snap) projection!!.snappedLon else lon
        val effPoint = GeoPoint(effLat, effLon, projection?.chainageM ?: 0.0)
        if (projection != null) {
            wasOnCourse = projection.onCourse
            if (projection.onCourse) lastChainageM = projection.chainageM
        }

        var nextDist = state.distanceM
        val prev = lastSnappedPoint
        if (prev == null) {
            trailBuffer.add(effPoint)
            lastSnappedPoint = effPoint
        } else {
            val stepM = GpsRouteMatcher.haversineMeters(prev.lat, prev.lon, effLat, effLon)
            if (stepM in 2.5..150.0) {
                nextDist += stepM
                trailBuffer.add(effPoint)
                if (trailBuffer.size > 400) {
                    // Keep compact watch trail history for smooth Canvas redraws
                    trailBuffer.removeAt(0)
                }
                lastSnappedPoint = effPoint
            }
        }

        val nextHeading = CompassHeadingEngine.update(
            prev = state.heading,
            gpsHeadingDeg = gpsHeading,
            gpsAccuracyM = accuracyM,
            speedMps = speedMps,
            routeTangentDeg = projection?.routeTangentDeg,
        )

        var banner = state.lastCheckpointBanner
        if (course != null && course.checkpoints.isNotEmpty()) {
            val crossed = checkpointEngine.evaluate(
                course = course,
                snappedLat = effLat,
                snappedLon = effLon,
                rawLat = lat,
                rawLon = lon,
                accuracyM = accuracyM,
                chainageM = projection?.chainageM,
                onCourse = projection?.onCourse == true,
                headingDeg = nextHeading.headingDeg,
                timestampMs = nowMs,
            )
            for (pass in crossed) {
                banner = "Passed: ${pass.markerName}"
                vibrateCheckpoint()
                WearDataLayerRepository.sendOrQueueCheckpointPass(this, pass)
            }
        }

        if (course != null) {
            val batteryPct = readBatteryPercent()
            val lowPowerMode = isLowPowerMode()
            val isOnCourse = projection?.onCourse != false
            if (WatchBeaconCadence.shouldEmitBeacon(lastWatchBeaconEmitMs, nowMs, isOnCourse, batteryPct, lowPowerMode)) {
                lastWatchBeaconEmitMs = nowMs
                WearDataLayerRepository.sendWatchBeacon(
                    this,
                    WearWatchBeacon(
                        raceId = course.raceId,
                        publicationId = course.publicationId,
                        lat = effLat,
                        lon = effLon,
                        accuracyM = accuracyM,
                        fixAtMs = nowMs,
                        onCourse = isOnCourse,
                        chainageM = projection?.chainageM,
                        batteryPct = batteryPct,
                    ),
                )
            }
        }

        _uiState.value = state.copy(
            heading = nextHeading,
            currentPosition = effPoint,
            accuracyM = accuracyM,
            trailPoints = trailBuffer.toList(),
            projection = projection,
            distanceM = nextDist,
            elapsedMs = computeElapsedMs(SystemClock.elapsedRealtime()),
            speedMps = speedMps,
            passedCheckpointIds = checkpointEngine.passedIds(),
            lastCheckpointBanner = banner,
        )
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event == null || event.sensor.type != Sensor.TYPE_ROTATION_VECTOR) return
        val nowElapsed = SystemClock.elapsedRealtime()
        if (nowElapsed - lastCompassEmitElapsedMs < 80L) return
        lastCompassEmitElapsedMs = nowElapsed

        SensorManager.getRotationMatrixFromVector(rotationMatrix, event.values)
        SensorManager.getOrientation(rotationMatrix, orientationAngles)
        val azimuth = ((Math.toDegrees(orientationAngles[0].toDouble()) % 360.0) + 360.0) % 360.0
        if (!azimuth.isFinite()) return

        val state = _uiState.value
        val nextHeading = CompassHeadingEngine.update(
            prev = state.heading,
            compassHeadingDeg = azimuth,
            compassAccuracy = compassAccuracy,
            speedMps = state.speedMps,
            gpsAccuracyM = state.accuracyM ?: 15.0,
        )
        _uiState.value = state.copy(heading = nextHeading)
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
        if (sensor == null) return
        if (sensor.type == Sensor.TYPE_MAGNETIC_FIELD || sensor.type == Sensor.TYPE_ROTATION_VECTOR) {
            compassAccuracy = when (accuracy) {
                SensorManager.SENSOR_STATUS_ACCURACY_HIGH -> CompassAccuracy.HIGH
                SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM -> CompassAccuracy.MEDIUM
                SensorManager.SENSOR_STATUS_ACCURACY_LOW -> CompassAccuracy.LOW
                else -> CompassAccuracy.UNRELIABLE
            }
        }
    }

    private fun ensureSensorsAndLocation() {
        rotationSensor?.let {
            sensorManager?.registerListener(this, it, SensorManager.SENSOR_DELAY_UI)
        }
        magneticSensor?.let {
            sensorManager?.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL)
        }
        if (!locationActive && hasFineLocationPermission()) {
            val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000L)
                .setGranularity(Granularity.GRANULARITY_FINE)
                .setMinUpdateIntervalMillis(1000L)
                .build()
            try {
                fusedClient.requestLocationUpdates(req, locationCallback, Looper.getMainLooper())
                locationActive = true
            } catch (_: SecurityException) {
                locationActive = false
            }
        }
    }

    private fun computeElapsedMs(nowElapsedMs: Long): Long {
        if (runStartedElapsedMs <= 0L) return 0L
        return max(0L, nowElapsedMs - runStartedElapsedMs - accumulatedPausedMs)
    }

    private fun vibrateCheckpoint() {
        runCatching {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 120, 80, 180), -1))
        }
    }

    private fun readBatteryPercent(): Int? = runCatching {
        val bm = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager ?: return null
        val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        if (pct in 0..100) pct else null
    }.getOrNull()

    private fun isLowPowerMode(): Boolean = runCatching {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        pm?.isPowerSaveMode == true
    }.getOrDefault(false)

    private fun hasFineLocationPermission(): Boolean =
        ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    private fun startForegroundSafe(subtitle: String) {
        val openIntent = Intent(this, MainActivity::class.java)
        val pending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("RacePulsePH Wear")
            .setContentText(subtitle)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(pending)
            .build()
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        } else 0
        runCatching {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
        }
    }

    private fun createNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "RacePulsePH Wear Tracking",
            NotificationManager.IMPORTANCE_LOW,
        )
        nm.createNotificationChannel(channel)
    }

    private fun acquireWakeLock() {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        if (wakeLock == null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RacePulsePH::WearRunWakeLock")
            wakeLock?.setReferenceCounted(false)
        }
        if (wakeLock?.isHeld == false) {
            wakeLock?.acquire(6L * 60L * 60L * 1000L)
        }
    }

    private fun releaseWakeLock() {
        if (wakeLock?.isHeld == true) {
            runCatching { wakeLock?.release() }
        }
        wakeLock = null
    }
}
