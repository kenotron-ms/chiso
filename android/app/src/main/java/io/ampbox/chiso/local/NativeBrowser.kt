package io.ampbox.chiso.local

import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.view.ViewGroup
import android.webkit.*
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** App-owned tabs. Web pages receive neither the Chiso bridge nor its client certificate. */
class NativeBrowser private constructor(private val app: Context) : Closeable {
    companion object {
        @Volatile private var current: NativeBrowser? = null
        @Synchronized fun obtain(context: Context): NativeBrowser = current ?: run { NativeBrowserProcess.initialize(); NativeBrowser(context.applicationContext) }.also { current = it }
    }
    data class Tab(val id: String, val context: MutableContextWrapper, val view: WebView)
    private val main = Handler(Looper.getMainLooper())
    private val tabs = linkedMapOf<String, Tab>()
    private var selected = ""
    var changed: (() -> Unit)? = null
    var onOpen: ((String,String,Boolean,String)->Unit)? = null
    var embeddedVisible = false
    private val stopped = AtomicBoolean(false)
    private val serial = Semaphore(1)
    private val workers = Executors.newFixedThreadPool(4)
    private val connections = java.util.Collections.synchronizedSet(mutableSetOf<LocalSocket>())
    private val name = NativeBrowserProcess.socketName(app)
    private val server = LocalServerSocket(name)
    val socketPath: String get() = "@$name"
    private val automation by lazy { app.assets.open("native/browser-automation.js").bufferedReader().use { it.readText() } }

    init {
        Thread({
            while (!stopped.get()) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                if (socket.peerCredentials.uid != Process.myUid()) { socket.close(); continue }
                connections.add(socket)
                workers.execute { serve(socket) }
            }
        }, "chiso-browser-control").start()
    }
    fun all(): List<Tab> { checkMain(); return tabs.values.toList() }
    fun active(): Tab? { checkMain(); return tabs[selected] }
    fun select(id: String) { checkMain(); require(tabs.containsKey(id)) { "Tab unavailable" }; selected = id; changed?.invoke() }
    fun closeTab(id: String) { checkMain(); val tab = tabs.remove(id) ?: return; (tab.view.parent as? ViewGroup)?.removeView(tab.view); tab.view.destroy(); if (selected == id) selected = tabs.keys.lastOrNull() ?: ""; changed?.invoke() }
    fun navigate(tab: Tab, url: String) { require(webURL(url)) { "Use an HTTP or HTTPS URL" }; tab.view.loadUrl(url) }
    private fun webURL(url: String): Boolean = url == "about:blank" || runCatching { val uri = Uri.parse(url); uri.scheme?.lowercase() in listOf("http", "https") && !uri.host.isNullOrEmpty() && uri.userInfo == null }.getOrDefault(false)
    @Suppress("SetJavaScriptEnabled")
    fun openTab(url: String) { newTab(url, false) }
    private fun newTab(url: String, background: Boolean, id:String=UUID.randomUUID().toString(), announce:Boolean=true, sessionId:String=""): Tab {
        checkMain(); require(tabs.size < 12) { "Close a browser tab" }; require(webURL(url)) { "Use an HTTP or HTTPS URL" }
        val context = MutableContextWrapper(app)
        val view = WebView(context)
        view.settings.apply { javaScriptEnabled = true; domStorageEnabled = true; allowFileAccess = false; allowContentAccess = false; setSupportMultipleWindows(false); mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean = !webURL(request.url.toString())
            override fun onReceivedSslError(v: WebView, handler: SslErrorHandler, error: android.net.http.SslError) { handler.cancel() }
            override fun onReceivedClientCertRequest(v: WebView, request: ClientCertRequest) { request.cancel() }
            override fun onPageFinished(v: WebView, url: String) { changed?.invoke() }
            override fun doUpdateVisitedHistory(v: WebView, url: String, reload: Boolean) { changed?.invoke() }
            override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean { val id = tabs.values.find { it.view === v }?.id; if (id != null) closeTab(id); return true }
        }
        view.webChromeClient = object : WebChromeClient() { override fun onReceivedTitle(v: WebView, title: String?) { changed?.invoke() } }
        val metrics=app.resources.displayMetrics
        val width=active()?.view?.width?.takeIf { it>0 } ?: metrics.widthPixels
        val height=active()?.view?.height?.takeIf { it>0 } ?: metrics.heightPixels
        view.measure(android.view.View.MeasureSpec.makeMeasureSpec(width,android.view.View.MeasureSpec.EXACTLY),android.view.View.MeasureSpec.makeMeasureSpec(height,android.view.View.MeasureSpec.EXACTLY))
        view.layout(0,0,width,height)
        val tab = Tab(id, context, view); tabs[tab.id] = tab
        if (!background) selected = tab.id
        view.loadUrl(url); changed?.invoke(); if(announce)onOpen?.invoke(tab.id,url,background,sessionId); return tab
    }
    fun utilityState():JSONObject { checkMain();return JSONObject().put("tabs",JSONArray(tabs.values.map { tabJSON(it).put("url",it.view.url?.takeUnless{url->url=="about:blank"}?:"") })) }
    fun utilityCommand(command:JSONObject) {
        checkMain()
        val id=command.optString("id")
        when(command.optString("type")) {
            "open" -> { require(id.length in 1..128);if(!tabs.containsKey(id))newTab(command.optString("url").ifEmpty{"about:blank"},true,id,false);select(id) }
            "select" -> if(tabs.containsKey(id))select(id)
            "close" -> closeTab(id)
            "navigate" -> navigate(tabs[id]?:error("Tab unavailable"),command.getString("url"))
            "back" -> tabs[id]?.view?.goBack()
            "forward" -> tabs[id]?.view?.goForward()
            "reload" -> tabs[id]?.view?.reload()
            "status" -> Unit
            else -> error("Unknown browser command")
        }
        changed?.invoke()
    }
    private fun checkMain() { check(Looper.myLooper() == Looper.getMainLooper()) }
    private fun tabJSON(tab: Tab) = JSONObject().put("id", tab.id).put("title", tab.view.title ?: "").put("url", tab.view.url ?: "about:blank").put("selected", selected == tab.id).put("canGoBack",tab.view.canGoBack()).put("canGoForward",tab.view.canGoForward())
    private fun <T> ui(deadline: Long, cancelled: AtomicBoolean, action: () -> T): T {
        val latch = CountDownLatch(1); var value: T? = null; var failure: Throwable? = null
        main.post { try { check(!cancelled.get() && System.currentTimeMillis() < deadline) { "Browser request expired" }; value = action() } catch (e: Throwable) { failure = e } finally { latch.countDown() } }
        check(latch.await((deadline - System.currentTimeMillis()).coerceAtLeast(1), TimeUnit.MILLISECONDS)) { "Browser result unconfirmed" }
        failure?.let { throw it }; @Suppress("UNCHECKED_CAST") return value as T
    }
    private fun js(tab: Tab, script: String, deadline: Long, cancelled: AtomicBoolean): Any {
        val latch = CountDownLatch(1); var result: String? = null
        ui(deadline, cancelled) { tab.view.evaluateJavascript(script) { result = it; latch.countDown() } }
        check(latch.await((deadline - System.currentTimeMillis()).coerceAtLeast(1), TimeUnit.MILLISECONDS)) { "Browser result unconfirmed" }
        val text = result ?: "null"; check(text.length <= 800 * 1024) { "Browser result too large" }; return JSONTokener(text).nextValue()
    }
    private fun execute(command: JSONObject, deadline: Long, cancelled: AtomicBoolean): Any {
        val action = command.optString("action")
        val sessionId = command.optString("sessionId")
        if (action == "tabs") return ui(deadline, cancelled) { JSONObject().put("tabs", JSONArray(tabs.values.filter { sessionId.isEmpty() || it.id.startsWith("$sessionId:") }.map { tabJSON(it) })) }
        if (action == "new_tab") return ui(deadline, cancelled) { tabJSON(newTab(command.optString("url", "about:blank"), command.optBoolean("background") || sessionId.isNotEmpty(), id=(if(sessionId.isEmpty()) "" else "$sessionId:")+UUID.randomUUID().toString(), announce=false, sessionId=sessionId).also { onOpen?.invoke(it.id,command.optString("url"),command.optBoolean("background"),sessionId) }) }
        val tab = ui(deadline, cancelled) { val id = command.optString("id"); require(id.isNotEmpty()) { "Choose a tab id" }; require(sessionId.isEmpty() || id.startsWith("$sessionId:")) { "Tab unavailable" }; tabs[id] ?: error("Tab unavailable") }
        when (action) {
            "select_tab" -> return ui(deadline, cancelled) { if(sessionId.isEmpty())select(tab.id); onOpen?.invoke(tab.id,tab.view.url?:"",false,sessionId); tabJSON(tab) }
            "navigate" -> return ui(deadline, cancelled) { navigate(tab, command.getString("url")); tabJSON(tab) }
            "back" -> return ui(deadline, cancelled) { tab.view.goBack(); tabJSON(tab) }
            "forward" -> return ui(deadline, cancelled) { tab.view.goForward(); tabJSON(tab) }
            "reload" -> return ui(deadline, cancelled) { tab.view.reload(); tabJSON(tab) }
            "screenshot" -> return ui(deadline, cancelled) {
                require(tab.id == selected && embeddedVisible && tab.view.isShown && tab.view.width > 0 && tab.view.height > 0) { "Open this browser tab" }
                val bitmap = Bitmap.createBitmap(tab.view.width, tab.view.height, Bitmap.Config.ARGB_8888)
                val output = ByteArrayOutputStream()
                try { tab.view.draw(Canvas(bitmap)); bitmap.compress(Bitmap.CompressFormat.JPEG, 65, output) } finally { bitmap.recycle() }
                check(output.size() <= 512 * 1024) { "Screenshot too large" }
                JSONObject().put("mimeType", "image/jpeg").put("data", android.util.Base64.encodeToString(output.toByteArray(), android.util.Base64.NO_WRAP))
            }
            "evaluate" -> {
                val source = command.getString("script"); require(source.length <= 60000)
                val token = UUID.randomUUID().toString(); val key = JSONObject.quote(token)
                val start = """(() => { const key=$key; const state=window.__chisoEvaluations ||= Object.create(null); state[key]={pending:true}; Promise.resolve().then(async()=>{const source=${JSONObject.quote(source)};let fn;try{fn=new Function('return ('+source+'\n)')}catch(e){if(!(e instanceof SyntaxError))throw e;fn=new Function('return (async()=>{'+source+'\n})()')}const value=await fn();const text=JSON.stringify(value===undefined?null:value);if(text.length>65536)throw Error('Result too large');return JSON.parse(text)}).then(value=>state[key]={value},()=>state[key]={error:'Evaluation failed'}); return true })()"""
                js(tab, start, deadline, cancelled)
                while (System.currentTimeMillis() < deadline && !cancelled.get()) {
                    val result = js(tab, "window.__chisoEvaluations?.[$key] || {error:'Page changed'}", deadline, cancelled) as? JSONObject ?: error("Evaluation unavailable")
                    if (!result.optBoolean("pending")) { js(tab, "delete window.__chisoEvaluations?.[$key]", deadline, cancelled); return result }
                    Thread.sleep(40)
                }
                error("Browser result unconfirmed")
            }
            "inspect", "click", "type", "key", "scroll" -> {
                val script = """(() => { const command=$command; const state=window.__chisoRefs ||= {refs:new Map()}; if(command.ref){const saved=state.refs.get(command.ref);if(!saved||!saved.element.isConnected||document.querySelector(saved.selector)!==saved.element||saved.signature!==(saved.element.tagName+'|'+(saved.element.getAttribute('aria-label')||saved.element.textContent||'').slice(0,160)))return {error:'Element changed; inspect again'};command.selector=saved.selector} const envelope=JSON.parse(($automation)(command,true));if(envelope.error)return envelope;const result=envelope.result;if(command.action==='inspect'&&result.nodes){state.refs.clear();result.nodes.forEach((node,index)=>{if(node.selector){const element=document.querySelector(node.selector);node.ref='e'+(index+1);state.refs.set(node.ref,{element,selector:node.selector,signature:element.tagName+'|'+(element.getAttribute('aria-label')||element.textContent||'').slice(0,160)})}})}return result })()"""
                return js(tab, script, deadline, cancelled)
            }
            else -> error("Unknown browser action")
        }
    }
    private fun serve(socket: LocalSocket) {
        val cancelled = AtomicBoolean(false)
        try {
            socket.soTimeout = 20000
            val input = socket.inputStream.buffered()
            fun line(): String { val bytes=ByteArrayOutputStream(); while (bytes.size()<8192) { val b=input.read(); check(b>=0); if(b==10)return bytes.toString("US-ASCII").trimEnd('\r'); bytes.write(b) }; error("Request too large") }
            val first=line().split(' '); require(first.size==3)
            val headers=mutableMapOf<String,String>(); var headerBytes=0
            while(true){val h=line();if(h.isEmpty())break;headerBytes+=h.length;require(headerBytes<16384);val pair=h.split(':',limit=2);require(pair.size==2);headers[pair[0].lowercase()]=pair[1].trim()}
            val length=headers["content-length"]?.toInt()?:0;require(length in 0..65536)
            val bytes=ByteArray(length);var offset=0;while(offset<length){val n=input.read(bytes,offset,length-offset);check(n>0);offset+=n}
            val command=if(first[0]=="GET"&&first[1]=="/tabs")JSONObject().put("action","tabs") else {require(first[0]=="POST"&&first[1]=="/action");JSONObject(String(bytes,Charsets.UTF_8))}
            val requested=headers["x-chiso-browser-deadline"]?.let { Instant.parse(it).toEpochMilli() }?:Long.MAX_VALUE
            val deadline=minOf(requested,System.currentTimeMillis()+15000)
            Thread({runCatching { input.read() };cancelled.set(true)},"browser-request-cancel").start()
            var acquired=false
            val result=try { acquired=serial.tryAcquire((deadline-System.currentTimeMillis()).coerceAtLeast(1),TimeUnit.MILLISECONDS);check(acquired){"Browser busy"};execute(command,deadline,cancelled) } catch(e:Exception){JSONObject().put("error",when(e.message){"Tab unavailable","Choose a tab id","Open this browser tab","Screenshot too large","Browser result too large","Close a browser tab","Use an HTTP or HTTPS URL","Unknown browser action","Browser result unconfirmed","Browser request expired","Browser busy"->e.message;else->"Browser action unavailable"})} finally{if(acquired)serial.release()}
            val body=result.toString().toByteArray(Charsets.UTF_8)
            val status=if(result is JSONObject&&result.has("error"))"409 Conflict" else "200 OK"
            socket.outputStream.write("HTTP/1.1 $status\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray());socket.outputStream.write(body);socket.outputStream.flush()
        } catch(_:Exception) {} finally { cancelled.set(true);connections.remove(socket);runCatching { socket.close() } }
    }
    override fun close() {
        stopped.set(true);runCatching { server.close() };synchronized(connections){connections.toList()}.forEach { runCatching { it.close() } };workers.shutdownNow()
        main.post { tabs.values.forEach { (it.view.parent as? ViewGroup)?.removeView(it.view);it.view.destroy() };tabs.clear();changed?.invoke() }
        synchronized(Companion){if(current===this)current=null}
    }
}
