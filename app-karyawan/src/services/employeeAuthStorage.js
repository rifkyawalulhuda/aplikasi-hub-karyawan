import EMPLOYEE_AUTH_STORAGE_KEY from '@/constants/employeePortal';

export const EMPLOYEE_LOGOUT_PENDING_KEY = 'hub-karyawan-employee-logout-pending';
export const EMPLOYEE_SESSION_REFRESHED_EVENT = 'hub-employee-session-refreshed';
export const EMPLOYEE_SESSION_EXPIRED_EVENT = 'hub-employee-session-expired';

// Sesi dianggap kedaluwarsa sedikit lebih awal agar request yang sedang
// berjalan tidak tertinggal saat token baru saja habis.
const EXPIRY_SKEW_MS = 60 * 1000;

function getStorage() {
	if (typeof window === 'undefined') return null;
	return window.localStorage;
}

export function readStoredEmployeeSession() {
	const storage = getStorage();
	if (!storage) return null;

	try {
		const storedValue = storage.getItem(EMPLOYEE_AUTH_STORAGE_KEY);
		if (!storedValue) return null;
		const session = JSON.parse(storedValue);
		return session && typeof session === 'object' ? session : null;
	} catch {
		storage.removeItem(EMPLOYEE_AUTH_STORAGE_KEY);
		return null;
	}
}

export function writeStoredEmployeeSession(session) {
	const storage = getStorage();
	if (!storage || !session) return;
	storage.setItem(EMPLOYEE_AUTH_STORAGE_KEY, JSON.stringify(session));
}

export function clearStoredEmployeeSession() {
	const storage = getStorage();
	if (!storage) return;
	storage.removeItem(EMPLOYEE_AUTH_STORAGE_KEY);
}

export function getStoredEmployeeAccessToken() {
	return readStoredEmployeeSession()?.accessToken || null;
}

export function isStoredEmployeeSessionExpired(session, now = Date.now()) {
	const expiresAt = session?.expiresAt ? new Date(session.expiresAt).getTime() : null;
	if (!expiresAt || Number.isNaN(expiresAt)) return true;
	return expiresAt - EXPIRY_SKEW_MS <= now;
}

export function markEmployeeLogoutPending() {
	getStorage()?.setItem(EMPLOYEE_LOGOUT_PENDING_KEY, '1');
}

export function isEmployeeLogoutPending() {
	return Boolean(getStorage()?.getItem(EMPLOYEE_LOGOUT_PENDING_KEY));
}

export function clearEmployeeLogoutPending() {
	getStorage()?.removeItem(EMPLOYEE_LOGOUT_PENDING_KEY);
}

export function dispatchEmployeeSessionRefreshed(session) {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new CustomEvent(EMPLOYEE_SESSION_REFRESHED_EVENT, { detail: session }));
}

export function dispatchEmployeeSessionExpired() {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new Event(EMPLOYEE_SESSION_EXPIRED_EVENT));
}
