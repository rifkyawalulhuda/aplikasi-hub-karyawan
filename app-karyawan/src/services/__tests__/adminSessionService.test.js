import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshAdminSession, revokeAdminSession } from '@/services/adminSessionService';

function jsonResponse(body, { status = 200 } = {}) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
		json: async () => body,
	};
}

describe('adminSessionService', () => {
	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn());
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('menukar cookie perangkat dengan token akses baru dalam bentuk sesi datar', async () => {
		const expiresAt = new Date(Date.now() + 60_000).toISOString();
		const session = {
			accessToken: 'new-token',
			user: { id: 1, role: 'admin', name: 'Admin Uji', nik: 'ADM-01' },
			expiresAt,
		};
		fetch.mockResolvedValue(jsonResponse(session));

		const result = await refreshAdminSession();

		expect(result).toMatchObject({
			id: 1,
			role: 'admin',
			name: 'Admin Uji',
			nik: 'ADM-01',
			accessToken: 'new-token',
			expiresAt,
		});
		expect(result.user).toBeUndefined();
		expect(fetch).toHaveBeenCalledWith(
			'/api/auth/session',
			expect.objectContaining({
				method: 'POST',
				credentials: 'include',
			}),
		);
		// Bearer token saja tidak boleh dikirim untuk refresh; autentikasi
		// refresh murni dari cookie perangkat HttpOnly.
		const options = fetch.mock.calls[0][1];
		expect(options.headers.Authorization).toBeUndefined();
	});

	it('mengembalikan null saat perangkat tidak dikenal (401)', async () => {
		fetch.mockResolvedValue(jsonResponse({ message: 'Perangkat tidak dikenal.' }, { status: 401 }));

		await expect(refreshAdminSession()).resolves.toBeNull();
	});

	it('melempar error saat server bermasalah', async () => {
		fetch.mockResolvedValue(jsonResponse({ message: 'Gangguan server.' }, { status: 500 }));

		await expect(refreshAdminSession()).rejects.toMatchObject({ status: 500 });
	});

	it('melaporkan status revoke logout', async () => {
		fetch.mockResolvedValue(jsonResponse({ message: 'Logout berhasil.' }));

		await expect(revokeAdminSession()).resolves.toBe(true);
		expect(fetch).toHaveBeenCalledWith(
			'/api/auth/logout',
			expect.objectContaining({ method: 'POST', credentials: 'include' }),
		);

		fetch.mockResolvedValue(jsonResponse({ message: 'Gagal.' }, { status: 500 }));
		await expect(revokeAdminSession()).resolves.toBe(false);
	});
});
