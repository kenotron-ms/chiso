#!/usr/bin/env python3
"""Exercise the signed Mac app's native browser on a disposable CI runner."""

import base64
import http.server
import json
import os
import shutil
from pathlib import Path
import subprocess
import tempfile
import threading
import time


if os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("This check runs only on a disposable GitHub Actions Mac runner")


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        page = b'''<!doctype html><title>Native browser check</title><style>body { min-height: 1800px; }</style>
<label for="name">Name</label><input id="name">
<button id="show" onclick="document.getElementById('status').textContent = document.getElementById('name').value">Show name</button>
<p id="status">Waiting</p><p id="focus"></p><p id="motion"></p><p id="key"></p><p id="scroll"></p>
<script>
const input = document.getElementById('name');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
function motionPreference() {
  document.getElementById('motion').textContent = 'Reduced motion: ' + motion.matches;
}
motion.addEventListener('change', motionPreference);
motionPreference();
addEventListener('scroll', () => {
  if (scrollY > 0) document.getElementById('scroll').textContent = 'Browser scrolled';
});
input.addEventListener('keydown', event => {
  document.getElementById('key').textContent = 'Browser key: ' + event.key;
});
input.addEventListener('input', () => {
  document.getElementById('focus').textContent =
    'Browser focus: ' + (document.activeElement === input) + ', value: ' + input.value;
});
</script>'''
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page)))
        self.end_headers()
        self.wfile.write(page)

    def log_message(self, *_args):
        pass


def action(path, command, error=None):
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": "browser_action", "arguments": command}}
    result = subprocess.run(
        [bundle / "Contents/MacOS/muxterm-server", "mcp"],
        input=json.dumps(request) + "\n",
        capture_output=True, text=True, check=True, timeout=25,
        env={**os.environ, "HOME": str(home), "MUXTERM_BROWSER_CONTROL_SOCKET": path,
             "MUXTERM_CHAT_MCP_LOCAL_ONLY": "1"},
    )
    response = json.loads(result.stdout)
    if "error" in response:
        message = response["error"]["message"]
        if error and error in message:
            return message
        raise AssertionError(f"Browser {command['action']} failed: {message}")
    if error:
        raise AssertionError(f"Browser {command['action']} unexpectedly succeeded")
    content, = response["result"]["content"]
    return content if content["type"] == "image" else json.loads(content["text"])


def wait_for(description, check, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.2)
    raise AssertionError(f"Timed out waiting for {description}")


bundle = Path.cwd() / "desktop/bin/Muxterm.app"
if not bundle.is_dir():
    raise SystemExit("Build the Mac app before running native browser verification")

fixture = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
threading.Thread(target=fixture.serve_forever, daemon=True).start()
# Darwin Unix socket paths are short (sun_path is 104 bytes). Keep the
# isolated HOME short enough for both the local server and control sockets.
home = Path(tempfile.mkdtemp(prefix="mb-", dir="/tmp"))
app_support = home / "Library/Application Support/muxterm-desktop"
# The desktop companion deliberately gives its bundled local server a private
# data root, overriding an inherited XDG_DATA_HOME in localServerEnv.
data_home = app_support / "local/data"
chat_dir = data_home / "muxterm/sdk-chat"
chat_dir.mkdir(parents=True)
chat_id = "a" * 32
(chat_dir / f"{chat_id}.json").write_text(json.dumps({
    "id": chat_id,
    "projectPath": str(home),
    "title": "Browser control check",
    "harness": "codex",
    "state": "done",
    "createdAt": "2026-01-01T00:00:00Z",
}))
socket_path = app_support / "browser-control.sock"
server_url = app_support / "local/runtime/muxterm/server.url"
session_socket = server_url.with_name("sessiond.sock")
settings = app_support / "settings.json"
settings.parent.mkdir(parents=True, exist_ok=True)
settings.write_text('{"keepSessionsOnQuit":false}\n')
log = Path(os.environ["RUNNER_TEMP"]) / "muxterm-browser-control.log"
captures = Path(os.environ["RUNNER_TEMP"]) / "muxterm-browser-captures"
captures.mkdir(exist_ok=True)


def capture(name):
    screenshot = action(str(socket_path), {"action": "screenshot", "id": tab_id})
    image = base64.b64decode(screenshot["data"])
    if screenshot["mimeType"] != "image/jpeg" or not image.startswith(b"\xff\xd8"):
        raise AssertionError("Native screenshot is not JPEG")
    (captures / f"{name}.jpg").write_bytes(image)

try:
    subprocess.run(
        ["open", "-n", "--env", f"HOME={home}", "--env", f"XDG_DATA_HOME={data_home}", "--stdout", str(log), "--stderr", str(log), "-a", str(bundle)],
        check=True,
    )
    wait_for("local Muxterm server", server_url.exists)
    wait_for("isolated sessiond socket", session_socket.is_socket)
    wait_for("native browser control socket", socket_path.exists)
    if socket_path.stat().st_mode & 0o777 != 0o600:
        raise AssertionError("Native browser control socket is not mode 0600")

    url = f"http://127.0.0.1:{fixture.server_port}/"
    def open_tab():
        try:
            return action(str(socket_path), {"action": "new_tab", "url": url})["id"]
        except AssertionError as error:
            # The socket starts before Wails has finished creating its native window.
            if "could not create native browser view" in str(error) or "muxterm window is not open" in str(error):
                return None
            raise

    tab_id = wait_for("native browser window", open_tab)

    def inspected():
        try:
            page = action(str(socket_path), {"action": "inspect", "id": tab_id})
        except (AssertionError, OSError):
            return None
        return page if page.get("title") == "Native browser check" else None

    page = wait_for("fixture page in WKWebView", inspected)
    expect_reduced = os.environ.get("MUXTERM_VERIFY_REDUCED_MOTION") == "1"
    preference = f"Reduced motion: {str(expect_reduced).lower()}"
    reduced = "Reduced motion: true" in page["text"]
    print(f"WKWebView reports Reduced motion: {str(reduced).lower()}", flush=True)
    wait_for("visible native browser view", lambda: action(str(socket_path), {"action": "tabs"})["visible"])
    capture("01-visible-baseline")
    other = action(str(socket_path), {"action": "new_tab", "url": url + "?other=1"})["id"]
    wait_for("other native Browser tab", lambda: action(str(socket_path), {"action": "tabs"})["active"] == other)
    background = action(str(socket_path), {"action": "inspect", "id": tab_id})
    print("Unselected native Browser inspection:", background, flush=True)
    message = action(str(socket_path), {"action": "screenshot", "id": tab_id},
                     error="show this browser tab in the Mac app before taking a screenshot")
    print("Reproduced unselected native Browser screenshot refusal:", message, flush=True)
    raise SystemExit(0)
except Exception:
    if log.exists():
        print("Isolated Mac app log (last 4000 characters):")
        print(log.read_text(errors="replace")[-4000:])
    raise
finally:
    subprocess.run(["osascript", "-e", 'tell application id "io.ampbox.muxterm.desktop" to quit'], check=False)
    fixture.shutdown()
    fixture.server_close()
    shutil.rmtree(home)
