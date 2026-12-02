# Panduan Backup & Pemulihan Sistem Antrian REI

## 1. Backup Otomatis Database & Konfigurasi
Skrip [backup-db.ps1](file:///C:/antrian/scripts/backup-db.ps1) melakukan:
- `pg_dump` penuh terhadap database PostgreSQL (`antrian`) ke file terkompresi `.sql.gz`.
- Backup konfigurasi `.env` ke folder `C:\antrian\backups`.
- Retensi otomatis 14 hari.

Menjalankan backup manual:
```powershell
powershell -ExecutionPolicy Bypass -File C:\antrian\scripts\backup-db.ps1
```

Menjadwalkan backup harian (Windows Task Scheduler, pukul 01:00 WIB):
```powershell
schtasks /Create /TN "AntrianREI-DailyBackup" /TR "powershell -ExecutionPolicy Bypass -File C:\antrian\scripts\backup-db.ps1" /SC DAILY /ST 01:00 /F
```

## 2. Prosedur Restore Database
1. Hentikan service `backend` dan `worker` sementara agar tidak ada penulisan baru:
   ```powershell
   docker compose stop backend worker
   ```
2. Dekompresi file backup `.sql.gz` dan restore ke PostgreSQL:
   ```powershell
   $sql = "C:\antrian\backups\restore.sql"
   # Dekompresi lalu jalankan:
   Get-Content $sql -Raw | docker compose exec -T postgres psql -U antrian -d antrian
   ```
3. Jalankan migrasi Alembic dan nyalakan kembali service:
   ```powershell
   docker compose start backend worker
   docker compose exec -T backend alembic upgrade head
   ```

## 3. Verifikasi Kesehatan Pasca-Restore
- `GET /api/health` harus mengembalikan `200 OK` dengan `database: "ok"` dan `redis: "ok"`.
- Uji login Admin Cabang dan Superadmin serta cek data antrian hari berjalan.
