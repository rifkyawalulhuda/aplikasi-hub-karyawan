import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	EMPLOYEE_LOGOUT_PENDING_KEY,
	readStoredEmployeeSession,
} from '@/services/employeeAuthStorage';
import {
	refreshEmployeeSession,
	revokeEmployeeSession,
} from '@/services/employeeSessionService';

function jsonResponse(body, { status = 200 } = {}) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
		json: async () => body,
	};
}

describe('employeeSessionService', () => {
	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn());
		window.localStorage.clear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('menukar cookie perangkat PWA dengan token akses baru tanpa Authorization', async () => {
		const session = {
			accessToken: 'new-token',
			user: { id: 9, employeeNo: 'CLC-068' },
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		};
		fetch.mockResolvedValue(jsonResponse(session));

		const result = await refreshEmployeeSession();

		expect(result).toEqual(session);
		expect(readStoredEmployeeSession()).toEqual(session);
		expect(fetch).toHaveBeenCalledWith(
			'/api/employee-auth/session',
			expect.objectContaining({ method: 'POST', credentials: 'include' }),
		);
		expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
	});

	it('mengembalikan null saat cookie perangkat tidak dikenal (401)', async () => {
		fetch.mockResolvedValue(jsonResponse({ message: 'Perangkat tidak dikenal.' }, { status: 401 }));

		await expect(refreshEmployeeSession()).resolves.toBeNull();
	});

	it('mencabut perangkat lewat logout dan membersihkan penanda pending', async () => {
		fetch.mockResolvedValue(jsonResponse({ message: 'Logout berhasil.' }));

		await expect(revokeEmployeeSession()).resolves.toBe(true);
		expect(window.localStorage.getItem(EMPLOYEE_LOGOUT_PENDING_KEY)).toBeNull();
		expect(fetch).toHaveBeenCalledWith(
			'/api/employee-auth/logout',
			expect.objectContaining({ method: 'POST', credentials: 'include' }),
		);
	});
});
