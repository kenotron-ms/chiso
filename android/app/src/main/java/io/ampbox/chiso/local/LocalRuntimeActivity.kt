package io.ampbox.chiso.local

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.format.Formatter
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import io.ampbox.chiso.MainActivity
import io.ampbox.chiso.R
import java.io.File
import kotlin.math.roundToInt

/** Native first-run installation and runtime management. Linux owns the work. */
class LocalRuntimeActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private val ink = Color.rgb(27, 45, 37)
    private val muted = Color.rgb(101, 112, 102)
    private val green = Color.rgb(37, 79, 57)
    private val paper = Color.rgb(246, 245, 238)
    private val line = Color.rgb(219, 224, 212)
    private lateinit var heading: TextView
    private lateinit var subtitle: TextView
    private lateinit var eyebrow: TextView
    private lateinit var terminal: LinearLayout
    private lateinit var terminalBody: TextView
    private lateinit var features: LinearLayout
    private lateinit var installation: LinearLayout
    private lateinit var progress: ProgressBar
    private lateinit var percentage: TextView
    private lateinit var transfer: TextView
    private lateinit var primary: Button
    private lateinit var secondary: Button
    private lateinit var footer: TextView
    private lateinit var detailsToggle: Button
    private lateinit var details: TextView
    private val stepLabels = mutableListOf<TextView>()
    private val stepNumbers = mutableListOf<TextView>()
    private var showDetails = false
    private var autoOpen = false
    private var completed = false
    private var previousScreen = ""
    private var renderedState: List<Any?>? = null
    private val update = object : Runnable {
        override fun run() { render(); handler.postDelayed(this, 250) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if(io.ampbox.chiso.BuildConfig.LEGACY_TRANSFER||io.ampbox.chiso.TransferApplication.imported){
            startActivity(Intent(this,io.ampbox.chiso.AppTransferActivity::class.java));finish();return
        }
        completed = getPreferences(MODE_PRIVATE).getBoolean("installed", false) ||
            File(filesDir, "uml/backend.txt").isFile
        autoOpen = savedInstanceState?.getBoolean("autoOpen") ?: (completed && !intent.getBooleanExtra("status_only", false))
        showDetails = savedInstanceState?.getBoolean("details") ?: false
        buildScreen()
        if (autoOpen && !LocalRuntimeService.running) LocalRuntimeService.start(this)
        render()
    }

    @Suppress("DEPRECATION")
    private fun buildScreen() {
        window.statusBarColor = paper
        window.navigationBarColor = paper
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        val root = column().apply { setBackgroundColor(paper) }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(root)
        val header = row().apply { setPadding(dp(24), dp(16), dp(24), dp(8)) }
        header.addView(ImageView(this).apply {
            setImageResource(R.drawable.ic_launcher_monochrome)
            imageTintList = android.content.res.ColorStateList.valueOf(green)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(dp(30), dp(30)))
        header.addView(label(R.string.local_setup_brand, 24f).apply {
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setPadding(dp(7), 0, 0, 0)
        }, LinearLayout.LayoutParams(0, dp(44), 1f))
        header.addView(label(R.string.local_setup_on_device, 10f, muted).apply { letterSpacing = .13f })
        root.addView(header)
        root.addView(Button(this).apply {text="Transfer data";setOnClickListener{startActivity(Intent(this@LocalRuntimeActivity,io.ampbox.chiso.AppTransferActivity::class.java))}})
        val scroll = ScrollView(this).apply { isFillViewport = true; clipToPadding = false }
        val body = column().apply { setPadding(dp(24), dp(20), dp(24), dp(20)) }
        scroll.addView(body)
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        eyebrow = label(R.string.local_setup_eyebrow, 11f, green).apply { letterSpacing = .14f; typeface = Typeface.DEFAULT_BOLD }
        body.addView(eyebrow)
        heading = label(R.string.local_setup_welcome_title, 43f).apply {
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setLineSpacing(-dp(3).toFloat(), 1f)
        }
        body.addView(heading, spaced(top = 12))
        subtitle = label(R.string.local_setup_welcome_copy, 16f, muted).apply { setLineSpacing(dp(4).toFloat(), 1f) }
        body.addView(subtitle, spaced(top = 14))
        terminal = column().apply {
            background = surface(Color.rgb(19, 43, 32), 18)
            setPadding(dp(19), dp(16), dp(19), dp(18))
        }
        val chrome = row()
        listOf(0xFFCF8A70.toInt(), 0xFFE4CB83.toInt(), 0xFFA8CBA2.toInt()).forEach { color ->
            chrome.addView(View(this).apply { background = surface(color, 5) },
                LinearLayout.LayoutParams(dp(7), dp(7)).apply { marginEnd = dp(5) })
        }
        chrome.addView(label(R.string.local_setup_terminal_label, 10f, 0xFFA6BDA9.toInt()).apply {
            gravity = Gravity.END; letterSpacing = .12f
        }, LinearLayout.LayoutParams(0, dp(24), 1f))
        terminal.addView(chrome)
        terminalBody = label(R.string.local_setup_terminal_preview, 13f, 0xFFD7F0BF.toInt()).apply {
            typeface = Typeface.MONOSPACE; setLineSpacing(dp(5).toFloat(), 1f)
        }
        terminal.addView(terminalBody, spaced(top = 10))
        body.addView(terminal, spaced(top = 26))
        installation = column()
        val meter = row()
        percentage = label(R.string.local_setup_zero, 34f).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) }
        meter.addView(percentage)
        transfer = label(R.string.local_setup_working, 12f, muted).apply { gravity = Gravity.END }
        meter.addView(transfer, LinearLayout.LayoutParams(0, -2, 1f))
        installation.addView(meter)
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000; progressTintList = android.content.res.ColorStateList.valueOf(green)
            progressBackgroundTintList = android.content.res.ColorStateList.valueOf(line)
        }
        installation.addView(progress, LinearLayout.LayoutParams(-1, dp(6)).apply { topMargin = dp(12); bottomMargin = dp(24) })
        listOf(R.string.local_setup_step_system, R.string.local_setup_step_tools, R.string.local_setup_step_start).forEachIndexed { index, id ->
            val step = row().apply { setPadding(0, dp(15), 0, dp(15)) }
            val number = label(R.string.local_setup_zero, 12f).apply { gravity = Gravity.CENTER }
            stepNumbers += number
            step.addView(number, LinearLayout.LayoutParams(dp(28), dp(28)))
            val title = label(id, 15f).apply { setPadding(dp(14), 0, 0, 0) }
            stepLabels += title
            step.addView(title, LinearLayout.LayoutParams(0, dp(40), 1f))
            installation.addView(step)
            if (index < 2) installation.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(-1, dp(1)))
        }
        body.addView(installation, spaced(top = 30))
        features = column()
        listOf(
            R.string.local_setup_feature_linux to R.string.local_setup_feature_linux_copy,
            R.string.local_setup_feature_tools to R.string.local_setup_feature_tools_copy,
            R.string.local_setup_feature_local to R.string.local_setup_feature_local_copy,
        ).forEach { (title, copy) ->
            val feature = column().apply { setPadding(0, dp(15), 0, dp(15)) }
            feature.addView(label(title, 15f).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) })
            feature.addView(label(copy, 12f, muted), spaced(top = 5))
            features.addView(feature)
            features.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(-1, dp(1)))
        }
        body.addView(features, spaced(top = 13))
        detailsToggle = action(R.string.local_setup_details, false).apply {
            textSize = 12f
            setOnClickListener { showDetails = !showDetails; render() }
        }
        body.addView(detailsToggle, spaced(top = 12))
        details = label(R.string.local_setup_working, 10f, muted).apply { typeface = Typeface.MONOSPACE; setTextIsSelectable(true) }
        body.addView(details)
        val bottom = column().apply { setPadding(dp(24), dp(10), dp(24), dp(14)) }
        primary = action(R.string.local_setup_install, true).apply {
            setOnClickListener {
                if (LocalRuntimeService.ready) openChiso()
                else { autoOpen = false; LocalRuntimeService.start(this@LocalRuntimeActivity); render() }
            }
        }
        bottom.addView(primary, LinearLayout.LayoutParams(-1, dp(56)))
        secondary = action(R.string.local_runtime_stop, false).apply {
            setOnClickListener { autoOpen = false; LocalRuntimeService.stop(this@LocalRuntimeActivity); render() }
        }
        bottom.addView(secondary, LinearLayout.LayoutParams(-1, dp(44)))
        footer = label(R.string.local_setup_footnote, 11f, muted).apply { gravity = Gravity.CENTER; setPadding(0, dp(12), 0, 0) }
        bottom.addView(footer)
        root.addView(bottom)
    }

    private fun render() {
        if (LocalRuntimeService.ready && !completed) {
            completed = true
            getPreferences(MODE_PRIVATE).edit().putBoolean("installed", true).apply()
        }
        val stage = LocalRuntimeService.progress
        val running = LocalRuntimeService.running
        val ready = LocalRuntimeService.ready
        val key = listOf(stage, running, ready, completed, showDetails, LocalRuntimeService.state,
            if (showDetails) LocalRuntimeService.logFile(this).lastModified() else 0L)
        if (key == renderedState && !autoOpen) return
        renderedState = key
        val failed = !running && stage.stage == LocalRuntimeService.Stage.ERROR
        val screen = when { ready -> "ready"; running -> "installing"; failed -> "error"; completed -> "stopped"; else -> "welcome" }
        if (screen != previousScreen) {
            heading.setText(when (screen) {
                "ready" -> R.string.local_setup_ready_title
                "installing" -> if (completed) R.string.local_setup_starting_title else R.string.local_setup_installing_title
                "error" -> R.string.local_setup_error_title
                "stopped" -> R.string.local_setup_stopped_title
                else -> R.string.local_setup_welcome_title
            })
            eyebrow.setText(when (screen) {
                "ready" -> R.string.local_setup_ready_eyebrow
                "installing" -> R.string.local_setup_installing_eyebrow
                "error" -> R.string.local_setup_error_eyebrow
                "stopped" -> R.string.local_setup_stopped_eyebrow
                else -> R.string.local_setup_eyebrow
            })
            subtitle.setText(when (screen) {
                "ready" -> R.string.local_setup_ready_copy
                "installing" -> R.string.local_setup_installing_copy
                "error" -> R.string.local_setup_error_copy
                "stopped" -> R.string.local_setup_stopped_copy
                else -> R.string.local_setup_welcome_copy
            })
            previousScreen = screen
        }
        val busy = running && !ready
        installation.visibility = if (busy) View.VISIBLE else View.GONE
        terminal.visibility = if (busy || failed) View.GONE else View.VISIBLE
        features.visibility = if (!completed && !running && !failed) View.VISIBLE else View.GONE
        if (ready) terminalBody.text = getString(R.string.local_setup_terminal_ready, LocalRuntimeService.backend)
        else if (!running) terminalBody.setText(if (completed) R.string.local_setup_terminal_stopped else R.string.local_setup_terminal_preview)
        val current = when (stage.stage) {
            LocalRuntimeService.Stage.SYSTEM -> 0
            LocalRuntimeService.Stage.APPLICATION -> 1
            else -> 2
        }
        val fraction = if (stage.total > 0) (stage.bytes.toDouble() / stage.total).coerceIn(0.0, 1.0) else 0.0
        val overall = when (current) { 0 -> fraction * .60; 1 -> .60 + fraction * .30; else -> .90 }
        progress.progress = (overall * 1000).roundToInt()
        progress.isIndeterminate = current == 2
        percentage.text = if (current == 2) getString(R.string.local_setup_almost) else getString(R.string.local_setup_percent, (overall * 100).roundToInt())
        transfer.text = if (stage.total > 0) getString(R.string.local_setup_transfer,
            Formatter.formatShortFileSize(this, stage.bytes), Formatter.formatShortFileSize(this, stage.total)) else LocalRuntimeService.state
        stepLabels.forEachIndexed { index, label ->
            label.setTextColor(if (index <= current) ink else muted)
            stepNumbers[index].apply {
                text = if (index < current) getString(R.string.local_setup_check) else (index + 1).toString()
                setTextColor(if (index == current) paper else green)
                background = surface(if (index == current) green else line, 14)
            }
        }
        primary.setText(when { ready -> R.string.local_setup_open; running -> R.string.local_setup_working; failed -> R.string.local_setup_retry; completed -> R.string.local_runtime_start; else -> R.string.local_setup_install })
        primary.isEnabled = !running || ready
        primary.alpha = if (primary.isEnabled) 1f else .65f
        secondary.visibility = if (running) View.VISIBLE else View.GONE
        secondary.setText(if (busy && !completed) R.string.local_setup_cancel else R.string.local_runtime_stop)
        footer.setText(if (completed || running) R.string.local_setup_local_note else R.string.local_setup_footnote)
        detailsToggle.visibility = if (running || completed || failed) View.VISIBLE else View.GONE
        detailsToggle.setText(if (showDetails) R.string.local_setup_hide_details else R.string.local_setup_details)
        details.visibility = if (showDetails) View.VISIBLE else View.GONE
        if (showDetails) details.text = runCatching {
            java.io.RandomAccessFile(LocalRuntimeService.logFile(this), "r").use {
                it.seek((it.length() - 10000).coerceAtLeast(0))
                val bytes = ByteArray((it.length() - it.filePointer).toInt())
                it.readFully(bytes); String(bytes)
            }
        }.getOrDefault("")
        if (autoOpen && ready) { autoOpen = false; openChiso() }
    }

    private fun openChiso() = startActivity(Intent(this, MainActivity::class.java).putExtra("url", LocalRuntimeService.URL))
    private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    private fun row() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    private fun label(id: Int, size: Float, color: Int = ink) = TextView(this).apply {
        setText(id); textSize = size; setTextColor(color); gravity = Gravity.CENTER_VERTICAL
        includeFontPadding = false
    }
    private fun spaced(top: Int = 0) = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(top) }
    private fun surface(color: Int, radius: Int) = GradientDrawable().apply { setColor(color); cornerRadius = dp(radius).toFloat() }
    private fun action(id: Int, filled: Boolean) = Button(this).apply {
        setText(id); isAllCaps = false; textSize = 16f; typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        setTextColor(if (filled) paper else green)
        background = if (filled) surface(green, 14) else android.graphics.drawable.ColorDrawable(Color.TRANSPARENT)
        minHeight = dp(44)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("autoOpen", autoOpen); outState.putBoolean("details", showDetails)
        super.onSaveInstanceState(outState)
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent); setIntent(intent)
        if (intent.getBooleanExtra("status_only", false)) autoOpen = false
    }
    override fun onResume() { super.onResume(); handler.post(update) }
    override fun onPause() { handler.removeCallbacks(update); super.onPause() }
}
