package io.ampbox.chiso.local

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.location.LocationManager
import io.ampbox.chiso.BuildConfig
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent

class PhoneJobReceiver: BroadcastReceiver() {
    override fun onReceive(context: Context,intent: Intent) {
        if(!BuildConfig.NATIVE_RUNTIME||BuildConfig.LEGACY_TRANSFER||io.ampbox.chiso.TransferApplication.imported)return
        PhoneJobEvents.start(context)
        if(intent.action==PhoneJobEvents.BOUNDARY) {
            val subscription=intent.data?.schemeSpecificPart?:return
            val event=GeofencingEvent.fromIntent(intent)
            if(event?.hasError()==true){PhoneJobEvents.locationUnavailable(context,subscription);return}
            val inside=if(event!=null&&!event.hasError()&&event.triggeringGeofences?.any{it.requestId==subscription}==true) {
                when(event.geofenceTransition){Geofence.GEOFENCE_TRANSITION_ENTER->true;Geofence.GEOFENCE_TRANSITION_EXIT->false;else->return}
            }else if(intent.hasExtra(LocationManager.KEY_PROXIMITY_ENTERING))intent.getBooleanExtra(LocationManager.KEY_PROXIMITY_ENTERING,false) else return
            val pending=goAsync()
            PhoneJobEvents.boundary(context,subscription,inside){pending.finish()}
        }else if(intent.action in setOf(Intent.ACTION_BOOT_COMPLETED,Intent.ACTION_MY_PACKAGE_REPLACED))PhoneJobEvents.restore(context)
    }
}
