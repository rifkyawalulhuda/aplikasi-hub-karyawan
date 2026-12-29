-- Status baca notifikasi Super Admin mandiri disimpan per akun admin.
ALTER TABLE "admin_notification_read_states"
  ALTER COLUMN "employeeId" DROP NOT NULL,
  ADD COLUMN "adminId" INTEGER;

CREATE UNIQUE INDEX "admin_notification_read_states_adminId_notificationId_key"
  ON "admin_notification_read_states"("adminId", "notificationId");

CREATE INDEX "admin_notification_read_states_adminId_idx"
  ON "admin_notification_read_states"("adminId");

ALTER TABLE "admin_notification_read_states"
  ADD CONSTRAINT "admin_notification_read_states_adminId_fkey"
  FOREIGN KEY ("adminId") REFERENCES "master_admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
