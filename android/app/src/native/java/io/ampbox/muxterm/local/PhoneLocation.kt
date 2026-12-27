package io.ampbox.muxterm.local

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.*
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicBoolean

/** One bounded fix, shared by explicit place selection and geofence baseline. */
object PhoneLocation {
    fun fine(context: Context)=ContextCompat.checkSelfPermission(context,Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED
    fun background(context: Context)=Build.VERSION.SDK_INT<29||ContextCompat.checkSelfPermission(context,Manifest.permission.ACCESS_BACKGROUND_LOCATION)==PackageManager.PERMISSION_GRANTED
    fun enabled(context: Context): Boolean {
        val manager=context.getSystemService(LocationManager::class.java)
        return runCatching {if(Build.VERSION.SDK_INT>=28)manager.isLocationEnabled else manager.isProviderEnabled(LocationManager.GPS_PROVIDER)||manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)}.getOrDefault(false)
    }
    fun recent(context: Context): Location? {
        if(!fine(context))return null
        val manager=context.getSystemService(LocationManager::class.java)
        return manager.getProviders(true).mapNotNull{provider->
            // Recheck at the protected call in case the grant was revoked.
            if(ContextCompat.checkSelfPermission(context,Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED)return@mapNotNull null
            runCatching{manager.getLastKnownLocation(provider)}.getOrNull()
        }
            .filter{it.hasAccuracy()&&SystemClock.elapsedRealtimeNanos()-it.elapsedRealtimeNanos in 0..30_000_000_000L}
            .minByOrNull{it.accuracy}
    }
    @Suppress("DEPRECATION")
    fun request(context: Context,reply: (Location?)->Unit): ()->Unit {
        val main=Handler(Looper.getMainLooper())
        val finished=AtomicBoolean(false)
        val cancellation=CancellationSignal()
        val manager=context.getSystemService(LocationManager::class.java)
        var oldListener: LocationListener?=null
        fun finish(location: Location?) {
            if(finished.compareAndSet(false,true)) {
                cancellation.cancel();oldListener?.let{runCatching{manager.removeUpdates(it)}}
                reply(location)
            }
        }
        main.post {
            if(finished.get())return@post
            if(!fine(context)||!enabled(context)){finish(null);return@post}
            recent(context)?.let{finish(it);return@post}
            val available=manager.getProviders(true)
            val provider=listOf(LocationManager.GPS_PROVIDER,LocationManager.NETWORK_PROVIDER,"fused").firstOrNull{it in available}
            if(provider==null){finish(null);return@post}
            runCatching {
                if(ContextCompat.checkSelfPermission(context,Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED){finish(null);return@runCatching}
                if(Build.VERSION.SDK_INT>=30)manager.getCurrentLocation(provider,cancellation,context.mainExecutor){finish(it)}
                else {
                    val listener=object: LocationListener {
                        override fun onLocationChanged(location: Location){finish(location)}
                        override fun onStatusChanged(provider: String?,status: Int,extras: Bundle?)=Unit
                        override fun onProviderEnabled(provider: String)=Unit
                        override fun onProviderDisabled(provider: String)=Unit
                    }
                    oldListener=listener;manager.requestSingleUpdate(provider,listener,Looper.getMainLooper())
                }
            }.onFailure{finish(null)}
            main.postDelayed({finish(null)},10000)
        }
        return {main.post{finish(null)};Unit}
    }
}
