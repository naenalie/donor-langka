# Vendored cryptography

`noble.js` is a single ES module bundle of two audited, MIT-licensed libraries by Paul Miller:

- `@noble/curves` 2.5.0 (BLS12-381 pairing, hash-to-curve, Ed25519)
- `@noble/hashes` 2.5.0 (SHA-256, HKDF)

It is bundled so that the same file loads in Node 22, in the page and inside module Web Workers, with no install step and no bare import specifiers. Rebuild with `scripts/vendor-noble.sh`. Licence: `LICENSE-noble`.

Only the curve arithmetic comes from noble. The protocol, encodings, proofs, matching logic and servers in this repository are written for this project.
