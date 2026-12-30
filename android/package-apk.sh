#!/usr/bin/env bash
# Package prepared images on an Android SDK host; native ARM64 execution is not required.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
if [[ $# != 1 || "$1" != /* ]]; then echo "Usage: $0 /absolute/package/directory" >&2; exit 2; fi
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}"
: "${CHISO_ANDROID_VERSION:?Resolve the bundled application version first}"
: "${CHISO_ANDROID_VERSION_CODE:?Resolve the APK version code first}"
output=$1
case "$output/" in "$repo/"*) echo 'Keep release artifacts outside the checkout' >&2; exit 2;; esac
mkdir -p "$output"
variant=phone
task=Phone
package=io.ampbox.chiso.dev
if [[ "${CHISO_ANDROID_SIGNED:-false}" == true ]]; then
    : "${ANDROID_RELEASE_KEYSTORE_FILE:?Set the permanent release keystore path}"
    : "${ANDROID_RELEASE_KEYSTORE_PASSWORD:?Set the permanent release keystore password}"
    variant=release
    task=Release
    package=io.ampbox.chiso
fi
rm -f "$repo/android/app/build/outputs/apk/$variant/app-$variant.apk"
"$repo/android/gradlew" -p "$repo/android" --no-daemon "assemble$task" "lint$task" \
    -PchisoVersion="$CHISO_ANDROID_VERSION" -PchisoVersionCode="$CHISO_ANDROID_VERSION_CODE"
apk="$repo/android/app/build/outputs/apk/$variant/app-$variant.apk"
build_tools="$ANDROID_HOME/build-tools/34.0.0"
"$build_tools/apksigner" verify --verbose "$apk"
"$build_tools/zipalign" -c -v 4 "$apk" > "$output/android-alignment.txt"
badge=$("$build_tools/aapt" dump badging "$apk")
grep -Fq "package: name='$package' versionCode='$CHISO_ANDROID_VERSION_CODE' versionName='$CHISO_ANDROID_VERSION'" <<< "$badge"
grep -Fq "launchable-activity: name='io.ampbox.chiso.local.LocalRuntimeActivity'" <<< "$badge"
grep -Fq "native-code: 'arm64-v8a'" <<< "$badge"
manifest=$("$build_tools/aapt" dump xmltree "$apk" AndroidManifest.xml)
launcher_count=$(grep -c 'android.intent.category.LAUNCHER' <<< "$manifest")
[[ "$launcher_count" == 1 ]]
if [[ "$variant" == release ]]; then
    if grep -q 'android:debuggable.*0xffffffff' <<< "$manifest"; then
        echo 'Release APK must not be debuggable' >&2
        exit 1
    fi
fi
python3 "$repo/android/runtime/verify-apk.py" "$apk"
name="Chiso-$CHISO_ANDROID_VERSION-android.apk"
cp "$apk" "$output/$name"
if [[ "$variant" == release ]]; then
 "$repo/android/gradlew" -p "$repo/android" --no-daemon "assemble$task" -PchisoLegacyTransfer=true \
    -PchisoVersion="$CHISO_ANDROID_VERSION" -PchisoVersionCode="$CHISO_ANDROID_VERSION_CODE"
 cp "$apk" "$output/Chiso-transfer-from-legacy-android.apk"
fi
cp "$repo/android/app/build/uml/assets/uml/manifest.json" "$output/android-runtime-manifest.json"
cp "$repo/android/runtime/THIRD-PARTY-NOTICES.md" "$output/android-third-party-notices.md"
python3 - "$output" "$name" <<'PY'
import hashlib, pathlib, sys
root = pathlib.Path(sys.argv[1])
name = sys.argv[2]
lines = []
for item in sorted(root.iterdir()):
    if not item.is_file() or item.name == 'android-checksums.txt':
        continue
    with item.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
    lines.append(f'{digest}  {item.name}\n')
(root / 'android-checksums.txt').write_text(''.join(lines))
PY
