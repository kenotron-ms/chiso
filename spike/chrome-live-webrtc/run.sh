#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
name=${CHISO_LIVE_NAME:-chiso-live-webrtc-prototype}
http_port=${CHISO_LIVE_PORT:-18316}
fps=${CHISO_LIVE_FPS:-30}
case "$fps" in 30|60) :;; *) echo "Use 30 or 60 fps" >&2; exit 1;; esac
media_base=${CHISO_LIVE_UDP_BASE:-56100}
media_end=$((media_base+10))
if [[ ${1:-} == stop ]]; then
  [[ $(docker inspect "$name" --format '{{index .Config.Labels "com.chiso.prototype"}}') == live-webrtc ]]
  docker rm -f "$name"
  exit
fi
if docker inspect "$name" >/dev/null 2>&1; then
  echo 'Prototype container already exists; use ./run.sh stop first.' >&2
  exit 1
fi
work=${CHISO_LIVE_ARTIFACTS:-"$HOME/artifacts/live-webrtc-prototype/run-$(date -u +%Y%m%d-%H%M%S)"}
media_ip=${CHISO_LIVE_MEDIA_IP:-127.0.0.1}
python3 - "$media_ip" <<'PYIP'
import ipaddress,sys
p=ipaddress.ip_address(sys.argv[1]);assert p.version==4 and not p.is_unspecified and not p.is_multicast
PYIP
mkdir -p "$work/public"
chmod 700 "$work"
cp index.html style.css client.js source.html producer.html producer.js cursor.js input.js guacamole-keyboard.js THIRD_PARTY_NOTICES.txt "$work/public/"
arch=$(docker info --format '{{.Architecture}}')
case "$arch" in x86_64) arch=amd64;; aarch64) arch=arm64;; amd64|arm64) :;; *) echo 'Unsupported Docker architecture' >&2; exit 1;; esac
CGO_ENABLED=0 GOOS=linux GOARCH="$arch" GOMEMLIMIT=768MiB GOMAXPROCS=2 go build -o "$work/gateway" .
chmod 0755 "$work/gateway"
docker build --build-context "payload=$work" -t chiso-live-webrtc-prototype:local .
umask 077
python3 - "$work" "$media_ip" "$media_base" "$fps" <<'PY'
import secrets,sys,pathlib
p=pathlib.Path(sys.argv[1]);password=secrets.token_urlsafe(32)
(p/'password').write_text(password)
(p/'room.env').write_text('PROTOTYPE_PASSWORD='+password+'\nPROTOTYPE_MEDIA_IP='+sys.argv[2]+'\nPROTOTYPE_PUBLIC_UDP_BASE='+sys.argv[3]+'\nPROTOTYPE_FPS='+sys.argv[4]+'\n')
PY
docker run -d --name "$name" --label com.chiso.prototype=live-webrtc \
  --memory=2g --cpus=4 --shm-size=4g \
  -p 127.0.0.1:$http_port:18880 -p "$media_ip:$media_base-$media_end:56100-56110/udp" \
  -e PROTOTYPE_PUBLIC_ORIGIN="${PROTOTYPE_PUBLIC_ORIGIN:-}" \
  --env-file "$work/room.env" chiso-live-webrtc-prototype:local
ready=false
for attempt in {1..30}; do
  if curl --max-time 2 -fsS "http://127.0.0.1:$http_port/health" >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ $ready != true ]]; then echo 'Prototype did not become healthy; inspect its container logs.' >&2; exit 1; fi
printf 'Viewer: http://127.0.0.1:%s\nRoom password file: %s/password\n' "$http_port" "$work"
