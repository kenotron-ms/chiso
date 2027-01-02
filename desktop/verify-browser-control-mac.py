#!/usr/bin/env python3
"""Exercise the signed Mac app's native browser on a disposable CI runner."""

import base64
import http.server
import http.client
import socket
import json
import os
import shutil
import socketserver
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import urllib.parse


if os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("This check runs only on a disposable GitHub Actions Mac runner")


class FixtureServer(http.server.ThreadingHTTPServer):
    def server_bind(self):
        # Use a loopback listener without HTTPServer's unnecessary hostname lookup.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address


AUTH_USER = "alice"
AUTH_PASSWORD = "canary-pass-4b8d"
AUTH_COOKIE_NAME = "chiso_auth"
AUTH_COOKIE_VALUE = "canary-session-cookie-6a1f"
AUTH_RESULT_MARKER = "canary-result-9c2e"
EVAL_SCRIPT_CANARY = "canary-script-7f3a"
EVAL_THROW_CANARY = "canary-script-throw-3d91"


class Fixture(http.server.BaseHTTPRequestHandler):
    def _send_html(self, status, page, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page)))
        for header_name, header_value in (extra_headers or {}).items():
            self.send_header(header_name, header_value)
        self.end_headers()
        self.wfile.write(page)

    def do_POST(self):
        if self.path != "/login":
            self._send_html(404, b"<!doctype html><title>Not found</title><p>Not found</p>")
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(min(length, 4096)).decode("utf-8", errors="replace")
        form = urllib.parse.parse_qs(body)
        if form.get("username") == [AUTH_USER] and form.get("password") == [AUTH_PASSWORD]:
            self.send_response(303)
            self.send_header(
                "Set-Cookie",
                f"{AUTH_COOKIE_NAME}={AUTH_COOKIE_VALUE}; HttpOnly; SameSite=Lax; Path=/",
            )
            self.send_header("Location", "/account")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self._send_html(401, b"<!doctype html><title>Sign in failed</title><p id='auth-error'>Invalid credentials</p>")

    def do_GET(self):
        if self.path == "/capture-target":
            from verify_capture_mac import source_document
            self.server.document_requests = getattr(self.server, "document_requests", 0) + 1
            self._send_html(200, source_document(), {"Cache-Control": "no-store"})
            return
        if self.path == "/login":
            page = b'''<!doctype html><title>Fixture sign in</title>
<main><h1>Sign in</h1><form method="post" action="/login">
<label for="username">Username</label><input id="username" name="username" required>
<label for="password">Password</label><input id="password" name="password" type="password" required>
<button id="sign-in" type="submit">Sign in</button></form></main>'''
            self._send_html(200, page)
            return
        if self.path == "/account":
            cookies = self.headers.get("Cookie", "")
            authenticated = f"{AUTH_COOKIE_NAME}={AUTH_COOKIE_VALUE}" in cookies
            if not authenticated:
                self._send_html(401, b"<!doctype html><title>Sign in required</title><p id='auth-state'>Signed out</p>")
                return
            page = (
                f"<!doctype html><title>Authenticated Account</title>"
                f"<main><h1>Account</h1>"
                f"<p id='auth-user' data-role='member'>Signed in as {AUTH_USER} ({AUTH_RESULT_MARKER})</p>"
                f"<ul id='items'><li>Alpha</li><li>Beta</li><li>Gamma</li></ul></main>"
            ).encode("utf-8")
            self._send_html(
                200,
                page,
                {"Content-Security-Policy": "default-src 'self'; script-src 'self'"},
            )
            return
        page = b'''<!doctype html><title>Native browser check</title><style>body { min-height: 1800px; } #name { background: #f9d735; }</style>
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
function reportFocus() {
  document.getElementById('focus').textContent =
    'Browser focus: ' + (document.activeElement === input) + ', value: ' + input.value;
}
for (const event of ['focus', 'blur', 'input']) input.addEventListener(event, reportFocus);
</script>'''
        self._send_html(200, page)

    def log_message(self, *_args):
        pass


mcp_stderr_chunks = []


def action(path, command, error=None):
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": "browser_action", "arguments": command}}
    result = subprocess.run(
        [bundle / "Contents/MacOS/chiso-server", "mcp"],
        input=json.dumps(request) + "\n",
        capture_output=True, text=True, check=True, timeout=25,
        env={**os.environ, "HOME": str(home), "MUXTERM_BROWSER_CONTROL_SOCKET": path,
             "MUXTERM_CHAT_MCP_LOCAL_ONLY": "1"},
    )
    if result.stderr:
        mcp_stderr_chunks.append(result.stderr)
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


bundle = Path.cwd() / "desktop/bin/Chiso.app"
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
work_ids = ["d" * 32, "e" * 32]
project_ids = ["1" * 32, "2" * 32]
projects = {}
for index, project_id in enumerate(project_ids):
    project_path = home / ("project-" + str(index + 1))
    project_path.mkdir()
    projects[project_id] = {"id": project_id, "name": "Floating plan project " + str(index + 1),
                            "path": str(project_path)}
(chat_dir / "projects.json").write_text(json.dumps(projects))
(chat_dir / "work").mkdir()
for index, work_id in enumerate(work_ids):
    (chat_dir / "work" / (work_id + ".json")).write_text(json.dumps({
        "id": work_id, "reference": "Work #" + str(index + 1),
        "clientRef": "native-floating-plan-" + str(index + 1),
        "title": "Native floating plan " + str(index + 1),
        "brief": "Disposable native browser verification fixture.",
        "readiness": "draft", "createDraft": True, "status": "open", "revision": 1,
        "ownerSessionId": "a" * 32, "projectIds": [project_ids[index]],
        "createdBy": {"kind": "human"}, "createdAt": "2026-12-01T00:00:00Z",
        "plan": [{"id": "observe", "title": "Observe the real native view", "status": "pending"},
                 {"id": "verify", "title": "Verify the floating controls", "status": "pending"}],
        "planRevision": 1,
    }))
# Durable Work history reaches the app through its real notification endpoint.
(chat_dir / "notifications.jsonl").write_text("".join(json.dumps({
    "id": "native-notification-" + str(index + 1), "type": "work.state",
    "severity": "info", "title": "Work #" + str(index + 1) + " · open",
    "detail": "Native notification history " + str(index + 1),
    "workId": work_id, "sessionId": "a" * 32, "at": "2026-12-01T00:00:00Z",
}) + "\n" for index, work_id in enumerate(work_ids)))
for index, (chat_id, title) in enumerate([
    ("a" * 32, "Browser control check"), ("b" * 32, "Foreground draft check"),
    ("c" * 32, "Chat pop-out check"),
]):
    (chat_dir / f"{chat_id}.json").write_text(json.dumps({
        "id": chat_id,
        "projectPath": str(home),
        "title": title,
        "harness": "codex",
        "state": "done",
        "createdAt": f"2026-01-0{3 - index}T00:00:00Z",
    }))
(chat_dir / f"{'c' * 32}.ndjson").write_text(json.dumps({
    "type": "assistant.delta",
    "sessionId": "c" * 32,
    "at": "2026-01-01T00:00:00Z",
    "itemId": "popout-reference",
    "text": "See chat:" + "b" * 32,
}) + "\n")
(chat_dir / f"{'a' * 32}.ndjson").write_text(json.dumps({
    "type":"assistant.delta", "sessionId":"a" * 32,
    "at":"2026-01-01T00:00:00Z", "itemId":"native-recovery-note",
    "text":"Native recovery note comes from the live server. See Work #1 and Work #2.",
}) + "\n")
socket_path = app_support / "browser-control.sock"
server_url = app_support / "local/runtime/chiso/server.url"
settings = app_support / "settings.json"
settings.parent.mkdir(parents=True, exist_ok=True)
from verify_draft_recovery_mac import recovery_proxy, verify_native_draft_recovery
proxy = recovery_proxy(server_url)
settings.write_text(json.dumps({"keepSessionsOnQuit":False,
                               "serverURL":f"http://127.0.0.1:{proxy.server_port}/"})+'\n')
log = Path(os.environ["RUNNER_TEMP"]) / "chiso-browser-control.log"
captures = Path(os.environ["RUNNER_TEMP"]) / "chiso-browser-captures"
if os.environ.get("REPLAY_MOTION_CASE"):
    captures /= "r" + str(int(os.environ["REPLAY_MOTION_CASE"]))
captures.mkdir(parents=True, exist_ok=True)
expect_reduced = os.environ.get("MUXTERM_VERIFY_REDUCED_MOTION") == "1"
helper = home / "verify-browser-focus"


def native(*args):
    return subprocess.check_output([helper, *args], text=True)


def native_ready(command, *arguments):
    return subprocess.run([helper, command, *arguments], capture_output=True).returncode == 0


def capture(name, target=None):
    screenshot = action(str(socket_path), {"action": "screenshot", "id": target or tab_id})
    image = base64.b64decode(screenshot["data"])
    if screenshot["mimeType"] != "image/jpeg" or not image.startswith(b"\xff\xd8"):
        raise AssertionError("Native screenshot is not JPEG")
    path = captures / f"{name}.jpg"
    path.write_bytes(image)
    return path


def verify_notifications():
    """Observe footer history over the real native view and floating Work plans."""
    wait_for("unread notification history", lambda: native_ready("has-control", "Notifications, 2 unread"))
    bell = json.loads(native("control-point", "Notifications, 2 unread"))
    gear = json.loads(native("control-point", "Settings"))
    assert bell["x"] < gear["x"] and abs(bell["y"] - gear["y"]) < 3, (bell, gear)
    native("click-control", "Notifications, 2 unread")
    wait_for("native notification popup", lambda: native_ready("has-control", "Mark all read"))
    wait_for("notification hides native view", lambda: not action(str(socket_path), {"action": "tabs"}).get("visible"))
    subprocess.run(["screencapture", "-x", str(captures / "notifications-footer-native.png")], check=True)
    native("click-control", "Mark all read")
    wait_for("read notification history", lambda: native_ready("has-control", "Notifications"))
    native("click-control", "Close notifications")
    wait_for("native view restored after history", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    native("click-control", "Notifications")
    wait_for("reopened native history", lambda: native_ready("has-control", "Dismiss all"))
    native("escape")
    wait_for("Escape dismisses history", lambda: not native_ready("has-control", "Close notifications"))
    wait_for("native view restored after Escape", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    native("click-control", "Notifications")
    wait_for("native history before clear", lambda: native_ready("has-control", "Dismiss all"))
    native("click-control", "Dismiss all")
    wait_for("native clear dismisses history", lambda: not native_ready("has-control", "Close notifications"))
    wait_for("native view restored after dismiss all", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    native("click-control", "Notifications")
    wait_for("empty native history", lambda: native_ready("has-control", "Close notifications"))
    wait_for("dismiss-all storage settled in reopened history",
             lambda: native_ready("has-control", "Close notifications") and not native_ready("has-control", "Dismiss all"))
    native("click-control", "Close notifications")
    wait_for("native view restored after clear", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    original = json.loads(native("resize-main", "760", "900"))
    try:
        wait_for("painted narrow utility layout", lambda: native_ready("has-control", "Choose tab, current Native browser check"))
        native("press", "Close utility pane")
        wait_for("utility closed before native navigation", lambda: native_ready("has-control", "Open utility pane"))
        wait_for("native narrow navigation", lambda: native_ready("has-control", "Open navigation"))
        navigation = json.loads(native("control-point", "Open navigation"))
        print("Native narrow navigation point:", json.dumps(navigation), flush=True)
        subprocess.run(["screencapture", "-x", str(captures / "notifications-native-narrow-navigation.png")], check=True)
        native("click-control", "Open navigation")
        wait_for("native drawer Notifications", lambda: native_ready("has-control", "Notifications"))
        wait_for("caption-safe native drawer history", lambda: json.loads(native("control-point", "Back"))["x"] >= navigation["x"] - 1)
        print("Native drawer Back point:", native("control-point", "Back"), flush=True)
        native("click-control", "Notifications")
        wait_for("native notification sheet", lambda: native_ready("has-control", "Close notifications"))
        native("command-w")
        time.sleep(0.5)
        if not native_ready("has-control", "Close notifications"):
            raise AssertionError("Cmd+W closed the native notification sheet's window")
        subprocess.run(["screencapture", "-x", str(captures / "notifications-sheet-close-shortcut-native.png")], check=True)
        native("click-control", "Close notifications")
        native("escape")
    except Exception:
        subprocess.run(["screencapture", "-x", str(captures / "notifications-native-sheet-failure.png")], check=True)
        raise
    finally:
        native("resize-main", str(original["width"]), str(original["height"]))
    wait_for("desktop utility action after sheet", lambda: native_ready("has-control", "Open utility pane"))
    native("click-control", "Open utility pane")
    wait_for("native browser restored after modal close shortcut", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    print("Footer Notifications/history and native sheet Cmd+W preservation passed", flush=True)


def verify_floating_plans():
    """Use real native input and sessiond; AX presence alone cannot prove layering."""
    def has_control(label):
        return subprocess.run([helper, "has-control", label], capture_output=True).returncode == 0

    if has_control("Show sidebar"):
        native("press", "Show sidebar")
    native("press", "Terminal")
    wait_for("real native sessiond socket", lambda: any(
        path.is_socket() for path in (app_support / "local/runtime").rglob("sessiond.sock")))
    wait_for("native terminal pane", lambda: has_control("Close pane Pane 1"))
    native("press", "Browser control check")
    wait_for("native chat after terminal", lambda: has_control("Chat options"))
    for number in [1, 2]:
        info = f"Work #{number}: Open current plan, 0 of 2 steps done"
        wait_for("authenticated Work reference " + str(number), lambda: has_control(info))
        native("press", info)
        wait_for("native Watch action", lambda: has_control("Watch Work"))
        native("press", "Watch Work")
        wait_for("native Unwatch state", lambda: has_control("Unwatch Work"))
        # AXPress does not move keyboard focus into a web control on macOS.
        # Close through the actual menu button before testing native overlap.
        native("press", "Close")
        wait_for("native Work menu dismissed", lambda: not has_control("Unwatch Work"))

    # The last selected Work leads the library's overlapping collapsed stack.
    label = "Work #2: 0%"
    wait_for("global native Work bubble", lambda: has_control(label))
    # Restore the existing utility tab through its real controls after the
    # terminal roundtrip. The agent control API intentionally cannot close tabs.
    if has_control("Open utility pane"):
        native("press", "Open utility pane")
    wait_for("native browser tab after terminal roundtrip", lambda: has_control("Native browser check"))
    native("press", "Native browser check")
    action(str(socket_path), {"action": "select_tab", "id": tab_id})
    wait_for("restored native utility browser", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    verify_notifications()
    # AXPress is the real accessibility action, without physical pointer input.
    native("press", label)
    wait_for("AXPress opens the native plan card", lambda: has_control("Unwatch Work"))
    subprocess.run(["screencapture", "-x", str(captures / "work-bubbles-native-accessibility.png")], check=True)
    native("press", label)
    wait_for("AXPress collapses the native plan card", lambda: not has_control("Unwatch Work"))
    print("Native AXPress opened and collapsed the Work plan", flush=True)
    # Derive the destination from the actually painted yellow fixture input.
    # Physical click after dragging catches a native view occluding the HTML UI.
    image = captures / "work-bubbles-before-drag.png"
    def painted_input():
        subprocess.run(["screencapture", "-x", str(image)], check=True)
        result = subprocess.run([helper, "browser-point", str(image)], capture_output=True, text=True)
        return json.loads(result.stdout) if result.returncode == 0 else None

    point = wait_for("painted native input after terminal roundtrip", painted_input)
    dock = json.loads(subprocess.run(
        [helper, "control-point", label], capture_output=True, text=True, check=True).stdout)
    native("drag-control", label, str(point["x"]), str(point["y"]))
    subprocess.run(["screencapture", "-x", str(captures / "work-bubbles-over-native-view.png")], check=True)
    def drag_arrived():
        result = subprocess.run([helper, "control-point", label], capture_output=True, text=True)
        if result.returncode != 0:
            return False
        actual = json.loads(result.stdout)
        # The library flings back to the window edge, retaining real drag
        # movement. Free interior placement was the interaction regression.
        return abs(actual["x"] - dock["x"]) < 8 and abs(actual["y"] - dock["y"]) > 10

    wait_for("real native edge docking after drag", drag_arrived)
    subprocess.run(["screencapture", "-x", str(captures / "work-bubbles-over-native-view.png")], check=True)
    # Clear bubble focus, then exercise hover without clicking the bubble.
    native("composer")
    subprocess.run(["screencapture", "-x", str(image)], check=True)
    native("browser", str(image))
    hover_receipts = []
    for attempt in range(4):
        result = action(str(socket_path), {"action": "evaluate", "id": tab_id, "script": "window.__work265HoverPointer=null; addEventListener('pointerdown',event=>{window.__work265HoverPointer=event.isTrusted;},{once:true}); return true;"})
        assert result.get("ok"), result
        hover_receipts.append(json.loads(native("hover-exit-input", label, str(captures / "work-bubbles-native-hover.png"))))
        wait_for("native input immediately after hover exit", lambda: action(str(socket_path), {"action": "evaluate", "id": tab_id, "script": "return window.__work265HoverPointer;"}).get("value") is True)
    print("Native hover-exit input before the800ms poll: " + json.dumps(hover_receipts), flush=True)
    native("click-control", label)
    wait_for("physical bubble click above the native browser", lambda: has_control("Unwatch Work"))
    subprocess.run(["screencapture", "-x", str(captures / "work-bubbles-native-card.png")], check=True)
    # Put the caret itself over native content, not merely the card's far edge.
    native("hide-sidebar")
    native("widen-utility")
    native("click-control", "Work #1: 0%")
    # Keep the native pixels around the caret unambiguous without moving the
    # fixture input used by the subsequent typing check.
    result = action(str(socket_path), {"action": "evaluate", "id": tab_id, "script": "document.querySelector('h1').style.visibility='hidden'; return true;"})
    assert result.get("ok"), result
    caret_image = captures / "work-bubbles-native-caret.png"
    def painted_caret():
        subprocess.run(["screencapture", "-x", str(caret_image)], check=True)
        result = subprocess.run([helper, "card-caret", str(caret_image), "Work #1: 0%"], capture_output=True, text=True)
        return json.loads(result.stdout) if result.returncode == 0 else None
    caret_pixels = wait_for("card caret over the native viewport", painted_caret)
    def evaluate_caret_fixture(script):
        result = action(str(socket_path), {"action": "evaluate", "id": tab_id, "script": script})
        assert result.get("ok"), result
        return result.get("value")
    evaluate_caret_fixture("window.__work265CaretPointer=null; addEventListener('pointerdown',event=>{window.__work265CaretPointer=event.isTrusted;},{once:true}); return true;")
    native("click-point", str(caret_pixels["x"]), str(caret_pixels["y"]))
    wait_for("native input through the decorative caret", lambda: evaluate_caret_fixture("return window.__work265CaretPointer;") is True)
    native("press", "Show sidebar")
    native("click-control", label)
    wait_for("native card restored after caret input", lambda: has_control("Unwatch Work"))
    print("Native caret paint and input: " + json.dumps(caret_pixels), flush=True)
    # The focus outline must paint above the native view without claiming its input.
    draft_before_focus = json.loads(native("state"))["draft"]
    native("escape")
    wait_for("keyboard collapse before native focus check", lambda: not has_control("Unwatch Work"))
    assert action(str(socket_path), {"action": "tabs"})["visible"], "Keyboard collapse hid the native browser"
    native("focus-control", label)
    native("arrow-down")
    focus_image = captures / "work-bubbles-native-keyboard.png"
    def focused_paint():
        subprocess.run(["screencapture", "-x", str(focus_image)], check=True)
        result = subprocess.run([helper, "focus-ring", str(focus_image), label], capture_output=True, text=True)
        return json.loads(result.stdout) if result.returncode == 0 else None
    focus_pixels = wait_for("complete keyboard focus ring over native browser", focused_paint)
    assert json.loads(native("state"))["draft"] == draft_before_focus
    def evaluate_fixture(script):
        result = action(str(socket_path), {"action": "evaluate", "id": tab_id, "script": script})
        assert result.get("ok"), result
        return result.get("value")
    evaluate_fixture("window.__work265RingPointer=null; addEventListener('pointerdown', event => {window.__work265RingPointer={trusted:event.isTrusted,type:event.type};},{once:true}); return true;")
    native("click-point", str(focus_pixels["x"]), str(focus_pixels["y"]))
    wait_for("native input at the decorative ring", lambda: evaluate_fixture("return window.__work265RingPointer;") == {"trusted": True, "type": "pointerdown"})
    value_before_focus = evaluate_fixture("return document.getElementById('name').value;")
    subprocess.run(["screencapture", "-x", str(image)], check=True)
    native("browser", str(image))
    native("type", "a")
    wait_for("native typing after focus-ring click", lambda: evaluate_fixture("return document.getElementById('name').value;") == value_before_focus + "a")
    native("backspace")
    wait_for("native input fixture restored", lambda: evaluate_fixture("return document.getElementById('name').value;") == value_before_focus)
    assert json.loads(native("state"))["draft"] == draft_before_focus
    print("Native keyboard focus pixels and decorative-ring input: " + json.dumps(focus_pixels), flush=True)
    native("click-control", label)
    wait_for("native card after keyboard focus check", lambda: has_control("Unwatch Work"))
    native("click-control", "Unwatch Work")
    wait_for("first native bubble removed", lambda: not has_control(label))
    second = label.replace("Work #2", "Work #1")
    # The library hands the open card to its remaining member. Clicking that
    # already-active bubble would collapse it instead of opening a new card.
    wait_for("remaining native plan card", lambda: has_control("Unwatch Work"))
    subprocess.run(["screencapture", "-x", str(captures / "work-bubbles-native-handoff.png")], check=True)
    native("click-control", "Unwatch Work")
    wait_for("native bubble cleanup", lambda: not has_control(second))
    print("Two-project global plans painted and accepted real input over the native browser; sessiond remained live", flush=True)

def verify_notification_cards():
    """Physical native input must reach live cards above the utility WebView."""
    def present(identifier, title, work_id):
        receipt = {"id": identifier, "type": "work.state", "severity": "warning",
                   "workId": work_id, "title": title, "detail": "Review the recorded outcome.",
                   "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        with (chat_dir / "notifications.jsonl").open("a") as stream:
            stream.write(json.dumps(receipt) + "\n")
        label = "View work: " + title
        wait_for("native live notification " + identifier, lambda: native_ready("has-control", label))
        time.sleep(0.6)  # Let the existing 400ms Sonner entry finish before physical input.
        return label

    def work_authority():
        records = [json.loads((chat_dir / "work" / (work_id + ".json")).read_text()) for work_id in work_ids]
        return [{key: record.get(key) for key in ("status", "plan", "goalCondition")} for record in records]

    before = work_authority()
    prefix = "notification-reduced" if expect_reduced else "notification-normal"
    target_title = "Native floating plan 2"
    wait_for("closed native Work details before notification", lambda: not native_ready("has-text", target_title))
    close_label = present("native-card-close", "Native notification close fixture", work_ids[0])
    subprocess.run(["screencapture", "-x", str(captures / (prefix + "-live-native.png"))], check=True)
    native("click-control", "Dismiss notification")
    wait_for("physical native X dismissed only its receipt", lambda: not native_ready("has-control", close_label))
    assert not native_ready("has-text", target_title)
    assert work_authority() == before, "Dismissing a receipt changed Work authority"

    body_label = present("native-card-primary", "Native notification action fixture", work_ids[1])
    native("click-control", body_label)
    wait_for("native body opened the correct Work", lambda: native_ready("has-text", target_title))
    wait_for("native primary presentation closed", lambda: not native_ready("has-control", body_label))
    subprocess.run(["screencapture", "-x", str(captures / (prefix + "-primary-native.png"))], check=True)
    assert work_authority() == before, "Opening a receipt changed Work authority"
    native("press", "Native browser check")
    action(str(socket_path), {"action": "select_tab", "id": tab_id})
    wait_for("native browser restored after notification action", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))

    native("click-control", "Notifications")
    wait_for("native notification history", lambda: native_ready("has-control", "Close notifications"))
    wait_for("history owns the native input layer", lambda: not action(str(socket_path), {"action": "tabs"}).get("visible"))
    subprocess.run(["screencapture", "-x", str(captures / (prefix + "-history-native.png"))], check=True)
    native("click-control", "Dismiss notification")
    wait_for("native history X removes the read receipt", lambda: not native_ready("has-control", "Dismiss all"))
    native("click-control", "Close notifications")
    wait_for("native browser restored after notification history", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    native("click-control", "Notifications")
    wait_for("native dismissed history stays empty", lambda: native_ready("has-control", "Close notifications") and not native_ready("has-control", "Dismiss all"))
    native("click-control", "Close notifications")
    assert work_authority() == before, "History dismissal changed Work authority"
    print("Native notification body/right-X/history physical input passed; Work authority preserved", flush=True)


last_composer = None

def composer(draft, caret):
    global last_composer
    expected = {"focused": True, "draft": draft, "caret": caret, "selection": 0}
    observed = json.loads(native("state"))
    if observed != last_composer:
        print("Mac composer state:", observed, flush=True)
        last_composer = observed
    return observed == expected

def prepare_composer():
    native("composer")
    wait_for("focused empty chat composer", lambda: composer("", 0))
    initial_draft = "abc"
    for index, character in enumerate(initial_draft, start=1):
        native("type", character)
        wait_for(f"chat draft after key {index}", lambda: composer(initial_draft[:index], index))
    native("caret", "2")
    wait_for("a focused chat draft with the caret inside it", lambda: composer("abc", 2))


def check_foreground():
    state = action(str(socket_path), {"action": "tabs"})
    assert (state["active"], state["visible"]) == (selected, False), state
    native("has-control", "Open utility pane")
    assert composer("abc", 2)


def scoped_action(owner, **command):
    connection = http.client.HTTPConnection("localhost", timeout=20)
    connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    connection.sock.connect(str(socket_path))
    try:
        connection.request("POST", "/action", json.dumps({"sessionId": owner, **command}),
                           {"Content-Type": "application/json"})
        response = connection.getresponse()
        body = response.read()
        return response.status, json.loads(body) if response.status == 200 else body.decode()
    finally:
        connection.close()


def verify_chat_owned_tabs():
    global selected
    path = str(socket_path)
    # Exercise automatic chat ownership through the real native socket, with
    # foreground chat B retaining its native composer and chat A opening a tab.
    status, owned = scoped_action("a" * 32, action="new_tab", url=url + "?background=1")
    assert status == 200, owned
    owned_id = owned["id"]
    assert owned_id.startswith("a" * 32 + ":"), owned
    check_foreground()
    wait_for("owned background native page", lambda: (
        result if (result := scoped_action("a" * 32, action="inspect", id=owned_id))[0] == 200
        and result[1].get("title") == "Background fixture" else None))
    status, owned_tabs = scoped_action("a" * 32, action="tabs")
    assert status == 200 and [tab["id"] for tab in owned_tabs["tabs"]] == [owned_id], owned_tabs
    status, peer_tabs = scoped_action("b" * 32, action="tabs")
    assert status == 200 and peer_tabs["tabs"] == [], peer_tabs
    status, refusal = scoped_action("b" * 32, action="navigate", id=owned_id, url=url)
    assert status == 400 and "not found" in refusal, refusal
    status, _ = scoped_action("a" * 32, action="select_tab", id=owned_id)
    assert status == 200
    check_foreground()
    subprocess.run(["screencapture", "-x", str(captures / "chat-owned-foreground.png")], check=True)
    select_chat("Browser control check")
    if has_control("Open utility pane"):
        native("press", "Open utility pane")
    wait_for("owner chat selects its native tab", lambda: (
        state if (state := action(path, {"action":"tabs"}))["active"] == owned_id
        and state["visible"] else None))
    subprocess.run(["screencapture", "-x", str(captures / "chat-owned-selected.png")], check=True)
    select_chat("Foreground draft check")
    if has_control("Close utility pane"):
        native("press", "Close utility pane")
    wait_for("peer chat restores hidden browser", lambda: not action(path, {"action":"tabs"})["visible"])
    assert json.loads(native("state"))["draft"] == "abc"
    # Human chat switching may move focus and the caret. Restore the fixture
    # for the following case; agent-only operations above must preserve both.
    native("composer")
    native("caret", "2")
    selected = action(path, {"action":"tabs"})["active"]
    check_foreground()
    print("Native chat-owned background tab preserves peer selection, composer and native focus; owner restores its own tab", flush=True)



try:
    subprocess.run(["xcrun", "swiftc", "desktop/verify-browser-focus-mac.swift", "-o", str(helper)], check=True)
    def start_app():
        replay_env = [part for key in ("REPLAY_DISPLAY", "REPLAY_WINDOW_OUTPUT", "REPLAY_PRIMARY") if key in os.environ
                      for part in ("--env", key + "=" + os.environ[key])]
        subprocess.run(
            ["open", "-n", *replay_env, "--env", f"HOME={home}", "--env", f"XDG_DATA_HOME={data_home}", "--stdout", str(log), "--stderr", str(log), "-a", str(bundle)],
            check=True,
        )
        wait_for("local Chiso server", server_url.exists)
        # Browser controls must be usable before a terminal lazily starts sessiond.
        wait_for("native browser control socket", socket_path.exists)
        if socket_path.stat().st_mode & 0o777 != 0o600:
            raise AssertionError("Native browser control socket is not mode 0600")
    def has_control(label):
        return subprocess.run([helper, "has-control", label], capture_output=True).returncode == 0

    def select_chat(title):
        wait_for("the Sessions sidebar", lambda: has_control("Chat") or has_control(title))
        wait_for("expanded Chat group", lambda: native_ready("expand-focused-control", "Chat"))
        wait_for(f"{title} in the sidebar", lambda: has_control(title))
        native("press", title)

    # Both modes start from a painted chat. Startup view restoration can hide
    # a browser tab opened before the app has finished choosing its main view.
    def start_shared_fixture(chat_id):
        # The native app has its own isolated store. Give its local UI the
        # dev-local owner identity before launch so the human can select it.
        owner = json.loads((chat_dir / ('a'*32 + '.json')).read_text())
        owner.update(id=chat_id,title='Shared control owner')
        (chat_dir / (chat_id + '.json')).write_text(json.dumps(owner))
        start_app()
        wait_for("native Chiso window", lambda: native_ready("window-ready"))
        select_chat("Foreground draft check")
        wait_for("painted chat controls", lambda: has_control("Chat options"))

    if os.environ.get("CHISO_VERIFY_SHARED_VIEW") == "1":
        from replay.viewer import observe
        observe(socket_path, captures, helper, start_shared_fixture)
        raise SystemExit(0)

    start_app()
    wait_for("native Chiso window", lambda: native_ready("window-ready"))
    select_chat("Browser control check")
    wait_for("painted chat controls", lambda: has_control("Chat options"))

    if os.environ.get("CHISO_VERIFY_CAPTURE_ONLY") == "1":
        from verify_capture_mac import observe
        select_chat("Foreground draft check")
        observe(scoped_action, fixture, captures, wait_for)
        raise SystemExit(0)

    if os.environ.get("CHISO_VERIFY_BROWSER_OWNERSHIP_ONLY") == "1":
        url = f"http://127.0.0.1:{fixture.server_port}/"
        select_chat("Foreground draft check")
        prepare_composer()
        selected = action(str(socket_path), {"action":"tabs"})["active"]
        verify_chat_owned_tabs()
        raise SystemExit(0)

    if not expect_reduced:
        native("open-settings")
        wait_for("painted Chiso native settings", lambda: native_ready("settings-ready"))
        subprocess.run(["screencapture", "-x", str(captures / "chiso-settings-remote.png")], check=True)
        native("settings-top")
        subprocess.run(["screencapture", "-x", str(captures / "chiso-settings-local.png")], check=True)
        native("show-main")

        def focused_has_control(label):
            return subprocess.run([helper, "focused-window-has-control", label],
                                  capture_output=True).returncode == 0

        select_chat("Chat pop-out check")
        native("composer")
        native("type", "manual")
        wait_for("manual draft before pop-out", lambda: json.loads(native("focused-composer-state"))["draft"] == "manual")
        wait_for("session sidebar actions", lambda: native_ready("expand-focused-control", "Chat")
                 and focused_has_control("Options for Chat pop-out check"))
        native("press", "Options for Chat pop-out check")
        wait_for("Pop out action in the sessions sidebar", lambda: focused_has_control("Pop out"))
        native("press", "Pop out")
        wait_for("focused native chat pop-out", lambda: focused_has_control("Open in main app"))

        def popout_draft():
            if not focused_has_control("Open in main app"):
                return False
            state = json.loads(native("focused-composer-state"))
            return state["draft"] == "manual"

        def capture_painted_popout(name):
            destination = captures / name
            subprocess.run(["screencapture", "-x", str(destination)], check=True)
            return subprocess.run([helper, "painted-popout", str(destination)],
                                  capture_output=True).returncode == 0

        wait_for("the same chat draft in the native pop-out", popout_draft)
        wait_for("a painted native chat pop-out", lambda: capture_painted_popout("chat-popout.png"))
        native("press", "Open utility pane")
        wait_for("native pop-out utility", lambda: focused_has_control("Close utility pane"))
        wait_for("a painted native pop-out utility pane",
                 lambda: capture_painted_popout("chat-popout-utility.png"))
        native("press", "Close utility pane")
        reference = "Open chat: Foreground draft check"
        wait_for("chat reference in the native pop-out", lambda: focused_has_control(reference))
        native("right-click-focused-control", reference)
        wait_for("chat reference Pop out action", lambda: focused_has_control("Pop out"))
        native("press", "Pop out")
        wait_for("focused referenced chat pop-out",
                 lambda: focused_has_control("Open in main app") and not focused_has_control(reference))
        native("close-popout", "Open in main app")
        wait_for("source pop-out after closing the referenced chat", lambda: focused_has_control(reference))
        print("Native session sidebar and chat reference menus opened their chat windows.")
        native("press", "Open in main app")
        wait_for("main window via the pop-out action", lambda: focused_has_control("Chat options"))
        native("press", "Chat options")
        wait_for("Pop out action in the main window", lambda: focused_has_control("Pop out"))
        native("press", "Pop out")
        wait_for("refocused native chat pop-out", popout_draft)
        native("close-popout", "Open in main app")
        wait_for("native main chat after pop-out closes", lambda: focused_has_control("Chat options"))
        assert json.loads(native("state"))["draft"] == "manual"
        select_chat("Browser control check")
        native("hide-sidebar")
        print("Native chat pop-out opened as a focused window, restored the draft, opened the utility pane, and closed independently.")

    url = f"http://127.0.0.1:{fixture.server_port}/"
    def open_tab():
        try:
            return action(str(socket_path), {"action": "new_tab", "url": url})["id"]
        except AssertionError as error:
            # The control endpoint starts before Wails creates the native window.
            if any(message in str(error) for message in
                   ("could not create native browser view", "Chiso window is not open")):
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
    verify_floating_plans()
    verify_notification_cards()
    preference = f"Reduced motion: {str(expect_reduced).lower()}"
    reduced = "Reduced motion: true" in page["text"]
    print(f"WKWebView reports Reduced motion: {str(reduced).lower()}", flush=True)
    input_ref = next(line.split()[0] for line in page["elements"] if '"Name"' in line)
    button_ref = next(line.split()[0] for line in page["elements"] if '"Show name"' in line)
    wait_for("visible native browser view", lambda: action(str(socket_path), {"action": "tabs"}).get("visible"))
    action(str(socket_path), {"action": "type", "id": tab_id, "ref": input_ref, "text": "native"})
    if not reduced:
        capture("01-agent-motion")
        time.sleep(0.26)
    capture("04-reduced-motion-typing" if reduced else "02-agent-typing")
    action(str(socket_path), {"action": "type", "id": tab_id, "text": "-ok"})
    action(str(socket_path), {"action": "navigate", "id": tab_id, "url": "ftp://invalid.example"},
           error="enter a full http:// or https:// URL")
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
    background = action(str(socket_path), {"action": "inspect", "id": tab_id})
    print("Unselected WKWebView inspection:", background, flush=True)
    capture("07-unselected-tab")
    action(str(socket_path), {"action": "select_tab", "id": tab_id})
    wait_for("visible composer next to browser", lambda: native_ready("composer-visible"))
    prepare_composer()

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
        {"action": "select_tab"},
        {"action": "click", "ref": button_ref},
    ]:
        action(str(socket_path), {"id": tab_id, **command})
        label = command["action"]
        wait_for(f"composer after agent {label}", lambda: composer("abc", 2))
        if label == "scroll":
            wait_for("visible Browser scrolling", lambda: "Scroll: 100" in inspected()["text"])
    page = inspected()
    if "Browser focus: false, value: agent" not in page["text"]:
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

    if has_control("Show sidebar"):
        native("press", "Show sidebar")
        wait_for("shown sidebar", lambda: has_control("Hide sidebar"))
    select_chat("Foreground draft check")
    if has_control("Close utility pane"):
        native("press", "Close utility pane")
    wait_for("hidden Browser pane", lambda: not action(str(socket_path), {"action": "tabs"})["visible"])
    prepare_composer()
    selected = action(str(socket_path), {"action": "tabs"})["active"]

    path = str(socket_path)
    verify_chat_owned_tabs()

    target = action(path, {"action": "new_tab", "url": url, "background": True})["id"]
    check_foreground()
    assert "manual!" in inspected()["text"], "Switching chats discarded the original tab"
    background_url = url + "?background=1"
    action(path, {"action": "navigate", "id": target, "url": background_url})

    def background_page():
        page = action(path, {"action": "inspect", "id": target})
        return page if page.get("title") == "Background fixture" else None

    page = wait_for("never-shown Browser document", background_page)
    assert page["semantics"] == "DOM/ARIA" and "data" not in page, page
    assert 'main\n  heading "Browser fixture" level="1"' in page["tree"], page["tree"]
    assert 'textbox "Name" required="true"' in page["tree"], page["tree"]
    assert 'button "Show name"' in page["tree"], page["tree"]
    print("Background Browser text snapshot:", page["tree"], flush=True)
    check_foreground()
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
        check_foreground()
    page = wait_for("background fixture scroll", lambda: (
        page if (page := background_page()) and "Scroll: 120" in page["text"] else None
    ))
    native("screenshot", capture("08-never-shown-tab", target))
    for marker in ["hidden-target", "Browser key: ArrowLeft"]:
        assert marker in page["text"], page
    check_foreground()
    subprocess.run(["screencapture", "-x", str(captures / "08-foreground-chat.png")], check=True)
    action(path, {"action": "inspect", "id": target, "machine": "elsewhere"}, error="local")
    action(path, {"action": "inspect"}, error="browser tab id is required")

    # Verify browser_action evaluate in an authenticated background tab while a
    # second tab remains open and unaffected, under strict CSP.
    def inspect_title(tab, expected_title):
        try:
            page_info = action(path, {"action": "inspect", "id": tab})
        except (AssertionError, OSError):
            return None
        return page_info if page_info.get("title") == expected_title else None

    auth_tab = action(path, {"action": "new_tab", "url": url + "login", "background": True})["id"]
    check_foreground()
    login_page = wait_for("fixture sign-in page", lambda: inspect_title(auth_tab, "Fixture sign in"))
    user_ref = next(line.split()[0] for line in login_page["elements"] if '"Username"' in line)
    pass_ref = next(line.split()[0] for line in login_page["elements"] if '"Password"' in line)
    signin_ref = next(line.split()[0] for line in login_page["elements"] if '"Sign in"' in line)
    action(path, {"action": "type", "id": auth_tab, "ref": user_ref, "text": AUTH_USER})
    action(path, {"action": "type", "id": auth_tab, "ref": pass_ref, "text": AUTH_PASSWORD})
    action(path, {"action": "click", "id": auth_tab, "ref": signin_ref})
    wait_for("authenticated account page", lambda: inspect_title(auth_tab, "Authenticated Account"))
    check_foreground()

    eval_dom = action(path, {
        "action": "evaluate",
        "id": auth_tab,
        "script": (
            f"/*{EVAL_SCRIPT_CANARY}*/ ({{"
            "title: document.title, "
            "user: document.getElementById('auth-user')?.textContent, "
            "role: document.getElementById('auth-user')?.dataset.role, "
            "itemCount: document.querySelectorAll('#items li').length"
            "})"
        ),
    })
    assert eval_dom == {
        "ok": True,
        "value": {
            "title": "Authenticated Account",
            "user": f"Signed in as {AUTH_USER} ({AUTH_RESULT_MARKER})",
            "role": "member",
            "itemCount": 3,
        },
    }, eval_dom

    eval_async = action(path, {
        "action": "evaluate",
        "id": auth_tab,
        "script": (
            "const items = [...document.querySelectorAll('#items li')].map(el => el.textContent);"
            f"return await Promise.resolve({{items, httpOnlyCookieHidden: !document.cookie.includes('{AUTH_COOKIE_VALUE}')}});"
        ),
    })
    assert eval_async == {
        "ok": True,
        "value": {"items": ["Alpha", "Beta", "Gamma"], "httpOnlyCookieHidden": True},
    }, eval_async

    eval_undef = action(path, {"action": "evaluate", "id": auth_tab, "script": "void 0"})
    assert eval_undef == {"ok": True, "value": None, "undefined": True}, eval_undef

    eval_throw = action(path, {
        "action": "evaluate",
        "id": auth_tab,
        "script": f"/*{EVAL_THROW_CANARY}*/ throw new TypeError('intentional evaluate failure')",
    })
    assert eval_throw.get("ok") is False, eval_throw
    assert eval_throw["error"]["code"] == "js_exception", eval_throw
    assert eval_throw["error"]["name"] == "TypeError", eval_throw
    assert "intentional evaluate failure" in eval_throw["error"]["message"], eval_throw

    eval_reject = action(path, {
        "action": "evaluate",
        "id": auth_tab,
        "script": "Promise.reject(new Error('async reject failure'))",
    })
    assert eval_reject.get("ok") is False, eval_reject
    assert eval_reject["error"]["code"] == "js_exception", eval_reject
    assert "async reject failure" in eval_reject["error"]["message"], eval_reject

    eval_syntax = action(path, {"action": "evaluate", "id": auth_tab, "script": "const = ;"})
    assert eval_syntax.get("ok") is False, eval_syntax
    assert eval_syntax["error"]["code"] == "syntax_error", eval_syntax
    assert eval_syntax["error"]["name"] == "SyntaxError", eval_syntax
    assert eval_syntax["error"]["message"], eval_syntax

    eval_dom_node = action(path, {"action": "evaluate", "id": auth_tab, "script": "document.body"})
    assert eval_dom_node.get("ok") is False and eval_dom_node["error"]["code"] == "non_json_result", eval_dom_node

    eval_cycle = action(path, {"action": "evaluate", "id": auth_tab, "script": "const a = {}; a.self = a; return a;"})
    assert eval_cycle.get("ok") is False and eval_cycle["error"]["code"] == "non_json_result", eval_cycle

    eval_large = action(path, {"action": "evaluate", "id": auth_tab, "script": "'x'.repeat(100000)"})
    assert eval_large.get("ok") is False and eval_large["error"]["code"] == "result_too_large", eval_large

    action(path, {"action": "evaluate", "script": "document.title"}, error="browser tab id is required")
    action(path, {"action": "evaluate", "id": "browser-invalid-999", "script": "document.title"},
           error="native browser tab not found")
    action(path, {"action": "evaluate", "id": auth_tab, "script": "   "}, error="script is required")
    action(path, {"action": "evaluate", "id": auth_tab, "selector": "body", "script": "document.title"},
           error="evaluate does not accept ref or selector")
    action(path, {"action": "evaluate", "id": auth_tab, "script": "'" + "a" * 17000 + "'"},
           error="Browser command too large")
    action(path, {"action": "evaluate", "id": auth_tab, "script": "document.title", "machine": "elsewhere"},
           error="local")

    eval_mark = action(path, {
        "action": "evaluate",
        "id": auth_tab,
        "script": "document.documentElement.dataset.evalScope = 'auth-only'; return document.documentElement.dataset.evalScope;",
    })
    assert eval_mark == {"ok": True, "value": "auth-only"}, eval_mark
    second_tab_eval = action(path, {
        "action": "evaluate",
        "id": tab_id,
        "script": "({ title: document.title, evalScope: document.documentElement.dataset.evalScope ?? null })",
    })
    assert second_tab_eval == {
        "ok": True,
        "value": {"title": "Native browser check", "evalScope": None},
    }, second_tab_eval
    assert "manual!" in inspected()["text"], "Second tab DOM state changed after evaluate on authenticated tab"
    check_foreground()

    backend_log = app_support / "local/server.log"
    audited_logs = {
        "desktop_app_log": log.read_text(errors="replace") if log.exists() else "",
        "bundled_server_log": backend_log.read_text(errors="replace") if backend_log.exists() else "",
        "mcp_stderr": "".join(mcp_stderr_chunks),
    }
    forbidden_tokens = [
        EVAL_SCRIPT_CANARY,
        EVAL_THROW_CANARY,
        AUTH_RESULT_MARKER,
        AUTH_PASSWORD,
        AUTH_COOKIE_VALUE,
        "intentional evaluate failure",
        "async reject failure",
    ]
    for source_name, content in audited_logs.items():
        for token in forbidden_tokens:
            if token in content:
                raise AssertionError(f"Sensitive evaluate token leaked into {source_name}")
    (captures / "evaluate-verification-summary.json").write_text(json.dumps({
        "authenticated_dom_query": "PASS",
        "async_statement_and_csp": "PASS",
        "undefined_result": "PASS",
        "thrown_exception_structured_error": "PASS",
        "rejected_promise_structured_error": "PASS",
        "syntax_error_structured_error": "PASS",
        "non_json_and_circular_rejected": "PASS",
        "oversized_result_and_script_bounded": "PASS",
        "invalid_missing_remote_tab_rejected": "PASS",
        "second_tab_unaffected": "PASS",
        "logs_audited_bytes": {name: len(text) for name, text in audited_logs.items()},
        "logs_clean": True,
    }, indent=2) + "\n")
    print("Native Browser evaluate passed: authenticated DOM query under strict CSP, structured errors, bounds, invalid tab rejection, second tab isolation, and clean logs.", flush=True)

    native("type", "Z")
    wait_for("human input at the second chat’s original caret", lambda: composer("abZc", 3))

    native("hide-sidebar")
    native("press", "Open utility pane")
    wait_for("background tab control", lambda: has_control("Background fixture"))
    native("press", "Background fixture")
    wait_for("revealed background tab", lambda: action(path, {"action": "tabs"})["active"] == target
             and action(path, {"action": "tabs"})["visible"])
    assert "hidden-target" in background_page()["text"]
    native("screenshot", capture("09-reopened-tab", target))
    subprocess.run(["screencapture", "-x", str(captures / "09-browser-reopened.png")], check=True)
    native("press", "Close Background fixture tab")
    wait_for("closed native view", lambda: all(
        tab["id"] != target for tab in action(path, {"action": "tabs"})["tabs"]
    ))
    action(path, {"action": "inspect", "id": target}, error="native browser tab not found")
    action(path, {"action": "evaluate", "id": target, "script": "document.title"}, error="native browser tab not found")
    print("Native Browser MCP verified the never-shown tab, preserved the other chat draft and pane selection, and rejected remote or closed targets.")
    if not expect_reduced:
        from verify_recovery_mac import verify_native_recovery
        verify_native_recovery(native, native_ready, select_chat, chat_dir, captures)
        try:
            verify_native_draft_recovery(native, native_ready, select_chat, wait_for, bundle,
                                  home, data_home, server_url, log, captures, proxy)
        except Exception as error:
            (captures / 'native-draft-recovery-failure.json').write_text(json.dumps(
                {'status':'FAIL','error':str(error),'proxy':proxy.state},indent=2)+'\n')
            raise
    if reduced:
        raise AssertionError(f"Expected {preference} in WKWebView but this runner enabled Reduce Motion")
except Exception:
    subprocess.run(["screencapture", "-x", str(captures / "failure-app.png")], check=False)
    backend_log = app_support / 'local/server.log'
    if backend_log.exists():
        shutil.copy2(backend_log, captures / 'failure-bundled-server.log')
    try:
        print("Native browser state on failure:", json.dumps(action(str(socket_path), {"action": "tabs"}), sort_keys=True), flush=True)
    except Exception as diagnostics_error:
        print("Native browser state unavailable:", diagnostics_error, flush=True)
    if log.exists():
        print("Isolated Mac app log (last 4000 characters):")
        print(log.read_text(errors="replace")[-4000:])
    raise
finally:
    if os.environ.get("REPLAY_WINDOW_OUTPUT"):
        subprocess.run([os.environ["REPLAY_WINDOW_OBSERVER"], os.environ["REPLAY_WINDOW_OUTPUT"],
                        "--quit", str(bundle)], check=True)
    else:
        subprocess.run(
            ["osascript", "-e", 'with timeout of 15 seconds', "-e",
             'tell application id "io.ampbox.muxterm.desktop" to quit', "-e", "end timeout"],
            check=False,
        )
    fixture.shutdown()
    fixture.server_close()
    proxy.shutdown()
    proxy.server_close()
    shutil.rmtree(home)
