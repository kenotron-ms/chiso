package io.ampbox.chiso.local

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.IBinder
import io.ampbox.chiso.MainActivity
import java.io.File
import java.util.concurrent.TimeUnit

/** One native Chiso process containing the bundled Go harness. */
class NativeRuntimeService : Service() {
    companion object {
        @Volatile var transferReady = true
            private set
        @Volatile var ready = false
            private set
        @Volatile var error = ""
            private set
        private const val CHANNEL = "chiso-native-agent"
    }

    private var process: Process? = null
    private var gateway: LocalRuntimeGateway? = null
    private var browserBinding: NativeBrowserBinding? = null
    private var starting = false
    private val recovery=android.os.Handler(android.os.Looper.getMainLooper())
    private var recoveryDelay=1000L
    @Volatile private var stopped = false
    private lateinit var socket: File

    override fun onBind(intent: Intent?): IBinder? = null

    @Synchronized override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if(io.ampbox.chiso.BuildConfig.LEGACY_TRANSFER||io.ampbox.chiso.TransferApplication.imported){stopSelf();return START_NOT_STICKY}
        transferReady=false
        val restartMode=START_STICKY
        if (starting || process?.isAlive == true) return restartMode
        PhoneJobEvents.start(this)
        starting = true
        stopped = false
        error = ""
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Agent", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        startForeground(8315, Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("Chiso")
            .setContentText("Agent running").setContentIntent(open).setOngoing(true).build())
        Thread({ startNative() }, "chiso-native-start").start()
        return restartMode
    }

    private fun connect(): GuestConnection {
        val client = LocalSocket()
        try { client.connect(LocalSocketAddress(socket.path, LocalSocketAddress.Namespace.FILESYSTEM)) }
        catch (e: Exception) { client.close(); throw e }
        return GuestConnection(client.inputStream, client.outputStream,
            { runCatching { client.shutdownOutput() }; Unit }, { client.close() })
    }

    private fun startNative() {
        var ownBrowserBinding: NativeBrowserBinding? = null
        try {
            val browserSocket = NativeBrowserBinding(this).also { ownBrowserBinding = it; browserBinding = it }.connect()
            val work = File(filesDir, "native").apply { mkdirs() }
            val home = File(work, "home").apply { mkdirs() }
            val runtime = File(work, "run").apply { mkdirs() }
            socket = File(runtime, "http.sock")
            val lib = applicationInfo.nativeLibraryDir
            val builder = ProcessBuilder(File(lib, "libchiso-native.so").path, "android-serve", socket.path)
                .directory(home).redirectErrorStream(true)
            builder.environment().putAll(mapOf(
                "HOME" to home.path, "TMPDIR" to cacheDir.path, "SHELL" to "/system/bin/sh",
                "XDG_CONFIG_HOME" to File(work, "config").path,
                "XDG_DATA_HOME" to File(work, "data").path,
                "XDG_CACHE_HOME" to File(work, "cache").path,
                "XDG_RUNTIME_DIR" to runtime.path,
                "CRUSH_GLOBAL_CONFIG" to File(work, "crush-config").path,
                "CRUSH_GLOBAL_DATA" to File(work, "crush-data").path,
                "CRUSH_DISABLE_PROVIDER_AUTO_UPDATE" to "1",
                "CHISO_NATIVE_HTTP_SOCKET" to socket.path,
                "LD_LIBRARY_PATH" to lib,
                "CHISO_BROWSER_CONTROL_SOCKET" to browserSocket,
                "CHISO_PHONE_EVENTS_TOKEN" to PhoneJobEvents.token(this),
            ))
            val child = synchronized(this) {
                check(!stopped) { "Stopped" }
                builder.start().also { process = it }
            }
            Thread({ drainGuest(child.inputStream, File(work, "runtime.log")) }, "chiso-native-output").start()
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(45)
            var healthy = false
            while (!stopped && child.isAlive && System.nanoTime() < deadline) {
                healthy = runCatching {
                    connect().use { connection ->
                        connection.output.write("GET /api/health HTTP/1.1\r\nHost: localhost:8315\r\nConnection: close\r\n\r\n".toByteArray())
                        connection.output.flush()
                        connection.input.bufferedReader().readLine()?.contains(" 200 ") == true
                    }
                }.getOrDefault(false)
                if (healthy) break
                Thread.sleep(100)
            }
            check(healthy && !stopped) { "Agent could not start" }
            synchronized(this) {
                check(!stopped) { "Stopped" }
                gateway = LocalRuntimeGateway { connect() }
                ready = true
                starting = false
                recoveryDelay=1000L
            }
            Thread({
                while (!stopped && child.isAlive) {
                    val delay=runCatching { TermuxConnection.cycle(this) }.onFailure { android.util.Log.w("chiso-termux", "Connection unavailable", it) }.getOrDefault(5000L)
                    try { Thread.sleep(delay) } catch (_: InterruptedException) { return@Thread }
                }
            }, "termux-connection").start()
            child.waitFor()
            if (!stopped) error = "Agent stopped"
        } catch (_: Exception) {
            if (!stopped) error = "Agent could not start"
        } finally {
            ownBrowserBinding?.close()
            if (browserBinding === ownBrowserBinding) browserBinding = null
            ready = false
            starting = false
            runCatching { gateway?.close() }
            gateway = null
            if (!stopped) {
                val delay=recoveryDelay;recoveryDelay=(recoveryDelay*2).coerceAtMost(30000)
                recovery.postDelayed({if(!stopped)startService(Intent(this,NativeRuntimeService::class.java))},delay)
            }
        }
    }

    @Synchronized override fun onDestroy() {
        stopped = true
        recovery.removeCallbacksAndMessages(null)
        ready = false
        browserBinding?.close()
        browserBinding = null
        runCatching { gateway?.close() }
        val child = process
        process = null
        child?.destroy()
        if (child != null) Thread({
            try {
                if (!child.waitFor(8, TimeUnit.SECONDS)) { child.destroyForcibly(); child.waitFor() }
            } finally { transferReady=true }
        }, "chiso-native-stop").start() else transferReady=true
        super.onDestroy()
    }
}
