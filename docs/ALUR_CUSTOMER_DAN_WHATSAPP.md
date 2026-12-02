# Alur Customer Datang hingga Transaksi Selesai & Mendapatkan WhatsApp

Dokumen ini menjelaskan alur lengkap perjalanan pelanggan di **Sistem Antrian Raja Emas Indonesia (Antrian REI)**, mulai dari kedatangan di cabang hingga transaksi selesai dan menerima notifikasi WhatsApp.

---

## Ringkasan Alur

```
Customer Datang (/kiosk)
   └─▶ Ambil Tiket (Status: WAITING) ──▶ [WA #1: Info Tiket + Link Live Tracking /t/{token}]
         │
         ▼
   Menunggu & Pantau (/t/{token} & /tv) ──▶ [Opsional WA Pengingat jika mendekati giliran]
         │
         ▼
   Petugas Klik "Panggil Berikutnya" (/loket)
   └─▶ Status: CALLED + Suara di TV (/tv) ──▶ [WA #2: Notifikasi Giliran & Nama Loket]
         │
         ▼
   Customer ke Loket ─▶ Petugas Klik "Mulai Layani"
   └─▶ Status: SERVING (Proses Transaksi)
         │
         ▼
   Petugas Klik "Selesai" (Pilih: Transaksi / Tidak Transaksi)
   └─▶ Status: COMPLETED ──▶ [WA #3: Pesan Selesai + Link Penilaian /r/{token}]
```

---

## Langkah Detail

### 1. Customer Datang & Mengambil Nomor Antrian (`/kiosk?branch={KODE}`)
1. Pelanggan datang ke cabang dan menggunakan perangkat Kiosk (`/kiosk?branch={KODE}`).
2. **Langkah 1 — Data Diri:**
   - Masukkan **Nomor HP / WhatsApp** aktif (jika pelanggan pernah berkunjung, nama lengkap akan terisi otomatis).
   - Masukkan **Nama lengkap**.
3. **Langkah 2 — Pilih Layanan:**
   - Pilih layanan yang dibutuhkan (contoh: *Beli emas*, *Jual emas*, *Cek emas*, *Tanya harga*).
4. Tekan **Ambil nomor antrian**:
   - Sistem membuat tiket dengan status **`WAITING` (Menunggu)**.
   - Layar menampilkan **Nomor Antrian**, estimasi waktu tunggu, serta tombol **Cetak tiket** (opsional) dan **Selesai**.
   - **WhatsApp #1 (`ticket`):** Sistem otomatis mengirim pesan WhatsApp ke nomor pelanggan berisi informasi nomor antrian dan tautan **Live Tracking** (`/t/{token}`).

> *Catatan:* Jika Kiosk sedang terkendala, petugas dapat menerbitkan tiket secara manual melalui tombol **Buat Tiket Cadangan** di halaman `/loket`, dan alur berikutnya tetap sama.

---

### 2. Menunggu & Memantau Antrian (`/t/{token}` & `/tv?branch={KODE}`)
1. Pelanggan dapat memantau antrian melalui:
   - **Tautan Live Tracking (`/t/{token}`)** dari WhatsApp: menampilkan 3 tahap progres (**Menunggu → Dipanggil → Selesai**), nomor antrian pelanggan, nomor antrian saat ini, jumlah antrian di depan, dan estimasi waktu tunggu.
   - **Layar TV Monitor (`/tv?branch={KODE}`)** di area tunggu cabang.
2. Selama status masih **Menunggu**, pelanggan dapat menekan **Batalkan antrian** pada halaman `/t/{token}` jika batal berkunjung.
3. *(Opsional)* Jika antrian mendekati giliran sesuai ambang pengingat yang dikonfigurasi, sistem mengirim **WhatsApp Pengingat (`reminder`)**.

---

### 3. Pemanggilan ke Loket (`/loket` → `/tv` & `/t/{token}`)
1. Petugas loket menekan **Panggil Berikutnya** di halaman `/loket`.
2. Status tiket berubah menjadi **`CALLED` (Dipanggil)**.
3. **Layar TV Monitor (`/tv`)** otomatis memutar suara pengumuman panggilan dan menampilkan nomor antrian beserta **nama loket tujuan**.
4. **Halaman Live Tracking (`/t/{token}`)** otomatis berubah menjadi **Nomor kamu sedang dipanggil** beserta nama loket tujuan.
5. **WhatsApp #2 (`called`):** Sistem otomatis mengirim pesan WhatsApp yang memberitahukan bahwa giliran pelanggan telah dipanggil dan loket mana yang harus dituju.

> *Catatan batas panggilan:* Jika pelanggan belum hadir, petugas dapat menekan **Panggil Ulang** (maksimal **3 kali** panggilan; jika **15 menit** setelah panggilan ke-3 tetap belum dilayani, tiket otomatis kedaluwarsa) atau **Lewati** jika tidak hadir.

---

### 4. Proses Pelayanan / Transaksi di Loket (`SERVING`)
1. Pelanggan datang ke loket yang dipanggil.
2. Petugas menekan **Mulai Layani** di `/loket`.
3. Status tiket berubah menjadi **`SERVING` (Dilayani)** dan petugas memproses transaksi pelanggan hingga selesai.

---

### 5. Transaksi Selesai & Mendapatkan WhatsApp Akhir (`COMPLETED`)
1. Setelah pelayanan selesai, petugas menekan tombol **Selesai** di `/loket` lalu memilih hasil layanan:
   - **Transaksi**, atau
   - **Tidak Transaksi**.
2. Status tiket berubah menjadi **`COMPLETED` (Selesai)**.
3. **WhatsApp #3 (`completed`):** Sistem otomatis mengirim pesan WhatsApp penutup kepada pelanggan yang berisi ucapan terima kasih dan tautan **Penilaian Layanan** (`/r/{token}`) untuk memberi rating **1–5 bintang** serta catatan opsional.
