// Identitas admin bisa berasal dari akun super_admin mandiri (kolom di
// master_admins) atau dari karyawan tertaut (role admin/user).
export function getAdminFullName(admin) {
	return admin?.fullName || admin?.employee?.fullName || '';
}

export function getAdminEmail(admin) {
	return admin?.email || admin?.employee?.email || '';
}

export function getAdminNik(admin) {
	return admin?.employeeNo || admin?.employee?.employeeNo || '';
}

export function hasAdminIdentity(admin) {
	return Boolean(getAdminFullName(admin) || getAdminNik(admin) || getAdminEmail(admin));
}
