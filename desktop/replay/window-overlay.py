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
