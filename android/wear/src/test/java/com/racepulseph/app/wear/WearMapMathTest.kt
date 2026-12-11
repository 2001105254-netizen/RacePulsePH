package com.racepulseph.app.wear

import com.racepulseph.app.wear.domain.WearBasemapStyle
import com.racepulseph.app.wear.domain.WearMapMath
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WearMapMathTest {

    @Test
    fun darkCartographyMatchesMainAppFormulaPixelForPixel() {
        // Pure white (255,255,255) -> r=g=b=0, lum=0 -> nr=0.03(8), ng=0.04(10), nb=0.06(15)
        val whiteArgb = (0xFF shl 24) or (255 shl 16) or (255 shl 8) or 255
        val darkWhite = WearMapMath.applyDarkCartographyArgb(whiteArgb)
        assertEquals(255, (darkWhite ushr 24) and 0xFF)
        assertEquals(8, (darkWhite ushr 16) and 0xFF)
        assertEquals(10, (darkWhite ushr 8) and 0xFF)
        assertEquals(15, darkWhite and 0xFF)

        // Typical OSM forest green (173, 209, 158) -> exact parity with src/lib/routes/mapProviders.ts
        val osmGreen = (0xFF shl 24) or (173 shl 16) or (209 shl 8) or 158
        val darkGreen = WearMapMath.applyDarkCartographyArgb(osmGreen)
        // Compute expected via exact JS formula from mapProviders.ts:
        // r=1-173/255=0.3215686, g=1-209/255=0.1803922, b=1-158/255=0.3803922
        // lum=0.299*r+0.587*g+0.114*b=0.2454039
        // hr=0.1692392, hg=0.3104157, hb=0.1104157
        // mix=0.65 -> nr=0.1959*(0.9)+0.03=0.2063 (53), ng=0.2877*(0.94)+0.04=0.3104 (79), nb=0.1577*(1.05)+0.06=0.2255 (58)
        assertEquals(53, (darkGreen ushr 16) and 0xFF)
        assertEquals(79, (darkGreen ushr 8) and 0xFF)
        assertEquals(58, darkGreen and 0xFF)
    }

    @Test
    fun webMercatorProjectsSumilaoTrailToExpectedZoom14Tile() {
        // Sumilao Trail 10K center (8.293, 124.955) at zoom 14
        val world = WearMapMath.latLonToWorldPixel(8.293, 124.955, 14)
        val tile = WearMapMath.worldPixelToTile(world.x, world.y, 14)
        // At z=14 (n=16384): x = floor((124.955+180)/360 * 16384) = 13878
        // y = floor((1 - ln(tan(rad)+sec(rad))/pi)/2 * 16384) = 7813
        assertEquals(13878, tile.x)
        assertEquals(7813, tile.y)
        assertEquals(14, tile.z)
    }

    @Test
    fun handlesEdgeCoordinatesAndNonFiniteInputsSafely() {
        val clamped = WearMapMath.latLonToWorldPixel(Double.NaN, Double.POSITIVE_INFINITY, 99)
        assertTrue(clamped.x.isFinite())
        assertTrue(clamped.y.isFinite())

        val pole = WearMapMath.latLonToWorldPixel(89.9, -180.0, 14)
        val tile = WearMapMath.worldPixelToTile(pole.x, pole.y, 14)
        assertTrue(tile.x in 0 until (1 shl 14))
        assertTrue(tile.y in 0 until (1 shl 14))
    }

    @Test
    fun resolvesBasemapTileUrlsMatchingMainAppProviders() {
        assertEquals(
            "https://tile.openstreetmap.org/14/13878/7813.png",
            WearMapMath.resolveTileUrl(WearBasemapStyle.DARK_OSM, 14, 13878, 7813),
        )
        assertEquals(
            "https://tile.openstreetmap.org/14/13878/7813.png",
            WearMapMath.resolveTileUrl(WearBasemapStyle.OSM, 14, 13878, 7813),
        )
        assertTrue(
            WearMapMath.resolveTileUrl(WearBasemapStyle.TOPO, 14, 13878, 7813)
                .endsWith(".tile.opentopomap.org/14/13878/7813.png"),
        )
        assertEquals(
            "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/14/7813/13878",
            WearMapMath.resolveTileUrl(WearBasemapStyle.SATELLITE, 14, 13878, 7813),
        )
    }

    @Test
    fun computesReadableScaleBarForPhilippinesLatitude() {
        val bar = WearMapMath.computeScaleBar(lat = 8.293, zoom = 14, targetWidthPx = 80f)
        assertTrue(bar.widthPx in 30f..120f)
        assertTrue(bar.label.endsWith("m") || bar.label.endsWith("km"))
    }
}
