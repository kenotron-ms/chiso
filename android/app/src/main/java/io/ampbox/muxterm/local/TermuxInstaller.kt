package io.ampbox.muxterm.local

import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings

/** Download the qualified upstream APK, then use Android's ordinary installer. */
object TermuxInstaller {
    fun download(context: Context): Long {
        val abi = when {
            Build.SUPPORTED_ABIS.contains("arm64-v8a") -> "arm64-v8a"
            Build.SUPPORTED_ABIS.contains("x86_64") -> "x86_64"
            else -> error("Unsupported phone")
        }
        val name = "termux-app_v0.118.3+github-debug_$abi.apk"
        val request = DownloadManager.Request(Uri.parse("https://github.com/termux/termux-app/releases/download/v0.118.3/${Uri.encode(name)}"))
            .setTitle("Termux")
            .setMimeType("application/vnd.android.package-archive")
            .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        return context.getSystemService(DownloadManager::class.java).enqueue(request)
    }

    fun status(context: Context, id: Long): Int {
        context.getSystemService(DownloadManager::class.java).query(DownloadManager.Query().setFilterById(id)).use { rows ->
            return if (rows.moveToFirst()) rows.getInt(rows.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) else DownloadManager.STATUS_FAILED
        }
    }

    fun install(activity: Activity, id: Long) {
        if (!activity.packageManager.canRequestPackageInstalls()) {
            activity.startActivityForResult(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")), 305)
            return
        }
        val manager = activity.getSystemService(DownloadManager::class.java)
        val uri = checkNotNull(manager.getUriForDownloadedFile(id))
        activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }
}
