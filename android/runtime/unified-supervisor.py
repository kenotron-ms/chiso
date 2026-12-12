#!/usr/bin/python3
"""Own Unified's foreground host inside the app's private Linux guest."""
import fcntl
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import shutil
import signal
import subprocess
import threading
import urllib.error
import urllib.request


def executable(home):
    legacy = shutil.which("amplifier-unified")
    candidates = [legacy, str(home / ".local/bin/amplifier-unified")]
    for value in candidates:
        if value and Path(value).is_file() and os.access(value, os.X_OK):
            return value
    for value in [str(home / ".local/bin/amplifier"), shutil.which("amplifier")]:
        if not value:
            continue
        path = Path(value)
        if path.is_file() and os.access(path, os.X_OK) and path.resolve().parent.parent.name == "amplifier-unified":
            return value
    return None


def available(data):
    try:
        token = (data / "config/auth/control-token").read_text().strip()
        if not token:
            return False
        request = urllib.request.Request("http://127.0.0.1:8941/api/state", headers={"Authorization": "Bearer " + token})
        with urllib.request.urlopen(request, timeout=2) as response:
            return response.status == 200
    except (OSError, urllib.error.URLError):
        return False


def main():
    os.umask(0o077)
    home = Path.home()
    state = Path(os.environ.get("XDG_DATA_HOME", home / ".local/share")) / "chiso/sdk-chat/unified"
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    runtime = Path(os.environ.get("XDG_RUNTIME_DIR", "/run/chiso"))
    with (runtime / "unified-supervisor.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        logger = logging.getLogger("chiso-unified")
        logger.setLevel(logging.INFO)
        handler = RotatingFileHandler(state / "host.log", maxBytes=1024 * 1024, backupCount=1)
        logger.addHandler(handler)
        stopping = threading.Event()
        signal.signal(signal.SIGTERM, lambda *_: stopping.set())
        signal.signal(signal.SIGINT, lambda *_: stopping.set())
        child = None

        def output(process):
            with process.stdout:
                for line in process.stdout:
                    logger.info("%s", line.rstrip())

        try:
            while not stopping.is_set():
                if child is not None:
                    if child.poll() is None:
                        stopping.wait(.5)
                        continue
                    logger.warning("Unified host exited with status %s", child.returncode)
                    child = None
                    if stopping.wait(10):
                        break
                if not (state / "local-host-requested").is_file():
                    stopping.wait(.5)
                    continue
                data = home / ".amplifier-unified"
                if available(data):
                    # An already running host is not ours to terminate.
                    stopping.wait(2)
                    continue
                command = executable(home)
                if command is None:
                    stopping.wait(2)
                    continue
                try:
                    child = subprocess.Popen(
                        [command, "--host", "127.0.0.1", "--port", "8941", "--data-dir", str(data), "--no-open", "serve"],
                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                        text=True, bufsize=1, start_new_session=True,
                    )
                    threading.Thread(target=output, args=(child,), daemon=True).start()
                except OSError as error:
                    logger.error("Could not start Unified: %s", error)
                    stopping.wait(10)
        finally:
            if child is not None and child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            handler.close()


if __name__ == "__main__":
    main()
