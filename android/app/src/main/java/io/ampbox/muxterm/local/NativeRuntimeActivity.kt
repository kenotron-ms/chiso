package io.ampbox.muxterm.local

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.TextView
import android.view.Gravity
import androidx.core.content.ContextCompat
import io.ampbox.muxterm.MainActivity

/** Starts the native runtime without a Linux installer. */
class NativeRuntimeActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private val observe = object : Runnable {
        override fun run() {
            if (NativeRuntimeService.ready) {
                startActivity(Intent(this@NativeRuntimeActivity, MainActivity::class.java))
                finish()
            } else if (NativeRuntimeService.error.isNotEmpty()) {
                status.text = "${NativeRuntimeService.error} · Retry"
                status.setOnClickListener { startRuntime() }
            } else handler.postDelayed(this, 150)
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        status = TextView(this).apply { text = "Working…"; gravity = Gravity.CENTER; textSize = 18f }
        setContentView(status)
        startRuntime()
    }
    private fun startRuntime() {
        status.text = "Working…"
        status.setOnClickListener(null)
        ContextCompat.startForegroundService(this, Intent(this, NativeRuntimeService::class.java))
        handler.removeCallbacks(observe)
        handler.postDelayed(observe, 200)
    }
    override fun onDestroy() { handler.removeCallbacks(observe); super.onDestroy() }
}
