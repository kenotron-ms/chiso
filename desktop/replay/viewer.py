"""Exercise the native socket through a fresh dev-local and shared browser on Mac CI."""
import errno
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import socketserver
import subprocess
import threading
import time
import urllib.request
import re
from http.server import BaseHTTPRequestHandler


def observe(socket_path, captures, focus_helper, start_native):
    assert os.uname().sysname == "Darwin" and os.environ.get("GITHUB_ACTIONS") == "true"
    run = f"mv-{os.environ['GITHUB_RUN_ID']}-{os.environ['GITHUB_RUN_ATTEMPT']}"
    if os.environ.get("REPLAY_MOTION_CASE"):
        case = int(os.environ["REPLAY_MOTION_CASE"])
        assert 1 <= case <= 3
        run += f"-r{case}"
    runtime = Path("/tmp") / ("chiso-" + run)
    assert not runtime.exists()
    # A previous fresh fixture may have just closed its loopback connections.
    # Check exclusivity and allow the owned listener time to relinquish the port.
    deadline = time.monotonic() + 60
    while True:
        with socket.socket() as port_check:
            port_check.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                port_check.bind(("127.0.0.1", 8341))
                port_check.listen(1)
                break
            except OSError as error:
                if error.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
                    raise
        time.sleep(0.5)

    # Count requests at the native IPC boundary. Forward the complete original
    # scoped command, including its session ID, without supplying any tab data.
    ticks = captures / "snapshot-requests.txt"
    ticks.touch()
    class Relay(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
            if body and json.loads(body).get("action") == "screenshot":
                with ticks.open("a") as f:
                    f.write(f"{time.monotonic()}\n")
            if self.path == "/viewer":
                cmd = json.loads(body)
                # Preserve event ordering evidence without recording capture leases.
                with (captures / "viewer-input.jsonl").open("a") as f:
                    print(json.dumps({k: cmd.get(k) for k in ("action","viewer","generation","x","y")}), file=f)
            upstream = http.client.HTTPConnection("localhost", timeout=20)
            upstream.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                upstream.sock.connect(str(socket_path))
                upstream.request("POST", self.path, body, {"Content-Type": "application/json"})
                response = upstream.getresponse()
                if self.path.startswith("/capture?") and response.status == 200:
                    try:
                        self.send_response(200)
                        self.send_header("Connection", "close")
                        self.end_headers()
                        # Downstream's open request holds the native presentation.
                        self.connection.recv(1)
                    finally:
                        response.close()
                    return
                data = response.read()
                self.send_response(response.status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            finally:
                upstream.close()

        def log_message(self, *_args):
            pass

    class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True

    socket_path.parent.mkdir(parents=True,exist_ok=True)
    relay_path = socket_path.parent / "observe.sock"
    with Server(str(relay_path), Relay) as relay:
        os.chmod(relay_path, 0o600)
        threading.Thread(target=relay.serve_forever, daemon=True).start()
        env = {**os.environ, "TMPDIR": "/tmp", "REPLAY_NAME": run, "REPLAY_FOCUS_HELPER": str(focus_helper),
               "REPLAY_OUTPUT": str(captures),
               "CHISO_BROWSER_CONTROL_SOCKET": str(relay_path),
               "GOCACHE": subprocess.check_output(["go","env","GOCACHE"],text=True).strip(),
               "CHISO_SDK_CHAT_SIDECAR": str(Path("desktop/replay/inference.mjs").resolve()),
               "CHISO_CLAUDE_COMMAND": str(Path("sdk-chat/node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64/claude").resolve()),
               "ANTHROPIC_API_KEY": "fixture-only", "CHISO_DISABLE_UPDATE_CHECK": "1",
               "CHISO_CHROMIUM_EXECUTABLE": "/missing-chromium-for-capability-probe",
               "CHISO_BROWSER_DIR": str(runtime.parent / (run + "-pool")),
               "CHISO_BROWSER_ARTIFACTS": str(runtime.parent / (run + "-leases")),
               "REPLAY_BUILD_STAMP": Path("web/dist/build.stamp").read_text().strip()}
        service = ["node", "web/scripts/browser/control.mjs"]
        subprocess.run([*service, "start"], check=True, env=env)
        with (captures / "dev-local.log").open("w") as log:
            dev = subprocess.Popen(["make", "dev-local", "DEV_LOCAL_NAME="+run,
                                    "DEV_LOCAL_ADDR=127.0.0.1:8341", "AIR=desktop/replay/start-air.sh"],
                                   env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                for _ in range(420):
                    if list(runtime.glob("*/server.url")):
                        break
                    if dev.poll() is not None:
                        raise RuntimeError("dev-local exited")
                    time.sleep(1)
                else:
                    raise RuntimeError("dev-local readiness timeout")
                url = 'http://127.0.0.1:8341/api/sdk-chats'
                for _ in range(100):
                    try:
                        with urllib.request.urlopen(url, timeout=2):
                            break
                    except OSError:
                        time.sleep(.2)
                subprocess.run(["node","desktop/replay/owner.mjs"],check=True,env=env,timeout=60)
                owner = (captures / "owner.txt").read_text().strip()
                assert re.fullmatch("[a-f0-9]{32}",owner)
                start_native(owner)
                env["REPLAY_OWNER_CHAT"] = owner
                subprocess.run(["node", "desktop/replay/viewer.mjs"], check=True, env=env, timeout=180)
            finally:
                subprocess.run([*service, "drain"], env=env, check=True)
                if dev.poll() is None:
                    os.killpg(dev.pid, signal.SIGINT)
                    dev.wait(timeout=35)
                relay.shutdown()
