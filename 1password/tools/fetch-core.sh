#!/bin/sh
# Fetches core.wasm (= nodejs/core_bg.wasm of @1password/sdk-core 0.6.0, MIT) and the matching glue
# source, verifies the pinned SHA-256, and regenerates src/opcore.js.
set -eu
cd "$(dirname "$0")/.."
WASM_SHA256=1ac47b081774f0629462270b6a5564bc1a4d6744ab43264bf6427ec367ae425a
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL https://registry.npmjs.org/@1password/sdk-core/-/sdk-core-0.6.0.tgz -o "$tmp/core.tgz"
tar -xzf "$tmp/core.tgz" -C "$tmp" package/nodejs/core_bg.wasm package/nodejs/core.js
echo "$WASM_SHA256  $tmp/package/nodejs/core_bg.wasm" | shasum -a 256 -c -
cp "$tmp/package/nodejs/core_bg.wasm" core.wasm
node tools/gen-opcore.mjs "$tmp/package/nodejs/core.js" > src/opcore.js
echo "core.wasm and src/opcore.js are up to date"
