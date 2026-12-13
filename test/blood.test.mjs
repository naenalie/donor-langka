import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compatible, requestKey, parseKey, allKeys, servableKeys, syntheticDonors, syntheticPatients,
  UNIVERSE_SIZE, maskFromList, RECIPIENT_TYPES, FULL_MASK,
} from '../docs/lib/blood.js';

const donor = (abo, rhd, list = []) => ({ abo, rhd, antigens: maskFromList(list), units: 1, expiryDays: 10 });

test('ABO and RhD rules', () => {
  assert.ok(compatible(donor('O', false), 'AB-', 0));
  assert.ok(compatible(donor('O', true), 'A+', 0));
  assert.ok(!compatible(donor('O', true), 'A-', 0), 'RhD+ donor to RhD- patient');
  assert.ok(!compatible(donor('A', false), 'O-', 0));
  assert.ok(!compatible(donor('B', false), 'A+', 0));
  assert.ok(compatible(donor('Oh', false), 'B-', 0), 'Bombay red cells lack H and A/B');
  assert.ok(!compatible(donor('O', false), 'Oh-', 0), 'Bombay patient takes only Bombay blood');
  assert.ok(compatible(donor('Oh', false), 'Oh+', 0));
});

test('antigen avoidance', () => {
  const avoid = maskFromList(['E', 'K']);
  assert.ok(!compatible(donor('O', false, ['E']), 'O-', avoid));
  assert.ok(!compatible(donor('O', false, ['K', 'c']), 'O-', avoid));
  assert.ok(compatible(donor('O', false, ['c', 'C', 'Jka']), 'O-', avoid));
});

test('keys are canonical and cover the universe once', () => {
  const keys = allKeys();
  assert.equal(keys.length, UNIVERSE_SIZE);
  assert.equal(new Set(keys).size, UNIVERSE_SIZE);
  assert.equal(UNIVERSE_SIZE, RECIPIENT_TYPES.length * (FULL_MASK + 1));
  for (const k of keys) { const p = parseKey(k); assert.equal(requestKey(p.type, p.avoidMask), k); }
  assert.throws(() => parseKey('O-;hindari=K,E'), /kanonik/);
  assert.throws(() => parseKey('X+;hindari=-'));
});

test('servableKeys matches a brute-force check', () => {
  const donors = syntheticDonors(250, 3);
  const y = servableKeys(donors);
  for (const key of allKeys()) {
    const { type, avoidMask } = parseKey(key);
    const fits = donors.filter((d) => d.units > 0 && compatible(d, type, avoidMask));
    assert.equal(y.has(key), fits.length > 0, key);
    if (fits.length) {
      assert.equal(y.get(key).units, fits.reduce((s, d) => s + d.units, 0));
      assert.equal(y.get(key).donors, fits.length);
      assert.equal(y.get(key).expiryDays, Math.min(...fits.map((d) => d.expiryDays)));
    }
  }
});

test('synthetic data is deterministic per seed', () => {
  assert.deepEqual(syntheticDonors(50, 9), syntheticDonors(50, 9));
  assert.deepEqual(syntheticPatients(10, 4), syntheticPatients(10, 4));
  assert.notDeepEqual(syntheticDonors(50, 9), syntheticDonors(50, 10));
});
