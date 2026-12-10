package site.ttak.movierecap

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject

/**
 * Exposes the multi-worker on-device Media3 Transformer engine AND background Foreground Service
 * keep-alive to the WebView as `window.AndroidOnDeviceRender`.
 */
class OnDeviceRenderBridge(
    private val context: Context,
    private val webView: WebView,
    private val engine: OnDeviceVideoEngine,
    private val baseOriginProvider: () -> String,
    private val openStudioCallback: (String) -> Unit
) {

    private val mainHandler = Handler(Looper.getMainLooper())

    companion object {
        const val JS_BRIDGE_NAME = "AndroidOnDeviceRender"
    }

    @JavascriptInterface
    fun isAvailable(): Boolean = true

    @JavascriptInterface
    fun getEngineInfo(): String {
        val cores = engine.getDeviceCpuCores()
        val recommended = engine.resolveEffectiveWorkerCount(0)
        return JSONObject().apply {
            put("available", true)
            put("engine", "android-media3-transformer-multiworker")
            put("hardwareAccelerated", true)
            put("cpuCores", cores)
            put("recommendedWorkers", recommended)
            put("backgroundServiceSupported", true)
            put("version", "1.4.1")
        }.toString()
    }

    @JavascriptInterface
    fun openPhoneCpuStudio(initialTab: String?) {
        val tab = if (initialTab.equals("render", ignoreCase = true)) "render" else "merge"
        mainHandler.post { openStudioCallback(tab) }
    }

    /**
     * Keeps the APK process, CPU WakeLock, and Wi-Fi Lock alive in the background while
     * web-driven recap generation, TTS, or server polling is running.
     */
    @JavascriptInterface
    fun setBackgroundKeepAlive(
        active: Boolean,
        title: String?,
        detail: String?,
        progress: Int
    ) {
        if (active) {
            RenderForegroundService.startOrUpdate(
                context = context,
                title = title?.takeIf { it.isNotBlank() } ?: "TTAK Movie Recap Running",
                detail = detail?.takeIf { it.isNotBlank() } ?: "Background တွင် ဆက်လက်လုပ်ဆောင်နေပါသည်...",
                progress = progress.coerceIn(0, 100)
            )
        } else if (!engine.isJobRunning()) {
            RenderForegroundService.stop(context)
        }
    }

    @JavascriptInterface
    fun cancelJob() {
        engine.cancelActiveJob()
    }

    @JavascriptInterface
    fun renderVideoAsync(jobId: String, payloadJson: String) {
        if (jobId.isBlank()) return
        try {
            val obj = JSONObject(payloadJson)
            val rawVideoUrl = obj.optString("videoUrl", "").trim()
            val absoluteVideoUrl = resolveRelativeUrl(rawVideoUrl)
            val thumbnailDataUrl = obj.optString("thumbnailDataUrl", "").trim().ifBlank { null }
            val introDurationSec = obj.optDouble("introDurationSec", 2.0)

            val options = OnDeviceVideoEngine.RenderOptions(
                aspectRatio = obj.optString("aspectRatio", "original"),
                fitMode = obj.optString("fitMode", "pad"),
                outputHD = obj.optBoolean("outputHD", false),
                mirrorFlip = obj.optBoolean("mirrorFlip", false),
                zoom = obj.optDouble("zoom", 1.0).toFloat(),
                workerCount = obj.optInt("workerCount", 0),
                outputBaseName = obj.optString("outputBaseName", "ttak_phone_render")
            )

            engine.renderVideoWithOptionalThumbnail(
                videoSource = absoluteVideoUrl,
                thumbnailUriOrDataUrl = thumbnailDataUrl,
                introDurationSec = introDurationSec,
                options = options,
                callback = createJsCallback(jobId)
            )
        } catch (e: Exception) {
            emitJsEvent(
                JSONObject().apply {
                    put("jobId", jobId)
                    put("type", "error")
                    put("error", e.localizedMessage ?: "Invalid render payload")
                }
            )
        }
    }

    @JavascriptInterface
    fun mergePartsAsync(jobId: String, payloadJson: String) {
        if (jobId.isBlank()) return
        try {
            val obj = JSONObject(payloadJson)
            val urlsArray = obj.optJSONArray("videoUrls") ?: JSONArray()
            val uris = mutableListOf<Uri>()
            for (i in 0 until urlsArray.length()) {
                val raw = urlsArray.optString(i, "").trim()
                if (raw.isNotEmpty()) {
                    uris.add(Uri.parse(resolveRelativeUrl(raw)))
                }
            }
            val options = OnDeviceVideoEngine.RenderOptions(
                aspectRatio = obj.optString("aspectRatio", "original"),
                fitMode = obj.optString("fitMode", "pad"),
                outputHD = obj.optBoolean("outputHD", false),
                mirrorFlip = obj.optBoolean("mirrorFlip", false),
                zoom = obj.optDouble("zoom", 1.0).toFloat(),
                workerCount = obj.optInt("workerCount", 0),
                outputBaseName = obj.optString("outputBaseName", "ttak_merged_parts")
            )

            engine.mergeParts(
                partUris = uris,
                options = options,
                callback = createJsCallback(jobId)
            )
        } catch (e: Exception) {
            emitJsEvent(
                JSONObject().apply {
                    put("jobId", jobId)
                    put("type", "error")
                    put("error", e.localizedMessage ?: "Invalid merge payload")
                }
            )
        }
    }

    private fun createJsCallback(jobId: String): OnDeviceVideoEngine.Callback {
        return object : OnDeviceVideoEngine.Callback {
            override fun onProgress(percent: Int, statusMessage: String) {
                emitJsEvent(
                    JSONObject().apply {
                        put("jobId", jobId)
                        put("type", "progress")
                        put("progress", percent)
                        put("message", statusMessage)
                    }
                )
            }

            override fun onComplete(result: OnDeviceVideoEngine.RenderSuccess) {
                emitJsEvent(
                    JSONObject().apply {
                        put("jobId", jobId)
                        put("type", "complete")
                        put("outputVideoUrl", result.localWebPath)
                        put("savedFileName", result.savedDisplayName)
                        put("width", result.width)
                        put("height", result.height)
                        put("durationSec", result.durationSec)
                        put("workersUsed", result.workersUsed)
                    }
                )
            }

            override fun onError(errorMessage: String) {
                emitJsEvent(
                    JSONObject().apply {
                        put("jobId", jobId)
                        put("type", "error")
                        put("error", errorMessage)
                    }
                )
            }
        }
    }

    private fun resolveRelativeUrl(raw: String): String {
        if (raw.startsWith("http://") ||
            raw.startsWith("https://") ||
            raw.startsWith("content://") ||
            raw.startsWith("file://")
        ) {
            return raw
        }
        val base = baseOriginProvider().trimEnd('/')
        val path = if (raw.startsWith("/")) raw else "/$raw"
        return "$base$path"
    }

    private fun emitJsEvent(payload: JSONObject) {
        val serialized = JSONObject.quote(payload.toString())
        mainHandler.post {
            webView.evaluateJavascript(
                """
                (function() {
                  try {
                    if (typeof window.__onAndroidOnDeviceRenderEvent === 'function') {
                      window.__onAndroidOnDeviceRenderEvent(JSON.parse($serialized));
                    }
                  } catch (e) {}
                })();
                """.trimIndent(),
                null
            )
        }
    }
}
