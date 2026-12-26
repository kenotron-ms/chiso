#!/usr/bin/env python3
"""Collect notices from the modules actually linked into the native APK."""
import json
import pathlib
import subprocess
import sys

modfile, output = sys.argv[1:]
raw = subprocess.check_output(["go", "list", "-modfile=" + modfile, "-deps", "-json", "./cmd/chiso"], text=True)
decoder = json.JSONDecoder()
modules = {}
while raw.strip():
    raw = raw.lstrip()
    package, end = decoder.raw_decode(raw)
    raw = raw[end:]
    module = package.get("Module")
    if not module or module.get("Main"):
        continue
    location = module.get("Replace", module).get("Dir")
    if location:
        modules[(module["Path"], module.get("Version", "local"))] = pathlib.Path(location)
repo = pathlib.Path(__file__).resolve().parents[2]
parts = ["Chiso native agent — third-party notices\n", (repo / "LICENSE").read_text(),
         "\nCrush upstream license\n", (repo / "native/crush/upstream-LICENSE.md").read_text()]
for (name, version), directory in sorted(modules.items()):
    files = sorted(p for p in directory.iterdir() if p.is_file() and p.name.lower() in {
        "license", "license.md", "license.txt", "licence", "licence.md", "copying", "notice", "notice.txt", "notice.md"
    })
    parts.append("\n\n" + name + " " + version + "\n")
    for file in files:
        parts.append("\n" + file.name + "\n" + file.read_text(errors="replace"))
pathlib.Path(output).write_text("\n".join(parts))
