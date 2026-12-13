import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';
import { servableKeys, syntheticPatients, requestKey, allKeys, UNIVERSE_SIZE, syntheticDonors } from '../docs/lib/blood.js';
import { Hospital, Judge, catchProbability, sampleSize } from '../docs/lib/papsi.js';
import { H1, randomScalar, ptBytes, judgeKeygen } from '../docs/lib/crypto.js';
import { hex } from '../docs/lib/wire.js';

function oracle(bank, patients) {
  const y = servableKeys(bank.donors);
  return new Map(patients.map((p) => { const k = requestKey(p.type, p.avoidMask); return [k, y.get(k) || null]; }));
}

test('result equals the plaintext answer, labels included', async () => {
  const s = setup({ p: 0.5, donors: 120 });
  for (const seed of [1, 2]) {
    const patients = syntheticPatients(10, seed);
    const res = await s.run(patients);
    assert.ok(res.authorized);
    const truth = oracle(s.bank, patients);
    assert.equal(res.results.length, truth.size, 'one result per distinct key');
    let hits = 0, misses = 0;
    for (const r of res.results) {
      const t = truth.get(r.key);
      assert.equal(r.match, !!t, r.key);
      if (t) { hits++; assert.deepEqual(r.label, t); } else misses++;
    }
    assert.ok(hits > 0 && misses > 0, `want both outcomes in the sample (hits ${hits}, misses ${misses})`);
  }
});

test('padding hides |Y| and still gives the same answer', async () => {
  const s = setup({ p: 1, donors: 120 });
  const patients = syntheticPatients(6, 5);
  const plain = await s.run(patients);
  const padded = await s.run(patients, { hide: true });
  assert.equal(padded.received, UNIVERSE_SIZE);
  assert.ok(plain.received < UNIVERSE_SIZE);
  const m = (r) => r.results.map((x) => `${x.key}:${x.match}`).sort();
  assert.deepEqual(m(padded), m(plain));
});

test('the bank sees nothing that depends on the hospital set', async () => {
  const s = setup({ p: 1, donors: 120 });
  await s.run(syntheticPatients(1, 3));
  await s.run(syntheticPatients(12, 4));
  const finishes = s.seen.bank.filter((x) => x.route === 'bank/finish');
  assert.equal(finishes.length, 2);
  assert.equal(finishes[0].msg.evaluated.length, finishes[1].msg.evaluated.length, 'same count whatever the hospital asks');
  const starts = s.seen.bank.filter((x) => x.route === 'bank/start');
  for (const st of starts) assert.deepEqual(Object.keys(st.msg).sort(), ['epoch', 'hide', 'hospitalId']);
  // the evaluated points are not the hospital's commitments
  const commits = new Set(s.seen.judge.filter((x) => x.route === 'judge/begin').flatMap((x) => x.msg.commits.map(hex)));
  for (const f of finishes) for (const e of f.msg.evaluated) assert.ok(!commits.has(hex(e)));
});

test('the doctor sees only the sampled requests', async () => {
  const s = setup({ p: 0.25, donors: 120 });
  const patients = syntheticPatients(12, 8);
  const res = await s.run(patients);
  const a = s.judge.audit[0];
  assert.equal(a.outcome, 'disetujui');
  assert.equal(a.seen.length, sampleSize(res.n, 0.25));
  assert.ok(a.seen.length < res.n);
  // unopened commitments are not H1 of any key (they carry the hidden exponent r)
  const begin = s.seen.judge.find((x) => x.route === 'judge/begin').msg;
  const plainH1 = new Set(allKeys().map((k) => hex(ptBytes(H1(k, begin.hospitalId, begin.epoch)))));
  for (const c of begin.commits) assert.ok(!plainH1.has(hex(c)));
});

test('requests without a lab result are refused when sampled', async () => {
  const s = setup({ p: 1, donors: 120 });
  const patients = syntheticPatients(4, 9);
  const own = new Set(patients.map((p) => requestKey(p.type, p.avoidMask)));
  const extra = allKeys().filter((k) => !own.has(k)).slice(0, 3);
  const res = await s.run(patients, { extra });
  assert.equal(res.authorized, false);
  assert.match(res.reason, /skrining/);
  assert.equal(s.seen.bank.length, 0, 'bank never contacted');
});

test('unsigned keys never match, even when the bank has them', async () => {
  const s = setup({ p: 0.5, donors: 120 });
  const patients = syntheticPatients(5, 12);
  const h = s.hospital();
  await s.run(patients, { hospital: h });
  // forge: add a key the bank serves, with a random "signature"
  const served = [...servableKeys(s.bank.donors).keys()].find((k) => !h.items.some((it) => it.key === k));
  const fake = { key: served, refs: ['RM-PALSU'], h: H1(served, h.id, h.epoch) };
  fake.commit = fake.h.multiply(h.r);
  fake.sig = H1('acak', 'acak', String(Math.random())).multiply(randomScalar());
  h.items.push(fake);
  const r3 = await s.call('bank/start', h.matchStart());
  const out = h.matchDone(await s.call('bank/finish', h.matchEvaluate(r3)));
  assert.equal(out.results.find((r) => r.key === served).match, false);
  assert.ok(out.results.some((r) => r.match), 'signed keys still match');
});

test('signatures are bound to the hospital and the epoch', async () => {
  // Hospital B replays hospital A's signatures under its own name.
  const s = setup({ p: 1, donors: 120 });
  const patients = [...syntheticPatients(5, 13), { ref: 'RM-0000001', type: 'A+', avoidMask: 0 }];
  const a = s.hospital('RS-UJI');
  const res = await s.run(patients, { hospital: a });
  assert.ok(res.results.some((r) => r.match));
  const thief = Object.assign(Object.create(Hospital.prototype), a, { id: 'RS-LAIN' });
  const r3 = await s.call('bank/start', thief.matchStart());
  const out = thief.matchDone(await s.call('bank/finish', thief.matchEvaluate(r3)));
  assert.ok(out.results.every((r) => !r.match), 'no match under another hospital id');

  // Signed yesterday, used today.
  const old = setup({ p: 1, donors: 120, judgeEpoch: () => '2026-01-01', bankEpoch: () => '2026-01-02' });
  const h = old.hospital('RS-UJI', '2026-01-01');
  const r1 = await old.call('judge/begin', h.authorizeBegin(patients));
  h.authorizeDone(await old.call('judge/finish', h.authorizeOpen(r1)), old.keys.pk);
  await assert.rejects(old.call('bank/start', h.matchStart()), /periode/);
  h.epoch = '2026-01-02';
  const r3b = await old.call('bank/start', h.matchStart());
  const out2 = h.matchDone(await old.call('bank/finish', h.matchEvaluate(r3b)));
  assert.ok(out2.results.every((r) => !r.match), 'expired signatures match nothing');
});

test('sampling hits a bad request as often as the formula says', () => {
  const { sk, pk } = judgeKeygen();
  const judge = new Judge({ sk, pk, p: 0.2 });
  judge.registerLab('RS', new Uint8Array(32));
  const n = 15, k = 2, trials = 400;
  const commits = Array.from({ length: n }, (_, i) => ptBytes(H1(String(i), 'RS', judge.epoch())));
  let hit = 0;
  for (let t = 0; t < trials; t++) {
    const { indices } = judge.begin({ hospitalId: 'RS', epoch: judge.epoch(), commits });
    if (indices.some((i) => i < k)) hit++;
  }
  const expect = catchProbability(n, k, sampleSize(n, 0.2));
  const sd = Math.sqrt(expect * (1 - expect) / trials);
  assert.ok(Math.abs(hit / trials - expect) < 4 * sd, `observed ${hit / trials}, expected ${expect}`);
});

test('catchProbability edge cases', () => {
  assert.equal(catchProbability(10, 0, 5), 0);
  assert.equal(catchProbability(10, 6, 5), 1);
  assert.ok(Math.abs(catchProbability(10, 1, 3) - 0.3) < 1e-12);
  assert.equal(sampleSize(10, 0.01), 1);
  assert.equal(sampleSize(10, 1), 10);
});

test('bad input is refused by the services', async () => {
  const s = setup({ p: 0.5, donors: 60 });
  await assert.rejects(s.call('judge/begin', { hospitalId: 'RS-ASING', epoch: s.judge.epoch(), commits: [new Uint8Array(48)] }), /terdaftar/);
  await assert.rejects(s.call('judge/begin', { hospitalId: 'RS-UJI', epoch: s.judge.epoch(), commits: [new Uint8Array(48)] }));
  const c = ptBytes(H1('x', 'y', 'z'));
  await assert.rejects(s.call('judge/begin', { hospitalId: 'RS-UJI', epoch: s.judge.epoch(), commits: [c, c] }), /ganda/);
  await assert.rejects(s.call('judge/finish', { session: 'tidak-ada', opens: [], proof: new Uint8Array(64) }), /sesi/);
  await assert.rejects(s.call('bank/finish', { session: 'tidak-ada', evaluated: [] }), /sesi/);
  const st = await s.call('bank/start', { hospitalId: 'RS-UJI', epoch: s.bank.epoch() });
  await assert.rejects(s.call('bank/finish', { session: st.session, evaluated: st.blinded.slice(1) }), /jumlah/);
});

test('a proof made with a different r is refused', async () => {
  const s = setup({ p: 1, donors: 60 });
  const h = s.hospital();
  const r1 = await s.call('judge/begin', h.authorizeBegin(syntheticPatients(3, 2)));
  h.r = randomScalar(); // opening uses another exponent than the commitments
  const res = await s.call('judge/finish', h.authorizeOpen(r1));
  assert.equal(res.ok, false);
  assert.match(res.reason, /bukti/);
});
