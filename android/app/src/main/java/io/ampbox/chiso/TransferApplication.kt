package io.ampbox.chiso

import android.app.Activity
import android.os.Bundle
import java.util.concurrent.CountDownLatch

/** Recover imports before a service or WebView can reopen transferred data. */
class TransferApplication : android.app.Application(), android.app.Application.ActivityLifecycleCallbacks {
    companion object { @Volatile var imported=false }
    private val activities=java.util.Collections.newSetFromMap(java.util.WeakHashMap<Activity,Boolean>())
    private val waiting=mutableMapOf<Activity,CountDownLatch>()
    override fun onCreate() {
        super.onCreate()
        val process=if(android.os.Build.VERSION.SDK_INT>=28) android.app.Application.getProcessName() else java.io.File("/proc/self/cmdline").readText().trimEnd('\u0000')
        if(process==applicationInfo.processName){
            AppTransferActivity.recover(this)
            AppTransferActivity.restoreBrowser(this)
        }
        registerActivityLifecycleCallbacks(this)
    }
    fun closeOthers(keeper: Activity): CountDownLatch {
        val others=activities.filter { it!==keeper&&!it.isDestroyed }
        val done=CountDownLatch(others.size)
        for(activity in others){waiting[activity]=done;if(!activity.isFinishing)activity.finish()}
        return done
    }
    override fun onActivityCreated(activity: Activity,state: Bundle?){activities.add(activity)}
    override fun onActivityDestroyed(activity: Activity){activities.remove(activity);waiting.remove(activity)?.countDown()}
    override fun onActivityStarted(activity: Activity){}
    override fun onActivityResumed(activity: Activity){}
    override fun onActivityPaused(activity: Activity){}
    override fun onActivityStopped(activity: Activity){}
    override fun onActivitySaveInstanceState(activity: Activity,state: Bundle){}
}
