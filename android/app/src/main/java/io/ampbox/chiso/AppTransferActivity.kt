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
                if (!File(backup,"committed").exists()) {
                    for(name in listOf("files","shared_prefs","databases")){
                        val prior=File(backup,name)
                        val target=File(context.applicationInfo.dataDir,name)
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
        action("Open transfer file") { choose(true) }
        root.addView(actions)
        status = TextView(this).apply { setPadding(0, 18, 0, 0) }
        root.addView(status)
        setContentView(root)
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
        Thread {
            var success = false
            try {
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
                        if (request == 71) { actions.removeAllViews(); actions.addView(Button(this).apply { text = "Close Chiso"; setOnClickListener { finishAffinity(); android.os.Process.killProcess(android.os.Process.myPid()) } }) }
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
                entry("manifest.json") { out.write(JSONObject().put("version", 1).put("package", packageName).put("filesPath", filesDir.absolutePath).put("native", BuildConfig.NATIVE_RUNTIME).toString().toByteArray()) }
                val roots = listOf("files" to filesDir, "shared_prefs" to File(applicationInfo.dataDir, "shared_prefs"), "databases" to File(applicationInfo.dataDir, "databases"))
                for ((prefix, root) in roots) {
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
            val names = mutableSetOf<String>()
            var bytes = 0L
            ZipInputStream(zip.inputStream().buffered()).use { input ->
                while (true) {
                    val item = input.nextEntry ?: break
                    check(names.add(item.name) && names.size <= 1000000)
                    val name = item.name
                    check(!name.startsWith("/") && name.split('/').none { it == ".." || it == "." })
                    check(name == "manifest.json" || listOf("files/", "shared_prefs/", "databases/", "links/").any(name::startsWith))
                    val target = File(stage, name).canonicalFile
                    check(target.path.startsWith(stage.canonicalPath + "/"))
                    if (name == "manifest.json" || name.startsWith("links/")) {
                        val data = ByteArrayOutputStream()
                        val buf = ByteArray(4096)
                        while (true) { val n = input.read(buf); if (n < 0) break; check(data.size() + n < 65536); data.write(buf, 0, n) }
                        if (name == "manifest.json") manifest = JSONObject(data.toString("UTF-8"))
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
            check(oldPath.startsWith("/data/") && oldPath.endsWith("/files"))
            // Relocate path fields in runtime snapshots without rewriting chat
            // messages, prompts, knowledge prose or append-only transcripts.
            val pathFields=setOf("path","projectpath","cwd","workspace","workspacepath","sourcefolders","root","workdir","directory","folder","filename","datadir","statedirectory","receivedpath")
            fun relocate(value: Any?, field: String = ""): Any? {
                if(value is JSONObject) {
                    val keys=value.keys().asSequence().toList()
                    for(key in keys)value.put(key,relocate(value.get(key),key))
                }else if(value is JSONArray) {
                    for(i in 0 until value.length())value.put(i,relocate(value.get(i),field))
                }else if(value is String && field.lowercase().replace("_","") in pathFields &&
                    (value==oldPath||value.startsWith(oldPath+"/")))return filesDir.absolutePath+value.removePrefix(oldPath)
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
                        if(text.contains(oldPath))file.writeText(text.replace(oldPath,filesDir.absolutePath))
                    }
                }
            }
            File(stage,"shared_prefs").listFiles()?.filter {it.extension=="xml"}?.forEach { file ->
                val text=file.readText()
                if(text.contains(oldPath))file.writeText(text.replace(oldPath,filesDir.absolutePath))
            }
            for ((path, value) in links) {
                val link = File(stage, path)
                check(!link.exists())
                val adjusted = if (value.startsWith(oldPath + "/")) File(stage, "files/" + value.removePrefix(oldPath + "/")).path else value
                val resolved = if (File(adjusted).isAbsolute) File(adjusted) else File(link.parentFile, adjusted)
                if(!resolved.canonicalPath.startsWith(stage.canonicalPath + "/")){skippedLinks++;continue}
                link.parentFile!!.mkdirs()
                // Absolute links must refer to the final installation, not staging.
                val finalTarget = if (value.startsWith(oldPath + "/")) value.replace(oldPath, filesDir.absolutePath) else value
                Files.createSymbolicLink(link.toPath(), File(finalTarget).toPath())
            }
            File(stage,"shared_prefs").mkdirs()
            File(stage,"shared_prefs/chiso-transfer-choice.xml").writeText(
                "<?xml version=\"1.0\" encoding=\"utf-8\"?><map><boolean name=\"chosen\" value=\"true\" /></map>")
            // Commit only after complete GCM authentication and archive validation.
            for (name in listOf("files", "shared_prefs", "databases")) {
                val source = File(stage, name)
                if (!source.exists()) continue
                val target = File(applicationInfo.dataDir, name)
                if (target.exists()) check(target.renameTo(File(backup, name)))
                else File(backup,"empty-"+name).outputStream().use { it.fd.sync() }
                moved.add(name)
                check(source.renameTo(target))
            }
            File(backup,"committed").outputStream().use {it.fd.sync()}
            removeTree(backup)
        } catch (error: Exception) {
            for (name in moved.reversed()) {
                val target = File(applicationInfo.dataDir, name)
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
