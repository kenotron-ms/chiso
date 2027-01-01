#!/usr/bin/env bash
set -euo pipefail
exec chromium-browser --no-sandbox --no-first-run --test-type --disable-sync \
  --user-data-dir=/tmp/spike-chromium --remote-debugging-port=9222 \
  --ozone-platform=wayland --disable-gpu --disable-dev-shm-usage \
  --app=file:///prototype/source.html --start-fullscreen \
  --force-device-scale-factor="${SPIKE_DPR:-1}" > /tmp/browser.log 2>&1
