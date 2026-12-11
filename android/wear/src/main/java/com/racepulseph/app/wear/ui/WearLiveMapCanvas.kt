package com.racepulseph.app.wear.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import com.racepulseph.app.wear.domain.TileCoord
import com.racepulseph.app.wear.domain.WearBasemapStyle
import com.racepulseph.app.wear.domain.WearCourseContext
import com.racepulseph.app.wear.domain.WearHudMetrics
import com.racepulseph.app.wear.domain.WearMapMath
import com.racepulseph.app.wear.map.WearTileRepository
import com.racepulseph.app.wear.service.WearRunUiState
import kotlin.math.roundToInt

/**
 * Full-bleed Web Mercator slippy-tile renderer ported from RouteMapCanvas + mapProviders.ts,
 * upgraded with shortest-angle spring heading rotation, live GPS sonar pulse halo,
 * animated marching off-course return vector, and RacePulsePH violet/emerald/crimson pins.
 */
@Composable
internal fun RacePulseLiveMapCanvas(
    state: WearRunUiState,
    course: WearCourseContext?,
    basemapStyle: WearBasemapStyle,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var tileTick by remember { mutableIntStateOf(0) }

    val zoom = WearMapMath.clampZoom(15, basemapStyle.maxZoom)
    val anchor = state.currentPosition ?: course?.polyline?.firstOrNull()
    val anchorLat = anchor?.lat ?: 8.158
    val anchorLon = anchor?.lon ?: 125.128
    val centerWorld = WearMapMath.latLonToWorldPixel(anchorLat, anchorLon, zoom)
    val centerTile = WearMapMath.worldPixelToTile(centerWorld.x, centerWorld.y, zoom)

    LaunchedEffect(basemapStyle, centerTile.z, centerTile.x, centerTile.y) {
        WearTileRepository.init(context)
        val maxIdx = (1 shl zoom) - 1
        for (dx in -1..1) {
            for (dy in -1..1) {
                val tx = ((centerTile.x + dx) % (maxIdx + 1) + (maxIdx + 1)) % (maxIdx + 1)
                val ty = (centerTile.y + dy).coerceIn(0, maxIdx)
                WearTileRepository.prefetch(context, basemapStyle, TileCoord(zoom, tx, ty)) {
                    tileTick += 1
                }
            }
        }
    }

    val rawHeading = state.heading.headingDeg ?: 0.0
    var unwrappedHeading by remember { mutableDoubleStateOf(rawHeading) }
    LaunchedEffect(rawHeading) {
        unwrappedHeading = WearHudMetrics.advanceContinuousAngle(unwrappedHeading, rawHeading)
    }
    val smoothHeading by animateFloatAsState(
        targetValue = unwrappedHeading.toFloat(),
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioNoBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "mapHeadingRotation",
    )

    val infinite = rememberInfiniteTransition(label = "mapLivePulse")
    val sonarPhase by infinite.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1900, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "gpsSonarPhase",
    )
    val dashPhase by infinite.animateFloat(
        initialValue = 0f,
        targetValue = 36f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 900, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "offCourseDashPhase",
    )

    val projection = state.projection
    val onCourse = projection?.onCourse ?: true
    val runnerAccent = when {
        course != null && !onCourse -> WearTokens.AmberWarn
        course != null && state.routeSnapEnabled && onCourse -> WearTokens.RouteEmerald
        else -> WearTokens.BrandCrimson
    }
    val canvasBg = if (basemapStyle.isDark) WearTokens.MapFallbackDark else WearTokens.MapFallbackLight

    Canvas(modifier = modifier.background(canvasBg)) {
        if (tileTick < 0) return@Canvas

        val center = Offset(size.width / 2f, size.height * 0.48f)
        val tileDrawPx = WearMapMath.TILE_SIZE.toFloat() * 1.12f
        val worldScale = tileDrawPx / WearMapMath.TILE_SIZE.toFloat()

        fun toScreen(lat: Double, lon: Double): Offset {
            val wp = WearMapMath.latLonToWorldPixel(lat, lon, zoom)
            return Offset(
                x = center.x + ((wp.x - centerWorld.x) * worldScale).toFloat(),
                y = center.y + ((wp.y - centerWorld.y) * worldScale).toFloat(),
            )
        }

        rotate(degrees = -smoothHeading, pivot = center) {
            val maxIdx = (1 shl zoom) - 1
            for (dx in -1..1) {
                for (dy in -1..1) {
                    val tx = ((centerTile.x + dx) % (maxIdx + 1) + (maxIdx + 1)) % (maxIdx + 1)
                    val ty = (centerTile.y + dy).coerceIn(0, maxIdx)
                    val tileOriginWorldX = (centerTile.x + dx) * WearMapMath.TILE_SIZE.toDouble()
                    val tileOriginWorldY = (centerTile.y + dy) * WearMapMath.TILE_SIZE.toDouble()
                    val screenX = center.x + ((tileOriginWorldX - centerWorld.x) * worldScale).toFloat()
                    val screenY = center.y + ((tileOriginWorldY - centerWorld.y) * worldScale).toFloat()

                    val bmp = WearTileRepository.getCached(basemapStyle, TileCoord(zoom, tx, ty))
                    if (bmp != null && !bmp.isRecycled) {
                        drawImage(
                            image = bmp.asImageBitmap(),
                            dstOffset = IntOffset(screenX.roundToInt(), screenY.roundToInt()),
                            dstSize = IntSize(tileDrawPx.roundToInt() + 1, tileDrawPx.roundToInt() + 1),
                        )
                    } else if (basemapStyle.isDark) {
                        drawRect(color = WearTokens.MapFallbackDark, topLeft = Offset(screenX, screenY), size = Size(tileDrawPx, tileDrawPx))
                        drawRoundRect(
                            color = WearTokens.MapTerrainForest,
                            topLeft = Offset(screenX + 18f, screenY + 22f),
                            size = Size(tileDrawPx * 0.56f, tileDrawPx * 0.44f),
                            cornerRadius = CornerRadius(18f, 18f),
                        )
                        drawLine(WearTokens.MapRoadGrid, Offset(screenX, screenY), Offset(screenX + tileDrawPx, screenY), strokeWidth = 1f)
                        drawLine(WearTokens.MapRoadGrid, Offset(screenX, screenY), Offset(screenX, screenY + tileDrawPx), strokeWidth = 1f)
                        if (dx == 0 && dy == 0) {
                            val river = Path().apply {
                                moveTo(screenX, screenY + tileDrawPx * 0.6f)
                                cubicTo(
                                    screenX + tileDrawPx * 0.35f, screenY + tileDrawPx * 0.4f,
                                    screenX + tileDrawPx * 0.7f, screenY + tileDrawPx * 0.75f,
                                    screenX + tileDrawPx, screenY + tileDrawPx * 0.5f,
                                )
                            }
                            drawPath(river, color = WearTokens.MapRiverStroke, style = Stroke(width = 6f, cap = StrokeCap.Round))
                        }
                    }
                }
            }

            // Two-tone GPX route polyline: Emerald completed + Orange remaining
            val coursePts = course?.polyline.orEmpty()
            val splitChainage = projection?.chainageM ?: state.distanceM
            if (coursePts.size >= 2) {
                val completedPath = Path()
                val remainingPath = Path()
                var hasCompleted = false
                var hasRemaining = false

                coursePts.forEach { pt ->
                    val o = toScreen(pt.lat, pt.lon)
                    if (pt.chainageM <= splitChainage + 15.0) {
                        if (!hasCompleted) {
                            completedPath.moveTo(o.x, o.y)
                            hasCompleted = true
                        } else {
                            completedPath.lineTo(o.x, o.y)
                        }
                    }
                    if (pt.chainageM >= splitChainage - 15.0) {
                        if (!hasRemaining) {
                            remainingPath.moveTo(o.x, o.y)
                            hasRemaining = true
                        } else {
                            remainingPath.lineTo(o.x, o.y)
                        }
                    }
                }

                if (hasRemaining) {
                    drawPath(remainingPath, color = WearTokens.RouteOrangeCasing, style = Stroke(width = 11.5f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                    drawPath(remainingPath, color = WearTokens.RouteOrange, style = Stroke(width = 6.5f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
                if (hasCompleted) {
                    drawPath(completedPath, color = WearTokens.RouteEmeraldCasing, style = Stroke(width = 11.5f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                    drawPath(completedPath, color = WearTokens.RouteEmerald, style = Stroke(width = 6.5f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
            } else if (state.trailPoints.size >= 2) {
                val freePath = Path()
                state.trailPoints.forEachIndexed { idx, pt ->
                    val o = toScreen(pt.lat, pt.lon)
                    if (idx == 0) freePath.moveTo(o.x, o.y) else freePath.lineTo(o.x, o.y)
                }
                drawPath(freePath, color = WearTokens.RouteEmeraldCasing, style = Stroke(width = 10.5f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                drawPath(freePath, color = WearTokens.RouteEmerald, style = Stroke(width = 6f, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }

            // Animated marching amber vector back to snapped GPX trail when off-course
            if (course != null && projection != null && !projection.onCourse) {
                val snapped = toScreen(projection.snappedLat, projection.snappedLon)
                drawLine(
                    color = WearTokens.AmberWarn,
                    start = center,
                    end = snapped,
                    strokeWidth = 4.2f,
                    cap = StrokeCap.Round,
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f), phase = -dashPhase),
                )
            }

            // Anchored RacePulsePH checkpoint pins (Emerald passed / Violet upcoming / Crimson finish)
            for (cp in course?.checkpoints.orEmpty()) {
                val pt = toScreen(cp.lat, cp.lon)
                val passed = state.passedCheckpointIds.contains(cp.id)
                val isFinish = cp.kind.equals("finish", ignoreCase = true)
                val pinFill = when {
                    isFinish && !passed -> WearTokens.BrandCrimsonDeep
                    passed -> WearTokens.RouteEmerald
                    else -> WearTokens.CheckpointViolet
                }
                val pinR = 10.5f
                drawCircle(color = Color(0x55000000), radius = pinR + 4.5f, center = Offset(pt.x, pt.y + 1.5f))
                drawCircle(color = Color.White, radius = pinR + 2.4f, center = pt)
                drawCircle(color = pinFill, radius = pinR, center = pt)
                if (passed) {
                    val check = Path().apply {
                        moveTo(pt.x - 4.4f, pt.y + 0.3f)
                        lineTo(pt.x - 1.0f, pt.y + 3.8f)
                        lineTo(pt.x + 4.8f, pt.y - 3.4f)
                    }
                    drawPath(check, color = Color.White, style = Stroke(width = 2.4f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                } else if (isFinish) {
                    drawRect(color = Color.White, topLeft = Offset(pt.x - 3.4f, pt.y - 3.4f), size = Size(6.8f, 6.8f))
                } else {
                    drawCircle(color = Color.White, radius = 3.2f, center = pt)
                }
            }
        }

        // Animated sonar pulse ripple around directional runner GPS beacon
        val sonarRadius = 11f + (sonarPhase * 24f)
        val sonarAlpha = (1f - sonarPhase).coerceIn(0f, 1f) * 0.45f
        drawCircle(
            color = runnerAccent.copy(alpha = sonarAlpha),
            radius = sonarRadius,
            center = center,
            style = Stroke(width = 2.2f),
        )

        // Directional heading beam + chevron + beacon orb
        val cone = Path().apply {
            moveTo(center.x, center.y)
            lineTo(center.x - 19f, center.y - 40f)
            lineTo(center.x + 19f, center.y - 40f)
            close()
        }
        drawPath(
            path = cone,
            brush = Brush.verticalGradient(
                colors = listOf(Color.Transparent, runnerAccent.copy(alpha = 0.42f)),
                startY = center.y - 40f,
                endY = center.y,
            ),
        )
        val chevron = Path().apply {
            moveTo(center.x, center.y - 21f)
            lineTo(center.x + 8.5f, center.y - 7.5f)
            lineTo(center.x, center.y - 10.5f)
            lineTo(center.x - 8.5f, center.y - 7.5f)
            close()
        }
        drawPath(chevron, color = runnerAccent)
        drawCircle(color = Color(0x66000000), radius = 11.5f, center = Offset(center.x, center.y + 1.5f))
        drawCircle(color = Color.White, radius = 9.2f, center = center)
        drawCircle(color = runnerAccent, radius = 6.2f, center = center)
    }
}
