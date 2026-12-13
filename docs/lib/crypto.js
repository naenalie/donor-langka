// Group operations used by the protocol, on BLS12-381 (type-3 pairing):
//   G1: hashes of request keys, commitments, signatures  (48-byte compressed)
//   G2: the doctor's public key and the bank's session key (96-byte compressed)
//   GT: pairing outputs, never sent; only a 16-byte tag and an 8-byte pad derived from them are.

import { bls12_381 as bls, ed25519, sha256 } from '../vendor/noble.js';
import { utf8 } from './wire.js';

export const G1 = bls.G1.Point;
export const G2 = bls.G2.Point;
const Fr = bls.fields.Fr;
const Fp12 = bls.fields.Fp12;
export const ORDER = Fr.ORDER;

const DST_H1 = 'DONORLANGKA-V1-H1-BLS12381G1_XMD:SHA-256_SSWU_RO_';
const DST_H2 = 'DONORLANGKA-V1-H2-BLS12381G1_XMD:SHA-256_SSWU_RO_';

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

const toBig = (u8) => { let x = 0n; for (const b of u8) x = (x << 8n) | BigInt(b); return x; };
const toBytes32 = (x) => { const o = new Uint8Array(32); for (let i = 31; i >= 0; i--) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };

// Uniform non-zero scalar (48 random bytes reduced mod q, bias < 2^-128).
export function randomScalar() {
  for (;;) { const x = toBig(randomBytes(48)) % ORDER; if (x !== 0n) return x; }
}
export const scalarToBytes = (x) => toBytes32(x);
export function scalarFromBytes(u8) {
  const x = toBig(u8);
  if (u8.length !== 32 || x === 0n || x >= ORDER) throw new Error('skalar tidak sah');
  return x;
}
export const invert = (x) => Fr.inv(x);
const mod = (x) => ((x % ORDER) + ORDER) % ORDER;

export function hashToScalar(...parts) {
  const h = sha256(concat(utf8('DONORLANGKA-V1-scalar'), ...parts.map(lenPrefixed)));
  const h2 = sha256(concat(h, utf8('2')));
  return mod(toBig(concat(h, h2.subarray(0, 16)))) || 1n;
}

export function concat(...arrs) {
  const out = new Uint8Array(arrs.reduce((s, a) => s + a.length, 0));
  let p = 0;
  for (const a of arrs) { out.set(a, p); p += a.length; }
  return out;
}
function lenPrefixed(u8) {
  const b = u8 instanceof Uint8Array ? u8 : utf8(String(u8));
  const l = new Uint8Array(4);
  new DataView(l.buffer).setUint32(0, b.length);
  return concat(l, b);
}

// H1(x ‖ ID_C ‖ epoch): binds a request key to one hospital and one validity
// period, so a signature cannot be replayed by another hospital or next week.
export function H1(key, hospitalId, epoch) {
  return bls.G1.hashToCurve(concat(lenPrefixed(key), lenPrefixed(hospitalId), lenPrefixed(epoch)), { DST: DST_H1 });
}

// H2: G1 -> G1, applied to a commitment before it is signed.
export const H2 = (P) => bls.G1.hashToCurve(P.toBytes(true), { DST: DST_H2 });

export const g1FromBytes = (u8) => { const P = G1.fromBytes(u8); P.assertValidity(); if (P.is0()) throw new Error('titik nol'); return P; };
export const g2FromBytes = (u8) => { const P = G2.fromBytes(u8); P.assertValidity(); if (P.is0()) throw new Error('titik nol'); return P; };
export const ptBytes = (P) => P.toBytes(true);

export function pairing(P, Q) { return bls.pairing(P, Q); }

// Pairing against a fixed G2 point many times: build Miller-loop lines once.
export function fixedG2(Q) {
  const pre = bls.utils.calcPairingPrecomputes(Q);
  return (P) => {
    const a = P.toAffine();
    return Fp12.finalExponentiate(bls.millerLoopBatch([[pre, a.x, a.y]]));
  };
}

export function gtEq(a, b) { return Fp12.eql(a, b); }

// Tag and one-time pad from a GT element. The bank sends 24 bytes per key
// instead of the 576-byte GT element the paper sends.
export const TAG_LEN = 16;
export const PAD_LEN = 8;
export function gtDerive(gt) {
  const b = Fp12.toBytes(gt);
  return {
    tag: sha256(concat(utf8('DONORLANGKA-V1-tag'), b)).subarray(0, TAG_LEN),
    pad: sha256(concat(utf8('DONORLANGKA-V1-pad'), b)).subarray(0, PAD_LEN),
  };
}

// --- the doctor's BLS key -------------------------------------------------

export function judgeKeygen(seed) {
  const sk = seed ? hashToScalar(utf8('judge-seed'), seed) : randomScalar();
  return { sk, pk: G2.BASE.multiply(sk) };
}

export const sign = (sk, P) => H2(P).multiply(sk);

// Batch check of n signatures on n commitments with one random linear
// combination: e(Σ wᵢσᵢ, g₂) = e(Σ wᵢH₂(cᵢ), pk). Two pairings instead of 2n.
export function verifySignatures(pk, commits, sigs) {
  if (commits.length !== sigs.length) return false;
  if (commits.length === 0) return true;
  let L = G1.ZERO, R = G1.ZERO;
  for (let i = 0; i < commits.length; i++) {
    const w = toBig(randomBytes(16)) | 1n;
    L = L.add(sigs[i].multiply(w));
    R = R.add(H2(commits[i]).multiply(w));
  }
  return gtEq(pairing(L, G2.BASE), pairing(R, pk));
}

// --- exponent-equality argument (EEA) ---------------------------------------
//
// Statement: for the revealed indices I, commitment Bᵢ = r·hᵢ with one secret r,
// where hᵢ = H1(xᵢ ‖ ID ‖ epoch) is recomputed by the verifier from the opened xᵢ.
// The |I| statements are folded with Fiat-Shamir weights into one DLEQ-style
// Schnorr proof, so the proof is 64 bytes whatever |I| is.

function fold(hs, Bs, context) {
  const t = concat(utf8(context), ...hs.map(ptBytes), ...Bs.map(ptBytes));
  let H = G1.ZERO, B = G1.ZERO;
  for (let i = 0; i < hs.length; i++) {
    const w = hashToScalar(t, String(i));
    H = H.add(hs[i].multiply(w));
    B = B.add(Bs[i].multiply(w));
  }
  return { H, B, t };
}

export function eeaProve(r, hs, Bs, context) {
  const { H, B, t } = fold(hs, Bs, context);
  const k = randomScalar();
  const A = H.multiply(k);
  const c = hashToScalar(t, ptBytes(H), ptBytes(B), ptBytes(A));
  const z = mod(k + c * r);
  return concat(toBytes32(c), toBytes32(z));
}

export function eeaVerify(proof, hs, Bs, context) {
  if (!(proof instanceof Uint8Array) || proof.length !== 64 || hs.length !== Bs.length || hs.length === 0) return false;
  const c = toBig(proof.subarray(0, 32)), z = toBig(proof.subarray(32));
  if (c >= ORDER || z >= ORDER || z === 0n) return false;
  const { H, B, t } = fold(hs, Bs, context);
  // A = z·H − c·B
  const A = H.multiply(z).subtract(c === 0n ? G1.ZERO : B.multiply(c));
  if (A.is0()) return false;
  return hashToScalar(t, ptBytes(H), ptBytes(B), ptBytes(A)) === c;
}

// --- the lab's attestation ----------------------------------------------------
// The hospital's immunohaematology lab signs each request it backs with an
// antibody screen. The doctor checks these on the sampled requests.

export const lab = {
  keygen: () => { const sk = randomBytes(32); return { sk, pk: ed25519.getPublicKey(sk) }; },
  message: (key, patientRef, hospitalId, epoch) => utf8(`${key}|${patientRef}|${hospitalId}|${epoch}`),
  sign: (sk, msg) => ed25519.sign(msg, sk),
  verify: (pk, msg, sig) => { try { return ed25519.verify(sig, msg, pk); } catch { return false; } },
};

export { sha256 };
