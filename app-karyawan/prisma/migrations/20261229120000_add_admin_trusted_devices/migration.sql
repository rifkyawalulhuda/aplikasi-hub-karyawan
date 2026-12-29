-- Perangkat tepercaya admin: hanya perangkat yang sudah lolos login + MFA
-- yang boleh memperbarui sesi tanpa meminta OTP lagi.
CREATE TABLE "admin_trusted_devices" (
  "id" TEXT NOT NULL,
  "adminId" INTEGER NOT NULL,
  "tokenHash" VARCHAR(64) NOT NULL,
  "tokenVersion" INTEGER NOT NULL DEFAULT 0,
  "userAgent" TEXT,
  "ipAddress" VARCHAR(100),
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "admin_trusted_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_trusted_devices_tokenHash_key" ON "admin_trusted_devices"("tokenHash");
CREATE INDEX "admin_trusted_devices_adminId_revokedAt_idx" ON "admin_trusted_devices"("adminId", "revokedAt");

ALTER TABLE "admin_trusted_devices"
  ADD CONSTRAINT "admin_trusted_devices_adminId_fkey"
  FOREIGN KEY ("adminId") REFERENCES "master_admins"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
