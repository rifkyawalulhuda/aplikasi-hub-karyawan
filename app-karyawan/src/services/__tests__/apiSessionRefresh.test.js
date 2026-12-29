import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	ADMIN_AUTH_STORAGE_KEY,
	ADMIN_SESSION_EXPIRED_EVENT,
	readStoredAdminSession,
	writeStoredAdminSession,
} from '@/services/adminAuthStorage';

function jsonResponse(body, { status = 200 } = {}) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
		json: async () => body,
		text: async () => JSON.stringify(body),
	};
}

const oldSession = {
	accessToken: 'old-token',
	user: { id: 1, role: 'admin' },
	expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

const newSession = {
	accessToken: 'new-token',
	user: { id: 1, role: 'admin' },
	expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
};

describe('apiRequest auto-refresh sesi perangkat', () => {
	beforeEach(() => {
		vi.resetModules();
		window.localStorage.clear();
		writeStoredAdminSession(oldSession);
		vi.stubGlobal('fetch', vi.fn());
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		window.localStorage.clear();
	});

	it('me-refresh token lewat cookie perangkat lalu mengulang request', async () => {
		const { default: apiRequest } = await import('@/services/api');
		fetch
			.mockResolvedValueOnce(jsonResponse({ message: 'Token kedaluwarsa.' }, { status: 401 }))
			.mockResolvedValueOnce(jsonResponse(newSession))
			.mockResolvedValueOnce(jsonResponse({ ok: true }));

		const result = await apiRequest('/dashboard');

		expect(result).toEqual({ ok: true });
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(fetch.mock.calls[1][0]).toBe('/api/auth/session');
		expect(fetch.mock.calls[1][1].credentials).toBe('include');
		expect(fetch.mock.calls[2][1].headers.Authorization).toBe('Bearer new-token');
		expect(readStoredAdminSession().accessToken).toBe('new-token');
	});

	it('menandai sesi kedaluwarsa bila perangkat tidak lagi tepercaya', async () => {
		const { default: apiRequest } = await import('@/services/api');
		const expiredListener = vi.fn();
		window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, expiredListener);

		fetch
			.mockResolvedValueOnce(jsonResponse({ message: 'Token kedaluwarsa.' }, { status: 401 }))
			.mockResolvedValueOnce(jsonResponse({ message: 'Perangkat tidak dikenal.' }, { status: 401 }));

		await expect(apiRequest('/dashboard')).rejects.toMatchObject({ status: 401 });
		expect(expiredListener).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledTimes(2);

		window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, expiredListener);
	});

	it('tidak memaksa logout saat refresh gagal karena gangguan jaringan', async () => {
		const { default: apiRequest } = await import('@/services/api');
		const expiredListener = vi.fn();
		window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, expiredListener);

		fetch
			.mockResolvedValueOnce(jsonResponse({ message: 'Token kedaluwarsa.' }, { status: 401 }))
			.mockRejectedValueOnce(new TypeError('Failed to fetch'));

		await expect(apiRequest('/dashboard')).rejects.toMatchObject({ status: 401 });
		expect(expiredListener).not.toHaveBeenCalled();
		expect(window.localStorage.getItem(ADMIN_AUTH_STORAGE_KEY)).toBeTruthy();

		window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, expiredListener);
	});
});
