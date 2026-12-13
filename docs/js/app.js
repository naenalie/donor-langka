import { Hospital, runMatch, sampleSize, catchProbability } from '../lib/papsi.js';
import { lab, G2 } from '../lib/crypto.js';
import {
  PANEL, PANEL_LABEL, RECIPIENT_TYPES, syntheticPatients, requestKey, allKeys, listFromMask, maskFromList,
} from '../lib/blood.js';
import { hex } from '../lib/wire.js';
import { workerTransport, httpTransport } from './transport.js';

const $ = (s) => document.querySelector(s);
const nf = new Intl.NumberFormat('id-ID');
const nf1 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const bytes = (n) => (n < 1024 ? `${nf.format(n)} B` : `${nf1.format(n / 1024)} kB`);
const ms = (x) => (x < 1000 ? `${nf.format(Math.round(x))} ms` : `${nf1.format(x / 1000)} dtk`);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const HOSPITAL = 'RS-MELATI';
const params = new URLSearchParams(location.search);
const serverUrl = params.get('server');

let tx, judgePk, epoch, labKey;
let patients = syntheticPatients(8, 11);
let seed = 11;

const avoidText = (mask) => listFromMask(mask).map((a) => PANEL_LABEL[a]).join(', ') || 'tidak ada';

function renderPatients() {
  const tb = $('#tabel-pasien tbody');
  tb.innerHTML = patients.map((p, i) => `<tr>
    <td class="mono">${esc(p.ref)}</td><td class="mono">${esc(p.type)}</td><td>${esc(avoidText(p.avoidMask))}</td>
    <td class="aksi"><button class="hapus" data-i="${i}" aria-label="Hapus ${esc(p.ref)}">Hapus</button></td></tr>`).join('')
    || '<tr><td colspan="4" class="kosong">Belum ada pasien.</td></tr>';
  updateOdds();
}

function setupForm() {
  $('#tambah-gol').innerHTML = RECIPIENT_TYPES.map((t) => `<option>${t}</option>`).join('');
  $('#tambah-gol').value = 'O-';
  $('#tambah-antigen').insertAdjacentHTML('beforeend', PANEL.map((a) =>
    `<label class="centang kecil"><input type="checkbox" value="${a}"> ${esc(PANEL_LABEL[a])}</label>`).join(''));
  $('#form-tambah').addEventListener('submit', (e) => {
    e.preventDefault();
    const list = [...document.querySelectorAll('#tambah-antigen input:checked')].map((x) => x.value);
    const n = patients.length;
    patients.push({ ref: `RM-${String(200417 + n * 53).padStart(7, '0')}`, type: $('#tambah-gol').value, avoidMask: maskFromList(list) });
    renderPatients();
  });
  $('#acak').addEventListener('click', () => { seed += 1; patients = syntheticPatients(8, seed); renderPatients(); });
  $('#tabel-pasien').addEventListener('click', (e) => {
    const b = e.target.closest('.hapus');
    if (!b) return;
    patients.splice(Number(b.dataset.i), 1);
    renderPatients();
  });
  for (const id of ['#p', '#nakal']) $(id).addEventListener('input', updateOdds);
}

function distinctKeys() { return new Set(patients.map((p) => requestKey(p.type, p.avoidMask))).size; }

function updateOdds() {
  const p = Number($('#p').value);
  const k = Number($('#nakal').value);
  $('#p-nilai').textContent = `${Math.round(p * 100)}%`;
  $('#nakal-nilai').textContent = String(k);
  const n = distinctKeys() + k;
  if (!n) { $('#peluang').textContent = ''; return; }
  const m = sampleSize(n, p);
  if (!k) { $('#peluang').textContent = `Rumah sakit jujur. Dokter akan membuka ${m} dari ${n} permintaan.`; return; }
  const pr = catchProbability(n, k, m);
  $('#peluang').textContent = `Dokter membuka ${m} dari ${n} permintaan. Peluang paling sedikit satu permintaan palsu ikut terbuka, dan semuanya ditolak: ${nf1.format(pr * 100)}%.`;
}

const ROUTE_TEXT = {
  'judge/begin': ['rs', 'dokter', 'Komitmen semua permintaan (titik acak, isi tertutup)', 'Nomor permintaan yang ingin dibuka'],
  'judge/finish': ['rs', 'dokter', 'Isi permintaan terpilih + tanda tangan lab + bukti', 'Tanda tangan dokter untuk semua permintaan'],
  'bank/start': ['rs', 'bank', 'Nama rumah sakit dan tanggal berlaku', 'Daftar golongan yang tersedia, disamarkan'],
  'bank/finish': ['rs', 'bank', 'Titik dari bank, dikunci dengan rahasia rumah sakit', 'Kunci sesi + label terenkripsi per golongan'],
};
const LANE = { rs: 0, dokter: 1, bank: 2 };

function renderMessages(log, timers) {
  const ol = $('#pesan');
  ol.innerHTML = '';
  for (const e of log) {
    const t = ROUTE_TEXT[e.route];
    if (!t) continue;
    const [from, to, upText, downText] = t;
    ol.insertAdjacentHTML('beforeend', `<li class="baris dari-${LANE[from]} ke-${LANE[to]}"><span class="isi">${esc(upText)}</span><span class="angka">${bytes(e.up)}</span></li>`);
    ol.insertAdjacentHTML('beforeend', `<li class="baris balik dari-${LANE[to]} ke-${LANE[from]}"><span class="isi">${esc(downText)}</span><span class="angka">${bytes(e.down)} · ${ms(e.ms)}</span></li>`);
  }
  const up = log.reduce((s, e) => s + e.up, 0), down = log.reduce((s, e) => s + e.down, 0);
  const total = log.reduce((s, e) => s + e.ms, 0) + timers.rs;
  $('#ringkas').textContent = `Total ${bytes(up + down)} lewat jaringan (${bytes(up)} dari rumah sakit, ${bytes(down)} ke rumah sakit). Waktu ${ms(total)}, termasuk ${ms(timers.rs)} hitungan di rumah sakit.`;
}

function renderResults(res) {
  const tb = $('#tabel-hasil tbody');
  if (!res.authorized) {
    tb.innerHTML = `<tr><td colspan="3" class="tolak">Dokter menolak seluruh permintaan: ${esc(res.reason)}. Tidak ada yang bisa dicocokkan.</td></tr>`;
    return;
  }
  const rows = [];
  for (const r of res.results) {
    const who = r.fishing ? '<span class="redup">tanpa pasien (palsu)</span>' : r.refs.map(esc).join('<br>');
    const hasil = r.match
      ? `<span class="ada">Ada: ${nf.format(r.label.units)} kantong dari ${nf.format(r.label.donors)} donor</span><span class="kecil-ket">kedaluwarsa paling cepat ${r.label.expiryDays} hari lagi</span>`
      : '<span class="tidak">Tidak ada kantong yang cocok saat ini</span>';
    rows.push(`<tr${r.fishing ? ' class="palsu"' : ''}><td class="mono">${who}</td><td class="mono">${esc(r.key.replace(';hindari=', ' · hindari '))}</td><td>${hasil}</td></tr>`);
  }
  tb.innerHTML = rows.join('');
}

function shortHex(u8) { const h = hex(u8); return `${h.slice(0, 12)}…${h.slice(-6)}`; }

async function renderViews(res, seenByBank) {
  const audit = await tx.call('judge/audit');
  const a = audit.audit[0];
  if (a) {
    const list = a.seen.map((s) => `<li class="mono">${esc(s.key.replace(';hindari=', ' · hindari '))} <span class="redup">(${esc(s.ref)})</span></li>`).join('');
    $('#lihat-dokter').innerHTML = `<p>${a.outcome === 'disetujui' ? 'Menyetujui' : 'Menolak'} ${a.n} permintaan setelah membuka ${a.sampled}.</p>
      ${a.reason ? `<p class="tolak">${esc(a.reason)}</p>` : ''}
      ${list ? `<p class="ket">Isi yang dibuka:</p><ul class="daftar">${list}</ul>` : ''}
      <p class="ket">${a.n - a.sampled} permintaan lain hanya terlihat sebagai titik acak 48 byte.</p>`;
  }
  if (seenByBank) {
    $('#lihat-bank').innerHTML = `<p>Dari <span class="mono">${esc(seenByBank.hospitalId)}</span>, berlaku ${esc(seenByBank.epoch)}.</p>
      <p>${nf.format(seenByBank.points.length)} titik yang sudah dikunci rumah sakit, misalnya:</p>
      <ul class="daftar mono">${seenByBank.points.slice(0, 3).map((p) => `<li>${shortHex(p)}</li>`).join('')}</ul>
      <p class="ket">Bank tidak menerima apa pun setelah itu, jadi tidak tahu golongan mana yang dicari atau cocok.</p>`;
  } else {
    $('#lihat-bank').innerHTML = '<p>Tidak dihubungi, karena dokter menolak.</p>';
  }
  const plain = new TextEncoder().encode(JSON.stringify(patients.map((p) => ({ rm: p.ref, gol: p.type, hindari: listFromMask(p.avoidMask) })))).length;
  $('#lihat-biasa').innerHTML = `<p>Rumah sakit mengirim daftar pasien (${bytes(plain)}) ke bank, atau bank mengirim daftar donor ke rumah sakit.</p>
    <p>Satu pihak memegang data kesehatan pihak lain, dan tidak ada yang memastikan permintaan itu sungguh untuk pasien.</p>`;
}

async function connect() {
  labKey = lab.keygen();
  if (serverUrl) {
    tx = httpTransport(serverUrl);
    $('#mode').textContent = `Terhubung ke server ${serverUrl}. Bagian yang dibuka ke dokter diatur oleh server.`;
    const token = params.get('token') || 'ganti-token-ini';
    const r = await fetch(`${serverUrl.replace(/\/$/, '')}/api/judge/labs`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ hospitalId: HOSPITAL, labPk: hex(labKey.pk) }) });
    if (!r.ok) throw new Error('lab rumah sakit gagal didaftarkan ke server');
    const meta = await tx.call('judge/meta');
    judgePk = G2.fromBytes(meta.pk); epoch = meta.epoch;
    $('#p').value = meta.p; $('#p').disabled = true;
  } else {
    tx = workerTransport();
    await tx.judge.op('init', { p: Number($('#p').value) });
    const meta = await tx.call('judge/meta');
    judgePk = G2.fromBytes(meta.pk); epoch = meta.epoch;
    await tx.judge.op('registerLab', HOSPITAL, Array.from(labKey.pk));
    const bm = await tx.bank.op('init', { judgePk: Array.from(meta.pk), donors: 3000, seed: 7 });
    $('#mode').textContent = `Server dokter dan bank darah berjalan di tab ini (Web Worker). Daftar bank: ${nf.format(bm.donors)} donor sintetis, ${nf.format(bm.available)} dengan kantong siap.`;
  }
  tx.meter.log.length = 0;
  updateOdds();
}

async function run() {
  if (!patients.length) { $('#status').textContent = 'Tambahkan paling sedikit satu pasien.'; return; }
  const btn = $('#jalan');
  btn.disabled = true;
  const t0 = performance.now();
  const tick = setInterval(() => { $('#status').textContent = `Menghitung… ${ms(performance.now() - t0)}`; }, 200);
  try {
    if (tx.kind === 'worker') await tx.judge.op('setP', Number($('#p').value));
    const own = new Set(patients.map((p) => requestKey(p.type, p.avoidMask)));
    const k = Number($('#nakal').value);
    const extra = allKeys().filter((x) => !own.has(x)).sort(() => Math.random() - 0.5).slice(0, k);
    tx.meter.log.length = 0;
    const timers = { rs: 0 };
    let seenByBank = null;
    const call = async (route, msg) => {
      if (route === 'bank/start') seenByBank = { hospitalId: msg.hospitalId, epoch: msg.epoch };
      if (route === 'bank/finish') seenByBank.points = msg.evaluated;
      return tx.call(route, msg);
    };
    const hospital = new Hospital({ id: HOSPITAL, labSk: labKey.sk, epoch });
    const res = await runMatch({ hospital, patients, extra, hide: $('#sembunyi').checked, judgePk, call, timer: (_, x) => { timers.rs += x; } });
    renderMessages(tx.meter.log.slice(), timers);
    renderResults(res);
    await renderViews(res, res.authorized ? seenByBank : null);
    const found = res.authorized ? res.results.filter((r) => r.match && !r.fishing).length : 0;
    $('#status').textContent = res.authorized
      ? `Selesai dalam ${ms(performance.now() - t0)}. ${found} dari ${res.results.filter((r) => !r.fishing).length} permintaan ada kantongnya.`
      : `Ditolak dokter setelah ${ms(performance.now() - t0)}.`;
  } catch (e) {
    $('#status').textContent = `Gagal: ${e.message}`;
  } finally {
    clearInterval(tick);
    btn.disabled = false;
  }
}

setupForm();
renderPatients();
$('#jalan').disabled = true;
connect().then(() => { $('#jalan').disabled = false; }).catch((e) => { $('#mode').textContent = `Gagal menyiapkan server: ${e.message}`; });
$('#jalan').addEventListener('click', run);
