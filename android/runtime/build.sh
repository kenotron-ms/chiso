#!/usr/bin/env bash
# Build only inside a disposable Linux container; no Chiso process runs here.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
if [[ $# != 1 ]]; then echo "Usage: $0 /absolute/path/to/artifacts/image" >&2; exit 2; fi
output="$1"
[[ "$output" = /* ]] || { echo 'Output must be an absolute path outside the checkout' >&2; exit 2; }
case "$output/" in "$repo/"*) echo 'Keep generated disk images outside the checkout' >&2; exit 2;; esac
# Never embed a dist directory left over from an older checkout.
npm --prefix "$repo/web" run build
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
metadata=$(python3 "$repo/android/runtime/metadata.py" --version "${CHISO_ANDROID_VERSION:-}")
version=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])' <<< "$metadata")
revision=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["commit"])' <<< "$metadata")
python3 "$repo/android/runtime/build-context.py" | tar -x -C "$context"
docker build --platform linux/arm64 --target artifacts \
    --build-arg "CHISO_VERSION=$version" --build-arg "CHISO_COMMIT=$revision" \
    --build-arg "NPM_REGISTRY=${CHISO_ANDROID_NPM_REGISTRY:-https://registry.npmjs.org/}" \
    --output "type=local,dest=$output" "$context"

if [[ "${CHISO_ANDROID_SOURCES:-false}" == true ]]; then
    docker build --platform linux/arm64 --target source-artifacts \
        --build-arg "CHISO_VERSION=$version" --build-arg "CHISO_COMMIT=$revision" \
        --output "type=local,dest=$output/sources" "$context"
    python3 "$repo/android/runtime/collect-sources.py" --cache "$output/source-downloads" --output "$output/sources"
fi
