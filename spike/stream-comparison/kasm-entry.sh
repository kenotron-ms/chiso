#!/usr/bin/env bash
set -euo pipefail
export DISPLAY=:1
mkdir -p "$HOME/.vnc"
# Native Kasm authentication and TLS; credentials and certificates are runtime mounts.
printf '%s\n%s\n' "$(cat /run/spike/password)" "$(cat /run/spike/password)" | kasmvncpasswd -u viewer -w -r
Xkasmvnc :1 -geometry "${SPIKE_WIDTH:-1280}x${SPIKE_HEIGHT:-720}" -depth 24 -FrameRate 60 \
  -KasmPasswordFile "$HOME/.kasmpasswd" -sslOnly \
  -cert /run/spike/cert.pem -key /run/spike/key.pem \
  -websocketPort 8443 -httpd /usr/share/kasmvnc/www -disableBasicAuth 0 \
  -interface 0.0.0.0 -fakescreenfps 60 -SecurityTypes None &
vnc_pid=$!
trap 'kill "$vnc_pid" 2>/dev/null || true' EXIT
for n in {1..50}; do [[ -S /tmp/.X11-unix/X1 ]] && break; sleep .1; done
python3 /prototype/openbox-browser.py
openbox >/tmp/openbox.log 2>&1 &
python3 -m http.server 18881 --bind 127.0.0.1 --directory /prototype >/tmp/fixture.log 2>&1 &
chromium --no-sandbox --no-first-run --test-type --disable-dev-shm-usage --disable-sync \
  --user-data-dir=/tmp/spike-chromium --remote-debugging-port=9222 \
  --app=http://127.0.0.1:18881/source.html --start-maximized \
  --force-device-scale-factor="${SPIKE_DPR:-1}" >/tmp/chromium.log 2>&1 &
wait "$vnc_pid"
