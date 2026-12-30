package io.ampbox.chiso.local

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import io.ampbox.chiso.BuildConfig
import io.ampbox.chiso.R
import java.io.File
import javax.net.ssl.HttpsURLConnection
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import org.json.JSONObject

/** Owns one AVF or UML guest and this APK's private disks. */
class LocalRuntimeService : Service() {
    enum class Stage { SYSTEM, APPLICATION, STARTING, READY, STOPPING, STOPPED, ERROR }
    data class InstallProgress(val stage: Stage, val bytes: Long = 0, val total: Long = 0)
    companion object {
        val URL = LocalRuntimeGateway.URL
        private const val TAG = "chiso-uml"
        private const val CHANNEL = "chiso-local-runtime"
        private const val NOTIFICATION = 8314
        private const val STOP = "io.ampbox.chiso.local.STOP"
        @Volatile var progress = InstallProgress(Stage.STOPPED); private set
        @Volatile var backend = ""; private set
        @Volatile var state = "Stopped"; private set
        @Volatile var ready = false; private set
        @Volatile var running = false; private set
        fun start(context: Context) {
            check(BuildConfig.LOCAL_RUNTIME)
            androidx.core.content.ContextCompat.startForegroundService(context,
                Intent(context, LocalRuntimeService::class.java))
        }
        fun stop(context: Context) {
            context.startService(Intent(context, LocalRuntimeService::class.java).setAction(STOP))
        }
        fun logFile(context: Context) = File(context.filesDir, "uml/console.log")
    }

    private val worker = Executors.newSingleThreadExecutor()
    @Volatile private var stopping = false
    @Volatile private var guest: LocalGuest? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var gateway: LocalRuntimeGateway? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL,
            getString(R.string.local_runtime_title), NotificationManager.IMPORTANCE_LOW))
    }

    private fun foreground() {
        val open = PendingIntent.getActivity(this, 0,
            Intent(this, LocalRuntimeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("status_only", true), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val stop = PendingIntent.getService(this, 1,
            Intent(this, LocalRuntimeService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(getString(R.string.local_runtime_title))
            .setContentText(state).setContentIntent(open).setOngoing(true)
            .addAction(0, getString(R.string.local_runtime_stop), stop).build()
        ServiceCompat.startForeground(this, NOTIFICATION, notification,
            if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if(io.ampbox.chiso.BuildConfig.LEGACY_TRANSFER||io.ampbox.chiso.TransferApplication.imported){stopSelf();return START_NOT_STICKY}
        if (!BuildConfig.LOCAL_RUNTIME) { stopSelf(); return START_NOT_STICKY }
        if (intent?.action == STOP) {
            stopping = true
            progress = InstallProgress(Stage.STOPPING)
            ready = false
            state = getString(R.string.local_runtime_stopping)
            // A clean guest halt flushes the persistent disk. If startup is
            // still unpacking, it observes stopping before executing anything.
            if (!running) stopSelf() else Thread({ terminate() }, "chiso-uml-stop").start()
            return START_NOT_STICKY
        }
        if (running) { foreground(); return START_NOT_STICKY }
        running = true
        stopping = false
        ready = false
        state = getString(R.string.local_runtime_preparing)
        progress = InstallProgress(Stage.SYSTEM)
        foreground()
        // User-started builds and agent commands must continue with a dark
        // screen; the notification's Stop action releases this lock.
        wakeLock = (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "chiso:uml").apply { acquire() }
        worker.execute { runGuest() }
        return START_NOT_STICKY
    }

    private fun runGuest() {
        val work = File(filesDir, "uml").apply { mkdirs() }
        val log = logFile(this)
        try {
            log.writeText("")
            File(work, "backend.txt").delete()
            val disk = prepareDisk(work)
            progress = InstallProgress(Stage.APPLICATION)
            val runtime = LocalRuntimeApplication(this, work)
            val application = runtime.prepare({ stopping }) { bytes, total ->
                if (!stopping) progress = InstallProgress(Stage.APPLICATION, bytes, total)
            }
            if (stopping) return
            val lib = File(applicationInfo.nativeLibraryDir)
            gateway = LocalRuntimeGateway { guest?.connect() ?: error("Linux is not running") }
            val avfReason = AvfGuest.unavailableReason(this)
            val candidates = mutableListOf<LocalGuest>()
            if (avfReason == null) candidates += AvfGuest(this, disk, application, log)
            else log.appendText("AVF unavailable: $avfReason. Using UML.\n")
            candidates += UmlGuest(lib, work, disk, application, log)
            for ((index, candidate) in candidates.withIndex()) {
                if (stopping) return
                guest = candidate
                state = getString(R.string.local_runtime_starting_backend, candidate.name)
                progress = InstallProgress(Stage.STARTING)
                try {
                    candidate.start()
                    val deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(4)
                    while (candidate.alive && !stopping && System.nanoTime() < deadline) {
                        if (healthReady()) {
                            backend = candidate.name
                            progress = InstallProgress(Stage.READY)
                            ready = true
                            state = getString(R.string.local_runtime_ready_backend, candidate.name)
                            File(work, "backend.txt").writeText(candidate.name)
                            runCatching { runtime.prune(application) }.onFailure {
                                Log.w(TAG, "Obsolete runtime image cleanup failed", it)
                            }
                            android.os.Handler(mainLooper).post { foreground() }
                            break
                        }
                        Thread.sleep(500)
                    }
                    if (stopping) return
                    check(ready) { "${candidate.name} did not become ready" }
                    break
                } catch (error: Exception) {
                    // Closing must confirm disk ownership is released before any fallback.
                    // A failure here escapes the loop: never boot both kernels on one disk.
                    candidate.close()
                    guest = null
                    if (stopping) return
                    log.appendText("\n${candidate.name} startup failed: ${error.cause?.message ?: error.message}\n")
                    if (index == candidates.lastIndex) throw error
                    log.appendText("AVF stopped. Falling back to UML on the same disk.\n")
                }
            }
            val active = guest ?: return
            var misses = 0
            while (active.alive && !stopping) {
                Thread.sleep(2000)
                if (healthReady()) {
                    misses = 0
                    if (!ready) {
                        ready = true
                        state = getString(R.string.local_runtime_ready_backend, active.name)
                        android.os.Handler(mainLooper).post { foreground() }
                    }
                } else {
                    misses++
                    if (misses == 10) {
                        // A UI transport failure must not kill running terminal work.
                        ready = false
                        state = getString(R.string.local_runtime_connection_failed)
                        Log.w(TAG, "Local gateway health checks failed; retaining the running guest")
                        android.os.Handler(mainLooper).post { foreground() }
                    }
                }
            }
            if (!stopping) error("${active.name} stopped unexpectedly")
        } catch (error: Exception) {
            Log.e(TAG, "Local runtime failed", error)
            if (!stopping) {
                state = "${getString(R.string.local_runtime_failed)}: ${error.message}"
                progress = InstallProgress(Stage.ERROR)
            }
            log.appendText("\nChiso: ${error.message}\n")
        } finally {
            ready = false
            gateway?.close()
            gateway = null
            val stopped = runCatching { terminate(); true }.getOrElse {
                Log.e(TAG, "Guest shutdown failed; retaining disk ownership", it)
                state = "${getString(R.string.local_runtime_failed)}: ${it.message}"
                false
            }
            if (stopped) {
                if (stopping) {
                    state = getString(R.string.local_runtime_stopped)
                    progress = InstallProgress(Stage.STOPPED)
                }
                guest = null
                running = false
                wakeLock?.let { if (it.isHeld) it.release() }
                wakeLock = null
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            } else {
                // Retain the foreground owner and handle so Stop can be retried.
                android.os.Handler(mainLooper).post { foreground() }
            }
        }
    }

    private fun prepareDisk(work: File): File {
        val disk = File(work, "rootfs.ext4")
        if (disk.isFile) return disk
        val manifest = assets.open("uml/manifest.json").bufferedReader().use { JSONObject(it.readText()) }
        val digest = MessageDigest.getInstance("SHA-256")
        val partial = File(work, "rootfs.partial")
        try {
            assets.open("uml/rootfs.imgz").use { compressed ->
                java.security.DigestInputStream(compressed, digest).use { checked ->
                    GZIPInputStream(checked, 1024 * 1024).use { input ->
                        partial.outputStream().buffered(1024 * 1024).use { output ->
                            val buffer = ByteArray(1024 * 1024)
                            var count = 0L
                            while (true) {
                                if (stopping) throw java.io.InterruptedIOException("Stopped")
                                val n = input.read(buffer)
                                if (n == -1) break
                                output.write(buffer, 0, n)
                                count += n
                                if (!stopping) progress = InstallProgress(Stage.SYSTEM, count, manifest.getLong("rootfs_bytes"))
                                if (count > manifest.getLong("rootfs_bytes")) error("Disk image exceeds expected size")
                            }
                            check(count == manifest.getLong("rootfs_bytes")) { "Incomplete disk image" }
                        }
                    }
                }
            }
            check(digest.digest().joinToString("") { "%02x".format(it) } == manifest.getString("rootfs_sha256")) {
                "Disk image checksum mismatch"
            }
            check(partial.renameTo(disk)) { "Could not publish Linux disk" }
        } finally { partial.delete() }
        return disk
    }

    private fun healthReady(): Boolean = try {
        val request = java.net.URL("$URL/api/health").openConnection() as HttpsURLConnection
        try {
            request.sslSocketFactory = LocalRuntimeGateway.clientContext().socketFactory
            request.hostnameVerifier = javax.net.ssl.HostnameVerifier { host, _ -> host == LocalRuntimeGateway.HOST }
            request.connectTimeout = 3000
            request.readTimeout = 3000
            // This infrequent probe owns its connection. Android's HTTP pool
            // otherwise retains an idle TLS connection for each socket factory.
            request.setRequestProperty("Connection", "close")
            val status = request.responseCode
            (if (status < 400) request.inputStream else request.errorStream)?.use { it.readBytes() }
            status == 200
        } finally { request.disconnect() }
    } catch (_: Exception) { false }

    private fun terminate() { guest?.close() }

    override fun onDestroy() {
        stopping = true
        ready = false
        worker.shutdown()
        // runGuest owns cleanup; never block Android's main thread on a halt.
        Thread({ terminate() }, "chiso-uml-destroy").start()
        super.onDestroy()
    }
}
