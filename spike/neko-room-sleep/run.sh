#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
name=chiso-neko-sleep-prototype
if [[ ${1:-} == stop ]]; then
  [[ $(docker inspect "$name" --format '{{index .Config.Labels "com.chiso.prototype"}}') == neko-sleep ]]
  docker rm -f "$name"
  exit
fi
if docker inspect "$name" >/dev/null 2>&1; then
  echo 'Prototype container already exists; use ./run.sh stop first.' >&2
  exit 1
fi
work=${CHISO_NEKO_ARTIFACTS:-"$HOME/artifacts/neko-sleep-prototype/run-$(date -u +%Y%m%d-%H%M%S)"}
media_ip=${CHISO_NEKO_MEDIA_IP:-127.0.0.1}
python3 - "$media_ip" <<'PYIP'
import ipaddress,sys
p=ipaddress.ip_address(sys.argv[1])
assert p.version==4 and not p.is_unspecified and not p.is_multicast, "Use a concrete local IPv4 address"
PYIP
mkdir -p "$work/public"
chmod 700 "$work"
npm ci --ignore-scripts --no-audit --no-fund
./node_modules/.bin/esbuild client.js --bundle --format=esm --minify --outfile="$work/public/client.js"
cp index.html style.css fixture.html THIRD_PARTY_NOTICES.txt "$work/public/"
arch=$(docker info --format '{{.Architecture}}')
case "$arch" in x86_64) arch=amd64;; aarch64) arch=arm64;; amd64|arm64) :;; *) echo 'Unsupported Docker architecture' >&2; exit 1;; esac
CGO_ENABLED=0 GOOS=linux GOARCH="$arch" GOMEMLIMIT=768MiB GOMAXPROCS=2 go build -o "$work/gateway" .
chmod 0755 "$work/gateway"
docker build --build-context "payload=$work" -t chiso-neko-sleep-prototype:local .
umask 077
python3 - "$work" "$media_ip" <<'PY'
import secrets,sys,pathlib
p=pathlib.Path(sys.argv[1]);password=secrets.token_urlsafe(32)
(p/'password').write_text(password)
(p/'room.env').write_text('\n'.join([
 'PROTOTYPE_PASSWORD='+password,
 'NEKO_MEMBER_MULTIUSER_USER_PASSWORD='+password,
 'NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD='+secrets.token_urlsafe(32),
 'NEKO_DESKTOP_SCREEN=1280x720@30',
 'NEKO_WEBRTC_UDPMUX=56000',
 'NEKO_WEBRTC_NAT1TO1='+sys.argv[2],
 'NEKO_WEBRTC_ICELITE=true',
 'NEKO_SERVER_PROXY=true',
])+'\n')
PY
docker run -d --name "$name" --label com.chiso.prototype=neko-sleep \
  --memory=2g --cpus=2 --shm-size=2g \
  -p 127.0.0.1:18314:18880 -p "$media_ip:56000:56000/udp" \
  --env-file "$work/room.env" chiso-neko-sleep-prototype:local
ready=false
for attempt in {1..30}; do
  if curl --max-time 2 -fsS http://127.0.0.1:18314/health >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ $ready != true ]]; then echo 'Prototype did not become healthy; inspect its container logs.' >&2; exit 1; fi
printf 'Viewer: http://127.0.0.1:18314\nRoom password file: %s/password\n' "$work"
