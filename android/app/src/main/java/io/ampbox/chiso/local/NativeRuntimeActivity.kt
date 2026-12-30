package io.ampbox.chiso.local

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.TextView
import android.view.Gravity
import androidx.core.content.ContextCompat
import io.ampbox.chiso.MainActivity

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
        if(io.ampbox.chiso.BuildConfig.LEGACY_TRANSFER||io.ampbox.chiso.TransferApplication.imported){
            startActivity(Intent(this,io.ampbox.chiso.AppTransferActivity::class.java));finish();return
        }
        status = TextView(this).apply { text = "Working…"; gravity = Gravity.CENTER; textSize = 18f }
        val button=android.widget.Button(this).apply {text="Transfer data";setOnClickListener{
          handler.removeCallbacks(observe)
          startActivity(Intent(this@NativeRuntimeActivity,io.ampbox.chiso.AppTransferActivity::class.java))
        }}
        val layout=android.widget.LinearLayout(this).apply {orientation=android.widget.LinearLayout.VERTICAL;addView(status);addView(button)}
        setContentView(layout)
        if (packageName.startsWith("io.ampbox.muxterm") || getSharedPreferences("chiso-transfer-choice",MODE_PRIVATE).getBoolean("chosen",false)) startRuntime()
        else android.app.AlertDialog.Builder(this).setTitle("Set up Chiso")
          .setPositiveButton("Open Chiso"){_,_->getSharedPreferences("chiso-transfer-choice",MODE_PRIVATE).edit().putBoolean("chosen",true).apply();startRuntime()}
          .setNegativeButton("Import data"){_,_->startActivity(Intent(this,io.ampbox.chiso.AppTransferActivity::class.java))}
          .setCancelable(false).show()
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
