package com.racepulseph.app.wear

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.mutableStateOf
import androidx.core.content.ContextCompat
import com.racepulseph.app.wear.service.WearRunTrackingService
import com.racepulseph.app.wear.sync.WearDataLayerRepository
import com.racepulseph.app.wear.ui.WearRunnerApp

class MainActivity : ComponentActivity() {

    private val hasLocationPermission = mutableStateOf(false)

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val fine = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true || hasFineLocation()
        hasLocationPermission.value = fine
        if (fine) {
            dispatchServiceAction(WearRunTrackingService.ACTION_START_CALIBRATION)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WearDataLayerRepository.init(this)
        hasLocationPermission.value = hasFineLocation()
        if (hasLocationPermission.value) {
            dispatchServiceAction(WearRunTrackingService.ACTION_START_CALIBRATION)
        }

        setContent {
            WearRunnerApp(
                hasLocationPermission = hasLocationPermission.value,
                onRequestPermission = { requestTrackingPermissions() },
                onRecalibrate = { dispatchServiceAction(WearRunTrackingService.ACTION_RECALIBRATE) },
                onStartRun = { dispatchServiceAction(WearRunTrackingService.ACTION_START_RUN) },
                onPauseRun = { dispatchServiceAction(WearRunTrackingService.ACTION_PAUSE_RUN) },
                onResumeRun = { dispatchServiceAction(WearRunTrackingService.ACTION_RESUME_RUN) },
                onFinishRun = { dispatchServiceAction(WearRunTrackingService.ACTION_FINISH_RUN) },
                onDismissSummary = { dispatchServiceAction(WearRunTrackingService.ACTION_DISMISS_SUMMARY) },
                onToggleRouteSnap = { dispatchServiceAction(WearRunTrackingService.ACTION_TOGGLE_ROUTE_SNAP) },
            )
        }
    }

    private fun hasFineLocation(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    private fun requestTrackingPermissions() {
        val perms = ArrayList<String>().apply {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            add(Manifest.permission.ACCESS_COARSE_LOCATION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        permissionLauncher.launch(perms.toTypedArray())
    }

    private fun dispatchServiceAction(action: String) {
        val intent = Intent(this, WearRunTrackingService::class.java).setAction(action)
        if (action == WearRunTrackingService.ACTION_STOP_RUN ||
            action == WearRunTrackingService.ACTION_FINISH_RUN ||
            action == WearRunTrackingService.ACTION_DISMISS_SUMMARY
        ) {
            startService(intent)
        } else {
            ContextCompat.startForegroundService(this, intent)
        }
    }
}
