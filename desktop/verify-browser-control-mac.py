#!/usr/bin/env python3
"""Exercise the signed Mac app's native browser on a disposable CI runner."""

import base64
import http.client
import http.server
import json
import os
import shutil
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time


if os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("This check runs only on a disposable GitHub Actions Mac runner")


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        page = b'''<!doctype html><title>Native browser check</title><style>body { min-height: 1800px; } #name { background: #f9d735; }</style>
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
function reportFocus() {
  document.getElementById('focus').textContent =
    'Browser focus: ' + (document.activeElement === input) + ', value: ' + input.value;
}
for (const event of ['focus', 'blur', 'input']) input.addEventListener(event, reportFocus);
</script>'''
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page)))
        self.end_headers()
        self.wfile.write(page)

    def log_message(self, *_args):
        pass


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=20)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(20)
        self.sock.connect(self.path)


def action(path, command, expected=200):
    conn = UnixConnection(path)
    try:
        conn.request("POST", "/action", json.dumps(command), {"Content-Type": "application/json"})
        response = conn.getresponse()
        body = response.read()
        if response.status != expected:
            raise AssertionError(f"{command['action']} returned HTTP {response.status}: {body[:300]!r}")
        return json.loads(body) if expected == 200 else body.decode()
    finally:
        conn.close()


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
expect_reduced = os.environ.get("MUXTERM_VERIFY_REDUCED_MOTION") == "1"
helper = home / "verify-browser-focus"


def native(*args):
    return subprocess.check_output([helper, *args], text=True)


def native_ready(command):
    return subprocess.run([helper, command], capture_output=True).returncode == 0


def capture(name):
    screenshot = action(str(socket_path), {"action": "screenshot", "id": tab_id})
    image = base64.b64decode(screenshot["data"])
    if screenshot["mimeType"] != "image/jpeg" or not image.startswith(b"\xff\xd8"):
        raise AssertionError("Native screenshot is not JPEG")
    (captures / f"{name}.jpg").write_bytes(image)

try:
    if not expect_reduced:
        subprocess.run(["xcrun", "swiftc", "desktop/verify-browser-focus-mac.swift", "-o", str(helper)], check=True)
    subprocess.run(
        ["open", "-n", "--env", f"HOME={home}", "--env", f"XDG_DATA_HOME={data_home}", "--stdout", str(log), "--stderr", str(log), "-a", str(bundle)],
        check=True,
    )
    wait_for("local Muxterm server", server_url.exists)
    wait_for("isolated sessiond socket", session_socket.is_socket)
    wait_for("native browser control socket", socket_path.exists)
    if socket_path.stat().st_mode & 0o777 != 0o600:
        raise AssertionError("Native browser control socket is not mode 0600")
    if not expect_reduced:
        # Compute the initial Browser drawer width with the sidebar already closed.
        wait_for("native Muxterm window", lambda: native_ready("window-ready"))
        native("hide-sidebar")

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
    preference = f"Reduced motion: {str(expect_reduced).lower()}"
    reduced = "Reduced motion: true" in page["text"]
    print(f"WKWebView reports Reduced motion: {str(reduced).lower()}", flush=True)
    input_ref = next(line.split()[0] for line in page["elements"] if '"Name"' in line)
    button_ref = next(line.split()[0] for line in page["elements"] if '"Show name"' in line)
    wait_for("visible native browser view", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    action(str(socket_path), {"action": "type", "id": tab_id, "ref": input_ref, "text": "native"})
    if not reduced:
        capture("01-agent-motion")
    action(str(socket_path), {"action": "type", "id": tab_id, "text": "-ok"})
    if not reduced:
        time.sleep(0.25)
    capture("04-reduced-motion-typing" if reduced else "02-agent-typing")
    invalid = action(str(socket_path), {"action": "navigate", "id": tab_id, "url": "ftp://invalid.example"}, expected=400)
    if not invalid.strip():
        raise AssertionError("Invalid URL returned an empty error")
    action(str(socket_path), {"action": "click", "id": tab_id, "ref": button_ref})
    time.sleep(0.27)
    capture("05-reduced-motion-click" if reduced else "03-agent-click")
    if "native-ok" not in action(str(socket_path), {"action": "inspect", "id": tab_id})["text"]:
        raise AssertionError("Native type and click did not update the page")

    action(str(socket_path), {"action": "navigate", "id": tab_id, "url": url + "?next=1"})
    def navigated():
        try:
            return action(str(socket_path), {"action": "inspect", "id": tab_id}).get("url", "").endswith("?next=1")
        except (AssertionError, OSError):
            return False

    wait_for("native navigation", navigated)
    print("Native WKWebView control passed: open, inspect, type, invalid navigate, click, screenshot, navigate")
    if expect_reduced:
        if not reduced:
            raise AssertionError(f"Expected {preference} in WKWebView, got {page['text']}")
        print("Native WKWebView reported reduced motion and rendered both action cues")
        raise SystemExit(0)
    other_id = action(str(socket_path), {"action": "new_tab", "url": url + "?other=1"})["id"]
    wait_for("second native tab", lambda: action(str(socket_path), {"action": "tabs"}).get("active") == other_id)
    action(str(socket_path), {"action": "select_tab", "id": tab_id})
    last_composer = None

    def composer(draft, caret):
        global last_composer
        expected = {"focused": True, "draft": draft, "caret": caret, "selection": 0}
        observed = json.loads(native("state"))
        if observed != last_composer:
            print("Mac composer state:", observed, flush=True)
            last_composer = observed
        return observed == expected

    wait_for("visible composer next to browser", lambda: native_ready("composer-visible"))
    native("composer")
    wait_for("focused empty chat composer", lambda: composer("", 0))
    initial_draft = "abc"
    for index, character in enumerate(initial_draft, start=1):
        native("type", character)
        wait_for(f"chat draft after key {index}", lambda: composer(initial_draft[:index], index))
    native("left")
    wait_for("a focused chat draft with the caret inside it", lambda: composer("abc", 2))

    action(str(socket_path), {"action": "navigate", "id": tab_id, "url": url})
    wait_for("new document URL", lambda: inspected() and inspected()["url"] == url)
    wait_for("composer after navigation", lambda: composer("abc", 2))
    page = inspected()
    input_ref = next(line.split()[0] for line in page["elements"] if '"Name"' in line)
    button_ref = next(line.split()[0] for line in page["elements"] if '"Show name"' in line)
    for command in [
        {"action": "click", "ref": input_ref},
        {"action": "type", "text": "agent"},
        {"action": "key", "key": "ArrowLeft"},
        {"action": "scroll", "deltaY": 100},
        {"action": "select_tab", "id": other_id},
        {"action": "select_tab", "id": tab_id},
        {"action": "click", "ref": button_ref},
    ]:
        action(str(socket_path), {"id": tab_id, **command})
        label = command["action"]
        wait_for(f"composer after agent {label}", lambda: composer("abc", 2))
    page = inspected()
    if not all(marker in page["text"] for marker in ["Browser focus: false, value: agent", "Browser key: ArrowLeft", "Browser scrolled"]):
        raise AssertionError(f"Agent typing did not stay on the virtual DOM target: {page['text']}")
    native("type", "Z")
    wait_for("human text inserted at the original chat caret", lambda: composer("abZc", 3))

    # The separate WKWebView can expose the input name without screen bounds.
    # Locate the fixture input in its visible native rendering for the real click.
    rendered_browser = home / "manual-browser-target.png"
    subprocess.run(["screencapture", "-x", str(rendered_browser)], check=True)
    print(native("browser", str(rendered_browser)).strip(), flush=True)
    wait_for("page input focus after the native click", lambda: "Browser focus: true" in inspected()["text"])
    native("type", "manual")
    wait_for("manual browser takeover", lambda: "Browser focus: true" in inspected()["text"] and "manual" in inspected()["text"])
    action(str(socket_path), {"action": "click", "id": tab_id, "ref": button_ref})
    native("type", "!")
    wait_for("manual typing after a subsequent agent click", lambda: "manual!" in inspected()["text"])
    # Each WKWebView can retain its own AXFocused element. Native keys reaching
    # the browser after the agent click prove foreground input followed the user.
    state = json.loads(native("state"))
    if state["draft"] != "abZc":
        raise AssertionError(f"Manual browser takeover changed the chat draft: {state}")
    print("Manual browser kept native keyboard input after the next agent click, and the composer draft stayed abZc")
    capture("06-manual-browser-takeover")
    print("Native Mac composer focus, caret, draft and manual browser takeover passed")
    if reduced:
        raise AssertionError(f"Expected {preference} in WKWebView but this runner enabled Reduce Motion")
except Exception:
    subprocess.run(["screencapture", "-x", str(captures / "diagnostic-app.png")], check=False)
    if log.exists():
        print("Isolated Mac app log (last 4000 characters):")
        print(log.read_text(errors="replace")[-4000:])
    raise
finally:
    subprocess.run(
        ["osascript", "-e", 'with timeout of 15 seconds', "-e",
         'tell application id "io.ampbox.muxterm.desktop" to quit', "-e", "end timeout"],
        check=False,
    )
    fixture.shutdown()
    fixture.server_close()
    shutil.rmtree(home)
