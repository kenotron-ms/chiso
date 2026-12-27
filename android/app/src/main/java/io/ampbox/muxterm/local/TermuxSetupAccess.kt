package io.ampbox.muxterm.local

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract

/** Configure only the connection property after the user grants folder access. */
object TermuxSetupAccess {
    private const val AUTHORITY = "com.termux.documents"
    private const val HOME = "/data/data/com.termux/files/home"

    fun chooseFolder(): Intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        .putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildRootUri(AUTHORITY, HOME))
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)

    fun configure(context: Context, tree: Uri) {
        require(tree.scheme == "content" && tree.authority == AUTHORITY)
        require(DocumentsContract.getTreeDocumentId(tree) == HOME)
        val resolver = context.contentResolver
        fun child(parent: Uri, name: String): Uri? {
            val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parent))
            resolver.query(children, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { rows ->
                while (rows.moveToNext()) if (rows.getString(1) == name) {
                    return DocumentsContract.buildDocumentUriUsingTree(tree, rows.getString(0))
                }
            }
            return null
        }
        val home = DocumentsContract.buildDocumentUriUsingTree(tree, HOME)
        val directory = child(home, ".termux") ?: checkNotNull(DocumentsContract.createDocument(resolver, home, DocumentsContract.Document.MIME_TYPE_DIR, ".termux"))
        val file = child(directory, "termux.properties") ?: checkNotNull(DocumentsContract.createDocument(resolver, directory, "text/plain", "termux.properties"))
        fun read(): ByteArray = checkNotNull(resolver.openInputStream(file)).use { stream ->
            val bytes = ByteArray(256 * 1024 + 1)
            var count = 0
            while (count < bytes.size) {
                val size = stream.read(bytes, count, bytes.size - count)
                if (size < 0) break
                count += size
            }
            require(count < bytes.size) { "Termux settings are too large" }
            bytes.copyOf(count)
        }
        val original = read()
        val content = original.toString(Charsets.UTF_8)
        val updated = content.replace(Regex("(?m)^[ \\t]*allow-external-apps[ \\t]*[=:].*$"), "allow-external-apps=true")
            .let { if (Regex("(?m)^allow-external-apps=true$").containsMatchIn(it)) it else it.trimEnd() + "\nallow-external-apps=true\n" }
            .toByteArray(Charsets.UTF_8)
        try {
            checkNotNull(resolver.openOutputStream(file, "wt")).use { it.write(updated) }
            check(read().contentEquals(updated)) { "Termux settings were not saved" }
        } catch (error: Exception) {
            runCatching { resolver.openOutputStream(file, "wt")?.use { it.write(original) } }
            throw error
        }
        // This grant is used only during setup; never retain access to the workspace.
    }
}
