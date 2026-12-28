import { beforeEach, describe, expect, it, vi } from 'vitest';

import prisma from '../lib/prisma.js';
import { verifyAdminAccessToken } from '../lib/adminSession.js';
import requireAdminAuth from './requireAdminAuth.js';

vi.mock('../lib/prisma.js', () => ({
	default: {
		masterAdmin: {
			findUnique: vi.fn(),
		},
	},
}));

vi.mock('../lib/adminSession.js', () => ({
	verifyAdminAccessToken: vi.fn(),
}));

function makeRes() {
	return {
		statusCode: 200,
		body: null,
		status(code) {
			this.statusCode = code;
			return this;
		},
		json(body) {
			this.body = body;
			return this;
		},
	};
}

describe('requireAdminAuth', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('menolak token tanpa scope admin-access', async () => {
		verifyAdminAccessToken.mockReturnValue({ sub: '1', type: 'admin-access', tokenVersion: 0 });
		const res = makeRes();

		await requireAdminAuth({ headers: { authorization: 'Bearer token' } }, res, vi.fn());

		expect(res.statusCode).toBe(401);
		expect(res.body).toEqual({ message: 'Token tidak valid.' });
		expect(prisma.masterAdmin.findUnique).not.toHaveBeenCalled();
	});

	it('meneruskan token akses admin yang valid', async () => {
		verifyAdminAccessToken.mockReturnValue({
			sub: '1',
			type: 'admin-access',
			scope: 'admin-access',
			tokenVersion: 2,
		});
		prisma.masterAdmin.findUnique.mockResolvedValue({
			id: 1,
			role: 'admin',
			employeeId: 10,
			siteId: 2,
			tokenVersion: 2,
			employee: null,
		});
		const res = makeRes();
		const next = vi.fn();

		await requireAdminAuth({ headers: { authorization: 'Bearer token' } }, res, next);

		expect(next).toHaveBeenCalled();
		expect(res.statusCode).toBe(200);
	});

	it('menolak sesi dengan tokenVersion yang sudah tidak berlaku', async () => {
		verifyAdminAccessToken.mockReturnValue({
			sub: '1',
			type: 'admin-access',
			scope: 'admin-access',
			tokenVersion: 1,
		});
		prisma.masterAdmin.findUnique.mockResolvedValue({
			id: 1,
			role: 'admin',
			tokenVersion: 2,
			employee: null,
		});
		const res = makeRes();

		await requireAdminAuth({ headers: { authorization: 'Bearer token' } }, res, vi.fn());

		expect(res.statusCode).toBe(401);
		expect(res.body.message).toMatch(/login kembali/i);
	});
});
