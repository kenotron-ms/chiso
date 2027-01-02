#!/bin/bash
set -eu
for ((i=0; i<180; i++)); do
  if test -s web/dist/build.stamp && test "$(cat web/dist/build.stamp)" != "$REPLAY_BUILD_STAMP"; then
    exec air "$@"
  fi
  sleep 1
done
exit 1
