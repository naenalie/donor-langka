import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../server/app.mjs';
import { Hospital, runMatch } from '../docs/lib/papsi.js';
import { lab, G2 } from '../docs/lib/crypto.js';
import { syntheticPatients, servableKeys } from '../docs/lib/blood.js';
import { meter, httpSend } from '../docs/lib/client.js';
import { hex } from '../docs/lib/wire.js';

test('HTTP server: register lab, authorize, match, audit, static page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'donor-'));
  const { server, bank } = await createServer({ dataDir: dir, adminToken: 'rahasia', p: 0.5, donorCount: 150 });
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  try {
    const L = lab.keygen();
    const body = JSON.stringify({ hospitalId: 'RS-HTTP', labPk: hex(L.pk) });
    assert.equal((await fetch(`${base}/api/judge/labs`, { method: 'POST', body })).status, 401);
    assert.equal((await fetch(`${base}/api/judge/labs`, { method: 'POST', headers: { authorization: 'Bearer rahasia' }, body })).status, 200);

    const m = meter();
    const call = m.wrap(httpSend(base));
    const meta = await call('judge/meta');
    const patients = [...syntheticPatients(6, 21), { ref: 'RM-0000002', type: 'O+', avoidMask: 0 }];
    const hospital = new Hospital({ id: 'RS-HTTP', labSk: L.sk, epoch: meta.epoch });
    const res = await runMatch({ hospital, patients, judgePk: G2.fromBytes(meta.pk), call });
    assert.ok(res.authorized);
    const y = servableKeys(bank.donors);
    for (const r of res.results) assert.equal(r.match, y.has(r.key), r.key);
    assert.deepEqual(m.log.map((e) => e.route), ['judge/meta', 'judge/begin', 'judge/finish', 'bank/start', 'bank/finish']);

    const audit = await call('judge/audit');
    assert.equal(audit.audit[0].outcome, 'disetujui');
    const lines = (await readFile(join(dir, 'audit.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, 1);
    const reqs = await call('bank/requests');
    assert.equal(reqs.requests.length, 2);

    // the doctor's key survives a restart
    const keyBefore = await readFile(join(dir, 'judge.key'), 'utf8');
    const again = await createServer({ dataDir: dir });
    assert.equal(hex(again.judgePk.toBytes(true)), hex(meta.pk));
    assert.equal(await readFile(join(dir, 'judge.key'), 'utf8'), keyBefore);
    assert.ok(again.judge.labs.has('RS-HTTP'), 'registered labs are kept');

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Donor Langka/);
    assert.equal((await fetch(`${base}/../package.json`)).status !== 200, true);
    assert.equal((await fetch(`${base}/api/bank/tidakada`)).status, 404);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
