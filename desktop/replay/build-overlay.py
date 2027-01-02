"""Instrument only the disposable Mac app and its dev-local capture loop."""
import json
import os
from pathlib import Path

assert os.environ["GITHUB_ACTIONS"] == "true"
desktop = Path(__file__).resolve().parents[1]
temp = Path(os.environ["RUNNER_TEMP"])
replacements = {}


def insert(original, anchor, extra):
    content = original.read_text()
    assert content.count(anchor) == 1
    instrumented = temp / original.name
    instrumented.write_text(content.replace(anchor, extra + anchor))
    replacements[str(original)] = str(instrumented)


insert(desktop / "browser_control.go", '\tcase "select_tab":', '''
    case "replay_present", "replay_hide":
        return c.replayPresentation(command)
    case "replay_mouse_pair":
        return c.replayMousePair(command)
''')
for name in ["presentation", "mouse-pair"]:
    probe = temp / ("replay_" + name.replace("-", "_") + "_darwin.go")
    probe.write_bytes((desktop / ("replay/" + name + ".go.in")).read_bytes())
    replacements[str(desktop / probe.name)] = str(probe)

insert(desktop.parent / "internal/server/chat_browser_mac.go", '\tfor ctx.Err() == nil {', '''
    var presentation struct { Presented bool }
    if err := macBrowserAction(ctx, client, chat, "replay_present", id, &presentation); err != nil || !presentation.Presented {
        log.Printf("replay presentation failed: %v", err)
        return
    }
    defer func() {
        cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
        defer cancel()
        if err := macBrowserAction(cleanup, client, chat, "replay_hide", id, &presentation); err != nil {
            log.Printf("replay hide failed: %v", err)
        }
    }()
''')

# The front tab sends its ordinary viewport layout every 800 ms. Keep the
# verified sibling drawable across those calls while its covering tab is active.
layout_file = desktop / "browser_darwin.go"
layout = layout_file.read_text()
for old, new in [
    ("type browserTab struct {", "type browserTab struct {\n\treplayCoveredBy string"),
    ("C.browserShow(tab.view, C.bool(show))", """if !visible || active == "" || tab.replayCoveredBy != active || rect.Width <= 0 || rect.Height <= 0 {
                C.browserShow(tab.view, C.bool(show))
            }"""),
]:
    assert layout.count(old) == 1
    layout = layout.replace(old, new)
instrumented_layout = temp / layout_file.name
instrumented_layout.write_text(layout)
replacements[str(layout_file)] = str(instrumented_layout)

print(json.dumps({"Replace": replacements}))
