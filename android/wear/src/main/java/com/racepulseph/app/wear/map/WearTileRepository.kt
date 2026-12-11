package com.racepulseph.app.wear.map

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import com.racepulseph.app.wear.domain.TileCoord
import com.racepulseph.app.wear.domain.WearBasemapStyle
import com.racepulseph.app.wear.domain.WearMapMath
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/**
 * Bounded memory + disk LRU slippy-tile cache for Wear OS.
 * Fetches real OpenStreetMap / Topo / Satellite raster tiles over HTTPS with strict
 * timeouts and deduplication, applies RacePulsePH dark cartography before persisting,
 * and serves cached trail corridor tiles completely offline during races.
 */
object WearTileRepository {
    private const val MEMORY_TILE_CAP = 36
    private const val DISK_CAP_BYTES = 12L * 1024L * 1024L // 12 MB strict watch disk budget
    private const val CONNECT_TIMEOUT_MS = 4000
    private const val READ_TIMEOUT_MS = 5000
    private const val USER_AGENT = "RacePulsePH-Wear/1.0 (+https://racepulseph.com)"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val fetchGate = Semaphore(permits = 4)
    private val inFlight = ConcurrentHashMap<String, CompletableDeferred<Bitmap?>>()
    private val memoryCache = object : LruCache<String, Bitmap>(MEMORY_TILE_CAP) {}

    @Volatile
    private var diskCacheRoot: File? = null

    fun init(context: Context) {
        if (diskCacheRoot == null) {
            val dir = File(context.applicationContext.cacheDir, "rp_wear_tiles")
            if (!dir.exists()) {
                dir.mkdirs()
            }
            diskCacheRoot = dir
        }
    }

    fun getCached(style: WearBasemapStyle, coord: TileCoord): Bitmap? {
        return memoryCache.get(coord.cacheKey(style))
    }

    fun prefetch(
        context: Context,
        style: WearBasemapStyle,
        coord: TileCoord,
        onLoaded: () -> Unit,
    ) {
        init(context)
        val key = coord.cacheKey(style)
        if (memoryCache.get(key) != null) return
        val deferred = CompletableDeferred<Bitmap?>()
        val existing = inFlight.putIfAbsent(key, deferred)
        if (existing != null) return

        scope.launch {
            var loaded: Bitmap? = null
            try {
                loaded = loadFromDisk(style, coord) ?: fetchgateDownloadAndCache(style, coord)
                if (loaded != null) {
                    memoryCache.put(key, loaded)
                    onLoaded()
                }
            } catch (_: Throwable) {
                // Tile network/decode failure gracefully falls back to offline topo backdrop
            } finally {
                deferred.complete(loaded)
                inFlight.remove(key)
            }
        }
    }

    private fun tileFile(style: WearBasemapStyle, coord: TileCoord): File? {
        val root = diskCacheRoot ?: return null
        val styleDir = File(root, style.key)
        if (!styleDir.exists()) styleDir.mkdirs()
        return File(styleDir, "${coord.z}_${coord.x}_${coord.y}.png")
    }

    private fun loadFromDisk(style: WearBasemapStyle, coord: TileCoord): Bitmap? {
        val file = tileFile(style, coord) ?: return null
        if (!file.isFile || file.length() <= 0L) return null
        val bmp = BitmapFactory.decodeFile(file.absolutePath) ?: return null
        file.setLastModified(System.currentTimeMillis())
        return bmp
    }

    private suspend fun fetchgateDownloadAndCache(style: WearBasemapStyle, coord: TileCoord): Bitmap? {
        return fetchGate.withPermit {
            val urlStr = WearMapMath.resolveTileUrl(style, coord.z, coord.x, coord.y)
            val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                requestMethod = "GET"
                setRequestProperty("User-Agent", USER_AGENT)
                setRequestProperty("Accept", "image/png,image/*;q=0.9")
            }
            try {
                if (conn.responseCode !in 200..299) return@withPermit null
                val rawBytes = conn.inputStream.use { it.readBytes() }
                if (rawBytes.isEmpty()) return@withPermit null
                val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
                    ?: return@withPermit null

                val finalBitmap = if (style == WearBasemapStyle.DARK_OSM) {
                    val mutable = decoded.copy(Bitmap.Config.ARGB_8888, true)
                    if (mutable != decoded) decoded.recycle()
                    val pixels = IntArray(mutable.width * mutable.height)
                    mutable.getPixels(pixels, 0, mutable.width, 0, 0, mutable.width, mutable.height)
                    WearMapMath.applyDarkCartographyBuffer(pixels)
                    mutable.setPixels(pixels, 0, mutable.width, 0, 0, mutable.width, mutable.height)
                    mutable
                } else {
                    decoded
                }

                persistToDisk(style, coord, finalBitmap)
                finalBitmap
            } finally {
                conn.disconnect()
            }
        }
    }

    private fun persistToDisk(style: WearBasemapStyle, coord: TileCoord, bitmap: Bitmap) {
        val file = tileFile(style, coord) ?: return
        val tmp = File(file.parentFile, "${file.name}.tmp")
        try {
            FileOutputStream(tmp).use { out ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 92, out)
            }
            if (!tmp.renameTo(file)) {
                tmp.delete()
            }
            pruneDiskCacheIfNeeded()
        } catch (_: Throwable) {
            tmp.delete()
        }
    }

    private fun pruneDiskCacheIfNeeded() {
        val root = diskCacheRoot ?: return
        val allFiles = root.walkTopDown().filter { it.isFile && it.name.endsWith(".png") }.toList()
        var total = allFiles.sumOf { it.length() }
        if (total <= DISK_CAP_BYTES) return
        val oldestFirst = allFiles.sortedBy { it.lastModified() }
        for (f in oldestFirst) {
            if (total <= (DISK_CAP_BYTES * 8L) / 10L) break
            val len = f.length()
            if (f.delete()) {
                total -= len
            }
        }
    }
}
