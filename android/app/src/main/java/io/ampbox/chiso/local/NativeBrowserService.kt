package io.ampbox.chiso.local

import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.hardware.display.DisplayManager
import android.os.*
import android.view.SurfaceControlViewHost
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import io.ampbox.chiso.BuildConfig
import org.json.JSONObject
import java.io.Closeable
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

object NativeBrowserProcess {
    const val REGISTER=1
    const val COMMAND=2
    const val ATTACH=3
    const val DETACH=4
    const val EVENT=5
    const val SURFACE=6
    const val PRESENTED=7
    private var initialized=false
    @Synchronized fun initialize() {
        if(initialized)return
        if(Build.VERSION.SDK_INT>=30)WebView.setDataDirectorySuffix("browser")
        else error("Android 11 or newer")
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        initialized=true
    }
    fun socketName(context:Context):String {
        val preferences=context.getSharedPreferences("native-browser",Context.MODE_PRIVATE)
        val id=preferences.getString("socket",null)?:UUID.randomUUID().toString().also { check(preferences.edit().putString("socket",it).commit()) }
        return "chiso-browser-${Process.myUid()}-$id"
    }
}

/** Browser WebViews stay in their own process and are embedded in the utility viewport. */
@android.annotation.TargetApi(30)
class NativeBrowserService:Service() {
    private lateinit var browser:NativeBrowser
    private var client:Messenger?=null
    private var session=""
    private var lease=0L
    private var host:SurfaceControlViewHost?=null
    private var hostToken:IBinder?=null
    private var container:FrameLayout?=null
    private val pendingOpens=linkedMapOf<String,JSONObject>()
    private val handler=Handler(Looper.getMainLooper()){message->receive(message);true}
    private val messenger=Messenger(handler)
    override fun onCreate() {
        super.onCreate();NativeBrowserProcess.initialize();browser=NativeBrowser.obtain(this)
        browser.changed={render();sendState()}
        browser.onOpen={id,url,background,sessionId->
            val detail=JSONObject().put("id",id).put("url",url.takeUnless{it=="about:blank"}?:"").put("background",background).put("sessionId",sessionId)
            pendingOpens[id]=detail;sendEvent("open",detail)
        }
    }
    override fun onBind(intent:Intent):IBinder=messenger.binder
    private fun sendEvent(type:String,detail:JSONObject) {
        runCatching { client?.send(Message.obtain(null,NativeBrowserProcess.EVENT).apply {data=Bundle().apply {putString("session",session);putString("type",type);putString("detail",detail.toString())}}) }
    }
    private fun sendState(){sendEvent("state",browser.utilityState())}
    private fun render() {
        val parent=container?:return
        val view=browser.active()?.view
        if(view?.parent!==parent) {
            parent.removeAllViews()
            if(view!=null){(view.parent as? ViewGroup)?.removeView(view);parent.addView(view,FrameLayout.LayoutParams(-1,-1))}
        }
    }
    private fun detach() {
        browser.embeddedVisible=false
        container?.removeAllViews();container=null
        host?.release();host=null;hostToken=null
    }
    private fun receive(message:Message) {
        if(message.sendingUid!=Process.myUid())return
        val data=message.data
        val incoming=data.getString("session")?:return
        if(message.what==NativeBrowserProcess.REGISTER) {
            if(incoming!=session){detach();session=incoming;lease=0}
            client=message.replyTo;sendState();pendingOpens.values.toList().forEach{sendEvent("open",it)};return
        }
        if(incoming!=session)return
        try {
            when(message.what) {
                NativeBrowserProcess.COMMAND -> {
                    val text=data.getString("command")?:return;require(text.length<=65536)
                    val command=JSONObject(text)
                    if(command.optString("type")=="ack-open")pendingOpens.remove(command.optString("id"))
                    else browser.utilityCommand(command)
                }
                NativeBrowserProcess.ATTACH -> {
                    val token=data.getBinder("token")?:return
                    val next=data.getLong("lease");if(next<lease)return;lease=next
                    val width=data.getInt("width");val height=data.getInt("height");require(width in 1..8192&&height in 1..8192)
                    if(host==null||hostToken!=token) {
                        detach();hostToken=token
                        val display=getSystemService(DisplayManager::class.java).getDisplay(data.getInt("display"))?:error("Display unavailable")
                        host=SurfaceControlViewHost(this,display,token)
                        container=FrameLayout(this);host!!.setView(container!!,width,height);render()
                    }else host!!.relayout(width,height)
                    browser.embeddedVisible=true
                    val pkg=host!!.surfacePackage
                    try {client?.send(Message.obtain(null,NativeBrowserProcess.SURFACE).apply {this.data=Bundle().apply {putString("session",session);putLong("lease",lease);putParcelable("surface",pkg)}})}finally{pkg?.release()}
                }
                NativeBrowserProcess.DETACH -> if(data.getLong("lease")==lease)detach()
                NativeBrowserProcess.PRESENTED -> if(data.getLong("lease")==lease) {
                    browser.active()?.view?.postInvalidateOnAnimation()
                    container?.postInvalidateOnAnimation()
                }
            }
        }catch(_:Exception){sendEvent("state",browser.utilityState().put("error","Could not open browser"))}
    }
    override fun onDestroy() {
        detach();browser.changed=null;browser.onOpen=null;super.onDestroy()
    }
}

class NativeBrowserBinding(private val context:Context):Closeable {
    private val main=Handler(Looper.getMainLooper())
    private val ready=CountDownLatch(1)
    @Volatile private var closed=false
    private var bound=false
    private val connection=object:ServiceConnection {
        override fun onServiceConnected(name:ComponentName,service:IBinder){ready.countDown()}
        override fun onServiceDisconnected(name:ComponentName){}
        override fun onNullBinding(name:ComponentName){ready.countDown()}
        override fun onBindingDied(name:ComponentName){main.post{if(bound)runCatching{context.unbindService(this)};bound=false;if(!closed)bind()}}
    }
    private fun bind(){if(closed){ready.countDown();return};bound=runCatching{context.bindService(Intent(context,NativeBrowserService::class.java),connection,Context.BIND_AUTO_CREATE)}.getOrDefault(false);if(!bound)ready.countDown()}
    fun connect():String {
        if(Build.VERSION.SDK_INT<30)return ""
        val name=NativeBrowserProcess.socketName(context);main.post{bind()};ready.await(8,TimeUnit.SECONDS);return "@$name"
    }
    override fun close(){closed=true;main.post{if(bound){runCatching{context.unbindService(connection)};bound=false}}}
}
