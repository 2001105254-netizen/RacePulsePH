package com.racepulseph.app.wear.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Scaffold
import androidx.wear.compose.material.TimeText
import com.racepulseph.app.wear.domain.WearBasemapStyle
import com.racepulseph.app.wear.domain.WearHudMetrics
import com.racepulseph.app.wear.domain.WearRunFlow
import com.racepulseph.app.wear.service.WearRunPhase
import com.racepulseph.app.wear.service.WearRunTrackingService
import com.racepulseph.app.wear.sync.WearDataLayerRepository

private enum class WearAppRoute {
    PERMISSION,
    PRE_RUN,
    ACTIVE_RUN,
    SUMMARY,
}

/**
 * Slim root coordinator implementing a flagship Strava-style 3-stage RacePulsePH Wear OS experience:
 * 1. Animated stage choreography (< 260ms compositor scale+fade transitions)
 * 2. Active 3-Page HorizontalPager with draw-phase 3D watch-bezel depth parallax (zero recomposition)
 * 3. Curved watch-rim page indicator hugging the circular glass bezel
 */
@Composable
fun WearRunnerApp(
    hasLocationPermission: Boolean,
    onRequestPermission: () -> Unit,
    onRecalibrate: () -> Unit,
    onStartRun: () -> Unit,
    onPauseRun: () -> Unit,
    onResumeRun: () -> Unit,
    onFinishRun: () -> Unit,
    onDismissSummary: () -> Unit,
    onToggleRouteSnap: () -> Unit,
) {
    val uiState by WearRunTrackingService.uiState.collectAsState()
    val course by WearDataLayerRepository.course.collectAsState()
    val pendingCp by WearDataLayerRepository.pendingCheckpointCount.collectAsState()
    var basemapStyle by remember { mutableStateOf(WearBasemapStyle.DARK_OSM) }

    val activeRoute = when {
        !hasLocationPermission -> WearAppRoute.PERMISSION
        uiState.phase == WearRunPhase.CALIBRATING -> WearAppRoute.PRE_RUN
        uiState.phase == WearRunPhase.SUMMARY -> WearAppRoute.SUMMARY
        else -> WearAppRoute.ACTIVE_RUN
    }

    MaterialTheme {
        Scaffold(
            timeText = { TimeText() },
            modifier = Modifier.fillMaxSize().background(WearTokens.SurfaceApp),
        ) {
            AnimatedContent(
                targetState = activeRoute,
                transitionSpec = {
                    (scaleIn(initialScale = 0.93f, animationSpec = tween(240, easing = FastOutSlowInEasing)) +
                        fadeIn(tween(220))) togetherWith
                        (scaleOut(targetScale = 1.04f, animationSpec = tween(180, easing = FastOutSlowInEasing)) +
                            fadeOut(tween(180)))
                },
                label = "wearStageTransition",
                modifier = Modifier.fillMaxSize(),
            ) { route ->
                when (route) {
                    WearAppRoute.PERMISSION -> WearPermissionScreen(onRequestPermission = onRequestPermission)
                    WearAppRoute.PRE_RUN -> WearPreRunStartScreen(
                        state = uiState,
                        course = course,
                        basemapStyle = basemapStyle,
                        onRecalibrate = onRecalibrate,
                        onStartRun = onStartRun,
                        onToggleRouteSnap = onToggleRouteSnap,
                    )
                    WearAppRoute.SUMMARY -> {
                        val summary = uiState.summary ?: WearRunFlow.buildSummary(
                            courseName = course?.raceName,
                            distanceLabel = course?.distanceLabel,
                            distanceM = uiState.distanceM,
                            elapsedMs = uiState.elapsedMs,
                            passedCheckpointCount = uiState.passedCheckpointIds.size,
                            totalCheckpointCount = course?.checkpoints?.size ?: 0,
                            pendingSyncCount = pendingCp,
                        )
                        WearRunSummaryScreen(summary = summary, onDone = onDismissSummary)
                    }
                    WearAppRoute.ACTIVE_RUN -> {
                        // Strava-style default center page (Page 0: Controls | Page 1: Live Map | Page 2: Bezel Telemetry)
                        val pagerState = rememberPagerState(initialPage = 1, pageCount = { 3 })
                        Box(modifier = Modifier.fillMaxSize()) {
                            HorizontalPager(
                                state = pagerState,
                                modifier = Modifier.fillMaxSize(),
                            ) { page ->
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .graphicsLayer {
                                            val pageOffset = (pagerState.currentPage - page) + pagerState.currentPageOffsetFraction
                                            val transform = WearHudMetrics.computePagerDepthTransform(pageOffset)
                                            scaleX = transform.scale
                                            scaleY = transform.scale
                                            alpha = transform.alpha
                                            rotationY = transform.rotationYDeg
                                            cameraDistance = 12f * density
                                        },
                                ) {
                                    when (page) {
                                        0 -> WearRunControlsScreen(
                                            state = uiState,
                                            basemapStyle = basemapStyle,
                                            pendingCount = pendingCp,
                                            onPause = onPauseRun,
                                            onResume = onResumeRun,
                                            onFinish = onFinishRun,
                                            onToggleRouteSnap = onToggleRouteSnap,
                                            onCycleBasemap = { basemapStyle = basemapStyle.next() },
                                            onRecalibrate = onRecalibrate,
                                        )
                                        1 -> WearLiveMapScreen(
                                            state = uiState,
                                            course = course,
                                            basemapStyle = basemapStyle,
                                            onCycleBasemap = { basemapStyle = basemapStyle.next() },
                                            onToggleRouteSnap = onToggleRouteSnap,
                                        )
                                        else -> WearMetricsAndCheckpointsScreen(
                                            state = uiState,
                                            course = course,
                                            pendingCount = pendingCp,
                                        )
                                    }
                                }
                            }
                            CurvedBezelPagerIndicator(
                                pagePosition = pagerState.currentPage + pagerState.currentPageOffsetFraction,
                                pageCount = 3,
                            )
                        }
                    }
                }
            }
        }
    }
}
