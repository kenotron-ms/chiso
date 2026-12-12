#!/usr/bin/env python3
"""Resolve one version for the APK and its bundled Chiso executable."""
import argparse
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def metadata(version=""):
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    version = version.removeprefix("v")
    if not version:
        tag = subprocess.check_output(["git", "describe", "--tags", "--abbrev=0", "HEAD"], cwd=ROOT, text=True).strip()
        version = f"{tag.removeprefix('v')}+android.{commit[:8]}"
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:\+android\.([0-9a-f]{8,40}))?", version)
    if not match:
        raise ValueError("Expected MAJOR.MINOR.PATCH, optionally followed by +android.COMMIT")
    major, minor, patch = map(int, match.group(1, 2, 3))
    if minor >= 1000 or patch >= 1000:
        raise ValueError("Android minor and patch version fields must be below 1000")
    code = major * 1000000 + minor * 1000 + patch
    if not 1 <= code <= 2100000000:
        raise ValueError("Android version code is outside the supported range")
    return {"version": version, "version_code": code, "commit": commit}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", default="")
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    try:
        value = metadata(args.version)
    except (ValueError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    if args.github_output:
        with args.github_output.open("a") as output:
            output.writelines(f"{key}={item}\n" for key, item in value.items())
    print(json.dumps(value))
