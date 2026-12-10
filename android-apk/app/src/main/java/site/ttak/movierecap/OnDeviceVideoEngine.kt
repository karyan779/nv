package site.ttak.movierecap

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.WebResourceResponse
import androidx.annotation.OptIn
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.effect.ScaleAndRotateTransformation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Multi-Worker Hardware-Accelerated On-Device Video Engine powered by Jetpack Media3 Transformer
 * and Android MediaMuxer. Runs parallel Phone CPU Workers across multiple HandlerThreads with
 * Foreground Service + WakeLock protection so rendering and part merging run fast and never stop
 * when the app is backgrounded or the screen turns off.
 */
@OptIn(UnstableApi::class)
class OnDeviceVideoEngine(private val context: Context) {

    data class RenderOptions(
        val aspectRatio: String = "original", // original | 9:16 | 16:9 | 4:5 | 1:1
        val fitMode: String = "pad",          // pad | crop
        val outputHD: Boolean = false,        // false = 720p, true = 1080p
        val mirrorFlip: Boolean = false,
        val zoom: Float = 1.0f,
        val workerCount: Int = 0,             // 0 = Auto based on phone CPU cores (2..4)
        val outputBaseName: String = "ttak_phone_render"
    )

    data class RenderSuccess(
        val localCacheFile: File,
        val localWebPath: String,
        val savedDisplayName: String,
        val width: Int,
        val height: Int,
        val durationSec: Double,
        val workersUsed: Int
    )

    interface Callback {
        fun onProgress(percent: Int, statusMessage: String)
        fun onComplete(result: RenderSuccess)
        fun onError(errorMessage: String)
    }

    private data class WorkerTask(
        val index: Int,
        val label: String,
        val composition: Composition,
        val outputFile: File
    )

    companion object {
        const val VIRTUAL_MEDIA_PREFIX = "/__apk_local_media__/"
        private const val DOWNLOAD_SUBFOLDER = "TTAK_Recap"
        private const val LOCAL_MEDIA_DIR = "ttak_local_media"
        private const val MAX_CACHED_VIDEOS = 12
        private const val MIN_PARALLEL_SPLIT_MS = 18_000L
        private const val MAX_WORKERS = 4
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val orchestratorExecutor = Executors.newSingleThreadExecutor()

    private val activeTransformers = ConcurrentHashMap<Int, Transformer>()
    private val activeWorkerThreads = ConcurrentHashMap<Int, HandlerThread>()

    @Volatile
    private var cancelled = false

    @Volatile
    private var activeJobRunning = false

    init {
        RenderForegroundService.onCancelRequested = {
            cancelActiveJob()
        }
    }

    fun getDeviceCpuCores(): Int {
        return Runtime.getRuntime().availableProcessors().coerceAtLeast(2)
    }

    fun resolveEffectiveWorkerCount(requested: Int, taskLimit: Int = MAX_WORKERS): Int {
        val autoCount = (getDeviceCpuCores() / 2).coerceIn(2, MAX_WORKERS)
        val base = if (requested <= 0) autoCount else requested.coerceIn(1, MAX_WORKERS)
        return base.coerceAtMost(taskLimit.coerceAtLeast(1))
    }

    fun isJobRunning(): Boolean = activeJobRunning

    fun getLocalMediaDir(): File {
        return File(context.cacheDir, LOCAL_MEDIA_DIR).apply {
            if (!exists()) mkdirs()
        }
    }

    fun cancelActiveJob() {
        cancelled = true
        activeJobRunning = false
        val transformersSnapshot = activeTransformers.toMap()
        val threadsSnapshot = activeWorkerThreads.toMap()
        activeTransformers.clear()
        activeWorkerThreads.clear()

        transformersSnapshot.forEach { (wid, transformer) ->
            val thread = threadsSnapshot[wid]
            if (thread != null && thread.isAlive) {
                try {
                    Handler(thread.looper).post {
                        try {
                            transformer.cancel()
                        } catch (_: Exception) {
                        }
                        try {
                            thread.quitSafely()
                        } catch (_: Exception) {
                        }
                    }
                } catch (_: Exception) {
                }
            }
        }
        threadsSnapshot.forEach { (wid, ht) ->
            if (!transformersSnapshot.containsKey(wid)) {
                try {
                    ht.quitSafely()
                } catch (_: Exception) {
                }
            }
        }
        RenderForegroundService.stop(context)
    }

    /**
     * Merges 2 or more MP4 video parts using parallel Phone CPU Workers followed by an
     * ultra-fast zero-reencode MediaMuxer stitch (with Media3 fallback).
     */
    fun mergeParts(
        partUris: List<Uri>,
        options: RenderOptions,
        callback: Callback
    ) {
        if (partUris.size < 2) {
            callback.onError("အနည်းဆုံး Video Part ၂ ခု ရွေးချယ်ပေးပါ။")
            return
        }
        cancelled = false
        activeJobRunning = true
        val workers = resolveEffectiveWorkerCount(options.workerCount, partUris.size)
        updateBgService(
            title = "TTAK Part Merge (${workers}x Phone CPU Workers)",
            detail = "Part ${partUris.size} ခုကို ပြင်ဆင်နေပါသည်...",
            progress = 4
        )
        postProgress(callback, 4, "⚡ Phone CPU Workers (${workers}x) ဖြင့် Part ${partUris.size} ခု ပြင်ဆင်နေပါသည်...")

        orchestratorExecutor.execute {
            val tempDir = File(context.cacheDir, "ttak_merge_${System.currentTimeMillis()}").apply { mkdirs() }
            try {
                // Download/resolve parts in parallel if remote URLs
                val resolvedInputs = resolveUrisInParallel(partUris, tempDir) { pct, msg ->
                    updateBgService("TTAK Part Merge (${workers}x Workers)", msg, pct)
                    postProgress(callback, pct, msg)
                }
                if (cancelled) return@execute

                // Determine unified target resolution across all parts so fast MediaMuxer stitching succeeds cleanly
                val unifiedDims = resolveTargetDimensions(options.aspectRatio, options.outputHD)
                    ?: probeVideoDimensions(resolvedInputs.first())
                    ?: Pair(1280, 720)
                val normalizedOptions = options.copy()
                val videoEffects = buildVideoEffectsForDimensions(normalizedOptions, unifiedDims)

                val tasks = resolvedInputs.mapIndexed { idx, uri ->
                    val edited = EditedMediaItem.Builder(MediaItem.fromUri(uri))
                        .setEffects(Effects(emptyList(), videoEffects))
                        .build()
                    val seq = EditedMediaItemSequence.Builder(listOf(edited))
                        .experimentalSetForceAudioTrack(true)
                        .build()
                    WorkerTask(
                        index = idx,
                        label = "Part ${idx + 1}",
                        composition = Composition.Builder(listOf(seq)).build(),
                        outputFile = File(tempDir, "part_encoded_$idx.mp4")
                    )
                }

                val encodedFiles = executeTasksWithWorkerPool(
                    tasks = tasks,
                    workerCount = workers,
                    minPct = 18,
                    maxPct = 88,
                    serviceTitle = "TTAK Part Merge (${workers}x Phone CPU Workers)",
                    callback = callback
                )
                if (cancelled) return@execute

                finalizeStitchedOutput(
                    chunkFiles = encodedFiles,
                    outputBaseName = options.outputBaseName.ifBlank { "ttak_merged_parts" },
                    workersUsed = workers,
                    serviceTitle = "TTAK Part Merge (${workers}x Workers)",
                    callback = callback
                )
            } catch (e: Exception) {
                if (!cancelled) {
                    activeJobRunning = false
                    RenderForegroundService.stop(context)
                    postError(callback, "Part ပေါင်းစပ်မှု မအောင်မြင်ပါ: ${e.localizedMessage ?: "Error"}")
                }
            } finally {
                tempDir.deleteRecursively()
            }
        }
    }

    /**
     * Renders a single video (optionally prepending a Thumbnail cover image and applying
     * aspect ratio / mirror / zoom / HD resolution) using parallel Phone CPU Workers when
     * video length >= 18s for faster completion, protected by Foreground Service in background.
     */
    fun renderVideoWithOptionalThumbnail(
        videoSource: String,
        thumbnailUriOrDataUrl: String?,
        introDurationSec: Double,
        options: RenderOptions,
        callback: Callback
    ) {
        if (videoSource.isBlank()) {
            callback.onError("Render လုပ်ရန် Video ဖိုင်မတွေ့ပါ။")
            return
        }
        cancelled = false
        activeJobRunning = true
        val requestedWorkers = resolveEffectiveWorkerCount(options.workerCount, MAX_WORKERS)
        updateBgService(
            title = "TTAK Phone CPU Render (${requestedWorkers}x Workers)",
            detail = "Video ဖိုင်ကို ပြင်ဆင်နေပါသည်...",
            progress = 4
        )
        postProgress(callback, 4, "⚡ Phone CPU Workers ဖြင့် Video ပြင်ဆင်နေပါသည်...")

        orchestratorExecutor.execute {
            val tempDir = File(context.cacheDir, "ttak_render_${System.currentTimeMillis()}").apply { mkdirs() }
            try {
                val videoUri = resolveSourceStringToLocalUri(videoSource, "src_video", tempDir)
                if (cancelled) return@execute

                var thumbFileUri: Uri? = null
                if (!thumbnailUriOrDataUrl.isNullOrBlank()) {
                    updateBgService("TTAK Phone CPU Render", "Thumbnail Cover ပုံပြင်ဆင်နေပါသည်...", 12)
                    postProgress(callback, 12, "Thumbnail Cover ပုံကို ပြင်ဆင်နေပါသည်...")
                    thumbFileUri = resolveImageSourceToLocalUri(thumbnailUriOrDataUrl, tempDir)
                }
                if (cancelled) return@execute

                val durationMs = probeVideoDurationMs(videoUri)
                val targetDims = resolveTargetDimensions(options.aspectRatio, options.outputHD)
                    ?: probeVideoDimensions(videoUri)
                    ?: Pair(1280, 720)
                val videoEffects = buildVideoEffectsForDimensions(options, targetDims)

                // Use parallel time-range chunk workers for videos >= 18s when >=2 workers enabled
                val shouldParallelSplit = durationMs >= MIN_PARALLEL_SPLIT_MS && requestedWorkers >= 2
                if (shouldParallelSplit) {
                    val splitCount = requestedWorkers.coerceAtMost((durationMs / 8_000L).toInt().coerceAtLeast(2))
                    val chunkDurationMs = durationMs / splitCount
                    val tasks = mutableListOf<WorkerTask>()

                    for (i in 0 until splitCount) {
                        val startMs = i * chunkDurationMs
                        val endMs = if (i == splitCount - 1) durationMs else (i + 1) * chunkDurationMs
                        val clipConfig = MediaItem.ClippingConfiguration.Builder()
                            .setStartPositionMs(startMs)
                            .setEndPositionMs(endMs)
                            .build()
                        val mediaItem = MediaItem.Builder()
                            .setUri(videoUri)
                            .setClippingConfiguration(clipConfig)
                            .build()
                        val editedChunk = EditedMediaItem.Builder(mediaItem)
                            .setEffects(Effects(emptyList(), videoEffects))
                            .build()

                        val itemsForTask = mutableListOf<EditedMediaItem>()
                        if (i == 0 && thumbFileUri != null) {
                            itemsForTask.add(
                                buildEditedThumbnailItem(thumbFileUri, introDurationSec, options, targetDims)
                            )
                        }
                        itemsForTask.add(editedChunk)

                        val seq = EditedMediaItemSequence.Builder(itemsForTask)
                            .experimentalSetForceAudioTrack(true)
                            .build()
                        tasks.add(
                            WorkerTask(
                                index = i,
                                label = "Chunk ${i + 1}",
                                composition = Composition.Builder(listOf(seq)).build(),
                                outputFile = File(tempDir, "render_chunk_$i.mp4")
                            )
                        )
                    }

                    val encodedChunks = executeTasksWithWorkerPool(
                        tasks = tasks,
                        workerCount = splitCount,
                        minPct = 16,
                        maxPct = 88,
                        serviceTitle = "TTAK Phone CPU Render (${splitCount}x Workers)",
                        callback = callback
                    )
                    if (cancelled) return@execute

                    finalizeStitchedOutput(
                        chunkFiles = encodedChunks,
                        outputBaseName = options.outputBaseName.ifBlank { "ttak_phone_render" },
                        workersUsed = splitCount,
                        serviceTitle = "TTAK Phone CPU Render (${splitCount}x Workers)",
                        callback = callback
                    )
                } else {
                    // Single fast worker for short clips (<18s) or 1-worker mode
                    val items = mutableListOf<EditedMediaItem>()
                    if (thumbFileUri != null) {
                        items.add(buildEditedThumbnailItem(thumbFileUri, introDurationSec, options, targetDims))
                    }
                    items.add(
                        EditedMediaItem.Builder(MediaItem.fromUri(videoUri))
                            .setEffects(Effects(emptyList(), videoEffects))
                            .build()
                    )
                    val seq = EditedMediaItemSequence.Builder(items)
                        .experimentalSetForceAudioTrack(true)
                        .build()
                    val singleTask = WorkerTask(
                        index = 0,
                        label = "Worker 1",
                        composition = Composition.Builder(listOf(seq)).build(),
                        outputFile = File(tempDir, "render_single.mp4")
                    )

                    val encoded = executeTasksWithWorkerPool(
                        tasks = listOf(singleTask),
                        workerCount = 1,
                        minPct = 16,
                        maxPct = 92,
                        serviceTitle = "TTAK Phone CPU Render (Background)",
                        callback = callback
                    )
                    if (cancelled) return@execute

                    finalizeSingleOutput(
                        encodedFile = encoded.first(),
                        outputBaseName = options.outputBaseName.ifBlank { "ttak_phone_render" },
                        workersUsed = 1,
                        callback = callback
                    )
                }
            } catch (e: Exception) {
                if (!cancelled) {
                    activeJobRunning = false
                    RenderForegroundService.stop(context)
                    postError(callback, "ဖုန်း CPU Render မအောင်မြင်ပါ: ${e.localizedMessage ?: "Error"}")
                }
            } finally {
                tempDir.deleteRecursively()
            }
        }
    }

    /**
     * Runs a list of Media3 Transformer tasks across `workerCount` dedicated HandlerThreads
     * concurrently. If a device's hardware MediaCodec hits a concurrent-session limit on any task,
     * that task is automatically retried sequentially so rendering never fails on budget phones.
     */
    private fun executeTasksWithWorkerPool(
        tasks: List<WorkerTask>,
        workerCount: Int,
        minPct: Int,
        maxPct: Int,
        serviceTitle: String,
        callback: Callback
    ): List<File> {
        val effectiveWorkers = workerCount.coerceIn(1, tasks.size.coerceAtLeast(1))
        val queue = ConcurrentLinkedQueue<WorkerTask>(tasks)
        val taskProgress = IntArray(tasks.size) { 0 }
        val retryQueue = ConcurrentLinkedQueue<WorkerTask>()
        val fatalError = ConcurrentHashMap<Int, Throwable>()
        val latch = CountDownLatch(effectiveWorkers)

        val emitAggregatedProgress = {
            if (!cancelled) {
                val sum = taskProgress.sum()
                val avgPct = (sum / tasks.size.coerceAtLeast(1)).coerceIn(0, 100)
                val mapped = minPct + ((avgPct * (maxPct - minPct)) / 100)
                val workerSummary = tasks.indices.take(4).joinToString(" · ") { idx ->
                    "W${idx + 1}:${taskProgress[idx]}%"
                }
                val msg = "⚡ ${effectiveWorkers}x Phone CPU Workers ($mapped%) · $workerSummary"
                updateBgService(serviceTitle, msg, mapped)
                postProgress(callback, mapped, msg)
            }
        }

        emitAggregatedProgress()

        for (workerId in 0 until effectiveWorkers) {
            val thread = HandlerThread("ttak-cpu-worker-$workerId").apply { start() }
            activeWorkerThreads[workerId] = thread
            val workerHandler = Handler(thread.looper)

            fun processNextTask() {
                if (cancelled) {
                    latch.countDown()
                    return
                }
                val task = queue.poll()
                if (task == null) {
                    latch.countDown()
                    return
                }
                runSingleTaskOnLooper(
                    workerId = workerId,
                    looper = thread.looper,
                    handler = workerHandler,
                    task = task,
                    onTaskProgress = { p ->
                        taskProgress[task.index] = p
                        emitAggregatedProgress()
                    },
                    onTaskDone = {
                        taskProgress[task.index] = 100
                        emitAggregatedProgress()
                        processNextTask()
                    },
                    onTaskError = { err ->
                        // Queue for safe sequential retry if running >1 concurrent hardware encoders
                        if (effectiveWorkers > 1) {
                            task.outputFile.delete()
                            taskProgress[task.index] = 0
                            retryQueue.add(task)
                        } else {
                            fatalError[task.index] = err
                        }
                        processNextTask()
                    }
                )
            }

            workerHandler.post { processNextTask() }
        }

        latch.await()

        // Clean up worker threads
        for (workerId in 0 until effectiveWorkers) {
            activeTransformers.remove(workerId)
            activeWorkerThreads.remove(workerId)?.quitSafely()
        }

        if (cancelled) throw IllegalStateException("Cancelled")

        // Sequential fallback retry for any tasks that hit hardware MediaCodec concurrency limits
        if (retryQueue.isNotEmpty()) {
            val fallbackThread = HandlerThread("ttak-cpu-worker-fallback").apply { start() }
            activeWorkerThreads[99] = fallbackThread
            val fbHandler = Handler(fallbackThread.looper)
            try {
                while (retryQueue.isNotEmpty() && !cancelled) {
                    val retryTask = retryQueue.poll() ?: break
                    val singleLatch = CountDownLatch(1)
                    var retryErr: Throwable? = null
                    fbHandler.post {
                        runSingleTaskOnLooper(
                            workerId = 99,
                            looper = fallbackThread.looper,
                            handler = fbHandler,
                            task = retryTask,
                            onTaskProgress = { p ->
                                taskProgress[retryTask.index] = p
                                emitAggregatedProgress()
                            },
                            onTaskDone = {
                                taskProgress[retryTask.index] = 100
                                emitAggregatedProgress()
                                singleLatch.countDown()
                            },
                            onTaskError = { err ->
                                retryErr = err
                                singleLatch.countDown()
                            }
                        )
                    }
                    singleLatch.await()
                    if (retryErr != null) {
                        fatalError[retryTask.index] = retryErr!!
                        break
                    }
                }
            } finally {
                activeTransformers.remove(99)
                activeWorkerThreads.remove(99)?.quitSafely()
            }
        }

        if (cancelled) throw IllegalStateException("Cancelled")
        if (fatalError.isNotEmpty()) {
            throw fatalError.values.first()
        }

        return tasks.sortedBy { it.index }.map { it.outputFile }
    }

    private fun runSingleTaskOnLooper(
        workerId: Int,
        looper: Looper,
        handler: Handler,
        task: WorkerTask,
        onTaskProgress: (Int) -> Unit,
        onTaskDone: () -> Unit,
        onTaskError: (Throwable) -> Unit
    ) {
        if (cancelled) {
            onTaskError(IllegalStateException("Cancelled"))
            return
        }
        if (task.outputFile.exists()) task.outputFile.delete()

        val progressHolder = ProgressHolder()
        var pollRunnable: Runnable? = null

        val transformer = Transformer.Builder(context)
            .setLooper(looper)
            .setVideoMimeType(MimeTypes.VIDEO_H264)
            .setAudioMimeType(MimeTypes.AUDIO_AAC)
            .addListener(object : Transformer.Listener {
                override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                    pollRunnable?.let { handler.removeCallbacks(it) }
                    activeTransformers.remove(workerId)
                    onTaskDone()
                }

                override fun onError(
                    composition: Composition,
                    exportResult: ExportResult,
                    exportException: ExportException
                ) {
                    pollRunnable?.let { handler.removeCallbacks(it) }
                    activeTransformers.remove(workerId)
                    onTaskError(exportException)
                }
            })
            .build()

        activeTransformers[workerId] = transformer
        transformer.start(task.composition, task.outputFile.absolutePath)

        pollRunnable = object : Runnable {
            override fun run() {
                if (cancelled || activeTransformers[workerId] !== transformer) return
                val state = try {
                    transformer.getProgress(progressHolder)
                } catch (_: Exception) {
                    Transformer.PROGRESS_STATE_NOT_STARTED
                }
                if (state == Transformer.PROGRESS_STATE_AVAILABLE) {
                    onTaskProgress(progressHolder.progress.coerceIn(0, 99))
                }
                if (state != Transformer.PROGRESS_STATE_NOT_STARTED) {
                    handler.postDelayed(this, 300L)
                }
            }
        }
        handler.postDelayed(pollRunnable, 300L)
    }

    /**
     * Stitches pre-encoded MP4 chunks/parts using zero-reencode MediaExtractor + MediaMuxer
     * packet copy (~1 second!). Falls back to Media3 Composition concat if track formats differ.
     */
    private fun finalizeStitchedOutput(
        chunkFiles: List<File>,
        outputBaseName: String,
        workersUsed: Int,
        serviceTitle: String,
        callback: Callback
    ) {
        val fileName = buildOutputFileName(outputBaseName)
        val outDir = getLocalMediaDir()
        pruneOldCacheFiles(outDir)
        val outFile = File(outDir, fileName)

        updateBgService(serviceTitle, "အပိုင်းများကို အမြန်ပေါင်းစပ်နေပါသည် (Fast Stitch)...", 92)
        postProgress(callback, 92, "⚡ အပိုင်းများကို အမြန်ပေါင်းစပ်နေပါသည် (Zero Re-encode Stitch)...")

        val fastStitched = try {
            fastRemuxConcatMp4(chunkFiles, outFile)
        } catch (_: Exception) {
            outFile.delete()
            false
        }

        if (!fastStitched) {
            // Safe fallback: stitch using Media3 Composition on a dedicated HandlerThread
            updateBgService(serviceTitle, "Media3 Final Stitch လုပ်နေပါသည်...", 93)
            postProgress(callback, 93, "Media3 Final Stitch လုပ်နေပါသည်...")
            val editedItems = chunkFiles.map { file ->
                EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(file))).build()
            }
            val seq = EditedMediaItemSequence.Builder(editedItems)
                .experimentalSetForceAudioTrack(true)
                .build()
            val stitchTask = WorkerTask(
                index = 0,
                label = "Final Stitch",
                composition = Composition.Builder(listOf(seq)).build(),
                outputFile = outFile
            )
            executeTasksWithWorkerPool(
                tasks = listOf(stitchTask),
                workerCount = 1,
                minPct = 93,
                maxPct = 96,
                serviceTitle = serviceTitle,
                callback = callback
            )
        }

        if (cancelled) return
        saveAndNotifyComplete(outFile, fileName, workersUsed, callback)
    }

    private fun finalizeSingleOutput(
        encodedFile: File,
        outputBaseName: String,
        workersUsed: Int,
        callback: Callback
    ) {
        val fileName = buildOutputFileName(outputBaseName)
        val outDir = getLocalMediaDir()
        pruneOldCacheFiles(outDir)
        val outFile = File(outDir, fileName)
        FileInputStream(encodedFile).use { input ->
            FileOutputStream(outFile).use { out -> input.copyTo(out, 65536) }
        }
        saveAndNotifyComplete(outFile, fileName, workersUsed, callback)
    }

    private fun saveAndNotifyComplete(
        outFile: File,
        fileName: String,
        workersUsed: Int,
        callback: Callback
    ) {
        updateBgService("TTAK Phone CPU Studio", "Downloads ဖိုဒါထဲသို့ သိမ်းဆည်းနေပါသည်...", 98)
        postProgress(callback, 98, "Downloads ဖိုဒါထဲသို့ သိမ်းဆည်းနေပါသည်...")

        val savedName = copyToPublicDownloads(outFile, fileName)
        val dims = probeVideoDimensions(Uri.fromFile(outFile))
        val durSec = probeVideoDurationMs(Uri.fromFile(outFile)) / 1000.0
        val success = RenderSuccess(
            localCacheFile = outFile,
            localWebPath = "$VIRTUAL_MEDIA_PREFIX$fileName",
            savedDisplayName = savedName,
            width = dims?.first ?: 0,
            height = dims?.second ?: 0,
            durationSec = durSec,
            workersUsed = workersUsed
        )

        activeJobRunning = false
        RenderForegroundService.stop(context)
        postProgress(callback, 100, "✓ Phone CPU Workers (${workersUsed}x) ဖြင့် ပြီးဆုံးပါပြီ!")
        mainHandler.post { callback.onComplete(success) }
    }

    /**
     * Zero-reencode MP4 concatenation using Android MediaExtractor + MediaMuxer.
     * Copies compressed H.264/AAC samples directly with monotonic PTS offsets (~1s for full movie).
     */
    private fun fastRemuxConcatMp4(inputFiles: List<File>, outputFile: File): Boolean {
        if (inputFiles.isEmpty()) return false
        if (inputFiles.size == 1) {
            FileInputStream(inputFiles.first()).use { input ->
                FileOutputStream(outputFile).use { out -> input.copyTo(out, 65536) }
            }
            return outputFile.exists() && outputFile.length() > 4096
        }

        val firstExtractor = MediaExtractor()
        var muxer: MediaMuxer? = null
        try {
            firstExtractor.setDataSource(inputFiles.first().absolutePath)
            var videoFormat: MediaFormat? = null
            var audioFormat: MediaFormat? = null
            for (i in 0 until firstExtractor.trackCount) {
                val fmt = firstExtractor.getTrackFormat(i)
                val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("video/") && videoFormat == null) videoFormat = fmt
                if (mime.startsWith("audio/") && audioFormat == null) audioFormat = fmt
            }
            if (videoFormat == null) return false

            val baseVideoMime = videoFormat.getString(MediaFormat.KEY_MIME) ?: ""
            val baseVideoW = videoFormat.getInteger(MediaFormat.KEY_WIDTH)
            val baseVideoH = videoFormat.getInteger(MediaFormat.KEY_HEIGHT)

            muxer = MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            val muxVideoTrack = muxer.addTrack(videoFormat)
            val muxAudioTrack = if (audioFormat != null) muxer.addTrack(audioFormat) else -1
            muxer.start()

            val buffer = ByteBuffer.allocate(1024 * 1024)
            val bufferInfo = MediaCodec.BufferInfo()

            var videoOffsetUs = 0L
            var audioOffsetUs = 0L

            for (file in inputFiles) {
                if (cancelled) return false
                val extractor = MediaExtractor()
                try {
                    extractor.setDataSource(file.absolutePath)
                    var srcVideoIdx = -1
                    var srcAudioIdx = -1
                    for (i in 0 until extractor.trackCount) {
                        val fmt = extractor.getTrackFormat(i)
                        val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
                        if (mime.startsWith("video/") && srcVideoIdx < 0) {
                            val w = fmt.getInteger(MediaFormat.KEY_WIDTH)
                            val h = fmt.getInteger(MediaFormat.KEY_HEIGHT)
                            if (mime != baseVideoMime || w != baseVideoW || h != baseVideoH) {
                                // Incompatible format -> fall back to Media3 concat
                                return false
                            }
                            srcVideoIdx = i
                        } else if (mime.startsWith("audio/") && srcAudioIdx < 0 && muxAudioTrack >= 0) {
                            srcAudioIdx = i
                        }
                    }
                    if (srcVideoIdx < 0) return false

                    // Copy video samples
                    extractor.selectTrack(srcVideoIdx)
                    var firstVideoPtsUs = -1L
                    var lastVideoPtsUs = videoOffsetUs
                    var lastVideoDeltaUs = 33_333L
                    var prevVideoPtsUs = -1L
                    while (true) {
                        val size = extractor.readSampleData(buffer, 0)
                        if (size < 0) break
                        val rawPts = extractor.sampleTime
                        if (firstVideoPtsUs < 0) firstVideoPtsUs = rawPts
                        val relPts = (rawPts - firstVideoPtsUs).coerceAtLeast(0L)
                        val outPts = videoOffsetUs + relPts
                        if (prevVideoPtsUs >= 0 && outPts > prevVideoPtsUs) {
                            lastVideoDeltaUs = (outPts - prevVideoPtsUs).coerceIn(10_000L, 100_000L)
                        }
                        prevVideoPtsUs = outPts
                        lastVideoPtsUs = maxOf(lastVideoPtsUs, outPts)

                        bufferInfo.offset = 0
                        bufferInfo.size = size
                        bufferInfo.presentationTimeUs = outPts
                        bufferInfo.flags = extractor.sampleFlags
                        muxer.writeSampleData(muxVideoTrack, buffer, bufferInfo)
                        extractor.advance()
                    }
                    extractor.unselectTrack(srcVideoIdx)

                    // Copy audio samples
                    var lastAudioPtsUs = audioOffsetUs
                    var lastAudioDeltaUs = 21_333L
                    if (srcAudioIdx >= 0 && muxAudioTrack >= 0) {
                        extractor.selectTrack(srcAudioIdx)
                        var firstAudioPtsUs = -1L
                        var prevAudioPtsUs = -1L
                        while (true) {
                            val size = extractor.readSampleData(buffer, 0)
                            if (size < 0) break
                            val rawPts = extractor.sampleTime
                            if (firstAudioPtsUs < 0) firstAudioPtsUs = rawPts
                            val relPts = (rawPts - firstAudioPtsUs).coerceAtLeast(0L)
                            val outPts = audioOffsetUs + relPts
                            if (prevAudioPtsUs >= 0 && outPts > prevAudioPtsUs) {
                                lastAudioDeltaUs = (outPts - prevAudioPtsUs).coerceIn(5_000L, 60_000L)
                            }
                            prevAudioPtsUs = outPts
                            lastAudioPtsUs = maxOf(lastAudioPtsUs, outPts)

                            bufferInfo.offset = 0
                            bufferInfo.size = size
                            bufferInfo.presentationTimeUs = outPts
                            bufferInfo.flags = extractor.sampleFlags
                            muxer.writeSampleData(muxAudioTrack, buffer, bufferInfo)
                            extractor.advance()
                        }
                        extractor.unselectTrack(srcAudioIdx)
                    }

                    val nextTimelineUs = maxOf(
                        lastVideoPtsUs + lastVideoDeltaUs,
                        lastAudioPtsUs + lastAudioDeltaUs
                    )
                    videoOffsetUs = nextTimelineUs
                    audioOffsetUs = nextTimelineUs
                } finally {
                    extractor.release()
                }
            }

            muxer.stop()
            return outputFile.exists() && outputFile.length() > 4096
        } finally {
            firstExtractor.release()
            try {
                muxer?.release()
            } catch (_: Exception) {
            }
        }
    }

    private fun resolveUrisInParallel(
        uris: List<Uri>,
        tempDir: File,
        onProgress: (Int, String) -> Unit
    ): List<Uri> {
        val hasRemote = uris.any { it.scheme.equals("http", true) || it.scheme.equals("https", true) }
        if (!hasRemote) return uris

        val results = arrayOfNulls<Uri>(uris.size)
        val pool = Executors.newFixedThreadPool(uris.size.coerceAtMost(4))
        val doneCount = AtomicInteger(0)
        val firstErr = ConcurrentHashMap<Int, Throwable>()
        val latch = CountDownLatch(uris.size)

        uris.forEachIndexed { idx, uri ->
            pool.execute {
                try {
                    val resolved = if (uri.scheme.equals("http", true) || uri.scheme.equals("https", true)) {
                        downloadRemoteToCache(uri.toString(), "part_$idx.mp4", tempDir)
                    } else {
                        uri
                    }
                    results[idx] = resolved
                    val completed = doneCount.incrementAndGet()
                    val pct = 6 + ((completed * 10) / uris.size)
                    onProgress(pct, "Part $completed/${uris.size} ပြင်ဆင်ပြီး...")
                } catch (e: Throwable) {
                    firstErr[idx] = e
                } finally {
                    latch.countDown()
                }
            }
        }
        latch.await()
        pool.shutdownNow()
        if (firstErr.isNotEmpty()) throw firstErr.values.first()
        return results.map { it!! }
    }

    private fun buildEditedThumbnailItem(
        thumbFileUri: Uri,
        introDurationSec: Double,
        options: RenderOptions,
        targetDims: Pair<Int, Int>
    ): EditedMediaItem {
        val safeDurationMs = (introDurationSec.coerceIn(0.5, 8.0) * 1000.0).toLong()
        val thumbMedia = MediaItem.Builder()
            .setUri(thumbFileUri)
            .setImageDurationMs(safeDurationMs)
            .build()
        val layout = if (options.fitMode.equals("crop", ignoreCase = true)) {
            Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP
        } else {
            Presentation.LAYOUT_SCALE_TO_FIT
        }
        val thumbEffects = listOf<Effect>(
            Presentation.createForWidthAndHeight(targetDims.first, targetDims.second, layout)
        )
        return EditedMediaItem.Builder(thumbMedia)
            .setDurationUs(safeDurationMs * 1000L)
            .setFrameRate(30)
            .setEffects(Effects(emptyList(), thumbEffects))
            .build()
    }

    private fun buildVideoEffectsForDimensions(
        options: RenderOptions,
        targetDims: Pair<Int, Int>
    ): List<Effect> {
        val effects = mutableListOf<Effect>()
        val safeZoom = options.zoom.coerceIn(1.0f, 1.35f)
        if (options.mirrorFlip || safeZoom > 1.005f) {
            val scaleX = if (options.mirrorFlip) -safeZoom else safeZoom
            effects.add(
                ScaleAndRotateTransformation.Builder()
                    .setScale(scaleX, safeZoom)
                    .build()
            )
        }

        val layout = if (options.fitMode.equals("crop", ignoreCase = true)) {
            Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP
        } else {
            Presentation.LAYOUT_SCALE_TO_FIT
        }
        effects.add(
            Presentation.createForWidthAndHeight(targetDims.first, targetDims.second, layout)
        )
        return effects
    }

    private fun resolveTargetDimensions(aspectRatio: String, outputHD: Boolean): Pair<Int, Int>? {
        return when (aspectRatio.trim().lowercase(Locale.US)) {
            "9:16" -> if (outputHD) Pair(1080, 1920) else Pair(720, 1280)
            "16:9" -> if (outputHD) Pair(1920, 1080) else Pair(1280, 720)
            "4:5" -> if (outputHD) Pair(1080, 1350) else Pair(720, 900)
            "1:1" -> if (outputHD) Pair(1080, 1080) else Pair(720, 720)
            else -> null
        }
    }

    private fun probeVideoDimensions(videoUri: Uri): Pair<Int, Int>? {
        val retriever = MediaMetadataRetriever()
        return try {
            if (videoUri.scheme == "file" && !videoUri.path.isNullOrBlank()) {
                retriever.setDataSource(videoUri.path)
            } else {
                retriever.setDataSource(context, videoUri)
            }
            val w = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val h = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            val rot = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            if (w <= 0 || h <= 0) return null
            val finalW = if (rot == 90 || rot == 270) h else w
            val finalH = if (rot == 90 || rot == 270) w else h
            Pair((finalW / 2) * 2, (finalH / 2) * 2)
        } catch (_: Exception) {
            null
        } finally {
            try {
                retriever.release()
            } catch (_: Exception) {
            }
        }
    }

    private fun probeVideoDurationMs(videoUri: Uri): Long {
        val retriever = MediaMetadataRetriever()
        return try {
            if (videoUri.scheme == "file" && !videoUri.path.isNullOrBlank()) {
                retriever.setDataSource(videoUri.path)
            } else {
                retriever.setDataSource(context, videoUri)
            }
            retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
        } catch (_: Exception) {
            0L
        } finally {
            try {
                retriever.release()
            } catch (_: Exception) {
            }
        }
    }

    private fun buildOutputFileName(outputBaseName: String): String {
        val safeStem = outputBaseName
            .replace(Regex("[^a-zA-Z0-9._-]"), "_")
            .trim('_')
            .ifBlank { "ttak_phone_render" }
        return "${safeStem}_${System.currentTimeMillis()}.mp4"
    }

    private fun resolveSourceStringToLocalUri(source: String, tag: String, tempDir: File): Uri {
        val trimmed = source.trim()
        if (trimmed.contains(VIRTUAL_MEDIA_PREFIX)) {
            val localName = trimmed.substringAfter(VIRTUAL_MEDIA_PREFIX).substringBefore('?')
            val safeName = File(localName).name
            val existing = File(getLocalMediaDir(), safeName)
            if (existing.exists()) {
                return Uri.fromFile(existing)
            }
        }
        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            return downloadRemoteToCache(trimmed, "$tag.mp4", tempDir)
        }
        if (trimmed.startsWith("content://") || trimmed.startsWith("file://")) {
            return Uri.parse(trimmed)
        }
        val f = File(trimmed)
        if (f.exists()) return Uri.fromFile(f)
        throw IllegalArgumentException("Unsupported video source: $trimmed")
    }

    private fun resolveImageSourceToLocalUri(source: String, tempDir: File): Uri {
        val trimmed = source.trim()
        if (trimmed.startsWith("data:")) {
            val comma = trimmed.indexOf(',')
            if (comma <= 0) throw IllegalArgumentException("Invalid thumbnail data URL")
            val meta = trimmed.substring(5, comma).lowercase(Locale.US)
            val ext = when {
                meta.contains("image/png") -> "png"
                meta.contains("image/webp") -> "webp"
                else -> "jpg"
            }
            val bytes = Base64.decode(trimmed.substring(comma + 1), Base64.DEFAULT)
            val outFile = File(tempDir, "ttak_thumb_${System.currentTimeMillis()}.$ext")
            FileOutputStream(outFile).use { it.write(bytes) }
            return Uri.fromFile(outFile)
        }
        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            return downloadRemoteToCache(trimmed, "thumb_${System.currentTimeMillis()}.png", tempDir)
        }
        return Uri.parse(trimmed)
    }

    private fun downloadRemoteToCache(urlString: String, fileName: String, tempDir: File): Uri {
        val targetFile = File(tempDir, "dl_${System.currentTimeMillis()}_$fileName")
        val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
            connectTimeout = 20000
            readTimeout = 60000
            instanceFollowRedirects = true
            val cookies = CookieManager.getInstance().getCookie(urlString)
            if (!cookies.isNullOrBlank()) {
                setRequestProperty("Cookie", cookies)
            }
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("Video fetch failed (HTTP $code)")
            }
            BufferedInputStream(conn.inputStream, 65536).use { input ->
                FileOutputStream(targetFile).use { output ->
                    val buf = ByteArray(65536)
                    while (true) {
                        if (cancelled) throw IllegalStateException("Cancelled")
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                    }
                }
            }
            return Uri.fromFile(targetFile)
        } finally {
            conn.disconnect()
        }
    }

    private fun copyToPublicDownloads(sourceFile: File, displayName: String): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, displayName)
                put(MediaStore.Downloads.MIME_TYPE, "video/mp4")
                put(
                    MediaStore.Downloads.RELATIVE_PATH,
                    "${Environment.DIRECTORY_DOWNLOADS}/$DOWNLOAD_SUBFOLDER"
                )
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Cannot create MediaStore Downloads entry")
            resolver.openOutputStream(uri)?.use { out ->
                FileInputStream(sourceFile).use { input -> input.copyTo(out, 65536) }
            }
            val doneValues = ContentValues().apply {
                put(MediaStore.Downloads.IS_PENDING, 0)
            }
            resolver.update(uri, doneValues, null, null)
            return displayName
        } else {
            @Suppress("DEPRECATION")
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                DOWNLOAD_SUBFOLDER
            ).apply { if (!exists()) mkdirs() }
            val dest = File(dir, displayName)
            FileInputStream(sourceFile).use { input ->
                FileOutputStream(dest).use { out -> input.copyTo(out, 65536) }
            }
            MediaScannerConnection.scanFile(
                context,
                arrayOf(dest.absolutePath),
                arrayOf("video/mp4"),
                null
            )
            return dest.name
        }
    }

    private fun pruneOldCacheFiles(dir: File) {
        val files = dir.listFiles()?.sortedByDescending { it.lastModified() } ?: return
        if (files.size > MAX_CACHED_VIDEOS) {
            files.drop(MAX_CACHED_VIDEOS).forEach { it.delete() }
        }
    }

    fun serveLocalMediaRequest(rawFileName: String, rangeHeader: String?): WebResourceResponse? {
        val safeName = File(rawFileName.substringBefore('?')).name
        if (safeName.isBlank() || safeName.contains("..")) return null
        val file = File(getLocalMediaDir(), safeName)
        if (!file.exists() || !file.isFile) return null

        val totalLen = file.length()
        if (totalLen <= 0L) return null

        if (!rangeHeader.isNullOrBlank() && rangeHeader.startsWith("bytes=")) {
            val rangeSpec = rangeHeader.removePrefix("bytes=").substringBefore(',').trim()
            val parts = rangeSpec.split('-')
            val start = parts.getOrNull(0)?.toLongOrNull()?.coerceIn(0L, totalLen - 1L) ?: 0L
            val end = parts.getOrNull(1)?.toLongOrNull()?.coerceIn(start, totalLen - 1L) ?: (totalLen - 1L)
            val chunkLen = (end - start + 1L).coerceAtLeast(1L)

            val fis = FileInputStream(file)
            var skipped = 0L
            while (skipped < start) {
                val s = fis.skip(start - skipped)
                if (s <= 0L) break
                skipped += s
            }
            val bounded = BoundedInputStream(fis, chunkLen)
            val headers = mapOf(
                "Accept-Ranges" to "bytes",
                "Content-Range" to "bytes $start-$end/$totalLen",
                "Content-Length" to chunkLen.toString(),
                "Cache-Control" to "no-store"
            )
            return WebResourceResponse("video/mp4", null, 206, "Partial Content", headers, bounded)
        }

        val headers = mapOf(
            "Accept-Ranges" to "bytes",
            "Content-Length" to totalLen.toString(),
            "Cache-Control" to "no-store"
        )
        return WebResourceResponse("video/mp4", null, 200, "OK", headers, FileInputStream(file))
    }

    private class BoundedInputStream(
        private val delegate: InputStream,
        private var remaining: Long
    ) : InputStream() {
        override fun read(): Int {
            if (remaining <= 0L) return -1
            val b = delegate.read()
            if (b >= 0) remaining--
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (remaining <= 0L) return -1
            val toRead = minOf(len.toLong(), remaining).toInt()
            val count = delegate.read(b, off, toRead)
            if (count > 0) remaining -= count
            return count
        }

        override fun close() {
            delegate.close()
        }
    }

    private fun updateBgService(title: String, detail: String, progress: Int) {
        RenderForegroundService.startOrUpdate(context, title, detail, progress)
    }

    private fun postProgress(callback: Callback, pct: Int, message: String) {
        mainHandler.post { callback.onProgress(pct, message) }
    }

    private fun postError(callback: Callback, message: String) {
        mainHandler.post { callback.onError(message) }
    }
}
