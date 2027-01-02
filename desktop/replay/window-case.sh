#!/bin/bash
set -eu
export REPLAY_WINDOW_OUTPUT="$1"
export REPLAY_DISPLAY="$2"
exec python3 desktop/verify-browser-control-mac.py
