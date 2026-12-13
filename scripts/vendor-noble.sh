#!/bin/sh
# Rebuilds docs/vendor/noble.js from pinned npm versions.
set -e
tmp=$(mktemp -d)
cd "$tmp"
npm init -y >/dev/null
npm install @noble/curves@2.5.0 @noble/hashes@2.5.0 esbuild@0.25 >/dev/null
cat > entry.mjs <<'JS'
export { bls12_381 } from '@noble/curves/bls12-381.js';
export { ed25519 } from '@noble/curves/ed25519.js';
export { sha256 } from '@noble/hashes/sha2.js';
export { hkdf } from '@noble/hashes/hkdf.js';
JS
npx esbuild entry.mjs --bundle --format=esm --minify --legal-comments=inline --outfile=noble.js
cd - >/dev/null
cp "$tmp/noble.js" docs/vendor/noble.js
echo "docs/vendor/noble.js rebuilt"
