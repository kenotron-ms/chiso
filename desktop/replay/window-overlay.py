"""Prepare a Go overlay for one hosted branch build, without editing the candidate."""
import json
import os
from pathlib import Path

assert os.environ["GITHUB_REF"] == "refs/heads/experiment/browser-factory-replay"
assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"
source = Path("desktop/browser_darwin.go").resolve()
body = source.read_text()
inserts = {
    "    BOOL captureOnly;": "    NSWindow* replayWindow;\n    NSView* replayParent;\n    NSView* replayBadge;\n",
    "static void browserShow(": Path("desktop/replay/window-host.inc").read_text() + "\n",
    "    browser.hidden = !show && !capturing;":
        "    replayHost(browser, browser->captureOnly);\n    if (browser->replayWindow) browser.alphaValue = 1;\n",
    "    NSView* container = view.superview;\n    NSWindow* window = (NSWindow*)windowPtr;":
        "    if (((ChisoUtilityBrowser*)view)->replayWindow) return;\n",
}
for anchor, addition in inserts.items():
    assert body.count(anchor) == 1, anchor
    body = body.replace(anchor, addition + anchor)
temp = Path(os.environ["RUNNER_TEMP"])
copy = temp / "window-browser.go"
copy.write_text(body)
(temp / "window-overlay.json").write_text(json.dumps({"Replace": {str(source): str(copy)}}))

# The ordinary dev-local process owns the JPEG polling loop. Overlay only
# its build in the paused comparison. The native capture lease stays open.
if os.environ.get("REPLAY_PAUSE_JPEG") == "true":
    source = Path("internal/server/chat_browser_mac.go").resolve()
    body = source.read_text()
    anchor = "for ctx.Err() == nil {"
    assert body.count(anchor) == 1
    gate = Path("desktop/replay/jpeg-pause.inc").read_text()
    body = body.replace(anchor, gate)
    published = "cast.publish(shot.Data, geometry)"
    assert body.count(published) == 1
    body = body.replace(published, published + "\n\t\tcompleted++")
    copy = temp / "paused-mac-producer.go"
    copy.write_text(body)
    (temp / "producer-overlay.json").write_text(json.dumps({"Replace": {str(source): str(copy)}}))
