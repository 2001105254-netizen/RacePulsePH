package com.racepulseph.app.wear.domain

import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.tan

enum class WearBasemapStyle(
    val key: String,
    val label: String,
    val isDark: Boolean,
    val maxZoom: Int,
) {
    DARK_OSM("dark-osm", "Dark Streets", true, 18),
    OSM("osm", "OSM Streets", false, 18),
    TOPO("topo", "Topo Trail", false, 16),
    SATELLITE("satellite", "Satellite", true, 17);

    fun next(): WearBasemapStyle {
        val values = entries
        return values[(ordinal + 1) % values.size]
    }
}

data class WorldPixel(val x: Double, val y: Double)

data class TileCoord(val z: Int, val x: Int, val y: Int) {
    fun cacheKey(style: WearBasemapStyle): String = "${style.key}_${z}_${x}_${y}"
}

data class ScaleBarSpec(val widthPx: Float, val label: String)

/**
 * Pure Web Mercator (EPSG:3857) slippy-tile math and dark-cartography pixel pipeline
 * ported 1:1 from src/lib/routes/mapProviders.ts so Wear OS renders the exact same
 * basemap cartography as the main RacePulsePH web and Android app.
 */
object WearMapMath {
    const val TILE_SIZE = 256
    private const val MIN_ZOOM = 2
    private const val MAX_ZOOM = 18
    private const val MAX_LAT = 85.05112878
    private const val EARTH_CIRCUMFERENCE_M = 40075016.686

    /**
     * Exact 1:1 Kotlin port of applyDarkCartographyRgba() in src/lib/routes/mapProviders.ts.
     */
    fun applyDarkCartographyArgb(argb: Int): Int {
        val a = (argb ushr 24) and 0xFF
        val r = 1.0 - ((argb ushr 16) and 0xFF) / 255.0
        val g = 1.0 - ((argb ushr 8) and 0xFF) / 255.0
        val b = 1.0 - (argb and 0xFF) / 255.0
        val lum = 0.299 * r + 0.587 * g + 0.114 * b
        val hr = (2.0 * lum - r).coerceIn(0.0, 1.0)
        val hg = (2.0 * lum - g).coerceIn(0.0, 1.0)
        val hb = (2.0 * lum - b).coerceIn(0.0, 1.0)
        val mix = 0.65
        val nr = ((lum * (1.0 - mix) + hr * mix) * 0.9 + 0.03).coerceIn(0.0, 1.0)
        val ng = ((lum * (1.0 - mix) + hg * mix) * 0.94 + 0.04).coerceIn(0.0, 1.0)
        val nb = ((lum * (1.0 - mix) + hb * mix) * 1.05 + 0.06).coerceIn(0.0, 1.0)
        val outR = (nr * 255.0).roundToInt().coerceIn(0, 255)
        val outG = (ng * 255.0).roundToInt().coerceIn(0, 255)
        val outB = (nb * 255.0).roundToInt().coerceIn(0, 255)
        return (a shl 24) or (outR shl 16) or (outG shl 8) or outB
    }

    fun applyDarkCartographyBuffer(pixels: IntArray) {
        for (i in pixels.indices) {
            pixels[i] = applyDarkCartographyArgb(pixels[i])
        }
    }

    fun clampZoom(zoom: Int, maxZoom: Int = MAX_ZOOM): Int =
        zoom.coerceIn(MIN_ZOOM, min(MAX_ZOOM, maxZoom))

    fun latLonToWorldPixel(lat: Double, lon: Double, zoom: Int): WorldPixel {
        val safeLat = if (lat.isFinite()) lat.coerceIn(-MAX_LAT, MAX_LAT) else 0.0
        val safeLon = if (lon.isFinite()) lon.coerceIn(-180.0, 180.0) else 0.0
        val z = clampZoom(zoom)
        val mapSize = TILE_SIZE.toDouble() * (1 shl z).toDouble()
        val x = ((safeLon + 180.0) / 360.0) * mapSize
        val latRad = Math.toRadians(safeLat)
        val mercN = ln(tan(PI / 4.0 + latRad / 2.0))
        val y = (0.5 - mercN / (2.0 * PI)) * mapSize
        return WorldPixel(
            x = x.coerceIn(0.0, mapSize - 1e-6),
            y = y.coerceIn(0.0, mapSize - 1e-6),
        )
    }

    fun worldPixelToTile(worldX: Double, worldY: Double, zoom: Int): TileCoord {
        val z = clampZoom(zoom)
        val maxIdx = (1 shl z) - 1
        val tx = floor(worldX / TILE_SIZE.toDouble()).toInt().coerceIn(0, maxIdx)
        val ty = floor(worldY / TILE_SIZE.toDouble()).toInt().coerceIn(0, maxIdx)
        return TileCoord(z = z, x = tx, y = ty)
    }

    fun resolveTileUrl(style: WearBasemapStyle, z: Int, x: Int, y: Int): String {
        val safeZ = clampZoom(z, style.maxZoom)
        val n = 1 shl safeZ
        val safeX = ((x % n) + n) % n
        val safeY = y.coerceIn(0, n - 1)
        val sub = when (abs(safeX + safeY) % 3) {
            0 -> "a"
            1 -> "b"
            else -> "c"
        }
        return when (style) {
            WearBasemapStyle.DARK_OSM,
            WearBasemapStyle.OSM -> "https://tile.openstreetmap.org/$safeZ/$safeX/$safeY.png"
            WearBasemapStyle.TOPO -> "https://$sub.tile.opentopomap.org/$safeZ/$safeX/$safeY.png"
            WearBasemapStyle.SATELLITE ->
                "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/$safeZ/$safeY/$safeX"
        }
    }

    fun computeScaleBar(lat: Double, zoom: Int, targetWidthPx: Float = 84f): ScaleBarSpec {
        val safeLat = if (lat.isFinite()) lat.coerceIn(-MAX_LAT, MAX_LAT) else 0.0
        val z = clampZoom(zoom)
        val metersPerPixel =
            (EARTH_CIRCUMFERENCE_M * cos(Math.toRadians(safeLat))) /
                (TILE_SIZE.toDouble() * (1 shl z).toDouble())
        val safeMpp = max(0.01, metersPerPixel)
        val rawMeters = targetWidthPx * safeMpp
        val steps = doubleArrayOf(50.0, 100.0, 200.0, 500.0, 1000.0, 2000.0, 5000.0, 10000.0)
        var best = steps[0]
        var bestDelta = Double.MAX_VALUE
        for (step in steps) {
            val delta = abs(step - rawMeters)
            if (delta < bestDelta) {
                bestDelta = delta
                best = step
            }
        }
        val widthPx = (best / safeMpp).toFloat().coerceIn(32f, 130f)
        val label = if (best >= 1000.0) {
            String.format(Locale.US, "%d km", (best / 1000.0).roundToInt())
        } else {
            String.format(Locale.US, "%d m", best.roundToInt())
        }
        return ScaleBarSpec(widthPx = widthPx, label = label)
    }
}
