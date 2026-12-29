/* eslint-disable import/first */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/prisma.js', () => ({
	default: {
		employee: {
			findFirst: vi.fn(),
		},
		masterAdmin: {
			create: vi.fn(),
			findFirst: vi.fn(),
			findMany: vi.fn(),
			findUnique: vi.fn(),
			count: vi.fn(),
			delete: vi.fn(),
			update: vi.fn(),
		},
		masterSite: {
			findUnique: vi.fn(),
		},
		$transaction: vi.fn(),
	},
}));

vi.mock('../../lib/mfaGuards.js', () => ({
	getRequestMeta: vi.fn(() => ({ ipAddress: null, userAgent: null })),
	handleMfaRouteError: vi.fn(() => null),
	requireActorMfa: vi.fn(),
}));

vi.mock('../../lib/mfaEmail.js', () => ({
	sendMfaSecurityNotification: vi.fn(),
}));

vi.mock('../../lib/password.js', () => ({
	hashPassword: vi.fn(async () => 'hashed-password'),
}));

import prisma from '../../lib/prisma.js';
import router from '../admins.js';

function getRouteHandler(method, path) {
	const layer = router.stack.find((item) => item.route && item.route.path === path && item.route.methods[method]);
	if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);

	const wrappedHandler = layer.route.stack[layer.route.stack.length - 1].handle;

	return async (req, res) => {
		let caughtError = null;
		const next = (error) => {
			caughtError = error;
		};

		wrappedHandler(req, res, next);
		await new Promise((resolve) => {
			setImmediate(resolve);
		});

		if (caughtError) throw caughtError;
	};
}

function createMockRes() {
	return {
		statusCode: 200,
		jsonData: null,
		sent: false,
		status: vi.fn(function status(code) {
			this.statusCode = code;
			return this;
		}),
		json: vi.fn(function json(data) {
			this.jsonData = data;
			return this;
		}),
		send: vi.fn(function send() {
			this.sent = true;
			return this;
		}),
	};
}

function createMockReq(overrides = {}) {
	return {
		admin: { id: 1, role: 'super_admin' },
		body: {},
		params: {},
		...overrides,
	};
}

function superAdminRecord(overrides = {}) {
	return {
		id: 10,
		employeeId: null,
		fullName: 'Super Admin',
		employeeNo: 'CLC000',
		email: 'super@local.test',
		password: 'stored-password',
		role: 'super_admin',
		siteId: null,
		site: null,
		mfaEnabled: true,
		mfaEnrolledAt: null,
		mfaRecoveryRequired: false,
		mfaGraceStartedAt: null,
		...overrides,
	};
}

describe('Master Admin route super_admin separation', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('creates a standalone super_admin without employeeId', async () => {
		prisma.masterAdmin.findFirst.mockResolvedValue(null);
		prisma.employee.findFirst.mockResolvedValue(null);
		prisma.masterAdmin.create.mockResolvedValue(superAdminRecord());

		const req = createMockReq({
			body: {
				role: 'super_admin',
				fullName: 'Super Admin',
				employeeNo: 'clc000',
				email: 'super@local.test',
				password: 'secret123',
			},
		});
		const res = createMockRes();

		await getRouteHandler('post', '/')(req, res);

		expect(prisma.masterAdmin.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					employeeId: null,
					employeeNo: 'CLC000',
					fullName: 'Super Admin',
					role: 'super_admin',
					siteId: null,
				}),
			}),
		);
		expect(res.status).toHaveBeenCalledWith(201);
		expect(res.jsonData).toMatchObject({
			id: 10,
			employeeId: null,
			employeeNo: 'CLC000',
			role: 'super_admin',
		});
	});

	it('rejects a super_admin NIK that matches an employee NIK', async () => {
		prisma.masterAdmin.findFirst.mockResolvedValue(null);
		prisma.employee.findFirst.mockResolvedValue({ id: 20, employeeNo: 'CLC001' });

		const req = createMockReq({
			body: {
				role: 'super_admin',
				fullName: 'Super Admin',
				employeeNo: 'CLC001',
				email: 'super@local.test',
				password: 'secret123',
			},
		});

		await expect(getRouteHandler('post', '/')(req, createMockRes())).rejects.toMatchObject({
			statusCode: 409,
		});
		expect(prisma.masterAdmin.create).not.toHaveBeenCalled();
	});

	it('rejects a super_admin NIK that duplicates another super_admin', async () => {
		prisma.masterAdmin.findFirst.mockResolvedValue(superAdminRecord());
		prisma.employee.findFirst.mockResolvedValue(null);

		const req = createMockReq({
			body: {
				role: 'super_admin',
				fullName: 'Super Admin 2',
				employeeNo: 'CLC000',
				email: 'super2@local.test',
				password: 'secret123',
			},
		});

		await expect(getRouteHandler('post', '/')(req, createMockRes())).rejects.toMatchObject({
			statusCode: 409,
		});
	});

	it('does not allow role changes after the account is created', async () => {
		prisma.masterAdmin.findUnique.mockResolvedValue(superAdminRecord());

		const req = createMockReq({
			params: { id: '10' },
			body: {
				role: 'admin',
				employeeId: 20,
				siteId: 1,
			},
		});

		await expect(getRouteHandler('put', '/:id')(req, createMockRes())).rejects.toMatchObject({
			statusCode: 400,
		});
		expect(prisma.masterAdmin.update).not.toHaveBeenCalled();
	});

	it('prevents deleting the last super_admin', async () => {
		prisma.masterAdmin.findUnique.mockResolvedValue(superAdminRecord());
		prisma.masterAdmin.count.mockResolvedValue(1);

		const req = createMockReq({ params: { id: '10' } });
		const res = createMockRes();

		await getRouteHandler('delete', '/:id')(req, res);

		expect(res.status).toHaveBeenCalledWith(400);
		expect(res.json).toHaveBeenCalledWith({ message: 'Super Admin terakhir tidak dapat dihapus.' });
		expect(prisma.masterAdmin.delete).not.toHaveBeenCalled();
	});

	it('prevents deleting your own account', async () => {
		const req = createMockReq({ admin: { id: 10, role: 'super_admin' }, params: { id: '10' } });
		const res = createMockRes();

		await getRouteHandler('delete', '/:id')(req, res);

		expect(res.status).toHaveBeenCalledWith(400);
		expect(res.json).toHaveBeenCalledWith({ message: 'Tidak dapat menghapus akun sendiri.' });
		expect(prisma.masterAdmin.findUnique).not.toHaveBeenCalled();
	});
});
