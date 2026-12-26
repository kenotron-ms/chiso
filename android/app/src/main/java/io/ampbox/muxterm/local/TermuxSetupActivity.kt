package io.ampbox.muxterm.local

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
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
    private lateinit var setup: LinearLayout
    private var busy = false
    private var closed = false
    private var shareLoaded = false
    private var loading = false
    private val poll = Runnable { refresh() }
    private val command = "mkdir -p ~/.termux; printf '\\nallow-external-apps=true\\n' >> ~/.termux/termux.properties; termux-reload-settings"
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 32, 24, 24) }
        layout.addView(TextView(this).apply { text = "Termux"; textSize = 24f })
        status = TextView(this).apply { text = "Working…"; textSize = 16f }; layout.addView(status)
        share = CheckBox(this).apply { text = "Use phone API keys"; isChecked = true }; layout.addView(share)
        connect = Button(this).apply { text = "Connect"; setOnClickListener { connect() } }; layout.addView(connect)
        layout.addView(Button(this).apply { text = "Open Termux"; setOnClickListener { TermuxConnection.open(this@TermuxSetupActivity) } })
        setup = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        setup.addView(TextView(this).apply { text = command; setTextIsSelectable(true); typeface = android.graphics.Typeface.MONOSPACE })
        setup.addView(Button(this).apply { text = "Copy setup command"; setOnClickListener { getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Termux setup", command)) } })
        layout.addView(setup)
        layout.addView(Button(this).apply { text = "Forget"; setOnClickListener { run { NativeControl.request(this@TermuxSetupActivity, "forget") } } })
        setContentView(layout); refresh()
    }
    private fun connect() {
        if (!TermuxConnection.installed(this)) { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/termux/termux-app#installation"))); return }
        if (!TermuxConnection.permitted(this)) { requestPermissions(arrayOf(TermuxConnection.PERMISSION), 303); return }
        if (TermuxConnection.stopped(this)) { TermuxConnection.open(this); return }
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
        if (closed || loading) return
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
                    status.text = when { !TermuxConnection.installed(this) -> "Install Termux"; !TermuxConnection.permitted(this) -> "Allow Termux commands"; TermuxConnection.stopped(this) -> "Open Termux"; reason == "external" -> "Enable external commands in Termux"; state == "connected" -> "Connected"; state == "connecting" -> "Working…"; else -> "Connect Termux" }
                    connect.text = when { !TermuxConnection.installed(this) -> "Install Termux"; !TermuxConnection.permitted(this) -> "Allow commands"; state == "connected" -> "Reconnect"; else -> "Connect" }
                    setup.visibility = if (reason == "external") View.VISIBLE else View.GONE
                }
                handler.removeCallbacks(poll)
                handler.postDelayed(poll, 1000)
            }
        }, "termux-status").start()
    }
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) { super.onRequestPermissionsResult(code, permissions, results); if (code == 303 && TermuxConnection.permitted(this)) connect() }
    override fun onDestroy() { closed = true; handler.removeCallbacksAndMessages(null); super.onDestroy() }
}
