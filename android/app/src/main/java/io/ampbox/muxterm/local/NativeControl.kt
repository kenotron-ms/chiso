package io.ampbox.muxterm.local

import android.content.Context
import android.net.LocalSocket
import android.net.LocalSocketAddress
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File

/** Small owner-only setup requests; browser and terminal streams use their own protocols. */
object NativeControl {
    fun request(context: Context, action: String = "", body: JSONObject = JSONObject()): JSONObject {
        require(action.isEmpty() || action in setOf("connect", "observe", "launch", "failed", "forget"))
        val payload = if (action !in setOf("connect", "failed")) byteArrayOf() else body.toString().toByteArray(Charsets.UTF_8)
        LocalSocket().use { socket ->
            socket.connect(LocalSocketAddress(File(context.filesDir, "native/run/http.sock").path, LocalSocketAddress.Namespace.FILESYSTEM))
            socket.soTimeout = 10000
            val method = if (action.isEmpty()) "GET" else "POST"
            val path = "/api/android/termux" + if (action.isEmpty()) "" else "/$action"
            socket.outputStream.write(("$method $path HTTP/1.1\r\nHost: localhost:8315\r\nConnection: close\r\n" +
                "X-Chiso-Connection-Request: 1\r\nContent-Type: application/json\r\nContent-Length: ${payload.size}\r\n\r\n").toByteArray() + payload)
            socket.outputStream.flush()
            val input = socket.inputStream
            val header = ByteArrayOutputStream()
            while (true) {
                val next = input.read()
                check(next >= 0 && header.size() < 16384) { "Setup response unavailable" }
                header.write(next)
                val bytes = header.toByteArray()
                if (bytes.size >= 4 && bytes.takeLast(4) == listOf<Byte>(13, 10, 13, 10)) break
            }
            val lines = header.toString("US-ASCII").split("\r\n")
            check(lines.first().contains(" 200 ")) { "Termux setup unavailable" }
            val length = lines.firstOrNull { it.startsWith("Content-Length:", true) }
                ?.substringAfter(':')?.trim()?.toIntOrNull()
            check(length != null && length in 0..128*1024) { "Setup response exceeds bound" }
            val data = ByteArray(length)
            var offset = 0
            while (offset < length) {
                val count = input.read(data, offset, length-offset)
                check(count > 0) { "Setup response incomplete" }
                offset += count
            }
            return JSONObject(String(data, Charsets.UTF_8))
        }
    }
}
