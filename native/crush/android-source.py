#!/usr/bin/env python3
"""Select upstream's portable SQLite backend in an isolated Android build copy."""
import json
import os
import pathlib
import shutil
import subprocess
import sys
from source import prepare

prepare()

out = pathlib.Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=True)
module = json.loads(subprocess.check_output([
    "go", "list", "-m", "-json", "github.com/charmbracelet/crush"
], text=True))
assert module["Version"] == "v1.2.2-0.20261225223547-04b3db339972", "Review Android patch for new Crush source"
if not module.get("Dir"):
    module = json.loads(subprocess.check_output([
        "go", "mod", "download", "-json", module["Path"] + "@" + module["Version"]
    ], text=True))
root = pathlib.Path(module["Dir"])
source = out / "upstream"
# Never patch shared module-cache bytes or keep a separately published fork.
if source.exists():
    def writable_remove(function, path, _error):
        os.chmod(pathlib.Path(path).parent, 0o755)
        os.chmod(path, 0o755)
        function(path)
    shutil.rmtree(source, onerror=writable_remove)
shutil.copytree(root, source)
source.chmod(0o755)
for directory in source.rglob("*"):
    if directory.is_dir():
        directory.chmod(0o755)
for name, selection in [("connect_modernc.go", "!android && "), ("connect_ncruces.go", "android || ")]:
    target = source / "internal/db" / name
    first, rest = target.read_text().split("\n", 1)
    assert first.startswith("//go:build ")
    target.chmod(0o644)
    target.write_text("//go:build " + selection + "(" + first.removeprefix("//go:build ") + ")\n" + rest)
repo = pathlib.Path(__file__).resolve().parents[2]
modfile = out / "android.go.mod"
shutil.copyfile(repo / "go.mod", modfile)
shutil.copyfile(repo / "go.sum", out / "android.go.sum")
subprocess.run(["go", "mod", "edit", "-modfile=" + str(modfile),
                "-replace=github.com/charmbracelet/crush=" + str(source)], check=True)
print(modfile)
