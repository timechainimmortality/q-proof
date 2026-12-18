#!/bin/sh
# Builds QProof_chrome.zip the same way every time and prints its SHA-256.
# Anyone can run this on a clean checkout and compare the fingerprint with the one published with the release.
# Needs Node and npm; the engine's own dependencies are installed from the lockfiles (npm ci).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)

# 1. Rebuild the engine from source: the phone engine first (the extension's copy is built from the same
#    source), then the extension's LavaMoat build, which must match qproof-engine.js here byte for byte.
(cd "$root/core" && npm ci --silent)
(cd "$root/companion" && npm ci --silent)
(cd "$root/companion-ios/engine" && npm ci --silent && node build.mjs >/dev/null)
cp "$here/qproof-engine.js" "$here/qproof-engine.js.committed"
"$here/engine/build-engine.sh" >/dev/null
if ! cmp -s "$here/qproof-engine.js" "$here/qproof-engine.js.committed"; then
  mv "$here/qproof-engine.js.committed" "$here/qproof-engine.js"
  echo "qproof-engine.js here differs from the engine built from source." >&2
  exit 1
fi
rm "$here/qproof-engine.js.committed"

# 2. Zip the extension with fixed file order, fixed dates and no extra metadata.
out="$here/dist"
rm -rf "$out"; mkdir -p "$out/stage/companion-chrome"
cd "$here"
files="manifest.json background.js app.html app.css strings.js ses-compat.js app.js ui.js qproof-engine.js README.md icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png"
for f in $files; do
  mkdir -p "$out/stage/companion-chrome/$(dirname "$f")"
  cp "$f" "$out/stage/companion-chrome/$f"
done
cd "$out/stage"
find companion-chrome -exec touch -h -d '2026-01-01 00:00:00 UTC' {} +
find companion-chrome -type f | LC_ALL=C sort | TZ=UTC zip -X -q -D "$out/QProof_chrome.zip" -@
cd "$out"; rm -rf stage

echo "Built $out/QProof_chrome.zip"
sha256sum QProof_chrome.zip 2>/dev/null || shasum -a 256 QProof_chrome.zip
