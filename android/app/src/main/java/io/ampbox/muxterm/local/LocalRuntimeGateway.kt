package io.ampbox.muxterm.local

import android.net.http.SslCertificate
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.webkit.ClientCertRequest
import io.ampbox.muxterm.BuildConfig
import java.io.Closeable
import java.math.BigInteger
import java.net.InetAddress
import java.net.Socket
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Principal
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.util.Date
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509TrustManager
import javax.security.auth.x500.X500Principal

/**
 * App-only entry into the passwordless Linux guest. The private transport is
 * an app-owned Unix socket (UML) or an AVF-owned vsock connection.
 * WebView reaches it through mutual TLS; both private keys stay in this app's
 * Android Keystore. No bearer token, bootstrap URL, or shared cookie is used.
 */
class LocalRuntimeGateway(private val connectGuest: () -> GuestConnection) : Closeable {
    companion object {
        const val HOST = "localhost"
        val PORT = if (BuildConfig.NATIVE_RUNTIME) 8315 else 8314
        val URL = "https://localhost:$PORT"
        private const val SERVER_KEY = "chiso.uml.gateway.server.ec"
        private const val CLIENT_KEY = "chiso.uml.gateway.client.ec"
        @Volatile private var credentials: Credentials? = null

        fun isLocalUrl(url: String): Boolean {
            if (!BuildConfig.LOCAL_RUNTIME) return false
            val uri = android.net.Uri.parse(url)
            return uri.scheme in listOf("https", "wss") && uri.host == HOST && uri.port == PORT
        }

        fun clientContext(): SSLContext = credentials().clientContext
        fun serverTrust(): X509TrustManager = credentials().serverTrust

        fun configureClient(builder: okhttp3.OkHttpClient.Builder, url: String): okhttp3.OkHttpClient.Builder {
            if (isLocalUrl(url)) {
                builder.sslSocketFactory(clientContext().socketFactory, serverTrust())
                builder.hostnameVerifier { host, _ -> host == HOST }
            }
            return builder
        }

        fun supplyClientCertificate(request: ClientCertRequest) {
            if (BuildConfig.LOCAL_RUNTIME && request.host == HOST && request.port == PORT) {
                val entry = credentials().client
                request.proceed(entry.privateKey, arrayOf(entry.certificate as X509Certificate))
            } else request.cancel()
        }

        fun trustsServer(url: String, certificate: SslCertificate?): Boolean {
            if (!isLocalUrl(url) || certificate == null) return false
            val bytes = SslCertificate.saveState(certificate)?.getByteArray("x509-certificate") ?: return false
            return MessageDigest.isEqual(bytes, credentials().server.certificate.encoded)
        }

        @Synchronized private fun credentials(): Credentials {
            check(BuildConfig.LOCAL_RUNTIME)
            return credentials ?: Credentials().also { credentials = it }
        }
    }

    private val keys = credentials()
    private val listener = keys.serverContext.serverSocketFactory.createServerSocket(
        PORT, 32, InetAddress.getByName("127.0.0.1"),
    ) as SSLServerSocket
    private val workers = Executors.newCachedThreadPool()
    private val slots = Semaphore(48)
    private val connections = ConcurrentHashMap.newKeySet<Closeable>()
    @Volatile private var closed = false

    init {
        listener.needClientAuth = true
        workers.execute {
            while (!closed) {
                val client = try { listener.accept() as SSLSocket } catch (_: Exception) { break }
                if (!slots.tryAcquire()) { client.close(); continue }
                connections.add(client)
                workers.execute {
                    try { forward(client) } catch (_: Exception) {
                        // Rejected TLS clients are expected. Never log identities,
                        // request URLs, or private credential material here.
                    } finally {
                        connections.remove(client)
                        runCatching { client.close() }
                        slots.release()
                    }
                }
            }
        }
    }

    private fun forward(client: SSLSocket) {
        client.soTimeout = 10000
        client.startHandshake() // Must finish app-certificate verification first.
        client.soTimeout = 0
        connectGuest().use { guest ->
            connections.add(guest)
            try {
                // Raw streams preserve HTTP bodies, streaming responses, and
                // WebSocket upgrades without a second HTTP implementation.
                workers.execute {
                    try { client.inputStream.copyTo(guest.output) } catch (_: Exception) {
                    } finally { runCatching { guest.shutdownOutput() } }
                }
                guest.input.copyTo(client.outputStream)
            } finally { connections.remove(guest) }
        }
    }

    override fun close() {
        closed = true
        runCatching { listener.close() }
        connections.forEach { runCatching { it.close() } }
        connections.clear()
        workers.shutdownNow()
    }

    private class Credentials {
        private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val server = key(SERVER_KEY)
        val client = key(CLIENT_KEY)
        val serverTrust = PinnedTrust(server.certificate as X509Certificate)
        val clientContext = context(client, serverTrust)
        val serverContext = context(server, PinnedTrust(client.certificate as X509Certificate))

        private fun key(alias: String): KeyStore.PrivateKeyEntry {
            if (!store.containsAlias(alias)) {
                val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
                generator.initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    // TLS hashes the handshake before asking Keystore to sign.
                    .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256)
                    .setCertificateSubject(X500Principal("CN=$alias"))
                    .setCertificateSerialNumber(BigInteger(128, SecureRandom()).add(BigInteger.ONE))
                    .setCertificateNotBefore(Date(System.currentTimeMillis() - 86400000L))
                    .setCertificateNotAfter(Date(System.currentTimeMillis() + 10L * 365 * 86400000L))
                    .build())
                generator.generateKeyPair()
            }
            return store.getEntry(alias, null) as KeyStore.PrivateKeyEntry
        }

        private fun context(entry: KeyStore.PrivateKeyEntry, trust: X509TrustManager) =
            SSLContext.getInstance("TLS").apply {
                init(arrayOf(EntryKeyManager(entry)), arrayOf(trust), SecureRandom())
            }
    }

    private class PinnedTrust(private val certificate: X509Certificate) : X509TrustManager {
        override fun getAcceptedIssuers() = arrayOf(certificate)
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = check(chain)
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = check(chain)
        private fun check(chain: Array<out X509Certificate>?) {
            if (chain.isNullOrEmpty() || !MessageDigest.isEqual(chain[0].encoded, certificate.encoded))
                throw java.security.cert.CertificateException("Unexpected local peer")
        }
    }

    private class EntryKeyManager(private val entry: KeyStore.PrivateKeyEntry) : X509ExtendedKeyManager() {
        private fun supports(keyType: String?) = keyType == "EC"
        override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?) =
            if (supports(keyType)) arrayOf("local") else null
        override fun chooseClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, socket: Socket?) =
            if (keyType?.any(::supports) == true) "local" else null
        override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?) =
            if (supports(keyType)) arrayOf("local") else null
        override fun chooseServerAlias(keyType: String?, issuers: Array<out Principal>?, socket: Socket?) =
            if (supports(keyType)) "local" else null
        override fun chooseEngineClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, engine: javax.net.ssl.SSLEngine?) =
            chooseClientAlias(keyType, issuers, null)
        override fun chooseEngineServerAlias(keyType: String?, issuers: Array<out Principal>?, engine: javax.net.ssl.SSLEngine?) =
            chooseServerAlias(keyType, issuers, null)
        override fun getCertificateChain(alias: String?) = entry.certificateChain.map { it as X509Certificate }.toTypedArray()
        override fun getPrivateKey(alias: String?): PrivateKey = entry.privateKey
    }
}
