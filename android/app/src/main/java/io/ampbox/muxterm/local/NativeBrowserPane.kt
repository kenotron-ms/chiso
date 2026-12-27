package io.ampbox.muxterm.local

import android.app.Activity
import android.content.*
import android.os.*
import android.view.*
import android.webkit.WebView
import android.widget.FrameLayout
import org.json.JSONObject
import java.io.Closeable
import java.util.UUID
import kotlin.math.ceil
import kotlin.math.floor

/** Places an isolated browser surface inside the existing web utility viewport. */
@android.annotation.TargetApi(30)
class NativeBrowserPane(
    private val activity:Activity,
    private val root:FrameLayout,
    private val webView:WebView,
    private val external:(String)->Unit,
):Closeable,SurfaceHolder.Callback {
    private val session=UUID.randomUUID().toString()
    private val surface=SurfaceView(activity)
    private var service:Messenger?=null
    private var bound=false
    private var closed=false
    private var pageReady=false
    private var resumed=true
    private var wanted=false
    private var lease=0L
    private var attached=false
    private var viewport:JSONObject?=null
    private var pendingState:JSONObject?=null
    private val pendingOpens=linkedMapOf<String,JSONObject>()
    private var resetPending=false
    private val receiver=Messenger(Handler(Looper.getMainLooper()){message->
        if(message.sendingUid!=Process.myUid())return@Handler true
        val data=message.data
        if(data.getString("session")!=session)return@Handler true
        if(message.what==NativeBrowserProcess.EVENT) {
            val detail=runCatching{JSONObject(data.getString("detail")?:"{}")}.getOrNull()?:return@Handler true
            when(data.getString("type")) {
                "state" -> {pendingState=detail;flushEvents()}
                "open" -> {pendingOpens[detail.optString("id")]=detail;flushEvents()}
            }
        }else if(message.what==NativeBrowserProcess.SURFACE) {
            data.classLoader=SurfaceControlViewHost.SurfacePackage::class.java.classLoader
            @Suppress("DEPRECATION") val pkg=data.getParcelable<SurfaceControlViewHost.SurfacePackage>("surface")
            if(pkg!=null){if(!closed&&wanted&&resumed&&data.getLong("lease")==lease){
                surface.setChildSurfacePackage(pkg)
                send(NativeBrowserProcess.PRESENTED,Bundle().apply{putLong("lease",lease)})
            }else pkg.release()}
        }
        true
    })
    private val connection=object:ServiceConnection {
        override fun onServiceConnected(name:ComponentName,binder:IBinder) {
            if(closed)return
            service=Messenger(binder);resetPending=true
            send(NativeBrowserProcess.REGISTER)
            flushEvents();applyViewport();if(surface.holder.surface.isValid)attachSurface()
        }
        override fun onServiceDisconnected(name:ComponentName){service=null;attached=false;surface.visibility=View.INVISIBLE}
        override fun onBindingDied(name:ComponentName){service=null;if(bound)runCatching{activity.unbindService(this)};bound=false;if(!closed)bind()}
    }
    init {
        check(Build.VERSION.SDK_INT>=30)
        surface.setZOrderOnTop(true)
        surface.visibility=View.INVISIBLE
        surface.holder.addCallback(this)
        root.addView(surface,FrameLayout.LayoutParams(1,1,Gravity.TOP or Gravity.LEFT))
        bind()
    }
    private fun bind(){bound=activity.bindService(Intent(activity,NativeBrowserService::class.java),connection,Context.BIND_AUTO_CREATE)}
    private fun send(what:Int,values:Bundle=Bundle()) {
        values.putString("session",session)
        runCatching{service?.send(Message.obtain(null,what).apply{data=values;replyTo=receiver})}
    }
    fun pageStarted(){pageReady=false;viewport=null;wanted=false;applyViewport()}
    fun pageFinished(){pageReady=true;flushEvents();command(JSONObject().put("type","status"))}
    fun resumed(value:Boolean){resumed=value;applyViewport()}
    private fun flushEvents() {
        if(!pageReady||closed)return
        if(resetPending){webView.evaluateJavascript("window.__chisoAndroidBrowserReset?.()",null);resetPending=false}
        pendingState?.let{webView.evaluateJavascript("window.__muxtermDesktopReceive?.($it)",null)};pendingState=null
        pendingOpens.values.toList().forEach{webView.evaluateJavascript("window.__muxtermDesktopOpen?.($it)",null)};pendingOpens.clear()
    }
    fun command(message:JSONObject) {
        when(message.optString("type")) {
            "layout" -> {viewport=message;applyViewport()}
            "external" -> external(message.optString("url"))
            else -> {
                if(service==null){if(message.optString("type")!="status")webView.evaluateJavascript("window.__muxtermDesktopReceive?.({error:'Browser unavailable'})",null);return}
                send(NativeBrowserProcess.COMMAND,Bundle().apply{putString("command",message.toString())})
            }
        }
    }
    @Suppress("DEPRECATION")
    private fun applyViewport() {
        val layout=viewport
        val rect=layout?.optJSONObject("rect")
        var visible=!closed&&resumed&&pageReady&&service!=null&&layout?.optBoolean("visible")==true&&rect!=null
        if(rect!=null) {
            val x=rect.optDouble("X",0.0);val y=rect.optDouble("Y",0.0);val width=rect.optDouble("Width",0.0);val height=rect.optDouble("Height",0.0)
            visible=visible&&listOf(x,y,width,height).all{it.isFinite()}&&width>0&&height>0
            val exclusions=layout?.optJSONArray("exclusions")
            if(exclusions!=null)for(index in 0 until exclusions.length()) {
                val r=exclusions.optJSONObject(index)?:continue
                if(r.optBoolean("PaintOnly"))continue
                if(r.optDouble("X")<x+width&&r.optDouble("X")+r.optDouble("Width")>x&&r.optDouble("Y")<y+height&&r.optDouble("Y")+r.optDouble("Height")>y)visible=false
            }
            if(visible) {
                val scale=webView.scale.toDouble()
                val left=floor(x*scale).toInt().coerceIn(0,webView.width)
                val top=floor(y*scale).toInt().coerceIn(0,webView.height)
                val w=(ceil((x+width)*scale).toInt().coerceAtMost(webView.width)-left).coerceAtLeast(0)
                val h=(ceil((y+height)*scale).toInt().coerceAtMost(webView.height)-top).coerceAtLeast(0)
                visible=w>0&&h>0
                if(visible){val params=surface.layoutParams as FrameLayout.LayoutParams;if(params.width!=w||params.height!=h||params.leftMargin!=left||params.topMargin!=top){params.width=w;params.height=h;params.leftMargin=left;params.topMargin=top;surface.layoutParams=params}}
            }
        }
        wanted=visible
        if(!visible&&attached){send(NativeBrowserProcess.DETACH,Bundle().apply{putLong("lease",lease)});attached=false}
        surface.visibility=if(visible)View.VISIBLE else View.INVISIBLE
    }
    private fun attachSurface() {
        if(!wanted||closed||service==null||surface.hostToken==null||surface.width<=0||surface.height<=0)return
        lease++;attached=true
        send(NativeBrowserProcess.ATTACH,Bundle().apply{putBinder("token",surface.hostToken);putInt("display",surface.display.displayId);putInt("width",surface.width);putInt("height",surface.height);putLong("lease",lease)})
    }
    override fun surfaceCreated(holder:SurfaceHolder){attachSurface()}
    override fun surfaceChanged(holder:SurfaceHolder,format:Int,width:Int,height:Int){attachSurface()}
    override fun surfaceDestroyed(holder:SurfaceHolder){if(attached)send(NativeBrowserProcess.DETACH,Bundle().apply{putLong("lease",lease)});attached=false}
    override fun close(){closed=true;if(attached)send(NativeBrowserProcess.DETACH,Bundle().apply{putLong("lease",lease)});if(bound)runCatching{activity.unbindService(connection)};bound=false;service=null;surface.holder.removeCallback(this);root.removeView(surface)}
}
