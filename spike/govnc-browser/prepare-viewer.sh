#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work=$1
[[ $work == /* && ! -e "$work/novnc.tar.gz" ]] || { echo 'Use a fresh absolute artifact directory.' >&2; exit 1; }
mkdir -p "$work/public" "$work/novnc"
chmod 700 "$work"
curl --fail --location --retry 2 https://github.com/novnc/noVNC/archive/63107bd06d9e1f6136ff21aeda8cd62cbf0d433e.tar.gz -o "$work/novnc.tar.gz"
checksum='06dac239be3973ed79a00e357a68aab996e6ed2fd496ee2cc6e6a34020344ac9'
if command -v sha256sum >/dev/null 2>&1; then
  printf '%s  %s\n' "$checksum" "$work/novnc.tar.gz" | sha256sum -c -
else
  printf '%s  %s\n' "$checksum" "$work/novnc.tar.gz" | shasum -a 256 -c -
fi
tar -xzf "$work/novnc.tar.gz" --strip-components=1 -C "$work/novnc"
../../web/node_modules/.bin/esbuild "$work/novnc/core/rfb.js" --bundle --format=esm --minify --legal-comments=eof --outfile="$work/public/rfb.js"
cp *.html *.css client.js input.js cursor.js guacamole-keyboard.js THIRD_PARTY_NOTICES.txt "$work/public/"
cp "$work/novnc/LICENSE.txt" "$work/public/novnc-LICENSE.txt"
