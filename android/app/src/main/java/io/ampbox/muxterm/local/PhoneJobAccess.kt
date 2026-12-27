package io.ampbox.muxterm.local

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.ActivityCompat
import org.json.JSONObject
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.api.ResolvableApiException
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.LocationSettingsRequest
import com.google.android.gms.location.Priority

/** Permission and place-selection actions are initiated in the existing Job editor. */
class PhoneJobAccess(private val activity: Activity,private val emit: (JSONObject)->Unit) {
    companion object {const val LOCATION_REQUEST=8046;const val LOCATION_SETTINGS=8047}
    private var pendingPosition=""
    private var cancelFix: (()->Unit)?=null
    private var fixGeneration=0
    fun status(){emit(PhoneJobEvents.status(activity))}
    fun resumed(){
        PhoneJobEvents.refreshApps();status()
        if(pendingPosition.isNotEmpty()) {
            if(PhoneLocation.fine(activity))position() else positionResult(null,"Location access required")
        }
    }
    fun command(message: JSONObject) {
        when(message.optString("action")) {
            "status" -> status()
            "notifications" -> {
                val intent=if(Build.VERSION.SDK_INT>=30)Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,ComponentName(activity,PhoneJobNotifications::class.java).flattenToString())
                    else Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                runCatching{activity.startActivity(intent)}.onFailure{activity.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))}
            }
            "location" -> {
                if(!PhoneJobEvents.locationSupported(activity))GoogleApiAvailability.getInstance().makeGooglePlayServicesAvailable(activity).addOnCompleteListener{status();PhoneJobEvents.retryLocation(activity)}
                else if(!PhoneLocation.fine(activity))requestFine()
                else if(!PhoneLocation.enabled(activity))activity.startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
                else if(!PhoneLocation.background(activity))activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:${activity.packageName}")))
                else {
                    val request=LocationSettingsRequest.Builder().addLocationRequest(LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY,60000).build()).setAlwaysShow(true).build()
                    LocationServices.getSettingsClient(activity).checkLocationSettings(request)
                        .addOnSuccessListener{PhoneJobEvents.retryLocation(activity);status()}
                        .addOnFailureListener{error->if(error is ResolvableApiException&&!activity.isFinishing&&!activity.isDestroyed)error.startResolutionForResult(activity,LOCATION_SETTINGS) else status()}
                }
            }
            "position" -> {
                pendingPosition=message.optString("requestId").take(128)
                if(pendingPosition.isEmpty())return
                if(!PhoneLocation.fine(activity))requestFine() else position()
            }
        }
    }
    private fun requestFine(){
        val prefs=activity.getSharedPreferences("phone-jobs",Activity.MODE_PRIVATE)
        if(prefs.getBoolean("location-requested",false)&&!ActivityCompat.shouldShowRequestPermissionRationale(activity,Manifest.permission.ACCESS_FINE_LOCATION)) {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:${activity.packageName}")));return
        }
        prefs.edit().putBoolean("location-requested",true).apply()
        ActivityCompat.requestPermissions(activity,arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION),LOCATION_REQUEST)
    }
    fun permissionResult(code: Int) {
        if(code!=LOCATION_REQUEST)return
        status()
        if(pendingPosition.isNotEmpty()) {
            if(PhoneLocation.fine(activity))position() else positionResult(null,"Location access required")
        }
    }
    fun activityResult(code: Int){if(code==LOCATION_SETTINGS){PhoneJobEvents.retryLocation(activity);status()}}
    private fun position() {
        val generation=++fixGeneration
        val request=pendingPosition
        cancelFix?.invoke()
        cancelFix=PhoneLocation.request(activity){location->
            if(generation!=fixGeneration||pendingPosition!=request)return@request
            if(location==null)positionResult(null,"Location unavailable")
            else {PhoneJobEvents.locationObserved(activity,location);positionResult(JSONObject().put("latitude",location.latitude).put("longitude",location.longitude).put("accuracy",location.accuracy))}
        }
    }
    private fun positionResult(position: JSONObject?,error: String="") {
        val request=pendingPosition;pendingPosition=""
        if(request.isEmpty())return
        val detail=PhoneJobEvents.status(activity).put("requestId",request)
        if(position!=null)detail.put("position",position)
        if(error.isNotEmpty())detail.put("error",error)
        emit(detail)
    }
    fun close(){fixGeneration++;pendingPosition="";cancelFix?.invoke();cancelFix=null}
}
