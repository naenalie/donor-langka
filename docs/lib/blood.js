// Blood-group domain model: who can give red cells to whom, how a patient's
// need is turned into one canonical "request key", and how a bank turns its
// donor registry into the set of keys it can serve.
//
// Everything here is plain data and runs the same in Node, the page and a Worker.

// Recipient ABO groups. "Oh" is the Bombay phenotype: red cells lack the H
// antigen, so an Oh patient can only receive Oh blood.
export const ABO = ['O', 'A', 'B', 'AB', 'Oh'];

// Extended antigen panel. A patient with an alloantibody against one of these
// needs donors that are negative for it. Bit i of a mask means PANEL[i].
export const PANEL = ['C', 'c', 'E', 'K', 'Fya', 'Jka'];
export const PANEL_LABEL = { C: 'C', c: 'c', E: 'E', K: 'K (Kell)', Fya: 'Fy(a)', Jka: 'Jk(a)' };
export const FULL_MASK = (1 << PANEL.length) - 1;

// Every recipient type: ABO × RhD.
export const RECIPIENT_TYPES = ABO.flatMap((abo) => [`${abo}+`, `${abo}-`]);

// Size of the key universe: every recipient type with every set of antigens to avoid.
export const UNIVERSE_SIZE = RECIPIENT_TYPES.length * (FULL_MASK + 1);

const ABO_DONORS = {
  O: ['O', 'Oh'],
  A: ['A', 'O', 'Oh'],
  B: ['B', 'O', 'Oh'],
  AB: ['AB', 'A', 'B', 'O', 'Oh'],
  Oh: ['Oh'],
};

export function parseType(t) {
  const m = /^(O|A|B|AB|Oh)([+-])$/.exec(t);
  if (!m) throw new Error(`golongan tidak dikenal: ${t}`);
  return { abo: m[1], rhd: m[2] === '+' };
}

export function maskFromList(list) {
  let m = 0;
  for (const a of list) {
    const i = PANEL.indexOf(a);
    if (i < 0) throw new Error(`antigen tidak dikenal: ${a}`);
    m |= 1 << i;
  }
  return m;
}

export function listFromMask(mask) {
  return PANEL.filter((_, i) => mask & (1 << i));
}

// Canonical request key. Same need, same bytes, on every party.
export function requestKey(type, avoidMask) {
  parseType(type);
  if (!Number.isInteger(avoidMask) || avoidMask < 0 || avoidMask > FULL_MASK) throw new Error('mask antigen tidak sah');
  return `${type};hindari=${listFromMask(avoidMask).join(',') || '-'}`;
}

export function parseKey(key) {
  const m = /^((?:O|A|B|AB|Oh)[+-]);hindari=(.*)$/.exec(key);
  if (!m) throw new Error(`kunci permintaan tidak sah: ${key}`);
  const avoid = m[2] === '-' ? 0 : maskFromList(m[2].split(','));
  if (requestKey(m[1], avoid) !== key) throw new Error(`kunci tidak kanonik: ${key}`);
  return { type: m[1], avoidMask: avoid };
}

export function allKeys() {
  const out = [];
  for (const t of RECIPIENT_TYPES) for (let m = 0; m <= FULL_MASK; m++) out.push(requestKey(t, m));
  return out;
}

// Can this donor's red cells go to a patient of `type` who must avoid `avoidMask`?
// donor = { abo, rhd (bool), antigens (mask of antigens the donor carries) }
export function compatible(donor, type, avoidMask) {
  const r = parseType(type);
  if (!ABO_DONORS[r.abo].includes(donor.abo)) return false;
  if (!r.rhd && donor.rhd) return false;
  return (donor.antigens & avoidMask) === 0;
}

// The bank's set Y with a small label per key: how many units and donors it
// could send, and the shortest remaining shelf life among them.
export function servableKeys(donors) {
  const out = new Map();
  const live = donors.filter((d) => d.units > 0);
  for (const type of RECIPIENT_TYPES) {
    for (let mask = 0; mask <= FULL_MASK; mask++) {
      let units = 0, count = 0, soonest = 0xffff;
      for (const d of live) {
        if (!compatible(d, type, mask)) continue;
        units += d.units; count += 1;
        if (d.expiryDays < soonest) soonest = d.expiryDays;
      }
      if (count) out.set(requestKey(type, mask), { units: Math.min(units, 0xffff), donors: Math.min(count, 0xffff), expiryDays: soonest });
    }
  }
  return out;
}

// --- synthetic data -------------------------------------------------------

// Small seeded PRNG (mulberry32) so tests and the demo get the same registry.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(r, table) {
  let x = r();
  for (const [v, p] of table) { if ((x -= p) < 0) return v; }
  return table[table.length - 1][0];
}

// Made-up frequencies, chosen so that RhD-negative, Bombay and antigen-negative
// combinations are rare in the registry. They are not epidemiological data.
export const SYNTHETIC_FREQ = {
  abo: [['O', 0.39], ['A', 0.25], ['B', 0.28], ['AB', 0.075], ['Oh', 0.005]],
  rhdNegative: 0.03,
  antigenPositive: { C: 0.9, c: 0.55, E: 0.5, K: 0.02, Fya: 0.97, Jka: 0.7 },
};

export function syntheticDonors(n, seed = 7) {
  const r = rng(seed);
  const donors = [];
  for (let i = 0; i < n; i++) {
    let antigens = 0;
    PANEL.forEach((a, j) => { if (r() < SYNTHETIC_FREQ.antigenPositive[a]) antigens |= 1 << j; });
    donors.push({
      id: `D${String(i + 1).padStart(5, '0')}`,
      abo: pick(r, SYNTHETIC_FREQ.abo),
      rhd: r() >= SYNTHETIC_FREQ.rhdNegative,
      antigens,
      units: r() < 0.35 ? 1 + Math.floor(r() * 2) : 0,
      expiryDays: 3 + Math.floor(r() * 39),
    });
  }
  return donors;
}

// Patients who need rare blood. Most carry one or two alloantibodies, and the
// types lean towards RhD-negative and Bombay, because that is when a hospital
// has to ask outside.
export function syntheticPatients(n, seed = 11) {
  const r = rng(seed);
  const types = [['O-', 0.22], ['A-', 0.15], ['B-', 0.15], ['AB-', 0.05], ['Oh+', 0.05], ['Oh-', 0.01],
    ['O+', 0.14], ['A+', 0.09], ['B+', 0.1], ['AB+', 0.04]];
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = r() < 0.15 ? 0 : r() < 0.7 ? 1 : 2;
    let mask = 0;
    while (listFromMask(mask).length < k) mask |= 1 << Math.floor(r() * PANEL.length);
    out.push({ ref: `RM-${String(100231 + i * 37).padStart(7, '0')}`, type: pick(r, types), avoidMask: mask });
  }
  return out;
}
