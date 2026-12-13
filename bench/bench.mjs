// Measures one full match per configuration: bytes per message, compute time
// per party, and the doctor's chance of catching padded requests.
//   node bench/bench.mjs           full run, writes bench/results.json and bench/results.md
//   node bench/bench.mjs --quick   small run for CI, prints only
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import { Judge, Bank, Hospital, runMatch, catchProbability, sampleSize } from '../docs/lib/papsi.js';
import { judgeKeygen, lab } from '../docs/lib/crypto.js';
import { syntheticDonors, servableKeys, allKeys, parseKey, rng } from '../docs/lib/blood.js';
import { judgeService, bankService } from '../docs/lib/services.js';
import { meter, localSend } from '../docs/lib/client.js';

const quick = process.argv.includes('--quick');
const GT_BYTES = 576;

function distinctPatients(n, seed) {
  const r = rng(seed);
  const keys = allKeys().map((k) => [r(), k]).sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]);
  return keys.map((k, i) => ({ ref: `RM-${String(i + 1).padStart(7, '0')}`, ...parseKey(k) }));
}

async function one({ donors, n, p, hide }) {
  const k = judgeKeygen();
  const L = lab.keygen();
  const judge = new Judge({ ...k, p });
  judge.registerLab('RS-BENCH', L.pk);
  const bank = new Bank({ donors: syntheticDonors(donors, 7), judgePk: k.pk });
  const m = meter();
  const call = m.wrap(localSend({ judge: judgeService(judge), bank: bankService(bank) }));
  const hospital = new Hospital({ id: 'RS-BENCH', labSk: L.sk });
  let client = 0;
  const patients = distinctPatients(n, 100 + n);
  const t = performance.now();
  const res = await runMatch({ hospital, patients, judgePk: k.pk, call, hide, timer: (_, x) => { client += x; } });
  const total = performance.now() - t;
  const by = Object.fromEntries(m.log.map((e) => [e.route, e]));
  const y = servableKeys(bank.donors);
  const wrong = res.results.filter((r) => r.match !== y.has(r.key)).length;
  const yCount = res.received;
  return {
    donors, n, p, hide, keysInStock: y.size, keysSent: yCount,
    judgeMs: by['judge/begin'].ms + by['judge/finish'].ms,
    bankStartMs: by['bank/start'].ms, bankFinishMs: by['bank/finish'].ms,
    clientMs: client, totalMs: total,
    bytes: Object.fromEntries(m.log.map((e) => [e.route, { up: e.up, down: e.down }])),
    totalBytes: m.log.reduce((s, e) => s + e.up + e.down, 0),
    paperFinishDown: 96 + yCount * GT_BYTES,
    matches: res.results.filter((r) => r.match).length, wrong,
  };
}

const configs = quick
  ? [{ donors: 120, n: 1, p: 0.25, hide: false }, { donors: 120, n: 10, p: 0.25, hide: false }]
  : [
    { donors: 3000, n: 1, p: 0.25, hide: false },
    { donors: 3000, n: 10, p: 0.25, hide: false },
    { donors: 3000, n: 50, p: 0.25, hide: false },
    { donors: 3000, n: 10, p: 1, hide: false },
    { donors: 3000, n: 10, p: 0.25, hide: true },
    { donors: 10000, n: 10, p: 0.25, hide: false },
  ];

const rows = [];
for (const c of configs) {
  if (!quick) await one({ ...c, donors: 60, n: Math.min(c.n, 3) }); // warm-up
  const r = await one(c);
  rows.push(r);
  console.log(`donors ${r.donors} |Y| ${r.keysSent} n ${r.n} p ${r.p} hide ${r.hide}: total ${r.totalMs.toFixed(0)} ms, bank ${(r.bankStartMs + r.bankFinishMs).toFixed(0)} ms, doctor ${r.judgeMs.toFixed(0)} ms, hospital ${r.clientMs.toFixed(0)} ms, ${r.totalBytes} B, wrong ${r.wrong}`);
  if (r.wrong) process.exitCode = 1;
}

// Detection: analytic, checked by a direct simulation of the doctor's sampler.
const detect = [];
for (const p of [0.1, 0.25, 0.5]) {
  for (const k of [1, 3, 10]) {
    const n = 20 + k;
    const m = sampleSize(n, p);
    let hit = 0;
    const trials = quick ? 2000 : 20000;
    for (let t = 0; t < trials; t++) {
      const idx = [...Array(n).keys()];
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
      if (idx.slice(0, m).some((i) => i < k)) hit++;
    }
    detect.push({ p, honest: 20, bad: k, opened: m, formula: catchProbability(n, k, m), simulated: hit / trials });
  }
}
console.table(detect.map((d) => ({ ...d, formula: d.formula.toFixed(3), simulated: d.simulated.toFixed(3) })));

if (!quick) {
  const machine = `${os.cpus()[0].model}, ${os.cpus().length} vCPU, Node ${process.version}, single thread`;
  await writeFile(new URL('./results.json', import.meta.url), JSON.stringify({ machine, date: new Date().toISOString(), rows, detect }, null, 1));
  const kb = (b) => (b / 1024).toFixed(1);
  const s = (x) => (x / 1000).toFixed(2);
  let md = `# Benchmark results\n\nMachine: ${machine}. One run per row after a warm-up. Synthetic registry (seed 7).\n\n`;
  md += '| donors | keys sent by bank | requests n | p | padded | doctor s | bank s | hospital s | total s | total KB | bank reply KB | same reply with GT elements KB | wrong answers |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|\n';
  for (const r of rows) {
    md += `| ${r.donors} | ${r.keysSent} | ${r.n} | ${r.p} | ${r.hide ? 'yes' : 'no'} | ${s(r.judgeMs)} | ${s(r.bankStartMs + r.bankFinishMs)} | ${s(r.clientMs)} | ${s(r.totalMs)} | ${kb(r.totalBytes)} | ${kb(r.bytes['bank/finish'].down)} | ${kb(r.paperFinishDown)} | ${r.wrong} / ${r.n} |\n`;
  }
  md += '\nBytes per message for donors = 3000, n = 10, p = 0.25:\n\n| message | up B | down B |\n|---|---|---|\n';
  const ref = rows[1];
  for (const [route, b] of Object.entries(ref.bytes)) md += `| ${route} | ${b.up} | ${b.down} |\n`;
  md += '\nChance the doctor opens at least one request that has no lab result (20 honest requests + k bad ones):\n\n| p | bad k | opened | formula | simulated (20 000 runs) |\n|---|---|---|---|---|\n';
  for (const d of detect) md += `| ${d.p} | ${d.bad} | ${d.opened} | ${d.formula.toFixed(3)} | ${d.simulated.toFixed(3)} |\n`;
  await writeFile(new URL('./results.md', import.meta.url), md);
  console.log('wrote bench/results.json and bench/results.md');
}
