package io.ampbox.muxterm.local

import android.app.Activity
import android.content.Context
import org.json.JSONObject

/** Shared activity/service hooks; phone Jobs belong to the native APK. */
@Suppress("UNUSED_PARAMETER")
class PhoneJobAccess(activity: Activity,emit: (JSONObject)->Unit) {
    fun resumed()=Unit
    fun command(message: JSONObject)=Unit
    fun permissionResult(code: Int)=Unit
    fun activityResult(code: Int)=Unit
    fun close()=Unit
}

@Suppress("UNUSED_PARAMETER")
object PhoneJobEvents {
    fun start(context: Context)=Unit
    fun hasSubscriptions(context: Context)=false
    fun token(context: Context)=""
}
