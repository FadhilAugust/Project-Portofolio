# Panduan Integrasi Fitur Komentar / Pesan Pengunjung (GitHub Pages)

Panduan ini melengkapi fitur **Komentar / Pesan Pengunjung** yang sudah terpasang pada portofolio statis `https://fadhilaugust.github.io/Project-Portofolio/` dengan alur **verifikasi email asli (OTP 6 digit)**, **notifikasi email ke pemilik**, **moderasi privat**, dan **daftar komentar publik tanpa kebocoran alamat email**.

---

## (a) Struktur File

```text
Project-Portofolio/
├── index.html                        # Mount point #commentsMount + inisialisasi widget
├── src/
│   ├── comments/
│   │   ├── commentsWidget.ts         # Controller form, OTP 2 langkah, theme toggle, daftar publik
│   │   └── commentsWidget.css        # Styling tema gelap emerald (default) & tema terang
│   └── utils/
│       ├── commentsLogic.ts          # Sanitasi XSS, validasi email, blocklist disposable, rate-limit
│       └── commentsLogic.test.ts     # Unit test (node:test)
├── worker/
│   ├── comments-worker.js            # Cloudflare Worker (OTP, Resend email, moderasi HMAC, GET publik)
│   └── wrangler.toml                 # Konfigurasi deploy Cloudflare Workers + KV
└── docs/
    └── COMMENTS_INTEGRATION.md       # Panduan ini
```

---

## (b) Ringkasan Integrasi HTML / CSS / JS

Widget sudah terintegrasi otomatis di `index.html`. Jika Anda ingin mengatur opsi atau menempelkannya di halaman statis lain, gunakan konfigurasi berikut:

```html
<!-- 1. Mount container di dalam <body> -->
<div id="commentsMount"></div>

<!-- 2. Inisialisasi di <script type="module"> -->
<script type="module">
  import { initCommentsWidget } from '/src/comments/commentsWidget.ts';

  const commentsWidget = initCommentsWidget(document.getElementById('commentsMount'), {
    // Ganti dengan URL Cloudflare Worker setelah deploy
    apiEndpoint: 'YOUR_API_KEY_OR_ENDPOINT',
    // Hanya dipakai untuk teks petunjuk saat mode pratinjau lokal
    ownerEmailPlaceholder: 'YOUR_OWNER_EMAIL@example.com',
    // Ubah ke false jika hanya ingin pesan masuk ke email pemilik tanpa daftar komentar publik
    showPublicComments: true,
    projects: ['Studio Hero', 'VELL LOOKBOOK', 'VASARI SHELF', 'MINA PORTRAIT'],
    getCurrentProject: () => 'Studio Hero',
  });
</script>
```

> **Catatan Mode Pratinjau Lokal:** Selama `apiEndpoint` masih bernilai `'YOUR_API_KEY_OR_ENDPOINT'`, widget otomatis berjalan dalam **Mode Pratinjau Lokal** sehingga Anda bisa menguji alur lengkap (validasi form, blokir email sekali pakai, pengiriman kode OTP 6 digit simulasi, verifikasi OTP, hingga notifikasi sukses) langsung di browser sebelum menghubungkan Cloudflare Worker.

---

## (c) Langkah Setup Layanan Backend & Email Gratis

### Opsi Utama (Direkomendasikan): Cloudflare Workers + KV + Resend (Gratis)
Alur **OTP 6 digit** membuktikan bahwa pengunjung benar-benar memiliki akses ke inbox email tersebut sebelum notifikasi masuk ke email Anda.

1. **Buat akun Resend gratis** (`https://resend.com` — kuota gratis 3.000 email/bulan, 100 email/hari):
   - Buka **API Keys** → buat API Key baru (`re_...`).
   - *(Opsional tapi disarankan untuk produksi)* Tambahkan domain Anda di **Domains** agar bisa mengirim OTP ke semua alamat email pengunjung. Saat masih memakai pengirim bawaan `onboarding@resend.dev`, Resend hanya mengizinkan pengiriman uji coba ke email akun Resend Anda sendiri.
2. **Siapkan Cloudflare Workers & KV gratis** (`https://dash.cloudflare.com` — 100.000 request/hari gratis):
   ```bash
   npx wrangler login
   npx wrangler kv namespace create COMMENTS_KV
   ```
   Salin `id` namespace yang muncul ke `worker/wrangler.toml` pada bagian `id = "REPLACE_WITH_YOUR_KV_NAMESPACE_ID"`.
3. **Atur variabel & secret di Cloudflare**:
   - Edit `worker/wrangler.toml`:
     - `ALLOWED_ORIGIN = "https://fadhilaugust.github.io"`
     - `OWNER_EMAIL = "YOUR_OWNER_EMAIL@example.com"` *(ganti dengan alamat email asli Anda)*
     - `FROM_EMAIL = "Augusta Portfolio <noreply@domain-anda.com>"`
   - Simpan secret secara aman (tidak masuk ke Git):
     ```bash
     npx wrangler secret put RESEND_API_KEY --config worker/wrangler.toml
     npx wrangler secret put MODERATOR_SECRET --config worker/wrangler.toml
     ```
     *(Untuk `MODERATOR_SECRET`, masukkan string acak minimal 32 karakter, misalnya hasil `openssl rand -hex 32`.)*
4. **Deploy Worker**:
   ```bash
   npx wrangler deploy --config worker/wrangler.toml
   ```
   Salin URL Worker (contoh: `https://augusta-portfolio-comments.namaanda.workers.dev`), lalu masukkan ke:
   - `PUBLIC_BASE_URL` di `worker/wrangler.toml` (lalu deploy ulang sekali agar tautan moderasi email akurat), dan
   - `apiEndpoint` di `index.html` (menggantikan `'YOUR_API_KEY_OR_ENDPOINT'`).

### Trade-Off: OTP Email vs Cloudflare Turnstile / reCAPTCHA + Blokir Disposable Domain

| Pendekatan | Kelebihan | Kekurangan / Trade-off |
|---|---|---|
| **OTP 6 Digit via Worker + Resend (Dipilih)** | Benar-benar memverifikasi kepemilikan inbox email asli; nol spam bot beremail palsu; pemilik langsung menerima reply-to valid. | Membutuhkan 1 langkah tambahan (cek inbox & ketik 6 digit); butuh domain terverifikasi di Resend untuk mengirim OTP ke publik luas. |
| **Turnstile / reCAPTCHA + Blokir Disposable Domain** | Lebih cepat (1 klik kirim tanpa buka inbox); tidak perlu kirim email ke pengunjung. | Tidak membuktikan pengunjung benar-benar pemilik alamat email tersebut (seseorang masih bisa mengetik `oranglain@gmail.com`). |

### Moderasi & Privasi Daftar Komentar Publik
- Setiap komentar yang lolos OTP otomatis disimpan dengan status `pending` (tidak langsung muncul di situs publik).
- Email notifikasi ke `YOUR_OWNER_EMAIL@example.com` menyertakan **Nama**, **Email pengirim**, **Halaman/Proyek asal**, **Timestamp**, **Isi Komentar**, serta dua tombol bertanda tangan HMAC: **Setujui & Tampilkan Publik** dan **Tolak / Arsipkan**.
- Endpoint `GET /api/comments` **hanya** mengembalikan `{ id, name, initials, project, message, createdAt }` untuk komentar berstatus `approved` — **alamat email mentah tidak pernah dikirim ke JSON maupun dirender ke HTML publik**.
- Jika Anda tidak ingin menampilkan komentar publik sama sekali, cukup ubah `showPublicComments: false` pada konfigurasi di `index.html`.

---

## (d) Checklist Pengujian

- [ ] **Validasi Wajib:** Submit form kosong → muncul pesan error per kolom (Nama, Email, Komentar, Checkbox privasi).
- [ ] **Format & Disposable Email:** Uji `bukan-email` dan `uji@mailinator.com` → keduanya ditolak sebelum mengirim OTP.
- [ ] **Anti-XSS:** Kirim komentar berisi `<script>alert('xss')</script> <b>Halo</b>` → tampil sebagai teks biasa yang aman, tidak mengeksekusi script.
- [ ] **Honeypot Anti-Bot:** Isi field tersembunyi `company_website` → request diterima diam-diam tanpa mengirim email notifikasi.
- [ ] **Alur OTP 6 Digit:** Masukkan OTP salah (`000000`) → muncul error; masukkan OTP benar → masuk ke status sukses.
- [ ] **Notifikasi Pemilik:** Cek inbox `YOUR_OWNER_EMAIL@example.com` → pastikan berisi Nama, Email pengirim, Halaman/Proyek asal, Timestamp, dan Isi Komentar.
- [ ] **Moderasi & Privasi Publik:** Klik **Setujui & Tampilkan Publik** → buka tab **Komentar Publik**, lalu cek **Inspect Element / DevTools Network** → pastikan tidak ada satu pun alamat email pengunjung muncul di HTML maupun respon JSON publik.
- [ ] **Rate Limiting:** Kirim berulang lebih dari 3 kali dalam 15 menit → muncul peringatan jeda tunggu.
- [ ] **Tema & Responsif:** Uji tombol ganti tema **Terang / Gelap**, navigasi keyboard (`Esc` menutup laci), serta tampilan di desktop (`1440×900`) dan mobile (`390×844`).
