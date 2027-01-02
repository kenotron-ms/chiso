#!/usr/bin/env bash
# Native Chiso + Crush, with no Linux filesystem or JavaScript runtime.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
variant=${1:-phone}
output=${2:?Usage: build-native-apk.sh phone|release /absolute/output}
[[ "$output" == /* && ( "$variant" == phone || "$variant" == release ) ]] || exit 2
case "$output/" in "$repo/"*) echo 'Keep artifacts outside the checkout' >&2; exit 2;; esac
: "${ANDROID_HOME:?Set ANDROID_HOME}"
abi=${CHISO_ANDROID_NATIVE_ABI:-arm64-v8a}
case "$abi" in
    arm64-v8a) arch=arm64; target=aarch64-linux-android26 ;;
    x86_64) arch=amd64; target=x86_64-linux-android26 ;;
    *) echo 'Unsupported native ABI' >&2; exit 2 ;;
esac
ndk=${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/29.0.14206865}
cc="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/$target-clang"
[[ -x "$cc" ]] || { echo 'Install Android NDK 29.0.14206865'; exit 1; }
mkdir -p "$output"
version=${CHISO_ANDROID_VERSION:-0.0.1}
code=${CHISO_ANDROID_VERSION_CODE:-1}
# Build from saved source. Models and providers remain runtime choices.
if [[ "${CHISO_ANDROID_SKIP_WEB_BUILD:-0}" != 1 ]]; then npm --prefix "$repo/web" run build; fi
payload="$repo/android/app/build/native"
mkdir -p "$payload/jniLibs/$abi" "$payload/assets/native"
modfile=$(cd "$repo" && python3 native/crush/android-source.py "$payload/source")
CGO_ENABLED=1 GOOS=android GOARCH="$arch" CC="$cc" GOMAXPROCS=${GOMAXPROCS:-2} \
    go -C "$repo" build -p 2 -modfile="$modfile" -mod=mod -tags android_local -trimpath \
    -ldflags="-s -w -X main.version=$version" \
    -o "$payload/jniLibs/$abi/libchiso-native.so" ./cmd/chiso
cp "$repo/internal/browserautomation/automation.js" "$payload/assets/native/browser-automation.js"
cp "$repo/native/crush/upstream-LICENSE.md" "$payload/assets/native/crush-LICENSE.md"
CGO_ENABLED=1 GOOS=android GOARCH="$arch" CC="$cc" \
    python3 "$repo/native/crush/notices.py" "$modfile" "$payload/assets/native/third-party-notices.txt"
python3 - "$payload" "$abi" "$version" <<'PYMANIFEST'
import hashlib,json,pathlib,subprocess,sys
payload,abi,version=sys.argv[1:]
root=pathlib.Path(payload)
binary=root/'jniLibs'/abi/'libchiso-native.so'
manifest={'format':1,'version':version,'abi':abi,'goos':'android','crush_source':'04b3db339972b36d9362ae939139acea80457111',
          'commit':subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip(),
          'dirty':bool(subprocess.check_output(['git','status','--porcelain'],text=True)),
          'payload_sha256':hashlib.sha256(binary.read_bytes()).hexdigest(),'payload_bytes':binary.stat().st_size}
(root/'assets/native/manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
PYMANIFEST

if [[ "$variant" == release ]]; then
    : "${ANDROID_RELEASE_KEYSTORE_FILE:?Set release signing key}"
    : "${ANDROID_RELEASE_KEYSTORE_PASSWORD:?Set release signing password}"
    task=assembleRelease; apk=release/app-release.apk
else
    task=assembleNativePhone; apk=nativePhone/app-nativePhone.apk
fi
# Regenerate the final ZIP instead of retaining incremental-packager holes.
python3 - "$repo/android/app/build/outputs/apk/$apk" <<'PYCLEAN'
import pathlib,sys
output=pathlib.Path(sys.argv[1])
assert output.suffix=='.apk' and 'outputs/apk' in output.as_posix()
output.unlink(missing_ok=True)
PYCLEAN
"$repo/android/gradlew" -p "$repo/android" --no-daemon "$task" \
    -PchisoNative=true -PchisoNativeAbi="$abi" -PchisoVersion="$version" -PchisoVersionCode="$code"
cp "$repo/android/app/build/outputs/apk/$apk" "$output/Chiso-native-android-$abi.apk"
if [[ "$variant" == release ]]; then
 "$repo/android/gradlew" -p "$repo/android" --no-daemon "$task" -PchisoLegacyTransfer=true \
    -PchisoNative=true -PchisoNativeAbi="$abi" -PchisoVersion="$version" -PchisoVersionCode="$code"
 cp "$repo/android/app/build/outputs/apk/$apk" "$output/Chiso-transfer-from-legacy-native.apk"
fi
python3 - "$output/Chiso-native-android-$abi.apk" <<'PY'
import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names=z.namelist()
    assert any(n.endswith('/libchiso-native.so') for n in names)
    assert not any(n.startswith('assets/uml/') or n.endswith('.imgz') for n in names)
    import json,hashlib
    manifest=json.loads(z.read('assets/native/manifest.json'))
    binary=z.read('lib/'+manifest['abi']+'/libchiso-native.so')
    assert hashlib.sha256(binary).hexdigest()==manifest['payload_sha256']
    print('Verified native payload; no Linux images')
PY
(cd "$output" && sha256sum ./*.apk) > "$output/native-android-checksums.txt"
