package io.ampbox.muxterm.local

import android.content.Context
import java.io.File
import java.io.InterruptedIOException
import java.security.MessageDigest
import java.util.zip.GZIPInputStream
import org.json.JSONObject

/** Both backends mount the same verified, read-only application disk. */
class LocalRuntimeApplication(private val context: Context, private val work: File) {
    data class Prepared(val application: File, val boot: File, val avfKernel: File)

    fun prepare(stopped: () -> Boolean, progress: (Long, Long) -> Unit): Prepared {
        val m = context.assets.open("uml/manifest.json").bufferedReader().use { JSONObject(it.readText()) }
        check(m.getInt("format") == 3) { "Unsupported application image" }
        val boot = copyAsset("boot.imgz", "boot", m.getString("boot_sha256"), m.getLong("boot_bytes"), stopped)
        val kernel = copyAsset("avf-kernel", "avf-kernel", m.getString("avf_kernel_sha256"), m.getLong("avf_kernel_bytes"), stopped)
        val hash = m.getString("application_sha256")
        val application = File(work, "application-${hash.take(20)}.ext4")
        if (!application.isFile || application.length() != m.getLong("application_unpacked_bytes")) {
            val partial = File(application.path + ".partial")
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                context.assets.open("uml/application.imgz").use { raw ->
                    java.security.DigestInputStream(raw, digest).use { checked ->
                        GZIPInputStream(checked, 1024 * 1024).use { input ->
                            partial.outputStream().buffered(1024 * 1024).use { output ->
                                val bytes = ByteArray(1024 * 1024)
                                var size = 0L
                                while (true) {
                                    if (stopped()) throw InterruptedIOException("Stopped")
                                    val n = input.read(bytes)
                                    if (n < 0) break
                                    size += n
                                    progress(size, m.getLong("application_unpacked_bytes"))
                                    check(size <= m.getLong("application_unpacked_bytes")) { "Application exceeds expected size" }
                                    output.write(bytes, 0, n)
                                }
                                check(size == m.getLong("application_unpacked_bytes")) { "Incomplete application image" }
                            }
                        }
                    }
                }
                check(hex(digest.digest()) == hash) { "Application checksum mismatch" }
                check(partial.renameTo(application)) { "Cannot publish application image" }
            } finally { partial.delete() }
        }
        return Prepared(application, boot, kernel)
    }

    /** Only prune immutable runtime images after the current guest passed its health check. */
    fun prune(prepared: Prepared) {
        val active = setOf(prepared.application.name, prepared.boot.name, prepared.avfKernel.name)
        val runtimeImage = Regex("(?:application-[0-9a-f]{20}\\.ext4|(?:boot|avf-kernel)-[0-9a-f]{20}\\.img)")
        work.listFiles()?.filter { it.isFile && it.name !in active && runtimeImage.matches(it.name) }
            ?.forEach { check(it.delete()) { "Could not remove obsolete runtime image" } }
    }

    private fun copyAsset(name: String, prefix: String, hash: String, expectedSize: Long, stopped: () -> Boolean): File {
        val destination = File(work, "$prefix-${hash.take(20)}.img")
        if (destination.isFile && destination.length() == expectedSize) return destination
        val partial = File(destination.path + ".partial")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            var size = 0L
            context.assets.open("uml/$name").use { input ->
                partial.outputStream().buffered().use { output ->
                    val bytes = ByteArray(65536)
                    while (true) {
                        if (stopped()) throw InterruptedIOException("Stopped")
                        val n = input.read(bytes)
                        if (n < 0) break
                        size += n
                        check(size <= expectedSize) { "Asset exceeds expected size" }
                        digest.update(bytes, 0, n)
                        output.write(bytes, 0, n)
                    }
                }
            }
            check(size == expectedSize && hex(digest.digest()) == hash) { "Asset checksum mismatch" }
            check(partial.renameTo(destination)) { "Cannot publish application asset" }
            return destination
        } finally { partial.delete() }
    }

    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
}
