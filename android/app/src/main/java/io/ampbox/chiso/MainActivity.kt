package io.ampbox.chiso

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.util.Log
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.ClientCertRequest
import android.webkit.SslErrorHandler
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import io.ampbox.chiso.notify.FleetWatchService
import io.ampbox.chiso.local.LocalRuntimeActivity
import io.ampbox.chiso.local.LocalRuntimeGateway
import io.ampbox.chiso.local.LocalRuntimeService

/**
 * A plain WebView that hosts Chiso and grants it capabilities.
 *
 * It implements no Chiso feature: the chief of staff, voice over WebRTC and
 * remote sessions all already work in the web app. This class exists to give
 * that page a microphone that keeps working - see docs/design/webview-wrapper.md
 * on branch design/webview-wrapper.
 */
class MainActivity : android.app.Activity() {

    companion object {
        const val TAG = "chiso"
        private const val REQ_STARTUP_PERMS = 4002

        /** Origin the wrapper is currently pointed at, e.g. "https://chiso.example.com". */
        @JvmStatic
        @Volatile
        var origin: String = ""
            private set
    }

    private lateinit var root: FrameLayout
    private lateinit var webView: ChisoWebView
    private lateinit var chromeClient: ChisoChromeClient
    private var browserPane: io.ampbox.chiso.local.NativeBrowserPane? = null
    private var phoneJobAccess: io.ampbox.chiso.local.PhoneJobAccess? = null
    private lateinit var terminalSelection: TerminalSelection
    private var currentUrl: String = ""

    /** Origin of the page actually committed in the WebView. Read by NativeBridge
     *  from the JS thread, so it is written on the UI thread and kept volatile. */
    @Volatile
    private var liveOrigin: String = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if(io.ampbox.chiso.BuildConfig.LEGACY_TRANSFER||io.ampbox.chiso.TransferApplication.imported){
            startActivity(Intent(this,io.ampbox.chiso.AppTransferActivity::class.java));finish();return
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        if (openRuntimeWhenNeeded()) return

        // Allow `adb shell am start -n io.ampbox.chiso/.MainActivity -e url https://host`
        // to repoint the wrapper without a rebuild.
        intent?.getStringExtra("url")?.let { UrlResolver.saveUrl(this, it) }

        currentUrl = UrlResolver.resolveUrl(this)
        origin = UrlResolver.originOf(currentUrl)

        root = FrameLayout(this)
        setContentView(
            root,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )

        // Keep the web app out from under the status/navigation bars.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        configureCookies()
        attachWebView()

        // The service flips this whenever a session starts or ends. Pinning the
        // window visible is the only defence against Blink freezing the page
        // with the screen off - design doc W1.4b, and ChisoWebView.
        VoiceSessionService.onRunningChanged = { running ->
            runOnUiThread { webView.pinVisible = running }
        }
        VoiceSessionService.events = { event ->
            runOnUiThread {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('chiso-native',{detail:'$event'}))",
                    null,
                )
            }
        }

        requestStartupPermissions()

        if (savedInstanceState == null || LocalRuntimeGateway.isLocalUrl(currentUrl)) {
            // A restored legacy WebView must not override the local gateway URL.
            Log.i(TAG, "loading $currentUrl")
            webView.loadUrl(currentUrl)
        } else {
            webView.restoreState(savedInstanceState)
        }
    }

    // -----------------------------------------------------------------------
    // A2 - cookies must survive the app closing, or the demo dies at login
    // -----------------------------------------------------------------------

    /**
     * Chiso's session cookie (`muxterm_session`, internal/server/authclient.go)
     * is set with an explicit MaxAge, so it is a persistent cookie and WebView
     * will write it to disk - but only if the store is actually flushed.
     * WebView flushes lazily; a process death between login and flush loses it.
     */
    private fun configureCookies() {
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
    }

    private fun flushCookies() {
        CookieManager.getInstance().flush()
    }

    /** Recents and old notification intents can restore this activity directly. */
    private fun openRuntimeWhenNeeded(): Boolean {
        if (BuildConfig.NATIVE_RUNTIME) {
            if (io.ampbox.chiso.local.NativeRuntimeService.ready) return false
            startActivity(Intent(this, io.ampbox.chiso.local.NativeRuntimeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            finish()
            return true
        }
        if (!BuildConfig.LOCAL_RUNTIME || LocalRuntimeService.ready) return false
        startActivity(Intent(this, LocalRuntimeActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        finish()
        return true
    }

    /**
     * Two jobs. The service must be started from a visible Activity (Android
     * 12+ forbids starting a while-in-use foreground service from the
     * background), and the notifier needs to know the user is looking at the
     * app so it can stay quiet about changes happening on screen in front of
     * them.
     */
    override fun onResume() {
        super.onResume()
        if (!::webView.isInitialized) return
        browserPane?.resumed(true)
        phoneJobAccess?.resumed()
        FleetWatchService.appInForeground = true
        if (FleetWatchService.isEnabled(this)) FleetWatchService.start(this)
    }

    override fun onPause() {
        super.onPause()
        browserPane?.resumed(false)
        if (::terminalSelection.isInitialized) terminalSelection.dismiss()
        FleetWatchService.appInForeground = false
        // Deliberately NOT calling webView.onPause() or pauseTimers(): design
        // doc W1.4 calls that "the single most likely way to build the whole
        // thing correctly and still have it fail", because pausing the WebView
        // in onPause is the idiom every tutorial teaches - and it stops exactly
        // what the foreground service exists to keep running.
        flushCookies()
    }

    /**
     * Tapping a lane notification lands here, because MainActivity is
     * `singleTask` and the notification's PendingIntent is SINGLE_TOP: the
     * existing task is resumed rather than a second copy stacked on top. There
     * is nothing to navigate to - the Chiso web app is one page with no
     * per-workspace URL - so bringing the app forward IS the whole action.
     */
    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (openRuntimeWhenNeeded()) return
        intent?.getStringExtra("url")?.let {
            UrlResolver.saveUrl(this, it)
            currentUrl = it
            origin = UrlResolver.originOf(it)
            webView.loadUrl(it)
        }
    }

    override fun onStop() {
        super.onStop()
        flushCookies()
    }

    // -----------------------------------------------------------------------
    // WebView
    // -----------------------------------------------------------------------

    private fun attachWebView() {
        webView = ChisoWebView(this)
        root.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        configureWebView()
    }

    private fun configureWebView() {
        webView.settings.apply {
            // Defaults are false, false, true respectively; Chiso needs all
            // three changed (design doc W1.3).
            javaScriptEnabled = true
            if (BuildConfig.NATIVE_RUNTIME) userAgentString += " ChisoNativePhone/1"
            domStorageEnabled = true
            // The assistant's inbound audio element is played programmatically
            // with no user gesture; leaving this true silently kills voice.
            mediaPlaybackRequiresUserGesture = false
            loadWithOverviewMode = true
            useWideViewPort = true
            setSupportMultipleWindows(true)
        }

        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        terminalSelection = TerminalSelection(this, webView, ::openWebLink)
        chromeClient = ChisoChromeClient(this).apply {
            onOpenWindowUrl = { url -> openWebLink(url) }
            onAudioGranted = {
                // The web app has no native bridge yet, so this is the honest
                // signal that a voice session is starting: the page just asked
                // for the microphone. We are in the foreground here (the user
                // pressed the orb), which is what Android 12+ requires for
                // starting a while-in-use foreground service.
                if (!VoiceSessionService.running) VoiceSessionService.start(this@MainActivity)
            }
        }
        webView.webChromeClient = chromeClient

        if(BuildConfig.NATIVE_RUNTIME)phoneJobAccess=io.ampbox.chiso.local.PhoneJobAccess(this){detail->
            if(UrlResolver.originOf(webView.url.orEmpty())==origin&&!isFinishing&&!isDestroyed)
                webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('chiso-phone-job-access',{detail:$detail}))",null)
        }

        if(BuildConfig.NATIVE_RUNTIME && Build.VERSION.SDK_INT>=30) {
            browserPane=io.ampbox.chiso.local.NativeBrowserPane(this,root,webView){url->openWebLink(url)}
            if(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                val script=assets.open("native/browser-bridge.js").bufferedReader().use{it.readText()}
                WebViewCompat.addDocumentStartJavaScript(webView,script,setOf(origin))
            }
        }
        webView.addJavascriptInterface(NativeBridge(), "chisoNative")
        if (BuildConfig.NATIVE_RUNTIME && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "chisoPhone", setOf(origin)) { _, message, source, mainFrame, _ ->
                if (mainFrame && UrlResolver.originOf(source.toString()) == origin) runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        if(message.data=="termux")startActivity(Intent(this,io.ampbox.chiso.local.TermuxSetupActivity::class.java))
                        else runCatching{org.json.JSONObject(message.data?:"{}").let{
                            when(it.optString("type")){
                                "browser"->browserPane?.command(it.getJSONObject("message"))
                                "job-triggers"->phoneJobAccess?.command(it)
                                else->Unit
                            }
                        }}
                    }
                }
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) {
                LocalRuntimeGateway.supplyClientCertificate(request)
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                // A self-signed certificate is accepted only for the exact
                // local endpoint and the exact key owned by this installation.
                if (LocalRuntimeGateway.trustsServer(error.url, error.certificate)) {
                    handler.proceed()
                } else handler.cancel()
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val url = request.url
                val scheme = url.scheme?.lowercase()
                if (scheme == "http" || scheme == "https") {
                    // Local Linux has no browser login. External sites belong
                    // in the system browser, while app routes keep their mTLS
                    // WebView. Remote-wrapper login redirects retain their jar.
                    if (request.isForMainFrame && LocalRuntimeGateway.isLocalUrl(currentUrl) &&
                        UrlResolver.originOf(url.toString()) != origin) {
                        openWebLink(url.toString())
                        return true
                    }
                    return false
                }
                return runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                    true
                }.getOrElse {
                    Log.w(TAG, "no handler for $url")
                    true
                }
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                liveOrigin = UrlResolver.originOf(url)
            }

            override fun onPageStarted(view:WebView,url:String,favicon:android.graphics.Bitmap?){browserPane?.pageStarted()}
            override fun onPageFinished(view: WebView, url: String) {
                if(UrlResolver.originOf(url)==origin){
                    if(browserPane!=null){val script=assets.open("native/browser-bridge.js").bufferedReader().use{it.readText()};view.evaluateJavascript(script,null)}
                    browserPane?.pageFinished()
                }
                liveOrigin = UrlResolver.originOf(url)
                // Persist whatever the login flow just set, immediately.
                flushCookies()
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (!request.isForMainFrame) return
                Log.w(TAG, "load error ${error.errorCode} ${error.description} for ${request.url}")
                Toast.makeText(
                    this@MainActivity,
                    "Could not load $currentUrl - press back to change the URL",
                    Toast.LENGTH_LONG,
                ).show()
            }

            // Without this the whole app dies when the renderer is reaped under
            // memory pressure (design doc W1.4). Rebuild instead.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                phoneJobAccess?.close();phoneJobAccess=null
                Log.e(TAG, "renderer gone (crashed=${detail.didCrash()}), rebuilding")
                browserPane?.close();browserPane=null
                root.removeView(view)
                terminalSelection.dismiss()
                chromeClient.dispose()
                view.destroy()
                attachWebView()
                webView.pinVisible = VoiceSessionService.running
                webView.loadUrl(currentUrl)
                return true
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::webView.isInitialized) webView.saveState(outState)
    }

    override fun onDestroy() {
        phoneJobAccess?.close();phoneJobAccess=null
        browserPane?.close();browserPane=null
        if (::terminalSelection.isInitialized) terminalSelection.dismiss()
        if (::chromeClient.isInitialized) chromeClient.dispose()
        VoiceSessionService.onRunningChanged = null
        VoiceSessionService.events = null
        if (isFinishing && VoiceSessionService.running) VoiceSessionService.stop(this)
        flushCookies()
        super.onDestroy()
    }

    // -----------------------------------------------------------------------
    // A3 - permissions
    // -----------------------------------------------------------------------

    /**
     * Ask for everything once, in a single call. Android shows one runtime
     * permission dialog at a time and silently drops a second requestPermissions
     * while one is in flight - asking separately means only the first is ever
     * seen, which is exactly how RECORD_AUDIO ends up quietly ungranted.
     *
     * If the user declines here, the page's own getUserMedia will ask again at
     * the moment of use, which is the better prompt anyway.
     *
     * POST_NOTIFICATIONS is Android 13+ and MUST be asked for at runtime; the
     * manifest line grants nothing on its own. Voice is not gated on it - "apps
     * don't need to request the POST_NOTIFICATIONS permission in order to
     * launch a foreground service", only its notification is suppressed - but
     * lane status alerts are exactly a notification, so without this grant the
     * platform drops them and the feature is silently absent. It is asked for
     * here, in the same single call, rather than at the moment of use, because
     * the moment of use is by definition when the user is not looking at the
     * app.
     */
    private fun requestStartupPermissions() {
        val wanted = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            wanted += Manifest.permission.RECORD_AUDIO
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            wanted += Manifest.permission.POST_NOTIFICATIONS
        }
        if (wanted.isEmpty()) return
        ActivityCompat.requestPermissions(this, wanted.toTypedArray(), REQ_STARTUP_PERMS)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        phoneJobAccess?.permissionResult(requestCode)
        if (::chromeClient.isInitialized) chromeClient.onRuntimePermissionResult(requestCode, permissions, grantResults)
    }
    override fun onActivityResult(requestCode:Int,resultCode:Int,data:Intent?){super.onActivityResult(requestCode,resultCode,data);phoneJobAccess?.activityResult(requestCode)}

    // -----------------------------------------------------------------------
    // Optional page -> native bridge
    // -----------------------------------------------------------------------

    /**
     * Platform capabilities for the configured Chiso page. Every action checks
     * the committed origin because addJavascriptInterface remains attached
     * while the WebView navigates. Clipboard writes require a native Copy
     * action; terminal output never gains clipboard-reading capabilities.
     */
    inner class NativeBridge {
        private fun allowed(): Boolean =
            liveOrigin.isNotEmpty() && liveOrigin == origin

        @JavascriptInterface
        fun transferData(): Boolean {
            if (!allowed() || !BuildConfig.LOCAL_RUNTIME) return false
            runOnUiThread { startActivity(Intent(this@MainActivity,AppTransferActivity::class.java)) }
            return true
        }
        @JavascriptInterface
        fun startVoice(state: String) {
            if (!allowed()) return
            runOnUiThread { VoiceSessionService.start(this@MainActivity, state) }
        }

        @JavascriptInterface
        fun stopVoice() {
            if (!allowed()) return
            runOnUiThread { VoiceSessionService.stop(this@MainActivity) }
        }

        @JavascriptInterface
        fun isVoiceServiceRunning(): Boolean = VoiceSessionService.running

        @JavascriptInterface
        fun openLink(url: String): Boolean {
            if (!allowed() || !isWebLink(url)) return false
            runOnUiThread { if (!isFinishing && !isDestroyed) openWebLink(url) }
            return true
        }

        @JavascriptInterface
        fun showTerminalSelection(payload: String) {
            if (!allowed()) return
            runOnUiThread { if (!isFinishing && !isDestroyed) terminalSelection.show(payload) }
        }

        @JavascriptInterface
        fun capabilities(): String =
            """{"foregroundService":true,"visibilityPin":true,"micSilencedEvents":true,"terminalLinks":true,"terminalSelection":true,"providerOnly":${BuildConfig.NATIVE_RUNTIME}}"""
    }

    private fun isWebLink(value: String): Boolean = runCatching {
        val uri = Uri.parse(value)
        uri.scheme?.lowercase() in listOf("http", "https") && !uri.host.isNullOrEmpty()
    }.getOrDefault(false)

    private fun openWebLink(value: String): Boolean {
        if (!isWebLink(value)) return false
        if (UrlResolver.originOf(value) == origin) {
            webView.loadUrl(value)
            return true
        }
        return runCatching {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(value)).addCategory(Intent.CATEGORY_BROWSABLE))
            true
        }.getOrElse {
            Toast.makeText(this, R.string.terminal_could_not_open_link, Toast.LENGTH_SHORT).show()
            false
        }
    }

    // -----------------------------------------------------------------------
    // The wrapper's only settings surface
    // -----------------------------------------------------------------------

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            showRootDialog()
        }
    }

    private fun showRootDialog() {
        // The only in-app control over lane alerts, and deliberately the only
        // one: everything finer - sound, importance, whether completions show
        // at all - lives in Android's own notification settings, per channel,
        // where the user can reach it by long-pressing the notification itself.
        val alertsOn = FleetWatchService.isEnabled(this)
        val alertsItem = if (alertsOn) "Lane alerts: on" else "Lane alerts: off"
        val items = mutableListOf("Reload", "Change URL", alertsItem, "Exit")
        if (BuildConfig.LOCAL_RUNTIME && !BuildConfig.NATIVE_RUNTIME) items += getString(R.string.local_runtime_title)
        AlertDialog.Builder(this)
            .setTitle("Chiso")
            .setItems(items.toTypedArray()) { _, which ->
                when (which) {
                    0 -> webView.reload()
                    1 -> showUrlDialog()
                    2 -> toggleLaneAlerts(alertsOn)
                    3 -> finish()
                    4 -> startActivity(Intent(this, LocalRuntimeActivity::class.java).putExtra("status_only", true))
                }
            }
            .show()
    }

    /**
     * The watcher resolves the server URL when it dials, so pointing the
     * wrapper somewhere else has to bounce it - otherwise it keeps watching the
     * old server until that socket happens to drop. The restart also re-adopts
     * a baseline, so switching servers never announces the new fleet as news.
     */
    private fun redialWatch() {
        if (!FleetWatchService.isEnabled(this)) return
        FleetWatchService.stop(this)
        webView.postDelayed({ FleetWatchService.start(this) }, 500)
    }

    private fun toggleLaneAlerts(wasOn: Boolean) {
        FleetWatchService.setEnabled(this, !wasOn)
        if (wasOn) {
            FleetWatchService.stop(this)
            Toast.makeText(this, "Lane alerts off", Toast.LENGTH_SHORT).show()
        } else {
            FleetWatchService.start(this)
            Toast.makeText(this, "Lane alerts on", Toast.LENGTH_SHORT).show()
        }
    }

    private fun showUrlDialog() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setText(currentUrl)
        }
        AlertDialog.Builder(this)
            .setTitle("Server URL")
            .setView(input)
            .setPositiveButton("Load") { _, _ ->
                val url = input.text.toString().trim()
                if (url.isNotEmpty()) {
                    UrlResolver.saveUrl(this, url)
                    currentUrl = url
                    origin = UrlResolver.originOf(url)
                    webView.loadUrl(url)
                    redialWatch()
                }
            }
            .setNeutralButton("Reset to default") { _, _ ->
                UrlResolver.resetUrl(this)
                currentUrl = BuildConfig.CHISO_URL
                origin = UrlResolver.originOf(currentUrl)
                webView.loadUrl(currentUrl)
                redialWatch()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }
}
