"""Check the standalone observer against a disposable, focused WKWebView."""
import json
from pathlib import Path
import subprocess
import sys
import time

output, source_binary, observer_binary = map(Path, sys.argv[1:])


def read(name):
    return json.loads((output / name).read_text())


def save(name, data):
    (output / name).write_text(json.dumps(data, indent=2) + "\n")


def wait_file(name, process, timeout):
    deadline = time.monotonic() + timeout
    while not (output / name).exists():
        if process.poll() is not None:
            raise RuntimeError(f"{name} missing at child exit {process.returncode}")
        if time.monotonic() >= deadline:
            raise TimeoutError(name)
        time.sleep(0.05)


def reap(child, name, exits):
    try:
        child.wait(timeout=8)
        forced = False
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()
        forced = True
    exits[name] = dict(pid=child.pid, returncode=child.returncode, forced=forced)


def observe():
    exits = {}
    source = subprocess.Popen([source_binary, output, "--preflight"])
    try:
        wait_file("window.json", source, 20)
        assert read("window.json")["pid"] == source.pid
        observer = subprocess.Popen([observer_binary, output])
        try:
            wait_file("observer-ready.json", observer, 15)
            time.sleep(3)
        finally:
            (output / "detached").touch()
            reap(observer, "observer", exits)
    finally:
        (output / "read-source").touch()
        reap(source, "source", exits)
        save("exits.json", exits)
    assert all(child["returncode"] == 0 for child in exits.values()), exits

    before = read("window.json")
    after = read("source-after.json")
    timing = read("capture-request.json")["t"]
    journal = read("compositor.json")
    rows = journal["rows"]
    matched = [r for r in rows if r["status"] == 0 and isinstance(r.get("id"), int)
               and before["source"]["id"] < r["id"] < after["source"]["id"]
               and before["t"] <= timing <= r["received"] <= min(timing + 5000, after["t"])]
    unique = list(dict.fromkeys(r["id"] for r in matched))
    target = read("filter.json")
    checks = {
        "matchedTwoIDs": len(unique) >= 2,
        "focusHeld": all(v["key"] and v["source"]["focused"] and v["source"]["field"] == "draft"
                         for v in (before, after)) and after["keyLosses"] == after["source"]["blurs"] == 0,
        "windowMatched": (target["pid"], target["id"]) == (source.pid, before["window"]),
        "observerNonactivating": not read("appkit.json")["active"],
        "geometry": target["width"] == 1280 and target["height"] == 800
                    and [before["source"][k] for k in ("width", "height")] == [1280, 800],
        "stopped": journal["atStop"] == journal["afterStop"] and not (output / "capture-stop-error.json").exists(),
    }
    save("result.json", dict(checks=checks, distinctIDs=unique, matchedSamples=len(matched),
                             firstMatches=matched[:5], before=before, after=after))
    if not all(checks.values()):
        raise RuntimeError(checks)


if __name__ == "__main__":
    try:
        observe()
    except Exception as error:
        save("failure.json", {"error": repr(error)})
        raise
