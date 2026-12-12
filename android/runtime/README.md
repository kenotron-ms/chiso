# Chiso on Android: AVF first, UML fallback

The app prefers Android Virtualization Framework (AVF / pKVM) on supported
phones with the required per-app development permissions. Otherwise it boots
User-Mode Linux (UML). Both run the same persistent Debian disk and the current
Chiso application. No Termux, PRoot, root access or bootloader unlock is used.
The runtime screen and notification name the backend that actually became ready.

## Enable AVF once

On an AVF-capable phone, install this APK and grant its two declared permissions:

```sh
adb shell pm grant io.ampbox.muxterm android.permission.MANAGE_VIRTUAL_MACHINE
adb shell pm grant io.ampbox.muxterm android.permission.USE_CUSTOM_VIRTUAL_MACHINE
```

Stop and Start Linux in **Chiso on this phone** after granting them. The app
checks the feature, API, non-protected VM capability and network availability
again on each start. There is no device-wide AVF toggle. Missing permissions or
an unsupported device select UML with a reason in the runtime console.
An AVF startup failure falls back only after AVF confirms that it has stopped;
the two kernels are never allowed to write the same disk concurrently.

This follows Podroid's custom-image development-grant approach. AVF runs a
non-protected custom Linux VM, rather than a signed Microdroid protected VM.
AVF starts with one CPU for compatibility with heterogeneous Tensor topologies;
UML uses up to two. Both are configured with 1536 MiB of guest RAM.

## Build

Requires Python 3.11+, Docker with Linux ARM64 support, Node/npm, Android SDK,
and JDK 17. Choose an artifact directory outside the checkout with ample space.

```sh
npm --prefix web ci
# Optional on networks requiring a registry proxy:
# export CHISO_ANDROID_NPM_REGISTRY=https://your.registry/
bash android/runtime/build.sh /absolute/path/to/artifacts/image
python3 android/runtime/prepare.py \
  --rootfs /absolute/path/to/artifacts/image/rootfs.ext4.gz \
  --cache /absolute/path/to/artifacts/downloads
cd android
# Set ANDROID_RELEASE_KEYSTORE_FILE and ANDROID_RELEASE_KEYSTORE_PASSWORD first.
./gradlew assembleRelease
```

Release and phone builds both contain the Linux runtime. The separate `uml`
developer build type only preserves the original prototype package identity.
The on-device `uml/` directory is retained as a data-format compatibility detail.
The preparation script verifies the pinned Podroid release before extracting
unmodified native runtime binaries and the AVF kernel. Generated files stay in
the ignored `android/app/build/uml/` directory.

`build.sh` rebuilds the frontend and records the checked-out version and commit
in the backend and APK. It bundles locked Linux SDK dependencies so startup
never needs a first-run npm download. The Android build allows 30 seconds for
cold SDK startup. Host credentials and npm settings are not copied into the guest.

## Run and data

```sh
adb -s DEVICE_SERIAL install -r android/app/build/outputs/apk/release/app-release.apk
adb -s DEVICE_SERIAL shell am start \
  -n io.ampbox.muxterm/io.ampbox.muxterm.local.LocalRuntimeActivity
```

The first launch shows a welcome screen; **Install Linux** begins setup. Progress
tracks the unpacked filesystem and tool images. Boot logs are available under
**Show installation details**. The ready screen opens the Chiso workspace.

Setup creates a 4 GiB data disk and a verified 2 GiB read-only application
disk; allow at least 8 GB free for a fresh installation. Projects and installed
agents live on the data disk under `/home/chiso`. Upgrading the APK updates the
application disk, retaining projects, tools and credentials. Uninstalling or
clearing app data deletes these disks. The APK does not migrate Debian itself.
The guest includes Bash, Git, Node/npm, Python/venv/pip, a C/C++ toolchain and Go.

The notification and app menu open the runtime screen. **Stop** requests a guest
shutdown and flush; **Start** boots the same disk. Leaving the UI keeps work
running, subject to Android's process and battery policies.

The guest starts Chiso with `--no-auth`, without PAM. On AVF it listens only on
guest loopback; the app reaches a private vsock relay through its own AVF VM
handle. On UML the network-only QEMU/libslirp router forwards to a filesystem
Unix socket inside the Android app's private directory. Neither exposes a raw
passwordless Android TCP endpoint. The WebView uses `https://localhost:8314`
through a mutual-TLS gateway. The guest uses the fixed app gateway origin for
same-origin checks. Installation-specific client and server keys stay in Android Keystore, and certificates are supplied and pinned automatically.
No user login is needed for the local connection. This restricts other Android
app UIDs; guest commands and rooted-device access are outside that boundary.

Both kernels mount the current application disk read-only at
`/opt/chiso/runtime`; a bind mount overlays the initial executable without
replacing its original bytes. Chiso's sessiond continues to own every PTY.
Existing preview tunnels expose guest servers through the authenticated app URL.

## Agent setup and limits

Amplifier Unified uses the official installer for its Python package. The guest
supervisor runs its foreground host on guest loopback, so installation does not
require systemd. Once local setup is requested, the supervisor starts Unified
again on subsequent Linux boots and stops it before the guest powers off. The
host retains its own authentication and data under `~/.amplifier-unified`.

Install and sign in to the desired agent inside the guest. Configure project
registries for the phone's network and use Python virtual environments. The APK
never imports the Mac's agent sessions. Signing in is separate from enabling AVF.

UML remains experimental and Android may terminate child processes, especially
large parallel builds. Physical-device battery behavior varies. Runtime changes
must be verified in a real Android WebView with a real sessiond; no unit tests are
added. Store diagnostic artifacts outside the checkout. Distribution retains
corresponding runtime sources and notices in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
