// Partially-Authorized PSI for rare blood matching.
//
// Parties (after Falzon & Markatou, "Re-visiting Authorized Private Set
// Intersection", PoPETS 2025, Fig. 3):
//   Hospital (client C)  holds X: the request keys of patients who need rare blood.
//   Doctor   (judge J)   holds the BLS key (sk, pk); checks a random fraction p of X, signs all of X blind.
//   Bank     (server S)  holds Y: the keys its current stock can serve, with a small label per key.
//
// Authorize:  C → J  commitments rH1(x)          J → C  sample I
//             C → J  opened x for I + lab sigs + EEA proof
//             J → C  σᵢ = sk·H2(rH1(xᵢ)) for all i
// Intersect:  C → S  (hospital id, epoch)        S → C  βⱼH1(yⱼ) (+ dummies), shuffled
//             C → S  r·(each point)               S → C  S = s·g₂ and (tag, enc label) per key, shuffled
//             C: for each authorized i, e(σᵢ, S) → tag; a hit decrypts the label.
//
// Changes against the paper's figure, all kept outside the core equations:
//   - (x ‖ ID ‖ epoch) inside H1, so a signature expires with its epoch;
//   - the bank sends a 16-byte tag + 8-byte encrypted label per key, not a 576-byte GT element;
//   - a fresh βⱼ per key in the OPRF, and optional padding of Y to the whole key universe;
//   - the "check" the doctor runs on an opened key is a lab attestation (Ed25519).

import {
  G1, G2, H1, H2, randomScalar, invert, ptBytes, g1FromBytes, g2FromBytes, fixedG2,
  pairing, gtDerive, TAG_LEN, PAD_LEN, sign, verifySignatures, eeaProve, eeaVerify,
  lab, randomBytes, scalarToBytes,
} from './crypto.js';
import { parseKey, requestKey, servableKeys, UNIVERSE_SIZE } from './blood.js';
import { hex } from './wire.js';

export const todayEpoch = (d = new Date()) => d.toISOString().slice(0, 10);

const shuffle = (arr) => {
  for (let i = arr.length - 1; i > 0; i--) {
    const r = new Uint32Array(1); globalThis.crypto.getRandomValues(r);
    const j = r[0] % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

function sessionId() { return hex(randomBytes(12)); }

// Sample size for fraction p of n items (at least 1, at most n).
export const sampleSize = (n, p) => Math.min(n, Math.max(1, Math.ceil(p * n)));

// Chance that a sample of size m out of n hits at least one of k bad items:
// 1 − C(n−k, m) / C(n, m).
export function catchProbability(n, k, m) {
  if (k <= 0) return 0;
  if (m > n - k) return 1;
  let miss = 1;
  for (let i = 0; i < m; i++) miss *= (n - k - i) / (n - i);
  return 1 - miss;
}

// ---------------------------------------------------------------------------
export class Judge {
  constructor({ sk, pk, p = 0.25, epoch = todayEpoch, maxBatch = 256, onAudit = () => {} }) {
    this.sk = sk; this.pk = pk; this.p = p; this.epoch = epoch; this.maxBatch = maxBatch;
    this.labs = new Map(); // hospitalId -> lab public key
    this.sessions = new Map();
    this.audit = [];
    this.onAudit = onAudit;
  }

  registerLab(hospitalId, labPk) { this.labs.set(hospitalId, labPk); }

  meta() { return { pk: ptBytes(this.pk), p: this.p, epoch: this.epoch(), maxBatch: this.maxBatch }; }

  begin({ hospitalId, epoch, commits }) {
    if (!this.labs.has(hospitalId)) throw new Error('rumah sakit belum terdaftar');
    if (epoch !== this.epoch()) throw new Error('periode berlaku tidak cocok');
    if (!Array.isArray(commits) || commits.length === 0 || commits.length > this.maxBatch) throw new Error('jumlah permintaan tidak sah');
    const pts = commits.map(g1FromBytes);
    const seen = new Set(commits.map(hex));
    if (seen.size !== commits.length) throw new Error('komitmen ganda');
    const m = sampleSize(pts.length, this.p);
    const idx = shuffle([...pts.keys()]).slice(0, m).sort((a, b) => a - b);
    const id = sessionId();
    this.sessions.set(id, { hospitalId, epoch, pts, idx, t: Date.now() });
    if (this.sessions.size > 1000) this.sessions.delete(this.sessions.keys().next().value);
    return { session: id, indices: idx };
  }

  finish({ session, opens, proof }) {
    const s = this.sessions.get(session);
    if (!s) throw new Error('sesi tidak ditemukan');
    this.sessions.delete(session);
    const labPk = this.labs.get(s.hospitalId);
    const reject = (reason) => {
      this.log({ hospitalId: s.hospitalId, n: s.pts.length, sampled: s.idx.length, outcome: 'ditolak', reason, seen: [] });
      return { ok: false, reason };
    };
    if (!Array.isArray(opens) || opens.length !== s.idx.length) return reject('jumlah sampel tidak sesuai');
    const hs = [], Bs = [], seen = [];
    for (let j = 0; j < s.idx.length; j++) {
      const o = opens[j];
      if (o.i !== s.idx[j]) return reject('urutan sampel tidak sesuai');
      try { parseKey(o.key); } catch { return reject('kunci permintaan tidak sah'); }
      const msg = lab.message(o.key, o.ref, s.hospitalId, s.epoch);
      if (!(o.labSig instanceof Uint8Array) || !lab.verify(labPk, msg, o.labSig)) return reject(`permintaan ${o.i + 1} tanpa hasil skrining antibodi yang sah`);
      hs.push(H1(o.key, s.hospitalId, s.epoch));
      Bs.push(s.pts[o.i]);
      seen.push({ key: o.key, ref: o.ref });
    }
    if (!eeaVerify(proof, hs, Bs, `${s.hospitalId}|${s.epoch}|${session}`)) return reject('bukti kesamaan eksponen gagal');
    const sigs = s.pts.map((c) => ptBytes(sign(this.sk, c)));
    this.log({ hospitalId: s.hospitalId, n: s.pts.length, sampled: s.idx.length, outcome: 'disetujui', seen });
    return { ok: true, sigs };
  }

  log(entry) {
    const e = { time: new Date().toISOString(), ...entry };
    this.audit.unshift(e);
    if (this.audit.length > 200) this.audit.pop();
    this.onAudit(e);
  }
}

// ---------------------------------------------------------------------------
export class Bank {
  constructor({ donors, judgePk, epoch = todayEpoch, maxSessions = 64 }) {
    this.donors = donors; this.judgePk = judgePk; this.epoch = epoch; this.maxSessions = maxSessions;
    this.sessions = new Map();
    this.h1cache = new Map(); // `${hospital}|${epoch}` -> Map(key -> H1 point); H1 is public, caching it is safe
    this.requests = [];
  }

  meta() {
    const y = servableKeys(this.donors);
    return { epoch: this.epoch(), donors: this.donors.length, available: this.donors.filter((d) => d.units > 0).length, keys: y.size, universe: UNIVERSE_SIZE };
  }

  h1(key, hospitalId, epoch) {
    const ck = `${hospitalId}|${epoch}`;
    let m = this.h1cache.get(ck);
    if (!m) { m = new Map(); this.h1cache.set(ck, m); if (this.h1cache.size > 32) this.h1cache.delete(this.h1cache.keys().next().value); }
    let P = m.get(key);
    if (!P) { P = H1(key, hospitalId, epoch); m.set(key, P); }
    return P;
  }

  start({ hospitalId, epoch, hide = false }) {
    if (typeof hospitalId !== 'string' || !hospitalId) throw new Error('id rumah sakit kosong');
    if (epoch !== this.epoch()) throw new Error('periode berlaku tidak cocok');
    const y = servableKeys(this.donors);
    const items = [];
    for (const [key, label] of y) {
      const beta = randomScalar();
      items.push({ key, label, beta, blinded: this.h1(key, hospitalId, epoch).multiply(beta) });
    }
    if (hide) {
      for (let i = items.length; i < UNIVERSE_SIZE; i++) items.push({ dummy: true, blinded: G1.BASE.multiply(randomScalar()) });
    }
    shuffle(items);
    const id = sessionId();
    this.sessions.set(id, { hospitalId, epoch, items, t: Date.now() });
    while (this.sessions.size > this.maxSessions) this.sessions.delete(this.sessions.keys().next().value);
    this.requests.unshift({ time: new Date().toISOString(), step: 'mulai', hospitalId, sent: items.length });
    return { session: id, blinded: items.map((it) => ptBytes(it.blinded)) };
  }

  finish({ session, evaluated }) {
    const s = this.sessions.get(session);
    if (!s) throw new Error('sesi tidak ditemukan');
    this.sessions.delete(session);
    if (!Array.isArray(evaluated) || evaluated.length !== s.items.length) throw new Error('jumlah titik tidak sesuai');
    const sKey = randomScalar();
    const pair = fixedG2(this.judgePk.multiply(sKey));
    const out = s.items.map((it, j) => {
      if (it.dummy) return { tag: randomBytes(TAG_LEN), enc: randomBytes(PAD_LEN) };
      const d = g1FromBytes(evaluated[j]).multiply(invert(it.beta)); // r·H1(y)
      const { tag, pad } = gtDerive(pair(H2(d)));
      const enc = encodeLabel(it.label);
      for (let k = 0; k < PAD_LEN; k++) enc[k] ^= pad[k];
      return { tag, enc };
    });
    shuffle(out);
    this.requests.unshift({ time: new Date().toISOString(), step: 'selesai', hospitalId: s.hospitalId, sent: out.length, received: evaluated.length });
    if (this.requests.length > 200) this.requests.length = 200;
    return { S: ptBytes(G2.BASE.multiply(sKey)), tags: out.map((o) => o.tag), encs: out.map((o) => o.enc) };
  }
}

const LABEL_MAGIC = 0xd01a;
export function encodeLabel({ units, donors, expiryDays }) {
  const b = new Uint8Array(PAD_LEN);
  const v = new DataView(b.buffer);
  v.setUint16(0, LABEL_MAGIC); v.setUint16(2, units); v.setUint16(4, donors); v.setUint16(6, expiryDays);
  return b;
}
export function decodeLabel(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint16(0) !== LABEL_MAGIC) return null;
  return { units: v.getUint16(2), donors: v.getUint16(4), expiryDays: v.getUint16(6) };
}

// ---------------------------------------------------------------------------
export class Hospital {
  constructor({ id, labSk, epoch = todayEpoch() }) {
    this.id = id; this.labSk = labSk; this.epoch = epoch;
  }

  // patients: [{ ref, type, avoidMask }]. extra: keys the hospital adds without
  // a lab result (only used to simulate a hospital that goes fishing).
  authorizeBegin(patients, extra = []) {
    const byKey = new Map();
    for (const p of patients) {
      const key = requestKey(p.type, p.avoidMask);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(p.ref);
    }
    this.items = [...byKey].map(([key, refs]) => ({
      key, refs,
      labSig: lab.sign(this.labSk, lab.message(key, refs[0], this.id, this.epoch)),
    }));
    for (const key of extra) {
      if (byKey.has(key)) continue;
      byKey.set(key, []);
      this.items.push({ key, refs: [], fishing: true, labSig: new Uint8Array(64) });
    }
    shuffle(this.items);
    this.r = randomScalar();
    for (const it of this.items) { it.h = H1(it.key, this.id, this.epoch); it.commit = it.h.multiply(this.r); }
    return { hospitalId: this.id, epoch: this.epoch, commits: this.items.map((it) => ptBytes(it.commit)) };
  }

  authorizeOpen({ session, indices }) {
    this.authSession = session;
    const opened = indices.map((i) => this.items[i]);
    const opens = opened.map((it, j) => ({ i: indices[j], key: it.key, ref: it.refs[0] || '-', labSig: it.labSig }));
    const proof = eeaProve(this.r, opened.map((it) => it.h), opened.map((it) => it.commit), `${this.id}|${this.epoch}|${session}`);
    this.revealed = indices.slice();
    return { session, opens, proof };
  }

  authorizeDone(resp, judgePk) {
    if (!resp.ok) { this.authorized = null; return { ok: false, reason: resp.reason }; }
    const sigs = resp.sigs.map(g1FromBytes);
    if (sigs.length !== this.items.length) throw new Error('jumlah tanda tangan tidak sesuai');
    if (!verifySignatures(judgePk, this.items.map((it) => it.commit), sigs)) throw new Error('tanda tangan dokter tidak sah');
    this.items.forEach((it, i) => { it.sig = sigs[i]; });
    this.authorized = true;
    return { ok: true, count: sigs.length };
  }

  matchStart(hide = false) { return { hospitalId: this.id, epoch: this.epoch, hide }; }

  matchEvaluate({ session, blinded }) {
    if (!Array.isArray(blinded) || blinded.length > UNIVERSE_SIZE) throw new Error('terlalu banyak titik dari bank');
    const r = this.r;
    return { session, evaluated: blinded.map((b) => ptBytes(g1FromBytes(b).multiply(r))) };
  }

  matchDone({ S, tags, encs }) {
    if (!this.authorized) throw new Error('belum ada otorisasi');
    const Sp = g2FromBytes(S);
    const index = new Map(tags.map((t, j) => [hex(t), j]));
    const results = [];
    for (const it of this.items) {
      const { tag, pad } = gtDerive(pairing(it.sig, Sp));
      const j = index.get(hex(tag));
      let label = null;
      if (j !== undefined) {
        const b = encs[j].slice();
        for (let k = 0; k < PAD_LEN; k++) b[k] ^= pad[k];
        label = decodeLabel(b);
      }
      results.push({ key: it.key, refs: it.refs, fishing: !!it.fishing, match: !!label, label });
    }
    return { received: tags.length, results };
  }
}

// One full run over any transport. `call(route, msg)` returns the decoded reply
// and records bytes; this is the only place that knows the message order.
export async function runMatch({ hospital, patients, extra = [], hide = false, judgePk, call, timer = () => {} }) {
  let t = performance.now();
  const m1 = hospital.authorizeBegin(patients, extra);
  timer('rs', performance.now() - t);
  const r1 = await call('judge/begin', m1);
  t = performance.now();
  const m2 = hospital.authorizeOpen(r1);
  timer('rs', performance.now() - t);
  const r2 = await call('judge/finish', m2);
  t = performance.now();
  const auth = hospital.authorizeDone(r2, judgePk);
  timer('rs', performance.now() - t);
  if (!auth.ok) return { authorized: false, reason: auth.reason, sampled: r1.indices.length, n: m1.commits.length };
  const r3 = await call('bank/start', hospital.matchStart(hide));
  t = performance.now();
  const m4 = hospital.matchEvaluate(r3);
  timer('rs', performance.now() - t);
  const r4 = await call('bank/finish', m4);
  t = performance.now();
  const out = hospital.matchDone(r4);
  timer('rs', performance.now() - t);
  return { authorized: true, sampled: r1.indices.length, n: m1.commits.length, ...out };
}

export { scalarToBytes };
