package com.racepulseph.app.wear.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.material.Button
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Scaffold
import androidx.wear.compose.material.Text
import androidx.wear.compose.material.TimeText
import com.racepulseph.app.wear.domain.CalibrationPhase
import com.racepulseph.app.wear.domain.CompassHeadingEngine
import com.racepulseph.app.wear.domain.GeoPoint
import com.racepulseph.app.wear.domain.WearCourseContext
import com.racepulseph.app.wear.service.WearRunPhase
import com.racepulseph.app.wear.service.WearRunTrackingService
import com.racepulseph.app.wear.service.WearRunUiState
import com.racepulseph.app.wear.sync.WearDataLayerRepository
import java.util.Locale
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

private val BrandRed = Color(0xFFDC2626)
private val EmeraldOk = Color(0xFF10B981)
private val AmberWarn = Color(0xFFF59E0B)
private val SurfaceCard = Color(0xFF18181B)

@Composable
fun WearRunnerApp(
    hasLocationPermission: Boolean,
    onRequestPermission: () -> Unit,
    onRecalibrate: () -> Unit,
    onStartRun: () -> Unit,
    onPauseRun: () -> Unit,
    onResumeRun: () -> Unit,
    onStopRun: () -> Unit,
    onToggleRouteSnap: () -> Unit,
) {
    val uiState by WearRunTrackingService.uiState.collectAsState()
    val course by WearDataLayerRepository.course.collectAsState()
    val pendingCp by WearDataLayerRepository.pendingCheckpointCount.collectAsState()

    MaterialTheme {
        Scaffold(
            timeText = { TimeText() },
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black),
        ) {
            if (!hasLocationPermission) {
                PermissionGateScreen(onRequestPermission = onRequestPermission)
            } else if (uiState.phase == WearRunPhase.CALIBRATING) {
                CalibrationReadyScreen(
                    state = uiState,
                    course = course,
                    onRecalibrate = onRecalibrate,
                    onStartRun = onStartRun,
                    onToggleRouteSnap = onToggleRouteSnap,
                )
            } else {
                val pagerState = rememberPagerState(initialPage = 0, pageCount = { 3 })
                HorizontalPager(
                    state = pagerState,
                    modifier = Modifier.fillMaxSize(),
                ) { page ->
                    when (page) {
                        0 -> CompassAndTrailRadarScreen(state = uiState, course = course)
                        1 -> LiveMetricsControlScreen(
                            state = uiState,
                            course = course,
                            onPause = onPauseRun,
                            onResume = onResumeRun,
                            onStop = onStopRun,
                        )
                        else -> CheckpointsListScreen(
                            state = uiState,
                            course = course,
                            pendingCount = pendingCp,
                            onToggleRouteSnap = onToggleRouteSnap,
                            onRecalibrate = onRecalibrate,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PermissionGateScreen(onRequestPermission: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = "RacePulsePH",
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
            color = Color.White,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = "Allow wrist GPS to calibrate and snap onto race routes.",
            fontSize = 12.sp,
            color = Color(0xFFA1A1AA),
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(10.dp))
        Button(
            onClick = onRequestPermission,
            colors = ButtonDefaults.buttonColors(backgroundColor = BrandRed),
            modifier = Modifier.fillMaxWidth(0.75f),
        ) {
            Text("Allow GPS", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun CalibrationReadyScreen(
    state: WearRunUiState,
    course: WearCourseContext?,
    onRecalibrate: () -> Unit,
    onStartRun: () -> Unit,
    onToggleRouteSnap: () -> Unit,
) {
    val cal = state.calibration
    val dotColor = when (cal.phase) {
        CalibrationPhase.CALIBRATED -> EmeraldOk
        CalibrationPhase.CANOPY_READY -> AmberWarn
        else -> BrandRed
    }
    val headingDeg = state.heading.headingDeg?.roundToInt()
    val cardinal = CompassHeadingEngine.cardinalLabel(state.heading.headingDeg)

    ScalingLazyColumn(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        item {
            Text(
                text = course?.let { "${it.raceName} ${it.distanceLabel}" } ?: "Free Trail Run",
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        item {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .background(dotColor, CircleShape),
                )
                Text(
                    text = cal.statusText,
                    fontSize = 11.sp,
                    color = Color(0xFFE4E4E7),
                )
            }
        }
        item {
            Text(
                text = if (headingDeg != null) "Compass ${headingDeg}° $cardinal" else "Compass calibrating...",
                fontSize = 11.sp,
                color = Color(0xFFA1A1AA),
            )
        }
        item {
            Button(
                onClick = onStartRun,
                colors = ButtonDefaults.buttonColors(
                    backgroundColor = if (cal.isReady) EmeraldOk else BrandRed,
                ),
                modifier = Modifier
                    .fillMaxWidth(0.84f)
                    .height(42.dp),
            ) {
                Text(
                    text = if (cal.isReady) "Start Run" else "Start Anyway",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                )
            }
        }
        item {
            Chip(
                onClick = onRecalibrate,
                label = { Text("Recalibrate GPS", fontSize = 12.sp) },
                colors = ChipDefaults.chipColors(backgroundColor = SurfaceCard),
                modifier = Modifier.fillMaxWidth(0.88f),
            )
        }
        if (course != null) {
            item {
                Chip(
                    onClick = onToggleRouteSnap,
                    label = {
                        Text(
                            if (state.routeSnapEnabled) "GPX Route Lock: ON" else "GPX Route Lock: OFF",
                            fontSize = 11.sp,
                        )
                    },
                    colors = ChipDefaults.chipColors(backgroundColor = SurfaceCard),
                    modifier = Modifier.fillMaxWidth(0.88f),
                )
            }
        }
    }
}

@Composable
private fun CompassAndTrailRadarScreen(
    state: WearRunUiState,
    course: WearCourseContext?,
) {
    val headingDeg = state.heading.headingDeg ?: 0.0
    val cardinal = CompassHeadingEngine.cardinalLabel(state.heading.headingDeg)
    val onCourse = state.projection?.onCourse ?: true
    val accent = when {
        course != null && !onCourse -> AmberWarn
        course != null && state.routeSnapEnabled && onCourse -> EmeraldOk
        else -> BrandRed
    }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.fillMaxSize().padding(10.dp)) {
            val center = Offset(size.width / 2f, size.height / 2f)
            val radius = min(size.width, size.height) / 2f - 4f

            // Outer compass bezel ring
            drawCircle(
                color = Color(0xFF27272A),
                radius = radius,
                center = center,
                style = Stroke(width = 3f),
            )

            // Rotating North marker on watch bezel (heading-up radar)
            rotate(degrees = (-headingDeg).toFloat(), pivot = center) {
                val northTip = Path().apply {
                    moveTo(center.x, center.y - radius + 2f)
                    lineTo(center.x - 6f, center.y - radius + 14f)
                    lineTo(center.x + 6f, center.y - radius + 14f)
                    close()
                }
                drawPath(northTip, color = BrandRed)

                // Draw GPX route & snapped trail centered on runner (meters-to-px scale)
                val anchor = state.currentPosition ?: course?.polyline?.firstOrNull()
                if (anchor != null) {
                    val scalePxPerM = radius / 220f // 220m radar radius around runner
                    fun toScreen(pt: GeoPoint): Offset {
                        val dLatM = (pt.lat - anchor.lat) * 111132.0
                        val dLonM = (pt.lon - anchor.lon) * 111320.0 * max(0.2, cos(anchor.lat * PI / 180.0))
                        return Offset(
                            x = center.x + (dLonM * scalePxPerM).toFloat(),
                            y = center.y - (dLatM * scalePxPerM).toFloat(),
                        )
                    }

                    val coursePts = course?.polyline.orEmpty()
                    if (coursePts.size >= 2) {
                        val routePath = Path()
                        coursePts.forEachIndexed { idx, pt ->
                            val o = toScreen(pt)
                            if (idx == 0) routePath.moveTo(o.x, o.y) else routePath.lineTo(o.x, o.y)
                        }
                        drawPath(
                            path = routePath,
                            color = Color(0xFF52525B),
                            style = Stroke(width = 6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                        )
                    }

                    if (state.trailPoints.size >= 2) {
                        val trailPath = Path()
                        state.trailPoints.forEachIndexed { idx, pt ->
                            val o = toScreen(pt)
                            if (idx == 0) trailPath.moveTo(o.x, o.y) else trailPath.lineTo(o.x, o.y)
                        }
                        drawPath(
                            path = trailPath,
                            color = accent,
                            style = Stroke(width = 5f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                        )
                    }

                    // Course timing checkpoint dots
                    for (cp in course?.checkpoints.orEmpty()) {
                        val pt = toScreen(GeoPoint(cp.lat, cp.lon))
                        val passed = state.passedCheckpointIds.contains(cp.id)
                        drawCircle(
                            color = if (passed) EmeraldOk else Color(0xFF38BDF8),
                            radius = 5.5f,
                            center = pt,
                        )
                    }
                }
            }

            // Center directional GPS head cone (points straight up in heading-up radar)
            val cone = Path().apply {
                moveTo(center.x, center.y)
                lineTo(center.x - 16f, center.y - 34f)
                lineTo(center.x + 16f, center.y - 34f)
                close()
            }
            drawPath(cone, color = accent.copy(alpha = 0.28f))
            val chevron = Path().apply {
                moveTo(center.x, center.y - 18f)
                lineTo(center.x + 8f, center.y - 6f)
                lineTo(center.x, center.y - 9f)
                lineTo(center.x - 8f, center.y - 6f)
                close()
            }
            drawPath(chevron, color = accent)
            drawCircle(color = Color.White, radius = 8f, center = center)
            drawCircle(color = accent, radius = 5.5f, center = center)
        }

        // Top & bottom compact HUD captions
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(vertical = 22.dp, horizontal = 18.dp),
            verticalArrangement = Arrangement.SpaceBetween,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = "${headingDeg.roundToInt()}° $cardinal",
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            )
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    text = state.lastCheckpointBanner ?: when {
                        course != null && !onCourse -> "OFF ROUTE +${state.projection?.offRouteMeters?.roundToInt() ?: 0}m"
                        course != null && state.routeSnapEnabled -> "ROUTE LOCKED"
                        else -> String.format(Locale.US, "%.2f km", state.distanceM / 1000.0)
                    },
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = accent,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = String.format(Locale.US, "%.2f km · %s", state.distanceM / 1000.0, formatDuration(state.elapsedMs)),
                    fontSize = 11.sp,
                    color = Color(0xFFD4D4D8),
                )
            }
        }
    }
}

@Composable
private fun LiveMetricsControlScreen(
    state: WearRunUiState,
    course: WearCourseContext?,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onStop: () -> Unit,
) {
    val isPaused = state.phase == WearRunPhase.PAUSED
    val paceStr = if (state.speedMps >= 0.45) {
        val secPerKm = (1000.0 / state.speedMps).roundToInt()
        String.format(Locale.US, "%d:%02d /km", secPerKm / 60, secPerKm % 60)
    } else "--:--"

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = course?.distanceLabel?.takeIf { it.isNotBlank() } ?: "LIVE RUN",
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (isPaused) AmberWarn else BrandRed,
        )
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = String.format(Locale.US, "%.2f km", state.distanceM / 1000.0),
                fontSize = 24.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            )
            Text(
                text = "${formatDuration(state.elapsedMs)} · $paceStr",
                fontSize = 12.sp,
                color = Color(0xFFD4D4D8),
            )
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = if (isPaused) onResume else onPause,
                colors = ButtonDefaults.buttonColors(backgroundColor = BrandRed),
                modifier = Modifier.size(48.dp),
            ) {
                Text(if (isPaused) "GO" else "II", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
            Button(
                onClick = onStop,
                colors = ButtonDefaults.buttonColors(backgroundColor = SurfaceCard),
                modifier = Modifier.size(48.dp),
            ) {
                Text("END", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
            }
        }
    }
}

@Composable
private fun CheckpointsListScreen(
    state: WearRunUiState,
    course: WearCourseContext?,
    pendingCount: Int,
    onToggleRouteSnap: () -> Unit,
    onRecalibrate: () -> Unit,
) {
    val checkpoints = course?.checkpoints.orEmpty()
    ScalingLazyColumn(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        item {
            Text(
                text = "Checkpoints (${state.passedCheckpointIds.size}/${checkpoints.size})",
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            )
        }
        if (pendingCount > 0) {
            item {
                Text(
                    text = "$pendingCount queued for phone sync",
                    fontSize = 10.sp,
                    color = AmberWarn,
                )
            }
        }
        items(checkpoints) { cp ->
            val passed = state.passedCheckpointIds.contains(cp.id)
            Chip(
                onClick = {},
                enabled = false,
                label = {
                    Text(
                        text = if (passed) "OK · ${cp.label}" else cp.label,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                secondaryLabel = {
                    Text(
                        text = String.format(
                            Locale.US,
                            "%.1f km · %s",
                            cp.chainageM / 1000.0,
                            if (cp.mandatory) "Mandatory" else "Optional",
                        ),
                        fontSize = 10.sp,
                    )
                },
                colors = ChipDefaults.chipColors(
                    backgroundColor = if (passed) Color(0xFF064E3B) else SurfaceCard,
                    disabledBackgroundColor = if (passed) Color(0xFF064E3B) else SurfaceCard,
                    disabledContentColor = Color.White,
                    disabledSecondaryContentColor = Color(0xFFD4D4D8),
                ),
                modifier = Modifier.fillMaxWidth(0.9f),
            )
        }
        item {
            Chip(
                onClick = onToggleRouteSnap,
                label = {
                    Text(
                        if (state.routeSnapEnabled) "Route Snap: ON" else "Route Snap: OFF",
                        fontSize = 11.sp,
                    )
                },
                colors = ChipDefaults.chipColors(backgroundColor = SurfaceCard),
                modifier = Modifier.fillMaxWidth(0.9f),
            )
        }
        item {
            Chip(
                onClick = onRecalibrate,
                label = { Text("Recalibrate GPS", fontSize = 11.sp) },
                colors = ChipDefaults.chipColors(backgroundColor = SurfaceCard),
                modifier = Modifier.fillMaxWidth(0.9f),
            )
        }
    }
}

private fun formatDuration(elapsedMs: Long): String {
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
