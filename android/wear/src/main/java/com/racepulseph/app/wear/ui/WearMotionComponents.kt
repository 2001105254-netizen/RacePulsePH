package com.racepulseph.app.wear.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateIntAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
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
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.material.Text
import com.racepulseph.app.wear.domain.CheckpointArcPip
import com.racepulseph.app.wear.domain.PaceEffortZone
import com.racepulseph.app.wear.domain.WearHudMetrics
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * 270-degree flagship sports-watch bezel course ring with spring sweep, checkpoint milestone pips,
 * subtle dial ticks, and a luminous glowing comet tip.
 */
@Composable
internal fun BezelCourseArc(
    progressPct: Double,
    checkpointPips: List<CheckpointArcPip>,
    paceZone: PaceEffortZone,
    paceFill: Float,
    modifier: Modifier = Modifier,
) {
    val targetFraction = (progressPct / 100.0).coerceIn(0.0, 1.0).toFloat()
    val animatedProgress by animateFloatAsState(
        targetValue = targetFraction,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioLowBouncy,
            stiffness = Spring.StiffnessLow,
        ),
        label = "bezelCourseSweep",
    )
    val animatedPaceFill by animateFloatAsState(
        targetValue = paceFill.coerceIn(0f, 1f),
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioNoBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "bezelPaceFill",
    )
    val paceColor by animateColorAsState(
        targetValue = WearTokens.colorForPaceZone(paceZone),
        animationSpec = tween(240),
        label = "bezelPaceColor",
    )

    Canvas(modifier = modifier.fillMaxSize()) {
        val inset = 6.dp.toPx()
        val arcSize = Size(size.width - inset * 2f, size.height - inset * 2f)
        val topLeft = Offset(inset, inset)
        val center = Offset(size.width / 2f, size.height / 2f)
        val outerRadius = arcSize.minDimension / 2f
        val startAngle = 135f
        val maxSweep = 270f

        // Fine radial watchmaker tick marks along the outer perimeter
        for (i in 0..24) {
            val deg = startAngle + (maxSweep * (i / 24f))
            val rad = deg * (PI / 180.0)
            val tickLen = if (i % 6 == 0) 4.dp.toPx() else 2.dp.toPx()
            val p1 = Offset(
                x = center.x + ((outerRadius - 6.dp.toPx()) * cos(rad)).toFloat(),
                y = center.y + ((outerRadius - 6.dp.toPx()) * sin(rad)).toFloat(),
            )
            val p2 = Offset(
                x = center.x + ((outerRadius - 6.dp.toPx() - tickLen) * cos(rad)).toFloat(),
                y = center.y + ((outerRadius - 6.dp.toPx() - tickLen) * sin(rad)).toFloat(),
            )
            drawLine(
                color = if (i % 6 == 0) Color(0x55FFFFFF) else Color(0x26FFFFFF),
                start = p1,
                end = p2,
                strokeWidth = if (i % 6 == 0) 1.3.dp.toPx() else 0.9.dp.toPx(),
                cap = StrokeCap.Round,
            )
        }

        // Outer course track
        drawArc(
            color = Color(0xFF1A202D),
            startAngle = startAngle,
            sweepAngle = maxSweep,
            useCenter = false,
            topLeft = topLeft,
            size = arcSize,
            style = Stroke(width = 5.dp.toPx(), cap = StrokeCap.Round),
        )

        // Luminous gradient progress sweep (Crimson -> Orange -> Emerald)
        val sweep = maxSweep * animatedProgress
        if (sweep > 0.5f) {
            drawArc(
                color = WearTokens.BrandCrimsonGlow,
                startAngle = startAngle,
                sweepAngle = sweep,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 9.dp.toPx(), cap = StrokeCap.Round),
            )
            drawArc(
                brush = Brush.sweepGradient(
                    0.0f to WearTokens.RouteEmerald,
                    0.35f to WearTokens.BrandCrimson,
                    0.70f to WearTokens.RouteOrange,
                    1.0f to WearTokens.RouteEmeraldBright,
                    center = center,
                ),
                startAngle = startAngle,
                sweepAngle = sweep,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 5.dp.toPx(), cap = StrokeCap.Round),
            )
        }

        // Inner lower pace-effort arc (hugging bottom-left to bottom-right inside the outer track)
        val innerInset = 13.dp.toPx()
        val innerSize = Size(size.width - innerInset * 2f, size.height - innerInset * 2f)
        val innerTopLeft = Offset(innerInset, innerInset)
        drawArc(
            color = Color(0xFF141923),
            startAngle = 152f,
            sweepAngle = 56f,
            useCenter = false,
            topLeft = innerTopLeft,
            size = innerSize,
            style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round),
        )
        if (animatedPaceFill > 0.02f) {
            drawArc(
                color = paceColor,
                startAngle = 152f,
                sweepAngle = 56f * animatedPaceFill,
                useCenter = false,
                topLeft = innerTopLeft,
                size = innerSize,
                style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round),
            )
        }

        // Checkpoint milestone pips anchored directly on the bezel course arc
        for (pip in checkpointPips) {
            val pipRad = (startAngle + maxSweep * pip.fraction) * (PI / 180.0)
            val pipCenter = Offset(
                x = center.x + (outerRadius * cos(pipRad)).toFloat(),
                y = center.y + (outerRadius * sin(pipRad)).toFloat(),
            )
            val pipColor = when {
                pip.isFinish && !pip.passed -> WearTokens.BrandCrimson
                pip.passed -> WearTokens.RouteEmeraldBright
                else -> WearTokens.CheckpointViolet
            }
            drawCircle(color = WearTokens.SurfaceApp, radius = 4.2.dp.toPx(), center = pipCenter)
            drawCircle(color = pipColor, radius = 2.6.dp.toPx(), center = pipCenter)
        }

        // Glowing comet head at exact current runner progress
        val headRad = (startAngle + sweep) * (PI / 180.0)
        val headCenter = Offset(
            x = center.x + (outerRadius * cos(headRad)).toFloat(),
            y = center.y + (outerRadius * sin(headRad)).toFloat(),
        )
        drawCircle(color = Color(0x55FFFFFF), radius = 5.2.dp.toPx(), center = headCenter)
        drawCircle(color = Color.White, radius = 3.1.dp.toPx(), center = headCenter)
        drawCircle(color = WearTokens.BrandCrimson, radius = 1.4.dp.toPx(), center = headCenter)
    }
}

/**
 * Slim perimeter bezel progress halo rendered around the live OSM map edge so the circular hardware feels integrated.
 */
@Composable
internal fun LiveMapBezelProgressRim(
    progressPct: Double,
    isOffCourse: Boolean,
    modifier: Modifier = Modifier,
) {
    val animatedProgress by animateFloatAsState(
        targetValue = (progressPct / 100.0).coerceIn(0.0, 1.0).toFloat(),
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessLow),
        label = "mapBezelRim",
    )
    val rimColor by animateColorAsState(
        targetValue = if (isOffCourse) WearTokens.AmberWarn else WearTokens.RouteEmeraldBright,
        animationSpec = tween(220),
        label = "mapBezelColor",
    )

    Canvas(modifier = modifier.fillMaxSize()) {
        val inset = 2.5.dp.toPx()
        val arcSize = Size(size.width - inset * 2f, size.height - inset * 2f)
        val topLeft = Offset(inset, inset)
        val sweep = (250f * animatedProgress).coerceAtLeast(1.5f)
        drawArc(
            color = Color(0x40000000),
            startAngle = 145f,
            sweepAngle = 250f,
            useCenter = false,
            topLeft = topLeft,
            size = arcSize,
            style = Stroke(width = 3.2.dp.toPx(), cap = StrokeCap.Round),
        )
        drawArc(
            color = rimColor,
            startAngle = 145f,
            sweepAngle = sweep,
            useCenter = false,
            topLeft = topLeft,
            size = arcSize,
            style = Stroke(width = 2.8.dp.toPx(), cap = StrokeCap.Round),
        )
    }
}

/**
 * Curved watch-rim page indicator hugging the bottom bezel smoothly as the user swipes pages.
 */
@Composable
internal fun CurvedBezelPagerIndicator(
    pagePosition: Float,
    pageCount: Int = 3,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.fillMaxSize()) {
        val inset = 4.dp.toPx()
        val arcSize = Size(size.width - inset * 2f, size.height - inset * 2f)
        val topLeft = Offset(inset, inset)
        val stepDeg = 11f
        val startCenter = 90f + ((pageCount - 1) * stepDeg / 2f)

        // Inactive rim pips (bottom centered around 90 deg)
        for (i in 0 until pageCount) {
            val angle = startCenter - (i * stepDeg)
            drawArc(
                color = Color(0x559CA3AF),
                startAngle = angle - 1.4f,
                sweepAngle = 2.8f,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = 3.dp.toPx(), cap = StrokeCap.Round),
            )
        }

        // Active glowing crimson capsule smoothly interpolated across currentPage + offsetFraction
        val activeAngle = startCenter - (pagePosition.coerceIn(0f, (pageCount - 1).toFloat()) * stepDeg)
        drawArc(
            color = WearTokens.BrandCrimson,
            startAngle = activeAngle - 4.2f,
            sweepAngle = 8.4f,
            useCenter = false,
            topLeft = topLeft,
            size = arcSize,
            style = Stroke(width = 3.4.dp.toPx(), cap = StrokeCap.Round),
        )
    }
}

/**
 * Strava-inspired pre-run hero START orb with dual animated GPS radar pulses and breathing crimson glow.
 */
@Composable
internal fun BreathingStartOrb(
    gpsReady: Boolean,
    onStart: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val infinite = rememberInfiniteTransition(label = "startOrbRadar")
    val radar1 by infinite.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2000, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "radarWave1",
    )
    val radar2 by infinite.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2000, delayMillis = 1000, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "radarWave2",
    )
    val breathe by infinite.animateFloat(
        initialValue = 0.96f,
        targetValue = 1.04f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1500, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "orbBreathe",
    )
    val radarTint = if (gpsReady) WearTokens.RouteEmeraldBright else WearTokens.BrandCrimson

    Box(
        modifier = modifier.size(102.dp),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val c = Offset(size.width / 2f, size.height / 2f)
            val baseR = 34.dp.toPx()
            val maxExtra = 18.dp.toPx()

            listOf(radar1, radar2).forEach { wave ->
                val radius = baseR + (maxExtra * wave)
                val alpha = (1f - wave).coerceIn(0f, 1f) * 0.48f
                drawCircle(
                    color = radarTint.copy(alpha = alpha),
                    radius = radius,
                    center = c,
                    style = Stroke(width = (2.2f - wave * 1.3f).dp.toPx()),
                )
            }
            // Soft radial crimson aura
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(WearTokens.BrandCrimsonGlow, Color.Transparent),
                    center = c,
                    radius = baseR * 1.42f * breathe,
                ),
                radius = baseR * 1.42f * breathe,
                center = c,
            )
        }

        SpringPressableBox(
            onClick = onStart,
            shape = CircleShape,
            pressedScale = 0.88f,
            modifier = Modifier
                .size(72.dp)
                .background(
                    brush = Brush.radialGradient(
                        colors = listOf(Color(0xFFFF5A5A), WearTokens.BrandCrimsonDeep, WearTokens.BrandCrimsonDark),
                        center = Offset(28f, 22f),
                        radius = 120f,
                    ),
                    shape = CircleShape,
                )
                .border(2.dp, Color(0x88FFFFFF), CircleShape),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Canvas(modifier = Modifier.size(17.dp)) {
                    val play = Path().apply {
                        moveTo(size.width * 0.24f, size.height * 0.10f)
                        lineTo(size.width * 0.88f, size.height * 0.50f)
                        lineTo(size.width * 0.24f, size.height * 0.90f)
                        close()
                    }
                    drawPath(play, color = Color.White)
                }
                Text(
                    text = "START",
                    fontSize = 10.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.9.sp,
                    color = Color.White,
                )
            }
        }
    }
}

/**
 * Strava x Material 3 Expressive Pause/Resume morphing control:
 * smooth corner-radius squircle morph + color transition + AnimatedContent glyph flip.
 */
@Composable
internal fun MorphingRunActionButton(
    isPaused: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cornerPct by animateIntAsState(
        targetValue = if (isPaused) 50 else 30,
        animationSpec = spring(dampingRatio = 0.62f, stiffness = 420f),
        label = "pauseMorphCorner",
    )
    val fill by animateColorAsState(
        targetValue = if (isPaused) WearTokens.RouteEmerald else WearTokens.BrandCrimsonDeep,
        animationSpec = tween(220),
        label = "pauseMorphColor",
    )
    val glow by animateColorAsState(
        targetValue = if (isPaused) Color(0x6610B981) else WearTokens.BrandCrimsonGlow,
        animationSpec = tween(220),
        label = "pauseMorphGlow",
    )
    val shape = RoundedCornerShape(percent = cornerPct)

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = modifier,
    ) {
        SpringPressableBox(
            onClick = onClick,
            shape = shape,
            modifier = Modifier
                .size(56.dp)
                .background(fill, shape)
                .border(1.5.dp, glow, shape),
        ) {
            AnimatedContent(
                targetState = isPaused,
                transitionSpec = {
                    (scaleIn(tween(180)) + fadeIn(tween(180))) togetherWith
                        (scaleOut(tween(140)) + fadeOut(tween(140)))
                },
                label = "pausePlayGlyph",
            ) { paused ->
                Canvas(modifier = Modifier.size(18.dp)) {
                    if (paused) {
                        val play = Path().apply {
                            moveTo(size.width * 0.24f, size.height * 0.12f)
                            lineTo(size.width * 0.88f, size.height * 0.50f)
                            lineTo(size.width * 0.24f, size.height * 0.88f)
                            close()
                        }
                        drawPath(play, color = Color.White)
                    } else {
                        drawRoundRect(
                            color = Color.White,
                            topLeft = Offset(size.width * 0.18f, size.height * 0.14f),
                            size = Size(size.width * 0.24f, size.height * 0.72f),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(3f, 3f),
                        )
                        drawRoundRect(
                            color = Color.White,
                            topLeft = Offset(size.width * 0.58f, size.height * 0.14f),
                            size = Size(size.width * 0.24f, size.height * 0.72f),
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(3f, 3f),
                        )
                    }
                }
            }
        }
        Text(
            text = if (isPaused) "Resume" else "Pause",
            fontSize = 9.5.sp,
            fontWeight = FontWeight.Bold,
            color = WearTokens.TextPrimary,
            maxLines = 1,
        )
    }
}

/**
 * Strava / Apple Watch Ultra Hold-to-Finish button with 360-degree radial safety ring.
 * Prevents accidental wrist/sleeve taps from ending a live race while remaining effortless to trigger intentionally.
 */
@Composable
internal fun HoldToFinishButton(
    onFinishConfirmed: () -> Unit,
    onShortTapHint: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    var holdProgress by remember { mutableFloatStateOf(0f) }
    var isHolding by remember { mutableStateOf(false) }

    val pressScale by animateFloatAsState(
        targetValue = if (isHolding) 0.92f else 1f,
        animationSpec = spring(dampingRatio = 0.6f, stiffness = 500f),
        label = "finishPressScale",
    )

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = modifier,
    ) {
        Box(
            modifier = Modifier
                .size(56.dp)
                .graphicsLayer {
                    scaleX = pressScale
                    scaleY = pressScale
                }
                .pointerInput(Unit) {
                    detectTapGestures(
                        onPress = {
                            isHolding = true
                            holdProgress = 0f
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            val startMs = System.currentTimeMillis()
                            var completed = false
                            val ticker = scope.launch {
                                while (true) {
                                    val elapsed = System.currentTimeMillis() - startMs
                                    val progress = WearHudMetrics.computeHoldProgress(elapsed, 850L)
                                    holdProgress = progress
                                    if (progress >= 1f) {
                                        completed = true
                                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                        onFinishConfirmed()
                                        break
                                    }
                                    delay(16L)
                                }
                            }
                            tryAwaitRelease()
                            ticker.cancel()
                            isHolding = false
                            if (!completed) {
                                holdProgress = 0f
                                onShortTapHint()
                            }
                        },
                    )
                },
            contentAlignment = Alignment.Center,
        ) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val inset = 2.dp.toPx()
                val arcSize = Size(size.width - inset * 2f, size.height - inset * 2f)
                drawCircle(
                    color = Color.White,
                    radius = (size.minDimension / 2f) - 4.dp.toPx(),
                )
                drawArc(
                    color = Color(0x44FFFFFF),
                    startAngle = -90f,
                    sweepAngle = 360f,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = arcSize,
                    style = Stroke(width = 3.dp.toPx()),
                )
                if (holdProgress > 0.01f) {
                    drawArc(
                        color = WearTokens.BrandCrimson,
                        startAngle = -90f,
                        sweepAngle = 360f * holdProgress,
                        useCenter = false,
                        topLeft = Offset(inset, inset),
                        size = arcSize,
                        style = Stroke(width = 3.6.dp.toPx(), cap = StrokeCap.Round),
                    )
                }
            }
            Canvas(modifier = Modifier.size(15.dp)) {
                drawRoundRect(
                    color = Color(0xFF090B10),
                    topLeft = Offset(size.width * 0.16f, size.height * 0.16f),
                    size = Size(size.width * 0.68f, size.height * 0.68f),
                    cornerRadius = androidx.compose.ui.geometry.CornerRadius(3f, 3f),
                )
            }
        }
        Text(
            text = if (isHolding) "Hold..." else "Finish",
            fontSize = 9.5.sp,
            fontWeight = FontWeight.Bold,
            color = if (isHolding) WearTokens.BrandCrimson else WearTokens.TextPrimary,
            maxLines = 1,
        )
    }
}

/**
 * Tabular-numeral AnimatedContent ticker for silky 60/120fps pace, distance, and stopwatch updates.
 */
@Composable
internal fun RollingStatText(
    value: String,
    fontSize: TextUnit,
    color: Color = WearTokens.TextPrimary,
    fontWeight: FontWeight = FontWeight.ExtraBold,
    modifier: Modifier = Modifier,
) {
    AnimatedContent(
        targetState = value,
        transitionSpec = {
            (slideInVertically(tween(180, easing = FastOutSlowInEasing)) { it / 3 } + fadeIn(tween(160))) togetherWith
                (slideOutVertically(tween(140, easing = LinearEasing)) { -it / 3 } + fadeOut(tween(120)))
        },
        label = "rollingStatTicker",
        modifier = modifier,
    ) { text ->
        Text(
            text = text,
            fontSize = fontSize,
            fontWeight = fontWeight,
            color = color,
            style = WearTokens.TabularStyle,
            maxLines = 1,
        )
    }
}

/**
 * Pulsing live recording dot for LIVE / GPS status badges.
 */
@Composable
internal fun PulsingStatusDot(
    color: Color,
    size: Dp = 6.dp,
    modifier: Modifier = Modifier,
) {
    val infinite = rememberInfiniteTransition(label = "statusDotPulse")
    val alpha by infinite.animateFloat(
        initialValue = 0.45f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(900, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "dotAlpha",
    )
    Box(
        modifier = modifier
            .size(size)
            .graphicsLayer { this.alpha = alpha }
            .clip(CircleShape)
            .background(color),
    )
}
