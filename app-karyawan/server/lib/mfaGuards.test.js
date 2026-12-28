import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock, verifyAdminCodeOrThrow } = vi.hoisted(() => {
	const verify = vi.fn(async () => ({ id: 1, mfaEnabled: true }));
	return {
		prismaMock: {
			masterAdmin: {
				findUnique: vi.fn(async () => ({ id: 1, mfaEnabled: true, role: 'super_admin' })),
			},
		},
		verifyAdminCodeOrThrow: verify,
	};
});

vi.mock('./prisma.js', () => ({ default: prismaMock }));
vi.mock('./mfa.js', () => ({ verifyAdminCodeOrThrow }));

const { handleMfaRouteError, requireActorMfa } = await import('./mfaGuards.js');
const { MfaError } = await import('./mfaCrypto.js');

function makeReq(overrides = {}) {
	return {
		admin: { id: 1, role: 'super_admin' },
		headers: { 'user-agent': 'vitest-agent', 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
		ip: '127.0.0.1',
		socket: { remoteAddress: '127.0.0.1' },
		body: {},
		...overrides,
	};
}

function makeRes() {
	return {
		statusCode: 200,
		headers: {},
		body: null,
		setHeader(key, value) {
			this.headers[key] = value;
		},
		status(code) {
			this.statusCode = code;
			return this;
		},
		json(payload) {
			this.body = payload;
			return this;
		},
	};
}

describe('mfaGuards.requireActorMfa', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		prismaMock.masterAdmin.findUnique.mockResolvedValue({ id: 1, mfaEnabled: true, role: 'super_admin' });
		verifyAdminCodeOrThrow.mockResolvedValue({ id: 1, mfaEnabled: true });
	});

	it('requires method and code', async () => {
		await expect(requireActorMfa({ req: makeReq() })).rejects.toMatchObject({ code: 'MFA_VERIFICATION_REQUIRED' });
		expect(verifyAdminCodeOrThrow).not.toHaveBeenCalled();
	});

	it('validates code format before verification', async () => {
		await expect(
			requireActorMfa({ req: makeReq(), method: 'totp', code: '12ab' }),
		).rejects.toMatchObject({ code: 'MFA_CODE_FORMAT' });
		await expect(
			requireActorMfa({ req: makeReq(), method: 'backup_code', code: 'NOT-VALID' }),
		).rejects.toMatchObject({ code: 'MFA_CODE_FORMAT' });
		expect(verifyAdminCodeOrThrow).not.toHaveBeenCalled();
	});

	it('rejects actor without MFA enabled', async () => {
		prismaMock.masterAdmin.findUnique.mockResolvedValueOnce({ id: 1, mfaEnabled: false });
		await expect(
			requireActorMfa({ req: makeReq(), method: 'totp', code: '123456' }),
		).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
	});

	it('verifies actor code with request metadata and action', async () => {
		const actor = await requireActorMfa({
			req: makeReq(),
			method: 'totp',
			code: '123456',
			action: 'REAUTH_FAIL',
		});
		expect(actor).toEqual({ id: 1, mfaEnabled: true });
		expect(verifyAdminCodeOrThrow).toHaveBeenCalledWith({
			adminId: 1,
			method: 'totp',
			code: '123456',
			action: 'REAUTH_FAIL',
			ipAddress: '203.0.113.9',
			userAgent: 'vitest-agent',
			now: expect.any(Date),
		});
	});
});

describe('mfaGuards.handleMfaRouteError', () => {
	it('maps locked errors to 429 with Retry-After', () => {
		const res = makeRes();
		const result = handleMfaRouteError(
			new MfaError('Terlalu banyak percobaan.', {
				statusCode: 429,
				code: 'MFA_LOCKED',
				retryAfterSeconds: 300,
			}),
			res,
		);
		expect(result).toBe(res);
		expect(res.statusCode).toBe(429);
		expect(res.headers['Retry-After']).toBe('300');
		expect(res.body).toMatchObject({ retryAfterSeconds: 300 });
	});

	it('returns null for non-MFA errors', () => {
		expect(handleMfaRouteError(new Error('boom'), makeRes())).toBeNull();
	});
});
