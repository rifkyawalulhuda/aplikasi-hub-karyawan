-- codeHash menyimpan "<otpId>:<hmac>" (36 + 1 + 64 = 101 karakter).
ALTER TABLE "admin_mfa_email_otps"
  ALTER COLUMN "codeHash" SET DATA TYPE VARCHAR(128);
