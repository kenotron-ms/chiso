#!/usr/bin/env bash
# One entry point for the same Linux payload and APK used by CI.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
if [[ $# != 2 || ( "$1" != phone && "$1" != release && "$1" != uml ) || "$2" != /* ]]; then
    echo "Usage: $0 phone|release|uml /absolute/artifact/directory" >&2
    exit 2
fi
variant=$1
output=$2
case "$output/" in "$repo/"*) echo 'Keep build artifacts outside the checkout' >&2; exit 2;; esac
if [[ "$variant" == release ]]; then
    : "${ANDROID_RELEASE_KEYSTORE_FILE:?Set the permanent release keystore path}"
    : "${ANDROID_RELEASE_KEYSTORE_PASSWORD:?Set the release keystore password}"
fi
mkdir -p "$output"
npm --prefix "$repo/web" ci
if [[ "$variant" == release ]]; then export CHISO_ANDROID_SOURCES=true; fi
bash "$repo/android/runtime/build.sh" "$output/image"
python3 "$repo/android/runtime/prepare.py" --rootfs "$output/image/rootfs.ext4.gz" --cache "$output/downloads"
if [[ "$variant" == uml ]]; then
    # Compatibility package is only used for development, never published.
    rm -f "$repo/android/app/build/outputs/apk/uml/app-uml.apk"
    "$repo/android/gradlew" -p "$repo/android" --no-daemon assembleUml lintUml
    cp "$repo/android/app/build/outputs/apk/uml/app-uml.apk" "$output/Chiso-android-uml.apk"
else
    metadata="$output/image/version.json"
    export CHISO_ANDROID_VERSION
    export CHISO_ANDROID_VERSION_CODE
    CHISO_ANDROID_VERSION=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$metadata")
    CHISO_ANDROID_VERSION_CODE=$(python3 "$repo/android/runtime/metadata.py" --version "$CHISO_ANDROID_VERSION" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version_code"])')
    export CHISO_ANDROID_SIGNED=false
    if [[ "$variant" == release ]]; then
        export CHISO_ANDROID_SIGNED=true
        mkdir -p "$output/package"
        cp "$output/image/sources/"* "$output/package/"
    fi
    bash "$repo/android/package-apk.sh" "$output/package"
fi
