"""Observe snapshots of a single never-selected chat-owned WKWebView on Mac CI."""

import base64
import json
import os
import time
from uuid import uuid4


def source_document():
    return f"""<!doctype html><meta charset="utf-8"><title>Capture probe</title>
<style>html {{background:#be3048}}</style>
<textarea id="draft"></textarea>
<button id="paint" onclick="document.documentElement.style.background='#287c50'">Paint</button>
<script>document.documentElement.dataset.load='{uuid4()}';</script>""".encode()


def observe(scoped_action, fixture, captures, wait_for):
    from PIL import Image

    owner = "a" * 32
    report = {"sha": os.environ["GITHUB_SHA"], "owner": owner, "frames": {}}
    expected_draft = "Unsaved Mac draft"

    def call(action, **fields):
        status, data = scoped_action(owner, action=action, **fields)
        if status != 200:
            raise RuntimeError(f"{action} returned {status}: {data}")
        return data

    target = call("new_tab", background=True,
                  url=f"http://127.0.0.1:{fixture.server_port}/capture-target")["id"]
    report["target"] = target

    def state():
        return call("evaluate", id=target, script="""
            return {marker: document.documentElement.dataset.load || '',
                    draft: document.querySelector('#draft')?.value ?? null,
                    background: getComputedStyle(document.documentElement).backgroundColor,
                    width: innerWidth, height: innerHeight};
        """)["value"]

    def listing():
        tabs = call("tabs")
        assert [item["id"] for item in tabs["tabs"]] == [target], tabs
        assert tabs["active"] != target, tabs
        return tabs

    def sample(label, color):
        # Allow a bounded paint delay. Save the last JPEG even on mismatch.
        samples = report["frames"][label] = []
        path = captures / f"{label}.jpg"
        for attempt in range(4):
            listing()
            response = call("screenshot", id=target)
            assert response["mimeType"] == "image/jpeg"
            path.write_bytes(base64.b64decode(response["data"], validate=True))
            with Image.open(path) as image:
                width, height = image.size
                rgb = image.convert("RGB").getpixel((width // 2, height // 2))
            samples.append({"width": width, "height": height, "centerRGB": rgb})
            if all(abs(a - b) <= 12 for a, b in zip(rgb, color)):
                return True
            if attempt < 3:
                time.sleep(0.25)
        return False

    try:
        assert target.startswith(owner + ":")
        wait_for("source document", lambda: state().get("marker"))
        report["initial"] = state()
        assert report["initial"]["draft"] == ""
        call("type", id=target, selector="#draft", text=expected_draft)
        report["before"] = state()
        red = sample("red", (190, 48, 72))
        call("click", id=target, selector="#paint")
        report["afterClick"] = state()
        green = sample("green", (40, 124, 80))

        # Each scoped command closes its own IPC connection. Issue no queries
        # during the pause, then rediscover before requesting another frame.
        paused = time.monotonic()
        time.sleep(2)
        report["capturePauseSeconds"] = time.monotonic() - paused
        report["reattached"] = listing()
        report["after"] = state()
        replacement = sample("reattached", (40, 124, 80))
        assert fixture.document_requests == 1
        for phase in ["before", "afterClick", "after"]:
            assert report[phase]["marker"] == report["initial"]["marker"]
            assert report[phase]["draft"] == expected_draft
        assert red and green and replacement, report["frames"]
        report["passed"] = True
    finally:
        report["documentRequests"] = getattr(fixture, "document_requests", 0)
        (captures / "observation.json").write_text(json.dumps(report, indent=2) + "\n")
