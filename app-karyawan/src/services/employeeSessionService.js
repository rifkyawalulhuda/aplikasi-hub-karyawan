import getApiBaseUrl from './apiConfig';
import {
	clearEmployeeLogoutPending,
	dispatchEmployeeSessionExpired,
	dispatchEmployeeSessionRefreshed,
	getStoredEmployeeAccessToken,
	markEmployeeLogoutPending,
	writeStoredEmployeeSession,
} from './employeeAuthStorage';

function buildSessionError({ status, data }) {
	const error = new Error(data?.message || 'Sesi karyawan tidak dapat diperbarui.');
	error.status = status;
	error.data = data || null;
	return error;
}

/**
 * Menukar cookie perangkat HttpOnly dengan token akses karyawan baru, sehingga
 * perangkat PWA yang sudah login tidak perlu login ulang saat dibuka kembali
 * atau saat token 12 jam kedaluwarsa.
 * Mengembalikan null bila perangkat tidak dikenal (wajib login lagi).
 */
export async function refreshEmployeeSession() {
	const response = await fetch(`${getApiBaseUrl()}/employee-auth/session`, {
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
		throw new Error('Sesi karyawan tidak dapat diperbarui.');
	}

	const session = {
		accessToken: data.accessToken,
		expiresAt: data.expiresAt,
		user: data.user,
	};
	writeStoredEmployeeSession(session);
	dispatchEmployeeSessionRefreshed(session);
	return session;
}

let inFlightRefresh = null;
let refreshCooldownUntil = 0;

/**
 * Refresh bersama untuk banyak request paralel. Cooldown mencegah loop
 * request-pemicu-refresh saat cookie perangkat sudah dicabut.
 */
export async function ensureEmployeeSessionRefreshed({ force = false } = {}) {
	const now = Date.now();
	if (!force && now < refreshCooldownUntil) return null;

	if (!inFlightRefresh) {
		const startedAt = now;
		inFlightRefresh = refreshEmployeeSession()
			.catch((error) => {
				refreshCooldownUntil = startedAt + 5000;
				throw error;
			})
			.finally(() => {
				inFlightRefresh = null;
			});
	}

	return inFlightRefresh;
}

/**
 * Logout optimal: tandai pending agar bila jaringan gagal percobaan berikutnya
 * tetap mencabut cookie perangkat. Server mencabut perangkat saat ini saja.
 */
export async function revokeEmployeeSession() {
	markEmployeeLogoutPending();
	try {
		const accessToken = getStoredEmployeeAccessToken();
		const response = await fetch(`${getApiBaseUrl()}/employee-auth/logout`, {
			method: 'POST',
			credentials: 'include',
			headers: {
				'Content-Type': 'application/json',
				Accept: 'application/json',
				...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
			},
		});
		if (!response.ok) return false;
		clearEmployeeLogoutPending();
		return true;
	} catch {
		return false;
	}
}

export function expireEmployeeSession() {
	dispatchEmployeeSessionExpired();
}
