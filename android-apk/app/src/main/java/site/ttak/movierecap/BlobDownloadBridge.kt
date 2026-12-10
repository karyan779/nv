package site.ttak.movierecap

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Native bridge that streams WebView `blob:` and `data:` downloads (such as chunk-assembled
 * MP4 recaps, SRT subtitles, and PNG thumbnails) directly into the device's Downloads folder
 * without modifying any original website source code.
 */
class BlobDownloadBridge(private val context: Context) {

    private data class ActiveDownload(
        val fileName: String,
        val mimeType: String,
        val outputStream: OutputStream,
        val mediaUri: Uri? = null,
        val legacyFile: File? = null,
        var totalBytes: Long = 0L
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    private val activeDownloads = ConcurrentHashMap<String, ActiveDownload>()

    companion object {
        const val JS_BRIDGE_NAME = "AndroidDownloadBridge"
        private const val DOWNLOAD_SUBFOLDER = "TTAK_Recap"
        private const val CHANNEL_ID = "ttak_downloads"
        private const val CHANNEL_NAME = "TTAK Downloads"
    }

    init {
        createNotificationChannel()
    }

    @JavascriptInterface
    fun beginDownload(rawFileName: String?, rawMimeType: String?): String {
        val mimeType = normalizeMimeType(rawMimeType, rawFileName)
        val safeName = sanitizeFileName(rawFileName, mimeType)
        val id = UUID.randomUUID().toString()

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType)
                    put(
                        MediaStore.Downloads.RELATIVE_PATH,
                        "${Environment.DIRECTORY_DOWNLOADS}/$DOWNLOAD_SUBFOLDER"
                    )
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: return ""
                val stream = resolver.openOutputStream(uri) ?: run {
                    resolver.delete(uri, null, null)
                    return ""
                }
                activeDownloads[id] = ActiveDownload(
                    fileName = safeName,
                    mimeType = mimeType,
                    outputStream = BufferedOutputStream(stream, 65536),
                    mediaUri = uri
                )
            } else {
                @Suppress("DEPRECATION")
                val downloadsRoot = Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOWNLOADS
                )
                val targetDir = File(downloadsRoot, DOWNLOAD_SUBFOLDER).apply {
                    if (!exists()) mkdirs()
                }
                val targetFile = resolveUniqueFile(targetDir, safeName)
                activeDownloads[id] = ActiveDownload(
                    fileName = targetFile.name,
                    mimeType = mimeType,
                    outputStream = BufferedOutputStream(FileOutputStream(targetFile), 65536),
                    legacyFile = targetFile
                )
            }

            showToast("Download စတင်နေပါသည်: $safeName")
            id
        } catch (e: Exception) {
            showToast("Download မစတင်နိုင်ပါ: ${e.localizedMessage ?: "Storage error"}")
            ""
        }
    }

    @JavascriptInterface
    fun appendChunk(downloadId: String, base64Chunk: String): Boolean {
        val session = activeDownloads[downloadId] ?: return false
        return try {
            val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
            if (bytes.isNotEmpty()) {
                session.outputStream.write(bytes)
                session.totalBytes += bytes.size
            }
            true
        } catch (e: Exception) {
            cancelDownload(downloadId, e.localizedMessage)
            false
        }
    }

    @JavascriptInterface
    fun finishDownload(downloadId: String): Boolean {
        val session = activeDownloads.remove(downloadId) ?: return false
        return try {
            session.outputStream.flush()
            session.outputStream.close()

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && session.mediaUri != null) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.IS_PENDING, 0)
                }
                context.contentResolver.update(session.mediaUri, values, null, null)
                postDownloadNotification(session.fileName, session.mimeType, session.mediaUri)
            } else if (session.legacyFile != null) {
                MediaScannerConnection.scanFile(
                    context,
                    arrayOf(session.legacyFile.absolutePath),
                    arrayOf(session.mimeType),
                    null
                )
                postDownloadNotification(session.fileName, session.mimeType, null)
            }

            showToast("သိမ်းဆည်းပြီးပါပြီ: Downloads/$DOWNLOAD_SUBFOLDER/${session.fileName}")
            true
        } catch (e: Exception) {
            cleanupSession(session)
            showToast("ဖိုင်သိမ်းဆည်းမှု မအောင်မြင်ပါ: ${e.localizedMessage ?: "Error"}")
            false
        }
    }

    @JavascriptInterface
    fun cancelDownload(downloadId: String, reason: String?) {
        val session = activeDownloads.remove(downloadId) ?: return
        cleanupSession(session)
        if (!reason.isNullOrBlank()) {
            showToast("Download ရပ်ဆိုင်းသွားပါသည်: $reason")
        }
    }

    @JavascriptInterface
    fun downloadDataUrl(dataUrl: String?, rawFileName: String?, rawMimeType: String?) {
        if (dataUrl.isNullOrBlank() || !dataUrl.startsWith("data:")) return
        val commaIdx = dataUrl.indexOf(',')
        if (commaIdx <= 0) return

        val meta = dataUrl.substring(5, commaIdx)
        val isBase64 = meta.contains(";base64", ignoreCase = true)
        val parsedMime = meta.substringBefore(';').takeIf { it.isNotBlank() } ?: rawMimeType
        val payload = dataUrl.substring(commaIdx + 1)

        val id = beginDownload(rawFileName, parsedMime)
        if (id.isEmpty()) return

        val ok = if (isBase64) {
            appendChunk(id, payload)
        } else {
            val decoded = Uri.decode(payload).toByteArray(Charsets.UTF_8)
            appendChunk(id, Base64.encodeToString(decoded, Base64.NO_WRAP))
        }
        if (ok) {
            finishDownload(id)
        }
    }

    fun releaseAll() {
        val ids = activeDownloads.keys.toList()
        ids.forEach { id ->
            activeDownloads.remove(id)?.let { cleanupSession(it) }
        }
    }

    private fun cleanupSession(session: ActiveDownload) {
        try {
            session.outputStream.close()
        } catch (_: Exception) {
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && session.mediaUri != null) {
                context.contentResolver.delete(session.mediaUri, null, null)
            } else {
                session.legacyFile?.delete()
            }
        } catch (_: Exception) {
        }
    }

    private fun normalizeMimeType(rawMime: String?, rawFileName: String?): String {
        val cleanMime = rawMime?.substringBefore(';')?.trim()?.lowercase(Locale.US)
        if (!cleanMime.isNullOrBlank() && cleanMime != "application/octet-stream") {
            return cleanMime
        }
        val ext = rawFileName?.substringAfterLast('.', "")?.lowercase(Locale.US) ?: ""
        return when (ext) {
            "mp4" -> "video/mp4"
            "webm" -> "video/webm"
            "mp3" -> "audio/mpeg"
            "wav" -> "audio/wav"
            "srt" -> "application/x-subrip"
            "vtt" -> "text/vtt"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "txt" -> "text/plain"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "video/mp4"
        }
    }

    private fun sanitizeFileName(rawFileName: String?, mimeType: String): String {
        val base = (rawFileName ?: "")
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_")
            .trim()
            .trim('.')

        val defaultExt = when (mimeType) {
            "video/mp4" -> "mp4"
            "video/webm" -> "webm"
            "audio/mpeg" -> "mp3"
            "audio/wav" -> "wav"
            "image/png" -> "png"
            "image/jpeg" -> "jpg"
            "image/webp" -> "webp"
            "application/x-subrip" -> "srt"
            "text/vtt" -> "vtt"
            "text/plain" -> "txt"
            else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType) ?: "mp4"
        }

        if (base.isEmpty()) {
            return "ttak_recap_${System.currentTimeMillis()}.$defaultExt"
        }
        return if (base.contains('.')) base else "$base.$defaultExt"
    }

    private fun resolveUniqueFile(dir: File, name: String): File {
        var candidate = File(dir, name)
        if (!candidate.exists()) return candidate
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var index = 1
        while (candidate.exists()) {
            candidate = File(dir, "${stem}_$index$ext")
            index++
        }
        return candidate
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "Notifications for completed TTAK MOVIE RECAP video and file downloads"
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.createNotificationChannel(channel)
        }
    }

    private fun postDownloadNotification(fileName: String, mimeType: String, contentUri: Uri?) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }

        val viewIntent = if (contentUri != null) {
            Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, mimeType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        } else {
            Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        }

        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pendingIntent = PendingIntent.getActivity(
            context,
            fileName.hashCode(),
            viewIntent,
            pendingFlags
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("Download ပြီးဆုံးပါပြီ")
            .setContentText(fileName)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        try {
            NotificationManagerCompat.from(context).notify(
                (System.currentTimeMillis() and 0x7FFFFFFF).toInt(),
                notification
            )
        } catch (_: SecurityException) {
        }
    }

    private fun showToast(message: String) {
        mainHandler.post {
            Toast.makeText(context, message, Toast.LENGTH_LONG).show()
        }
    }
}
