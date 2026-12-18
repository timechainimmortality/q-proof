#!/bin/sh
# Builds ../qproof-engine.js: the Q-Proof engine from companion-ios/engine/src, with LavaMoat.
# LAVAMOAT_GENERATE=1 regenerates lavamoat/webpack/policy.json; review any change to it before committing.
set -eu
cd "$(dirname "$0")"
node crypto-block/build.mjs
npm ci --silent --install-links
./node_modules/.bin/webpack --config webpack.config.cjs >/dev/null
node quiet-probes.mjs dist/qproof-engine.js
cp dist/qproof-engine.js ../qproof-engine.js
echo "built qproof-engine.js (LavaMoat)"
