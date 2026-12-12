#!/usr/bin/env bash
set -euo pipefail
test -f /.dockerenv
test "${GITHUB_ACTIONS:-}" = true
export PATH=/home/twin/.local/bin:/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin
mkdir -p /home/twin/logs
npm --prefix web ci --prefer-offline > /home/twin/logs/web-install.log 2>&1
npm --prefix sdk-chat ci --prefer-offline > /home/twin/logs/sdk-install.log 2>&1
(cd web && npx playwright install chromium) > /home/twin/logs/browser-install.log 2>&1
npm --prefix web run build > /home/twin/logs/web-build.log 2>&1
go build -o /home/twin/chiso-candidate ./cmd/chiso > /home/twin/logs/go-build.log 2>&1
export CHISO_VERIFY_BINARY=/home/twin/chiso-candidate
node web/scripts/verify-unified-transport.mjs
