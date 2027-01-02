#!/bin/bash
set -eu
for ((i=0; i<180; i++)); do
  if test -s web/dist/build.stamp && test "$(cat web/dist/build.stamp)" != "$REPLAY_BUILD_STAMP"; then
    if [[ "${REPLAY_PAUSE_JPEG:-}" == true ]]; then
      export GOFLAGS="-overlay=$RUNNER_TEMP/producer-overlay.json"
    fi
    exec air "$@"
  fi
  sleep 1
done
exit 1
