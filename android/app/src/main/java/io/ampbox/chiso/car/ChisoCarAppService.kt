package io.ampbox.chiso.car

import androidx.car.app.CarAppService
import androidx.car.app.Session
import androidx.car.app.validation.HostValidator
import io.ampbox.chiso.BuildConfig
import io.ampbox.chiso.R

/**
 * Entry point Android Auto binds to. All display logic lives in
 * [ChisoSession] / [FleetScreen]; this class only answers "who may connect"
 * and "give me a session".
 */
class ChisoCarAppService : CarAppService() {

    override fun createHostValidator(): HostValidator =
        if (BuildConfig.DEBUG) {
            // ALLOW_ALL is fine for a sideloaded debug build talking to a
            // debug head unit / Desktop Head Unit, and nothing else - it
            // would be an unacceptable host check in anything released.
            HostValidator.ALLOW_ALL_HOSTS_VALIDATOR
        } else {
            HostValidator.Builder(applicationContext)
                .addAllowedHosts(R.array.hosts_allowlist_sample)
                .build()
        }

    override fun onCreateSession(): Session = ChisoSession()
}
