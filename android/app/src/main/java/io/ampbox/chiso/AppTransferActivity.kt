package io.ampbox.chiso

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.widget.*
import java.io.*
import java.nio.file.Files
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import java.util.zip.*
import org.json.JSONObject
import org.json.JSONArray
import org.json.JSONTokener
import io.ampbox.chiso.local.LocalRuntimeService
import io.ampbox.chiso.local.NativeRuntimeService

/** Explicit, password-encrypted transfer between the two installed identities.
 * Native provider passwords are included. Android Keystore and browser sign-ins
 * are never copied. Import authenticates the entire file before extracting it.
 */
class AppTransferActivity : Activity() {
    companion object {
        private val roots=linkedMapOf("files" to "files","shared_prefs" to "shared_prefs","databases" to "databases",
            "web-local" to "app_webview/Default/Local Storage","web-indexed" to "app_webview/Default/IndexedDB",
            "pending-web" to "no_backup/pending-browser-import")
        private fun durableMarker(file: File){file.outputStream().use{it.fd.sync()}}
        fun restoreBrowser(context: android.content.Context){
            val pending=File(context.noBackupFilesDir,"pending-browser-import")
            if(!pending.exists())return
            val backup=File(context.noBackupFilesDir,"before-import-browser").apply{mkdirs()}
            val index=File(pending,"stores.json")
            val stores=if(index.isFile)JSONArray(index.readText())else JSONArray(listOf("web-local","web-indexed").filter{File(pending,it).exists()})
            check(stores.length()<=2)
            for(i in 0 until stores.length()){
                val name=stores.getString(i)
                check(name=="web-local"||name=="web-indexed")
                val source=File(pending,name)
                val target=File(context.applicationInfo.dataDir,roots.getValue(name))
                val prior=File(backup,name)
                val empty=File(backup,"empty-"+name)
                target.parentFile!!.mkdirs()
                if(source.exists()){
                    if(target.exists()){check(!prior.exists());check(target.renameTo(prior))}
                    else if(!prior.exists())durableMarker(empty)
                    check(source.renameTo(target))
                }else check(target.exists()&&(prior.exists()||empty.exists()))
            }
            durableMarker(File(backup,"committed"))
            check(removeTree(pending))
            check(removeTree(backup))
        }
        private fun removeTree(root: File): Boolean = runCatching {
            if (!root.exists() && !Files.isSymbolicLink(root.toPath())) return@runCatching true
            Files.walkFileTree(root.toPath(), object: java.nio.file.SimpleFileVisitor<java.nio.file.Path>() {
                override fun visitFile(path: java.nio.file.Path, attrs: java.nio.file.attribute.BasicFileAttributes): java.nio.file.FileVisitResult {
                    Files.delete(path); return java.nio.file.FileVisitResult.CONTINUE
                }
                override fun postVisitDirectory(path: java.nio.file.Path, error: IOException?): java.nio.file.FileVisitResult {
                    if (error != null) throw error
                    Files.delete(path); return java.nio.file.FileVisitResult.CONTINUE
                }
            })
            true
        }.getOrDefault(false)

        fun recover(context: android.content.Context) {
            val root=context.noBackupFilesDir
            root.listFiles()?.filter { it.isDirectory && it.name.startsWith("before-import-") }?.forEach { backup ->
                val browser=backup.name=="before-import-browser"
                if(browser&&!File(backup,"committed").exists())return@forEach
                if(browser)check(removeTree(File(root,"pending-browser-import")))
                if (!File(backup,"committed").exists()) {
                    for((name,relative) in roots){
                        val prior=File(backup,name)
                        val target=File(context.applicationInfo.dataDir,relative)
                        if(prior.exists()){
                            check(removeTree(target))
                            check(prior.renameTo(target))
                        }else if(File(backup,"empty-"+name).exists())check(removeTree(target))
                    }
                }
                removeTree(backup)
            }
        }
    }
    private lateinit var status: TextView
    private lateinit var password: EditText
    private lateinit var actions: LinearLayout
    private var skippedLinks=0
    private var busy = false
    private var pendingPassword: CharArray? = null
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(28, 48, 28, 24)
        }
        root.addView(TextView(this).apply { text = "Transfer Chiso data"; textSize = 24f })
        root.addView(TextView(this).apply {
            text = "Old app → Save · Chiso → Open\nLocal data and API keys\nBrowser accounts need a new sign-in"
            setPadding(0, 20, 0, 20)
        })
        password = EditText(this).apply {
            hint = "Transfer password (12+ characters)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSaveEnabled = false
        }
        root.addView(password)
        actions = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        fun action(text: String, task: () -> Unit) {
            actions.addView(Button(this).apply { this.text = text; setOnClickListener { task() } })
        }
        action("Save transfer file") { choose(false) }
        if(!BuildConfig.LEGACY_TRANSFER)action("Open transfer file") { choose(true) }
        root.addView(actions)
        status = TextView(this).apply { setPadding(0, 18, 0, 0) }
        root.addView(status)
        setContentView(root)
        if(TransferApplication.imported)showRestart()
    }
    private fun showRestart(){
        actions.removeAllViews()
        actions.addView(Button(this).apply {text="Close Chiso";setOnClickListener{finishAffinity();android.os.Process.killProcess(android.os.Process.myPid())}})
        if(status.text.isEmpty())status.text="Imported · Reopen Chiso"
    }
    private fun choose(import: Boolean) {
        if (busy) return
        val secret = password.text.toString().toCharArray()
        if (secret.size < 12) { status.text = "Use at least 12 characters"; secret.fill('\u0000'); return }
        val launch = {
            pendingPassword?.fill('\u0000')
            pendingPassword = secret
            val intent = Intent(if (import) Intent.ACTION_OPEN_DOCUMENT else Intent.ACTION_CREATE_DOCUMENT).apply {
                type = if(import) "*/*" else "application/octet-stream"
                addCategory(Intent.CATEGORY_OPENABLE)
                if (!import) putExtra(Intent.EXTRA_TITLE, "Chiso-transfer.chiso")
            }
            try { startActivityForResult(intent, if (import) 71 else 72) }
            catch (_: Exception) { pendingPassword?.fill('\u0000'); pendingPassword = null; status.text = "Choose a document provider" }
        }
        if (import) AlertDialog.Builder(this)
            .setTitle("Replace this app’s local data?")
            .setMessage("Replaces this app’s local chats, files and settings")
            .setPositiveButton("Import") { _, _ -> launch() }
            .setNegativeButton("Cancel") { _, _ -> secret.fill('\u0000') }.show()
        else launch()
    }
    @Deprecated("Platform document picker result")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request, result, data)
        val secret = pendingPassword ?: return
        pendingPassword = null
        val uri = data?.data
        if (result != RESULT_OK || uri == null) { secret.fill('\u0000'); return }
        busy = true
        password.setText("")
        actions.isEnabled = false
        status.text = "Stopping local runtime…"
        // Stop the app's own writers before making a coherent snapshot.
        stopService(Intent(this, NativeRuntimeService::class.java))
        LocalRuntimeService.stop(this)
        val closed=(application as TransferApplication).closeOthers(this)
        Thread {
            var success = false
            try {
                check(closed.await(10,java.util.concurrent.TimeUnit.SECONDS))
                for (i in 0 until 150) {
                    if (NativeRuntimeService.transferReady && !LocalRuntimeService.running) break
                    Thread.sleep(100)
                }
                if (!NativeRuntimeService.transferReady || LocalRuntimeService.running) error("Runtime still running")
                runOnUiThread {status.text=if(request==71) "Importing local data…" else "Saving local data…"}
                if (request == 71) readTransfer(uri, secret) else writeTransfer(uri, secret)
                success = true
            } catch (_: Exception) {
                runOnUiThread { status.text = "Check the password and available space" }
            } finally {
                secret.fill('\u0000')
                runOnUiThread {
                    busy = false
                    actions.isEnabled = true
                    if (success) {
                        status.text = if (request == 71) "Imported · "+(if(skippedLinks>0) "$skippedLinks external "+(if(skippedLinks==1) "link" else "links")+" to recreate · " else "")+"Reopen Chiso" else "Saved · Keep the file and password private"
                        if(request==71)showRestart()
                    }
                }
            }
        }.start()
    }
    private fun cipher(mode: Int, secret: CharArray, salt: ByteArray, iv: ByteArray): Cipher {
        val spec = PBEKeySpec(secret, salt, 600000, 256)
        val bytes = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        spec.clearPassword()
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(bytes, "AES"), GCMParameterSpec(128, iv))
            bytes.fill(0)
        }
    }
    private fun writeTransfer(uri: Uri, secret: CharArray) {
        val zip = File.createTempFile("transfer-", ".zip", cacheDir)
        try {
            ZipOutputStream(BufferedOutputStream(FileOutputStream(zip))).use { out ->
                fun entry(name: String, mode: Int = 384, write: () -> Unit) {
                    val item=ZipEntry(name)
                    item.extra=byteArrayOf(0x48,0x43,2,0,(mode and 255).toByte(),((mode shr 8) and 255).toByte())
                    out.putNextEntry(item);write();out.closeEntry()
                }
                entry("manifest.json") { out.write(JSONObject().put("version", 1).put("package", packageName).put("filesPath", filesDir.absolutePath).put("filesCanonicalPath",filesDir.canonicalPath).put("native", BuildConfig.NATIVE_RUNTIME).toString().toByteArray()) }
                val browserScopes=JSONArray()
                val browserPaths=JSONArray()
                if(BuildConfig.NATIVE_RUNTIME){
                    val base=File(filesDir,"native/data")
                    val store=if(Files.isDirectory(File(base,"chiso").toPath(),java.nio.file.LinkOption.NOFOLLOW_LINKS)) File(base,"chiso/sdk-chat") else File(base,"muxterm/sdk-chat")
                    val identity=android.system.Os.uname().nodename+"\u0000"+android.os.Process.myUid()+"\u0000"+store.path
                    val digest=java.security.MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it.toInt() and 255)}
                    browserScopes.put(digest)
                    val previous=File(store,".browser-scope-import")
                    if(previous.isFile&&previous.length()<32768)runCatching {
                        val record=JSONTokener(previous.readText()).nextValue()
                        val array=if(record is JSONObject)record.optJSONArray("scopes")?:JSONArray()else record as JSONArray
                        val known=mutableSetOf(digest)
                        for(i in 0 until array.length()){
                            val item=array.getString(i)
                            if(known.size<64&&item.matches(Regex("[a-f0-9]{64}"))&&known.add(item))browserScopes.put(item)
                        }
                        if(record is JSONObject){
                            val paths=record.optJSONArray("paths")?:JSONArray()
                            for(i in 0 until minOf(paths.length(),32))browserPaths.put(paths.getString(i))
                        }
                    }
                }
                entry("browser-scopes.json"){out.write(browserScopes.toString().toByteArray())}
                entry("browser-paths.json"){out.write(browserPaths.toString().toByteArray())}
                for ((prefix, relative) in roots.filterKeys{it!="pending-web"}) {
                    val root=File(applicationInfo.dataDir,relative)
                    if (!root.exists()) continue
                    val queue=java.util.ArrayDeque<File>().apply {add(root)}
                    while(!queue.isEmpty()) {
                        val file=queue.removeFirst()
                        if(file.isDirectory&&!Files.isSymbolicLink(file.toPath())) file.listFiles()?.forEach {queue.add(it)}
                        val path = prefix + "/" + file.relativeTo(root).invariantSeparatorsPath
                        // Never follow an external symlink into unrelated phone data.
                        if (Files.isSymbolicLink(file.toPath())) {
                            val target = Files.readSymbolicLink(file.toPath()).toString()
                            entry("links/$path") { out.write(target.toByteArray()) }
                        } else if (file.isFile) entry(path,android.system.Os.stat(file.path).st_mode and 511) { file.inputStream().use { it.copyTo(out) } }
                    }
                }
            }
            val random = SecureRandom()
            val salt = ByteArray(16).also(random::nextBytes)
            val iv = ByteArray(12).also(random::nextBytes)
            val cipher = cipher(Cipher.ENCRYPT_MODE, secret, salt, iv)
            contentResolver.openOutputStream(uri, "wt")!!.use { out ->
                out.write("CHISOTR1".toByteArray()); out.write(salt); out.write(iv)
                zip.inputStream().use { input -> crypt(input, out, cipher) }
            }
        } finally { zip.delete() }
    }
    private fun crypt(input: InputStream, out: OutputStream, cipher: Cipher) {
        val buffer = ByteArray(65536)
        var total = 0L
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            total += n
            if (total > 64L * 1024 * 1024 * 1024) error("Transfer too large")
            cipher.update(buffer, 0, n)?.let(out::write)
        }
        // Authentication failure throws here, before import can touch live data.
        out.write(cipher.doFinal())
    }
    private fun readTransfer(uri: Uri, secret: CharArray) {
        val zip = File.createTempFile("transfer-", ".zip", cacheDir)
        val stage = File(noBackupFilesDir, "import-" + java.util.UUID.randomUUID()).apply { mkdirs() }
        val backup = File(noBackupFilesDir, "before-import-" + java.util.UUID.randomUUID()).apply { mkdirs() }
        val moved = mutableListOf<String>()
        try {
            DataInputStream(contentResolver.openInputStream(uri)!!).use { input ->
                val magic = ByteArray(8).also(input::readFully)
                check(String(magic) == "CHISOTR1")
                val salt = ByteArray(16).also(input::readFully)
                val iv = ByteArray(12).also(input::readFully)
                zip.outputStream().use { crypt(input, it, cipher(Cipher.DECRYPT_MODE, secret, salt, iv)) }
            }
            val links = mutableMapOf<String, String>()
            var manifest: JSONObject? = null
            var browserScopes=JSONArray()
            var browserPaths=JSONArray()
            val names = mutableSetOf<String>()
            var bytes = 0L
            ZipInputStream(zip.inputStream().buffered()).use { input ->
                while (true) {
                    val item = input.nextEntry ?: break
                    check(names.add(item.name) && names.size <= 1000000)
                    val name = item.name
                    check(!name.startsWith("/") && name.split('/').none { it == ".." || it == "." })
                    check(name=="manifest.json"||(name=="browser-scopes.json"||name=="browser-paths.json")||listOf("files/","shared_prefs/","databases/","web-local/","web-indexed/","links/").any(name::startsWith))
                    val target = File(stage, name).canonicalFile
                    check(target.path.startsWith(stage.canonicalPath + "/"))
                    if (name == "manifest.json" ||(name=="browser-scopes.json"||name=="browser-paths.json")|| name.startsWith("links/")) {
                        val data = ByteArrayOutputStream()
                        val buf = ByteArray(4096)
                        while (true) { val n = input.read(buf); if (n < 0) break; check(data.size() + n < 65536); data.write(buf, 0, n) }
                        if (name == "manifest.json") manifest = JSONObject(data.toString("UTF-8"))
                        else if(name=="browser-scopes.json")browserScopes=JSONArray(data.toString("UTF-8"))
                        else if(name=="browser-paths.json")browserPaths=JSONArray(data.toString("UTF-8"))
                        else links[name.removePrefix("links/")] = data.toString("UTF-8")
                    } else {
                        target.parentFile!!.mkdirs()
                        target.outputStream().use { out ->
                            val buf = ByteArray(65536)
                            while (true) { val n = input.read(buf); if (n < 0) break; bytes += n; check(bytes <= 64L * 1024 * 1024 * 1024); out.write(buf, 0, n) }
                        }
                    }
                    if (target.isFile) {
                        val extra=item.extra
                        val mode=if(extra!=null&&extra.size==6&&extra[0].toInt()==0x48&&extra[1].toInt()==0x43) ((extra[4].toInt() and 255) or ((extra[5].toInt() and 255) shl 8)) and 511 else 384
                        android.system.Os.chmod(target.path,mode)
                    }
                    input.closeEntry()
                }
            }
            val info = manifest ?: error("Missing manifest")
            check(info.getInt("version") == 1 && info.getBoolean("native") == BuildConfig.NATIVE_RUNTIME)
            check(info.getString("package") in listOf("io.ampbox.chiso","io.ampbox.chiso.native","io.ampbox.muxterm","io.ampbox.muxterm.native",
                "io.ampbox.chiso.native.dev","io.ampbox.muxterm.native.dev","io.ampbox.chiso.dev","io.ampbox.muxterm.dev"))
            val oldPath = info.getString("filesPath")
            skippedLinks=0
            val sourcePackage=info.getString("package")
            check((oldPath.startsWith("/data/")||oldPath.startsWith("/mnt/expand/"))&&oldPath.endsWith("/$sourcePackage/files"))
            val sourcePaths=mutableSetOf(oldPath)
            val canonical=info.optString("filesCanonicalPath","")
            if(canonical.isNotEmpty()){
                check((canonical.startsWith("/data/")||canonical.startsWith("/mnt/expand/"))&&canonical.endsWith("/$sourcePackage/files"))
                sourcePaths.add(canonical)
            }
            if(oldPath.startsWith("/data/user/0/"))sourcePaths.add("/data/data/$sourcePackage/files")
            if(oldPath.startsWith("/data/data/"))sourcePaths.add("/data/user/0/$sourcePackage/files")
            check(browserPaths.length()<=32)
            for(i in 0 until browserPaths.length()){
                val path=browserPaths.getString(i)
                check(path.length<=512&&(path.startsWith("/data/")||path.startsWith("/mnt/expand/"))&&path.endsWith("/files"))
                if(sourcePaths.size<32)sourcePaths.add(path)
            }
            fun oldPrefix(value:String)=sourcePaths.firstOrNull{value==it||value.startsWith(it+"/")}
            fun newPath(value:String):String{
                val prefix=oldPrefix(value)?:return value
                return filesDir.absolutePath+value.removePrefix(prefix)
            }
            // Relocate path fields in runtime snapshots without rewriting chat
            // messages, prompts, knowledge prose or append-only transcripts.
            val pathFields=setOf("path","projectpath","cwd","workspace","workspacepath","sourcefolders","root","workdir","directory","folder","filename","datadir","statedirectory","receivedpath")
            fun relocate(value: Any?, field: String = ""): Any? {
                if(value is JSONObject) {
                    val keys=value.keys().asSequence().toList()
                    for(key in keys)value.put(key,relocate(value.get(key),key))
                }else if(value is JSONArray) {
                    for(i in 0 until value.length())value.put(i,relocate(value.get(i),field))
                }else if(value is String && field.lowercase().replace("_","") in pathFields)return newPath(value)
                return value
            }
            File(stage, "files").walkTopDown().filter { it.isFile && it.length() < 16L * 1024 * 1024 &&
                listOf("native/config/","native/data/","native/crush-config/","native/crush-data/","uml/").any {prefix -> it.relativeTo(File(stage,"files")).invariantSeparatorsPath.startsWith(prefix)}
            }.forEach { file ->
                when(file.extension) {
                    "json" -> runCatching {
                        val value=JSONTokener(file.readText()).nextValue()
                        if(value is JSONObject||value is JSONArray)file.writeText(relocate(value).toString())
                    }
                    "toml","xml" -> {
                        val text=file.readText()
                        var changed=text
                        for(prefix in sourcePaths)changed=changed.replace(prefix,filesDir.absolutePath)
                        if(changed!=text)file.writeText(changed)
                    }
                }
            }
            File(stage,"shared_prefs").listFiles()?.filter {it.extension=="xml"}?.forEach { file ->
                val text=file.readText()
                var changed=text
                for(prefix in sourcePaths)changed=changed.replace(prefix,filesDir.absolutePath)
                if(changed!=text)file.writeText(changed)
            }
            for ((path, value) in links) {
                check(path.substringBefore('/') in roots.keys&&path.substringBefore('/')!="pending-web"&&path.substringAfter('/',"").isNotEmpty())
                if(path.startsWith("web-local/")||path.startsWith("web-indexed/")){skippedLinks++;continue}
                val link = File(stage, path)
                check(!link.exists())
                val prefix=oldPrefix(value)
                val adjusted=if(prefix!=null) File(stage,"files/"+value.removePrefix(prefix).trimStart('/')).path else value
                val resolved = if (File(adjusted).isAbsolute) File(adjusted) else File(link.parentFile, adjusted)
                if(!resolved.canonicalPath.startsWith(stage.canonicalPath + "/")){skippedLinks++;continue}
                link.parentFile!!.mkdirs()
                // Absolute links must refer to the final installation, not staging.
                val finalTarget = newPath(value)
                Files.createSymbolicLink(link.toPath(), File(finalTarget).toPath())
            }
            File(stage,"shared_prefs").mkdirs()
            File(stage,"shared_prefs/chiso-transfer-choice.xml").writeText(
                "<?xml version=\"1.0\" encoding=\"utf-8\"?><map><boolean name=\"chosen\" value=\"true\" /></map>")
            if(BuildConfig.NATIVE_RUNTIME&&browserScopes.length()>0){
                check(browserScopes.length()<=64)
                for(i in 0 until browserScopes.length())check(browserScopes.getString(i).matches(Regex("[a-f0-9]{64}")))
                val data=File(stage,"files/native/data")
                val store=if(File(data,"chiso").isDirectory)File(data,"chiso/sdk-chat")else File(data,"muxterm/sdk-chat")
                store.mkdirs()
                File(store,".browser-scope-import").writeText(JSONObject()
                    .put("scopes",browserScopes).put("paths",JSONArray(sourcePaths.toList()))
                    .put("target",filesDir.absolutePath).toString())
            }
            // Chromium can retain an open profile after WebView.destroy. Swap
            // its state only on the next cold start, before WebView initializes.
            val pending=File(stage,"pending-web").apply{mkdirs()}
            val stores=JSONArray()
            for(name in listOf("web-local","web-indexed")){
                val source=File(stage,name)
                if(source.exists()){check(source.renameTo(File(pending,name)));stores.put(name)}
            }
            File(pending,"stores.json").outputStream().use{it.write(stores.toString().toByteArray());it.fd.sync()}
            // Commit only after complete GCM authentication and archive validation.
            for (name in listOf("files", "shared_prefs", "databases","pending-web")) {
                val source = File(stage, name)
                if (!source.exists()) continue
                val target = File(applicationInfo.dataDir, roots.getValue(name))
                if (target.exists()) check(target.renameTo(File(backup, name)))
                else File(backup,"empty-"+name).outputStream().use { it.fd.sync() }
                moved.add(name)
                check(source.renameTo(target))
            }
            File(backup,"committed").outputStream().use {it.fd.sync()}
            TransferApplication.imported=true
            removeTree(backup)
        } catch (error: Exception) {
            for (name in moved.reversed()) {
                val target = File(applicationInfo.dataDir, roots.getValue(name))
                removeTree(target)
                val old = File(backup, name)
                if (old.exists()) check(old.renameTo(target))
            }
            throw error
        } finally {
            zip.delete()
            removeTree(stage)
            // A failed rollback keeps its recoverable backup.
            if (backup.listFiles()?.isEmpty() == true) backup.delete()
        }
    }
    override fun onBackPressed() { if (!busy) super.onBackPressed() }
}
