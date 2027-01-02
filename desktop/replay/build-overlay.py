"""Add one view-scoped IPC probe to the disposable Mac build only."""
import json
import os
from pathlib import Path

assert os.environ["GITHUB_ACTIONS"] == "true"
desktop = Path(__file__).resolve().parents[1]
original = desktop / "browser_control.go"
switch = '\tcase "select_tab":'
content = original.read_text()
assert content.count(switch) == 1
instrumented = Path(os.environ["RUNNER_TEMP"]) / "browser_control.go"
instrumented.write_text(content.replace(switch,
    '\tcase "replay_mouse_pair":\n\t\treturn c.replayMousePair(command)\n' + switch))
probe = instrumented.with_name("replay_mouse_darwin.go")
probe.write_bytes((desktop / "replay/mouse-pair.go.in").read_bytes())
print(json.dumps({"Replace": {
    str(original): str(instrumented),
    str(desktop / "replay_mouse_darwin.go"): str(probe),
}}))
