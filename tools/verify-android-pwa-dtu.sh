#!/usr/bin/env bash
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || -z "${RUNNER_TEMP:-}" || "${ANDROID_AVD_HOME:-}" != "$RUNNER_TEMP/"* ]]; then
  echo 'BLOCKED-Android-PWA-boundary: requires the task-owned disposable Actions emulator' >&2
  exit 2
fi
: "${CHISO_ANDROID_PWA_HOST:?missing task binary}"
task_pwa_work="$RUNNER_TEMP/chiso-android-pwa"
mkdir -p "$task_pwa_work"
task_pwa_adb="$ANDROID_HOME/platform-tools/adb"
task_pwa_serial=emulator-5582
if "$task_pwa_adb" devices | grep -q '^emulator-5582[[:space:]]'; then
  echo 'FAIL-Android-PWA-fixture-not-fresh: emulator identity already exists' >&2
  exit 1
fi
task_pwa_installed=false
cleanup() {
  "$task_pwa_adb" -s "$task_pwa_serial" emu kill >/dev/null 2>&1 || true
  if [[ "$task_pwa_installed" == true ]]; then
    systemctl --user stop chiso.service chiso-sessiond.service >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
"$ANDROID_HOME/emulator/emulator" -avd chiso-pwa -port 5582 -no-window -no-audio -no-snapshot \
  -no-boot-anim -gpu swiftshader_indirect -memory 3072 > "$task_pwa_work/emulator.log" 2>&1 &
task_pwa_emulator_pid=$!
timeout 180 "$task_pwa_adb" -s "$task_pwa_serial" wait-for-device
for _ in $(seq 1 120); do
  if [[ "$("$task_pwa_adb" -s "$task_pwa_serial" shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; then break; fi
  kill -0 "$task_pwa_emulator_pid"
  sleep 2
done
[[ "$("$task_pwa_adb" -s "$task_pwa_serial" shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
"$task_pwa_adb" -s "$task_pwa_serial" reverse tcp:8340 tcp:8340
"$task_pwa_adb" -s "$task_pwa_serial" shell wm dismiss-keyguard
"$task_pwa_adb" -s "$task_pwa_serial" shell settings put secure user_setup_complete 1
"$task_pwa_adb" -s "$task_pwa_serial" shell settings put global device_provisioned 1
if ! "$task_pwa_adb" -s "$task_pwa_serial" shell pm path com.android.chrome > "$task_pwa_work/chrome-package.txt"; then
  echo 'BLOCKED-Android-PWA-Chrome: selected image has no Chrome' >&2
  exit 1
fi
grep -q '^package:' "$task_pwa_work/chrome-package.txt" || { echo 'BLOCKED-Android-PWA-Chrome: image has no Chrome'; exit 1; }
"$task_pwa_adb" -s "$task_pwa_serial" shell dumpsys package com.android.chrome > "$task_pwa_work/chrome-package-state.txt"
sudo loginctl enable-linger "$USER"
sudo systemctl start "user@$(id -u).service"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
if systemctl --user cat chiso.service >/dev/null 2>&1; then
  echo 'FAIL-Android-PWA-fixture-not-fresh: service already exists' >&2
  exit 1
fi
task_pwa_config="${XDG_CONFIG_HOME:-$HOME/.config}/chiso/config.toml"
[[ ! -e "$task_pwa_config" ]]
install -d -m 700 "$(dirname "$task_pwa_config")"
printf '[terminal]\ncursor_blink = false\n' > "$task_pwa_config"
python3 - <<'PY'
import datetime,json,os
from pathlib import Path
root=Path(os.environ.get('XDG_DATA_HOME',str(Path.home()/'.local/share')))/'chiso/sdk-chat'
root.mkdir(parents=True,exist_ok=True)
chat='22000000000000000000000000000021'
now=datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
(root/(chat+'.json')).write_text(json.dumps({'id':chat,'nativeOwned':True,'title':'Android PWA recovery','harness':'codex','state':'ready','createdAt':now,'updatedAt':now,'lastTurnOutcome':'completed'}))
events=[{'type':'input.accepted','kind':'user','source':'browser','inputId':'android-pwa-fixture-input','text':'Keep these PWA recovery notes.'},{'type':'assistant.delta','text':'Android Chrome PWA recovery notes come from the live server.'},{'type':'turn.completed','inputIds':['android-pwa-fixture-input']}]
(root/(chat+'.ndjson')).write_text(''.join(json.dumps({'id':'pwa-event-'+str(i),'sessionId':chat,'harness':'codex','generationId':'android-pwa-fixture-generation','at':now,**event})+'\n'for i,event in enumerate(events)))
PY
task_pwa_installed=true
"$CHISO_ANDROID_PWA_HOST" install --addr 127.0.0.1:8340
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8340/api/health > "$task_pwa_work/host-health.json"; then break; fi
  sleep 2
done
curl -fsS http://127.0.0.1:8340/api/health > "$task_pwa_work/host-health.json"
export CHISO_ANDROID_PWA_WORK="$task_pwa_work"
export CHISO_ANDROID_PWA_SERIAL="$task_pwa_serial"
node web/scripts/verify-android-pwa.mjs
