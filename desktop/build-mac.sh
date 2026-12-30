#!/bin/sh
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo "Build this app on the Mac where it will run." >&2
  exit 1
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
if [ ! -d web/node_modules ]; then
  npm ci --prefix web
fi
NODE_OPTIONS="--max-old-space-size=6144 ${NODE_OPTIONS:-}" npm run build --prefix web

app="desktop/bin/Chiso.app"
# Remove files from an earlier build, including formerly bundled Node and SDKs.
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp native/crush/upstream-LICENSE.md "$app/Contents/Resources/Crush-LICENSE.md"
cp desktop/build/Info.plist "$app/Contents/Info.plist"
cp desktop/build/Chiso.icns "$app/Contents/Resources/Chiso.icns"
go build -o "$app/Contents/MacOS/chiso-server" ./cmd/chiso
ln -s chiso-server "$app/Contents/MacOS/muxterm-server"
(cd desktop && go build -tags production -o "../$app/Contents/MacOS/chiso" .)
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app/Contents/MacOS/chiso-server"
codesign --force --sign - "$app"
echo "Built $app"
