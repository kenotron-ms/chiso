"""Observe recovery in the real Mac app on a disposable CI runner."""

from datetime import datetime, timedelta
import json
import os
import re
import socket
import subprocess
import time


def verify_native_recovery(native, native_ready, select_chat, chat_dir, captures):
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise RuntimeError("Native sleep verification requires a disposable CI runner")
    result = {"scenario": "native Mac app, sessiond, scheduled sleep and wake"}
    destination = captures / "native-recovery.json"
    journal = chat_dir / "notifications.jsonl"

    def notifications():
        return [json.loads(line) for line in journal.read_text().splitlines()] if journal.exists() else []

    def command(args):
        try:
            completed = subprocess.run(args, capture_output=True, text=True, timeout=15)
            return {"code": completed.returncode, "stdout": completed.stdout, "stderr": completed.stderr}
        except subprocess.TimeoutExpired:
            return {"code": 124, "stdout": "", "stderr": "Observation timed out; inspect durable power state before any retry"}

    def chat_ready():
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if native_ready("has-control", "Chat options"):
                return
            time.sleep(0.2)
        raise AssertionError("Native chat did not paint after navigation")

    # The app opens a genuine shell through its normal Terminal control. No
    # installed service or host configuration is changed by this fixture.
    if native_ready("has-control", "Show sidebar"):
        native("press", "Show sidebar")
    select_chat("Browser control check")
    chat_ready()
    result["draftBefore"] = json.loads(native("state"))["draft"]
    result["notificationsBefore"] = notifications()
    native("press", "Terminal")
    runtime = chat_dir.parents[2] / "runtime"
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        candidates = list(runtime.glob("*/sessiond.sock"))
        if candidates and native_ready("has-control", "New pane"):
            with socket.socket(socket.AF_UNIX) as connection:
                connection.settimeout(1)
                connection.connect(str(candidates[0]))
            result["sessiondSocket"] = str(candidates[0])
            break
        time.sleep(0.2)
    else:
        raise AssertionError("Native Terminal did not establish a real sessiond shell")

    result["powerCapabilities"] = command(["pmset", "-g", "cap"])
    result["powerSettings"] = command(["pmset", "-g"])
    result["powerAssertions"] = command(["pmset", "-g", "assertions"])
    sleep_disabled = bool(re.search(r"(?m)^\s*SleepDisabled\s+1\s*$", result["powerSettings"]["stdout"]))
    wake = (datetime.now() + timedelta(seconds=45)).strftime("%m/%d/%y %H:%M:%S")
    result["scheduleWake"] = command(["sudo", "-n", "pmset", "schedule", "wakeorpoweron", wake])
    result.update(status="checking", scheduledWake=wake)
    destination.write_text(json.dumps(result, indent=2))
    print("Native recovery power probe:", json.dumps(result), flush=True)
    try:
        if result["scheduleWake"]["code"] != 0:
            result.update(status="BLOCKED", reason="Runner refused the scheduled wake required for an isolated sleep check")
        else:
            # Hosted images may explicitly disable sleep. This is an owned,
            # disposable runner; temporarily restore normal sleep only after
            # its wake is confirmed, then restore the original preference.
            if sleep_disabled:
                result["enableRunnerSleep"] = command(["sudo", "-n", "pmset", "-a", "disablesleep", "0"])
                result["powerSettingsAfterEnable"] = command(["pmset", "-g"])
            started = time.time()
            result["sleepRequest"] = command(["sudo", "-n", "pmset", "sleepnow"])
            effective_request = result["sleepRequest"]
            # Try the logged-in user's public power paths only after a
            # definite rejection. An accepted or uncertain request is never
            # replayed; its OS receipts remain the only success authority.
            if effective_request["code"] == 71:
                result["userSleepRequest"] = command(["pmset", "sleepnow"])
                effective_request = result["userSleepRequest"]
            if effective_request["code"] == 71:
                result["interactiveSleepRequest"] = command(["osascript", "-e", 'tell application "System Events" to sleep'])
                effective_request = result["interactiveSleepRequest"]
            deadline = started + 75
            relevant = []
            while time.time() < deadline:
                power_log = command(["pmset", "-g", "log"])
                result["powerLogQuery"] = {"code": power_log["code"], "stderr": power_log["stderr"]}
                relevant = []
                for line in power_log["stdout"].splitlines():
                    try:
                        at = datetime.strptime(line[:25], "%Y-%m-%d %H:%M:%S %z").timestamp()
                    except ValueError:
                        continue
                    if at >= started - 1 and any(word in line for word in ("Sleep", "Wake")):
                        relevant.append(line)
                if any("Entering Sleep state" in line for line in relevant) and any("Wake from" in line for line in relevant):
                    break
                if effective_request["code"] not in (0, 124):
                    break
                time.sleep(2)
            result["powerEvents"] = relevant
            result["elapsedSeconds"] = time.time() - started
            slept = any("Entering Sleep state" in line for line in relevant)
            woke = any("Wake from" in line for line in relevant)
            result.update(status="PASS" if slept and woke else "BLOCKED",
                          reason="Observed OS sleep/wake receipts" if slept and woke else "Runner did not produce OS sleep/wake receipts for the scheduled request")
    finally:
        if "enableRunnerSleep" in result:
            result["restoreRunnerSleepPreference"] = command(["sudo", "-n", "pmset", "-a", "disablesleep", "1"])
        if result["scheduleWake"]["code"] in (0, 124):
            result["scheduledState"] = command(["pmset", "-g", "sched"])
            result["cancelOwnWake"] = command(["sudo", "-n", "pmset", "schedule", "cancel", "wakeorpoweron", wake])
        select_chat("Browser control check")
        chat_ready()
        result["draftAfter"] = json.loads(native("state"))["draft"]
        result["notificationsAfter"] = notifications()
        before = {row["id"] for row in result["notificationsBefore"]}
        result["newAttention"] = [row for row in result["notificationsAfter"] if row["id"] not in before and not row.get("resolved")]
        subprocess.run(["screencapture", "-x", str(captures / "native-recovery.png")], check=True)
        destination.write_text(json.dumps(result, indent=2))
    if result["draftAfter"] != result["draftBefore"] or result["newAttention"]:
        raise AssertionError("Native recovery changed the draft or created attention; inspect native-recovery.json")
    print("Native recovery evidence:", json.dumps(result), flush=True)
