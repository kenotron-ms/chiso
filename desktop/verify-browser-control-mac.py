#!/usr/bin/env python3
"""Exercise the signed Mac app's native browser on a disposable CI runner."""

import base64
import http.server
import json
import os
import shutil
import socketserver
from pathlib import Path
import subprocess
import tempfile
import threading
import time


if os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("This check runs only on a disposable GitHub Actions Mac runner")


class FixtureServer(http.server.ThreadingHTTPServer):
    def server_bind(self):
        # Use a loopback listener without HTTPServer's unnecessary hostname lookup.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        page = b'''<!doctype html><title>Native browser check</title><style>body { min-height: 1800px; }</style>
<main><h1>Browser fixture</h1><label for="name">Name</label><input id="name" required>
<button id="show" onclick="document.getElementById('status').textContent = document.getElementById('name').value">Show name</button>
<p id="status">Waiting</p><p id="scroll">Scroll: 0</p><p id="focus"></p><p id="motion"></p><p id="key"></p></main>
<script>
if (location.search.includes('background')) {
  document.title = 'Background fixture';
  document.body.style.cssText = 'background:#1456df;color:white;min-height:3000px';
}
addEventListener('scroll', () => {
  document.getElementById('scroll').textContent = 'Scroll: ' + Math.round(scrollY);
});
const input = document.getElementById('name');
input.addEventListener('keydown', event => {
  document.getElementById('key').textContent = 'Browser key: ' + event.key;
});
const motion = matchMedia('(prefers-reduced-motion: reduce)');
function motionPreference() {
  document.getElementById('motion').textContent = 'Reduced motion: ' + motion.matches;
}
motion.addEventListener('change', motionPreference);
motionPreference();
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

fixture = FixtureServer(("127.0.0.1", 0), Fixture)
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
for index, (chat_id, title) in enumerate([
    ("a" * 32, "Browser control check"), ("b" * 32, "Foreground draft check"),
]):
    (chat_dir / f"{chat_id}.json").write_text(json.dumps({
        "id": chat_id,
        "projectPath": str(home),
        "title": title,
        "harness": "codex",
        "state": "done",
        "createdAt": f"2026-01-0{2 - index}T00:00:00Z",
    }))
socket_path = app_support / "browser-control.sock"
server_url = app_support / "local/runtime/muxterm/server.url"
settings = app_support / "settings.json"
settings.parent.mkdir(parents=True, exist_ok=True)
settings.write_text('{"keepSessionsOnQuit":false}\n')
log = Path(os.environ["RUNNER_TEMP"]) / "muxterm-browser-control.log"
captures = Path(os.environ["RUNNER_TEMP"]) / "muxterm-browser-captures"
captures.mkdir(exist_ok=True)


def capture(name, target=None):
    screenshot = action(str(socket_path), {"action": "screenshot", "id": target or tab_id})
    image = base64.b64decode(screenshot["data"])
    if screenshot["mimeType"] != "image/jpeg" or not image.startswith(b"\xff\xd8"):
        raise AssertionError("Native screenshot is not JPEG")
    path = captures / f"{name}.jpg"
    path.write_bytes(image)
    return path

try:
    subprocess.run(
        ["open", "-n", "--env", f"HOME={home}", "--env", f"XDG_DATA_HOME={data_home}", "--stdout", str(log), "--stderr", str(log), "-a", str(bundle)],
        check=True,
    )
    wait_for("local Muxterm server", server_url.exists)
    wait_for("native browser control socket", socket_path.exists)
    if socket_path.stat().st_mode & 0o777 != 0o600:
        raise AssertionError("Native browser control socket is not mode 0600")

    helper = home / "verify-browser-focus"
    subprocess.run(["xcrun", "swiftc", "desktop/verify-browser-focus-mac.swift", "-o", str(helper)], check=True)

    def native(*args):
        return subprocess.check_output([helper, *args], text=True)

    path = str(socket_path)
    before = action(path, {"action": "tabs"})
    assert not before["visible"], before
    url = f"http://127.0.0.1:{fixture.server_port}/"
    target = action(path, {"action": "new_tab", "url": url, "background": True})["id"]
    action(path, {"action": "navigate", "id": target, "url": url + "?background=1"})

    def background_page():
        page = action(path, {"action": "inspect", "id": target})
        return page if page.get("title") == "Background fixture" else None

    page = wait_for("never-shown isolated Mac WKWebView", background_page)
    assert page["semantics"] == "DOM/ARIA" and "data" not in page, page
    print("Background Browser text snapshot:", page["tree"], flush=True)
    input_ref = next(line.split()[0] for line in page["tree"].splitlines() if 'textbox "Name"' in line)
    button_ref = next(line.split()[0] for line in page["tree"].splitlines() if 'button "Show name"' in line)
    for command in [
        {"action": "click", "ref": input_ref},
        {"action": "type", "ref": input_ref, "text": "hidden-target"},
        {"action": "key", "ref": input_ref, "key": "ArrowLeft"},
        {"action": "click", "ref": button_ref},
        {"action": "scroll", "deltaY": 120},
    ]:
        action(path, {"id": target, **command})
        state = action(path, {"action": "tabs"})
        assert (state["active"], state["visible"]) == (before["active"], False), state
    page = wait_for("background fixture scroll", lambda: (
        page if (page := background_page()) and "Scroll: 120" in page["text"] else None
    ))
    capture_name = "hidden-wkwebview-reduced" if os.environ.get("MUXTERM_VERIFY_REDUCED_MOTION") == "1" else "hidden-wkwebview"
    native("screenshot", capture(capture_name, target))
    for marker in ["hidden-target", "Browser key: ArrowLeft"]:
        assert marker in page["text"], page
    print("Hidden WKWebView state after Browser actions:", page["text"], flush=True)
    print("Verified nonblank screenshot from the never-shown native WKWebView.", flush=True)
except Exception:
    subprocess.run(["screencapture", "-x", str(captures / "failure-app.png")], check=False)
    if log.exists():
        print("Isolated Mac app log (last 4000 characters):")
        print(log.read_text(errors="replace")[-4000:])
    raise
finally:
    subprocess.run(["osascript", "-e", 'tell application id "io.ampbox.muxterm.desktop" to quit'], check=False)
    fixture.shutdown()
    fixture.server_close()
    shutil.rmtree(home)
