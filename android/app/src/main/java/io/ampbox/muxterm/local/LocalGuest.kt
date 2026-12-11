package io.ampbox.muxterm.local

import android.net.LocalSocket
import android.net.LocalSocketAddress
import java.io.Closeable
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit

class GuestConnection(val input: InputStream, val output: OutputStream,
    private val shutdown: () -> Unit, private val cleanup: () -> Unit) : Closeable {
    fun shutdownOutput() = shutdown()
    override fun close() = cleanup()
}

interface LocalGuest : Closeable {
    val name: String
    val alive: Boolean
    fun start()
    fun connect(): GuestConnection
    /** Returns only after this guest has released the shared writable disk. */
    override fun close()
}

class UmlGuest(private val lib: File, private val work: File, private val disk: File,
    private val app: LocalRuntimeApplication.Prepared, private val log: File) : LocalGuest {
    override val name = "UML"
    @Volatile private var process: Process? = null
    @Volatile private var console: LocalSocket? = null
    private val web = File(work, "web.sock")
    override val alive get() = process?.isAlive == true

    override fun start() {
        listOf("serial.sock", "terminal.sock", "ctrl.sock", "host.sock", "qmp.sock", "web.sock")
            .forEach { File(work, it).delete() }
        val tmp = File(work, "tmp").apply { mkdirs() }
        val builder = ProcessBuilder(File(lib, "libchiso-uml-supervisor.so").path,
            File(lib, "libchiso-uml-router.so").path, work.path, "--", File(lib, "libchiso-uml.so").path,
            "mem=1536M", "ncpus=2", "seccomp=on", "ubd0=${disk.path}", "ubd1r=${app.application.path}",
            "initrd=${app.boot.path}", "rdinit=/init", "chiso.backend=uml", "panic=-1", "con=null")
            .directory(work).redirectErrorStream(true)
        builder.environment().putAll(mapOf("HOME" to work.path, "TMPDIR" to tmp.path,
            "LD_LIBRARY_PATH" to lib.path, "PODROID_UML_STUB" to File(lib, "libchiso-uml-stub.so").path,
            "PODROID_UML_QEMU_ARGS" to "ipv6=off,hostfwd=unix:${web.path}-:8313"))
        val child = builder.start()
        process = child
        Thread({ drainGuest(child.inputStream, log) }, "chiso-uml-output").start()
        Thread({
            try {
                val path = File(work, "serial.sock")
                val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
                while (!path.exists() && child.isAlive && System.nanoTime() < until) Thread.sleep(100)
                LocalSocket().use { socket ->
                    console = socket
                    socket.connect(LocalSocketAddress(path.path, LocalSocketAddress.Namespace.FILESYSTEM))
                    drainGuest(socket.inputStream, log)
                }
            } catch (_: Exception) { } finally { console = null }
        }, "chiso-uml-console").start()
    }

    override fun connect(): GuestConnection {
        val socket = LocalSocket()
        try { socket.connect(LocalSocketAddress(web.path, LocalSocketAddress.Namespace.FILESYSTEM)) }
        catch (e: Exception) { socket.close(); throw e }
        return GuestConnection(socket.inputStream, socket.outputStream,
            { runCatching { socket.shutdownOutput() }; Unit }, { socket.close() })
    }

    @Synchronized override fun close() {
        val child = process ?: return
        if (child.isAlive) {
            child.destroy()
            if (!child.waitFor(65, TimeUnit.SECONDS)) child.destroyForcibly().waitFor()
        }
        runCatching { console?.close() }
        check(!child.isAlive) { "UML has not released the Linux disk" }
    }
}

fun drainGuest(input: InputStream, log: File) {
    runCatching {
        input.use { source ->
            val bytes = ByteArray(8192)
            while (true) {
                val n = source.read(bytes)
                if (n < 0) break
                synchronized(log) { log.appendBytes(bytes.copyOf(n)) }
            }
        }
    }
}
