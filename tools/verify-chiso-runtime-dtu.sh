#!/usr/bin/env bash
# Never execute on a workstation. This installs services and uses a fresh VM's
# own account password for the real PAM/browser continuity rehearsal.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || -z "${RUNNER_TEMP:-}" ]]; then
  echo 'BLOCKED-runtime-DTU-boundary: requires a disposable Actions VM' >&2
  exit 2
fi
sudo loginctl enable-linger "$USER"
sudo systemctl start "user@$(id -u).service"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
for _ in $(seq 1 30); do
  if systemctl --user show-environment >/dev/null 2>&1; then break; fi
  sleep 1
done
systemctl --user show-environment >/dev/null
python3 tools/verify-chiso-runtime-migration.py
