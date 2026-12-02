# Sistem Antrian REI (Kiosk + TV Display + WhatsApp Webhook)

Aplikasi sistem antrian multi-cabang untuk **Raja Emas Indonesia (REI)** dengan **Kiosk Antrian**, **Booking Online**, **Live Tracking (`/t/[token]`)**, **Penilaian Layanan (`/r/[token]`)**, **TV Display Realtime**, **Dashboard Loket**, **Admin Cabang**, dan **Superadmin**.

---

## Arsitektur & Tech Stack

- **Backend**: FastAPI (Python 3.12+), SQLAlchemy Async, Alembic, PostgreSQL 17, Redis 7, WebSocket realtime, gTTS (pengumuman suara TV), Argon2 & JWT (PyJWT).
- **Worker**: Background worker (`python -m app.worker` menggunakan image `antrian-backend:local`) untuk pemrosesan job asinkron, pengingat antrian, dan sinkronisasi cabang.
- **Frontend**: Next.js 16, React 19, TypeScript, Tailwind CSS 4, Font Awesome, QRCode (`qrcode.react`).
- **Widgets**: Vite + React (`widgets/`) untuk embed widget ringkasan antrian.
- **Reverse Proxy**: Caddy 2 (`Caddyfile`) untuk routing HTTP/HTTPS ke frontend & backend API/WebSocket.
- **Orkestrasi**: Docker Compose (`compose.yaml`).

---

## Halaman & Route Utama

| Route | Fungsi |
|---|---|
| `/` | Portal login terpadu (Petugas Loket, Admin Cabang, Superadmin) |
| `/kiosk` | Kiosk pengambilan nomor antrian oleh pelanggan di cabang (`/kiosk?branch={KODE}`) |
| `/booking` | Booking antrian online & jadwal cabang |
| `/t/[token]` | Live tracking status antrian realtime untuk pelanggan |
| `/r/[token]` | Halaman penilaian layanan (rating bintang 1–5) setelah selesai |
| `/antrian/[token]` | Halaman status tiket antrian realtime |
| `/tv` | Layar TV ruang tunggu (antrian aktif, audio TTS, video informasi cabang, harga emas) |
| `/loket` | Dashboard petugas loket (panggil, panggil ulang, mulai layanan, selesai/skip, pilih hasil transaksi) |
| `/admin` | Panel admin cabang (pengaturan cabang, loket, staf, jam operasional, video TV, laporan) |
| `/superadmin` | Panel superadmin (multi-cabang, layanan, user & buka blokir akun, template & statistik WhatsApp, webhook Dial.id, API eksternal, log aktivitas) |

---

## Fitur Utama

1. **Antrian Multi-Kanal (Kiosk & Booking Online)**
   - Pelanggan mengambil nomor antrian di Kiosk dengan mengisi No. HP/WhatsApp, nama, dan jenis layanan.
   - Mendukung cetak tiket, live tracking realtime (`/t/[token]`), pembatalan oleh pelanggan saat masih menunggu, dan penilaian layanan (`/r/[token]`).

2. **TV Display Realtime & Audio**
   - Pembaruan panggilan antrian instan melalui WebSocket.
   - Pengumuman suara otomatis (`gTTS`), video informasi cabang (opsional), dan harga emas terkini.

3. **Dashboard Loket & Admin Cabang**
   - Manajemen loket, status pelayanan (`waiting`, `called`, `serving`, `completed`, `skipped`), serta pencatatan hasil transaksi (`Transaksi` / `Tidak Transaksi`).
   - Pengaturan jam operasional, kuota harian, video informasi TV, dan laporan operasional cabang.

4. **Superadmin, Webhook & Integrasi**
   - Isolasi data per cabang + sinkronisasi data cabang & staf.
   - Pengaturan template pesan WhatsApp (`ticket`, `called`, `completed`, `reminder`) global maupun per cabang, serta pemantauan statistik pesan.
   - **Webhook Dial.id**: `POST /api/webhooks/dial-id` memvalidasi HMAC-SHA256 payload mentah melalui header `X-Webhook-Signature` dengan secret `DIAL_WEBHOOK_SECRET` (minimal 32 karakter) dan mencatat event untuk dipantau di Superadmin.
   - **Webhook WhatsApp**: `POST /api/webhooks/whatsapp` dan `POST /api/webhooks/whatsapp/{branch_code}`.
   - Audit trail / log aktivitas seluruh aksi penting.

5. **Keamanan & Proteksi Brute-Force**
   - **Proteksi percobaan login**: salah password berulang akan memblokir akun sementara/permanen hingga Superadmin membuka blokir; seluruh kejadian dicatat ke log aktivitas.
   - **Rate limiting & Security Headers**: pembatasan request per endpoint berbasis Redis (`HTTP 429`), CSP nonce pada frontend, session cookie `HttpOnly`, validasi signature webhook, dan enkripsi secret konfigurasi.

---

## Struktur Direktori

```text
.
├── backend/            # FastAPI app, Alembic migrations, worker, dan pytest tests
├── frontend/           # Next.js 16 App Router (kiosk, tv, loket, admin, superadmin)
├── widgets/            # Vite + React queue summary widget
├── docs/               # Panduan penggunaan, alur customer & WA, dan backup/recovery
├── scripts/            # Utilitas operasional (backup database)
├── Caddyfile           # Konfigurasi reverse proxy Caddy
├── compose.yaml        # Docker Compose (postgres, redis, backend, worker, frontend, proxy)
└── .env.example        # Template environment variables
```

---

## Dokumentasi Terkait

- [Panduan Penggunaan Sistem](docs/PANDUAN_PENGGUNAAN.md)
- [Alur Customer Datang hingga Transaksi Selesai & WA](docs/ALUR_CUSTOMER_DAN_WHATSAPP.md)
- [Backup & Pemulihan Database](docs/BACKUP_RECOVERY.md)

---

## Menjalankan Aplikasi (Docker Compose)

1. Salin template environment dan isi variabel wajib (`POSTGRES_PASSWORD`, `SECRET_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, serta `DIAL_WEBHOOK_SECRET` jika menggunakan webhook Dial.id):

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
