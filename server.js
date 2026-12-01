// Invoice Raja Foodtray: halaman invoice + pengirim WhatsApp (hanya kirim, tanpa balas otomatis).
// WhatsApp tersambung dengan scan QR (seperti WhatsApp Web) memakai pustaka Baileys.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } from '@whiskeysockets/baileys';
import QRCode from 'qrcode';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR || path.join(here, 'data');
const AUTH = path.join(DATA, 'wa-auth');
const DBFILE = path.join(DATA, 'db.json');
const PORT = Number(process.env.PORT || 8790);
const PIN = process.env.APP_PIN || '';
const MAX_BODY = 30 * 1024 * 1024;

if (PIN.length < 6) {
  console.error('APP_PIN belum diisi atau kurang dari 6 karakter. Isi di file .env lalu jalankan lagi.');
  process.exit(1);
}
fs.mkdirSync(DATA, { recursive: true });

/* ---------- penyimpanan ---------- */
let db = { settings: {}, images: {}, invoices: {}, kiriman: [], kontak: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DBFILE, 'utf8')) }; } catch { /* file belum ada */ }
let saveTimer = null;
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 3000); }
function save() {
  const tmp = DBFILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DBFILE);
}

/* ---------- WhatsApp ---------- */
const wa = { status: 'mulai', qr: null, me: null };
let sock = null;
async function connectWa() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH);
    const opts = { auth: state, browser: Browsers.ubuntu('Chrome'), syncFullHistory: false, markOnlineOnConnect: false };
    try { opts.version = (await fetchLatestBaileysVersion()).version; } catch { /* pakai versi bawaan */ }
    try { opts.logger = (await import('pino')).default({ level: 'warn' }); } catch { /* logger bawaan */ }
    sock = makeWASocket(opts);
    sock.ev.on('creds.update', saveCreds);
    // Nama kontak dari WhatsApp di HP (ikut tersinkron saat perangkat ditautkan).
    const simpanKontak = (jid, nama) => {
      if (!jid || !nama || !/@(s\.whatsapp\.net|lid)$/.test(jid)) return;
      db.kontak ||= {};
      if (db.kontak[jid] !== nama) { db.kontak[jid] = String(nama).slice(0, 80); saveSoon(); }
    };
    sock.ev.on('messaging-history.set', ({ chats = [], contacts = [] }) => {
      contacts.forEach((c) => simpanKontak(c.id, c.name));
      chats.forEach((c) => simpanKontak(c.id, c.name));
    });
    sock.ev.on('contacts.upsert', (list) => list.forEach((c) => simpanKontak(c.id, c.name)));
    sock.ev.on('contacts.update', (list) => list.forEach((c) => simpanKontak(c.id, c.name)));
    sock.ev.on('chats.upsert', (list) => list.forEach((c) => simpanKontak(c.id, c.name)));
    sock.ev.on('connection.update', async (u) => {
      if (u.qr) { wa.status = 'qr'; wa.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 }); }
      if (u.connection === 'open') { wa.status = 'terhubung'; wa.qr = null; wa.me = String(sock.user?.id || '').split(/[:@]/)[0]; console.log('WhatsApp terhubung:', wa.me); }
      if (u.connection === 'close') {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        wa.status = 'putus'; wa.qr = null; wa.me = null;
        if (code === DisconnectReason.loggedOut) fs.rmSync(AUTH, { recursive: true, force: true });
        setTimeout(connectWa, 4000);
      }
    });
  } catch (e) {
    console.error('Gagal menyambung WhatsApp:', e?.message || e);
    wa.status = 'putus';
    setTimeout(connectWa, 15000);
  }
}
const fail = (status, message) => Object.assign(new Error(message), { status });
function nomor(v) { let n = String(v || '').replace(/\D/g, ''); if (n.startsWith('0')) n = '62' + n.slice(1); return n; }
async function waSend({ to, kind, buffer, filename, caption }) {
  if (wa.status !== 'terhubung' || !sock) throw fail(503, 'WhatsApp belum terhubung. Scan QR di tab Pengaturan.');
  let jid;
  const tujuan = String(to || '').trim();
  if (/[a-z]/i.test(tujuan) && !tujuan.includes('@')) {
    const cari = tujuan.toLowerCase().replace(/\s+/g, ' ');
    const cocok = Object.entries(db.kontak || {}).filter(([, n]) => String(n).toLowerCase().replace(/\s+/g, ' ') === cari);
    if (!cocok.length) throw fail(400, 'Kontak "' + tujuan + '" tidak ditemukan. Bot hanya mengenal kontak yang pernah chat dengan Anda. Isi nomornya sekali.');
    if (cocok.length > 1) throw fail(400, 'Ada ' + cocok.length + ' kontak bernama "' + tujuan + '". Isi nomornya supaya tidak salah kirim.');
    jid = cocok[0][0];
  } else if (tujuan.includes('@')) jid = tujuan;
  else {
    const n = nomor(to);
    if (n.length < 9) throw fail(400, 'Kontak atau nomor WhatsApp tujuan belum diisi.');
    const [r] = await sock.onWhatsApp(n);
    if (!r?.exists) throw fail(400, 'Nomor ' + n + ' tidak terdaftar di WhatsApp.');
    jid = r.jid;
  }
  const r = { jid };
  const msg = kind === 'image'
    ? { image: buffer, caption: caption || undefined }
    : { document: buffer, mimetype: 'application/pdf', fileName: filename || 'invoice.pdf', caption: caption || undefined };
  const res = await sock.sendMessage(r.jid, msg);
  return res?.key?.id || null;
}

/* ---------- baca foto surat jalan (opsional, butuh ANTHROPIC_API_KEY) ---------- */
const OCR_ON = Boolean(process.env.ANTHROPIC_API_KEY);
const OCR_PROMPT = 'Gambar terlampir adalah foto surat jalan (delivery order) dari Indonesia. Baca isinya dengan teliti dan jawab HANYA dengan JSON berbentuk: ' +
  '{"no_surat_jalan": string, "tanggal": "YYYY-MM-DD" atau null, "items": [{"nama": string, "qty": number, "satuan": string}]}. ' +
  'Ambil nomor surat jalan persis seperti tertulis. Setiap baris barang menjadi satu item, nama barang ditulis lengkap seperti di surat jalan, qty berupa angka tanpa pemisah ribuan, satuan misalnya pcs, set, dus, karton. ' +
  'Jangan menebak: bila sesuatu tidak terbaca isi dengan string kosong atau 0. Abaikan harga, tanda tangan dan catatan lain.';
async function ocr(imageB64) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic();
  const response = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageB64 } },
      { type: 'text', text: OCR_PROMPT },
    ] }],
  });
  if (response.stop_reason === 'refusal') throw fail(502, 'Foto tidak bisa dibaca.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const a = text.indexOf('{'), z = text.lastIndexOf('}');
  if (a < 0 || z <= a) throw fail(502, 'Hasil baca foto tidak bisa dipahami.');
  return JSON.parse(text.slice(a, z + 1));
}

/* ---------- HTTP ---------- */
const gagal = new Map(); // ip -> {n, sampai}
function pinOk(req) {
  const ip = req.socket.remoteAddress || '';
  const g = gagal.get(ip);
  if (g && g.sampai > Date.now()) throw fail(429, 'Terlalu banyak percobaan PIN. Coba lagi 15 menit lagi.');
  const a = Buffer.from(String(req.headers['x-pin'] || '')), b = Buffer.from(PIN);
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) { gagal.delete(ip); return; }
  const n = (g?.n || 0) + 1;
  gagal.set(ip, { n, sampai: n >= 10 ? Date.now() + 15 * 60000 : 0 });
  throw fail(401, 'PIN salah.');
}
async function body(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw fail(413, 'File terlalu besar.'); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail(400, 'Permintaan tidak valid.'); }
}
const send = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const okId = (s) => /^[A-Za-z0-9_-]{6,40}$/.test(s || '');
const b64buf = (s) => Buffer.from(String(s || '').replace(/^data:[^,]*,/, ''), 'base64');
const sedang = new Set();

function state() {
  return { wa, ocr: OCR_ON, kontak: Object.entries(db.kontak || {}).map(([jid, nama]) => ({ jid, nama })), settings: db.settings, images: db.images,
    invoices: Object.entries(db.invoices).map(([id, v]) => ({ id, ...v })).sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0)) };
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, m = req.method;
  if (m === 'GET' && (p === '/' || p === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(fs.readFileSync(path.join(here, 'public', 'index.html')));
  }
  if (p === '/health') return send(res, 200, { ok: true, wa: wa.status });
  if (!p.startsWith('/api/')) return send(res, 404, { message: 'Tidak ditemukan.' });
  pinOk(req);

  if (m === 'GET' && p === '/api/state') return send(res, 200, state());
  if (m === 'PUT' && p === '/api/settings') { db.settings = await body(req); save(); return send(res, 200, { ok: true }); }

  let mm = p.match(/^\/api\/images\/(kop|tonny|xue)$/);
  if (mm && m === 'PUT') {
    const b = await body(req);
    if (typeof b.data !== 'string' || !b.data.startsWith('data:image/jpeg') || b.data.length > 400000) throw fail(400, 'Gambar tidak valid.');
    db.images[mm[1]] = { data: b.data, w: Number(b.w) || 1, h: Number(b.h) || 1 }; save();
    return send(res, 200, { ok: true });
  }

  mm = p.match(/^\/api\/invoices\/([^/]+)$/);
  if (mm && okId(mm[1])) {
    const id = mm[1];
    if (m === 'PUT') { db.invoices[id] = await body(req); save(); return send(res, 200, { id }); }
    if (m === 'PATCH') { if (!db.invoices[id]) throw fail(404, 'Invoice tidak ada.'); Object.assign(db.invoices[id], await body(req)); save(); return send(res, 200, { id }); }
    if (m === 'DELETE') { delete db.invoices[id]; save(); return send(res, 200, { ok: true }); }
  }

  // Kirim PDF invoice ke kontak di Pengaturan. Menolak kirim kedua kecuali force.
  if (m === 'POST' && p === '/api/send') {
    const b = await body(req), inv = db.invoices[b.id];
    if (!inv) throw fail(404, 'Invoice belum disimpan.');
    if (inv.status === 'terkirim' && !b.force) throw fail(409, 'Invoice ini sudah terkirim.');
    if (sedang.has(b.id)) throw fail(409, 'Invoice ini sedang dikirim.');
    sedang.add(b.id);
    try {
      const buffer = b64buf(b.pdf);
      if (buffer.length < 200 || buffer.subarray(0, 4).toString() !== '%PDF') throw fail(400, 'PDF tidak valid.');
      const msgId = await waSend({ to: b.to || inv.wa || db.settings.waNomor, kind: 'document', buffer, filename: String(b.filename || 'invoice.pdf').slice(0, 120), caption: String(b.caption || '').slice(0, 1000) });
      Object.assign(inv, { status: 'terkirim', sentAt: Date.now(), updatedAt: Date.now(), waMsgId: msgId, kirimKe: (inv.kirimKe || 0) + 1 }); save();
      return send(res, 200, { ok: true, sentAt: inv.sentAt });
    } finally { sedang.delete(b.id); }
  }

  // Kirim satu file lepas (PDF atau foto). File yang sama persis ditolak kecuali force.
  if (m === 'POST' && p === '/api/send-file') {
    const b = await body(req), buffer = b64buf(b.data);
    const kind = b.kind === 'image' ? 'image' : 'document';
    if (buffer.length < 100) throw fail(400, 'File kosong.');
    if (kind === 'document' && buffer.subarray(0, 4).toString() !== '%PDF') throw fail(400, 'Hanya PDF atau foto yang bisa dikirim.');
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const dulu = db.kiriman.find((k) => k.hash === hash);
    if (dulu && !b.force) throw fail(409, 'File ini sudah pernah dikirim pada ' + new Date(dulu.at).toLocaleString('id-ID') + '.');
    if (sedang.has(hash)) throw fail(409, 'File ini sedang dikirim.');
    sedang.add(hash);
    try {
      await waSend({ to: b.to || db.settings.waNomor, kind, buffer, filename: String(b.filename || 'dokumen.pdf').slice(0, 120), caption: String(b.caption || '').slice(0, 1000) });
      db.kiriman.unshift({ hash, at: Date.now(), nama: String(b.filename || '').slice(0, 120) }); db.kiriman = db.kiriman.slice(0, 500); save();
      return send(res, 200, { ok: true });
    } finally { sedang.delete(hash); }
  }

  if (m === 'POST' && p === '/api/ocr') {
    if (!OCR_ON) throw fail(501, 'Baca foto otomatis belum diaktifkan di server.');
    const b = await body(req);
    return send(res, 200, await ocr(String(b.image || '').replace(/^data:[^,]*,/, '')));
  }

  if (m === 'POST' && p === '/api/wa/logout') {
    try { await sock?.logout(); } catch { /* sudah putus */ }
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { message: 'Tidak ditemukan.' });
}

http.createServer((req, res) => {
  route(req, res).catch((e) => {
    if (!e.status) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { message: e.status ? e.message : 'Terjadi kesalahan di server.' });
  });
}).listen(PORT, () => console.log('Invoice Raja Foodtray berjalan di port ' + PORT));

connectWa();
