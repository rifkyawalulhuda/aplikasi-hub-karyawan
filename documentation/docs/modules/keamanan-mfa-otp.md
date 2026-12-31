---
id: keamanan-mfa-otp
title: Keamanan Akun — MFA & OTP
sidebar_label: Keamanan Akun (MFA/OTP)
---

# Keamanan Akun — MFA & OTP

Dokumen ini menjelaskan perubahan kode keamanan akun admin: verifikasi dua langkah (TOTP),
kode cadangan, **email OTP** sebagai jalur pemulihan, penguncian percobaan, masa tenggang
pendaftaran, sesi permanen per perangkat tepercaya, dan audit log.

Cakupan kode:

| Area | Berkas utama |
|---|---|
| Core MFA (TOTP, backup code, email OTP, lockout, grace) | `app-karyawan/server/lib/mfa.js` |
| Kriptografi (AES-GCM, HKDF, HMAC, token) | `app-karyawan/server/lib/mfaCrypto.js` |
| Guard step-up untuk aksi sensitif | `app-karyawan/server/lib/mfaGuards.js` |
| Route login MFA & wizard | `app-karyawan/server/routes/authMfa.js` |
| Halaman Keamanan Akun | `app-karyawan/server/routes/accountSecurity.js` |
| Sesi tepercaya per perangkat | `app-karyawan/server/lib/adminDevices.js`, `server/routes/authSession.js` |
| Template email OTP & notifikasi | `app-karyawan/server/lib/mfaEmail.js` |
| Pembersihan data kedaluwarsa | `app-karyawan/server/jobs/mfaCleanupJob.js` |
| Frontend | `src/pages/login/components/*`, `src/components/auth/mfaSetupSteps.jsx`, `src/pages/accountSecurity/index.jsx`, `src/services/mfaApi.js` |

## 1. Ringkasan perubahan

| Sebelum | Sesudah |
|---|---|
| Login admin = NIK + password, langsung menerima `accessToken`. | Login admin = NIK + password → **challenge** (TOTP/backup code/email OTP) → baru `accessToken`. |
| Tidak ada kredensial kedua. | TOTP (RFC 6238) wajib untuk role `admin` dan `super_admin`. |
| Tidak ada jalur pemulihan bila authenticator hilang. | Email OTP sekali pakai → wizard pendaftaran ulang authenticator. |
| Tidak ada pembatasan percobaan. | 5 kegagalan / 15 menit → kunci 15 menit, plus rate limit HTTP berlapis. |
| Token admin tidak terikat perangkat. | Token memuat `deviceId`; refresh sesi wajib cookie perangkat `HttpOnly`. |
| Endpoint admin hanya memeriksa tanda tangan token. | `requireAdminAuth` mewajibkan `scope: 'admin-access'` + perangkat tepercaya + `tokenVersion` cocok. |

Perubahan ini **memutus kompatibilitas** sesi lama: migrasi `20261228090000_add_admin_mfa_security`
menaikkan `tokenVersion` semua `admin`/`super_admin`, sehingga semua sesi admin yang ada
sebelum deploy menjadi 401 dan setiap admin wajib login ulang (saat itu masih memakai
masa tenggang 7 hari untuk mendaftarkan MFA).

:::warning Dampak operasional
Deploy tanpa `MFA_ENCRYPTION_KEY` valid akan menghentikan server saat start
(`assertMfaEncryptionKey()` di `server/index.js`). Kunci tersebut wajib ada di production
karena terdaftar pada `PRODUCTION_REQUIRED_ENV` di `server/lib/httpConfig.js`.
:::

## 2. Alur login

```
POST /api/auth/login { nik, password }
        │
        ├─ role bukan admin/super_admin ──────────────► 403 (wajib Portal Karyawan)
        ├─ akun terkunci (mfaLockedUntil > now) ──────► 429 + retryAfterSeconds
        │
        ├─ mfaEnabled = true
        │     ├─ mfaRecoveryRequired + email terverifikasi ─► setupToken (mode recovery, canSkip=false)
        │     └─ selain itu ────────────────────────────────► challengeToken (TTL 5 menit)
        │
        └─ mfaEnabled = false
              ├─ mfaRecoveryRequired ───────────────────────► setupToken (mode initial, canSkip=false)
              └─ selain itu ────────────────────────────────► setupToken (mode initial, canSkip = tenggang aktif)

POST /api/auth/mfa/verify { challengeToken, method: totp|backup_code, code }
        ├─ sukses ─► cookie hub_admin_device + accessToken 12 jam (scope admin-access)
        ├─ gagal  ─► counter percobaan + audit VERIFY_FAIL; ke-5 → LOCKOUT 15 menit
        └─ 429    ─► Retry-After + retryAfterSeconds

POST /api/auth/mfa/email-otp/request { challengeToken | setupToken }
        └─ kirim kode 6 digit ke email pemulihan (respons selalu generik)

POST /api/auth/mfa/email-otp/verify { challengeToken | setupToken, code }
        └─ sukses ─► setupToken baru (mode recovery, TTL 15 menit)

POST /api/auth/mfa/setup/start  { setupToken }  ─► otpauthUri + qrDataUrl + manualKey (no-store)
POST /api/auth/mfa/setup/confirm{ setupToken, code } ─► 10 backup code + sesi tepercaya
POST /api/auth/mfa/skip         { setupToken }  ─► sesi tepercaya + mfaGraceEndsAt
```

Token `challengeToken`/`setupToken` **bukan** akses token: `scope`-nya `mfa-challenge` /
`mfa-setup`, ditandatangani dengan kunci turunan berbeda, dan `requireAdminAuth` menolaknya
secara eksplisit. Dengan demikian token sementara tidak dapat dipakai memanggil API admin lain.

## 3. Kebijakan & konstanta

Semua nilai berikut adalah sumber kebenaran di `server/lib/mfa.js` (diekspor untuk test).

| Parameter | Nilai | Konstanta |
|---|---|---|
| Umur challenge verifikasi | 5 menit | `CHALLENGE_TTL_SECONDS` |
| Umur setup (QR + konfirmasi) | 15 menit | `SETUP_TTL_SECONDS` |
| Umur email OTP | 10 menit | `EMAIL_OTP_TTL_MS` |
| Cooldown kirim email OTP | 60 detik | `EMAIL_OTP_COOLDOWN_MS` |
| Batas kirim email OTP | 3 / 15 menit | `EMAIL_OTP_WINDOW_MAX`, `EMAIL_OTP_WINDOW_MS` |
| Batas kirim email OTP harian | 10 / 24 jam | `EMAIL_OTP_DAILY_MAX`, `EMAIL_OTP_DAILY_MS` |
| Jendela kegagalan kode | 15 menit | `FAILED_WINDOW_MS` |
| Ambang kunci akun | 5 kegagalan | `FAILED_MAX_ATTEMPTS` |
| Durasi kunci | 15 menit | `LOCKOUT_MS` |
| Toleransi TOTP | ±1 langkah (±30 detik) | `TOTP_TOLERANCE_STEPS` |
| Jumlah kode cadangan | 10 | `BACKUP_CODE_COUNT` |
| Masa tenggang pendaftaran | 7 hari | `GRACE_PERIOD_DAYS` |
| Umur access token admin | 12 jam | `TOKEN_TTL_SECONDS` (`adminSession.js`) |
| Umur cookie perangkat | 400 hari, diperpanjang tiap refresh | `ADMIN_DEVICE_MAX_AGE_MS` |
| Retensi challenge/OTP terpakai | 24 jam (job harian 02:15) | `mfaCleanupJob.js` |
| Retensi audit log | `MFA_AUDIT_RETENTION_DAYS`, default 365 | `resolveAuditRetentionDays()` |

`mfa.test.js` memverifikasi konstanta ini secara tidak langsung: replay TOTP ditolak, kode
cadangan hanya sekali, OTP kedaluwarsa ditolak, kunci aktif setelah 5 kegagalan, dan
`tokenVersion` naik setelah konfirmasi setup.

## 4. Model data

Kolom baru pada `master_admins` (migration `20261228090000_add_admin_mfa_security`):

| Kolom | Tipe | Fungsi |
|---|---|---|
| `mfaEnabled` | `BOOLEAN` default false | MFA aktif |
| `mfaSecretEncrypted` | `TEXT` | Seed TOTP aktif, terenkripsi AES-256-GCM |
| `mfaPendingSecretEncrypted` | `TEXT` | Seed calon, terenkripsi, belum aktif |
| `mfaPendingSecretExpiresAt` | `TIMESTAMP` | Batas konfirmasi wizard |
| `mfaEnrolledAt` | `TIMESTAMP` | Waktu pendaftaran terakhir |
| `mfaGraceStartedAt` | `TIMESTAMP` | Mulai masa tenggang 7 hari |
| `mfaLastUsedTimeStep` | `INTEGER` | Anti-replay TOTP (langkah 30 detik terakhir) |
| `mfaFailedAttempts`, `mfaFailedWindowStartedAt` | `INTEGER`, `TIMESTAMP` | Counter kegagalan |
| `mfaLockedUntil` | `TIMESTAMP` | Akhir penguncian |
| `mfaRecoveryRequired` | `BOOLEAN` | Wajib daftar ulang (hasil reset Super Admin / promosi) |
| `mfaRecoveryEmailVerifiedAt` | `TIMESTAMP` | Email OTP sudah lolos; login tidak lagi meminta TOTP lama |
| `mfaEmailOtpLastSentAt` | `TIMESTAMP` | Cooldown 60 detik |
| `mfaEmailOtpWindowStartedAt`, `mfaEmailOtpWindowCount` | `TIMESTAMP`, `INTEGER` | Kuota 3/15 menit |
| `mfaEmailOtpDailyWindowStartedAt`, `mfaEmailOtpDailyCount` | `TIMESTAMP`, `INTEGER` | Kuota 10/24 jam |

Tabel pendukung:

| Tabel | Isi | Catatan |
|---|---|---|
| `admin_mfa_challenges` | Satu baris per challenge/wizard | `id` = `jti` token; `type` enum `challenge`, `setup_initial`, `setup_recovery`; `consumedAt` menjamin sekali pakai |
| `admin_mfa_backup_codes` | 10 baris per admin | `lookupHash` (HMAC) untuk pencarian, `codeHash` `salt:scrypt(N=16384,r=8,p=1)` |
| `admin_mfa_email_otps` | OTP email aktif/terpakai | `codeHash` menyimpan `<otpId>:<HMAC>` (`VARCHAR(128)`) |
| `admin_mfa_audit_logs` | Audit keamanan | `actorAdminId`, `targetAdminId`, `action`, `ipAddress`, `userAgent` |
| `admin_trusted_devices` | Perangkat tepercaya | `tokenHash` unik (HMAC), `tokenVersion`, `revokedAt` |

Perubahan skema lain yang terkait:

- `20261229120000_add_admin_trusted_devices` — tabel perangkat admin.
- `20261229150000_add_employee_trusted_devices` — perangkat PWA karyawan (tanpa OTP).
- `20261229160000_split_super_admin_identity` — `super_admin` tidak lagi memakai baris
  `Employee`; identitas (`fullName`, `employeeNo`, `email`) disimpan di `master_admins`.
  Ini membuat email pemulihan OTP super admin tetap ada walau data karyawan dihapus.
- `20261229191000_widen_mfa_email_otp_code_hash` — lihat §12.

## 5. Referensi endpoint

### 5.1 Login MFA (publik, rate limit ketat)

Prefix `/api/auth/mfa`, tanpa `Authorization`.

| Method | Path | Body | Sukses |
|---|---|---|---|
| `POST` | `/verify` | `challengeToken`, `method` (`totp`/`backup_code`), `code` | Sesi login: `accessToken`, `expiresAt`, `tokenType`, `user`, `message` + cookie perangkat |
| `POST` | `/email-otp/request` | `challengeToken` **atau** `setupToken` | `{ message }` generik (selalu sama; tidak membocorkan apakah email ada) |
| `POST` | `/email-otp/verify` | token + `code` (6 digit) | `setupToken`, `expiresAt`, `mode: 'recovery'`, `canSkip: false`, `emailReady`, `emailMasked` |
| `POST` | `/setup/start` | `setupToken` | `otpauthUri`, `qrDataUrl`, `manualKey` (`Cache-Control: no-store, private`) |
| `POST` | `/setup/confirm` | `setupToken`, `code` | Sesi login + `backupCodes` (10 kode teks) |
| `POST` | `/skip` | `setupToken` | Sesi login + `mfaGraceEndsAt`; hanya bila masa tenggang aktif |

Perilaku penting:

- `setup/start` boleh dipanggil berulang sebelum `confirm`; setiap panggilan membuat seed
  pending baru (QR terakhir yang berlaku).
- Respons apa pun yang memuat QR atau kode selalu `no-store`.
- `/email-otp/request` mengembalikan **503** bila pengiriman email gagal
  (`retryAfterSeconds: 60`), dengan pesan agar memakai kode cadangan.

### 5.2 Keamanan Akun (login + role admin/super_admin)

Prefix `/api/account` — `requireAdminAuth`, lalu `accountMfaRateLimiter`, lalu guard role.

| Method | Path | Fungsi |
|---|---|---|
| `GET` | `/mfa` | Status: `mfaEnabled`, `mfaEnrolledAt`, `emailMasked`, `backupCodesRemaining`, `graceEndsAt`, `mfaRecoveryRequired`, `lockState` |
| `POST` | `/mfa/setup/start` | Aktifkan pertama kali (step-up **password** selama tenggang) atau daftar ulang (step-up **TOTP/backup code**) |
| `POST` | `/mfa/setup/confirm` | Verifikasi seed pending, terbitkan 10 kode cadangan, naikkan `tokenVersion`, kirim notifikasi |
| `POST` | `/mfa/backup-codes/regenerate` | Buat ulang 10 kode cadangan; wajib `method` + `verificationCode`; audit `BACKUP_REGEN` |

Alasan password hanya diterima sebelum MFA aktif: `setup/start` menolak dengan
`403 MFA_REQUIRED` ketika `mfaRecoveryRequired` aktif atau masa tenggang habis, sehingga
pendaftaran ulang tidak bisa dilewati dengan password saja.

### 5.3 Reset MFA oleh Super Admin

`POST /api/master/admins/:id/reset-mfa` — `requireSuperAdmin` + step-up MFA aktor
(`mfaMethod` + `mfaVerificationCode`).

Efek dalam satu transaksi: hapus backup code, email OTP, dan challenge target; kosongkan
seluruh kolom MFA; set `mfaRecoveryRequired = true`; `tokenVersion + 1`; audit
`RESET_BY_SUPERADMIN`; notifikasi email ke target. Reset akun sendiri ditolak (400).

### 5.4 Pemulihan sesi tanpa OTP

| Method | Path | Fungsi |
|---|---|---|
| `POST` | `/api/auth/session` | Tukar cookie perangkat menjadi `accessToken` baru. Tanpa cookie valid → 401. Bearer token saja **tidak** cukup. |
| `POST` | `/api/auth/logout` | Cabut perangkat saat ini (204). Perangkat lain tetap login. |

### 5.5 Kode error

| Kode | HTTP | Arti |
|---|---|---|
| `MFA_TOKEN_INVALID` | 401 | Token challenge/setup tidak valid, sudah dipakai, atau `tokenVersion` berubah |
| `MFA_TOKEN_EXPIRED` | 401 | Token/sesi MFA kedaluwarsa |
| `MFA_CHALLENGE_TYPE_INVALID` | 401 | Token dipakai pada alur yang salah (mis. challenge pada setup) |
| `MFA_CODE_INVALID` | 401 | TOTP/backup code salah |
| `MFA_CODE_FORMAT`, `MFA_METHOD_INVALID` | 400 | Format kode/metode tidak sesuai (TOTP 6 digit, cadangan 12 karakter A–Z2–7) |
| `MFA_LOCKED` / 429 | 429 | Terkunci; sertakan header `Retry-After` + `retryAfterSeconds` |
| `MFA_NOT_ENABLED` | 409 | Challenge diminta untuk akun yang MFA-nya sudah direset |
| `MFA_PENDING_EXPIRED` | 400 | `setup/confirm` setelah seed pending kedaluwarsa/dihapus |
| `MFA_GRACE_EXPIRED` | 403 | Masa tenggang habis; wajib daftar ulang lewat login |
| `MFA_REQUIRED` | 403 | Aksi sensitif/step-up diminta saat aktor belum mengaktifkan MFA |
| `MFA_VERIFICATION_REQUIRED` | 400 | Aksi sensitif tanpa `mfaMethod`/`mfaVerificationCode` |

## 6. Token MFA

Format: JWT-like `header.payload.signature`, `alg: HS256`, `typ: JWT`, ditandatangani
HMAC-SHA256 dengan kunci turunan (`crypto.hkdfSync('sha256', ADMIN_AUTH_SECRET, 'hub-karyawan-admin-mfa-v1', 'mfa:<purpose>', 32)`).

| Purpose | Payload | Umur |
|---|---|---|
| `mfa-challenge-token` | `type/scope: mfa-challenge`, `sub`, `tokenVersion`, `jti` (id challenge), `iat`, `exp` | 5 menit |
| `mfa-setup-token` | `type/scope: mfa-setup`, `mode: initial / recovery`, `canSkip`, `sub`, `tokenVersion`, `jti`, `iat`, `exp` | 15 menit |

Validasi ganda: (1) tanda tangan + `exp`, (2) baris `admin_mfa_challenges` masih ada,
belum `consumedAt`, belum lewat `expiresAt`, `type` sesuai, dan `tokenVersion` token sama
dengan admin saat ini. Konsumsi challenge memakai `updateMany` bersyarat
(`consumedAt: null`) sehingga **dua request paralel tidak bisa sama-sama sukses**.

`canSkip` dibawa di token, bukan dipercaya dari body — `POST /skip` hanya berhasil bila
token menyatakan `canSkip: true` **dan** masa tenggang masih aktif.

## 7. Kriptografi & manajemen kunci

| Tujuan | Algoritma | Kunci |
|---|---|---|
| Seed TOTP | AES-256-GCM, format `v1:iv:tag:ciphertext` (base64) | `MFA_ENCRYPTION_KEY` |
| AAD seed | `mfa-secret:<adminId>` (aktif) / `mfa-pending-secret:<adminId>` (pending) | — |
| Token MFA | HMAC-SHA256 via HKDF | `ADMIN_AUTH_SECRET` (IKM) + salt tetap |
| `lookupHash` backup code | HMAC-SHA256 via HKDF, `mfa:backup-lookup` | `MFA_ENCRYPTION_KEY` (IKM) |
| `codeHash` backup code | `scrypt(N=16384,r=8,p=1)`, `salt:hash`, 64 byte | salt acak per kode |
| `codeHash` email OTP | `HMAC-SHA256('mfa:email-otp', adminId:otpId:code)` disimpan sebagai `otpId:hash` | `MFA_ENCRYPTION_KEY` (IKM) |
| Token perangkat | HMAC-SHA256 `admin-device:<token>` | `ADMIN_AUTH_SECRET` |

AAD mengikat ciphertext ke admin dan slot (aktif/pending): ciphertext seed aktif tidak bisa
dipindah menjadi seed pending, atau dipakai pada admin lain.

:::caution Rotasi kunci
Rotasi `MFA_ENCRYPTION_KEY` memutus **semua** seed TOTP dan semua hash email OTP/backup code
lama. Tidak ada migrasi otomatis — setiap admin harus reset MFA. Rotasi `ADMIN_AUTH_SECRET`
hanya membatalkan token MFA sementara dan semua perangkat tepercaya.
:::

Format kunci: 32 byte sebagai base64 (44 karakter, padding opsional; base64url diterima)
atau hex 64 karakter. `parseMfaEncryptionKey()` menolak nilai kosong/panjang salah dengan
kode `MFA_ENCRYPTION_KEY_MISSING` / `MFA_ENCRYPTION_KEY_INVALID`.

## 8. Email OTP (jalur pemulihan)

Aturan yang ditegakkan di `requestEmailOtp` dan `verifyEmailOtp`:

1. **Satu OTP aktif per admin.** Permintaan baru menandai semua OTP lama `consumedAt`, lalu
   membuat satu baris baru (`id` = UUID, kode 6 digit dari `crypto.randomInt`).
   Verifikasi selalu mengambil OTP terbaru.
2. **Sekali pakai.** Konsumsi memakai `updateMany` bersyarat `consumedAt: null`.
3. **Hash, bukan plaintext.** `codeHash` = `otpId:HMAC(adminId:otpId:code)`; OTP asli tidak
   pernah disimpan atau dicatat ke log.
4. **Terkunci berarti tertutup.** Bila akun sedang terkunci, permintaan kode ditolak 429
   walau email pemulihan belum diisi.
5. **Anti-enumerasi.** Endpoint request selalu membalas pesan generik, termasuk ketika email
   admin kosong.
6. **Satu langkah menuju re-enroll.** Sukses verifikasi email menandai
   `mfaRecoveryRequired = true` + `mfaRecoveryEmailVerifiedAt = now`, mengosongkan counter
   gagal, dan menerbitkan `setupToken` mode `recovery`. Login berikutnya melewati TOTP lama
   dan langsung masuk wizard QR.
7. **Kredensial lama dimusnahkan saat recovery selesai.** `confirmMfaSetup` dengan
   `setup_recovery` mengganti seed, membuat ulang 10 kode cadangan, menghapus sisa email OTP,
   menaikkan `tokenVersion`, dan mencatat audit `RECOVERY_COMPLETE`.

Pengiriman memakai pipeline email yang sudah ada (`server/lib/emailService.js`, Brevo API
lalu fallback SMTP). Email OTP/notifikasi **tidak** masuk antrean `EmailOutbox` cuti.
Kegagalan kirim hanya dicatat (`[MFA] Gagal mengirim email OTP: ...`) — OTP tidak bocor ke
log, dan backup code tetap menjadi jalur utama.

## 9. Lockout & rate limit berlapis

| Lapis | Kunci | Batas |
|---|---|---|
| Express `mfaIpRateLimiter` | IP | 100 / 15 menit |
| Express `mfaAdminRateLimiter` | `sub` token MFA terverifikasi (fallback IP) | 20 / 15 menit |
| Express `accountMfaRateLimiter` | adminId | 20 / 15 menit |
| Express `sessionRateLimiter` | IP | 300 / 15 menit |
| Domain: kegagalan kode | admin | 5 / 15 menit → kunci 15 menit |
| Domain: kirim email OTP | admin | 60 detik, 3 / 15 menit, 10 / 24 jam |

Rate limit domain berjalan di dalam transaksi yang mengunci baris admin
(`SELECT ... FOR UPDATE`), sehingga dua request paralel tidak bisa sama-sama lolos
penghitungan. Kegagalan TOTP, backup code, email OTP, dan password step-up memakai counter
yang sama (`buildFailureUpdate`) — verifikasi sukses mereset semuanya (`successResetData`).

Respons terkunci selalu menyertakan `Retry-After` dan `retryAfterSeconds`; frontend
menampilkannya sebagai hitung mundur (`useCountdownUntil`).

## 10. Masa tenggang & pendaftaran ulang paksa

- Login pertama admin tanpa MFA memanggil `ensureGraceStarted` (idempoten, terkunci baris)
  lalu menerbitkan `setupToken` mode `initial` dengan `canSkip` = tenggang masih aktif.
- `POST /skip` menandai challenge `setup_initial` sebagai terpakai, mencatat `SKIP_GRACE`,
  dan memberi sesi login. Hitungan 7 hari tetap berjalan dari awal.
- Setelah tenggang habis: `POST /skip` → 403 `MFA_GRACE_EXPIRED`; `GET /api/dashboard`
  juga menolak dengan 403 sebelum data dikirim; `POST /api/account/mfa/setup/start` menolak
  sehingga admin harus lewat alur login.
- `mfaRecoveryRequired = true` (hasil reset Super Admin / promosi super_admin) selalu
  `canSkip: false`, dan login memaksa `setup_recovery` (bila email terverifikasi) atau
  wizard pendaftaran — TOTP lama tidak diminta.

## 11. Perangkat tepercaya (tanpa OTP berulang)

Tujuan: admin tidak mengetik OTP setiap kali membuka aplikasi, tanpa melemahkan keamanan
(kunci tidak berpindah ke `localStorage`).

- Setelah verifikasi MFA/aktivasi berhasil, `createAdminDeviceSession` membuat token acak
  48 byte, menyimpan **hash** HMAC di `admin_trusted_devices`, dan mengirim cookie
  `hub_admin_device` (`HttpOnly`, `SameSite=Lax`, `Secure` di production, `path=/api`,
  `maxAge` 400 hari).
- Token akses memuat `deviceId`; `requireAdminAuth` memanggil `assertAdminDeviceAccess`
  dan menolak (401) bila cookie tidak ada/tidak cocok/sudah dicabut.
- Saat aplikasi dibuka atau token 12 jam habis, frontend memanggil `POST /api/auth/session`;
  cookie diperpanjang dan `lastSeenAt` diperbarui.
- Login ulang di browser yang sama mencabut perangkat lama lebih dulu (satu browser = satu
  perangkat).
- `tokenVersion` naik (reset MFA, re-enroll, ganti password/email/site/tautan karyawan) →
  semua perangkat tepercaya otomatis tidak berlaku.
- `POST /api/auth/logout` mencabut perangkat saat ini saja.
- Portal karyawan (PWA) memakai pola identik tanpa OTP: cookie `hub_employee_device`,
  tabel `employee_trusted_devices`, endpoint `POST /api/employee-auth/session`.

## 12. Perbaikan bug: panjang `codeHash` email OTP

Commit `d311633` ("Fix Bug") memperbaiki kegagalan insert OTP email.

```
- codeHash   String @db.VarChar(64)
+ codeHash   String @db.VarChar(128)
```

Penyebab: `emailOtpHash()` menyimpan `"<otpId>:<hmac>"` = 36 + 1 + 64 = **101 karakter**,
sedangkan migrasi awal membuat kolom `VARCHAR(64)`. Di PostgreSQL insert akan gagal
(`value too long`), sehingga `POST /api/auth/mfa/email-otp/request` tidak pernah bisa
mengirim OTP. Migrasi `20261229191000_widen_mfa_email_otp_code_hash` memperlebar kolom
menjadi `VARCHAR(128)`, dan `mfa.test.js` menambahkan asersi
`codeHash.length <= 128` agar regresi tertangkap di unit test (tanpa database).

## 13. Proteksi perubahan email & identitas admin

Email adalah kanal pemulihan OTP, sehingga perubahannya diperketat:

| Jalur | Aturan |
|---|---|
| `PUT /api/master/employees/:id` (Master Karyawan) | Email karyawan yang tertaut ke akun `admin`/`super_admin` hanya boleh diubah Super Admin, **dan** wajib step-up MFA aktor. `tokenVersion` admin target naik, audit `EMAIL_CHANGE`, notifikasi ke email lama. |
| `PATCH /api/employee-me/profile` (Portal Karyawan) | Perubahan email untuk karyawan yang punya akun admin ditolak 403; UI menonaktifkan field email (`emailManagedBySuperAdmin`). Field email yang tidak dikirim dianggap tanpa perubahan. |
| `PUT /api/master/admins/:id` | Perubahan identitas `super_admin` (`fullName`, `employeeNo`, `email`) atau tautan karyawan akun MFA wajib step-up MFA; audit `ADMIN_LINK_CHANGE`; notifikasi ke email lama; `tokenVersion` naik. |

`requireActorMfa` (di `mfaGuards.js`) menolak aktor yang belum mengaktifkan MFA
(`403 MFA_REQUIRED`) — Super Admin yang baru dipromosikan harus menyelesaikan pendaftaran
sebelum bisa melakukan aksi reset/step-up.

## 14. Notifikasi email keamanan

Template di `server/lib/mfaEmail.js` (`sendMfaSecurityNotification`), subjek dan isi per event:

| Event | Kapan |
|---|---|
| `ENROLL` | MFA pertama kali diaktifkan |
| `REENROLL` | Authenticator didaftarkan ulang (recovery / halaman Keamanan Akun) |
| `RESET_BY_SUPERADMIN` | Super Admin mereset MFA target |
| `EMAIL_CHANGE` | Email akun admin diubah |
| `ADMIN_LINK_CHANGE` | Tautan karyawan / identitas admin diubah |
| `ROLE_CHANGE` | Role akun admin berubah |

Semua kegagalan kirim hanya log server (tidak memblokir aksi), karena backup code dan reset
oleh Super Admin tetap menjadi jalur terakhir.

## 15. Audit log

`admin_mfa_audit_logs` (retensi default 365 hari) mencatat `actorAdminId`, `targetAdminId`,
`action`, `ipAddress`, `userAgent`:

| Action | Arti |
|---|---|
| `ENROLL` / `RECOVERY_COMPLETE` | Aktivasi MFA / pendaftaran ulang selesai |
| `SKIP_GRACE` | Pendaftaran dilewati selama tenggang |
| `VERIFY_SUCCESS` / `VERIFY_FAIL` | Verifikasi TOTP/backup code di login atau setup |
| `EMAIL_OTP_REQ` / `EMAIL_OTP_VERIFY_SUCCESS` / `EMAIL_OTP_VERIFY_FAIL` | Alur email OTP |
| `REAUTH_FAIL` | Step-up MFA/password gagal pada aksi sensitif |
| `LOCKOUT` | Akun terkunci setelah 5 kegagalan |
| `BACKUP_REGEN` | Kode cadangan dibuat ulang |
| `RESET_BY_SUPERADMIN` | Reset MFA oleh Super Admin |
| `EMAIL_CHANGE` / `ADMIN_LINK_CHANGE` | Perubahan email/identitas admin |
| `DEVICE_TRUSTED` | Perangkat baru menjadi tepercaya |

Pembersihan berjalan lewat `initMfaCleanupJob()` (cron `15 2 * * *`, hanya `INSTANCE_ID`
kosong/`0`): challenge dan OTP yang kedaluwarsa/terpakai lebih dari 24 jam dihapus, audit
log lebih lama dari retensi dihapus.

## 16. Frontend

| Berkas | Peran |
|---|---|
| `src/pages/login/index.jsx` | Orkestrasi `step`: password → `mfa` (`MfaChallengeForm`) → `setup` (`MfaSetupWizard`) |
| `src/pages/login/components/mfaChallengeForm.jsx` | Pilih TOTP / kode cadangan / email OTP, hitung mundur lockout |
| `src/pages/login/components/mfaEmailRecoveryForm.jsx` | Minta + verifikasi kode email, cooldown 60 detik, fallback pesan `emailReady` |
| `src/pages/login/components/mfaSetupWizard.jsx` | Stage `loading` / `setup` / `recovery-email` / `email-required` / `error`, tombol lewati |
| `src/components/auth/mfaSetupSteps.jsx` | Step `qr` → `backup`: QR + kunci manual, 10 kode cadangan, wajib centang "sudah disimpan" sebelum selesai |
| `src/components/auth/mfaCodeFields.jsx` | Input kode bersama (TOTP 6 digit / kode cadangan) |
| `src/pages/accountSecurity/index.jsx` | Halaman Keamanan Akun: status, aktif/daftar ulang, buat ulang kode cadangan dengan step-up |
| `src/pages/masterData/admins/*` | Kolom `MFA` (aktif/grace/wajib daftar ulang), dialog `Reset MFA` (step-up), field MFA pada form edit |
| `src/services/mfaApi.js` | Semua panggilan endpoint di atas |
| `src/utils/mfa.js`, `src/hooks/useCountdownUntil.js` | Format hitung mundur, tanggal tenggang, unduh kode |

Catatan perilaku: respons email OTP yang membawa `setupToken` dialihkan ke wizard (bukan
sesi login); error `MFA_TOKEN_INVALID`/`MFA_TOKEN_EXPIRED` mengembalikan pengguna ke form
login dengan pesan yang jelas.

## 17. Deployment & konfigurasi

```env
# Wajib. 32 byte: base64 44 karakter (openssl rand -base64 32) atau hex 64 karakter.
MFA_ENCRYPTION_KEY=""

# Opsional. Retensi audit log MFA (hari). Default 365.
MFA_AUDIT_RETENTION_DAYS="365"
```

```bash
cd app-karyawan
npx prisma migrate deploy   # 5 migrasi: add_admin_mfa_security, add_admin_trusted_devices,
                            # add_employee_trusted_devices, split_super_admin_identity,
                            # widen_mfa_email_otp_code_hash
npx prisma generate
npm run build
npm run start:prod
```

Urutan migrasi wajib berurutan seperti di atas; `split_super_admin_identity` bergantung pada
`employeeId` yang masih nullable dan tabel audit/perangkat sudah ada.

Setelah deploy, verifikasi minimal (staging):

1. Login admin tanpa MFA → wizard muncul, tombol "Lewati dulu" ada selama tenggang.
2. Scan QR → konfirmasi TOTP → 10 kode cadangan → login ulang dengan TOTP dan satu kode
   cadangan (kode yang sudah dipakai ditolak).
3. Email OTP: minta kode → verifikasi → wizard recovery → TOTP lama mati.
4. 5 kode salah → 429 + `retryAfterSeconds`; **kode benar pun ditolak selama terkunci**.
5. `super_admin` reset MFA admin lain → target 401, wajib daftar ulang, audit
   `RESET_BY_SUPERADMIN` tercatat.
6. Buka ulang browser tab lain tanpa cookie perangkat → wajib password + OTP; refresh
   melalui `POST /api/auth/session` tidak meminta OTP.

## 18. Verifikasi otomatis

```bash
cd app-karyawan
npx vitest run server/lib/mfa.test.js server/lib/mfaCrypto.test.js \
  server/lib/mfaGuards.test.js server/middleware/requireAdminAuth.test.js \
  server/lib/formatRetryAfter.test.js server/lib/ipKey.test.js
npx vitest run src/components/auth/__tests__ src/pages/login/components/__tests__
```

| Berkas test | Cakupan |
|---|---|
| `server/lib/mfa.test.js` | Grace 7 hari, 10 backup code scrypt tanpa plaintext, seed pending terenkripsi + otpauth URI, tolak setup tanpa email, replay TOTP, kunci setelah 5 kegagalan, OTP email kedaluwarsa & sekali pakai, konfirmasi setup menaikkan `tokenVersion` |
| `server/lib/mfaCrypto.test.js` | Parsing kunci base64/hex, tolak kunci salah, roundtrip enkripsi + AAD salah, verifikasi token & kedaluwarsa |
| `server/lib/mfaGuards.test.js` | Wajib method+code, validasi format, tolak aktor tanpa MFA, pemetaan 429 + `Retry-After` |
| `server/middleware/requireAdminAuth.test.js` | Tolak `scope` bukan `admin-access`, perangkat tidak cocok, `tokenVersion` berubah |
| `src/components/auth/__tests__`, `src/pages/login/components/__tests__` | Alur wizard, form challenge, alur recovery email |

## 19. Troubleshooting

| Gejala | Penyebab | Tindakan |
|---|---|---|
| Server tidak mau start, log `MFA_ENCRYPTION_KEY wajib diisi` | Env kosong / panjang bukan 32 byte | Set kunci base64/hex valid; restart |
| TOTP benar selalu ditolak | Jam server meleset > 30 detik | Sinkronkan NTP (`w32tm /resync /force`), bandingkan header `Date` HTTPS |
| `403 MFA_REQUIRED` saat reset/step-up | Aktor belum mengaktifkan MFA | Selesaikan pendaftaran MFA aktor |
| Email OTP tidak pernah sampai | Brevo 401 (IP tidak di-whitelist) / SMTP belum lengkap | Tambahkan IP ke Authorised IPs Brevo atau pindahkan ke SMTP; cek log `[MFA] Gagal mengirim email OTP` |
| `503` pada `/email-otp/request` | Pengiriman email gagal | Pakai kode cadangan; reset oleh Super Admin |
| Request selalu 401 setelah ganti password/reset | `tokenVersion` naik → token & perangkat dicabut | Login ulang |
| Admin terus diminta OTP di setiap refresh | Cookie `hub_admin_device` tidak terkirim (path/domain/`Secure` pada HTTP) | Cek `SameSite`/`Secure` dan konsistensi origin frontend–backend |
| `value too long for type character varying(64)` saat insert OTP | Migrasi `widen_mfa_email_otp_code_hash` belum dijalankan | `npx prisma migrate deploy` |
| Audit log kosong | Job retensi menghapus data lama > 365 hari, atau `INSTANCE_ID` bukan `0`/kosong | Sesuaikan `MFA_AUDIT_RETENTION_DAYS`; jalankan cleanup di instance utama saja |
