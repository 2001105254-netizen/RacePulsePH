package com.racepulseph.app;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.SystemClock;
import android.view.Display;
import android.view.Surface;
import android.view.WindowManager;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

/**
 * Tilt-compensated native Android compass streaming fused azimuth degrees and
 * magnetometer calibration accuracy using TYPE_ROTATION_VECTOR (with accelerometer
 * + magnetometer fallback on devices without a hardware gyroscope).
 */
public class CompassSensorManager implements SensorEventListener {

    public interface HeadingListener {
        void onHeading(double headingDeg, @NonNull String accuracyLevel, long timestampMs);
    }

    private static final long MIN_EMIT_INTERVAL_MS = 20L; // ~50 Hz cap
    private static final float MIN_DELTA_DEG = 0.2f;

    private final Context appContext;
    @Nullable
    private final SensorManager sensorManager;
    @Nullable
    private final Sensor rotationVectorSensor;
    @Nullable
    private final Sensor accelerometerSensor;
    @Nullable
    private final Sensor magneticSensor;

    private final float[] rotationMatrix = new float[9];
    private final float[] remappedMatrix = new float[9];
    private final float[] orientationAngles = new float[3];
    private final float[] gravityValues = new float[3];
    private final float[] geomagneticValues = new float[3];
    private boolean hasGravity = false;
    private boolean hasGeomagnetic = false;

    private boolean active = false;
    private String currentAccuracy = "medium";
    private long lastEmitElapsedMs = 0L;
    private float lastEmittedHeading = Float.NaN;
    @Nullable
    private HeadingListener listener;

    public CompassSensorManager(@NonNull Context context) {
        this.appContext = context.getApplicationContext();
        this.sensorManager = (SensorManager) appContext.getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            this.rotationVectorSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
            this.accelerometerSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            this.magneticSensor = sensorManager.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD);
        } else {
            this.rotationVectorSensor = null;
            this.accelerometerSensor = null;
            this.magneticSensor = null;
        }
    }

    public boolean isSupported() {
        return sensorManager != null
            && (rotationVectorSensor != null || (accelerometerSensor != null && magneticSensor != null));
    }

    public boolean start(@NonNull HeadingListener headingListener) {
        if (!isSupported() || sensorManager == null) {
            return false;
        }
        stop();
        this.listener = headingListener;
        this.lastEmitElapsedMs = 0L;
        this.lastEmittedHeading = Float.NaN;
        this.hasGravity = false;
        this.hasGeomagnetic = false;

        if (rotationVectorSensor != null) {
            sensorManager.registerListener(this, rotationVectorSensor, SensorManager.SENSOR_DELAY_GAME);
            // Also register magnetometer solely to receive live calibration accuracy callbacks.
            if (magneticSensor != null) {
                sensorManager.registerListener(this, magneticSensor, SensorManager.SENSOR_DELAY_NORMAL);
            }
            active = true;
            return true;
        }

        if (accelerometerSensor != null && magneticSensor != null) {
            sensorManager.registerListener(this, accelerometerSensor, SensorManager.SENSOR_DELAY_GAME);
            sensorManager.registerListener(this, magneticSensor, SensorManager.SENSOR_DELAY_GAME);
            active = true;
            return true;
        }
        return false;
    }

    public void stop() {
        if (active && sensorManager != null) {
            sensorManager.unregisterListener(this);
        }
        active = false;
        listener = null;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (!active || listener == null || event == null || event.sensor == null) {
            return;
        }

        int type = event.sensor.getType();
        if (type == Sensor.TYPE_ROTATION_VECTOR) {
            SensorManager.getRotationMatrixFromVector(rotationMatrix, event.values);
            emitFromRotationMatrix(rotationMatrix);
            return;
        }

        if (rotationVectorSensor == null) {
            if (type == Sensor.TYPE_ACCELEROMETER) {
                System.arraycopy(event.values, 0, gravityValues, 0, Math.min(3, event.values.length));
                hasGravity = true;
            } else if (type == Sensor.TYPE_MAGNETIC_FIELD) {
                System.arraycopy(event.values, 0, geomagneticValues, 0, Math.min(3, event.values.length));
                hasGeomagnetic = true;
            }
            if (hasGravity && hasGeomagnetic) {
                if (SensorManager.getRotationMatrix(rotationMatrix, null, gravityValues, geomagneticValues)) {
                    emitFromRotationMatrix(rotationMatrix);
                }
            }
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        if (sensor == null) return;
        if (sensor.getType() == Sensor.TYPE_MAGNETIC_FIELD || sensor.getType() == Sensor.TYPE_ROTATION_VECTOR) {
            currentAccuracy = mapAccuracy(accuracy);
        }
    }

    private void emitFromRotationMatrix(float[] matrix) {
        long nowElapsed = SystemClock.elapsedRealtime();
        if (nowElapsed - lastEmitElapsedMs < MIN_EMIT_INTERVAL_MS) {
            return;
        }

        int rotation = getDisplayRotation();
        int axisX = SensorManager.AXIS_X;
        int axisY = SensorManager.AXIS_Y;
        switch (rotation) {
            case Surface.ROTATION_90:
                axisX = SensorManager.AXIS_Y;
                axisY = SensorManager.AXIS_MINUS_X;
                break;
            case Surface.ROTATION_180:
                axisX = SensorManager.AXIS_MINUS_X;
                axisY = SensorManager.AXIS_MINUS_Y;
                break;
            case Surface.ROTATION_270:
                axisX = SensorManager.AXIS_MINUS_Y;
                axisY = SensorManager.AXIS_X;
                break;
            default:
                break;
        }

        float[] activeMatrix = matrix;
        if (rotation != Surface.ROTATION_0
            && SensorManager.remapCoordinateSystem(matrix, axisX, axisY, remappedMatrix)) {
            activeMatrix = remappedMatrix;
        }

        float wFlat = Math.max(0f, activeMatrix[8]);
        float wUpright = Math.max(0f, activeMatrix[7]);
        float hE = wFlat * activeMatrix[1] + wUpright * (-activeMatrix[2]);
        float hN = wFlat * activeMatrix[4] + wUpright * (-activeMatrix[5]);
        float azimuthDeg;
        if (hE * hE + hN * hN >= 1e-8f) {
            azimuthDeg = (float) Math.toDegrees(Math.atan2(hE, hN));
        } else {
            SensorManager.getOrientation(activeMatrix, orientationAngles);
            azimuthDeg = (float) Math.toDegrees(orientationAngles[0]);
        }
        azimuthDeg = (azimuthDeg + 360f) % 360f;
        if (!Float.isFinite(azimuthDeg)) {
            return;
        }

        if (!Float.isNaN(lastEmittedHeading)) {
            float diff = Math.abs(azimuthDeg - lastEmittedHeading);
            if (diff > 180f) diff = 360f - diff;
            if (diff < MIN_DELTA_DEG && nowElapsed - lastEmitElapsedMs < 400L) {
                return;
            }
        }

        lastEmitElapsedMs = nowElapsed;
        lastEmittedHeading = azimuthDeg;
        HeadingListener target = listener;
        if (target != null) {
            target.onHeading(Math.round(azimuthDeg * 100.0) / 100.0, currentAccuracy, System.currentTimeMillis());
        }
    }

    @SuppressWarnings("deprecation")
    private int getDisplayRotation() {
        try {
            WindowManager wm = (WindowManager) appContext.getSystemService(Context.WINDOW_SERVICE);
            if (wm == null) return Surface.ROTATION_0;
            Display display = wm.getDefaultDisplay();
            return display != null ? display.getRotation() : Surface.ROTATION_0;
        } catch (RuntimeException ignored) {
            return Surface.ROTATION_0;
        }
    }

    private static String mapAccuracy(int sensorStatus) {
        switch (sensorStatus) {
            case SensorManager.SENSOR_STATUS_ACCURACY_HIGH:
                return "high";
            case SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM:
                return "medium";
            case SensorManager.SENSOR_STATUS_ACCURACY_LOW:
                return "low";
            case SensorManager.SENSOR_STATUS_UNRELIABLE:
            case SensorManager.SENSOR_STATUS_NO_CONTACT:
                return "unreliable";
            default:
                return "medium";
        }
    }
}
