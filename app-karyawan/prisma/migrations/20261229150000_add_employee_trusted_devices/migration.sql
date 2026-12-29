-- Perangkat tepercaya portal karyawan (PWA): perangkat yang sudah login
-- boleh memperbarui sesi tanpa login ulang selama tidak logout dan tidak
-- terjadi pencabutan keamanan (mis. perubahan password / tokenVersion).
CREATE TABLE "employee_trusted_devices" (
    "id" TEXT NOT NULL,
    "employeeId" INTEGER NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "userAgent" TEXT,
    "ipAddress" VARCHAR(100),
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "employee_trusted_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "employee_trusted_devices_tokenHash_key" ON "employee_trusted_devices"("tokenHash");
CREATE INDEX "employee_trusted_devices_employeeId_revokedAt_idx" ON "employee_trusted_devices"("employeeId", "revokedAt");

ALTER TABLE "employee_trusted_devices"
ADD CONSTRAINT "employee_trusted_devices_employeeId_fkey"
FOREIGN KEY ("employeeId") REFERENCES "employees"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
