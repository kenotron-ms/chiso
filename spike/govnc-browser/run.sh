#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
name=${CHISO_GOVNC_NAME:-chiso-govnc-prototype}
if [[ ${1:-} == stop ]]; then
  [[ $(docker inspect "$name" --format '{{index .Config.Labels "com.chiso.prototype"}}') == govnc-browser ]]
  docker rm -f "$name"
  exit
fi
work=${CHISO_GOVNC_ARTIFACTS:-"$HOME/artifacts/govnc-browser/run-$(date -u +%Y%m%d-%H%M%S)"}
[[ ! -e "$work/password" ]] || { echo 'Use a fresh artifact directory.' >&2; exit 1; }
if docker inspect "$name" >/dev/null 2>&1; then echo 'Prototype already exists; stop it before a fresh run.' >&2; exit 1; fi
mkdir -p "$work/public" "$work/novnc"
chmod 700 "$work"
curl --fail --location --retry 2 https://github.com/novnc/noVNC/archive/63107bd06d9e1f6136ff21aeda8cd62cbf0d433e.tar.gz -o "$work/novnc.tar.gz"
printf '%s  %s\n' 06dac239be3973ed79a00e357a68aab996e6ed2fd496ee2cc6e6a34020344ac9 "$work/novnc.tar.gz" | sha256sum -c -
tar -xzf "$work/novnc.tar.gz" --strip-components=1 -C "$work/novnc"
../../web/node_modules/.bin/esbuild "$work/novnc/core/rfb.js" --bundle --format=esm --minify --legal-comments=eof --outfile="$work/public/rfb.js"
cp *.html *.css client.js input.js cursor.js guacamole-keyboard.js THIRD_PARTY_NOTICES.txt "$work/public/"
cp "$work/novnc/LICENSE.txt" "$work/public/novnc-LICENSE.txt"
arch=$(docker info --format '{{.Architecture}}')
case "$arch" in x86_64) arch=amd64;; aarch64) arch=arm64;; *) echo 'Unsupported architecture' >&2; exit 1;; esac
CGO_ENABLED=0 GOOS=linux GOARCH="$arch" GOMAXPROCS=2 go build -o "$work/gateway" .
docker build --build-context "payload=$work" -t chiso-govnc-prototype:local .
umask 077
python3 - "$work" "${CHISO_GOVNC_PASSWORD_FILE:-}" <<'PY'
from pathlib import Path
import secrets,sys
p=Path(sys.argv[1]);password=Path(sys.argv[2]).read_text().strip() if sys.argv[2] else secrets.token_urlsafe(32)
assert len(password)>=24
(p/'password').write_text(password);(p/'room.env').write_text('PROTOTYPE_PASSWORD='+password+'\n')
PY
port=${CHISO_GOVNC_PORT:-18335}
docker run -d --name "$name" --label com.chiso.prototype=govnc-browser --cpus=4 --memory=2g --shm-size=4g \
  -p "127.0.0.1:$port:18900" --env-file "$work/room.env" chiso-govnc-prototype:local
ready=false
for n in {1..40}; do if curl --fail --max-time 2 -s "http://127.0.0.1:$port/health" >/dev/null; then ready=true; break; fi; sleep 1; done
[[ $ready == true ]] || { echo 'Prototype did not become ready.' >&2; exit 1; }
printf 'Viewer: http://127.0.0.1:%s/\nPassword file: %s/password\n' "$port" "$work"
