#!/bin/sh
# Platform exports preserve the original Gemini bowl raster artwork.
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
exec uv run --script "$root/web/scripts/build-chiso-icons.py" --native-only
