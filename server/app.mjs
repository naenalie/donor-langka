// Node HTTP back end. One process hosts both services for local use; in a real
// deployment the doctor's service and the bank's service run on different
// machines (set ROLE=judge or ROLE=bank). No dependencies beyond Node 22.
//
//   GET  /api/judge/meta     doctor's public key, sampling fraction p, epoch
//   POST /api/judge/begin    commitments -> sample indices
//   POST /api/judge/finish   opened sample + lab attestations + proof -> signatures
//   GET  /api/judge/audit    what the doctor has seen (opened requests only)
//   POST /api/judge/labs     register a hospital lab's Ed25519 key (admin token)
//   GET  /api/bank/meta      registry size, servable keys, universe size
//   POST /api/bank/start     hospital id + epoch -> blinded keys
//   POST /api/bank/finish    evaluated points -> session key + (tag, label) per key
//   GET  /api/bank/requests  what the bank has received (counts only)
//
// POST bodies and all /api replies use the binary format in docs/lib/wire.js.

import http from 'node:http';
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Judge, Bank } from '../docs/lib/papsi.js';
import { judgeKeygen, scalarToBytes, scalarFromBytes, G2 } from '../docs/lib/crypto.js';
import { syntheticDonors } from '../docs/lib/blood.js';
import { judgeService, bankService } from '../docs/lib/services.js';
import { hex, unhex, pack } from '../docs/lib/wire.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const docs = join(root, 'docs');

export async function createServer({
  dataDir = process.env.DATA_DIR || join(root, 'data'),
  role = process.env.ROLE || 'both',
  adminToken = process.env.ADMIN_TOKEN || 'ganti-token-ini',
  p = Number(process.env.SAMPLE_P || 0.25),
  donorCount = Number(process.env.DONORS || 3000),
  judgePkHex = process.env.JUDGE_PK,
  epoch,
} = {}) {
  await mkdir(dataDir, { recursive: true });

  // Doctor's key: generated once, kept in data/judge.key (hex scalar).
  let judge, judgePk;
  if (role !== 'bank') {
    const keyFile = join(dataDir, 'judge.key');
    let sk;
    if (existsSync(keyFile)) sk = scalarFromBytes(unhex((await readFile(keyFile, 'utf8')).trim()));
    else { sk = judgeKeygen().sk; await writeFile(keyFile, hex(scalarToBytes(sk)) + '\n', { mode: 0o600 }); }
    judgePk = G2.BASE.multiply(sk);
    const auditFile = join(dataDir, 'audit.jsonl');
    judge = new Judge({ sk, pk: judgePk, p, ...(epoch && { epoch }), onAudit: (e) => appendFile(auditFile, JSON.stringify(e) + '\n').catch(() => {}) });
    const labsFile = join(dataDir, 'labs.json');
    if (existsSync(labsFile)) for (const [id, pk] of Object.entries(JSON.parse(await readFile(labsFile, 'utf8')))) judge.registerLab(id, unhex(pk));
    judge.saveLabs = () => writeFile(labsFile, JSON.stringify(Object.fromEntries([...judge.labs].map(([k, v]) => [k, hex(v)])), null, 1));
  } else {
    if (!judgePkHex) throw new Error('ROLE=bank needs JUDGE_PK (hex of the doctor\'s G2 public key)');
    judgePk = G2.fromBytes(unhex(judgePkHex));
  }

  // Bank registry: synthetic, generated once and kept in data/donors.json.
  let bank;
  if (role !== 'judge') {
    const donorFile = join(dataDir, 'donors.json');
    let donors;
    if (existsSync(donorFile)) donors = JSON.parse(await readFile(donorFile, 'utf8'));
    else { donors = syntheticDonors(donorCount); await writeFile(donorFile, JSON.stringify(donors)); }
    bank = new Bank({ donors, judgePk, ...(epoch && { epoch }) });
  }

  const js = judge && judgeService(judge);
  const bs = bank && bankService(bank);

  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 4 << 20) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on('error', reject);
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    try {
      if (url.pathname === '/api/judge/labs' && req.method === 'POST' && judge) {
        if (req.headers.authorization !== `Bearer ${adminToken}`) { res.writeHead(401); return res.end(); }
        const { hospitalId, labPk } = JSON.parse(Buffer.from(await readBody(req)).toString('utf8'));
        if (!/^[A-Za-z0-9-]{2,40}$/.test(hospitalId)) throw new Error('bad hospital id');
        judge.registerLab(hospitalId, unhex(labPk));
        await judge.saveLabs();
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"ok":true}');
      }
      const m = /^\/api\/((judge|bank)\/[a-z]+)$/.exec(url.pathname);
      if (m) {
        const svc = m[2] === 'judge' ? js : bs;
        if (!svc) { res.writeHead(404); return res.end(); }
        const body = req.method === 'POST' ? await readBody(req) : undefined;
        const out = await svc(req.method, m[1], body);
        res.writeHead(out.status, { 'content-type': 'application/octet-stream' });
        return res.end(out.body);
      }
      if (url.pathname === '/api/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, role })); }
      // Static files: the same page as GitHub Pages.
      let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
      if (path === '' || path.endsWith('/')) path += 'index.html';
      const file = join(docs, path);
      if (!file.startsWith(docs)) { res.writeHead(403); return res.end(); }
      const data = await readFile(file);
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
      res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'EISDIR') { res.writeHead(404); return res.end(); }
      res.writeHead(400, { 'content-type': 'application/octet-stream' });
      res.end(pack({ error: String(e.message || e) }));
    }
  });
  return { server, judge, bank, judgePk };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT || 8787);
  const { server, judgePk } = await createServer();
  server.listen(port, () => {
    console.log(`donor-langka (${process.env.ROLE || 'both'}) on http://localhost:${port}`);
    console.log(`doctor public key: ${hex(judgePk.toBytes(true))}`);
  });
}
