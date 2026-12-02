# Panduan Penggunaan Sistem Antrian — Raja Emas Indonesia

Dokumen ini menjelaskan tata cara penggunaan aplikasi **Sistem Antrian Raja Emas Indonesia (Antrian REI)** untuk seluruh peran pengguna: **Pelanggan**, **Petugas Loket**, **Admin Cabang**, dan **Superadmin / Admin IT**.

---

## 1. Daftar Halaman & Akses Cepat

| Peran / Fungsi | URL | Keterangan |
| --- | --- | --- |
| **Portal Login Terpadu** | `/` | Halaman masuk untuk Petugas Loket, Admin Cabang, dan Superadmin |
| **Kiosk Antrian Cabang** | `/kiosk?branch={KODE}` | Pengambilan nomor antrian oleh pelanggan di cabang |
| **Layar TV Monitor** | `/tv?branch={KODE}` | Display antrian real-time, suara panggilan, video promo, dan harga emas |
| **Loket Petugas** | `/loket` | Panel pemanggilan dan pelayanan antrian oleh petugas |
| **Dashboard Admin Cabang** | `/admin` | Manajemen operasional harian per cabang |
| **Dashboard Superadmin** | `/superadmin` | Kendali pusat seluruh cabang, layanan, user, WhatsApp, dan log audit |
| **Live Tracking Pelanggan** | `/t/{token}` | Pantauan antrian real-time pelanggan (via link WhatsApp) |
| **Penilaian Layanan** | `/r/{token}` | Halaman rating bintang 1–5 setelah layanan selesai |

> Ganti `{KODE}` dengan kode cabang yang aktif (contoh: `/kiosk?branch=PUSAT` atau `/tv?branch=14`).

---

## 2. Panduan Pelanggan (Kiosk, Live Tracking & Penilaian)

### A. Mengambil Nomor Antrian di Kiosk (`/kiosk`)
1. Buka halaman Kiosk cabang (`/kiosk?branch={KODE}`).
2. **Langkah 1 — Data Diri:**
   - Masukkan **Nomor HP / WhatsApp** aktif (jika pelanggan sudah pernah berkunjung, nama lengkap akan terisi otomatis).
   - Masukkan **Nama lengkap**.
3. **Langkah 2 — Pilih Layanan:**
   - Pilih salah satu jenis layanan yang tersedia (misalnya: *Beli emas*, *Jual emas*, *Cek emas*, *Tanya harga*).
4. Tekan tombol **Ambil nomor antrian**.
5. Layar akan menampilkan **Nomor Antrian** beserta estimasi waktu tunggu.
   - Tekan **Cetak tiket** untuk mencetak struk antrian.
   - Link **Live Tracking** otomatis dikirim ke WhatsApp pelanggan.
   - Tekan **Selesai** untuk kembali ke layar awal Kiosk.

### B. Memantau Antrian Secara Real-Time (`/t/{token}`)
1. Pelanggan membuka tautan Live Tracking dari pesan WhatsApp.
2. Halaman menampilkan progres 3 tahap (**Menunggu → Dipanggil → Selesai**), nomor antrian Anda, nomor antrian saat ini, jumlah antrian di depan, estimasi waktu tunggu, dan detail tiket.
3. Saat masih berstatus **Menunggu**, pelanggan dapat menekan **Batalkan antrian** jika batal berkunjung.
4. Saat dipanggil, halaman otomatis menampilkan status **Nomor kamu sedang dipanggil** beserta nama loket tujuan.

### C. Memberikan Penilaian Layanan (`/r/{token}`)
1. Setelah pelayanan selesai, pelanggan menerima pesan WhatsApp berisi link penilaian (`/r/{token}`).
2. Pelanggan dapat memilih rating **1 sampai 5 bintang** dan mengisi **Catatan (opsional)**, lalu menekan **Kirim penilaian**.

---

## 3. Panduan Petugas Loket (`/loket`)

1. Masuk melalui **Portal Login (`/`)** atau **`/loket`** menggunakan email dan kata sandi petugas.
2. Pilih **Loket** tempat Anda bertugas (misalnya *Loket 1* atau *Loket 2*).
3. Gunakan tombol kontrol antrian:
   - **Panggil Berikutnya:** Memanggil tiket berikutnya secara otomatis, memutar suara pengumuman di layar TV, dan mengirim notifikasi WhatsApp *giliran Anda*.
   - **Panggil Ulang:** Mengulangi panggilan jika pelanggan belum hadir (maksimal 3 kali panggilan; jika 15 menit setelah panggilan ke-3 belum dilayani, tiket otomatis kedaluwarsa).
   - **Mulai Layani:** Menandai pelanggan sudah berada di loket dan sedang dilayani.
   - **Selesai:** Mengakhiri pelayanan dengan memilih hasil transaksi (*Transaksi* / *Tidak Transaksi*). Sistem otomatis mengirim link penilaian `/r/{token}` ke WhatsApp pelanggan.
   - **Lewati:** Melewati tiket jika pelanggan tidak hadir.
   - **Buat Tiket Cadangan:** Digunakan petugas untuk menerbitkan tiket secara manual jika Kiosk sedang kendala.

---

## 4. Panduan Admin Cabang (`/admin`)

Admin Cabang mengelola operasional satu cabang tertentu:

1. **Ringkasan:** Melihat statistik antrian hari ini, laporan harian per layanan (jumlah total, menunggu, dipanggil, dilayani, selesai, dilewati, batal, dan rata-rata durasi), serta tombol cepat **Buka loket**.
2. **Harga Emas:** Memantau daftar harga emas dan harga buyback sesuai wilayah cabang.
3. **Tiket:** Mencari riwayat tiket berdasarkan tanggal, status, dan layanan. Klik **Lihat detail** pada kolom Aksi untuk melihat *Nama customer, Jenis layanan, No tiket, No HP, Waktu ambil tiket, Durasi pelayanan,* dan *Status*.
4. **Pelanggan:** Melihat daftar kunjungan pelanggan cabang (*Nama, No. HP, No. Tiket, Layanan, Waktu,* dan *Status antrean*).
5. **Layanan:** Mengatur estimasi durasi rata-rata (1–240 menit) dan status aktif/nonaktif layanan cabang (*penambahan layanan & urutan tampilan diatur di Superadmin*).
6. **Loket:** Menambah, mengubah, atau menonaktifkan loket cabang.
7. **Staf:** Menambah, mengubah, mengaktifkan/menonaktifkan akun petugas loket cabang, termasuk membuka blokir akun staf cabang.
8. **Pengaturan:**
   - Mengatur alamat lengkap, jam buka, dan jam tutup cabang.
   - **Ubah Password:** Admin dapat mengubah password sendiri maksimal **3 kali**. Jika sudah mencapai batas 3 kali, form akan terkunci dan Admin harus menghubungi **Admin IT / Superadmin** untuk mereset password.

---

## 5. Panduan Superadmin / Admin IT (`/superadmin`)

Superadmin memiliki akses penuh lintas cabang:

1. **Ringkasan & Kesiapan Cabang:** Memantau trafik seluruh cabang dan membuka langsung halaman **TV**, **Kiosk**, atau **Loket** masing-masing cabang.
2. **Cabang:** Menambah cabang baru, menyinkronkan data cabang dari API REI, serta mengatur wilayah harga emas.
3. **Layanan:** Menambah layanan baru, mengubah detail layanan, dan mengatur **Urutan tampil** (`sort_order`) per cabang atau secara massal.
4. **Pengguna (Reset Blokir & Password):**
   - Mengelola akun Superadmin, Admin Cabang, dan Petugas.
   - **Membuka blokir akun:** Jika pengguna salah memasukkan password **5 kali**, akun otomatis nonaktif/terblokir. Aktifkan kembali melalui menu *Pengguna*.
   - **Reset batas ubah password:** Jika Admin Cabang sudah mencapai batas 3 kali ubah password, ubah password akun tersebut di Superadmin agar kuota ubah passwordnya kembali ke `0/3`.
5. **Antrian & Log Aktivitas:** Memantau seluruh tiket lintas cabang dan mengaudit log aktivitas (login, blokir akun, perubahan data, dan pengiriman notifikasi).
6. **Pengaturan & Pantauan WhatsApp:**
   - Mengatur **Template Pesan WhatsApp** (`ticket`, `called`, `completed`) secara global atau khusus per cabang.
   - Mengatur **Otomasi Pengingat & Masa Berlaku Sesi** (ambang pengingat antrian dan durasi sesi).

---

## 6. Kebijakan Keamanan & Pemeliharaan (Admin IT)

- **Proteksi Brute-Force Login:** Salah password **5 kali** berturut-turut otomatis memblokir akun. Pembukaan blokir dilakukan oleh Admin IT di menu Superadmin → Pengguna.
- **Batas Ubah Password Mandiri:** Maksimal **3 kali** per akun melalui Admin Cabang → Pengaturan. Reset kuota dilakukan oleh Admin IT.
- **Backup & Pemulihan Database:** Jalankan `scripts/backup-db.ps1` secara berkala (lihat detail prosedur restore di [BACKUP_RECOVERY.md](file:///C:/antrian/docs/BACKUP_RECOVERY.md)).
