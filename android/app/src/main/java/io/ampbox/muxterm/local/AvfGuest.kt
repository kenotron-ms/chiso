package io.ampbox.muxterm.local

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Custom-image AVF adapter. The development grants are checked before use. */
class AvfGuest(private val context: Context, private val disk: File,
    private val app: LocalRuntimeApplication.Prepared, private val log: File) : LocalGuest {
    companion object {
        private const val PACKAGE = "android.system.virtualmachine"
        private const val NAME = "chiso-local"
        private val permissions = arrayOf("android.permission.MANAGE_VIRTUAL_MACHINE", "android.permission.USE_CUSTOM_VIRTUAL_MACHINE")

        fun unavailableReason(context: Context): String? {
            if (Build.VERSION.SDK_INT < 34 || !context.packageManager.hasSystemFeature("android.software.virtualization_framework"))
                return "this Android device does not expose AVF"
            val missing = permissions.filter { context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
            if (missing.isNotEmpty()) return "one-time ADB permission setup is required (${missing.joinToString()})"
            return try {
                enableApiAccess()
                val manager = manager(context)
                val capabilities = call(manager, "getCapabilities") as Int
                if (capabilities and 2 == 0) "non-protected custom VMs are not supported"
                else if (optional(manager, "isFeatureEnabled", "com.android.kvm.NETWORK") == false) "AVF networking is unavailable"
                else null
            } catch (e: Exception) { "AVF API unavailable: ${rootCause(e).message}" }
        }

        private fun enableApiAccess() {
            val bypass = Class.forName("org.lsposed.hiddenapibypass.HiddenApiBypass")
            bypass.getMethod("addHiddenApiExemptions", Array<String>::class.java)
                .invoke(null, arrayOf("Landroid/system/virtualmachine/") as Any)
        }

        private fun manager(context: Context): Any {
            val type = Class.forName("$PACKAGE.VirtualMachineManager")
            return Context::class.java.getMethod("getSystemService", Class::class.java)
                .invoke(context.applicationContext, type) ?: error("No AVF manager")
        }

        private fun call(target: Any, name: String, vararg args: Any): Any? {
            val method = target.javaClass.methods.firstOrNull { candidate ->
                candidate.name == name && candidate.parameterTypes.size == args.size &&
                    candidate.parameterTypes.zip(args).all { (type, value) ->
                        type.isInstance(value) || type == Boolean::class.javaPrimitiveType && value is Boolean ||
                            type == Int::class.javaPrimitiveType && value is Int || type == Long::class.javaPrimitiveType && value is Long
                    }
            } ?: throw NoSuchMethodException("${target.javaClass.name}.$name/${args.size}")
            return method.apply { isAccessible = true }.invoke(target, *args)
        }

        private fun optional(target: Any, name: String, vararg args: Any): Any? =
            try { call(target, name, *args) } catch (_: NoSuchMethodException) { null }

        private fun rootCause(error: Throwable): Throwable =
            if (error is InvocationTargetException && error.targetException != null) rootCause(error.targetException) else error
    }

    override val name = "AVF / pKVM"
    @Volatile private var vm: Any? = null
    @Volatile var detail = ""; private set
    private val callbacks = Executors.newSingleThreadExecutor()
    override val alive: Boolean get() = vm?.let { runCatching { call(it, "getStatus") == 1 }.getOrDefault(false) } == true

    override fun start() {
        check(unavailableReason(context) == null) { unavailableReason(context) ?: "AVF unavailable" }
        val manager = manager(context)
        val old = call(manager, "get", NAME)
        if (old != null) {
            check(call(old, "getStatus") != 1) { "An existing AVF guest still owns the Linux disk" }
            call(manager, "delete", NAME) // VM metadata only; the data disk is outside this directory.
        }
        val custom = Class.forName("$PACKAGE.VirtualMachineCustomImageConfig\$Builder").getConstructor().newInstance()
        call(custom, "setName", NAME)
        call(custom, "setKernelPath", app.avfKernel.path)
        call(custom, "setInitrdPath", app.boot.path)
        val params = listOf("console=hvc0", "earlycon", "keep_bootcon", "arm64.nompam", "rdinit=/init",
            "panic=-1", "chiso.backend=avf", "CHISO_EPOCH=${System.currentTimeMillis() / 1000}")
        params.forEach { call(custom, "addParam", it) }
        val diskType = Class.forName("$PACKAGE.VirtualMachineCustomImageConfig\$Disk")
        call(custom, "addDisk", diskType.getMethod("RWDisk", String::class.java).invoke(null, disk.path)!!)
        call(custom, "addDisk", diskType.getMethod("RODisk", String::class.java).invoke(null, app.application.path)!!)
        try { call(custom, "useNetwork", true) } catch (_: NoSuchMethodException) { call(custom, "setNetworkSupported", true) }
        // Current Pixels select a network-capable crosvm binary when a headless GPU is declared.
        val gpuBuilder = try { Class.forName("$PACKAGE.VirtualMachineCustomImageConfig\$GpuConfig\$Builder") }
            catch (_: ClassNotFoundException) { null }
        if (gpuBuilder != null) {
            val gpu = gpuBuilder.getConstructor().newInstance()
            call(gpu, "setBackend", "2d")
            optional(gpu, "setRendererUseSurfaceless", true)
            call(custom, "setGpuConfig", call(gpu, "build")!!)
        }
        val builder = Class.forName("$PACKAGE.VirtualMachineConfig\$Builder").getConstructor(Context::class.java).newInstance(context)
        call(builder, "setProtectedVm", false)
        call(builder, "setMemoryBytes", 1536L * 1024 * 1024)
        // A single homogeneous CPU is portable across Tensor AVF implementations.
        call(builder, "setCpuTopology", 0)
        call(builder, "setDebugLevel", 1)
        call(builder, "setConsoleInputDevice", "hvc0")
        call(builder, "setConnectVmConsole", false)
        call(builder, "setVmOutputCaptured", true)
        optional(builder, "setVmConsoleInputSupported", true)
        call(builder, "setCustomImageConfig", call(custom, "build")!!)
        val guest = call(manager, "create", NAME, call(builder, "build")!!)!!
        vm = guest
        val callbackType = Class.forName("$PACKAGE.VirtualMachineCallback")
        val callback = Proxy.newProxyInstance(callbackType.classLoader, arrayOf(callbackType)) { proxy, method, args ->
            when (method.name) {
                "hashCode" -> System.identityHashCode(proxy)
                "equals" -> proxy === args?.getOrNull(0)
                "toString" -> "ChisoAvfCallback"
                else -> {
                    if (method.name in listOf("onStopped", "onDied", "onError")) {
                        detail = "${method.name}: ${args?.drop(1)?.joinToString()}"
                        synchronized(log) { log.appendText("\nAVF $detail\n") }
                    }
                    null
                }
            }
        }
        call(guest, "setCallback", callbacks, callback)
        val output = call(guest, "getConsoleOutput") as java.io.InputStream
        Thread({ drainGuest(output, log) }, "chiso-avf-console").start()
        call(guest, "run")
    }

    override fun connect(): GuestConnection = connectPort(8313)

    private fun connectPort(port: Long): GuestConnection {
        val guest = vm ?: error("AVF guest is not running")
        val fd = call(guest, "connectVsock", port) as ParcelFileDescriptor
        return GuestConnection(ParcelFileDescriptor.AutoCloseInputStream(fd), ParcelFileDescriptor.AutoCloseOutputStream(fd),
            { runCatching { Os.shutdown(fd.fileDescriptor, OsConstants.SHUT_WR) }; Unit },
            { runCatching { Os.shutdown(fd.fileDescriptor, OsConstants.SHUT_RDWR) }; fd.close() })
    }

    @Synchronized override fun close() {
        val guest = vm
        if (guest != null) {
            if (alive) {
                runCatching { connectPort(8315).use { it.output.write("STOP\n".toByteArray()); it.output.flush() } }
                val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(60)
                while (alive && System.nanoTime() < deadline) Thread.sleep(100)
                if (alive) call(guest, "stop")
            }
            check(call(guest, "getStatus") != 1) { "AVF has not released the Linux disk; refusing UML fallback" }
            optional(guest, "close")
            vm = null
        }
        callbacks.shutdown()
    }
}
