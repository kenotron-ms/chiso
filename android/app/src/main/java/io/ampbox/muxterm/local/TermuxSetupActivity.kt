package io.ampbox.muxterm.local

import android.app.Activity
import android.app.DownloadManager
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject

class TermuxSetupActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var connect: Button
    private lateinit var share: CheckBox
    private var installPending = false
    private var issue = ""
    private var choosingFolder = false
    private var continueAfterOpen = false
    private var busy = false
    private var closed = false
    private var shareLoaded = false
    private var loading = false
    private val poll = Runnable { refresh() }
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 32, 24, 24) }
        layout.addView(TextView(this).apply { text = "Termux"; textSize = 24f })
        status = TextView(this).apply { text = "Working…"; textSize = 16f }; layout.addView(status)
        share = CheckBox(this).apply { text = "Use phone API keys"; isChecked = true }; layout.addView(share)
        connect = Button(this).apply { text = "Connect"; setOnClickListener { connect() } }; layout.addView(connect)
        layout.addView(Button(this).apply { text = "Open Termux"; setOnClickListener { TermuxConnection.open(this@TermuxSetupActivity) } })
        layout.addView(Button(this).apply { text = "Forget"; setOnClickListener { run { NativeControl.request(this@TermuxSetupActivity, "forget") } } })
        setContentView(layout); refresh()
    }
    private fun connect() {
        issue = ""
        if (!TermuxConnection.installed(this)) {
            try {
                val previous = getPreferences(MODE_PRIVATE).getLong("download", -1)
                val state = if (previous >= 0) TermuxInstaller.status(this, previous) else DownloadManager.STATUS_FAILED
                if (state == DownloadManager.STATUS_SUCCESSFUL) {
                    TermuxInstaller.install(this, previous)
                } else {
                    val id = if (previous >= 0 && state != DownloadManager.STATUS_FAILED) previous else {
                        if (previous >= 0) getSystemService(DownloadManager::class.java).remove(previous)
                        TermuxInstaller.download(this)
                    }
                    getPreferences(MODE_PRIVATE).edit().putLong("download", id).apply()
                    installPending = true
                    connect.isEnabled = false
                    status.text = "Downloading Termux…"
                }
            } catch (_: Exception) { issue = "Could not install Termux"; status.text = issue }
            return
        }
        if (!TermuxConnection.permitted(this)) { requestPermissions(arrayOf(TermuxConnection.PERMISSION), 303); return }
        if (TermuxConnection.stopped(this)) { continueAfterOpen = true; TermuxConnection.open(this); return }
        if (!getPreferences(MODE_PRIVATE).getBoolean("connection-configured", false)) {
            choosingFolder = true
            startActivityForResult(TermuxSetupAccess.chooseFolder(), 304)
            return
        }
        val useKeys=share.isChecked
        run { NativeControl.request(this, "connect", JSONObject().put("shareProviders", useKeys)); TermuxConnection.cycle(this) }
    }
    private fun run(action: () -> Unit) {
        if (busy) return
        busy = true; connect.isEnabled = false
        Thread({
            val error = runCatching(action).exceptionOrNull()
            handler.post { if (!closed) { busy = false; connect.isEnabled = true; if (error != null) status.text = "Could not connect"; refresh() } }
        }, "termux-setup").start()
    }
    private fun refresh() {
        if (closed || loading || choosingFolder) return
        if (installPending) {
            val id = getPreferences(MODE_PRIVATE).getLong("download", -1)
            val state = runCatching { TermuxInstaller.status(this, id) }.getOrDefault(DownloadManager.STATUS_FAILED)
            if (state == DownloadManager.STATUS_SUCCESSFUL || state == DownloadManager.STATUS_FAILED) {
                installPending = false; connect.isEnabled = true
                if (state == DownloadManager.STATUS_SUCCESSFUL) connect() else { issue = "Could not download Termux"; status.text = issue }
            } else {
                handler.removeCallbacks(poll); handler.postDelayed(poll, 1000); return
            }
        }
        handler.removeCallbacks(poll)
        loading=true
        Thread({
            val result = runCatching { NativeControl.request(this) }.getOrNull()
            handler.post {
                loading=false
                if (closed) return@post
                if (result != null) {
                    if (!shareLoaded) { if (result.optBoolean("enabled")) share.isChecked = result.optBoolean("shareProviders"); shareLoaded = true }
                    val reason = result.optString("reason")
                    val state = result.optString("state")
                    status.text = issue.ifEmpty { when { !TermuxConnection.installed(this) -> "Install Termux"; !TermuxConnection.permitted(this) -> "Allow Termux commands"; TermuxConnection.stopped(this) -> "Open Termux"; reason == "external" -> "Enable external commands in Termux"; state == "connected" -> "Connected"; state == "connecting" -> "Working…"; else -> "Connect Termux" } }
                    connect.text = when { !TermuxConnection.installed(this) -> "Install Termux"; !TermuxConnection.permitted(this) -> "Allow commands"; state == "connected" -> "Reconnect"; else -> "Connect" }
                    if (reason == "external") getPreferences(MODE_PRIVATE).edit().remove("connection-configured").apply()
                }
                handler.removeCallbacks(poll)
                handler.postDelayed(poll, 1000)
            }
        }, "termux-status").start()
    }
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (code == 305) {
            if (packageManager.canRequestPackageInstalls()) connect() else { issue = "Allow installation to continue"; status.text = issue }
            return
        }
        if (code != 304) return
        choosingFolder = false
        val uri = data?.data
        if (result != RESULT_OK || uri == null) { issue = "Connection cancelled"; status.text = issue; return }
        busy = true; connect.isEnabled = false
        Thread({
            val success = runCatching { TermuxSetupAccess.configure(this, uri) }.isSuccess
            handler.post {
                busy = false; connect.isEnabled = true
                if (closed) return@post
                if (success) {
                    getPreferences(MODE_PRIVATE).edit().putBoolean("connection-configured", true).apply()
                    sendBroadcast(Intent("com.termux.app.reload_style").setPackage(TermuxConnection.PACKAGE).putExtra("com.termux.app.reload_style.recreate_activity", false))
                    handler.postDelayed({ if (!closed) connect() }, 500)
                } else { issue = "Choose the Termux folder"; status.text = issue }
            }
        }, "termux-permission").start()
    }
    override fun onResume() {
        super.onResume()
        if (continueAfterOpen && !choosingFolder) {
            continueAfterOpen = false
            handler.post { if (!closed) connect() }
        }
    }
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) { super.onRequestPermissionsResult(code, permissions, results); if (code == 303 && TermuxConnection.permitted(this)) connect() }
    override fun onDestroy() { closed = true; handler.removeCallbacksAndMessages(null); super.onDestroy() }
}
