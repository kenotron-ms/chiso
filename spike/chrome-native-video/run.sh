#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
name=chiso-native-video-prototype
if [[ ${1:-} == stop ]]; then
  [[ $(docker inspect "$name" --format '{{index .Config.Labels "com.chiso.prototype"}}') == native-video ]]
  docker rm -f "$name"
  exit
fi
if docker inspect "$name" >/dev/null 2>&1; then
  echo 'Prototype container already exists; use ./run.sh stop first.' >&2
  exit 1
fi
work=${CHISO_NATIVE_ARTIFACTS:-"$HOME/artifacts/native-video-prototype/run-$(date -u +%Y%m%d-%H%M%S)"}
mkdir -p "$work/public"
chmod 700 "$work"
cp index.html style.css client.js source.html "$work/public/"
arch=$(docker info --format '{{.Architecture}}')
case "$arch" in x86_64) arch=amd64;; aarch64) arch=arm64;; amd64|arm64) :;; *) echo 'Unsupported Docker architecture' >&2; exit 1;; esac
CGO_ENABLED=0 GOOS=linux GOARCH="$arch" GOMEMLIMIT=768MiB GOMAXPROCS=2 go build -o "$work/gateway" .
chmod 0755 "$work/gateway"
docker build --build-context "payload=$work" -t chiso-native-video-prototype:local .
umask 077
python3 - "$work" <<'PY'
import secrets,sys,pathlib
p=pathlib.Path(sys.argv[1]);password=secrets.token_urlsafe(32)
(p/'password').write_text(password)
(p/'room.env').write_text('PROTOTYPE_PASSWORD='+password+'\n')
PY
docker run -d --name "$name" --label com.chiso.prototype=native-video \
  --memory=2g --cpus=2 --shm-size=2g \
  -p 127.0.0.1:18315:18880 \
  -e PROTOTYPE_PUBLIC_ORIGIN="${PROTOTYPE_PUBLIC_ORIGIN:-}" \
  --env-file "$work/room.env" chiso-native-video-prototype:local
ready=false
for attempt in {1..30}; do
  if curl --max-time 2 -fsS http://127.0.0.1:18315/health >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ $ready != true ]]; then echo 'Prototype did not become healthy; inspect its container logs.' >&2; exit 1; fi
printf 'Viewer: http://127.0.0.1:18315\nRoom password file: %s/password\n' "$work"
