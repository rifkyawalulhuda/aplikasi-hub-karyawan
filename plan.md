# Rencana Implementasi: MFA (TOTP) untuk Login Web Admin (Revisi Keamanan)

## 1. Ringkasan
Menambahkan lapisan kedua saat login web admin (`/login`, aplikasi React `app-karyawan`) berupa **TOTP authenticator app** untuk role `super_admin` dan `admin`, dengan:
- wizard pendaftaran wajib saat login (boleh dilewati selama masa tenggang 7 hari per admin yang dihitung dari login password pertama; khusus promosi ke `super_admin` wajib langsung aktif tanpa tenggang),
- login harian meminta TOTP setiap kali (tanpa perangkat tepercaya),
- pemulihan lewat **backup codes** dan **email OTP** (email OTP hanya untuk pemulihan dan berujung wajib daftar ulang authenticator),
- proteksi ketat terhadap perubahan `Employee.email` milik akun admin/super_admin di **semua jalur tulis** (Master Karyawan, self-service portal karyawan, dan tautan karyawan di Master Admin) untuk mencegah pengambilalihan akun,
- reset MFA oleh `super_admin` untuk admin lain lewat Master Admin,
- kunci sementara 15 menit setelah 5 kode salah dalam jendela 15 menit (dicatat secara atomik; sukses me-reset hitungan),
- halaman **Keamanan Akun** (menu avatar) untuk kelola MFA dengan verifikasi ulang TOTP/backup code (atau password saat ini bila masih dalam masa tenggang),
- audit log terstruktur + notifikasi email keamanan untuk setiap perubahan status MFA dan perubahan email/tautan karyawan admin,
- semua sesi admin aktif (`super_admin`/`admin`) dibatalkan saat rilis lewat kenaikan `tokenVersion`.

Role `user` (read-only) tidak berubah dan tidak memiliki MFA.

## 2. Keputusan yang Disepakati
| Topik               | Keputusan                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Metode              | TOTP authenticator app (`otplib` + `qrcode` di server)                                                                                                                                                                         |
| Cakupan             | Wajib untuk `super_admin` dan `admin`; `user` tidak tersedia                                                                                                                                                                   |
| Aktivasi            | Wajib dengan masa tenggang 7 hari per admin sejak login password pertama; promosi ke `super_admin` (saat belum punya MFA) wajib langsung tanpa tenggang                                                                        |
| UX masa tenggang    | Wizard wajib saat login; boleh dilewati selama tenggang; setelah lewat tidak bisa dilewati                                                                                                                                     |
| Pemulihan           | Backup code (10 kode, format `XXXX-XXXX-XXXX` Base32) + email OTP (khusus pemulihan, bukan login harian)                                                                                                                       |
| Email admin         | Wajib terisi sebelum mendaftar MFA (`Employee.email`); perubahan email/tautan karyawan akun admin/super_admin hanya oleh `super_admin` dengan verifikasi MFA + notifikasi ke email lama; self-service portal karyawan diblokir |
| Hasil email OTP     | Wajib daftar ulang authenticator + set backup code baru; TOTP & backup code lama dimusnahkan                                                                                                                                   |
| Perangkat tepercaya | Tidak ada; TOTP diminta setiap login                                                                                                                                                                                           |
| Proteksi percobaan  | Terkunci 15 menit setelah 5 kode salah dalam jendela 15 menit (`mfaFailedWindowStartedAt`), dievaluasi atomik; verifikasi sukses me-reset hitungan                                                                             |
| Reset super_admin   | Bisa mereset MFA admin lain (bukan akun sendiri)                                                                                                                                                                               |
| Kelola MFA          | Menu avatar → halaman Keamanan Akun; wajib verifikasi TOTP/backup code saat ini (atau password saat ini jika `mfaEnabled = false`)                                                                                             |
| Sesi & Token        | `tokenVersion` dinaikkan saat rilis, enrollment awal, recovery, reset MFA, perubahan role, dan perubahan email/tautan admin; token sementara sekali pakai (`jti` UUID tercatat di DB)                                          |

## 3. Alur Login Target
### 3.1 Role `user`
Tidak berubah: password benar → langsung menerima access token (`type: 'admin-access'` + klaim baru `scope: 'admin-access'`).

### 3.2 Role `super_admin` / `admin`
Urutan evaluasi status MFA saat login:
1. Jika `mfaEnabled = true` → jalur **verifikasi MFA**.
2. Jika `mfaEnabled = false` dan `mfaRecoveryRequired = true` → jalur **pendaftaran wajib tanpa tenggang** (`canSkip = false`, `graceEndsAt = null`).
3. Jika `mfaEnabled = false` dan `mfaRecoveryRequired = false` → jalur **pendaftaran dengan masa tenggang**: catat `mfaGraceStartedAt = now` bila masih kosong; `graceEndsAt = mfaGraceStartedAt + 7 hari`; `canSkip = now < graceEndsAt`.

Langkah:
1. `POST /api/auth/login` (NIK + password) → verifikasi kredensial. Bila akun sedang terkunci (`mfaLockedUntil > now`) → respons 429 `{ message, retryAfterSeconds }` tanpa access token.
2. Bila sudah terdaftar MFA → buat record `AdminMfaChallenge` tipe `challenge` (id UUID = `jti`) → respons `{ mfaRequired: true, challengeToken, expiresAt }` (tanpa access token).
3. Bila belum terdaftar MFA → buat record `AdminMfaChallenge` tipe `setup_initial` → respons `{ mfaSetupRequired: true, setupToken, graceEndsAt, canSkip, emailReady }`.
4. Layar login menampilkan wizard sesuai status:
   - **Verifikasi**: input kode TOTP 6 digit atau pilih tab kode cadangan (`method: 'totp' | 'backup_code'`). Tautan "Kehilangan akses ke authenticator?" membuka alur email OTP. Selama masih terkunci, tampilkan hitung mundur `retryAfterSeconds`.
   - **Pendaftaran**: tampilkan syarat email terisi; jika belum ada email, blokir pendaftaran (`emailReady = false`) dan arahkan melengkapi email di Master Karyawan / minta `super_admin`. Bila siap: scan QR + kunci manual, masukkan kode 6 digit, lalu tampilkan 10 backup code sekali saja (wajib konfirmasi sudah disimpan). Tombol "Lewati dulu" hanya tampil bila `canSkip`.
   - **Setelah lewat tenggang**: wizard pendaftaran dipaksa (tanpa tombol lewati); `POST /api/auth/mfa/skip` menolak dengan 403.
   - Token sementara yang kedaluwarsa → frontend kembali ke langkah kredensial dengan pesan yang jelas.
5. Setelah verifikasi/pendaftaran sukses: record `AdminMfaChallenge` (`jti`) dihanguskan secara atomik (lihat 5.4) dan access token admin diterbitkan (HS256 12 jam dengan `type: 'admin-access'` dan `scope: 'admin-access'`).

### 3.3 Pemulihan email OTP
1. Dari layar verifikasi MFA → `POST /api/auth/mfa/email-otp/request` (butuh `challengeToken`) → hanguskan seluruh email OTP aktif sebelumnya milik admin tersebut, lalu kirim kode 6 digit baru ke email admin (TTL 10 menit, cooldown kirim ulang 60 detik, maks 3 kirim per 15 menit, **maks 10 kirim per 24 jam**). Ditolak bila akun sedang terkunci.
2. `POST /api/auth/mfa/email-otp/verify` → verifikasi hash secara atomik; kegagalan dihitung ke lockout yang sama; bila valid, hanguskan `challengeToken` & email OTP, lalu terbitkan `setupToken` baru mode `recovery` (tanpa opsi lewati) dengan `jti` tercatat di DB.
3. Admin wajib scan QR authenticator baru + verifikasi kode + menerima 10 backup code baru. Saat konfirmasi sukses: TOTP lama, backup code lama, dan email OTP dimusnahkan; `tokenVersion` dinaikkan; email notifikasi keamanan dikirim; access token baru diterbitkan.

### 3.4 Halaman Keamanan Akun (`/pengaturan/keamanan`, via menu avatar)
- Menampilkan status MFA (aktif/belum + tanggal daftar), email pemulihan (disamarkan sebagian), sisa kode cadangan, dan `graceEndsAt` bila relevan.
- Aksi:
  - **Aktifkan MFA (saat masa tenggang / `mfaEnabled = false`)** → wajib verifikasi **password saat ini** (kegagalan dihitung ke lockout yang sama) → QR baru → konfirmasi kode → set backup code baru; `tokenVersion` dinaikkan dan sesi saat ini diperbarui dengan token baru.
  - **Daftar ulang authenticator (`mfaEnabled = true`)** → wajib `verificationCode` + `method` (TOTP aktif atau satu backup code; bila backup code dipakai, kode dikonsumsi) → QR baru → konfirmasi kode → set backup code baru; `tokenVersion` dinaikkan dan sesi saat ini diperbarui dengan token baru.
  - **Buat ulang backup code** → wajib `verificationCode` + `method` → 10 kode baru menggantikan semua kode lama, ditampilkan sekali (bila backup code dipakai untuk verifikasi, kode dikonsumsi).
- Tidak ada opsi menonaktifkan MFA untuk role wajib. Role `user` tidak melihat menu ini.
- Semua verifikasi di halaman ini memakai aturan format ketat, lockout, dan rate limiter yang sama dengan login MFA.

### 3.5 Master Admin (`super_admin`) & Proteksi Email
- Tabel admin menampilkan status MFA (Aktif / Belum / Masa tenggang s.d. tanggal), email, dan peringatan bila email kosong.
- Tombol **Reset MFA** untuk baris admin lain (bukan diri sendiri) dengan dialog konfirmasi: menghapus rahasia TOTP, pending secret, backup code, dan email OTP; mengatur `mfaRecoveryRequired = true` dan `mfaGraceStartedAt = null`; menaikkan `tokenVersion`; mencatat audit log `RESET_BY_SUPERADMIN`; mengirim email pemberitahuan bila email tersedia.
- **Proteksi `Employee.email` di semua jalur tulis** (jalur tulis email yang ada di kode saat ini: `PUT /api/master/employees/:id` di `server/routes/employees.js`, `PATCH /api/employee-me/profile` di `server/routes/employeeMe.js`, dan tidak langsung lewat `PUT /api/master/admins/:id` saat mengganti `employeeId`; endpoint import hanya membuat karyawan baru sehingga tidak mengubah email yang ada):
  - Untuk karyawan yang terhubung ke `MasterAdmin` ber-role `admin`/`super_admin`, perubahan kolom `email` lewat Master Karyawan ditolak (403) bagi non-`super_admin`.
  - `super_admin` boleh mengubah email akun admin/super_admin, tetapi body wajib menyertakan `mfaVerificationCode` + `mfaMethod` (verifikasi MFA milik actor, memakai helper + lockout yang sama), mengirim notifikasi peringatan ke alamat email **lama** (bila ada), dan mencatat audit log `EMAIL_CHANGE`.
  - `PATCH /api/employee-me/profile`: perubahan `email` ditolak (403) untuk karyawan yang terhubung ke `MasterAdmin` ber-role `admin`/`super_admin` (termasuk bila hanya mengubah phone sekaligus email). UI profil karyawan menonaktifkan field email untuk akun tersebut dengan penjelasan menghubungi `super_admin`.
  - `PUT /api/master/admins/:id`: bila `employeeId` target berubah dan target adalah `admin`/`super_admin`, wajib `mfaVerificationCode` + `mfaMethod` milik actor, notifikasi ke email lama, dan audit log `ADMIN_LINK_CHANGE`.
- **Perubahan Role**: setiap perubahan role di Master Admin (`user` ↔ `admin` ↔ `super_admin`) menaikkan `tokenVersion` target dan dicatat di audit log `ROLE_CHANGE`. Aturan tambahan:
  - Promosi ke `super_admin`: bila target `mfaEnabled = false` → set `mfaRecoveryRequired = true`, `mfaGraceStartedAt = null`; bila target sudah `mfaEnabled = true` → tidak perlu daftar ulang (tetap jalur verifikasi TOTP biasa).
  - Promosi `user` → `admin`: berlaku masa tenggang biasa (mulai login pertama setelah promosi).
  - Penurunan role ke `user` (dari `admin`/`super_admin`): bersihkan seluruh field/rahasia MFA + backup code + email OTP + challenge (menjaga kebersihan data); bila nanti dipromosikan lagi, aturan promosi di atas berlaku.

## 4. Perubahan Data & Environment
### 4.1 Prisma (`app-karyawan/prisma/schema.prisma`) + migrasi `20261228090000_add_admin_mfa_security`
Kolom baru pada `MasterAdmin` (beserta relasi Prisma ke tabel-tabel baru):
- `mfaEnabled Boolean @default(false)`
- `mfaSecretEncrypted String? @db.Text` (seed TOTP aktif terenkripsi AES-256-GCM berformat `v1:iv:tag:ct` dengan AAD `mfa-secret:<adminId>`)
- `mfaPendingSecretEncrypted String? @db.Text` (**wajib** terpisah agar seed aktif tidak tertimpa saat wizard batal; AAD `mfa-pending-secret:<adminId>`)
- `mfaPendingSecretExpiresAt DateTime?` (TTL 15 menit untuk seed pending)
- `mfaEnrolledAt DateTime?`
- `mfaGraceStartedAt DateTime?`
- `mfaLastUsedTimeStep Int?` (anti-replay TOTP)
- `mfaFailedAttempts Int @default(0)`
- `mfaFailedWindowStartedAt DateTime?` (penanda awal jendela 15 menit untuk evaluasi lockout)
- `mfaLockedUntil DateTime?`
- `mfaRecoveryRequired Boolean @default(false)` (memaksa pendaftaran tanpa tenggang)
- `mfaRecoveryEmailVerifiedAt DateTime?`
- `mfaEmailOtpLastSentAt DateTime?`
- `mfaEmailOtpWindowStartedAt DateTime?`
- `mfaEmailOtpWindowCount Int @default(0)`
- `mfaEmailOtpDailyWindowStartedAt DateTime?`
- `mfaEmailOtpDailyCount Int @default(0)`

Tabel baru:
- `AdminMfaBackupCode`: `id`, `adminId` (FK cascade), `lookupHash` (HMAC-SHA256 deterministik dari server secret + `adminId` + kode ternormalisasi; untuk pencarian O(1)), `codeHash` (scrypt untuk verifikasi akhir), `usedAt?`, `createdAt`; index `(adminId, lookupHash)`.
- `AdminMfaEmailOtp`: `id` (UUID), `adminId` (FK cascade), `codeHash` (HMAC-SHA256 dengan server secret + `adminId` + `id`), `expiresAt`, `consumedAt?`, `createdAt`.
- `AdminMfaChallenge`: `id String @id` (UUID/acak, berperan sebagai `jti`, bukan autoincrement), `adminId` (FK cascade), `type` enum (`challenge` | `setup_initial` | `setup_recovery`), `expiresAt`, `consumedAt?`, `createdAt`; index `(adminId, expiresAt)`.
- `AdminMfaAuditLog`: `id`, `actorAdminId Int?` (FK `onDelete: SetNull`), `targetAdminId Int?` (FK `onDelete: SetNull`, tetap terisi saat event dibuat), `action` (String/enum; mis. `ENROLL`, `VERIFY_SUCCESS`, `VERIFY_FAIL`, `LOCKOUT`, `SKIP_GRACE`, `EMAIL_OTP_REQ`, `EMAIL_OTP_VERIFY_FAIL`, `RECOVERY_COMPLETE`, `RESET_BY_SUPERADMIN`, `BACKUP_REGEN`, `REAUTH_FAIL`, `ROLE_CHANGE`, `EMAIL_CHANGE`, `ADMIN_LINK_CHANGE`), `ipAddress?`, `userAgent?`, `createdAt`; index `(targetAdminId, createdAt)`.
- Penamaan tabel mengikuti konvensi Prisma yang sudah ada di repo; `MasterAdmin` sudah memakai `@@map("master_admins")` dengan kolom camelCase.

Migrasi juga menjalankan:
```sql
UPDATE "master_admins" SET "tokenVersion" = "tokenVersion" + 1 WHERE role IN ('super_admin','admin');
```

### 4.2 Environment
- Tambah `MFA_ENCRYPTION_KEY` (32 byte, base64/hex) ke `.env.example` dan `PRODUCTION_REQUIRED_ENV` di `server/lib/httpConfig.js`.
- **Fail-fast di semua environment runtime**: server wajib gagal startup jika `MFA_ENCRYPTION_KEY` tidak ada, tidak bisa di-decode, atau panjangnya bukan tepat 32 byte (tanpa fallback hardcoded; unit test menyuntikkan kunci uji lewat env/isolasi).
- Dokumentasikan cara generate kunci (mis. `openssl rand -base64 32`), kewajiban backup kunci, dan konsekuensi kehilangan kunci (semua seed TOTP tidak terbaca → reset MFA semua admin; bila super_admin tunggal terdampak, pemulihan via database). Format `v1:...` disiapkan untuk rotasi kunci di masa depan (skrip re-enkripsi di luar cakupan fase ini).
- Pastikan konfigurasi email produksi (Brevo API / SMTP) aktif; dokumentasikan di `.env.example`. Uji kirim email OTP & notifikasi keamanan di staging sebelum rilis.

### 4.3 Pembersihan & Retensi Data
- Job cron baru di `server/jobs` (pola `node-cron` yang sudah ada) berjalan harian: hapus `AdminMfaChallenge` dan `AdminMfaEmailOtp` yang kedaluwarsa/terpakai lebih dari 24 jam.
- Retensi `AdminMfaAuditLog`: default 365 hari (dapat dikonfigurasi lewat env, mis. `MFA_AUDIT_RETENTION_DAYS`), dibersihkan job yang sama.

## 5. Backend
### 5.1 Modul & file baru/berubah
- Dependensi baru di `app-karyawan/package.json`: `otplib`, `qrcode` (kunci versi di lockfile).
- `server/lib/mfaCrypto.js`:
  - enkripsi/dekripsi AES-256-GCM (random 12-byte IV, 16-byte auth tag) dengan **AAD** per field (`mfa-secret:<adminId>`, `mfa-pending-secret:<adminId>`) untuk mencegah *ciphertext swapping* antar-baris/field DB;
  - format payload berversi (`v1:iv:tag:ciphertext`);
  - derivasi kunci penandatanganan terpisah via HKDF dari `ADMIN_AUTH_SECRET` (info label berbeda: `mfa-challenge-token`, `mfa-setup-token`) khusus token sementara;
  - validasi panjang/format `MFA_ENCRYPTION_KEY` saat startup.
- `server/lib/mfa.js`:
  - generate secret + `otpauth://` URI + QR data URL (`qrcode`);
  - verifikasi TOTP periode 30 detik (toleransi ±1 langkah) + update atomik anti-replay (`where: { id, OR: [{ mfaLastUsedTimeStep: null }, { mfaLastUsedTimeStep: { lt: step } }] }` dan cek `count === 1`);
  - generate/normalisasi/hash/verify backup code: 10 kode, 12 karakter Base32 `XXXX-XXXX-XXXX` (dinormalisasi uppercase, tanpa spasi/tanda hubung), cari baris via `lookupHash` HMAC-SHA256 lalu verifikasi `codeHash` scrypt secara constant-time, konsumsi atomik (`updateMany` dengan `where: { id, usedAt: null }` dan cek `count === 1`) — menghindari 10 kali scrypt per percobaan;
  - generate/verify email OTP 6 digit (HMAC-SHA256 + constant-time compare, TTL 10 menit, konsumsi atomik `consumedAt: null`, hanguskan OTP lama saat request baru);
  - helper masa tenggang (7 hari), lockout atomik dalam transaksi (lihat 5.4), evaluasi dalam satu transaksi dengan row lock (`SELECT ... FOR UPDATE` via `$queryRaw` atau serializable + retry) agar tidak ada lost update;
  - penerbitan & verifikasi token sementara (`mfa-challenge` 5 menit, `mfa-setup` 15 menit; klaim `sub`, `tokenVersion`, `jti`, `scope`/`mode`, `canSkip` untuk setup) dengan `jti` divalidasi terhadap tabel `AdminMfaChallenge` (harus ada, belum dipakai, belum kedaluwarsa, tipe sesuai, `adminId` cocok, `tokenVersion` cocok);
  - helper `verifyAdminCodeOrThrow` (TOTP/backup code + lockout) yang dipakai bersama oleh endpoint login MFA dan endpoint verifikasi di `/api/account/mfa` untuk aksi sensitif.
- `server/lib/adminSession.js`: `createAdminAccessToken` menambah klaim `scope: 'admin-access'` (tetap mempertahankan `type: 'admin-access'`); `verifyAdminAccessToken` memvalidasi keduanya.
- `server/middleware/requireAdminAuth.js` (bukan `auth.js`): **wajib** menolak token yang klaim `scope !== 'admin-access'` (termasuk token `mfa-challenge`/`mfa-setup`, selain kegagalan `tokenVersion`).
- `server/lib/mfaEmail.js`: helper generik `sendSystemEmail` (memakai konfigurasi Brevo/SMTP yang sama dengan `emailService.js`, tanpa mewajibkan `EmailOutbox` cuti) + template email: OTP pemulihan, notifikasi aktivasi/recovery/reset MFA, notifikasi perubahan email admin. Kegagalan kirim dicatat ke log server (tanpa rahasia/kode); kegagalan notifikasi tidak menggagalkan aksi utama.
- `server/routes/authMfa.js` (dipasang di `/api/auth`, dengan rate limiter khusus lihat 5.3):
  - `POST /api/auth/mfa/verify` — body `{ challengeToken, method: 'totp' | 'backup_code', code }`; validasi format ketat sebelum verifikasi; sukses → hanguskan `jti` + reset lockout + terbitkan access token; gagal → catat lockout atomik; bila terkunci → 429 + `retryAfterSeconds`.
  - `POST /api/auth/mfa/email-otp/request` — body `{ challengeToken }`; cek lockout, cooldown 60 dtk, batas 3x/15 mnt, dan batas 10x/24 jam.
  - `POST /api/auth/mfa/email-otp/verify` — body `{ challengeToken, code }` → sukses: hanguskan `challengeToken` & OTP (atomik), reset lockout, terbitkan `setupToken` mode `recovery`; gagal: catat lockout atomik.
  - `POST /api/auth/mfa/setup/start` — body `{ setupToken }` → validasi token & baris challenge (belum dipakai/kedaluwarsa, tipe `setup_initial`/`setup_recovery`); tolak jika `setup_initial` dan `mfaEnabled === true`; tolak jika terkunci; **tidak menghanguskan `jti`** (boleh dipanggil ulang untuk QR baru); simpan ke `mfaPendingSecretEncrypted` + `mfaPendingSecretExpiresAt` → respons `{ otpauthUri, qrDataUrl, manualKey }` dengan header `Cache-Control: no-store, private` + `Pragma: no-cache`.
  - `POST /api/auth/mfa/setup/confirm` — body `{ setupToken, code }` → validasi token & challenge, cek pending secret belum expired, verifikasi kode terhadap `mfaPendingSecretEncrypted` (gagal → catat lockout); sukses: pindahkan ke `mfaSecretEncrypted`, bersihkan pending secret, aktifkan `mfaEnabled = true`, set `mfaEnrolledAt = now`, set `tokenVersion + 1`, reset `mfaLastUsedTimeStep` ke langkah terpakai (anti-replay), **kosongkan `mfaRecoveryRequired`, `mfaGraceStartedAt`, `mfaPendingSecretExpiresAt`, `mfaFailedAttempts`, `mfaFailedWindowStartedAt`, `mfaLockedUntil`**, buat 10 backup code (ganti yang lama), hanguskan `jti` secara atomik, mode recovery: hapus email OTP & rahasia lama, catat audit log, kirim email notifikasi, terbitkan access token baru + `backupCodes` dengan `Cache-Control: no-store, private`.
  - `POST /api/auth/mfa/skip` — body `{ setupToken }`; hanya untuk baris challenge tipe `setup_initial` dengan `canSkip = true` **dan diverifikasi ulang dari state DB saat ini** (`mfaEnabled=false`, `mfaRecoveryRequired=false`, `now < graceEndsAt`); hanguskan `jti` secara atomik → terbitkan access token + `mfaGraceEndsAt`, catat audit `SKIP_GRACE`.
- Modifikasi `server/routes/auth.js`: `POST /login` bercabang sesuai role, status MFA, `mfaRecoveryRequired`, lockout, dan tenggang (urutan di 3.2); tetap melakukan rehash password lama; tidak pernah menerbitkan access token sebelum MFA selesai untuk role wajib.
- `server/routes/accountSecurity.js` (mount baru `/api/account` dengan `requireAdminAuth` + rate limiter per admin):
  - `GET /api/account/mfa` → status lengkap halaman Keamanan Akun (email disamarkan);
  - `POST /api/account/mfa/setup/start` `{ password?, verificationCode?, method? }` → wajib `password` jika `mfaEnabled === false`, atau wajib `verificationCode` + `method` jika `mfaEnabled === true` (memakai `verifyAdminCodeOrThrow` + lockout; bila backup code, dikonsumsi) → simpan pending secret + TTL → kembalikan QR dengan `Cache-Control: no-store, private`;
  - `POST /api/account/mfa/setup/confirm` `{ code }` → verifikasi kode terhadap pending secret yang belum expired, aktifkan/ganti secret, set 10 backup code baru (ganti yang lama), set `mfaEnabled = true`, `mfaEnrolledAt = now`, reset field lockout/grace/`mfaRecoveryRequired`, naikkan `tokenVersion`, catat audit log, kirim notifikasi email, kembalikan access token baru + `backupCodes` (`Cache-Control: no-store, private`);
  - `POST /api/account/mfa/backup-codes/regenerate` `{ verificationCode, method }` → verifikasi + lockout, 10 backup code baru menggantikan semua kode lama (audit `BACKUP_REGEN`), `Cache-Control: no-store, private`.
- Modifikasi `server/routes/admins.js` (mount `/api/master/admins`):
  - `GET /` menyertakan status MFA + email + `graceEndsAt`;
  - `POST /:id/reset-mfa` (`requireSuperAdmin`, tolak id sendiri) → bersihkan field MFA & pending secret, set `mfaRecoveryRequired = true`, `mfaGraceStartedAt = null`, hapus backup code & email OTP & challenge, naikkan `tokenVersion`, catat audit `RESET_BY_SUPERADMIN`, kirim email pemberitahuan;
  - `PUT /:id`: aturan role (naikkan `tokenVersion`, promosi super_admin / demosi user sesuai 3.5); perubahan `employeeId` untuk target `admin`/`super_admin` wajib `mfaVerificationCode` + `mfaMethod` actor, notifikasi email lama, audit `ADMIN_LINK_CHANGE`.
- Modifikasi `server/routes/employees.js` (mount `/api/master/employees`): `PUT /:id` — proteksi perubahan `email` untuk karyawan yang tertaut ke `MasterAdmin` role `admin`/`super_admin` sesuai 3.5; sertakan info tautan admin yang diperlukan UI (mis. flag `isMfaAdmin`/`adminRole` pada respons list/detail yang hanya diakses admin).
- Modifikasi `server/routes/employeeMe.js`: `PATCH /profile` — tolak perubahan `email` untuk karyawan yang tertaut ke `MasterAdmin` role `admin`/`super_admin`.
- `server/index.js`: daftarkan router baru + limiter baru + job cleanup; pertahankan `trust proxy` yang ada untuk ekstraksi IP audit log.
- `src/pages/masterData/employees/` & `src/pages/employeeMobile/profile/`: sesuaikan UI proteksi email (lihat 6).

### 5.2 Ringkasan Endpoint Baru/Diubah
| Endpoint | Akses | Fungsi |
|---|---|---|
| `POST /api/auth/login` | publik | Password → challenge / setup token / access token (role `user`) |
| `POST /api/auth/mfa/verify` | challenge token | Verifikasi TOTP / backup code → access token |
| `POST /api/auth/mfa/email-otp/request` | challenge token | Kirim email OTP pemulihan |
| `POST /api/auth/mfa/email-otp/verify` | challenge token | Verifikasi email OTP → setup token `recovery` |
| `POST /api/auth/mfa/setup/start` | setup token | Generate QR + pending secret |
| `POST /api/auth/mfa/setup/confirm` | setup token | Aktivasi MFA + backup codes + access token |
| `POST /api/auth/mfa/skip` | setup token | Lewati pendaftaran selama tenggang → access token |
| `GET /api/account/mfa` | admin auth | Status MFA untuk halaman Keamanan Akun |
| `POST /api/account/mfa/setup/start` | admin auth | Daftar ulang / aktifkan MFA dari halaman Keamanan Akun |
| `POST /api/account/mfa/setup/confirm` | admin auth | Konfirmasi QR baru + backup codes + token baru |
| `POST /api/account/mfa/backup-codes/regenerate` | admin auth | Buat ulang 10 backup code |
| `POST /api/master/admins/:id/reset-mfa` | super_admin | Reset MFA admin lain |
| `PUT /api/master/admins/:id` | super_admin | Perubahan role + verifikasi MFA untuk ganti `employeeId` admin |
| `PUT /api/master/employees/:id` | admin auth + write | Proteksi email + verifikasi MFA super_admin |
| `PATCH /api/employee-me/profile` | employee auth | Blokir perubahan email karyawan admin |

### 5.3 Rate Limiting
Limiter yang ada sekarang (`authRateLimiter` 20 request/15 menit/IP untuk seluruh `/api/auth`) terlalu ketat untuk alur multi-langkah MFA dan akan memblokir admin yang berbagi IP NAT kantor. Ganti dengan limiter terpisah (pakai \`ipKeyGenerator\` untuk normalisasi IPv6; nilai awal dapat disetel saat uji):
- `POST /api/auth/login`: limiter per-IP (mis. 50/15 menit) + limiter per-NIK (mis. 10/15 menit; key NIK dinormalisasi/di-hash, request tanpa NIK dihitung per-IP).
- `/api/auth/mfa/*`: limiter per-IP (mis. 100/15 menit) + limiter per-`adminId` yang diekstrak dari `challengeToken`/`setupToken` tervalidasi (mis. 20/15 menit); lockout DB (5 gagal/15 menit) tetap sumber utama untuk percobaan kode.
- `/api/account/mfa/*`: limiter per-`adminId` (mis. 20/15 menit) selain `apiRateLimiter` global 200/menit.
- Respons 429 menyertakan `Retry-After` dan `{ message, retryAfterSeconds }`.

### 5.4 Aturan Keamanan Backend
- **Strict Token Scope & Key Separation:** `requireAdminAuth` hanya menerima token dengan `type === 'admin-access'` dan `scope === 'admin-access'`. Token sementara memakai kunci penandatanganan turunan terpisah (HKDF) dan `jti` UUID yang tercatat di `AdminMfaChallenge`.
- **Siklus `jti`:** dibuat saat login (challenge/setup_initial) atau setelah verifikasi email OTP (setup_recovery). `setup/start` hanya memvalidasi (tidak mengonsumsi). Konsumsi atomik (`updateMany` dengan `where: { id, adminId, type, consumedAt: null, expiresAt: { gt: now } }` dan cek `count === 1`) dilakukan pada aksi terminal: `verify` sukses, `skip` sukses, `setup/confirm` sukses, dan `email-otp/verify` sukses (untuk challenge token yang dipakai).
- **Anti-Cache:** Semua endpoint yang mengembalikan `qrDataUrl`, `manualKey`, `otpauthUri`, atau `backupCodes` wajib mengirim header `Cache-Control: no-store, private` dan `Pragma: no-cache`.
- **Anti-Race Condition:** Evaluasi lockout, anti-replay TOTP, konsumsi backup code, konsumsi email OTP, dan konsumsi `jti` dilakukan secara atomik dalam transaksi DB (gunakan conditional update + cek `count`, dan row lock `SELECT ... FOR UPDATE` via `$queryRaw` untuk evaluasi lockout agar tidak ada lost update).
- **Semantik lockout:** jendela 15 menit dimulai pada kegagalan pertama (`mfaFailedWindowStartedAt`); bila kegagalan berikutnya datang > 15 menit sejak penanda, reset `mfaFailedAttempts = 1` dan penanda baru; jika tidak, increment. Pada kegagalan ke-5 dalam jendela → set `mfaLockedUntil = now + 15 menit`, catat audit `LOCKOUT`. **Verifikasi sukses selalu me-reset `mfaFailedAttempts`, `mfaFailedWindowStartedAt`, `mfaLockedUntil`.** Kegagalan yang dihitung: `POST /auth/mfa/verify` (TOTP/backup), `POST /auth/mfa/email-otp/verify`, verifikasi password/`verificationCode` di `/api/account/mfa/setup/start` dan `backup-codes/regenerate`. Selama terkunci, semua verifikasi tersebut dan `email-otp/request` ditolak 429 + `retryAfterSeconds`; login password yang valid tidak menerbitkan token (mengembalikan 429 terkunci).
- **Proteksi email admin:** perubahan email/tautan karyawan admin hanya oleh `super_admin` + verifikasi MFA actor + notifikasi ke email lama + audit log; self-service portal karyawan diblokir untuk akun admin/super_admin; jalur import hanya membuat karyawan baru.
- **No Secret Leakage:** TOTP secret tidak pernah dikirim ulang setelah pendaftaran selesai; backup code & email OTP hanya disimpan sebagai hash dan ditampilkan sekali; tidak ada logging rahasia/kode; respons email OTP selalu generik.

## 6. Frontend
- `src/pages/login/index.jsx`: refactor menjadi state machine multi-langkah (kredensial → verifikasi MFA → email OTP → wizard pendaftaran → selesai). Simpan `challengeToken`/`setupToken` hanya di state komponen (jangan di localStorage). Pisahkan komponen di `src/pages/login/components/`:
  - `mfaChallengeForm` (pemilih metode TOTP vs Kode Cadangan yang mengirim `method` eksplisit, tautan pemulihan email, tampilan lockout + hitung mundur);
  - `mfaEmailRecoveryForm` (kirim/kirim ulang kode dengan indikator cooldown, input kode);
  - `mfaSetupWizard` (QR + kunci manual, input kode, panel backup code sekali tampil + unduh/salin, tombol "Lewati dulu" bila `canSkip`, pesan bila email belum terisi, penanganan token kedaluwarsa).
- `src/services/mfaApi.js`: pembungkus endpoint MFA berbasis `apiRequest`.
- `src/services/api.js`: sesuaikan `shouldAttachAdminAuth` agar path `/auth/mfa/*` tidak mengirim Bearer token lama.
- `src/pages/accountSecurity/index.jsx` + route `/pengaturan/keamanan` (terlindungi `ProtectedRoute`, khusus `super_admin`/`admin`). Jika `mfaEnabled === false`, tampilkan prompt konfirmasi password sebelum memulai wizard QR; jika `true`, minta `verificationCode` + `method`.
- `src/components/mainHeader/loggedUser.jsx`: tambah item menu "Keamanan Akun" (khusus role wajib MFA).
- `src/pages/masterData/admins/`: kolom status MFA + email, tombol Reset MFA dengan dialog konfirmasi (nonaktif untuk baris sendiri), peringatan bila email admin kosong; dialog edit admin meminta `mfaVerificationCode` + `mfaMethod` bila mengubah karyawan tertaut untuk target `admin`/`super_admin`.
- `src/pages/masterData/employees/`: untuk karyawan yang tertaut ke admin/super_admin, field email dinonaktifkan bagi non-`super_admin`; bagi `super_admin` yang mengubah email, dialog meminta `mfaVerificationCode` + `mfaMethod` (komponen pemilih TOTP/kode cadangan).
- `src/pages/employeeMobile/profile/index.jsx`: nonaktifkan field email (dan kirim tanpa perubahan email) untuk karyawan yang tertaut ke admin/super_admin, dengan catatan menghubungi `super_admin`.
- Banner pengingat lembut di layout utama bila sesi aktif memiliki `mfaGraceEndsAt`, berisi tenggat dan tautan ke `/pengaturan/keamanan`.
- `src/contexts/authContext.jsx`: perbarui sesi dengan access token baru saat aktivasi/daftar ulang dari halaman Keamanan Akun.

## Steps
- [ ] Fondasi data: schema Prisma (`MasterAdmin`, `AdminMfaBackupCode`, `AdminMfaEmailOtp`, `AdminMfaChallenge`, `AdminMfaAuditLog`) + migrasi (termasuk bump `tokenVersion`), `MFA_ENCRYPTION_KEY` fail-fast + validasi 32 byte, `.env.example`, generate Prisma client
- [ ] Library MFA backend: `mfaCrypto.js` (AES-256-GCM + AAD + HKDF), `mfa.js` (operasi atomik TOTP/backup/OTP/lockout/jti + helper verifikasi bersama), helper email generik + template email OTP & notifikasi keamanan, unit test
- [ ] Job pembersihan & retensi: cron hapus challenge/email OTP kedaluwarsa + retensi audit log
- [ ] Endpoint backend: `adminSession.js` + `requireAdminAuth` (strict scope), refactor `routes/auth.js`, tambah `routes/authMfa.js` & `routes/accountSecurity.js`, update `routes/admins.js` (reset MFA, role change, link change), update `routes/employees.js` & `routes/employeeMe.js` (proteksi email semua jalur), pasang rate limiter terpisah + header `no-store` di `server/index.js`
- [ ] Frontend login: state machine + komponen verifikasi/wizard/pemulihan, service MFA, penyesuaian `api.js`
- [ ] Frontend pengelolaan: halaman Keamanan Akun (termasuk verifikasi password/TOTP), menu avatar, kolom/aksi Reset MFA di Master Admin, dialog edit admin, proteksi email di Master Karyawan & profil portal karyawan, banner grace period
- [ ] Pengujian & dokumentasi: unit/route/security test (termasuk race condition, token scope, lockout, jti, proteksi email semua jalur), lint, build produksi, uji manual end-to-end di staging, dokumentasi env deployment & CSP

## 7. Urutan Implementasi
1. **Fondasi data & env**: schema Prisma + migrasi (termasuk bump `tokenVersion`), `MFA_ENCRYPTION_KEY` fail-fast/validasi di `httpConfig.js` + `.env.example`, generate Prisma client.
2. **Library MFA backend**: `mfaCrypto.js`, `mfa.js` (+ helper verifikasi bersama), `mfaEmail.js` + template email, unit test.
3. **Job pembersihan & retensi**.
4. **Endpoint backend**: update `adminSession.js` & `requireAdminAuth.js` (scope), refactor `routes/auth.js`, tambah `routes/authMfa.js` & `routes/accountSecurity.js`, update `routes/admins.js`, `routes/employees.js`, `routes/employeeMe.js`, daftarkan router + rate limiter baru + header `no-store` di `server/index.js`.
5. **Frontend login**: state machine + komponen wizard/verifikasi/pemulihan, service MFA, penyesuaian `api.js`.
6. **Frontend pengelolaan**: halaman Keamanan Akun, menu avatar, Master Admin, proteksi email di Master Karyawan & profil portal karyawan, banner grace period.
7. **Pengujian & dokumentasi**: unit/route test, lint, build produksi, uji manual end-to-end di staging, dokumentasi env & CSP.

## 8. Pengujian & Verifikasi
- **Unit test (`server/lib`)**: enkripsi/dekripsi + tamper + AAD mismatch (secret vs pending/antar-admin), TOTP valid/tidak valid + anti-replay, backup code format 12 karakter + lookup hash + sekali pakai, email OTP expires/single-use/invalidation, grace 7 hari, lockout 5x/15 menit + reset saat sukses + reset jendela >15 menit, verifikasi scope & kunci token terpisah, validasi `MFA_ENCRYPTION_KEY`.
- **Route & security test (`server/routes/__tests__`)**:
  - `requireAdminAuth` menolak `challengeToken` dan `setupToken` (401/403) dan token tanpa `scope: 'admin-access'`;
  - replay `challengeToken`/`setupToken` yang sudah terpakai ditolak; `setup/start` boleh dipanggil ulang sebelum `confirm` tanpa menghanguskan `jti`;
  - simulasi request paralel pada backup code, TOTP, dan konsumsi `jti` hanya meloloskan 1 request;
  - enrollment awal & perubahan role menaikkan `tokenVersion` (sesi lama langsung 401); `setup/confirm` mengosongkan `mfaRecoveryRequired`, `mfaGraceStartedAt`, dan counter lockout;
  - promosi ke `super_admin` saat `mfaEnabled = false` tanpa tenggang; saat `mfaEnabled = true` tetap jalur verifikasi biasa; demosi ke `user` membersihkan data MFA;
  - lockout: sukses me-reset counter; kegagalan `email-otp/verify` & verifikasi `/api/account/mfa` ikut dihitung; respons 429 + `retryAfterSeconds`;
  - perubahan `Employee.email` akun admin ditolak untuk non-`super_admin` di `PUT /api/master/employees/:id` **dan** `PATCH /api/employee-me/profile`; perubahan oleh `super_admin` tanpa verifikasi MFA ditolak, dengan verifikasi MFA sukses + email lama menerima notifikasi + audit tercatat; ganti `employeeId` admin juga wajib verifikasi MFA;
  - header `Cache-Control: no-store, private` hadir di endpoint QR & backup codes;
  - job cleanup menghapus challenge/OTP kedaluwarsa dan audit log melewati retensi.
- **Frontend test (`vitest` + `testing-library`)**: transisi state login, toggle metode TOTP/backup code, tombol lewati hanya saat `canSkip`, panel backup code tampil sekali, halaman Keamanan Akun meminta password saat `mfaEnabled = false` dan TOTP saat `mfaEnabled = true`, dialog edit email admin meminta kode verifikasi.
- **Verifikasi akhir**: `npm run lint`, `npm run test:run`, `npm run build` dari `app-karyawan`, serta uji manual end-to-end di staging (termasuk kirim email OTP, lockout, reset super_admin, proteksi email).

## 9. Risiko, Catatan & Asumsi
- **LocalStorage & XSS / CSP**: token admin tetap di `localStorage` pada fase ini. Saat ini CSP dimatikan di `server/index.js` (`helmet({ contentSecurityPolicy: false })`); mengaktifkan CSP ketat untuk MUI/Emotion butuh inventaris `style-src` (kemungkinan `'unsafe-inline'` atau nonce), `script-src 'self'`, `img-src 'self' data: blob:` (QR data URL), `connect-src` ke origin API, dan pengujian tersendiri. Jadwalkan sebagai pekerjaan terpisah dan rencanakan migrasi token ke cookie `HttpOnly` pada iterasi berikutnya.
- **Kunci enkripsi**: `MFA_ENCRYPTION_KEY` wajib di-backup; kehilangannya membuat semua seed TOTP tak terbaca sehingga semua admin harus reset MFA (jika super_admin tunggal terdampak, perlu pemulihan database). Rotasi kunci saat ini butuh skrip re-enkripsi (format `v1` sudah disiapkan).
- **Rate limiter & NAT kantor**: pemisahan limiter wajib diuji dengan skenario banyak admin satu IP; nilai batas awal di 5.3 disetel setelah uji beban/staging.
- **Email produksi**: email OTP & notifikasi keamanan bergantung pada Brevo/SMTP; wajib diuji di staging. Bila pengiriman gagal, backup code tetap jalur utama dan admin dapat meminta super_admin reset.
- **Admin tanpa email**: setelah tenggang habis atau saat `mfaRecoveryRequired`, admin tidak bisa menyelesaikan pendaftaran sampai email diisi (di Master Karyawan atau oleh super_admin). Mitigasi: peringatan di Master Admin + email wajib dilengkapi sebelum daftar MFA.
- **Hanya satu `super_admin`**: disarankan memiliki minimal dua `super_admin` aktif agar tidak bergantung pada pemulihan manual via database.
- **Backup code & performa**: pencarian via `lookupHash` HMAC menghindari 10 kali scrypt per percobaan; tetap pantau latensi verifikasi di staging.
- **Dependensi baru**: `otplib` dan `qrcode` dikunci versinya di lockfile.
- **Asumsi default yang dipakai**: 10 backup code, TTL email OTP 10 menit, TTL challenge token 5 menit, TTL setup token & pending secret 15 menit, toleransi clock TOTP ±30 detik, retensi audit log 365 hari, tanpa fitur "ingat perangkat", tanpa UI khusus untuk membaca audit log (audit tersimpan di DB; UI dapat ditambah kemudian).
- **Pemilih metode MFA**: frontend wajib mengirim `method` eksplisit (`totp` / `backup_code`); backend tidak lagi mendeteksi metode dari format kode saja.
