#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:?Use kasm or wolf}
case "$mode" in kasm|wolf) :;; *) echo 'Use kasm or wolf' >&2; exit 1;; esac
name=${SPIKE_NAME:-chiso-spike-$mode}
if [[ ${2:-} == stop ]]; then
  [[ $(docker inspect "$name" --format '{{index .Config.Labels "com.chiso.prototype"}}') == "$mode" ]]
  docker rm -f "$name"
  exit
fi
if docker inspect "$name" >/dev/null 2>&1; then echo 'Room already exists; stop it before a fresh run.' >&2; exit 1; fi
[[ $(docker info --format '{{.Architecture}}') == x86_64 ]] || { echo 'Pinned comparison payloads are amd64.' >&2; exit 1; }
work=${SPIKE_ARTIFACTS:-"$HOME/artifacts/stream-comparison/$mode-$(date -u +%Y%m%d-%H%M%S)"}
if [[ -e "$work/runtime/password" ]]; then echo 'Use a fresh SPIKE_ARTIFACTS directory.' >&2; exit 1; fi
mkdir -p "$work/payload" "$work/runtime"
chmod 700 "$work"
chmod 755 "$work/runtime"
umask 077
python3 - "$work/runtime/password" "${SPIKE_PASSWORD_FILE:-}" <<'PY'
import pathlib,secrets,sys
password=pathlib.Path(sys.argv[2]).read_text().strip() if sys.argv[2] else secrets.token_urlsafe(24)
assert len(password)>=24
p=pathlib.Path(sys.argv[1]);p.write_text(password);p.chmod(0o644)
PY
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOMAXPROCS=2 go build -o "$work/payload/inspect" ./cmd/inspect
if [[ $mode == kasm ]]; then
  url=https://github.com/kasmtech/KasmVNC/releases/download/v1.5.2/kasmvncserver_debian_trixie_1.5.2_amd64.deb
  curl --fail --location --retry 2 "$url" -o "$work/payload/kasm.deb"
  printf '%s  %s\n' 6ed957163275088a5ce52b525f82f145014e3289699d576ce26745a4249407f8 "$work/payload/kasm.deb" | sha256sum -c -
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/runtime/key.pem" -out "$work/runtime/cert.pem" -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1
  chmod 644 "$work/runtime/key.pem" "$work/runtime/cert.pem"
  docker build -f Dockerfile.kasm --build-context "payload=$work/payload" --build-context fixture=../chrome-live-webrtc -t chiso-kasm-spike:local .
  port=${SPIKE_PORT:-18321}
  docker run -d --name "$name" --label com.chiso.prototype=kasm --cpus=4 --memory=2g --shm-size=4g --tmpfs /tmp:rw,size=512m \
    -e "SPIKE_DPR=${SPIKE_DPR:-1}" -e "SPIKE_WIDTH=${SPIKE_WIDTH:-1280}" -e "SPIKE_HEIGHT=${SPIKE_HEIGHT:-720}" \
    -p "127.0.0.1:$port:8443" --mount "type=bind,src=$work/runtime,dst=/run/spike,readonly" chiso-kasm-spike:local
  ready=false
  for n in {1..40}; do
    status=$(curl --cacert "$work/runtime/cert.pem" --max-time 2 -s -o /dev/null -w '%{http_code}' "https://localhost:$port/" || true)
    if [[ $status == 401 ]]; then ready=true; break; fi
    sleep 1
  done
  [[ $ready == true ]] || { echo 'Kasm did not become ready.' >&2; exit 1; }
  printf 'TLS viewer: https://localhost:%s/\nOrigin CA: %s/runtime/cert.pem\n' "$port" "$work"
else
  media_ip=${SPIKE_MEDIA_IP:-127.0.0.1}
  media_base=${SPIKE_UDP_BASE:-56400}
  media_end=$((media_base+10))
  curl --fail --location --retry 2 https://github.com/MrCreativ3001/moonlight-web-stream/releases/download/v3.1.1/moonlight-web-x86_64-unknown-linux-gnu.tar.gz -o "$work/payload/moonlight.tar.gz"
  printf '%s  %s\n' 06c9a914ff2a0e5ad4dd53c590d388d7113b8c4901e62e7078e43e8741746335 "$work/payload/moonlight.tar.gz" | sha256sum -c -
  mkdir "$work/payload/package"
  tar -xzf "$work/payload/moonlight.tar.gz" --strip-components=1 -C "$work/payload/package"
  docker build -f Dockerfile.wolf --build-context "payload=$work/payload" --build-context fixture=../chrome-live-webrtc -t chiso-wolf-spike:local .
  port=${SPIKE_PORT:-18323}
  docker run -d --name "$name" --label com.chiso.prototype=wolf --cpus=4 --memory=4g --shm-size=4g \
    -p "127.0.0.1:$port:8080" -p "$media_ip:$media_base-$media_end:$media_base-$media_end/udp" \
    --mount "type=bind,src=$work/runtime,dst=/etc/wolf" \
    -e "SPIKE_DPR=${SPIKE_DPR:-1}" -e WOLF_RENDER_NODE=software -e WOLF_ENCODER_NODE=software -e WOLF_USE_ZERO_COPY=FALSE chiso-wolf-spike:local
  for n in {1..40}; do docker exec "$name" test -s /etc/wolf/cfg/config.toml && break; sleep 1; done
  docker exec "$name" supervisorctl stop wolf
  docker exec -i "$name" python3 <<'PY'
from pathlib import Path
import tomllib,json
p=Path('/etc/wolf/cfg/config.toml');s=p.read_text();d=tomllib.loads(s)
tail=s[s.index('[gstreamer]'):]
header='uuid='+json.dumps(d['uuid'])+'\nhostname="Chiso CPU browser"\nconfig_version=7\npaired_clients=[]\n'
app='''[[profiles]]
id="moonlight-profile-id"
[[profiles.apps]]
title="Chromium"
start_virtual_compositor=true
[profiles.apps.video]
video_params="videoconvertscale ! video/x-raw,format=I420,width={width},height={height},framerate={fps}/1"
[profiles.apps.runner]
type="process"
run_cmd="/prototype/browser.sh"
'''
p.write_text(header+app+tail)
PY
  docker exec "$name" supervisorctl start wolf
  docker exec -w /opt/moonlight "$name" ./web-server --config-path config.json --bind-address 0.0.0.0:8080 --webrtc-port-range "$media_base:$media_end" --webrtc-nat-1to1-host "$media_ip" --disable-default-webrtc-ice-servers config generate
  docker exec -d -w /opt/moonlight "$name" sh -c 'exec ./web-server --config-path config.json > /tmp/moonlight.log 2>&1'
  ready=false
  for n in {1..40}; do if curl --fail --max-time 2 -s "http://127.0.0.1:$port/" >/dev/null; then ready=true; break; fi; sleep 1; done
  [[ $ready == true ]] || { echo 'Moonlight did not become ready.' >&2; exit 1; }
  python3 bootstrap-wolf.py --base "http://127.0.0.1:$port" --container "$name" --password-file "$work/runtime/password"
  printf 'Viewer: http://127.0.0.1:%s/\n' "$port"
fi
printf 'Username: viewer\nPassword file: %s/runtime/password\n' "$work"
