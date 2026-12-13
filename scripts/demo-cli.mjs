// Runs one hospital request against a running server/app.mjs.
//   node server/app.mjs &   then   node scripts/demo-cli.mjs [http://localhost:8787]
import { Hospital, runMatch } from '../docs/lib/papsi.js';
import { lab, G2 } from '../docs/lib/crypto.js';
import { syntheticPatients } from '../docs/lib/blood.js';
import { meter, httpSend } from '../docs/lib/client.js';
import { hex } from '../docs/lib/wire.js';

const base = process.argv[2] || 'http://localhost:8787';
const token = process.env.ADMIN_TOKEN || 'ganti-token-ini';
const hospitalId = 'RS-MELATI';
const L = lab.keygen();
const reg = await fetch(`${base}/api/judge/labs`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ hospitalId, labPk: hex(L.pk) }) });
if (!reg.ok) throw new Error(`lab registration failed: ${reg.status}`);

const m = meter();
const call = m.wrap(httpSend(base));
const jm = await call('judge/meta');
const judgePk = G2.fromBytes(jm.pk);
const patients = syntheticPatients(Number(process.env.PATIENTS || 12));
const hospital = new Hospital({ id: hospitalId, labSk: L.sk, epoch: jm.epoch });
const res = await runMatch({ hospital, patients, judgePk, call });
for (const e of m.log) console.log(`${e.route.padEnd(14)} up ${String(e.up).padStart(6)} B  down ${String(e.down).padStart(6)} B  ${e.ms.toFixed(0)} ms`);
if (!res.authorized) { console.log('not authorized:', res.reason); process.exit(1); }
for (const r of res.results) console.log(`${r.refs.join(',').padEnd(22)} ${r.key.padEnd(26)} ${r.match ? `${r.label.units} unit, ${r.label.donors} donor, earliest expiry ${r.label.expiryDays} d` : 'no compatible unit'}`);
