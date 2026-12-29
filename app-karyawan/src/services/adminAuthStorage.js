export const ADMIN_AUTH_STORAGE_KEY = 'hub-karyawan-auth';
export const ADMIN_LOGOUT_PENDING_KEY = 'hub-karyawan-logout-pending';
export const ADMIN_SESSION_REFRESHED_EVENT = 'hub-admin-session-refreshed';
export const ADMIN_SESSION_EXPIRED_EVENT = 'hub-admin-session-expired';

// Sesi dianggap kedaluwarsa sedikit lebih awal agar request yang sedang
// berjalan tidak tertinggal saat token baru saja habis.
const EXPIRY_SKEW_MS = 60 * 1000;

// Sesi admin disimpan dalam bentuk datar { id, role, name, nik, ..., accessToken,
// expiresAt } agar seluruh komponen dapat membaca `user.role`/`user.name`.
// Respons login dan refresh dari server berbentuk { accessToken, expiresAt, user: {...} };
// normalizer ini menyamakan keduanya dan sekaligus memulihkan data lama yang
// masih tersimpan dalam bentuk bersarang.
export function normalizeAdminSession(session) {
	if (!session || typeof session !== 'object') return null;
	if (!session.user || typeof session.user !== 'object') return session;
	return {
		...session.user,
		accessToken: session.accessToken,
		expiresAt: session.expiresAt,
		tokenType: session.tokenType,
		...(session.mfaGraceEndsAt !== undefined && session.user.mfaGraceEndsAt === undefined
			? { mfaGraceEndsAt: session.mfaGraceEndsAt }
			: {}),
	};
}

function getStorage() {
	if (typeof window === 'undefined') return null;
	return window.localStorage;
}

export function readStoredAdminSession() {
	const storage = getStorage();
	if (!storage) return null;

	try {
		const storedValue = storage.getItem(ADMIN_AUTH_STORAGE_KEY);
		if (!storedValue) return null;
		const session = JSON.parse(storedValue);
		return normalizeAdminSession(session);
	} catch {
		storage.removeItem(ADMIN_AUTH_STORAGE_KEY);
		return null;
	}
}

export function writeStoredAdminSession(session) {
	const storage = getStorage();
	if (!storage || !session) return;
	const normalized = normalizeAdminSession(session);
	storage.setItem(ADMIN_AUTH_STORAGE_KEY, JSON.stringify(normalized));
}

export function clearStoredAdminSession() {
	const storage = getStorage();
	if (!storage) return;
	storage.removeItem(ADMIN_AUTH_STORAGE_KEY);
}

export function getStoredAdminAccessToken() {
	return readStoredAdminSession()?.accessToken || null;
}

export function isStoredAdminSessionExpired(session, now = Date.now()) {
	const expiresAt = session?.expiresAt ? new Date(session.expiresAt).getTime() : null;
	if (!expiresAt || Number.isNaN(expiresAt)) return true;
	return expiresAt - EXPIRY_SKEW_MS <= now;
}

export function markAdminLogoutPending() {
	getStorage()?.setItem(ADMIN_LOGOUT_PENDING_KEY, '1');
}

export function isAdminLogoutPending() {
	return Boolean(getStorage()?.getItem(ADMIN_LOGOUT_PENDING_KEY));
}

export function clearAdminLogoutPending() {
	getStorage()?.removeItem(ADMIN_LOGOUT_PENDING_KEY);
}

export function dispatchAdminSessionRefreshed(session) {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new CustomEvent(ADMIN_SESSION_REFRESHED_EVENT, { detail: session }));
}

export function dispatchAdminSessionExpired() {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new Event(ADMIN_SESSION_EXPIRED_EVENT));
}
