#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'Run this isolated native harness on a Mac.' >&2; exit 1; }
cd "$(dirname "$0")"
work=${CHISO_GOVNC_ARTIFACTS:-"$HOME/artifacts/wails-browser/run-$(date -u +%Y%m%d-%H%M%S)"}
[[ ! -e "$work/password" && ! -e "$work/native-tab" ]] || { echo 'Use a fresh artifact directory.' >&2; exit 1; }
./prepare-viewer.sh "$work"
CGO_CFLAGS=-mmacosx-version-min=13.0 CGO_LDFLAGS=-mmacosx-version-min=13.0 \
  go build -mod=readonly -modfile=wails.go.mod -tags wails_spike -o "$work/native-tab" .
umask 077
python3 - "$work/password" <<'PY'
from pathlib import Path
import secrets,sys
Path(sys.argv[1]).write_text(secrets.token_urlsafe(32))
PY
export PROTOTYPE_PORT=${CHISO_GOVNC_PORT:-18902}
export PROTOTYPE_CDP_PORT=${PROTOTYPE_CDP_PORT:-9339}
export PROTOTYPE_PUBLIC_DIR="$work/public"
export PROTOTYPE_PASSWORD
PROTOTYPE_PASSWORD=$(cat "$work/password")
printf 'Viewer: http://127.0.0.1:%s/\nPassword file: %s/password\n' "$PROTOTYPE_PORT" "$work"
exec "$work/native-tab"
