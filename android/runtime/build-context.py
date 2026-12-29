#!/usr/bin/env python3
"""Stream only Chiso build inputs to Docker (never credentials or node_modules)."""
import pathlib
import sys
import tarfile

root = pathlib.Path(__file__).resolve().parents[2]
inputs = ["go.mod", "go.sum", "guidance.go", "context/output-quality.md",
          ".amplifier/skills/chiso-coordination/SKILL.md",
          "cmd", "internal", "native", "sdk-chat", "web/embed.go",
          "web/dist", "web/dist-public", "android/runtime"]

def include(info):
    parts = pathlib.PurePosixPath(info.name).parts
    if any(part == ".source.lock" or part.startswith(".source-") for part in parts):
        return None
    if parts[:3] == ("native", "crush", "upstream") and len(parts) > 3 and parts != ("native", "crush", "upstream", "go.mod"):
        return None
    if any(part in {"node_modules", "__pycache__", "build", ".gradle"} for part in pathlib.PurePosixPath(info.name).parts):
        return None
    return info

with tarfile.open(fileobj=sys.stdout.buffer, mode="w|") as archive:
    archive.add(root / "android/runtime/Dockerfile", arcname="Dockerfile")
    for entry in inputs:
        archive.add(root / entry, arcname=entry, filter=include)
