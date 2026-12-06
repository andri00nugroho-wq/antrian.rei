# Sistem Antrian REI (Kiosk + TV Display + Monitor-CS + CRM IONBIT)

Aplikasi sistem antrian multi-cabang untuk **Raja Emas Indonesia (REI)** dengan **Kiosk Cabang**, **Live Tracking (`/t/[token]`)**, **Penilaian Layanan (`/r/[token]`)**, **TV Display Realtime**, **Dashboard Loket**, **Admin Cabang**, **Superadmin**, serta integrasi **Monitor-CS**, **CRM IONBIT**, dan **WhatsApp**.

---

## Arsitektur & Tech Stack

- **Backend**: FastAPI (Python 3.12+), SQLAlchemy Async, Alembic, PostgreSQL 17, Redis 7, WebSocket realtime, gTTS (pengumuman suara TV), Argon2 & JWT (PyJWT).
- **Worker**: Background worker (`python -m app.worker` dari image `antrian-backend:local`) untuk pemrosesan job antrian & WhatsApp, pengingat antrian mendekat, sinkronisasi **Monitor-CS** (`GET /counters` tiap 60 detik & polling `GET /events` opsional), sinkronisasi **Customer CRM IONBIT** (tiap 3 menit), sinkronisasi **Staf CS**, serta harga LM REI.
- **Frontend**: Next.js 16 (App Router, `compress: false`), React 19, TypeScript, Tailwind CSS 4, Font Awesome, Open Sans + Nunito.
- **Widgets**: Vite + React (`widgets/`) untuk embed widget ringkasan antrian.
- **Reverse Proxy**: Caddy 2 (`Caddyfile`, `encode zstd gzip`) untuk routing HTTP/HTTPS/HTTP3 ke frontend & backend API/WebSocket.
- **Orkestrasi**: Docker Compose (`compose.yaml`).

---

## Halaman & Route Utama

| Route | Akses | Fungsi |
|---|---|---|
| `/` | Publik / Login | Portal login terpadu (Petugas Loket, Admin Cabang, Superadmin) |
| `/kiosk` | **Wajib Login** (terkunci cabang) | Kiosk pengambilan nomor antrian di cabang (`/kiosk?branch={KODE}`), auto-fill HP dari riwayat tiket & `crm_customers`, cetak tiket/QR WA |
| `/tv` | **Wajib Login** (terkunci cabang) | Layar TV ruang tunggu (antrian aktif, audio TTS, video informasi cabang, harga emas per karat & grafik LM REI) |
| `/loket` | **Wajib Login** (terkunci cabang) | Dashboard petugas loket (panggil, panggil ulang, mulai layanan, lewati, **Jeda/Lanjutkan**, status CS Monitor & XRF) |
| `/t/[token]` | Publik (domain `TRACKING_HOSTS`) | Live tracking status antrian realtime untuk pelanggan (tetap aktif 5 menit setelah selesai/batal/terlewat) |
| `/r/[token]` | Publik (domain `TRACKING_HOSTS`) | Halaman penilaian layanan (rating bintang 1–5) setelah selesai |
| `/antrian/[token]` | Publik (domain `TRACKING_HOSTS`) | Halaman status tiket antrian realtime |
| `/admin` | **Wajib Login** (Admin Cabang) | Panel admin cabang (`/admin`, `/tiket`, `/layanan`, `/loket`, `/staf`, `/pelanggan`, `/harga`, `/pengaturan`) |
| `/superadmin` | **Wajib Login** (Superadmin) | Panel superadmin (`/superadmin`, `/harga`, `/cabang`, `/layanan`, `/pengguna`, `/antrian`, `/aktivitas`, `/webhooks`, `/pelanggan`, `/crm-customers`, `/api`, `/pengaturan`) |

---

## Fitur & Integrasi Utama

1. **Kiosk, Live Tracking & WhatsApp**
   - Pelanggan mengambil nomor antrian di `/kiosk` dengan No. HP/WhatsApp dan nama; nomor HP pelanggan lama maupun baru otomatis terdeteksi dari riwayat `tickets` lokal maupun database `crm_customers` (CRM IONBIT).
   - Mendukung cetak struk thermal, QR WhatsApp cabang, pembatalan mandiri saat menunggu, pengingat antrian mendekat (*2-ahead*), dan penilaian layanan (`/r/[token]`).
   - Domain khusus tracking (`TRACKING_HOSTS`, mis. `livetracking.rajaemas.cloud`) diisolasi di `frontend/proxy.ts` sehingga hanya melayani rute tracking (`/t/*`, `/r/*`, `/antrian/*`).
   - Link tracking tetap aktif selama **5 menit** setelah antrian selesai/dibatalkan/terlewat sebelum berubah menjadi layar *"Antrian sudah tidak aktif"*.

2. **Integrasi Monitor-CS (`API v1.1`)**
   - **Webhook**: `POST /api/webhooks/monitor-cs` (`Authorization: Bearer <MONITOR_CS_API_KEY>`, idempoten per `counter.id` & `id` event, mengabaikan `test: true`).
   - **Polling (opsional)**: `GET /events` jika `MONITOR_CS_POLL_ENABLED=true`.
   - **Sinkronisasi Counter**: `GET /counters` setiap 1 menit memetakan cabang, counter, dan nama **CS Monitor** di `/loket`, serta menyembunyikan counter yang dihapus tanpa menghilangkan riwayat tiket.
   - **Auto-call & Jeda**: `service.started` mengubah tiket `CALLED` → `SERVING` dan menutup tiket `SERVING` lama jika `service.id` berbeda; `service.finished` memanggil nomor berikutnya jika `call_next: true` dan loket tidak sedang **Jeda** (atau menandai counter siap bila antrian sedang kosong).

3. **Integrasi CRM IONBIT (`/api/v1`)**
   - **Customer CRM**: sinkronisasi otomatis ke tabel `crm_customers` (backfill bertahap dari ID terbaru + incremental sync tiap **3 menit** tanpa duplikat), ditampilkan read-only di `/superadmin/crm-customers`.
   - **Staf / Customer Service**: sinkronisasi data CS dari `GET /api/v1/customer-services`; saat tambah cabang baru, staf CS yang sesuai cabang otomatis masuk sebagai `STAFF` (status awal Nonaktif).
   - **Daftar Cabang**: tetap menggunakan `REI_BRANCH_API_URL` (`https://rei-api.rajaemas.dev/api/branches.php`).

4. **Keamanan, Lockout & External API**
   - **Isolasi cabang**: `/kiosk`, `/tv`, dan `/loket` wajib login dan terkunci ke cabang akun masing-masing (`403 Forbidden` jika mencoba mengubah `?branch=` ke cabang lain, kecuali `superadmin`).
   - **Proteksi brute-force login**: menampilkan sisa percobaan sebelum jeda (`5 menit` pada gagal ke-5, `10 menit` pada gagal ke-8) dan blokir permanen pada gagal ke-9 hingga dibuka oleh Superadmin.
   - **Rate limiting & Security Headers**: CSP `'nonce-...'` dinamis tanpa `unsafe-inline`, `default-src 'none'` di API JSON, HSTS, COOP/CORP, HTTP/3, serta kontrol kuota harian External API.

---

## Struktur Direktori

```text
.
├── backend/            # FastAPI app, Alembic migrations, worker, dan pytest tests
├── frontend/           # Next.js 16 App Router (kiosk, tv, loket, admin, superadmin, tracking)
├── widgets/            # Vite + React queue summary widget
├── scripts/            # Utilitas operasional (backup database)
├── Caddyfile           # Konfigurasi reverse proxy Caddy
├── compose.yaml        # Docker Compose (postgres, redis, backend, worker, frontend, proxy)
└── .env.example        # Template environment variables
```

---

## Menjalankan Aplikasi (Docker Compose)

1. Salin template environment dan isi variabel wajib (`POSTGRES_PASSWORD`, `SECRET_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, konfigurasi `MONITOR_CS_*`, `IONBIT_API_*` / `CRM_API_*`, `TRACKING_BASE_URL`, `TRACKING_HOSTS`, serta `DIAL_*` jika menggunakan WhatsApp):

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
