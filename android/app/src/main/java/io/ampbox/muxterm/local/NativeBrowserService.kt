package io.ampbox.muxterm.local

import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Binder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import android.webkit.WebView
import io.ampbox.muxterm.BuildConfig
import java.io.Closeable
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Browsing has its own WebView cookie, certificate and storage context. */
object NativeBrowserProcess {
    private var initialized = false
    @Synchronized fun initialize() {
        if (initialized) return
        if (Build.VERSION.SDK_INT >= 28) WebView.setDataDirectorySuffix("browser")
        else error("Android 9 or newer")
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        initialized = true
    }
    fun socketName(context: Context): String {
        val preferences = context.getSharedPreferences("native-browser", Context.MODE_PRIVATE)
        val id = preferences.getString("socket", null) ?: UUID.randomUUID().toString().also {
            check(preferences.edit().putString("socket", it).commit())
        }
        return "chiso-browser-${Process.myUid()}-$id"
    }
    fun open(context: Context) {
        context.startActivity(Intent(context, NativeBrowserActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }
}

/** Bound by the existing foreground runtime; no additional agent runtime. */
class NativeBrowserService : Service() {
    private val binder = Binder()
    override fun onCreate() {
        super.onCreate()
        NativeBrowserProcess.initialize()
        NativeBrowser.obtain(this)
    }
    override fun onBind(intent: Intent): IBinder = binder
    // Tabs remain app-scoped while a browser Activity is still open.
}

class NativeBrowserBinding(private val context: Context) : Closeable {
    private val main = Handler(Looper.getMainLooper())
    private val ready = CountDownLatch(1)
    @Volatile private var closed = false
    private var bound = false
    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, service: IBinder) { ready.countDown() }
        override fun onServiceDisconnected(name: ComponentName) { /* Android rebinds the live runtime. */ }
        override fun onNullBinding(name: ComponentName) { ready.countDown() }
        override fun onBindingDied(name: ComponentName) {
            main.post {
                if (bound) runCatching { context.unbindService(this) }
                bound = false
                if (!closed) bind()
            }
        }
    }
    private fun bind() {
        if (closed) { ready.countDown(); return }
        bound = runCatching { context.bindService(Intent(context, NativeBrowserService::class.java), connection, Context.BIND_AUTO_CREATE) }.getOrDefault(false)
        if (!bound) ready.countDown()
    }
    fun connect(): String {
        if (Build.VERSION.SDK_INT < 28) return ""
        val name = NativeBrowserProcess.socketName(context)
        main.post { bind() }
        ready.await(8, TimeUnit.SECONDS)
        // A delayed/recovered browser binds this same address. Core chat stays available.
        return "@$name"
    }
    override fun close() {
        closed = true
        main.post { if (bound) { runCatching { context.unbindService(connection) }; bound = false } }
    }
}
