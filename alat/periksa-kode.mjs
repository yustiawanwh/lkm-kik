#!/usr/bin/env node
// alat/periksa-kode.mjs — Pemeriksa statis untuk kesalahan yang LOLOS dari
// `npm run build` tetapi baru ketahuan di depan murid.
//
// Jalankan: npm run periksa
//
// Tiap pemeriksaan di sini lahir dari kerusakan yang betul-betul pernah
// terjadi, bukan dari aturan gaya. Urutannya dari yang paling merugikan.
import fs from 'node:fs';
import path from 'node:path';

const AKAR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = path.join(AKAR, 'src');
const MIG = path.join(AKAR, 'supabase', 'migrations');

let masalah = 0;
const lapor = (m) => { console.log('  ✗ ' + m); masalah++; };
const bagian = (j) => console.log('\n' + j);

function berkasJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? berkasJs(p) : (d.name.endsWith('.js') ? [p] : []);
  });
}
const files = berkasJs(SRC);
const isiFile = new Map(files.map(f => [f, fs.readFileSync(f, 'utf8')]));
const rel = (f) => path.relative(AKAR, f);

/** Potong props dari `el('tag', { ... }` dan lihat apakah ada anak sesudahnya. */
function* panggilanEl(s, tag) {
  const pola = new RegExp(`el\\(\\s*'${tag}'\\s*,\\s*\\{`, 'g');
  for (const m of s.matchAll(pola)) {
    let i = m.index + m[0].length - 1, dalam = 0;
    while (i < s.length) {
      if (s[i] === '{') dalam++;
      else if (s[i] === '}') { dalam--; if (dalam === 0) break; }
      i++;
    }
    yield {
      props: s.slice(m.index + m[0].length - 1, i + 1),
      adaAnak: /^\s*,\s*[^)\s]/.test(s.slice(i + 1, i + 60)),
      baris: s.slice(0, m.index).split('\n').length
    };
  }
}

// ---- 1. <textarea> yang isinya tidak akan tampil ----
// <textarea> tidak punya atribut value; isi awalnya berasal dari teks anak.
// Kesalahan ini membuat jawaban murid TERSIMPAN tetapi hilang dari layar saat
// lembar dibuka ulang — tidak bisa dibedakan dari gagal simpan. Pernah terjadi
// pada Kanvas (BMC), Tahapan, dan Instrumen Wawancara.
bagian('1. Isi <textarea> yang tidak akan tampil');
for (const [f, s] of isiFile) {
  if (rel(f).endsWith('lib/dom.js')) continue;   // di sinilah penanganannya
  for (const p of panggilanEl(s, 'textarea')) {
    if (/\bvalue\s*:/.test(p.props) && !p.adaAnak) {
      lapor(`${rel(f)}:${p.baris} — textarea memakai value: tanpa teks anak`);
    }
  }
}

// ---- 2. <select> dengan value ----
// Pilihan <select> ditentukan atribut `selected` pada <option>, bukan value
// pada selectnya. Gejalanya: pilihan tersimpan tetapi kembali ke opsi pertama.
bagian('2. Pilihan <select> yang tidak akan tampil');
for (const [f, s] of isiFile) {
  for (const p of panggilanEl(s, 'select')) {
    if (/\bvalue\s*:/.test(p.props)) {
      lapor(`${rel(f)}:${p.baris} — select memakai value:, seharusnya selected pada option`);
    }
  }
}

// ---- 3. Keselarasan tipe lembar ----
// Tipe baru harus ada di TIGA tempat: daftar dropdown, peta label, dan enum
// di basis data. Menambah label saja membuat tipe itu tidak pernah terlihat
// guru; menambah dropdown saja membuat penyimpanannya gagal.
bagian('3. Keselarasan tipe lembar (dropdown / label / enum)');
const kur = fs.readFileSync(path.join(SRC, 'lib', 'data-kurikulum.js'), 'utf8');
const sql = fs.readdirSync(MIG).filter(f => f.endsWith('.sql'))
  .map(f => fs.readFileSync(path.join(MIG, f), 'utf8')).join('\n');
const ambilSet = (re, teks) => {
  const m = teks.match(re);
  return m ? new Set([...m[1].matchAll(/'([a-z_]+)'/g)].map(x => x[1])) : new Set();
};
const daftar = ambilSet(/export const TIPE_LEMBAR = \[([\s\S]*?)\]/, kur);
const label = new Set([...(kur.match(/export const LABEL_TIPE_LEMBAR = \{([\s\S]*?)\};/) || [, ''])[1]
  .matchAll(/(?:^|[{,\s])([a-z_]+)\s*:/g)].map(m => m[1]));
const enumDb = ambilSet(/create type tipe_lembar as enum \(([\s\S]*?)\)/, sql);
for (const t of sql.matchAll(/alter type tipe_lembar add value if not exists '([a-z_]+)'/g)) enumDb.add(t[1]);
for (const t of label) if (!daftar.has(t)) lapor(`"${t}" punya label tetapi tidak ada di TIPE_LEMBAR → tidak pernah muncul di dropdown`);
for (const t of daftar) if (!label.has(t)) lapor(`"${t}" ada di dropdown tetapi tanpa label → tampil kosong`);
for (const t of daftar) if (!enumDb.has(t)) lapor(`"${t}" bisa dipilih guru tetapi bukan nilai enum tipe_lembar → gagal saat disimpan`);
console.log(`  dropdown ${daftar.size} · label ${label.size} · enum ${enumDb.size}`);

// ---- 4. Tabrakan nama tabel dan tipe ----
// Di PostgreSQL, tabel dan tipe berbagi satu ruang nama. Tabel bernama sama
// dengan enum yang sudah ada ditolak dengan galat 42710.
bagian('4. Tabrakan nama tabel vs tipe di migrasi');
const namaSql = new Map();
for (const m of sql.matchAll(/create table (?:if not exists )?([a-z_]+)/g)) {
  (namaSql.get(m[1]) || namaSql.set(m[1], new Set()).get(m[1])).add('tabel');
}
for (const m of sql.matchAll(/create type ([a-z_]+)/g)) {
  (namaSql.get(m[1]) || namaSql.set(m[1], new Set()).get(m[1])).add('tipe');
}
for (const [n, jenis] of namaSql) if (jenis.size > 1) lapor(`"${n}" dibuat sebagai tabel DAN tipe → galat 42710`);

// ---- 5. Tabel yang ditulis klien tetapi tidak ada di migrasi ----
bagian('5. Tabel yang dipanggil klien tetapi tidak ada di migrasi');
const tabelAda = new Set([...namaSql.keys()]);
const bukanTabel = new Set(['bukti', 'lampiran-pesan']);   // ember Storage
for (const [f, s] of isiFile) {
  for (const m of s.matchAll(/\.from\(\s*['"]([a-z_]+)['"]\s*\)/g)) {
    if (!tabelAda.has(m[1]) && !bukanTabel.has(m[1])) lapor(`${rel(f)} → tabel "${m[1]}" tidak ditemukan di migrasi`);
  }
}

// ---- 6. getElementById tanpa elemen ber-id itu ----
// Pernah membuat penyimpanan SELURUH lembar gagal karena satu dropdown yang
// idnya tidak pernah dibuat.
bagian('6. getElementById tanpa elemen yang membuatnya');
for (const [f, s] of isiFile) {
  const dibuat = new Set([...s.matchAll(/\bid:\s*['"]([^'"]+)['"]/g)].map(m => m[1]));
  for (const m of s.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    if (m[1] !== 'app' && !dibuat.has(m[1])) lapor(`${rel(f)} → getElementById('${m[1]}') tanpa elemen ber-id itu di berkas ini`);
  }
}

// ---- 7. Impor yang tidak diekspor ----
bagian('7. Impor yang tidak diekspor modul tujuan');
const ekspor = new Map();
for (const [f, s] of isiFile) {
  const set = new Set();
  for (const m of s.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)/g)) set.add(m[1]);
  for (const m of s.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const b of m[1].split(',')) set.add(b.trim().split(/\s+as\s+/).pop().trim());
  }
  ekspor.set(path.resolve(f), set);
}
for (const [f, s] of isiFile) {
  for (const m of s.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const tujuan = path.resolve(path.dirname(f), m[2]);
    if (!ekspor.has(tujuan)) { lapor(`${rel(f)} → mengimpor dari berkas tak ada: ${m[2]}`); continue; }
    for (const n of m[1].split(',')) {
      const bersih = n.trim().split(/\s+as\s+/)[0].trim();
      if (bersih && !ekspor.get(tujuan).has(bersih)) lapor(`${rel(f)} → "${bersih}" tidak diekspor oleh ${m[2]}`);
    }
  }
}

console.log(masalah === 0
  ? `\n✓ Tidak ada masalah terdeteksi (${files.length} berkas, ${fs.readdirSync(MIG).length} migrasi).`
  : `\n${masalah} masalah ditemukan.`);
process.exit(masalah === 0 ? 0 : 1);
