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
        val method = if (action.isEmpty()) "GET" else "POST"
        val path = "/api/android/termux" + if (action.isEmpty()) "" else "/$action"
        return call(context, method, path, payload)
    }

    fun call(context: Context, method: String, path: String, payload: ByteArray = byteArrayOf()): JSONObject {
        require(method in setOf("GET", "POST") && path.startsWith("/api/android/") && !path.contains('\r') && !path.contains('\n'))
        LocalSocket().use { socket ->
            socket.connect(LocalSocketAddress(File(context.filesDir, "native/run/http.sock").path, LocalSocketAddress.Namespace.FILESYSTEM))
            socket.soTimeout = if(path.startsWith("/api/android/job-triggers/"))2000 else 10000
            val nativeHeader = if (path.startsWith("/api/android/job-triggers/")) "X-Chiso-Phone-Events: ${PhoneJobEvents.token(context)}\r\n" else ""
            socket.outputStream.write(("$method $path HTTP/1.1\r\nHost: localhost:8315\r\nConnection: close\r\n" +
                nativeHeader + "X-Chiso-Connection-Request: 1\r\nContent-Type: application/json\r\nContent-Length: ${payload.size}\r\n\r\n").toByteArray() + payload)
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
            check(lines.first().contains(" 200 ")) { "Native request unavailable" }
            val length = lines.firstOrNull { it.startsWith("Content-Length:", true) }
                ?.substringAfter(':')?.trim()?.toIntOrNull()
            check(length != null && length in 0..512*1024) { "Setup response exceeds bound" }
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
