package site.ttak.movierecap

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.widget.AppCompatButton

/**
 * Native Obsidian-Slate "Phone CPU Studio" dialog inside the Android APK allowing users to:
 * 1. Merge multiple MP4 video parts (Part 1 + Part 2 + Part 3...) using parallel Phone CPU Workers.
 * 2. Render / resize / mirror-flip a video and optionally prepend a Thumbnail Cover image
 *    across parallel Phone CPU Workers with Foreground Service background protection.
 */
class PhoneCpuStudioDialog(
    private val context: Context,
    private val engine: OnDeviceVideoEngine,
    private val onPickMultipleVideos: ((List<Uri>) -> Unit) -> Unit,
    private val onPickSingleVideo: ((Uri?) -> Unit) -> Unit,
    private val onPickSingleImage: ((Uri?) -> Unit) -> Unit
) {

    private var dialog: Dialog? = null
    private var activeTab = "merge" // "merge" | "render"
    private var isProcessing = false

    private val selectedPartUris = mutableListOf<Uri>()
    private var renderVideoUri: Uri? = null
    private var renderThumbUri: Uri? = null

    private var tabMergeBtn: TextView? = null
    private var tabRenderBtn: TextView? = null
    private var mergeSection: LinearLayout? = null
    private var renderSection: LinearLayout? = null
    private var partsListContainer: LinearLayout? = null
    private var renderVideoLabel: TextView? = null
    private var renderThumbLabel: TextView? = null

    private var workerSpinner: Spinner? = null
    private var aspectSpinner: Spinner? = null
    private var fitSpinner: Spinner? = null
    private var hdCheckBox: CheckBox? = null
    private var mirrorCheckBox: CheckBox? = null

    private var progressPanel: LinearLayout? = null
    private var progressBar: ProgressBar? = null
    private var progressLabel: TextView? = null
    private var resultCard: LinearLayout? = null
    private var resultText: TextView? = null
    private var actionButton: AppCompatButton? = null
    private var cancelButton: AppCompatButton? = null

    private val workerValues = listOf(0, 2, 3, 4, 1)
    private val aspectValues = listOf("original", "9:16", "16:9", "4:5", "1:1")
    private val aspectLabels = listOf(
        "Original (မူရင်းအချိုး)",
        "9:16 (TikTok / Reels / Shorts)",
        "16:9 (YouTube Landscape)",
        "4:5 (Facebook Feed)",
        "1:1 (Square)"
    )
    private val fitValues = listOf("pad", "crop")
    private val fitLabels = listOf("Pad (ဘေးအနက်ခံ)", "Crop (အပြည့်ဖြတ်)")

    fun show(initialTab: String = "merge") {
        activeTab = if (initialTab == "render") "render" else "merge"
        dismiss()

        val cpuCores = engine.getDeviceCpuCores()
        val recommendedWorkers = engine.resolveEffectiveWorkerCount(0)
        val workerLabels = listOf(
            "Auto (${recommendedWorkers}x Parallel Workers · $cpuCores Cores)",
            "2x Phone CPU Workers (Balanced)",
            "3x Phone CPU Workers (Fast)",
            "4x Phone CPU Workers (Max Turbo)",
            "1x Single Worker (Low RAM Safe)"
        )

        val root = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#0B0F19"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        // Top Header
        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#131A2A"))
            setPadding(dp(18), dp(14), dp(14), dp(14))
        }
        val titleCol = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleCol.addView(TextView(context).apply {
            text = "⚡ Phone CPU Workers Studio"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
        })
        titleCol.addView(TextView(context).apply {
            text = "$cpuCores CPU Cores · Background Run & Parallel Workers Ready"
            setTextColor(Color.parseColor("#2DD4BF"))
            textSize = 11f
        })
        val closeBtn = TextView(context).apply {
            text = "✕"
            setTextColor(Color.parseColor("#F59E0B"))
            textSize = 20f
            setPadding(dp(12), dp(4), dp(8), dp(4))
            setOnClickListener {
                if (isProcessing) {
                    Toast.makeText(
                        context,
                        "Background တွင် ဆက်လက် Run နေပါမည် (Status Bar တွင် ကြည့်နိုင်ပါသည်)",
                        Toast.LENGTH_LONG
                    ).show()
                }
                dismiss()
            }
        }
        header.addView(titleCol)
        header.addView(closeBtn)
        root.addView(header)

        // Tab Switcher
        val tabRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(16), dp(12), dp(16), dp(8))
        }
        tabMergeBtn = buildTabButton("Part ပေါင်းမည် (Merge)") { switchTab("merge") }
        tabRenderBtn = buildTabButton("Video Render / Cover") { switchTab("render") }
        tabRow.addView(tabMergeBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = dp(6)
        })
        tabRow.addView(tabRenderBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(6)
        })
        root.addView(tabRow)

        // Scrollable Body
        val scroll = ScrollView(context).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        val body = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), dp(28))
        }

        // Background Mode & Battery Optimization Guard Card
        val bgCard = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = cardDrawable("#101D29", "#1E3A5F")
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }
        val isIgnoringBattery = isBatteryOptimizationIgnored()
        bgCard.addView(TextView(context).apply {
            text = if (isIgnoringBattery) {
                "✓ Background Run အဆင်သင့်ဖြစ်နေပါပြီ — Screen ပိတ် / App ပြောင်းသော်လည်း Render မပိတ်ပါ"
            } else {
                "🛡️ Background Foreground Service ဖွင့်ထားပါသည် (ဖုန်းမပိတ်သွားစေရန် Battery Optimization ပိတ်ပေးထားနိုင်ပါသည်)"
            }
            setTextColor(Color.parseColor(if (isIgnoringBattery) "#2DD4BF" else "#FBBF24"))
            textSize = 11f
        })
        if (!isIgnoringBattery) {
            bgCard.addView(buildSecondaryButton("🔋 Background မပိတ်အောင် Battery ခွင့်ပြုချက်ဖွင့်မည်") {
                requestIgnoreBatteryOptimizations()
            }, matchWrapParams(top = 8))
        }
        body.addView(bgCard, matchWrapParams(top = 2))

        // Section 1: Merge Parts
        mergeSection = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
        }
        mergeSection?.addView(TextView(context).apply {
            text = "ပေါင်းစပ်လိုသော Video Part များကို ရွေးချယ်ပါ (Workers များဖြင့် တစ်ပြိုင်နက် ပေါင်းပေးမည်)"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 12f
        }, matchWrapParams(top = 10))
        val addPartsBtn = buildSecondaryButton("+ ဖုန်းထဲမှ Video Part များ ရွေးထည့်မည်") {
            if (isProcessing) return@buildSecondaryButton
            onPickMultipleVideos { uris ->
                if (uris.isNotEmpty()) {
                    selectedPartUris.addAll(uris)
                    refreshPartsList()
                }
            }
        }
        mergeSection?.addView(addPartsBtn, matchWrapParams(top = 8))
        partsListContainer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
        }
        mergeSection?.addView(partsListContainer, matchWrapParams(top = 10))
        body.addView(mergeSection)

        // Section 2: Single Video Render + Optional Thumbnail Cover
        renderSection = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
        }
        renderVideoLabel = TextView(context).apply {
            text = "Video မရွေးရသေးပါ"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 13f
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = cardDrawable("#131A2A", "#253047")
        }
        renderSection?.addView(renderVideoLabel, matchWrapParams(top = 10))
        renderSection?.addView(buildSecondaryButton("+ ဖုန်းထဲမှ Video ဖိုင်ရွေးမည်") {
            if (isProcessing) return@buildSecondaryButton
            onPickSingleVideo { uri ->
                if (uri != null) {
                    renderVideoUri = uri
                    renderVideoLabel?.text = "✓ Video: ${resolveDisplayName(uri)}"
                }
            }
        }, matchWrapParams(top = 8))

        renderThumbLabel = TextView(context).apply {
            text = "Thumbnail Cover (မထည့်လည်းရပါသည်)"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 12f
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = cardDrawable("#131A2A", "#253047")
        }
        renderSection?.addView(renderThumbLabel, matchWrapParams(top = 12))
        renderSection?.addView(buildSecondaryButton("+ Thumbnail Cover ပုံရွေးမည် (Optional)") {
            if (isProcessing) return@buildSecondaryButton
            onPickSingleImage { uri ->
                renderThumbUri = uri
                renderThumbLabel?.text = if (uri != null) {
                    "✓ Cover (2s Intro): ${resolveDisplayName(uri)}"
                } else {
                    "Thumbnail Cover (မထည့်လည်းရပါသည်)"
                }
            }
        }, matchWrapParams(top = 8))
        body.addView(renderSection)

        // Shared Worker & Render Options Card
        val optionsCard = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = cardDrawable("#131A2A", "#253047")
            setPadding(dp(14), dp(14), dp(14), dp(14))
        }
        optionsCard.addView(TextView(context).apply {
            text = "⚡ Phone CPU Workers & Output Settings"
            setTextColor(Color.parseColor("#F59E0B"))
            textSize = 12f
            setTypeface(null, Typeface.BOLD)
        })

        optionsCard.addView(TextView(context).apply {
            text = "Parallel Phone CPU Workers (Render မြန်နှုန်း)"
            setTextColor(Color.parseColor("#2DD4BF"))
            textSize = 11f
        }, matchWrapParams(top = 10))
        workerSpinner = createDarkSpinner(workerLabels)
        optionsCard.addView(workerSpinner, matchWrapParams(top = 4))

        optionsCard.addView(TextView(context).apply {
            text = "Aspect Ratio"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 11f
        }, matchWrapParams(top = 10))
        aspectSpinner = createDarkSpinner(aspectLabels)
        optionsCard.addView(aspectSpinner, matchWrapParams(top = 4))

        optionsCard.addView(TextView(context).apply {
            text = "Framing Mode"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 11f
        }, matchWrapParams(top = 10))
        fitSpinner = createDarkSpinner(fitLabels)
        optionsCard.addView(fitSpinner, matchWrapParams(top = 4))

        hdCheckBox = CheckBox(context).apply {
            text = "1080p Full HD ထုတ်မည် (မရွေးလျှင် 720p ပိုမြန်ဆန်)"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 12f
        }
        optionsCard.addView(hdCheckBox, matchWrapParams(top = 10))

        mirrorCheckBox = CheckBox(context).apply {
            text = "Anti-Copyright Mirror Flip (ဘယ်ညာလှန်မည်)"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 12f
        }
        optionsCard.addView(mirrorCheckBox, matchWrapParams(top = 4))

        body.addView(optionsCard, matchWrapParams(top = 14))

        // Progress Panel
        progressPanel = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = cardDrawable("#131A2A", "#F59E0B")
            setPadding(dp(14), dp(14), dp(14), dp(14))
            visibility = View.GONE
        }
        progressLabel = TextView(context).apply {
            text = "⚡ Phone CPU Workers ဖြင့် Render လုပ်နေပါသည်..."
            setTextColor(Color.parseColor("#FBBF24"))
            textSize = 12f
            setTypeface(null, Typeface.BOLD)
        }
        progressBar = ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
        }
        progressPanel?.addView(progressLabel)
        progressPanel?.addView(progressBar, matchWrapParams(top = 8))
        progressPanel?.addView(TextView(context).apply {
            text = "Screen ပိတ်ထားလည်း / အခြား App သုံးနေလည်း Background တွင် ဆက်လက်အလုပ်လုပ်နေပါမည်"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 11f
        }, matchWrapParams(top = 6))
        body.addView(progressPanel, matchWrapParams(top = 14))

        // Result Card
        resultCard = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = cardDrawable("#0D2622", "#2DD4BF")
            setPadding(dp(14), dp(14), dp(14), dp(14))
            visibility = View.GONE
        }
        resultText = TextView(context).apply {
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 12f
        }
        resultCard?.addView(resultText)
        body.addView(resultCard, matchWrapParams(top = 14))

        // Action & Cancel Buttons
        actionButton = AppCompatButton(context).apply {
            text = "⚡ Phone CPU Workers ဖြင့် စတင်မည်"
            isAllCaps = false
            setTextColor(Color.parseColor("#0B0F19"))
            textSize = 14f
            setTypeface(null, Typeface.BOLD)
            background = solidDrawable("#F59E0B", 12)
            setPadding(dp(16), dp(14), dp(16), dp(14))
            setOnClickListener { startActiveOperation() }
        }
        body.addView(actionButton, matchWrapParams(top = 16))

        cancelButton = AppCompatButton(context).apply {
            text = "Workers အားလုံး ရပ်တန့်မည် (Cancel)"
            isAllCaps = false
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 13f
            background = cardDrawable("#3B1419", "#EF4444")
            setPadding(dp(16), dp(12), dp(16), dp(12))
            visibility = View.GONE
            setOnClickListener {
                engine.cancelActiveJob()
                setProcessingUi(false)
                Toast.makeText(context, "Render ရပ်တန့်လိုက်ပါပြီ", Toast.LENGTH_SHORT).show()
            }
        }
        body.addView(cancelButton, matchWrapParams(top = 10))

        scroll.addView(body)
        root.addView(scroll)

        refreshPartsList()
        switchTab(activeTab)

        dialog = Dialog(context, android.R.style.Theme_Black_NoTitleBar_Fullscreen).apply {
            setContentView(root)
            setCancelable(true)
            show()
        }
    }

    fun dismiss() {
        dialog?.let {
            if (it.isShowing) it.dismiss()
        }
        dialog = null
    }

    private fun isBatteryOptimizationIgnored(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    @SuppressLint("BatteryLife")
    private fun requestIgnoreBatteryOptimizations() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(fallback)
            } catch (_: Exception) {
                Toast.makeText(context, "Settings → Battery တွင် ဖွင့်ပေးနိုင်ပါသည်", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun switchTab(tab: String) {
        activeTab = tab
        val isMerge = tab == "merge"
        mergeSection?.visibility = if (isMerge) View.VISIBLE else View.GONE
        renderSection?.visibility = if (isMerge) View.GONE else View.VISIBLE

        tabMergeBtn?.apply {
            background = if (isMerge) solidDrawable("#F59E0B", 10) else cardDrawable("#131A2A", "#253047")
            setTextColor(Color.parseColor(if (isMerge) "#0B0F19" else "#94A3B8"))
        }
        tabRenderBtn?.apply {
            background = if (!isMerge) solidDrawable("#F59E0B", 10) else cardDrawable("#131A2A", "#253047")
            setTextColor(Color.parseColor(if (!isMerge) "#0B0F19" else "#94A3B8"))
        }
        actionButton?.text = if (isMerge) {
            "⚡ Phone CPU Workers ဖြင့် Part များပေါင်းမည်"
        } else {
            "⚡ Phone CPU Workers ဖြင့် Render ထုတ်မည်"
        }
    }

    private fun refreshPartsList() {
        val container = partsListContainer ?: return
        container.removeAllViews()
        if (selectedPartUris.isEmpty()) {
            container.addView(TextView(context).apply {
                text = "Video Part များ မရွေးရသေးပါ (အနည်းဆုံး ၂ ခု ရွေးပါ)"
                setTextColor(Color.parseColor("#64748B"))
                textSize = 12f
                gravity = Gravity.CENTER
                setPadding(dp(12), dp(18), dp(12), dp(18))
                background = cardDrawable("#131A2A", "#253047")
            })
            return
        }

        selectedPartUris.forEachIndexed { index, uri ->
            val row = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = cardDrawable("#131A2A", "#253047")
                setPadding(dp(12), dp(10), dp(8), dp(10))
            }
            val label = TextView(context).apply {
                text = "Part ${index + 1} · ${resolveDisplayName(uri)}"
                setTextColor(Color.parseColor("#F8FAFC"))
                textSize = 12f
                maxLines = 1
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            val upBtn = TextView(context).apply {
                text = "▲"
                setTextColor(Color.parseColor("#2DD4BF"))
                textSize = 14f
                setPadding(dp(8), dp(4), dp(8), dp(4))
                setOnClickListener {
                    if (!isProcessing && index > 0) {
                        val item = selectedPartUris.removeAt(index)
                        selectedPartUris.add(index - 1, item)
                        refreshPartsList()
                    }
                }
            }
            val downBtn = TextView(context).apply {
                text = "▼"
                setTextColor(Color.parseColor("#2DD4BF"))
                textSize = 14f
                setPadding(dp(8), dp(4), dp(8), dp(4))
                setOnClickListener {
                    if (!isProcessing && index < selectedPartUris.lastIndex) {
                        val item = selectedPartUris.removeAt(index)
                        selectedPartUris.add(index + 1, item)
                        refreshPartsList()
                    }
                }
            }
            val removeBtn = TextView(context).apply {
                text = "✕"
                setTextColor(Color.parseColor("#EF4444"))
                textSize = 14f
                setPadding(dp(8), dp(4), dp(8), dp(4))
                setOnClickListener {
                    if (!isProcessing) {
                        selectedPartUris.removeAt(index)
                        refreshPartsList()
                    }
                }
            }
            row.addView(label)
            row.addView(upBtn)
            row.addView(downBtn)
            row.addView(removeBtn)
            container.addView(row, matchWrapParams(top = if (index == 0) 0 else 6))
        }
    }

    private fun startActiveOperation() {
        if (isProcessing) return
        val workers = workerValues.getOrElse(workerSpinner?.selectedItemPosition ?: 0) { 0 }
        val aspect = aspectValues.getOrElse(aspectSpinner?.selectedItemPosition ?: 0) { "original" }
        val fit = fitValues.getOrElse(fitSpinner?.selectedItemPosition ?: 0) { "pad" }
        val hd = hdCheckBox?.isChecked == true
        val mirror = mirrorCheckBox?.isChecked == true

        val options = OnDeviceVideoEngine.RenderOptions(
            aspectRatio = aspect,
            fitMode = fit,
            outputHD = hd,
            mirrorFlip = mirror,
            workerCount = workers,
            outputBaseName = if (activeTab == "merge") "ttak_merged_parts" else "ttak_phone_render"
        )

        resultCard?.visibility = View.GONE

        if (activeTab == "merge") {
            if (selectedPartUris.size < 2) {
                Toast.makeText(context, "အနည်းဆုံး Video Part ၂ ခု ရွေးချယ်ပေးပါ", Toast.LENGTH_SHORT).show()
                return
            }
            setProcessingUi(true)
            engine.mergeParts(selectedPartUris.toList(), options, createDialogCallback())
        } else {
            val src = renderVideoUri
            if (src == null) {
                Toast.makeText(context, "Render ထုတ်မည့် Video ဖိုင်ကို အရင်ရွေးပေးပါ", Toast.LENGTH_SHORT).show()
                return
            }
            setProcessingUi(true)
            engine.renderVideoWithOptionalThumbnail(
                videoSource = src.toString(),
                thumbnailUriOrDataUrl = renderThumbUri?.toString(),
                introDurationSec = 2.0,
                options = options,
                callback = createDialogCallback()
            )
        }
    }

    private fun createDialogCallback(): OnDeviceVideoEngine.Callback {
        return object : OnDeviceVideoEngine.Callback {
            override fun onProgress(percent: Int, statusMessage: String) {
                progressBar?.progress = percent.coerceIn(0, 100)
                progressLabel?.text = statusMessage
            }

            override fun onComplete(result: OnDeviceVideoEngine.RenderSuccess) {
                setProcessingUi(false)
                val dimInfo = if (result.width > 0 && result.height > 0) {
                    "${result.width}x${result.height}"
                } else {
                    "MP4"
                }
                resultText?.text = "✓ Phone CPU Workers (${result.workersUsed}x) ဖြင့် ပြီးဆုံးပါပြီ ($dimInfo)\nသိမ်းဆည်းထားသည့်နေရာ:\nDownloads/TTAK_Recap/${result.savedDisplayName}"
                resultCard?.visibility = View.VISIBLE
                Toast.makeText(
                    context,
                    "Downloads/TTAK_Recap/${result.savedDisplayName} သိမ်းပြီးပါပြီ!",
                    Toast.LENGTH_LONG
                ).show()
            }

            override fun onError(errorMessage: String) {
                setProcessingUi(false)
                Toast.makeText(context, errorMessage, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun setProcessingUi(running: Boolean) {
        isProcessing = running
        progressPanel?.visibility = if (running) View.VISIBLE else View.GONE
        actionButton?.isEnabled = !running
        actionButton?.alpha = if (running) 0.5f else 1f
        cancelButton?.visibility = if (running) View.VISIBLE else View.GONE
        if (running) {
            progressBar?.progress = 5
            progressLabel?.text = "⚡ Phone CPU Workers ဖြင့် စတင်နေပါသည်..."
        }
    }

    private fun resolveDisplayName(uri: Uri): String {
        return try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(0) else null
                }
        } catch (_: Exception) {
            null
        } ?: uri.lastPathSegment?.substringAfterLast('/') ?: "video.mp4"
    }

    private fun buildTabButton(label: String, onClick: () -> Unit): TextView {
        return TextView(context).apply {
            text = label
            gravity = Gravity.CENTER
            textSize = 12f
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(10), dp(10), dp(10), dp(10))
            setOnClickListener {
                if (!isProcessing) onClick()
            }
        }
    }

    private fun buildSecondaryButton(label: String, onClick: () -> Unit): AppCompatButton {
        return AppCompatButton(context).apply {
            text = label
            isAllCaps = false
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 12f
            background = cardDrawable("#1A2338", "#334155")
            setPadding(dp(12), dp(11), dp(12), dp(11))
            setOnClickListener { onClick() }
        }
    }

    private fun createDarkSpinner(items: List<String>): Spinner {
        return Spinner(context).apply {
            background = cardDrawable("#0F172A", "#334155")
            setPadding(dp(10), dp(8), dp(10), dp(8))
            adapter = object : ArrayAdapter<String>(
                context,
                android.R.layout.simple_spinner_dropdown_item,
                items
            ) {
                override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                    val v = super.getView(position, convertView, parent) as TextView
                    v.setTextColor(Color.parseColor("#F8FAFC"))
                    v.textSize = 12f
                    return v
                }

                override fun getDropDownView(position: Int, convertView: View?, parent: ViewGroup): View {
                    val v = super.getDropDownView(position, convertView, parent) as TextView
                    v.setTextColor(Color.parseColor("#F8FAFC"))
                    v.setBackgroundColor(Color.parseColor("#131A2A"))
                    v.setPadding(dp(14), dp(12), dp(14), dp(12))
                    v.textSize = 12f
                    return v
                }
            }
        }
    }

    private fun cardDrawable(fillHex: String, strokeHex: String): GradientDrawable {
        return GradientDrawable().apply {
            setColor(Color.parseColor(fillHex))
            setStroke(dp(1), Color.parseColor(strokeHex))
            cornerRadius = dp(10).toFloat()
        }
    }

    private fun solidDrawable(fillHex: String, radiusDp: Int): GradientDrawable {
        return GradientDrawable().apply {
            setColor(Color.parseColor(fillHex))
            cornerRadius = dp(radiusDp).toFloat()
        }
    }

    private fun matchWrapParams(top: Int = 0): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(top) }
    }

    private fun dp(value: Int): Int {
        return (value * context.resources.displayMetrics.density).toInt()
    }
}
