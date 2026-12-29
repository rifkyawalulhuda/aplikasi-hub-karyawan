# MFA (TOTP) Web Admin — Deployment & Verification

Implementasi ini menambahkan TOTP wajib untuk role `super_admin` dan `admin` di Web Admin
(`app-karyawan`). Role `user` tidak berubah.

## 1. Environment

| Variable | Wajib | Keterangan |
|---|---|---|
| `MFA_ENCRYPTION_KEY` | Ya | Kunci enkripsi seed TOTP (AES-256-GCM) dan HMAC backup code/email OTP. 32 byte: base64 44 karakter (`openssl rand -base64 32`) atau hex 64 karakter. Simpan di secret manager dan **backup**. Kunci hilang = semua seed tidak terbaca, semua admin harus reset MFA. |
| `MFA_AUDIT_RETENTION_DAYS` | Tidak | Retensi `AdminMfaAuditLog` dalam hari. Default `365`. |

Konfigurasi pengiriman email memakai Brevo/SMTP yang sudah ada
(`BREVO_API_KEY`/`SMTP_*`). Email OTP pemulihan dan notifikasi keamanan tidak masuk
`EmailOutbox` cuti. Kegagalan pengiriman hanya dicatat ke log server; backup code tetap
menjadi jalur pemulihan utama.

## 2. Deploy

```bash
cd app-karyawan
npx prisma migrate deploy   # migrasi 20261228090000_add_admin_mfa_security
npx prisma generate
npm run build
```

Restart backend agar:

- `requireAdminAuth` memakai pemeriksaan `scope: 'admin-access'`;
- route `/api/auth/mfa/*` dan `/api/account/*` aktif;
- rate limiter MFA terpasang;
- job pembersihan `AdminMfaChallenge`/`AdminMfaEmailOtp` dan retensi audit log berjalan.

Setelah deploy, semua sesi admin lama otomatis tidak valid (migrasi menaikkan
`tokenVersion`). Login ulang akan meminta pendaftaran MFA dengan masa tenggang 7 hari,
kecuali `super_admin` hasil promosi (wajib langsung aktif).

## 3. Uji staging (wajib)

1. Login `admin` tanpa MFA: wizard tampil, tombol "Lewati dulu" tersedia selama tenggang,
   hilang setelah 7 hari.
2. Scan QR, konfirmasi TOTP, simpan 10 backup code, lalu login ulang dengan TOTP dan
   dengan satu backup code (kode yang sudah dipakai ditolak).
3. Kirim email OTP pemulihan, verifikasi kode, lalu selesaikan pendaftaran authenticator
   baru. TOTP/backup code lama harus mati.
4. 5 kode salah dalam 15 menit: kunci 15 menit, respons 429 + `retryAfterSeconds`;
   login password valid selama terkunci juga ditolak.
5. `super_admin` reset MFA admin lain: target login berikutnya wajib daftar ulang,
   sesi lama target 401, audit `RESET_BY_SUPERADMIN` tercatat.
6. Proteksi email: admin biasa gagal mengubah email akun admin lain di Master Karyawan;
   perubahan via Portal Karyawan ditolak; `super_admin` berhasil hanya dengan kode MFA
   dan email lama menerima notifikasi.
7. `setup/start` boleh dipanggil ulang sebelum `confirm`; QR/backup code selalu
   `Cache-Control: no-store, private`.

## 4. Troubleshooting email

- Brevo `401 unrecognised IP address`: tambahkan IP server/staging ke
  **Authorised IPs** di dashboard Brevo, atau pindah ke konfigurasi SMTP.
  Kegagalan kirim tidak boleh memblokir backup code; reset oleh `super_admin`
  tetap jalur terakhir.
- Periksa log server untuk `[MFA] Gagal mengirim email OTP` dan
  `[MFA] Gagal mengirim email notifikasi keamanan`.

## 5. Troubleshooting TOTP "tidak valid"

TOTP bergantung pada jam server. Toleransi yang dikonfigurasi hanya ±30 detik,
jadi jam server yang meleset lebih dari itu akan menolak kode yang benar dari
Microsoft Authenticator/Google Authenticator.

- Pastikan layanan waktu OS aktif dan tersinkron NTP. Di Windows:
  `sc.exe config w32time start= auto` lalu `w32tm /resync /force`.
- Bandingkan jam server dengan header `Date` dari HTTPS (selisih harus < 1 detik).
- Setelah jam diperbaiki, admin tidak perlu mendaftar ulang; kode baru langsung
  diterima. Percobaan gagal sebelumnya direset otomatis pada verifikasi sukses.
- Jika jam sudah benar tetapi kode tetap ditolak, periksa apakah entri
  authenticator yang dipakai adalah entri terbaru untuk akun tersebut (QR lama
  dari percobaan setup sebelumnya tidak akan cocok).

## 5. Sesi permanen per perangkat tepercaya

- Setelah login password + verifikasi MFA berhasil, server membuat cookie
  `hub_admin_device` (`HttpOnly`, `SameSite=Lax`, `Secure` di production,
  path `/api`, umur 400 hari dan diperpanjang setiap refresh). Hash token
  disimpan di tabel `admin_trusted_devices`.
- Saat aplikasi dibuka atau token akses 12 jam habis, frontend memanggil
  `POST /api/auth/session`. Cookie perangkat menukar token akses baru tanpa
  meminta OTP lagi. Bearer token saja tidak cukup untuk refresh.
- Perangkat/browser baru tidak memiliki cookie tersebut sehingga wajib login
  password + OTP. Setelah berhasil, perangkat itu menjadi tepercaya.
- Logout (`POST /api/auth/logout`) mencabut perangkat saat ini saja; perangkat
  lain tetap login. Kenaikan `tokenVersion` (reset MFA, re-enroll, perubahan
  keamanan) otomatis membatalkan semua perangkat tepercaya.
- Role `user` (tanpa MFA) juga mendapat sesi permanen per perangkat setelah
  login password berhasil.

### 5.1 Portal karyawan PWA (tanpa OTP)

- Flow yang sama berlaku untuk login portal karyawan (`/karyawan/login`), tanpa
  MFA/OTP. Setelah login NIK + password berhasil, server membuat cookie
  `hub_employee_device` (`HttpOnly`, `SameSite=Lax`, `Secure` di production,
  path `/api`, umur 400 hari) dan mencatat hash token di tabel
  `employee_trusted_devices`.
- Saat PWA dibuka kembali atau token akses 12 jam habis, frontend memanggil
  `POST /api/employee-auth/session` untuk memperbarui token secara senyap.
  Perangkat/browser baru tidak memiliki cookie tersebut sehingga wajib login
  NIK + password; tidak ada OTP.
- `POST /api/employee-auth/logout` mencabut perangkat saat ini saja. Ganti
  password menaikkan `tokenVersion`, mencabut semua perangkat lain, dan
  menerbitkan cookie perangkat baru untuk perangkat yang sedang dipakai.
- Migrasi database: `npx prisma migrate deploy` (migrasi
  `20261229150000_add_employee_trusted_devices`).

## 6. CSP (pekerjaan lanjutan)

CSP masih dimatikan di `server/index.js` (`helmet({ contentSecurityPolicy: false })`).
Saat mengaktifkan CSP ketat, inventaris minimal:

- `script-src 'self'` (build Vite memakai bundle lokal).
- `style-src 'self' 'unsafe-inline'` atau nonce untuk Emotion/MUI.
- `img-src 'self' data: blob:` karena QR authenticator dikirim sebagai data URL.
- `connect-src 'self'` (atau origin API bila frontend/backed dipisah).
- `font-src 'self' data:` bila font di-bundle.

Migrasi token admin dari `localStorage` ke cookie `HttpOnly` + `SameSite=Strict`
direncanakan pada iterasi terpisah, bersamaan dengan CSP.
