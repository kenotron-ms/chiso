package io.ampbox.muxterm.local

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat
import org.json.JSONObject

/** Android grants access; each enabled Job chooses the notifications it uses. */
class PhoneJobNotifications: NotificationListenerService() {
    companion object {
        @Volatile var connected=false
            private set
    }
    override fun onDestroy(){connected=false;super.onDestroy()}
    override fun onListenerConnected() {
        connected=true
        PhoneJobEvents.start(this)
        val keys=runCatching{activeNotifications.map{Pair(it.key,lastMessage(it)?.timestamp?:0)}}.getOrNull()?:return
        PhoneJobEvents.baseline(keys)
    }
    override fun onListenerDisconnected() {
        connected=false
        if(PhoneJobEvents.notificationAccess(this))requestRebind(android.content.ComponentName(this,PhoneJobNotifications::class.java))
    }
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if(!connected||sbn.packageName==packageName||sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY!=0)return
        val extras=sbn.notification.extras
        val message=lastMessage(sbn)
        val title=extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty().take(256)
        val body=(message?.text?.toString()?:extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
            ?:extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
            ?:extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.joinToString("\n")).orEmpty().take(2048)
        val label=runCatching{packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName,0)).toString()}.getOrDefault(sbn.packageName).take(64)
        val data=JSONObject().put("packageName",sbn.packageName).put("appName",label).put("title",title).put("text",body)
            .put("sender",message?.person?.name?.toString().orEmpty().take(128))
        PhoneJobEvents.notification(this,sbn.key,sbn.postTime,message?.timestamp?:0,data)
    }
    override fun onNotificationRemoved(sbn: StatusBarNotification){PhoneJobEvents.removed(this,sbn.key)}
    private fun lastMessage(sbn: StatusBarNotification)=runCatching{NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(sbn.notification)?.messages?.lastOrNull()}.getOrNull()
}
