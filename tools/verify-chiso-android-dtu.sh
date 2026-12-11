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
# Freeze external fixture inputs. GMS first-boot module updates were observed
# killing the signed app through its FontsProvider dependency during a run.
# These rules apply only INSIDE this task-owned emulator. Keep loopback and
# the emulator's host bridge available for real ADB/HTTP/WebSocket traffic.
for netfilter in iptables ip6tables; do
  "$adb" -s "$serial" shell "$netfilter" -w 5 -N CHISO190
done
"$adb" -s "$serial" shell iptables -w 5 -A CHISO190 -d 127.0.0.0/8 -j RETURN
"$adb" -s "$serial" shell iptables -w 5 -A CHISO190 -d 10.0.2.0/24 -j RETURN
"$adb" -s "$serial" shell iptables -w 5 -A CHISO190 -j REJECT
"$adb" -s "$serial" shell ip6tables -w 5 -A CHISO190 -d ::1/128 -j RETURN
"$adb" -s "$serial" shell ip6tables -w 5 -A CHISO190 -d fe80::/10 -j RETURN
"$adb" -s "$serial" shell ip6tables -w 5 -A CHISO190 -j REJECT
for netfilter in iptables ip6tables; do
  "$adb" -s "$serial" shell "$netfilter" -w 5 -I OUTPUT 1 -j CHISO190
  "$adb" -s "$serial" shell "$netfilter" -S CHISO190 >> "$work/device-egress.txt"
done
gms_previous=
gms_stable=0
for attempt in $(seq 1 90); do
  gms_current=$("$adb" -s "$serial" shell pidof com.google.android.gms.persistent | tr -d '\r' || true)
  printf '%s pid=%s\n' "$attempt" "$gms_current" >> "$work/provider-stability.log"
  if [[ "$gms_current" == "$gms_previous" ]]; then gms_stable=$((gms_stable+1)); else gms_stable=0; fi
  gms_previous=$gms_current
  if (( gms_stable >= 23 )); then break; fi
  sleep 2
done
if (( gms_stable < 23 )); then
  echo 'FAIL-Android-fixture-provider-unstable: GMS never remained stable for 46 seconds' >&2
  exit 1
fi
"$adb" -s "$serial" reverse tcp:8340 tcp:8340
"$adb" -s "$serial" shell wm dismiss-keyguard
sudo loginctl enable-linger "$USER"
sudo systemctl start "user@$(id -u).service"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
# A focused blinking terminal can prevent the platform dump command from finding
# an idle accessibility tree. Use the application's normal visual preference.
fixture_config="${XDG_CONFIG_HOME:-$HOME/.config}/chiso/config.toml"
if [[ -e "$fixture_config" ]]; then
  echo 'FAIL-Android-fixture-config-not-fresh' >&2
  exit 1
fi
install -d -m 700 "$(dirname "$fixture_config")"
printf '[terminal]\ncursor_blink = false\n' > "$fixture_config"
# A real, completed chat exercises cached content and the Activity popover
# without depending on an installed or authenticated model provider.
python3 - <<'PY'
import datetime,json,os
from pathlib import Path
root=Path(os.environ.get('XDG_DATA_HOME',str(Path.home()/'.local/share')))/'chiso/sdk-chat'
root.mkdir(parents=True,exist_ok=True)
chat='22000000000000000000000000000013'
now=datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
(root/(chat+'.json')).write_text(json.dumps({'id':chat,'nativeOwned':True,'title':'Android draft recovery','harness':'codex','state':'ready','createdAt':now,'updatedAt':now,'lastTurnOutcome':'completed'}))
events=[{'type':'input.accepted','kind':'user','source':'browser','inputId':'android-fixture-input','text':'Keep this Android recovery note.'},{'type':'assistant.delta','text':'Android recovery content comes from the live server.'},{'type':'turn.completed','inputIds':['android-fixture-input']}]
(root/(chat+'.ndjson')).write_text(''.join(json.dumps({'id':'android-event-'+str(i),'sessionId':chat,'harness':'codex','generationId':'android-fixture-generation','at':now,**event})+'\n'for i,event in enumerate(events)))
PY
"$CHISO_DTU_BINARY" install --addr 127.0.0.1:8340
for _ in $(seq 1 90); do
  if curl -fsS http://127.0.0.1:8340/api/health >/dev/null; then break; fi
  sleep 2
done
curl -fsS http://127.0.0.1:8340/api/health > "$work/host-health.json"
curl -fsS http://127.0.0.1:8340/api/config > "$work/host-config.json"
python3 - "$work/host-config.json" <<'PY'
import json,sys
config=json.load(open(sys.argv[1]))
if config.get('terminal',{}).get('cursor_blink') is not False:
    raise SystemExit('FAIL-Android-fixture-cursor-preference-not-applied')
PY
systemctl --user is-active --quiet chiso.service chiso-sessiond.service
export CHISO_ANDROID_DTU_WORK="$work"
export CHISO_ANDROID_DTU_SERIAL="$serial"
python3 tools/verify-chiso-android-upgrade.py
