# Sistem Antrian REI (WhatsApp + TV Display)

Aplikasi sistem antrian multi-cabang untuk **Raja Emas Indonesia (REI)** dengan integrasi **WhatsApp (`apico.id`)**, **Kiosk QR**, **Booking Online**, **TV Display Realtime**, **Dashboard Loket**, **Admin Cabang**, dan **Superadmin**.

---

## Arsitektur & Tech Stack

- **Backend**: FastAPI (Python 3.12+), SQLAlchemy Async, Alembic, PostgreSQL 17, Redis 7, WebSocket realtime, gTTS (pengumuman suara TV), Argon2 & JWT (PyJWT).
- **Worker**: Background worker (`python -m app.worker`) untuk pengiriman pesan WhatsApp asinkron, retry, dan sinkronisasi cabang.
- **Frontend**: Next.js 16, React 19, TypeScript, Tailwind CSS 4, QRCode (`qrcode.react`).
- **Widgets**: Vite + React (`widgets/`) untuk embed widget ringkasan antrian.
- **Reverse Proxy**: Caddy 2 (`Caddyfile`) untuk routing HTTP/HTTPS ke frontend & backend API/WebSocket.
- **Orkestrasi**: Docker Compose (`compose.yaml`).

---

## Halaman & Route Utama

| Route | Fungsi |
|---|---|
| `/` | Halaman utama / portal informasi antrian |
| `/kiosk` | Kiosk pengambilan nomor antrian (QR WhatsApp & cetak/tiket langsung) |
| `/booking` | Booking antrian online (validasi OTP/WhatsApp & jadwal cabang) |
| `/antrian/[token]` | Halaman status tiket antrian realtime untuk pelanggan |
| `/tv` | Layar TV ruang tunggu (antrian aktif, audio TTS, video informasi cabang, harga emas) |
| `/loket` | Dashboard petugas loket (panggil, panggil ulang, mulai layanan, selesai/skip, pilih hasil transaksi) |
| `/admin` | Panel admin cabang (pengaturan cabang, loket, staf, jam operasional, video TV, laporan) |
| `/superadmin` | Panel superadmin (multi-cabang, manajemen user & buka blokir akun, konfigurasi/pantauan/template pesan WhatsApp, log aktivitas) |

---

## Fitur Utama

1. **Antrian Multi-Kanal (WhatsApp, Kiosk QR, Booking Online)**
   - Pelanggan dapat scan QR di Kiosk untuk mengirim token ke WhatsApp resmi cabang atau langsung mengambil tiket.
   - Pengambilan tiket via WhatsApp otomatis membalas nomor antrian beserta tautan pantau status (`/antrian/[token]`).
   - Dukungan jadwal booking online dan pembatalan/validasi tiket.

2. **TV Display Realtime & Audio**
   - Pembaruan panggilan antrian instan melalui WebSocket.
   - Pengumuman suara otomatis (`gTTS`) serta tampilan video informasi cabang (opsional) dan harga emas terkini.

3. **Dashboard Loket & Admin Cabang**
   - Manajemen loket, status pelayanan (`waiting`, `called`, `serving`, `done`, `skipped`), serta pencatatan hasil transaksi (`deal` / `no_deal`).
   - Pengaturan jam operasional, kuota harian, video informasi TV, template pesan WhatsApp cabang, dan laporan ekspor CSV.

4. **Superadmin & Pemantauan WhatsApp**
   - Isolasi data per cabang + sinkronisasi data cabang & staf.
   - Pemantauan status koneksi WhatsApp (`apico.id`), statistik penggunaan WhatsApp per cabang, dan pengaturan template pesan WhatsApp (global maupun per cabang).
   - Audit trail / log aktivitas seluruh aksi penting.
   - Webhook Dial.id menerima dan mencatat JSON ke `POST /api/webhooks/dial-id`, memvalidasi HMAC-SHA256 payload mentah melalui header `X-Webhook-Signature` dengan secret `DIAL_WEBHOOK_SECRET`.

5. **Keamanan & Proteksi Brute-Force**
   - **Proteksi percobaan login**: setelah 5 kegagalan, login ditahan 5 menit; setelah 3 kegagalan tambahan, ditahan 10 menit; kegagalan berikutnya memblokir login akun sampai Super Admin membuka blokir. Perubahan dicatat ke log aktivitas.
   - **Rate limiting IP & Email**: percobaan login berulang atau email tidak terdaftar dibatasi oleh Redis rate limiter dan mengembalikan HTTP `429` (`"Terlalu banyak permintaan. Silakan coba lagi nanti."`).
   - Session cookie `HttpOnly`, validasi webhook signature/secret, dan enkripsi secret konfigurasi.

---

## Struktur Direktori

```text
.
├── backend/            # FastAPI app, Alembic migrations, worker, dan pytest tests
├── frontend/           # Next.js 16 App Router (kiosk, tv, loket, admin, superadmin)
├── widgets/            # Vite + React queue summary widget
├── Caddyfile           # Konfigurasi reverse proxy Caddy
├── compose.yaml        # Docker Compose (postgres, redis, backend, worker, frontend, proxy)
└── .env.example        # Template environment variables
```

---

## Menjalankan Aplikasi (Docker Compose)

1. Salin template environment dan isi variabel wajib (`POSTGRES_PASSWORD`, `SECRET_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, serta konfigurasi `APICO_ID_*` jika mengaktifkan WhatsApp):

   ```bash
   cp .env.example .env
   ```

2. Jalankan seluruh layanan:

   ```bash
   docker compose up -d --build
   ```

3. Cek status health backend:

   ```bash
   curl http://localhost/api/health
   ```
   *(Sesuaikan port dengan `HTTP_PORT` di `.env` jika tidak menggunakan port `80`.)*

---

## Pengembangan & Pengujian Lokal

### Backend (`backend/`)
```bash
cd backend
pytest
```

### Frontend (`frontend/`)
```bash
cd frontend
npm install
npm run typecheck
npm run dev
```
