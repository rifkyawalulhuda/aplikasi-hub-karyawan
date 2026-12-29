-- Super Admin berdiri sendiri tanpa baris Employee.
ALTER TABLE "master_admins"
  ALTER COLUMN "employeeId" DROP NOT NULL,
  ADD COLUMN "fullName" VARCHAR(255),
  ADD COLUMN "employeeNo" VARCHAR(100),
  ADD COLUMN "email" VARCHAR(255);

CREATE UNIQUE INDEX "master_admins_employeeNo_key" ON "master_admins"("employeeNo");

-- Kumpulkan employeeId milik super_admin yang akan dipisahkan.
CREATE TEMP TABLE "_super_admin_employees" AS
SELECT a."id" AS "adminId", a."employeeId"
FROM "master_admins" a
WHERE a."role" = 'super_admin'
  AND a."employeeId" IS NOT NULL;

-- Salin identitas ke akun super_admin.
UPDATE "master_admins" a
SET
  "fullName" = e."fullName",
  "employeeNo" = e."employeeNo",
  "email" = e."email",
  "employeeId" = NULL
FROM "_super_admin_employees" s
JOIN "employees" e ON e."id" = s."employeeId"
WHERE a."id" = s."adminId";

-- Hapus seluruh data karyawan yang terkait super_admin lama.
DELETE FROM "admin_notification_read_states"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

UPDATE "email_workflow_failure_logs"
SET "resolvedByEmployeeId" = NULL
WHERE "resolvedByEmployeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_leave_approvals"
WHERE "approverEmployeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_leave_replacement_assignees"
WHERE "replacementEmployeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

UPDATE "employee_leave_revisions"
SET "replacementEmployeeId" = NULL
WHERE "replacementEmployeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

UPDATE "employee_leaves"
SET "replacementEmployeeId" = NULL
WHERE "replacementEmployeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_leaves"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_leave_database"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_leave_balance_seeds"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_license_certifications"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_push_subscriptions"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_self_service_change_logs"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_skill_assessments"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_training_participants"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employee_trusted_devices"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "group_shift_foremen"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "guidance_records"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "warning_letters"
WHERE "employeeId" IN (SELECT "employeeId" FROM "_super_admin_employees")
   OR "superiorEmployeeId" IN (SELECT "employeeId" FROM "_super_admin_employees");

DELETE FROM "employees"
WHERE "id" IN (SELECT "employeeId" FROM "_super_admin_employees");

DROP TABLE "_super_admin_employees";
