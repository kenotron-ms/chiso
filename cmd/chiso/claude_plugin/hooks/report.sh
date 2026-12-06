#!/bin/sh
set -eu
chiso_hook_bridge=${CHISO_CLAUDE_BRIDGE-${MUXTERM_CLAUDE_BRIDGE-}}
exec "${chiso_hook_bridge:?}" session claude-hook "$1"
