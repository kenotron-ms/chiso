# Chiso for Android

The Android APK runs Chiso and a Debian Linux workspace on the phone. First launch
shows the native Linux installer; setup unpacks the bundled filesystem and tools
without a download. Supported devices prefer AVF / pKVM after the one-time per-app
ADB grants. Other supported ARM64 devices use UML. No Termux or PRoot is required.

The app includes the terminal, files, agent setup, persistent projects, and the
same Chiso web interface as desktop. The private Linux transport needs no user
login; Android Keystore mutual TLS restricts access to this installation.

Tap an external HTTP(S) link in the terminal to open its complete address in
Android's browser. Long-press or double-tap a URL for native **Copy**, **Select
text**, and **Open link** actions. Copy includes every soft-wrapped row; **Select
text** opens Android's selectable text field so you can adjust the selection
across lines. These actions are shared by workspace and agent setup terminals.

![Android Linux setup](../docs/images/android-linux-setup.png)

## Build locally

Requires JDK 17, Android SDK 34/build-tools 34.0.0, Python 3.11+, Node 22 and Docker
with Linux ARM64 support. Set `JAVA_HOME` and `ANDROID_HOME` for your machine.

```sh
# Development package io.ampbox.chiso.dev, isolated from the released app.
bash android/build-apk.sh phone /absolute/path/to/artifacts/android

# Signed release, using the existing Android release identity (alias chiso-android).
export ANDROID_RELEASE_KEYSTORE_FILE=/secure/path/release.p12
export ANDROID_RELEASE_KEYSTORE_PASSWORD=...
CHISO_ANDROID_VERSION=0.60.57 bash android/build-apk.sh release /absolute/path/to/artifacts/android
```

The build always rebuilds the frontend and packages the current Go executable and
locked Linux SDK dependencies. Images and downloaded binaries are generated build
outputs, never committed. `CHISO_ANDROID_NPM_REGISTRY` selects a registry proxy
for the container's Linux SDK dependencies when required by the build network.

`assembleRelease` and `assemblePhone` both contain the full Linux runtime. The
historical `assembleUml` developer variant retains the `.uml` application ID and
version-code mapping for existing prototype installations. Its private `uml/`
data directory and Android Keystore aliases are retained for compatibility;
those names do not select the runtime. `assembleDebug` additionally includes the
Automotive OS verification launcher and is not the phone distribution.

See [runtime architecture and manual image preparation](runtime/README.md) for
AVF, UML, disk layout, troubleshooting, and the lower-level build commands.

## CI and releases

[Android Linux](../.github/workflows/android-linux.yml) builds Linux images on a
native ARM64 runner, then packages the APK on an Android SDK runner. Changes to
Android, the bundled backend, SDK or web assets produce development APK artifacts
on pull requests and pushes to `main`;
manual workflow dispatch is also available. These preview artifacts are debug
signed and use `.dev`; ephemeral CI debug keys are not an update channel.

Every `vMAJOR.MINOR.PATCH` release tag invokes the same pipeline with the permanent
repository signing key. The normal Android download is now the local Linux app:

- `Chiso-MAJOR.MINOR.PATCH-android.apk`
- `android-checksums.txt`
- `android-runtime-manifest.json` with version, commit and payload hashes
- `android-third-party-notices.md` and runtime source materials

The canonical application ID is **io.ampbox.chiso**. Transfer builds retain the previous ID and use the existing
`ANDROID_RELEASE_KEYSTORE_BASE64` / `ANDROID_RELEASE_KEYSTORE_PASSWORD` secrets,
with key alias `chiso-android`. Version codes preserve the existing release
mapping (`major × 1000000 + minor × 1000 + patch`). APK and bundled backend versions
must agree or packaging fails. Signed builds are verified for the local launcher,
ARM64 payload, image digests, signature, alignment and disabled debugging.

A published remote-client APK upgrades under the same identity to the local
installer. Existing remote URL preferences do not bypass the installer; opening
the local workspace selects the private app gateway. The separately installed
`.uml` prototype remains independent; installing the official package does not
move or erase its Linux disk. Local variants share the loopback gateway port;
stop the prototype runtime before starting the official app on the same device. Development keys and release keys differ.

[Android signed upgrade identity](../.github/workflows/chiso-android-migration.yml)
compares the new APK's signer and package with a published baseline. This replaces
the old x86 remote-wrapper rehearsal: the new Linux payload is ARM64-only. Build
and signature checks do not claim to exercise AVF. Fresh install, real terminal,
Stop/Start, guest package downloads and disk-preserving upgrades must be verified
on an owned ARM64 emulator/device, with AVF checked on a supported physical phone.
Use a dedicated fixture, never an unattended reset of a user's daily phone.

In Settings → AI, refresh an installed agent, save its current model/thinking
selection, and refresh again. Check that the gateway origin stays
`https://localhost:8314` and that the agent is still ready. After a clean Linux
Stop/Start, verify the saved selection and existing chat history again. Android
guest builds keep Chiso metadata in the persistent Linux home directory.

## Enable AVF

After installing the official APK, grant its declared development permissions:

```sh
adb -s DEVICE shell pm grant io.ampbox.chiso android.permission.MANAGE_VIRTUAL_MACHINE
adb -s DEVICE shell pm grant io.ampbox.chiso android.permission.USE_CUSTOM_VIRTUAL_MACHINE
```

Stop and Start Linux to apply them. Without support or grants, the app uses UML
and records the reason in installation details. The runtime screen reports the
backend that actually passed its health check. AVF does not require root or a
bootloader unlock. Custom-image system APIs vary between Android/OEM versions.

## Data and updates

Projects, installed agents and sign-ins live on the 4 GiB writable Linux disk.
APK updates replace the read-only application image and preserve that disk.
Obsolete immutable application/kernel images are pruned only after a successful
boot. Clearing app data or uninstalling deletes the Linux workspace and sign-ins.
The APK does not upgrade an existing Debian installation; Linux package maintenance
remains inside that workspace. The initial install needs at least 8 GB free;
upgrades also need temporary space for the new application image and APK.

App-only transport restricts other Android app UIDs. Code running inside the guest
can access the local Chiso backend; root on the host device is outside this boundary.
Microphone and background battery behavior still depend on Android policy.

## Native agent APK

The separate native APK bundles Chiso and Crush in one Go executable, serves the
existing web UI, and requires no Linux filesystem or Node/Python adapter. Mobile
AI settings expose providers, supported subscription sign-ins, API keys and
models; the single bundled engine stays internal. Subscription credentials
belong to the execution environment that signed in; API keys can be reused.
The native package uses its own application ID and data, preserving existing
Linux installations. Its app-only gateway uses port 8315 and the same Android
Keystore mutual-TLS mechanism, backed by an app-private Unix socket.

Build with JDK 17, SDK/build-tools 34 and NDK 29.0.14206865:

```sh
ANDROID_HOME=/path/to/sdk bash android/build-native-apk.sh phone /absolute/artifacts
# Emulator build:
CHISO_ANDROID_NATIVE_ABI=x86_64 ANDROID_HOME=/path/to/sdk \
  bash android/build-native-apk.sh phone /absolute/artifacts
```

The development ID is `io.ampbox.chiso.native.dev`; signed release builds use
`io.ampbox.chiso.native`. Model downloads and on-device inference are outside
this integration. Crush follows its upstream FSL-1.1-MIT license; the exact
license is included in the APK. Desktop/server builds also include the native
harness.

**Termux** in Settings → **Terminal** connects an optional local shell workspace. Install
Termux from its official distribution, finish its bootstrap, allow the requested
RUN_COMMAND permission, and use **Connect** to approve its workspace folder. Chiso runs its packaged executable under Termux's UID; no SSH,
proot or Linux image is involved. Shells and agent files share that workspace.
Install tools such as Git through Termux's package manager. Opt in to **Use phone
API keys** to mirror saved keys over the paired, certificate-pinned connection;
Termux subscription sign-in remains separate. **Forget** stops new connections
without deleting Termux files or terminating its existing work.

**Browser** is a utility-pane tab on Android 11 or newer, with the same
address and tab controls as desktop and a separate WebView process and data directory. The native `browser_action` tool
controls tabs, DOM inspection and element actions, JavaScript evaluation and
explicit screenshots; screenshots require an open tab. Paired Termux agents reach the same browser through the
app's authenticated transport. Browser pages have no Chiso native bridge, local
file access, or app client certificate. Provider sign-in opens the system browser.
An action with an unconfirmed result is never automatically resent; inspect the
existing tab before another action. Android background and battery limits still
apply.


### Phone Job triggers

In **Jobs**, enable **Notification received** and choose an app, with optional
notification-title and text filters. Grant notification access from the Job
editor. Existing notifications are treated as a baseline. Updates to the same
notification do not repeatedly run a Job; distinct new MessagingStyle messages
can trigger separate runs even when their app reuses a notification key.

For **Enter or leave a place**, name the place, use the current location or enter
coordinates, choose a radius (at least 100 metres), and select **Entered**,
**Left**, or both. Allow precise and background location. Background boundary
triggers require Google Play services; delivery timing and accuracy remain
subject to Android's location and battery policies. Establishing the initial
location does not count as arriving.

Phone events use the existing Job scheduler in the connected Termux workspace.
Runs inherit the Job conversation's settings and permissions. Pause, resume,
archive, run history and fresh-run conversations keep their existing behavior.
Resume and filter changes start from new events. Matching native facts stay in a
bounded durable outbox during reconnection; retrying an event identity returns
its existing run instead of dispatching again. Notification content is untrusted
data and cannot grant permissions or resume human-paused goals. Force-stopping
the app still obeys Android's stopped-app behavior.

Agents can inspect capabilities with `get_phone_job_access` and configure
`phone_trigger` through `create_job` or `update_job`. Android permissions require
human interaction on the phone. Physical-phone qualification is separate from
emulator verification.

## Move from an older installation

The Chiso packages are `io.ampbox.chiso` (Linux runtime) and
`io.ampbox.chiso.native` (native runtime). They install alongside the older app.

1. Upgrade the old app with the matching signed **Chiso-transfer-from-legacy**
   APK from the release. Its launcher opens **Transfer Chiso data**.
2. Enter a transfer password with at least 12 characters and choose **Save
   transfer file**. The export stops that app's local runtime and includes
   local files, chats, knowledge, drafts, preferences and saved API keys.
   The transfer app disables the old runtime and background jobs.
3. Install the matching new Chiso APK. Choose **Import data**, enter the same
   password and select the saved file. Import replaces this new app's local
   data after authentication and archive validation.
4. Close and reopen Chiso. Verify your data before uninstalling the old app.
   Browser logins, Android permissions and Termux pairing need to be set up again.

The transfer file is password encrypted. Keep it and its password private.
Import uses private staging and rollback before Chiso opens its data. The
native and Linux runtime formats must match. External symbolic links must be
recreated. Do not delete the old installation before checking the transfer.
