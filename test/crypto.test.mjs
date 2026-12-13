import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  H1, randomScalar, eeaProve, eeaVerify, judgeKeygen, sign, verifySignatures, G1, ptBytes, g1FromBytes, lab,
} from '../docs/lib/crypto.js';
import { pack, unpack } from '../docs/lib/wire.js';

const keys = ['O-;hindari=-', 'A-;hindari=K', 'Oh+;hindari=-', 'B+;hindari=E,Jka'];

test('EEA proof: accepts one shared exponent, rejects two', () => {
  const r = randomScalar();
  const hs = keys.map((k) => H1(k, 'RS', '2026-01-01'));
  const Bs = hs.map((h) => h.multiply(r));
  const proof = eeaProve(r, hs, Bs, 'ctx');
  assert.equal(proof.length, 64);
  assert.ok(eeaVerify(proof, hs, Bs, 'ctx'));
  assert.ok(!eeaVerify(proof, hs, Bs, 'other context'));
  const bad = Bs.slice(); bad[2] = hs[2].multiply(randomScalar());
  assert.ok(!eeaVerify(eeaProve(r, hs, bad, 'ctx'), hs, bad, 'ctx'), 'mixed exponents');
  const flipped = proof.slice(); flipped[40] ^= 1;
  assert.ok(!eeaVerify(flipped, hs, Bs, 'ctx'));
  const swapped = hs.slice(); [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  assert.ok(!eeaVerify(proof, swapped, Bs, 'ctx'), 'opened key does not match its commitment');
});

test('batch signature check catches one bad signature', () => {
  const { sk, pk } = judgeKeygen();
  const commits = keys.map((k) => H1(k, 'RS', 'e').multiply(randomScalar()));
  const sigs = commits.map((c) => sign(sk, c));
  assert.ok(verifySignatures(pk, commits, sigs));
  const bad = sigs.slice(); bad[1] = bad[1].add(G1.BASE);
  assert.ok(!verifySignatures(pk, commits, bad));
  assert.ok(!verifySignatures(judgeKeygen().pk, commits, sigs), 'other doctor');
});

test('H1 binds key, hospital and epoch', () => {
  const a = ptBytes(H1('O-;hindari=-', 'RS-A', '2026-01-01'));
  assert.notDeepEqual(a, ptBytes(H1('O-;hindari=-', 'RS-B', '2026-01-01')));
  assert.notDeepEqual(a, ptBytes(H1('O-;hindari=-', 'RS-A', '2026-01-02')));
  assert.deepEqual(a, ptBytes(H1('O-;hindari=-', 'RS-A', '2026-01-01')));
  // length-prefixing: moving a separator does not collide
  assert.notDeepEqual(ptBytes(H1('ab', 'c', 'd')), ptBytes(H1('a', 'bc', 'd')));
});

test('points from the wire are validated', () => {
  const P = H1('x', 'y', 'z');
  assert.ok(g1FromBytes(ptBytes(P)).equals(P));
  const junk = ptBytes(P).slice(); junk[47] ^= 0xff;
  assert.throws(() => g1FromBytes(junk));
});

test('wire format round-trips and keeps byte strings binary', () => {
  const pts = keys.map((k) => ptBytes(H1(k, 'a', 'b')));
  const msg = { a: 1, s: 'teks', list: pts, one: new Uint8Array([1, 2, 3]), nested: [{ x: new Uint8Array(5) }], empty: [] };
  const b = pack(msg);
  assert.ok(b.length < 48 * 4 + 200, `packed size ${b.length}`);
  assert.deepEqual(unpack(b), msg);
  assert.throws(() => unpack(new Uint8Array([0, 0, 0, 50, 1])));
});

test('lab attestation', () => {
  const L = lab.keygen();
  const m = lab.message('O-;hindari=K', 'RM-1', 'RS', 'e');
  const s = lab.sign(L.sk, m);
  assert.ok(lab.verify(L.pk, m, s));
  assert.ok(!lab.verify(L.pk, lab.message('O-;hindari=-', 'RM-1', 'RS', 'e'), s));
  assert.ok(!lab.verify(lab.keygen().pk, m, s));
});
