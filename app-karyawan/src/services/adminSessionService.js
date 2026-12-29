import getApiBaseUrl from './apiConfig';
import {
	dispatchAdminSessionExpired,
	dispatchAdminSessionRefreshed,
	getStoredAdminAccessToken,
	normalizeAdminSession,
	writeStoredAdminSession,
} from './adminAuthStorage';

function buildSessionError({ status, data }) {
	const error = new Error(data?.message || 'Sesi admin tidak dapat diperbarui.');
	error.status = status;
	error.data = data || null;
	return error;
}

/**
 * Menukar cookie perangkat HttpOnly dengan token akses baru, sehingga
 * perangkat yang sudah login tidak perlu OTP lagi saat membuka aplikasi.
 * Mengembalikan null bila perangkat tidak dikenal (wajib login + OTP).
 */
export async function refreshAdminSession() {
	const response = await fetch(`${getApiBaseUrl()}/auth/session`, {
		method: 'POST',
		credentials: 'include',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json',
		},
	});

	if (response.status === 401 || response.status === 403) {
		return null;
	}

	const contentType = response.headers.get('content-type') || '';
	const data = contentType.includes('application/json') ? await response.json() : null;

	if (!response.ok) {
		throw buildSessionError({ status: response.status, data });
	}

	if (!data?.accessToken || !data?.user) {
		throw new Error('Sesi admin tidak dapat diperbarui.');
	}

	// Samakan bentuk dengan sesi hasil login: field profil (role, name, nik,
	// siteId, mfaEnabled, ...) berada di level atas objek sesi.
	return normalizeAdminSession(data);
}

export async function revokeAdminSession() {
	const token = getStoredAdminAccessToken();
	const response = await fetch(`${getApiBaseUrl()}/auth/logout`, {
		method: 'POST',
		credentials: 'include',
		headers: {
			Accept: 'application/json',
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
	});

	return response.ok;
}

export function persistRefreshedAdminSession(session) {
	if (!session) return;
	writeStoredAdminSession(session);
	dispatchAdminSessionRefreshed(session);
}

export function expireAdminSession() {
	dispatchAdminSessionExpired();
}
