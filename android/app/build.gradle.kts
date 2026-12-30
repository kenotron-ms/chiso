import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val legacyTransfer = project.findProperty("chisoLegacyTransfer") == "true"
val nativeBuild = project.findProperty("chisoNative") == "true"
val nativeAbi = (project.findProperty("chisoNativeAbi") as String?) ?: "arm64-v8a"

// The local Linux gateway is the default origin. Override at build time with:
//   ./gradlew assemblePhone -PchisoUrl=https://your.host
val chisoUrl: String = (project.findProperty("chisoUrl") as String?)
    ?: (project.findProperty("muxtermUrl") as String?)
    ?: "https://localhost:8314"
val releaseVersion: String? = (project.findProperty("chisoVersion") as String?)
    ?: (project.findProperty("muxtermVersion") as String?)
val releaseVersionCode: Int? = ((project.findProperty("chisoVersionCode") as String?)
    ?: (project.findProperty("muxtermVersionCode") as String?))?.toIntOrNull()
if ((releaseVersion == null) != (releaseVersionCode == null)) {
    error("chisoVersion and chisoVersionCode must be provided together")
}
val umlVersion = Properties().apply {
    val generated = layout.buildDirectory.file("uml/version.properties").get().asFile
    if (generated.isFile) generated.inputStream().use { load(it) }
}

android {
    namespace = "io.ampbox.chiso"
    compileSdk = 34

    defaultConfig {
        val identity = if(legacyTransfer) "io.ampbox.muxterm" else "io.ampbox.chiso"
        applicationId = if (nativeBuild) "$identity.native" else identity
        minSdk = 26
        targetSdk = 34
        versionCode = releaseVersionCode ?: umlVersion.getProperty("version_code", "3").toInt()
        versionName = releaseVersion ?: umlVersion.getProperty("version", "unprepared")
        ndk { abiFilters += if (nativeBuild) nativeAbi else "arm64-v8a" }

        manifestPlaceholders["chisoAppLabel"] = if(legacyTransfer) "Chiso Data Transfer" else "Chiso"
        buildConfigField("String", "CHISO_URL", "\"$chisoUrl\"")
        buildConfigField("boolean", "LOCAL_RUNTIME", "true")
        buildConfigField("boolean", "NATIVE_RUNTIME", nativeBuild.toString())
        buildConfigField("boolean","LEGACY_TRANSFER",legacyTransfer.toString())
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        create("githubRelease") {
            System.getenv("ANDROID_RELEASE_KEYSTORE_FILE")?.let { storeFile = file(it) }
            storePassword = System.getenv("ANDROID_RELEASE_KEYSTORE_PASSWORD")
            keyAlias = "muxterm-android"
            keyPassword = System.getenv("ANDROID_RELEASE_KEYSTORE_PASSWORD")
        }
    }

    buildTypes {
        // The debug variant includes an Automotive OS emulator launcher from
        // src/debug. It must not be sent to a phone: that extra launcher opens
        // CarAppActivity and reports "System requires update" without a car host.
        getByName("debug") {
            isMinifyEnabled = false
            // Side-by-side installs, for when two people are verifying two
            // branches on the one phone:
            //   ./gradlew assembleDebug -PappIdSuffix=.notify
            // Default is unset, so a plain build installs over the usual app
            // exactly as before. `namespace` is untouched, so BuildConfig and
            // R stay where the code expects them.
            (project.findProperty("appIdSuffix") as String?)
                ?.takeIf { it.isNotBlank() }
                ?.let { applicationIdSuffix = it }
        }

        // Sideloadable Linux build: debug-signed, with only LocalRuntimeActivity as a
        // launcher. A separate build type keeps src/debug's Automotive OS
        // emulator overlay and dependency out of the phone APK.
        create("phone") {
            initWith(getByName("debug"))
            matchingFallbacks += listOf("debug")
            applicationIdSuffix = ".dev"
        }

        create("nativePhone") {
            initWith(getByName("phone"))
            matchingFallbacks += listOf("phone", "debug")
        }

        // Retain the original prototype package only for developer upgrades.
        create("uml") {
            initWith(getByName("phone"))
            matchingFallbacks += listOf("phone", "debug")
            applicationIdSuffix = ".uml"
        }

        getByName("release") {
            signingConfig = signingConfigs.getByName("githubRelease")
        }
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    sourceSets.getByName("main") {
        if(legacyTransfer){
            val original=file("src/main/AndroidManifest.xml").readText()
            val aliases=listOf("MainActivity","local.LocalRuntimeActivity","local.NativeRuntimeActivity").joinToString("\n"){ cls ->
                "<activity-alias android:name=\"io.ampbox.muxterm.$cls\" android:targetActivity=\"io.ampbox.chiso.$cls\" android:exported=\"true\" />"
            }
            val generated=layout.buildDirectory.file("transfer/AndroidManifest.xml").get().asFile
            generated.parentFile.mkdirs()
            val launcher = "<activity-alias android:name=\".LegacyTransferLauncher\" android:targetActivity=\".AppTransferActivity\" android:exported=\"true\"><intent-filter><action android:name=\"android.intent.action.MAIN\"/><category android:name=\"android.intent.category.LAUNCHER\"/></intent-filter></activity-alias>"
            generated.writeText(original.replace("<service","<service android:enabled=\"false\"").replace("<receiver","<receiver android:enabled=\"false\"").replace("<category android:name=\"android.intent.category.LAUNCHER\" />","").replace("</application>",aliases+launcher+"</application>"))
            manifest.srcFile(generated)
        }
        val payload = if (nativeBuild) "native" else "uml"
        java.srcDir(if (nativeBuild) "src/native/java" else "src/legacy/java")
        assets.srcDir(layout.buildDirectory.dir("$payload/assets"))
        jniLibs.srcDir(layout.buildDirectory.dir("$payload/jniLibs"))
    }
    if (nativeBuild) {
        val nativeManifest=if(legacyTransfer){
            val target=layout.buildDirectory.file("transfer/NativeManifest.xml").get().asFile
            target.parentFile.mkdirs()
            target.writeText(file("src/native/AndroidManifest.xml").readText().replace("<service","<service android:enabled=\"false\"").replace("<receiver","<receiver android:enabled=\"false\"").replace("<category android:name=\"android.intent.category.LAUNCHER\" />","").replace("<category android:name=\"android.intent.category.LAUNCHER\"/>",""))
            target
        }else file("src/native/AndroidManifest.xml")
        sourceSets.getByName("nativePhone").manifest.srcFile(nativeManifest)
        sourceSets.getByName("release").manifest.srcFile(nativeManifest)
    }

    // UML and the network helpers are executable ELF files. Android permits
    // executing packaged native libraries, not downloaded app-data files.
    packaging { jniLibs { useLegacyPackaging = true } }
    // Android's asset merger automatically expands .gz inputs. Keep the disk
    // compressed under an opaque extension until the first app start.
    androidResources { noCompress += listOf("imgz", "bundle") }
}

// Preserve the original prototype's version-code mapping for in-place developer updates.
androidComponents.onVariants(androidComponents.selector().withBuildType("uml")) { variant ->
    val parts = umlVersion.getProperty("version", "0.0.3").substringBefore('+').split('.').map { it.toInt() }
    variant.outputs.forEach { it.versionCode.set(parts[0] * 1000000 + parts[1] * 10000 + parts[2]) }
}

tasks.register("checkLocalRuntime") {
    doLast {
        if (nativeBuild) {
            check(layout.buildDirectory.file("native/jniLibs/$nativeAbi/libchiso-native.so").get().asFile.isFile) {
                "Build the native payload with android/build-native-apk.sh"
            }
            return@doLast
        }
        val generated = layout.buildDirectory.dir("uml").get().asFile
        val required = listOf("assets/uml/rootfs.imgz", "assets/uml/manifest.json", "assets/uml/boot.imgz",
            "assets/uml/application.imgz", "assets/uml/avf-kernel", "version.properties",
            "jniLibs/arm64-v8a/libchiso-uml-supervisor.so", "jniLibs/arm64-v8a/libchiso-uml.so",
            "jniLibs/arm64-v8a/libchiso-uml-stub.so", "jniLibs/arm64-v8a/libchiso-uml-router.so",
            "jniLibs/arm64-v8a/libslirp.so")
        check(required.all { generated.resolve(it).isFile }) {
            "Prepare the Android Linux runtime first: python3 android/runtime/prepare.py --help"
        }
        val manifest = groovy.json.JsonSlurper().parse(generated.resolve("assets/uml/manifest.json")) as Map<*, *>
        check(manifest["version"] == (releaseVersion ?: umlVersion.getProperty("version"))) {
            "The APK version must match the bundled Chiso application; rebuild the Linux images for this version"
        }
    }
}
tasks.configureEach {
    if (name == "preBuild") dependsOn("checkLocalRuntime")
}

dependencies {
    // 21.4 uses Kotlin 2.3 metadata; this project still builds with Kotlin 1.9.
    if (nativeBuild) implementation("com.google.android.gms:play-services-location:21.3.0")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("org.lsposed.hiddenapibypass:hiddenapibypass:6.1")
    implementation("androidx.core:core-ktx:1.12.0")

    // Android Auto projection screen. 1.7.0 is current stable at compileSdk 34;
    // fall back to 1.4.0 here (comment only, left in place) if it ever fails
    // to resolve or demands a compileSdk bump - compileSdk stays at 34.
    implementation("androidx.car.app:app:1.7.0")

    // Car screen's session feed: a WebSocket client for /ws. org.json (already
    // on the platform) parses the six fields we need - no Moshi/Gson/kotlinx.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // DEBUG ONLY, and the "debug" matters. The target is Android AUTO -- the
    // phone projects to the car screen -- which needs androidx.car.app:app and
    // nothing else. app-automotive is the OTHER product: it supplies the
    // CarAppActivity that launches templates on Android Automotive OS, a car
    // with Android built in.
    //
    // It is here because AAOS runs in an emulator and Android Auto does not:
    // the DHU is not a standalone emulator, it tethers to a real phone. So the
    // only way to SEE this screen render on this machine is to install the
    // debug build on an AAOS emulator, which has the same templates host.
    //
    // Scoped to debug so the phone build keeps exactly one launcher entry.
    debugImplementation("androidx.car.app:app-automotive:1.7.0")

    // JVM unit tests for the notification logic. The transition detector and
    // the coalescing buffer are deliberately Android-free so they can be tested
    // here, in milliseconds, without a device. org.json is stubbed by the
    // Android plugin's mockable jar, hence testOptions.returnDefaultValues -
    // the parser tests use the real thing via the json artifact below.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20231013")
}
