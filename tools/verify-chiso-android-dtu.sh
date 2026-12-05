#!/usr/bin/env bash
# Full native/browser/sessiond rehearsal on a disposable Actions VM only.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || -z "${RUNNER_TEMP:-}" || -z "${ANDROID_AVD_HOME:-}" || "$ANDROID_AVD_HOME" != "$RUNNER_TEMP/"* ]]; then
  echo 'BLOCKED-Android-DTU-boundary: requires the task-owned disposable Actions emulator' >&2
  exit 2
fi
: "${CHISO_DTU_BINARY:?missing task binary}"
: "${CHISO_ANDROID_CANDIDATE_APK:?missing signed candidate}"
: "${CHISO_ANDROID_BASELINE_TAG:?missing baseline tag}"
work="$RUNNER_TEMP/chiso-android-dtu"
mkdir -p "$work"
serial=emulator-5580
adb="$ANDROID_HOME/platform-tools/adb"
emulator="$ANDROID_HOME/emulator/emulator"
cleanup() {
  "$adb" -s "$serial" emu kill >/dev/null 2>&1 || true
  systemctl --user stop chiso.service chiso-sessiond.service >/dev/null 2>&1 || true
}
trap cleanup EXIT
"$emulator" -avd chiso-migration -port 5580 -no-window -no-audio -no-snapshot \
  -no-boot-anim -gpu swiftshader_indirect > "$work/emulator.log" 2>&1 &
emulator_pid=$!
printf '%s\n' "$emulator_pid" > "$work/emulator.pid"
timeout 180 "$adb" -s "$serial" wait-for-device
for _ in $(seq 1 90); do
  if [[ "$("$adb" -s "$serial" shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; then break; fi
  kill -0 "$emulator_pid"
  sleep 2
done
[[ "$("$adb" -s "$serial" shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
"$adb" -s "$serial" root
"$adb" -s "$serial" wait-for-device
"$adb" -s "$serial" reverse tcp:8340 tcp:8340
"$adb" -s "$serial" shell wm dismiss-keyguard
sudo loginctl enable-linger "$USER"
sudo systemctl start "user@$(id -u).service"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
"$CHISO_DTU_BINARY" install --addr 127.0.0.1:8340
for _ in $(seq 1 90); do
  if curl -fsS http://127.0.0.1:8340/api/health >/dev/null; then break; fi
  sleep 2
done
curl -fsS http://127.0.0.1:8340/api/health > "$work/host-health.json"
systemctl --user is-active --quiet chiso.service chiso-sessiond.service
export CHISO_ANDROID_DTU_WORK="$work"
export CHISO_ANDROID_DTU_SERIAL="$serial"
python3 tools/verify-chiso-android-upgrade.py
