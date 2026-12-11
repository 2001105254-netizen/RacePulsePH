package com.racepulseph.app.wear.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.material.Text
import com.racepulseph.app.wear.domain.PaceEffortZone
import com.racepulseph.app.wear.domain.WearHudMetrics
import java.util.Locale
import kotlin.math.roundToInt

/** Elevated RacePulsePH Wear OS OLED tokens calibrated for sunlight contrast and Strava-grade energy. */
internal object WearTokens {
    val MapFallbackDark = Color(0xFF0A0F16)
    val MapFallbackLight = Color(0xFFECF0F5)
    val MapTerrainForest = Color(0xFF13261E)
    val MapRiverStroke = Color(0xFF15344A)
    val MapRoadGrid = Color(0xFF1E2933)

    val SurfaceApp = Color(0xFF05070B)
    val SurfaceElevated = Color(0xFF11151E)
    val SurfaceGlass = Color(0xE810141C)
    val SurfaceGlassDeep = Color(0xF20B0E14)
    val SurfaceCard = Color(0xFF151A24)
    val BorderCard = Color(0xFF283040)
    val BorderHairline = Color(0x33FFFFFF)

    val BrandCrimson = Color(0xFFEF4444)
    val BrandCrimsonDeep = Color(0xFFDC2626)
    val BrandCrimsonDark = Color(0xFF991B1B)
    val BrandCrimsonTint = Color(0x30EF4444)
    val BrandCrimsonGlow = Color(0x66EF4444)

    val RouteEmerald = Color(0xFF10B981)
    val RouteEmeraldBright = Color(0xFF34D399)
    val RouteEmeraldDark = Color(0xFF052E22)
    val RouteEmeraldCasing = Color(0xFF064E3B)

    val RouteOrange = Color(0xFFF97316)
    val RouteOrangeCasing = Color(0xFF7C2D12)
    val AmberWarn = Color(0xFFF59E0B)
    val AmberTint = Color(0x38F59E0B)

    val ZoneBlue = Color(0xFF38BDF8)
    val CheckpointViolet = Color(0xFF7C3AED)
    val CheckpointInfo = Color(0xFF38BDF8)

    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xFFD4D8E1)
    val TextMuted = Color(0xFF8B94A6)

    val TabularStyle = TextStyle(fontFeatureSettings = "tnum")

    fun colorForPaceZone(zone: PaceEffortZone): Color = when (zone) {
        PaceEffortZone.IDLE -> TextMuted
        PaceEffortZone.EASY -> ZoneBlue
        PaceEffortZone.TEMPO -> RouteEmerald
        PaceEffortZone.THRESHOLD -> RouteOrange
        PaceEffortZone.SPRINT -> BrandCrimson
    }
}

@Composable
internal fun RacePulseWordmark(modifier: Modifier = Modifier) {
    Text(
        text = buildAnnotatedString {
            withStyle(SpanStyle(color = WearTokens.TextPrimary, fontWeight = FontWeight.ExtraBold)) {
                append("RACEPULSE")
            }
            withStyle(SpanStyle(color = WearTokens.BrandCrimson, fontWeight = FontWeight.ExtraBold)) {
                append("PH")
            }
        },
        fontSize = 9.5.sp,
        letterSpacing = 1.1.sp,
        modifier = modifier,
    )
}

/**
 * Reusable compositor-safe spring tactile press wrapper with wrist haptic feedback.
 * Scales smoothly in graphicsLayer (zero layout reflow) on touch down/up.
 */
@Composable
internal fun SpringPressableBox(
    onClick: () -> Unit,
    shape: Shape,
    modifier: Modifier = Modifier,
    pressedScale: Float = 0.90f,
    contentAlignment: Alignment = Alignment.Center,
    content: @Composable () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    val isPressed by interactionSource.collectIsPressedAsState()
    val haptic = LocalHapticFeedback.current
    val scale by animateFloatAsState(
        targetValue = if (isPressed) pressedScale else 1f,
        animationSpec = spring(
            dampingRatio = 0.55f,
            stiffness = 580f,
        ),
        label = "springPressScale",
    )

    Box(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = {
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    onClick()
                },
            ),
        contentAlignment = contentAlignment,
    ) {
        content()
    }
}

/**
 * Shortest-angle spring-damped analog compass dial that smoothly crosses 359° -> 0° without spinning backward.
 */
@Composable
internal fun AnalogCompassDial(
    headingDeg: Double,
    cardinal: String,
    modifier: Modifier = Modifier,
) {
    var unwrappedHeading by remember { mutableDoubleStateOf(headingDeg) }
    LaunchedEffect(headingDeg) {
        unwrappedHeading = WearHudMetrics.advanceContinuousAngle(unwrappedHeading, headingDeg)
    }
    val smoothHeading by animateFloatAsState(
        targetValue = unwrappedHeading.toFloat(),
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioNoBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "compassNeedleAngle",
    )

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp),
        modifier = modifier,
    ) {
        Box(
            modifier = Modifier
                .size(29.dp)
                .clip(CircleShape)
                .background(
                    Brush.radialGradient(
                        colors = listOf(Color(0xF01C2230), WearTokens.SurfaceGlassDeep),
                    ),
                )
                .border(1.dp, WearTokens.BorderHairline, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Canvas(modifier = Modifier.fillMaxSize().padding(3.dp)) {
                val c = Offset(size.width / 2f, size.height / 2f)
                val r = size.minDimension / 2f
                drawCircle(color = WearTokens.BorderCard, radius = r, center = c, style = Stroke(width = 1.2f))
                rotate(degrees = -smoothHeading, pivot = c) {
                    val north = Path().apply {
                        moveTo(c.x, c.y - r + 1.5f)
                        lineTo(c.x - 3.2f, c.y + 1f)
                        lineTo(c.x + 3.2f, c.y + 1f)
                        close()
                    }
                    drawPath(north, color = WearTokens.BrandCrimson)
                    val south = Path().apply {
                        moveTo(c.x, c.y + r - 1.5f)
                        lineTo(c.x - 2.6f, c.y - 1f)
                        lineTo(c.x + 2.6f, c.y - 1f)
                        close()
                    }
                    drawPath(south, color = WearTokens.TextMuted)
                }
                drawCircle(color = Color.White, radius = 2.1f, center = c)
            }
        }
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(WearTokens.SurfaceGlassDeep)
                .border(1.dp, WearTokens.BorderCard, RoundedCornerShape(999.dp))
                .padding(horizontal = 5.dp, vertical = 1.dp),
        ) {
            Text(
                text = "%03d° %s".format(Locale.US, headingDeg.roundToInt(), cardinal),
                fontSize = 7.5.sp,
                fontWeight = FontWeight.Bold,
                color = WearTokens.TextPrimary,
                style = WearTokens.TabularStyle,
                maxLines = 1,
            )
        }
    }
}

@Composable
internal fun MapSquareAction(
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val bg by animateColorAsState(
        targetValue = if (active) WearTokens.RouteEmerald else WearTokens.SurfaceGlassDeep,
        label = "mapActionBg",
    )
    val borderColor by animateColorAsState(
        targetValue = if (active) WearTokens.RouteEmeraldBright else WearTokens.BorderHairline,
        label = "mapActionBorder",
    )
    SpringPressableBox(
        onClick = onClick,
        shape = RoundedCornerShape(9.dp),
        modifier = modifier
            .size(29.dp)
            .background(bg, RoundedCornerShape(9.dp))
            .border(1.dp, borderColor, RoundedCornerShape(9.dp)),
    ) {
        content()
    }
}
