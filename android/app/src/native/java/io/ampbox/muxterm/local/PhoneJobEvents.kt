package io.ampbox.muxterm.local

import android.Manifest
import android.app.PendingIntent
import android.content.*
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.os.*
import android.service.notification.NotificationListenerService
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import io.ampbox.muxterm.BuildConfig
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** One app-owned collector. Only durable matching facts cross into the Job API. */
object PhoneJobEvents {
    const val BOUNDARY="io.ampbox.muxterm.PHONE_JOB_BOUNDARY"
    private val worker=Executors.newSingleThreadScheduledExecutor{Thread(it,"phone-job-events")}
    @Volatile private var started=false
    private lateinit var app: Context
    private lateinit var store: PhoneJobStore
    private var entries=JSONArray()
    private val registered=mutableMapOf<String,PendingIntent>()
    private val registering=mutableSetOf<String>()
    private val registrationRetry=mutableMapOf<String,Long>()
    @Volatile private var locationServiceError=false
    private var fix: Location?=null
    private var requestingFix=false
    private var nextFix=0L
    private var nextRebind=0L
    private var nextStart=0L
    @Volatile private var placesReady=true
    @Volatile private var queued=0
    private var appsJSON="[]"
    private var appsAt=0L
    private var wake: android.os.PowerManager.WakeLock?=null

    @Synchronized fun token(context: Context): String {
        val prefs=context.getSharedPreferences("phone-jobs",Context.MODE_PRIVATE)
        return prefs.getString("native-token",null)?:((UUID.randomUUID().toString()+UUID.randomUUID()).replace("-","")).also{
            check(prefs.edit().putString("native-token",it).commit())
        }
    }
    fun hasSubscriptions(context: Context)=context.getSharedPreferences("phone-jobs",Context.MODE_PRIVATE).getBoolean("active",false)
    fun notificationAccess(context: Context)=context.packageName in NotificationManagerCompat.getEnabledListenerPackages(context)
    fun locationSupported(context: Context)=GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context)==ConnectionResult.SUCCESS
    @Synchronized fun start(context: Context) {
        if(started||!BuildConfig.NATIVE_RUNTIME)return
        app=context.applicationContext;store=PhoneJobStore(app)
        entries=runCatching{JSONArray(app.getSharedPreferences("phone-jobs",Context.MODE_PRIVATE).getString("jobs","[]"))}.getOrDefault(JSONArray())
        started=true
        worker.scheduleWithFixedDelay({runCatching{cycle()}},0,2,TimeUnit.SECONDS)
    }
    fun restore(context: Context) {start(context);worker.execute{ensureRuntime();configurePlaces()}}
    private fun ensureRuntime() {
        if(!hasSubscriptions(app)||NativeRuntimeService.ready||SystemClock.elapsedRealtime()<nextStart)return
        nextStart=SystemClock.elapsedRealtime()+30000
        // Android can defer a background start. Keep the outbox intact until
        // its sticky service, boot recovery, or the user restores the runtime.
        runCatching{ContextCompat.startForegroundService(app,Intent(app,NativeRuntimeService::class.java))}
    }
    private fun subscriptions()=(0 until entries.length()).map{entries.getJSONObject(it)}
    private fun cycle() {
        ensureRuntime()
        val response=NativeControl.call(app,"GET","/api/android/job-triggers/config")
        val next=response.getJSONArray("jobs")
        val prefs=app.getSharedPreferences("phone-jobs",Context.MODE_PRIVATE)
        val wasActive=prefs.getBoolean("active",false)
        val keepRuntime=next.length()>0||response.optBoolean("running")
        if(next.toString()!=entries.toString()||wasActive!=keepRuntime) {
            check(prefs.edit().putString("jobs",next.toString()).putBoolean("active",keepRuntime).commit())
            entries=next
            store.prune(subscriptions().map{it.getJSONObject("trigger").getString("id")}.toSet())
        }
        if(wasActive!=keepRuntime)runCatching{app.startService(Intent(app,NativeRuntimeService::class.java))}
        configurePlaces()
        if(notificationAccess(app)&&!PhoneJobNotifications.connected&&SystemClock.elapsedRealtime()>=nextRebind) {
            nextRebind=SystemClock.elapsedRealtime()+30000
            NotificationListenerService.requestRebind(ComponentName(app,PhoneJobNotifications::class.java))
        }
        queued=store.pending()
        if(response.optBoolean("running")||queued>0)keepAwake()
        val state=status(app).put("queuedEvents",queued).put("locationReady",placesReady)
        NativeControl.call(app,"POST","/api/android/job-triggers/status",state.toString().toByteArray(Charsets.UTF_8))
        val deadline=SystemClock.elapsedRealtime()+1500
        repeat(16) {
            if(SystemClock.elapsedRealtime()>=deadline)return@repeat
            val event=store.first()?:return@repeat
            val receipt=NativeControl.call(app,"POST","/api/android/job-triggers/events",event.second.toByteArray(Charsets.UTF_8))
            check(receipt.optString("state") in setOf("accepted","ignored"))
            store.acknowledged(event.first)
        }
        queued=store.pending()
    }
    private fun keepAwake() {
        if(wake==null)wake=app.getSystemService(android.os.PowerManager::class.java).newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK,"chiso:phone-job-event").apply{setReferenceCounted(false)}
        wake?.acquire(30000)
    }
    fun baseline(keys: List<Pair<String,Long>>) {worker.execute{runCatching{store.baseline(keys,System.currentTimeMillis())}}}
    fun notification(context: Context,key: String,at: Long,messageAt: Long,data: JSONObject) {
        start(context)
        worker.execute {runCatching {
            val selected=subscriptions().filter{entry->
                val filter=entry.getJSONObject("trigger").optJSONObject("notification")?:return@filter false
                filter.optString("packageName")==data.optString("packageName")&&
                    data.optString("title").lowercase(Locale.ROOT).contains(filter.optString("titleContains").lowercase(Locale.ROOT))&&
                    data.optString("text").lowercase(Locale.ROOT).contains(filter.optString("textContains").lowercase(Locale.ROOT))
            }
            // First sight is retained even when no Job matches: a later update
            // must not replay an old notification into a new subscription.
            store.notification(key,at,messageAt,data,selected)
            queued=store.pending()
            if(selected.isNotEmpty()){keepAwake();cycle()}
        }}
    }
    fun removed(context: Context,key: String) {start(context);worker.execute{runCatching{store.removed(key)}}}
    fun boundary(context: Context,subscription: String,inside: Boolean,finished: ()->Unit) {
        start(context)
        worker.execute {try {
            if(!PhoneLocation.fine(app)||!PhoneLocation.background(app)||!PhoneLocation.enabled(app))return@execute
            val entry=subscriptions().firstOrNull{it.getJSONObject("trigger").optString("id")==subscription&&it.getJSONObject("trigger").has("location")}
            if(entry!=null){store.boundary(entry,inside);queued=store.pending();keepAwake();worker.execute{runCatching{cycle()}}}
        }finally{finished()}}
    }
    private fun intent(id: String): PendingIntent {
        val flags=PendingIntent.FLAG_UPDATE_CURRENT or if(Build.VERSION.SDK_INT>=31)PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent.getBroadcast(app,0,Intent(app,PhoneJobReceiver::class.java).setAction(BOUNDARY).setData(Uri.parse("chiso-phone-job:$id")),flags)
    }
    private fun configurePlaces() {
        val manager=app.getSystemService(LocationManager::class.java)
        val allowed=PhoneLocation.fine(app)&&PhoneLocation.background(app)&&PhoneLocation.enabled(app)&&locationSupported(app)
        val places=subscriptions().filter{it.getJSONObject("trigger").has("location")}
        val wanted=if(allowed)places.map{it.getJSONObject("trigger").getString("id")}.toSet() else emptySet()
        registered.keys.toList().filter{it !in wanted}.forEach{id->registered.remove(id)?.let{pending->LocationServices.getGeofencingClient(app).removeGeofences(pending);pending.cancel()}}
        registrationRetry.keys.retainAll(wanted)
        locationServiceError=registrationRetry.isNotEmpty()
        if(!allowed){placesReady=places.isEmpty();return}
        places.forEach{entry->
            // Recheck at the protected call in case the grant was revoked.
            if(ContextCompat.checkSelfPermission(app,Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED)return@forEach
            val trigger=entry.getJSONObject("trigger");val id=trigger.getString("id")
            if(id in registered||id in registering||SystemClock.elapsedRealtime()<(registrationRetry[id]?:0L))return@forEach
            val place=trigger.getJSONObject("location")
            if(store.placeState(id)==null) {
                val location=fix?.takeIf{SystemClock.elapsedRealtimeNanos()-it.elapsedRealtimeNanos in 0..30_000_000_000L}?:PhoneLocation.recent(app)
                if(location==null||location.accuracy>place.getDouble("radiusMeters")) {requestBaseline();return@forEach}
                val distance=FloatArray(1)
                Location.distanceBetween(location.latitude,location.longitude,place.getDouble("latitude"),place.getDouble("longitude"),distance)
                store.seedPlace(id,distance[0]<=place.getDouble("radiusMeters"))
            }
            val pending=intent(id)
            runCatching{manager.removeProximityAlert(pending)}
            val geofence=Geofence.Builder().setRequestId(id)
                .setCircularRegion(place.getDouble("latitude"),place.getDouble("longitude"),place.getDouble("radiusMeters").toFloat())
                .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT)
                .setExpirationDuration(Geofence.NEVER_EXPIRE).setNotificationResponsiveness(30000).build()
            val request=GeofencingRequest.Builder().addGeofence(geofence)
                .setInitialTrigger(GeofencingRequest.INITIAL_TRIGGER_ENTER or GeofencingRequest.INITIAL_TRIGGER_EXIT).build()
            registering.add(id)
            LocationServices.getGeofencingClient(app).addGeofences(request,pending)
                .addOnSuccessListener{worker.execute{
                    registering.remove(id);registrationRetry.remove(id)
                    val stillEnabled=subscriptions().any{it.getJSONObject("trigger").optString("id")==id}
                    if(stillEnabled){registered[id]=pending}else{LocationServices.getGeofencingClient(app).removeGeofences(pending);pending.cancel()}
                    locationServiceError=registrationRetry.isNotEmpty()
                    placesReady=subscriptions().filter{it.getJSONObject("trigger").has("location")}.all{it.getJSONObject("trigger").getString("id") in registered}
                }}
                .addOnFailureListener{worker.execute{registering.remove(id);registrationRetry[id]=SystemClock.elapsedRealtime()+30000;locationServiceError=true;placesReady=false}}
        }
        placesReady=places.all{it.getJSONObject("trigger").getString("id") in registered}
    }
    fun retryLocation(context: Context) {start(context);worker.execute{registrationRetry.clear();runCatching{configurePlaces()}}}
    fun locationUnavailable(context: Context,id: String) {start(context);worker.execute{
        registered.remove(id);registering.remove(id);registrationRetry[id]=SystemClock.elapsedRealtime()+30000
        locationServiceError=true;placesReady=false
    }}
    private fun requestBaseline() {
        if(requestingFix||SystemClock.elapsedRealtime()<nextFix)return
        requestingFix=true;nextFix=SystemClock.elapsedRealtime()+300000
        PhoneLocation.request(app){location->worker.execute{requestingFix=false;fix=location;runCatching{configurePlaces()}}}
    }
    fun locationObserved(context: Context,location: Location) {
        start(context);worker.execute{fix=location;runCatching{configurePlaces()}}
    }
    @Synchronized fun status(context: Context): JSONObject {
        val now=SystemClock.elapsedRealtime()
        if(appsAt==0L||now-appsAt>60000) {
            val launcher=Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            val apps=context.packageManager.queryIntentActivities(launcher,0).distinctBy{it.activityInfo.packageName}
                .filter{it.activityInfo.packageName!=context.packageName}.sortedBy{it.loadLabel(context.packageManager).toString().lowercase(Locale.ROOT)}.take(256)
            appsJSON=JSONArray(apps.map{JSONObject().put("packageName",it.activityInfo.packageName).put("label",it.loadLabel(context.packageManager).toString().take(64))}).toString();appsAt=now
        }
        return JSONObject().put("available",BuildConfig.NATIVE_RUNTIME)
            .put("notificationAccess",notificationAccess(context)).put("notificationConnected",PhoneJobNotifications.connected)
            .put("fineLocation",PhoneLocation.fine(context)).put("backgroundLocation",PhoneLocation.background(context))
            .put("locationEnabled",PhoneLocation.enabled(context)).put("locationReady",placesReady)
            .put("locationSupported",locationSupported(context)).put("locationServiceError",locationServiceError)
            .put("queuedEvents",queued).put("apps",JSONArray(appsJSON))
    }
    @Synchronized fun refreshApps(){appsAt=0}
}
