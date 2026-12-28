-- CreateEnum
CREATE TYPE "AdminMfaChallengeType" AS ENUM ('challenge', 'setup_initial', 'setup_recovery');

-- AlterTable
ALTER TABLE "master_admins"
  ADD COLUMN "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "mfaSecretEncrypted" TEXT,
  ADD COLUMN "mfaPendingSecretEncrypted" TEXT,
  ADD COLUMN "mfaPendingSecretExpiresAt" TIMESTAMP(3),
  ADD COLUMN "mfaEnrolledAt" TIMESTAMP(3),
  ADD COLUMN "mfaGraceStartedAt" TIMESTAMP(3),
  ADD COLUMN "mfaLastUsedTimeStep" INTEGER,
  ADD COLUMN "mfaFailedAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "mfaFailedWindowStartedAt" TIMESTAMP(3),
  ADD COLUMN "mfaLockedUntil" TIMESTAMP(3),
  ADD COLUMN "mfaRecoveryRequired" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "mfaRecoveryEmailVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "mfaEmailOtpLastSentAt" TIMESTAMP(3),
  ADD COLUMN "mfaEmailOtpWindowStartedAt" TIMESTAMP(3),
  ADD COLUMN "mfaEmailOtpWindowCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "mfaEmailOtpDailyWindowStartedAt" TIMESTAMP(3),
  ADD COLUMN "mfaEmailOtpDailyCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "admin_mfa_backup_codes" (
  "id" SERIAL NOT NULL,
  "adminId" INTEGER NOT NULL,
  "lookupHash" VARCHAR(64) NOT NULL,
  "codeHash" VARCHAR(255) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_mfa_backup_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_mfa_email_otps" (
  "id" TEXT NOT NULL,
  "adminId" INTEGER NOT NULL,
  "codeHash" VARCHAR(64) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_mfa_email_otps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_mfa_challenges" (
  "id" TEXT NOT NULL,
  "adminId" INTEGER NOT NULL,
  "type" "AdminMfaChallengeType" NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_mfa_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_mfa_audit_logs" (
  "id" SERIAL NOT NULL,
  "actorAdminId" INTEGER,
  "targetAdminId" INTEGER,
  "action" VARCHAR(64) NOT NULL,
  "ipAddress" VARCHAR(100),
  "userAgent" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_mfa_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "admin_mfa_backup_codes_adminId_lookupHash_idx" ON "admin_mfa_backup_codes"("adminId", "lookupHash");
CREATE INDEX "admin_mfa_email_otps_adminId_expiresAt_idx" ON "admin_mfa_email_otps"("adminId", "expiresAt");
CREATE INDEX "admin_mfa_challenges_adminId_expiresAt_idx" ON "admin_mfa_challenges"("adminId", "expiresAt");
CREATE INDEX "admin_mfa_audit_logs_targetAdminId_createdAt_idx" ON "admin_mfa_audit_logs"("targetAdminId", "createdAt");
CREATE INDEX "admin_mfa_audit_logs_actorAdminId_createdAt_idx" ON "admin_mfa_audit_logs"("actorAdminId", "createdAt");
CREATE INDEX "admin_mfa_audit_logs_createdAt_idx" ON "admin_mfa_audit_logs"("createdAt");

-- AddForeignKey
ALTER TABLE "admin_mfa_backup_codes" ADD CONSTRAINT "admin_mfa_backup_codes_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "master_admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_mfa_email_otps" ADD CONSTRAINT "admin_mfa_email_otps_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "master_admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_mfa_challenges" ADD CONSTRAINT "admin_mfa_challenges_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "master_admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_mfa_audit_logs" ADD CONSTRAINT "admin_mfa_audit_logs_actorAdminId_fkey" FOREIGN KEY ("actorAdminId") REFERENCES "master_admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "admin_mfa_audit_logs" ADD CONSTRAINT "admin_mfa_audit_logs_targetAdminId_fkey" FOREIGN KEY ("targetAdminId") REFERENCES "master_admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rilis ini mengubah kontrak token admin (scope wajib) sehingga semua sesi
-- admin lama dibuat tidak berlaku dan setiap admin wajib login ulang.
UPDATE "master_admins"
SET "tokenVersion" = "tokenVersion" + 1
WHERE "role" IN ('admin', 'super_admin');
