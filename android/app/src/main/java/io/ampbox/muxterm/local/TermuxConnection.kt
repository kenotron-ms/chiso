package io.ampbox.muxterm.local

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.File

/** RUN_COMMAND bootstraps a locked native runtime; readiness comes from mTLS. */
object TermuxConnection {
    const val PACKAGE = "com.termux"
    const val PERMISSION = "com.termux.permission.RUN_COMMAND"
    fun installed(context: Context): Boolean = runCatching { context.packageManager.getApplicationInfo(PACKAGE, 0); true }.getOrDefault(false)
    fun stopped(context: Context): Boolean = runCatching { context.packageManager.getApplicationInfo(PACKAGE,0).flags and android.content.pm.ApplicationInfo.FLAG_STOPPED != 0 }.getOrDefault(false)
    fun permitted(context: Context): Boolean = ContextCompat.checkSelfPermission(context, PERMISSION) == PackageManager.PERMISSION_GRANTED
    fun open(context: Context) { context.packageManager.getLaunchIntentForPackage(PACKAGE)?.let { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }

    fun cycle(context: Context): Long {
        val status = NativeControl.request(context)
        if (!status.optBoolean("enabled")) return 10000
        if (!installed(context) || !permitted(context)) { NativeControl.request(context, "forget"); return 10000 }
        NativeControl.request(context, "observe")
        if (stopped(context)) return 10000
        val response = NativeControl.request(context, "launch")
        val launch = response.optJSONObject("launch") ?: return if (response.optJSONObject("status")?.optString("state") == "connected") 20000 else 3000
        val operation = launch.getString("operation")
        fun failed(reason: String) { NativeControl.request(context, "failed", JSONObject().put("operation", operation).put("reason", reason)) }
        if (!installed(context)) { failed("install"); return 10000 }
        if (!permitted(context)) { failed("permission"); return 10000 }
        try {
        val executable = File(context.applicationInfo.nativeLibraryDir, "libchiso-native.so").canonicalPath
        val values = launch.getJSONArray("arguments")
        check(launch.getString("executable") == executable && values.length() == 2 && values.getString(0) == "android-termux") { "Workspace executable mismatch" }
        check(operation.matches(Regex("[a-f0-9]{64}")) && values.getString(1).length <= 16384) { "Invalid workspace launch" }
        val callback = Intent(context, TermuxResultReceiver::class.java).setData(Uri.parse("chiso-termux://result/$operation"))
        val result = PendingIntent.getBroadcast(context, 0, callback, PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_MUTABLE)
        val command = Intent("com.termux.RUN_COMMAND").setClassName(PACKAGE, "com.termux.app.RunCommandService")
            .putExtra("com.termux.RUN_COMMAND_PATH", executable)
            .putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf(values.getString(0), values.getString(1)))
            .putExtra("com.termux.RUN_COMMAND_WORKDIR", "/data/data/com.termux/files/home")
            .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
            .putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", result)
        ContextCompat.startForegroundService(context, command)
        }
        catch (_: SecurityException) { failed("permission") }
        catch (e: Exception) { android.util.Log.w("chiso-termux", "Launch unavailable: ${e.javaClass.simpleName}"); failed("start") }
        return 2000
    }
}

class TermuxResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val operation = intent.data?.lastPathSegment ?: return
        if (!operation.matches(Regex("[a-f0-9]{64}"))) return
        val result = intent.getBundleExtra("result") ?: return
        val error = result.getInt("err", -1)
        if (error == -1) return // An exiting/reconciled runtime never proves a pending launch failed.
        val pending = goAsync()
        Thread({
            try { NativeControl.request(context, "failed", JSONObject().put("operation", operation).put("reason", if (error == 2) "external" else "start")) }
            catch (_: Exception) { /* Current status and the fenced handshake own recovery. */ }
            finally { pending.finish() }
        }, "termux-result").start()
    }
}
