package site.ttak.movierecap

import android.Manifest
import android.annotation.SuppressLint
import android.app.Dialog
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var splashOverlay: View
    private lateinit var offlineOverlay: View
    private lateinit var offlineDetailText: TextView
    private lateinit var fullscreenContainer: FrameLayout
    private lateinit var btnPhoneCpuStudio: Button
    private lateinit var blobBridge: BlobDownloadBridge
    private lateinit var onDeviceEngine: OnDeviceVideoEngine
    private lateinit var onDeviceRenderBridge: OnDeviceRenderBridge
    private lateinit var phoneCpuStudioDialog: PhoneCpuStudioDialog

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingMultiVideoCallback: ((List<Uri>) -> Unit)? = null
    private var pendingSingleVideoCallback: ((Uri?) -> Unit)? = null
    private var pendingSingleImageCallback: ((Uri?) -> Unit)? = null
    private var pendingAudioPermissionRequest: PermissionRequest? = null
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var popupDialog: Dialog? = null
    private var popupWebView: WebView? = null

    private var splashDismissed = false
    private var lastBackPressedMs = 0L
    private val mainHandler = Handler(Looper.getMainLooper())

    companion object {
        private const val PREFS_NAME = "ttak_apk_config"
        private const val KEY_CUSTOM_SERVER_URL = "custom_server_url"
        private const val SPLASH_FAILSAFE_MS = 4500L
        private const val BACK_EXIT_WINDOW_MS = 2000L
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        if (callback == null) return@registerForActivityResult

        val uris = mutableListOf<Uri>()
        if (result.resultCode == RESULT_OK && result.data != null) {
            val data = result.data!!
            val clipData = data.clipData
            if (clipData != null && clipData.itemCount > 0) {
                for (i in 0 until clipData.itemCount) {
                    clipData.getItemAt(i)?.uri?.let { uris.add(it) }
                }
            } else {
                data.data?.let { uris.add(it) }
            }
        }
        callback.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    private val runtimePermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val audioReq = pendingAudioPermissionRequest
        pendingAudioPermissionRequest = null
        if (audioReq != null) {
            if (grants[Manifest.permission.RECORD_AUDIO] == true) {
                audioReq.grant(audioReq.resources)
            } else {
                audioReq.deny()
            }
        }
    }

    private val pickMultiVideosLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = pendingMultiVideoCallback
        pendingMultiVideoCallback = null
        val uris = mutableListOf<Uri>()
        if (result.resultCode == RESULT_OK && result.data != null) {
            val data = result.data!!
            val clip = data.clipData
            if (clip != null && clip.itemCount > 0) {
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i)?.uri?.let { uris.add(it) }
                }
            } else {
                data.data?.let { uris.add(it) }
            }
        }
        cb?.invoke(uris)
    }

    private val pickSingleVideoLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = pendingSingleVideoCallback
        pendingSingleVideoCallback = null
        val uri = if (result.resultCode == RESULT_OK) result.data?.data else null
        cb?.invoke(uri)
    }

    private val pickSingleImageLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = pendingSingleImageCallback
        pendingSingleImageCallback = null
        val uri = if (result.resultCode == RESULT_OK) result.data?.data else null
        cb?.invoke(uri)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureSystemBars()
        setContentView(R.layout.activity_main)

        val rootView = findViewById<View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        webView = findViewById(R.id.mainWebView)
        progressBar = findViewById(R.id.topProgressBar)
        splashOverlay = findViewById(R.id.splashOverlay)
        offlineOverlay = findViewById(R.id.offlineOverlay)
        offlineDetailText = findViewById(R.id.offlineDetailText)
        fullscreenContainer = findViewById(R.id.fullscreenContainer)
        btnPhoneCpuStudio = findViewById(R.id.btnPhoneCpuStudio)

        blobBridge = BlobDownloadBridge(applicationContext)
        onDeviceEngine = OnDeviceVideoEngine(applicationContext)
        phoneCpuStudioDialog = PhoneCpuStudioDialog(
            context = this,
            engine = onDeviceEngine,
            onPickMultipleVideos = { cb ->
                pendingMultiVideoCallback = cb
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "video/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                pickMultiVideosLauncher.launch(Intent.createChooser(intent, "Video Part များ ရွေးပါ"))
            },
            onPickSingleVideo = { cb ->
                pendingSingleVideoCallback = cb
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "video/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                pickSingleVideoLauncher.launch(Intent.createChooser(intent, "Video ဖိုင်ရွေးပါ"))
            },
            onPickSingleImage = { cb ->
                pendingSingleImageCallback = cb
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "image/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                pickSingleImageLauncher.launch(Intent.createChooser(intent, "Thumbnail ပုံရွေးပါ"))
            }
        )
        onDeviceRenderBridge = OnDeviceRenderBridge(
            context = applicationContext,
            webView = webView,
            engine = onDeviceEngine,
            baseOriginProvider = { getActiveServerUrl() },
            openStudioCallback = { tab -> phoneCpuStudioDialog.show(tab) }
        )

        btnPhoneCpuStudio.setOnClickListener {
            phoneCpuStudioDialog.show("merge")
        }

        setupOfflineControls()
        setupWebView(webView)
        setupBackNavigation()
        requestOptionalNotificationPermission()

        // Ensure splash screen never blocks indefinitely even on slow connections
        mainHandler.postDelayed({ dismissSplash() }, SPLASH_FAILSAFE_MS)

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
            dismissSplash()
        } else {
            loadActiveServerUrl()
        }
    }

    private fun configureSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(window, true)
        window.statusBarColor = Color.parseColor("#0B0F19")
        window.navigationBarColor = Color.parseColor("#0B0F19")
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
    }

    private fun requestOptionalNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val hasNotify = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasNotify) {
                runtimePermissionLauncher.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
            }
        }
    }

    private fun getActiveServerUrl(): String {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val custom = prefs.getString(KEY_CUSTOM_SERVER_URL, null)?.trim()
        return if (!custom.isNullOrBlank() && (custom.startsWith("https://") || custom.startsWith("http://"))) {
            custom
        } else {
            BuildConfig.APP_URL
        }
    }

    private fun saveCustomServerUrl(url: String?) {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().apply {
            if (url.isNullOrBlank()) {
                remove(KEY_CUSTOM_SERVER_URL)
            } else {
                putString(KEY_CUSTOM_SERVER_URL, url.trim())
            }
            apply()
        }
    }

    private fun loadActiveServerUrl() {
        val targetUrl = getActiveServerUrl()
        if (!isNetworkAvailable()) {
            showOfflineScreen("အင်တာနက် ချိတ်ဆက်မှု မရှိသေးပါ ($targetUrl)")
            dismissSplash()
            return
        }
        offlineOverlay.visibility = View.GONE
        webView.loadUrl(targetUrl)
    }

    private fun setupOfflineControls() {
        findViewById<Button>(R.id.btnRetryConnection).setOnClickListener {
            loadActiveServerUrl()
        }
        findViewById<Button>(R.id.btnChangeServerUrl).setOnClickListener {
            showServerUrlDialog()
        }
    }

    private fun showServerUrlDialog() {
        val input = EditText(this).apply {
            setText(getActiveServerUrl())
            hint = "https://ttakb.site"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setTextColor(Color.parseColor("#F8FAFC"))
            setHintTextColor(Color.parseColor("#64748B"))
            setPadding(48, 32, 48, 32)
        }

        val container = FrameLayout(this).apply {
            setPadding(36, 16, 36, 8)
            addView(input)
        }

        AlertDialog.Builder(this, R.style.Theme_TTAKMovieRecap_Dialog)
            .setTitle("Website URL ပြောင်းလဲရန်")
            .setMessage("TTAK MOVIE RECAP ဖွင့်လိုသော Website URL ကို ထည့်သွင်းပါ (ဥပမာ - https://ttakb.site)")
            .setView(container)
            .setPositiveButton("သိမ်းပြီးဖွင့်မည်") { _, _ ->
                val raw = input.text?.toString()?.trim() ?: ""
                val normalized = when {
                    raw.isBlank() -> ""
                    raw.startsWith("https://") || raw.startsWith("http://") -> raw
                    else -> "https://$raw"
                }
                if (normalized.isNotBlank() && URLUtil.isValidUrl(normalized)) {
                    saveCustomServerUrl(normalized)
                    loadActiveServerUrl()
                } else {
                    Toast.makeText(this, "URL ပုံစံ မမှန်ကန်ပါ", Toast.LENGTH_SHORT).show()
                }
            }
            .setNeutralButton("Default ပြန်ထားမည်") { _, _ ->
                saveCustomServerUrl(null)
                loadActiveServerUrl()
            }
            .setNegativeButton("ပယ်ဖျက်မည်", null)
            .show()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView(targetWebView: WebView) {
        val settings = targetWebView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = true
        settings.allowContentAccess = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.loadsImagesAutomatically = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
        settings.setSupportMultipleWindows(true)
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.userAgentString = buildCleanChromeUserAgent(settings.userAgentString)

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(targetWebView, true)

        targetWebView.overScrollMode = View.OVER_SCROLL_NEVER
        targetWebView.setBackgroundColor(Color.parseColor("#0B0F19"))
        targetWebView.addJavascriptInterface(blobBridge, BlobDownloadBridge.JS_BRIDGE_NAME)
        targetWebView.addJavascriptInterface(onDeviceRenderBridge, OnDeviceRenderBridge.JS_BRIDGE_NAME)

        targetWebView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val path = request?.url?.path ?: return super.shouldInterceptRequest(view, request)
                if (path.startsWith(OnDeviceVideoEngine.VIRTUAL_MEDIA_PREFIX)) {
                    val fileName = path.removePrefix(OnDeviceVideoEngine.VIRTUAL_MEDIA_PREFIX)
                    val rangeHeader = request.requestHeaders?.entries
                        ?.firstOrNull { it.key.equals("Range", ignoreCase = true) }
                        ?.value
                    return onDeviceEngine.serveLocalMediaRequest(fileName, rangeHeader)
                        ?: super.shouldInterceptRequest(view, request)
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                return handleUrlNavigation(uri)
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                progressBar.visibility = View.VISIBLE
                progressBar.progress = 10
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                progressBar.visibility = View.GONE
                CookieManager.getInstance().flush()
                injectDownloadMetadataObserver(view)
                dismissSplash()
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val reason = error?.description?.toString() ?: "Connection error"
                    showOfflineScreen(reason)
                    dismissSplash()
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                val code = errorResponse?.statusCode ?: 0
                if (request?.isForMainFrame == true && (code == 404 || code >= 500)) {
                    showOfflineScreen("Server Error HTTP $code (${request.url})")
                    dismissSplash()
                }
            }
        }

        targetWebView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress >= 100) {
                    progressBar.visibility = View.GONE
                    dismissSplash()
                } else {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                    if (newProgress >= 85) {
                        dismissSplash()
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback

                val allowMultiple =
                    fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                val acceptTypes = fileChooserParams?.acceptTypes.orEmpty()
                val resolvedMimes = resolveAcceptedMimeTypes(acceptTypes)

                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (resolvedMimes.size == 1) resolvedMimes.first() else "*/*"
                    if (resolvedMimes.size > 1) {
                        putExtra(Intent.EXTRA_MIME_TYPES, resolvedMimes.toTypedArray())
                    }
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple)
                }

                return try {
                    fileChooserLauncher.launch(Intent.createChooser(intent, "ဖိုင်ရွေးချယ်ပါ"))
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    Toast.makeText(
                        this@MainActivity,
                        "File picker ဖွင့်မရပါ",
                        Toast.LENGTH_SHORT
                    ).show()
                    false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                val req = request ?: return
                val wantsAudio = req.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (wantsAudio) {
                    val hasAudio = ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.RECORD_AUDIO
                    ) == PackageManager.PERMISSION_GRANTED
                    if (hasAudio) {
                        req.grant(req.resources)
                    } else {
                        pendingAudioPermissionRequest = req
                        runtimePermissionLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
                    }
                } else {
                    req.grant(req.resources)
                }
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                fullscreenContainer.removeAllViews()
                fullscreenContainer.addView(
                    view,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                fullscreenContainer.visibility = View.VISIBLE
                setFullscreenSystemBars(true)
            }

            override fun onHideCustomView() {
                exitFullscreenVideo()
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                openPopupWebViewDialog(transport, resultMsg)
                return true
            }
        }

        targetWebView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            handleWebViewDownload(url, userAgent, contentDisposition, mimeType)
        }
    }

    /**
     * Opens a dedicated popup WebView Dialog so Firebase `signInWithPopup` (Google Sign-In)
     * works natively and communicates OAuth results back to the opener WebView.
     */
    @SuppressLint("SetJavaScriptEnabled")
    private fun openPopupWebViewDialog(
        transport: WebView.WebViewTransport,
        resultMsg: Message
    ) {
        closePopupDialog()

        val childWebView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.setSupportMultipleWindows(true)
            settings.javaScriptCanOpenWindowsAutomatically = true
            settings.userAgentString = buildCleanChromeUserAgent(settings.userAgentString)
            setBackgroundColor(Color.parseColor("#0B0F19"))
        }

        CookieManager.getInstance().setAcceptThirdPartyCookies(childWebView, true)

        childWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                val scheme = uri.scheme?.lowercase() ?: ""
                if (scheme != "http" && scheme != "https") {
                    openExternalIntent(uri)
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
            }
        }

        childWebView.webChromeClient = object : WebChromeClient() {
            override fun onCloseWindow(window: WebView?) {
                CookieManager.getInstance().flush()
                closePopupDialog()
            }
        }

        val rootLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#0B0F19"))
        }

        val headerBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#131A2A"))
            setPadding(36, 20, 24, 20)
        }

        val titleView = TextView(this).apply {
            text = "TTAK Sign-In"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 15f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val closeBtn = TextView(this).apply {
            text = "✕"
            setTextColor(Color.parseColor("#F59E0B"))
            textSize = 18f
            setPadding(24, 8, 24, 8)
            setOnClickListener { closePopupDialog() }
        }

        headerBar.addView(titleView)
        headerBar.addView(closeBtn)
        rootLayout.addView(
            headerBar,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        )
        rootLayout.addView(
            childWebView,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        )

        val dialog = Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen).apply {
            setContentView(rootLayout)
            setCancelable(true)
            setOnDismissListener {
                CookieManager.getInstance().flush()
                popupWebView?.destroy()
                popupWebView = null
                popupDialog = null
            }
        }

        popupWebView = childWebView
        popupDialog = dialog
        dialog.show()

        transport.webView = childWebView
        resultMsg.sendToTarget()
    }

    private fun closePopupDialog() {
        popupDialog?.let {
            if (it.isShowing) it.dismiss()
        }
        popupDialog = null
        popupWebView = null
    }

    /**
     * Strips WebView-only tokens (`; wv` and `Version/X.X`) so Google OAuth recognizes
     * the embedded browser cleanly without returning `403 disallowed_useragent`.
     */
    private fun buildCleanChromeUserAgent(defaultUa: String): String {
        val cleaned = defaultUa
            .replace("; wv", "")
            .replace(Regex("Version/[0-9.]+\\s*"), "")
            .trim()
        return if (cleaned.contains("Chrome/")) {
            cleaned
        } else {
            "Mozilla/5.0 (Linux; Android ${Build.VERSION.RELEASE}; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
        }
    }

    private fun handleUrlNavigation(uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: ""

        // Non-HTTP(S) schemes (Telegram, Messenger, KBZPay, WavePay, tel, mailto, intent)
        if (scheme != "http" && scheme != "https") {
            openExternalIntent(uri)
            return true
        }

        // Open Telegram/Facebook/YouTube external links outside the app shell
        if (
            host == "t.me" ||
            host.endsWith(".t.me") ||
            host == "telegram.me" ||
            host == "m.me"
        ) {
            openExternalIntent(uri)
            return true
        }

        // Keep TTAK website, Cloud Run, Firebase Auth, Google Sign-In, and R2 links inside WebView
        val activeHost = Uri.parse(getActiveServerUrl()).host?.lowercase() ?: ""
        val keepInside = host == activeHost ||
            host == "ttak.site" ||
            host.endsWith(".ttak.site") ||
            host == "ttakb.site" ||
            host.endsWith(".ttakb.site") ||
            host.endsWith(".run.app") ||
            host.endsWith(".firebaseapp.com") ||
            host.endsWith(".web.app") ||
            host == "accounts.google.com" ||
            host.endsWith(".google.com") ||
            host.endsWith(".googleapis.com") ||
            host.endsWith(".googleusercontent.com") ||
            host.endsWith(".r2.cloudflarestorage.com")

        if (!keepInside) {
            openExternalIntent(uri)
            return true
        }
        return false
    }

    private fun openExternalIntent(uri: Uri) {
        try {
            val intent = if (uri.scheme.equals("intent", ignoreCase = true)) {
                Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
            } else {
                Intent(Intent.ACTION_VIEW, uri)
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "ဤ Link ကိုဖွင့်ရန် သက်ဆိုင်ရာ App မရှိသေးပါ", Toast.LENGTH_SHORT).show()
        } catch (_: Exception) {
        }
    }

    /**
     * Observes `<a download="filename.mp4" href="blob:...">` clicks inside the WebView at runtime
     * so Blob downloads preserve the exact sanitized filename generated by the website,
     * with zero modifications to original website source code.
     */
    private fun injectDownloadMetadataObserver(view: WebView?) {
        val js = """
            (function() {
              if (window.__ttakApkDownloadHooked) return;
              window.__ttakApkDownloadHooked = true;
              window.__ttakLastDownloadName = '';
              window.__ttakLastBlobUrl = '';
              const origClick = HTMLAnchorElement.prototype.click;
              HTMLAnchorElement.prototype.click = function() {
                try {
                  if (this.download) window.__ttakLastDownloadName = String(this.download);
                  if (this.href && this.href.indexOf('blob:') === 0) {
                    window.__ttakLastBlobUrl = String(this.href);
                  }
                } catch (e) {}
                return origClick.apply(this, arguments);
              };
              document.addEventListener('click', function(ev) {
                try {
                  const a = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;
                  if (a) {
                    if (a.download) window.__ttakLastDownloadName = String(a.download);
                    if (a.href && a.href.indexOf('blob:') === 0) {
                      window.__ttakLastBlobUrl = String(a.href);
                    }
                  }
                } catch (e) {}
              }, true);
            })();
        """.trimIndent()
        view?.evaluateJavascript(js, null)
    }

    private fun handleWebViewDownload(
        url: String,
        userAgent: String?,
        contentDisposition: String?,
        mimeType: String?
    ) {
        val guessedName = URLUtil.guessFileName(url, contentDisposition, mimeType)

        if (url.startsWith("blob:")) {
            streamBlobUrlToNativeBridge(url, guessedName, mimeType ?: "video/mp4")
            return
        }

        if (url.startsWith("data:")) {
            blobBridge.downloadDataUrl(url, guessedName, mimeType)
            return
        }

        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            return
        }

        try {
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                if (!mimeType.isNullOrBlank()) {
                    setMimeType(mimeType)
                }
                val cookies = CookieManager.getInstance().getCookie(url)
                if (!cookies.isNullOrBlank()) {
                    addRequestHeader("Cookie", cookies)
                }
                if (!userAgent.isNullOrBlank()) {
                    addRequestHeader("User-Agent", userAgent)
                }
                setTitle(guessedName)
                setDescription("TTAK MOVIE RECAP မှ Download ချနေပါသည်...")
                setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
                )
                setDestinationInExternalPublicDir(
                    Environment.DIRECTORY_DOWNLOADS,
                    "TTAK_Recap/$guessedName"
                )
            }
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(request)
            Toast.makeText(
                this,
                "Download စတင်နေပါသည်: $guessedName",
                Toast.LENGTH_LONG
            ).show()
        } catch (e: Exception) {
            Toast.makeText(
                this,
                "Download မအောင်မြင်ပါ: ${e.localizedMessage ?: "Error"}",
                Toast.LENGTH_LONG
            ).show()
        }
    }

    private fun streamBlobUrlToNativeBridge(
        blobUrl: String,
        fallbackName: String,
        fallbackMime: String
    ) {
        val safeUrlJson = JSONObject.quote(blobUrl)
        val safeNameJson = JSONObject.quote(fallbackName)
        val safeMimeJson = JSONObject.quote(fallbackMime)

        val js = """
            (async function() {
              const bridge = window.${BlobDownloadBridge.JS_BRIDGE_NAME};
              if (!bridge) return;
              const blobUrl = $safeUrlJson;
              const fallbackName = $safeNameJson;
              const fallbackMime = $safeMimeJson;
              let downloadId = '';
              try {
                const resp = await fetch(blobUrl);
                if (!resp.ok) throw new Error('Blob fetch failed (' + resp.status + ')');
                const blob = await resp.blob();
                const mime = (blob && blob.type) ? blob.type : fallbackMime;
                const preferredName = (window.__ttakLastDownloadName && window.__ttakLastDownloadName.trim())
                  ? window.__ttakLastDownloadName.trim()
                  : fallbackName;
                downloadId = bridge.beginDownload(preferredName, mime);
                if (!downloadId) return;

                const CHUNK_SIZE = 1024 * 1024 * 1.5; // 1.5MB chunks for smooth Android IPC
                let offset = 0;
                while (offset < blob.size) {
                  const slice = blob.slice(offset, Math.min(offset + CHUNK_SIZE, blob.size));
                  const buf = await slice.arrayBuffer();
                  const bytes = new Uint8Array(buf);
                  let binary = '';
                  const step = 0x8000;
                  for (let i = 0; i < bytes.length; i += step) {
                    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
                  }
                  const ok = bridge.appendChunk(downloadId, btoa(binary));
                  if (!ok) return;
                  offset += slice.size;
                }
                bridge.finishDownload(downloadId);
              } catch (err) {
                if (downloadId) {
                  bridge.cancelDownload(downloadId, String(err && err.message ? err.message : err));
                }
              }
            })();
        """.trimIndent()

        webView.evaluateJavascript(js, null)
    }

    private fun resolveAcceptedMimeTypes(acceptTypes: Array<String>): List<String> {
        val result = linkedSetOf<String>()
        for (raw in acceptTypes) {
            raw.split(',').forEach { token ->
                val item = token.trim()
                if (item.isEmpty()) return@forEach
                when {
                    item.contains("/") -> result.add(item)
                    item.startsWith(".") -> {
                        val ext = item.removePrefix(".").lowercase()
                        val mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                        if (mapped != null) {
                            result.add(mapped)
                        } else {
                            result.add("*/*")
                        }
                    }
                    else -> result.add("*/*")
                }
            }
        }
        return if (result.isEmpty() || result.contains("*/*")) {
            listOf("*/*")
        } else {
            result.toList()
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    exitFullscreenVideo()
                    return
                }
                if (popupDialog?.isShowing == true) {
                    if (popupWebView?.canGoBack() == true) {
                        popupWebView?.goBack()
                    } else {
                        closePopupDialog()
                    }
                    return
                }
                if (webView.canGoBack()) {
                    webView.goBack()
                    return
                }
                val now = System.currentTimeMillis()
                if (now - lastBackPressedMs < BACK_EXIT_WINDOW_MS) {
                    finish()
                } else {
                    lastBackPressedMs = now
                    Toast.makeText(
                        this@MainActivity,
                        "ထွက်ရန် နောက်တစ်ကြိမ် ထပ်နှိပ်ပါ",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        })
    }

    private fun exitFullscreenVideo() {
        if (customView == null) return
        fullscreenContainer.removeAllViews()
        fullscreenContainer.visibility = View.GONE
        customView = null
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
        setFullscreenSystemBars(false)
    }

    private fun setFullscreenSystemBars(hide: Boolean) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        if (hide) {
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    private fun dismissSplash() {
        if (splashDismissed) return
        splashDismissed = true
        splashOverlay.animate()
            .alpha(0f)
            .setDuration(260)
            .withEndAction {
                splashOverlay.visibility = View.GONE
            }
            .start()
    }

    private fun showOfflineScreen(detail: String) {
        offlineDetailText.text = detail
        offlineOverlay.visibility = View.VISIBLE
    }

    private fun isNetworkAvailable(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return true
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        phoneCpuStudioDialog.dismiss()
        if (isFinishing) {
            onDeviceEngine.cancelActiveJob()
            RenderForegroundService.stop(applicationContext)
        }
        closePopupDialog()
        blobBridge.releaseAll()
        webView.destroy()
        super.onDestroy()
    }
}
