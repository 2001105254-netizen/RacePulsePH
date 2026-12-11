package com.racepulseph.app.wear.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.itemsIndexed
import androidx.wear.compose.material.Text
import com.racepulseph.app.wear.domain.CalibrationPhase
import com.racepulseph.app.wear.domain.CompassHeadingEngine
import com.racepulseph.app.wear.domain.WearBasemapStyle
import com.racepulseph.app.wear.domain.WearCourseContext
import com.racepulseph.app.wear.domain.WearHudMetrics
import com.racepulseph.app.wear.domain.WearMapMath
import com.racepulseph.app.wear.domain.WearRunFlow
import com.racepulseph.app.wear.domain.WearRunSummary
import com.racepulseph.app.wear.service.WearRunPhase
import com.racepulseph.app.wear.service.WearRunUiState
import kotlinx.coroutines.delay
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

@Composable
internal fun WearPermissionScreen(onRequestPermission: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.radialGradient(
                    colors = listOf(Color(0xFF1A1015), WearTokens.SurfaceApp),
                ),
            ),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier.fillMaxSize().padding(horizontal = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            RacePulseWordmark()
            Spacer(Modifier.height(6.dp))
            Text(
                text = "Allow wrist GPS to follow race courses and sync checkpoints.",
                fontSize = 10.5.sp,
                color = WearTokens.TextSecondary,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(12.dp))
            SpringPressableBox(
                onClick = onRequestPermission,
                shape = CircleShape,
                modifier = Modifier
                    .fillMaxWidth(0.76f)
                    .height(38.dp)
                    .background(WearTokens.BrandCrimsonDeep, CircleShape)
                    .border(1.dp, WearTokens.BorderHairline, CircleShape),
            ) {
                Text("Allow GPS", fontSize = 11.5.sp, fontWeight = FontWeight.Bold, color = Color.White)
            }
        }
    }
}

/**
 * Stage 1 (Flagship Strava x Apple Watch Ultra Pre-Run Launch):
 * Real dark OSM road preview + perimeter GPS lock arc + animated sonar START orb + iconized utility pills.
 */
@Composable
internal fun WearPreRunStartScreen(
    state: WearRunUiState,
    course: WearCourseContext?,
    basemapStyle: WearBasemapStyle,
    onRecalibrate: () -> Unit,
    onStartRun: () -> Unit,
    onToggleRouteSnap: () -> Unit,
) {
    val cal = state.calibration
    val gpsAccent = when (cal.phase) {
        CalibrationPhase.CALIBRATED -> WearTokens.RouteEmeraldBright
        CalibrationPhase.CANOPY_READY -> WearTokens.AmberWarn
        else -> WearTokens.BrandCrimson
    }
    val readinessFraction = when (cal.phase) {
        CalibrationPhase.CALIBRATED -> 1f
        CalibrationPhase.CANOPY_READY -> 0.85f
        CalibrationPhase.STABILIZING -> 0.58f
        CalibrationPhase.ACQUIRING -> 0.28f
    }
    val animatedReadiness by animateFloatAsState(
        targetValue = readinessFraction,
        animationSpec = spring(dampingRatio = Spring.DampingRatioLowBouncy, stiffness = Spring.StiffnessLow),
        label = "gpsReadinessArc",
    )
    val headingDeg = state.heading.headingDeg?.roundToInt()
    val cardinal = CompassHeadingEngine.cardinalLabel(state.heading.headingDeg)

    Box(modifier = Modifier.fillMaxSize()) {
        RacePulseLiveMapCanvas(
            state = state,
            course = course,
            basemapStyle = basemapStyle,
            modifier = Modifier.fillMaxSize(),
        )
        // Radial vignette keeping real Malaybalay streets atmospheric while elevating the hero orb
        Box(
            modifier = Modifier.fillMaxSize().background(
                Brush.radialGradient(
                    colors = listOf(Color(0x8805070B), Color(0xCF05070B), Color(0xF005070B)),
                ),
            ),
        )

        // Outer circular bezel GPS readiness gauge
        Canvas(modifier = Modifier.fillMaxSize()) {
            val inset = 4.dp.toPx()
            val arcSize = Size(size.width - inset * 2f, size.height - inset * 2f)
            val topLeft = Offset(inset, inset)
            drawArc(
                color = Color(0x33FFFFFF),
                startAngle = 140f,
                sweepAngle = 260f,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 3.dp.toPx(), cap = StrokeCap.Round),
            )
            drawArc(
                color = gpsAccent,
                startAngle = 140f,
                sweepAngle = 260f * animatedReadiness,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 3.2.dp.toPx(), cap = StrokeCap.Round),
            )
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = 18.dp, bottom = 14.dp, start = 14.dp, end = 14.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                RacePulseWordmark()
                Text(
                    text = course?.let { "${it.raceName} (${it.distanceLabel})" } ?: "Free Trail Run",
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.Bold,
                    color = WearTokens.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(WearTokens.SurfaceGlassDeep)
                        .border(1.dp, gpsAccent.copy(alpha = 0.72f), RoundedCornerShape(999.dp))
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    PulsingStatusDot(color = gpsAccent, size = 5.5.dp)
                    Text(
                        text = if (headingDeg != null) "${cal.statusText} · %03d° %s".format(Locale.US, headingDeg, cardinal) else cal.statusText,
                        fontSize = 8.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = WearTokens.TextSecondary,
                        style = WearTokens.TabularStyle,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            BreathingStartOrb(
                gpsReady = cal.isReady,
                onStart = onStartRun,
            )

            Row(
                modifier = Modifier.fillMaxWidth(0.90f),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (course != null) {
                    SpringPressableBox(
                        onClick = onToggleRouteSnap,
                        shape = RoundedCornerShape(999.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(27.dp)
                            .background(
                                if (state.routeSnapEnabled) WearTokens.RouteEmeraldDark else WearTokens.SurfaceGlassDeep,
                                RoundedCornerShape(999.dp),
                            )
                            .border(
                                1.dp,
                                if (state.routeSnapEnabled) WearTokens.RouteEmerald else WearTokens.BorderCard,
                                RoundedCornerShape(999.dp),
                            ),
                    ) {
                        Text(
                            text = if (state.routeSnapEnabled) "GPX Lock ON" else "GPX Lock",
                            fontSize = 8.5.sp,
                            fontWeight = FontWeight.Bold,
                            color = if (state.routeSnapEnabled) WearTokens.RouteEmeraldBright else WearTokens.TextSecondary,
                            maxLines = 1,
                        )
                    }
                }
                SpringPressableBox(
                    onClick = onRecalibrate,
                    shape = RoundedCornerShape(999.dp),
                    modifier = Modifier
                        .weight(1f)
                        .height(27.dp)
                        .background(WearTokens.SurfaceGlassDeep, RoundedCornerShape(999.dp))
                        .border(1.dp, WearTokens.BorderCard, RoundedCornerShape(999.dp)),
                ) {
                    Text(
                        text = "Recalibrate",
                        fontSize = 8.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = WearTokens.TextPrimary,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

/**
 * Stage 2, Page 0 (Strava x Apple Watch Ultra Controls):
 * Ambient run-state aura + morphing Pause/Resume squircle + Hold-to-Finish safety ring + utility dock.
 */
@Composable
internal fun WearRunControlsScreen(
    state: WearRunUiState,
    basemapStyle: WearBasemapStyle,
    pendingCount: Int,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onFinish: () -> Unit,
    onToggleRouteSnap: () -> Unit,
    onCycleBasemap: () -> Unit,
    onRecalibrate: () -> Unit,
) {
    val isPaused = state.phase == WearRunPhase.PAUSED
    var showHoldHint by remember { mutableStateOf(false) }

    LaunchedEffect(showHoldHint) {
        if (showHoldHint) {
            delay(1800L)
            showHoldHint = false
        }
    }

    val auraColor by animateColorAsState(
        targetValue = if (isPaused) Color(0x28F59E0B) else Color(0x22EF4444),
        animationSpec = tween(260),
        label = "controlsMoodAura",
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(WearTokens.SurfaceApp)
            .background(
                Brush.radialGradient(
                    colors = listOf(auraColor, Color.Transparent),
                    radius = 280f,
                ),
            ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = 18.dp, bottom = 16.dp, start = 14.dp, end = 14.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (isPaused) WearTokens.AmberTint else WearTokens.BrandCrimsonTint)
                    .border(1.dp, if (isPaused) WearTokens.AmberWarn else WearTokens.BrandCrimson, RoundedCornerShape(999.dp))
                    .padding(horizontal = 8.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                PulsingStatusDot(color = if (isPaused) WearTokens.AmberWarn else WearTokens.BrandCrimson, size = 5.dp)
                Text(
                    text = if (isPaused) "PAUSED" else "RUN CONTROLS",
                    fontSize = 8.5.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.7.sp,
                    color = if (isPaused) WearTokens.AmberWarn else Color(0xFFFCA5A5),
                )
            }

            Row(
                horizontalArrangement = Arrangement.spacedBy(20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MorphingRunActionButton(
                    isPaused = isPaused,
                    onClick = if (isPaused) onResume else onPause,
                )
                HoldToFinishButton(
                    onFinishConfirmed = onFinish,
                    onShortTapHint = { showHoldHint = true },
                )
            }

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    CompactControlChip(
                        label = if (state.routeSnapEnabled) "GPX ON" else "GPX",
                        active = state.routeSnapEnabled,
                        onClick = onToggleRouteSnap,
                        modifier = Modifier.weight(1f),
                    )
                    CompactControlChip(
                        label = basemapStyle.label.substringBefore(' '),
                        active = false,
                        onClick = onCycleBasemap,
                        modifier = Modifier.weight(1f),
                    )
                    CompactControlChip(
                        label = "GPS",
                        active = false,
                        onClick = onRecalibrate,
                        modifier = Modifier.weight(0.8f),
                    )
                }

                AnimatedVisibility(visible = showHoldHint, enter = fadeIn(tween(150)), exit = fadeOut(tween(150))) {
                    Text(
                        text = "Press & hold Finish to end run",
                        fontSize = 8.5.sp,
                        fontWeight = FontWeight.Bold,
                        color = WearTokens.BrandCrimson,
                    )
                }
                if (!showHoldHint) {
                    Text(
                        text = if (pendingCount > 0) "$pendingCount queued · Syncing phone" else "Synced · Hold Finish to end",
                        fontSize = 8.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (pendingCount > 0) WearTokens.AmberWarn else WearTokens.RouteEmeraldBright,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun CompactControlChip(
    label: String,
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bg by animateColorAsState(
        targetValue = if (active) WearTokens.RouteEmeraldDark else WearTokens.SurfaceCard,
        label = "chipBg",
    )
    val border by animateColorAsState(
        targetValue = if (active) WearTokens.RouteEmerald else WearTokens.BorderCard,
        label = "chipBorder",
    )
    SpringPressableBox(
        onClick = onClick,
        shape = RoundedCornerShape(999.dp),
        modifier = modifier
            .height(26.dp)
            .background(bg, RoundedCornerShape(999.dp))
            .border(1.dp, border, RoundedCornerShape(999.dp)),
    ) {
        Text(
            text = label,
            fontSize = 8.5.sp,
            fontWeight = FontWeight.Bold,
            color = if (active) WearTokens.RouteEmeraldBright else WearTokens.TextSecondary,
            maxLines = 1,
        )
    }
}

/**
 * Stage 2, Page 1 (Strava Default Center Page — Real RacePulsePH Dark OSM Map):
 * Full-bleed road-following OSM canvas + outer bezel course rim + animated off-course banner +
 * spring-damped compass dial + tactile glass HUD dock with tabular rolling stats.
 */
@Composable
internal fun WearLiveMapScreen(
    state: WearRunUiState,
    course: WearCourseContext?,
    basemapStyle: WearBasemapStyle,
    onCycleBasemap: () -> Unit,
    onToggleRouteSnap: () -> Unit,
) {
    val headingDeg = state.heading.headingDeg ?: 0.0
    val cardinal = CompassHeadingEngine.cardinalLabel(state.heading.headingDeg)
    val projection = state.projection
    val onCourse = projection?.onCourse ?: true
    val isOffCourse = course != null && !onCourse
    val remainingKm = (projection?.distanceRemainingM ?: max(0.0, (course?.totalDistanceM ?: 0.0) - state.distanceM)) / 1000.0
    val nextCheckpoint = WearRunFlow.findNextCheckpoint(course, state.passedCheckpointIds, projection?.chainageM ?: state.distanceM)
    val paceStr = WearRunFlow.formatPace(state.speedMps)
    val progressPct = projection?.progressPct
        ?: if ((course?.totalDistanceM ?: 0.0) > 0.0) (state.distanceM / course!!.totalDistanceM) * 100.0 else 0.0
    val anchorLat = state.currentPosition?.lat ?: course?.polyline?.firstOrNull()?.lat ?: 8.158
    val scaleBar = remember(anchorLat) { WearMapMath.computeScaleBar(anchorLat, zoom = 15, targetWidthPx = 64f) }

    val offCoursePulse = rememberInfiniteTransition(label = "offCourseBorderPulse")
    val warnAlpha by offCoursePulse.animateFloat(
        initialValue = 0.55f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(650), RepeatMode.Reverse),
        label = "offCourseBorderAlpha",
    )

    Box(modifier = Modifier.fillMaxSize()) {
        RacePulseLiveMapCanvas(
            state = state,
            course = course,
            basemapStyle = basemapStyle,
            modifier = Modifier.fillMaxSize(),
        )

        if (course != null) {
            LiveMapBezelProgressRim(
                progressPct = progressPct,
                isOffCourse = isOffCourse,
            )
        }

        // RacePulsePH Top Guidance Card (with pulsing amber border when off-course)
        Row(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = 18.dp, start = 18.dp, end = 18.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(if (isOffCourse) Color(0xF0251704) else WearTokens.SurfaceGlassDeep)
                .border(
                    width = if (isOffCourse) 1.4.dp else 1.dp,
                    color = if (isOffCourse) WearTokens.AmberWarn.copy(alpha = warnAlpha) else WearTokens.BorderHairline,
                    shape = RoundedCornerShape(14.dp),
                )
                .padding(horizontal = 9.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(21.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .background(if (isOffCourse) WearTokens.AmberTint else Color(0x2E10B981)),
                contentAlignment = Alignment.Center,
            ) {
                Canvas(modifier = Modifier.size(12.dp)) {
                    if (isOffCourse) {
                        val arrow = Path().apply {
                            moveTo(size.width * 0.5f, size.height * 0.1f)
                            lineTo(size.width * 0.88f, size.height * 0.88f)
                            lineTo(size.width * 0.5f, size.height * 0.68f)
                            lineTo(size.width * 0.12f, size.height * 0.88f)
                            close()
                        }
                        drawPath(arrow, color = WearTokens.AmberWarn)
                    } else {
                        val poleX = size.width * 0.25f
                        drawLine(WearTokens.RouteEmeraldBright, Offset(poleX, size.height * 0.12f), Offset(poleX, size.height * 0.9f), strokeWidth = 1.6.dp.toPx(), cap = StrokeCap.Round)
                        val flag = Path().apply {
                            moveTo(poleX, size.height * 0.16f)
                            lineTo(size.width * 0.86f, size.height * 0.30f)
                            lineTo(poleX, size.height * 0.54f)
                            close()
                        }
                        drawPath(flag, color = WearTokens.RouteEmeraldBright)
                    }
                }
            }
            Column {
                Text(
                    text = when {
                        state.lastCheckpointBanner != null -> state.lastCheckpointBanner
                        isOffCourse -> "Stay on trail: ${projection?.offRouteMeters?.roundToInt() ?: 0}m"
                        course != null -> String.format(Locale.US, "%.2f km left", remainingKm)
                        else -> String.format(Locale.US, "%.2f km", state.distanceM / 1000.0)
                    },
                    fontSize = 10.sp,
                    fontWeight = FontWeight.ExtraBold,
                    color = if (isOffCourse) WearTokens.AmberWarn else WearTokens.TextPrimary,
                    style = WearTokens.TabularStyle,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = when {
                        isOffCourse -> {
                            val b = projection?.bearingToCourseDeg
                            if (b != null) "Head %03d° %s to trail".format(Locale.US, b.roundToInt(), CompassHeadingEngine.cardinalLabel(b))
                            else "Return to GPX trail"
                        }
                        nextCheckpoint != null -> "Snapped · ${nextCheckpoint.label}"
                        else -> "Route-snapped"
                    },
                    fontSize = 8.sp,
                    color = if (isOffCourse) Color(0xFFFDE68A) else WearTokens.TextMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        AnalogCompassDial(
            headingDeg = headingDeg,
            cardinal = cardinal,
            modifier = Modifier.align(Alignment.CenterStart).padding(start = 6.dp, bottom = 16.dp),
        )

        Column(
            modifier = Modifier.align(Alignment.CenterEnd).padding(end = 6.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            MapSquareAction(active = false, onClick = onCycleBasemap) {
                Canvas(modifier = Modifier.size(13.dp)) {
                    val top = Path().apply {
                        moveTo(size.width * 0.5f, size.height * 0.14f)
                        lineTo(size.width * 0.88f, size.height * 0.36f)
                        lineTo(size.width * 0.5f, size.height * 0.58f)
                        lineTo(size.width * 0.12f, size.height * 0.36f)
                        close()
                    }
                    drawPath(top, color = WearTokens.TextPrimary, style = Stroke(1.3.dp.toPx(), join = StrokeJoin.Round))
                    val mid = Path().apply {
                        moveTo(size.width * 0.14f, size.height * 0.62f)
                        lineTo(size.width * 0.5f, size.height * 0.82f)
                        lineTo(size.width * 0.86f, size.height * 0.62f)
                    }
                    drawPath(mid, color = WearTokens.TextSecondary, style = Stroke(1.3.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
            }
            MapSquareAction(active = state.routeSnapEnabled, onClick = onToggleRouteSnap) {
                Canvas(modifier = Modifier.size(13.dp)) {
                    val c = Offset(size.width / 2f, size.height / 2f)
                    val r = size.minDimension * 0.32f
                    drawCircle(Color.White, r, c, style = Stroke(1.4.dp.toPx()))
                    drawCircle(Color.White, 1.6.dp.toPx(), c)
                    drawLine(Color.White, Offset(c.x, 1f), Offset(c.x, c.y - r), strokeWidth = 1.3.dp.toPx())
                    drawLine(Color.White, Offset(c.x, c.y + r), Offset(c.x, size.height - 1f), strokeWidth = 1.3.dp.toPx())
                    drawLine(Color.White, Offset(1f, c.y), Offset(c.x - r, c.y), strokeWidth = 1.3.dp.toPx())
                    drawLine(Color.White, Offset(c.x + r, c.y), Offset(size.width - 1f, c.y), strokeWidth = 1.3.dp.toPx())
                }
            }
        }

        Column(
            modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                modifier = Modifier
                    .align(Alignment.Start)
                    .padding(start = 16.dp, bottom = 3.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(WearTokens.SurfaceGlassDeep)
                    .border(1.dp, WearTokens.BorderCard, RoundedCornerShape(6.dp))
                    .padding(horizontal = 5.dp, vertical = 1.dp),
            ) {
                Text(text = scaleBar.label, fontSize = 7.5.sp, fontWeight = FontWeight.SemiBold, color = WearTokens.TextSecondary)
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
                    .background(WearTokens.SurfaceGlassDeep)
                    .border(BorderStroke(1.dp, WearTokens.BorderHairline), RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
                    .padding(start = 16.dp, end = 16.dp, top = 7.dp, bottom = 14.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CompactHudMetric(String.format(Locale.US, "%.2f", state.distanceM / 1000.0), "km")
                    CompactHudMetric(WearRunFlow.formatDuration(state.elapsedMs), "time")
                    CompactHudMetric(paceStr, "/km")
                }
            }
        }
    }
}

@Composable
private fun CompactHudMetric(value: String, unit: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        RollingStatText(value = value, fontSize = 11.5.sp, fontWeight = FontWeight.ExtraBold)
        Text(text = unit, fontSize = 7.5.sp, fontWeight = FontWeight.SemiBold, color = WearTokens.TextMuted, maxLines = 1)
    }
}

/**
 * Stage 2, Page 2 (Flagship Strava x Garmin Circular Telemetry Dashboard):
 * 270-degree BezelCourseArc + checkpoint milestone pips + inner Pace Effort Zone arc framing
 * giant tabular pace numerals, crisp distance/time bento, and luminous checkpoint cards.
 */
@Composable
internal fun WearMetricsAndCheckpointsScreen(
    state: WearRunUiState,
    course: WearCourseContext?,
    pendingCount: Int,
) {
    val isPaused = state.phase == WearRunPhase.PAUSED
    val paceStr = WearRunFlow.formatPace(state.speedMps)
    val paceZone = remember(state.speedMps) { WearHudMetrics.classifyPaceZone(state.speedMps) }
    val zoneColor = WearTokens.colorForPaceZone(paceZone.zone)
    val progressPct = state.projection?.progressPct
        ?: if ((course?.totalDistanceM ?: 0.0) > 0.0) (state.distanceM / course!!.totalDistanceM) * 100.0 else 0.0
    val checkpoints = course?.checkpoints.orEmpty()
    val checkpointPips = remember(course, state.passedCheckpointIds) {
        WearHudMetrics.computeCheckpointArcPips(course, state.passedCheckpointIds)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(WearTokens.SurfaceApp)
            .background(
                Brush.radialGradient(
                    colors = listOf(zoneColor.copy(alpha = 0.14f), Color.Transparent),
                    radius = 240f,
                ),
            ),
    ) {
        // Full-perimeter circular bezel course arc + inner pace effort arc
        BezelCourseArc(
            progressPct = progressPct,
            checkpointPips = checkpointPips,
            paceZone = paceZone.zone,
            paceFill = paceZone.normalizedFill,
        )

        ScalingLazyColumn(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
            contentPadding = PaddingValues(top = 24.dp, bottom = 24.dp, start = 20.dp, end = 20.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            item(key = "header") {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (isPaused) WearTokens.AmberTint else WearTokens.BrandCrimsonTint)
                            .border(1.dp, if (isPaused) WearTokens.AmberWarn else WearTokens.BrandCrimson, RoundedCornerShape(999.dp))
                            .padding(horizontal = 6.dp, vertical = 1.5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        PulsingStatusDot(color = if (isPaused) WearTokens.AmberWarn else WearTokens.BrandCrimson, size = 4.5.dp)
                        Text(
                            text = if (isPaused) "PAUSED" else "LIVE",
                            fontSize = 8.sp,
                            fontWeight = FontWeight.ExtraBold,
                            color = if (isPaused) WearTokens.AmberWarn else Color(0xFFFCA5A5),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(zoneColor.copy(alpha = 0.20f))
                            .border(1.dp, zoneColor.copy(alpha = 0.7f), RoundedCornerShape(999.dp))
                            .padding(horizontal = 6.dp, vertical = 1.5.dp),
                    ) {
                        Text(
                            text = paceZone.label,
                            fontSize = 8.sp,
                            fontWeight = FontWeight.ExtraBold,
                            color = zoneColor,
                        )
                    }
                }
            }

            item(key = "hero_pace") {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = "${course?.distanceLabel ?: "RUN"} · ${progressPct.roundToInt()}% DONE",
                        fontSize = 7.5.sp,
                        fontWeight = FontWeight.Bold,
                        color = WearTokens.TextMuted,
                        letterSpacing = 0.7.sp,
                    )
                    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                        RollingStatText(value = paceStr, fontSize = 27.sp, fontWeight = FontWeight.Black)
                        Text(
                            text = "/km",
                            fontSize = 9.5.sp,
                            fontWeight = FontWeight.Bold,
                            color = WearTokens.TextMuted,
                            modifier = Modifier.padding(bottom = 4.dp),
                        )
                    }
                }
            }

            item(key = "metrics_bento") {
                Row(modifier = Modifier.fillMaxWidth(0.96f), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    MetricTile("DISTANCE", String.format(Locale.US, "%.2f km", state.distanceM / 1000.0), Modifier.weight(1f))
                    MetricTile("TIME", WearRunFlow.formatDuration(state.elapsedMs), Modifier.weight(1f))
                }
            }

            if (checkpoints.isNotEmpty()) {
                item(key = "cp_header") {
                    Row(
                        modifier = Modifier.padding(top = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = "Checkpoints ${state.passedCheckpointIds.size}/${checkpoints.size}",
                            fontSize = 9.5.sp,
                            fontWeight = FontWeight.Bold,
                            color = WearTokens.TextPrimary,
                        )
                        if (pendingCount > 0) {
                            Text(text = "· $pendingCount queued", fontSize = 8.5.sp, color = WearTokens.AmberWarn)
                        }
                    }
                }
                itemsIndexed(checkpoints, key = { _, cp -> cp.id }) { _, cp ->
                    val passed = state.passedCheckpointIds.contains(cp.id)
                    val isFinish = cp.kind.equals("finish", ignoreCase = true)
                    val cardBg = when {
                        passed -> WearTokens.RouteEmeraldDark
                        isFinish -> Color(0xFF241015)
                        else -> WearTokens.SurfaceCard
                    }
                    val cardBorder = when {
                        passed -> WearTokens.RouteEmerald
                        isFinish -> WearTokens.BrandCrimson
                        else -> WearTokens.BorderCard
                    }
                    val badgeFill = when {
                        passed -> WearTokens.RouteEmerald
                        isFinish -> WearTokens.BrandCrimsonDeep
                        else -> WearTokens.CheckpointViolet
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth(0.96f)
                            .clip(RoundedCornerShape(13.dp))
                            .background(cardBg)
                            .border(1.dp, cardBorder, RoundedCornerShape(13.dp))
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Box(modifier = Modifier.size(18.dp).clip(CircleShape).background(badgeFill), contentAlignment = Alignment.Center) {
                            Text(
                                text = if (passed) "✓" else if (isFinish) "F" else "CP",
                                fontSize = if (passed || isFinish) 9.sp else 7.sp,
                                fontWeight = FontWeight.ExtraBold,
                                color = Color.White,
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = cp.label,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                color = WearTokens.TextPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = String.format(Locale.US, "%.1f km · %s", cp.chainageM / 1000.0, if (passed) "Synced" else if (isFinish) "Finish" else "Upcoming"),
                                fontSize = 8.sp,
                                color = if (passed) Color(0xFFA7F3D0) else WearTokens.TextMuted,
                                style = WearTokens.TabularStyle,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MetricTile(label: String, value: String, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(11.dp))
            .background(WearTokens.SurfaceElevated)
            .border(1.dp, WearTokens.BorderCard, RoundedCornerShape(11.dp))
            .padding(horizontal = 6.dp, vertical = 5.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = label, fontSize = 7.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.5.sp, color = WearTokens.TextMuted)
        Text(
            text = value,
            fontSize = 11.sp,
            fontWeight = FontWeight.ExtraBold,
            color = WearTokens.TextPrimary,
            style = WearTokens.TabularStyle,
            maxLines = 1,
        )
    }
}

/**
 * Stage 3 (Celebratory Strava Post-Run Summary):
 * Animated 360-degree Emerald trophy ring sweep + radial victory glow + staggered telemetry bento + Done CTA.
 */
@Composable
internal fun WearRunSummaryScreen(
    summary: WearRunSummary,
    onDone: () -> Unit,
) {
    val ringSweep = remember { Animatable(0f) }
    val contentAlpha = remember { Animatable(0f) }

    LaunchedEffect(Unit) {
        ringSweep.animateTo(1f, animationSpec = tween(durationMillis = 720, easing = FastOutSlowInEasing))
    }
    LaunchedEffect(Unit) {
        contentAlpha.animateTo(1f, animationSpec = tween(durationMillis = 260, easing = FastOutSlowInEasing))
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(WearTokens.SurfaceApp)
            .background(
                Brush.radialGradient(
                    colors = listOf(Color(0x2810B981), Color.Transparent),
                    radius = 260f,
                ),
            ),
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val inset = 5.dp.toPx()
            val arcSize = Size(size.width - inset * 2f, size.height - inset * 2f)
            val topLeft = Offset(inset, inset)
            drawArc(
                color = Color(0xFF13221C),
                startAngle = -90f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 4.dp.toPx()),
            )
            drawArc(
                brush = Brush.sweepGradient(
                    0.0f to WearTokens.RouteEmerald,
                    0.5f to WearTokens.RouteEmeraldBright,
                    1.0f to WearTokens.ZoneBlue,
                ),
                startAngle = -90f,
                sweepAngle = 360f * ringSweep.value,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 4.2.dp.toPx(), cap = StrokeCap.Round),
            )
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer { alpha = contentAlpha.value }
                .padding(top = 20.dp, bottom = 14.dp, start = 18.dp, end = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Box(modifier = Modifier.size(17.dp).clip(CircleShape).background(WearTokens.RouteEmerald), contentAlignment = Alignment.Center) {
                        Text("✓", fontSize = 10.sp, fontWeight = FontWeight.Black, color = Color.White)
                    }
                    Text("Run Finished", fontSize = 11.5.sp, fontWeight = FontWeight.ExtraBold, color = WearTokens.TextPrimary)
                }
                Text(
                    text = "${summary.courseTitle} · ${summary.distanceLabel}",
                    fontSize = 8.5.sp,
                    color = WearTokens.TextMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Column(modifier = Modifier.fillMaxWidth(0.96f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    MetricTile("DISTANCE", "${summary.distanceKmText} km", Modifier.weight(1f))
                    MetricTile("TIME", summary.durationText, Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    MetricTile("AVG PACE", "${summary.avgPaceText} /km", Modifier.weight(1f))
                    MetricTile("CHECKPOINTS", summary.checkpointsText, Modifier.weight(1f))
                }
            }

            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    text = if (summary.hasPendingSync) "${summary.pendingSyncCount} queued · Syncing" else "Synced to RacePulsePH",
                    fontSize = 8.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (summary.hasPendingSync) WearTokens.AmberWarn else WearTokens.RouteEmeraldBright,
                )
                SpringPressableBox(
                    onClick = onDone,
                    shape = CircleShape,
                    modifier = Modifier
                        .fillMaxWidth(0.72f)
                        .height(32.dp)
                        .background(WearTokens.BrandCrimsonDeep, CircleShape)
                        .border(1.dp, WearTokens.BorderHairline, CircleShape),
                ) {
                    Text("Done", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.White)
                }
            }
        }
    }
}
