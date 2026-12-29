import { authenticator } from 'otplib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	admin: null,
	challenge: null,
	backupCodes: [],
	otps: [],
	audits: [],
	challengeUpdateCount: 1,
}));

function futureDate(minutes = 10) {
	return new Date(Date.now() + minutes * 60 * 1000);
}

const prismaMock = vi.hoisted(() => {
	const tx = {
		$queryRaw: vi.fn(async () => []),
		masterAdmin: {
			findUnique: vi.fn(async () => (state.admin ? { ...state.admin } : null)),
			update: vi.fn(async ({ data }) => {
				for (const [key, value] of Object.entries(data)) {
					if (value && typeof value === 'object' && 'increment' in value) {
						state.admin[key] = (state.admin[key] ?? 0) + value.increment;
					} else {
						state.admin[key] = value;
					}
				}
				return { ...state.admin };
			}),
			updateMany: vi.fn(async ({ where, data }) => {
				if (where?.OR) {
					const last = state.admin.mfaLastUsedTimeStep;
					const target = data.mfaLastUsedTimeStep;
					const matches = last === null || last === undefined || last < target;
					if (!matches) return { count: 0 };
				}
				Object.assign(state.admin, data);
				return { count: 1 };
			}),
		},
		adminMfaChallenge: {
			findUnique: vi.fn(async ({ where }) => {
				if (!state.challenge || state.challenge.id !== where.id) return null;
				return { ...state.challenge };
			}),
			updateMany: vi.fn(async ({ where, data }) => {
				if (state.challengeUpdateCount === 0) return { count: 0 };
				if (!state.challenge || state.challenge.id !== where.id) return { count: 0 };
				if (where.type && state.challenge.type !== where.type) return { count: 0 };
				if (where.consumedAt === null && state.challenge.consumedAt) return { count: 0 };
				if (where.expiresAt?.gt && state.challenge.expiresAt.getTime() <= where.expiresAt.gt.getTime()) {
					return { count: 0 };
				}
				Object.assign(state.challenge, data);
				return { count: 1 };
			}),
		},
		adminMfaBackupCode: {
			findFirst: vi.fn(
				async ({ where }) =>
					state.backupCodes.find(
						(item) =>
							item.adminId === where.adminId &&
							item.lookupHash === where.lookupHash &&
							(where.usedAt === null ? !item.usedAt : true),
					) || null,
			),
			updateMany: vi.fn(async ({ where, data }) => {
				let count = 0;
				for (const item of state.backupCodes) {
					if (item.id === where.id && !item.usedAt) {
						Object.assign(item, data);
						count += 1;
					}
				}
				return { count };
			}),
			deleteMany: vi.fn(async () => {
				state.backupCodes = [];
				return { count: 0 };
			}),
			createMany: vi.fn(async ({ data }) => {
				for (const record of data) {
					state.backupCodes.push({ id: state.backupCodes.length + 1, ...record, usedAt: null });
				}
				return { count: data.length };
			}),
		},
		adminMfaEmailOtp: {
			findFirst: vi.fn(async ({ where }) => {
				const list = state.otps
					.filter((o) => o.adminId === where.adminId && (where.consumedAt === null ? !o.consumedAt : true))
					.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
				return list[0] || null;
			}),
			create: vi.fn(async ({ data }) => {
				state.otps.push({ ...data, consumedAt: null, createdAt: new Date() });
				return data;
			}),
			updateMany: vi.fn(async ({ where, data }) => {
				let count = 0;
				for (const otp of state.otps) {
					if (where.adminId !== undefined && otp.adminId !== where.adminId) continue;
					if (where.id !== undefined && otp.id !== where.id) continue;
					if (where.consumedAt === null && otp.consumedAt) continue;
					Object.assign(otp, data);
					count += 1;
				}
				return { count };
			}),
			deleteMany: vi.fn(async () => {
				state.otps = [];
				return { count: 0 };
			}),
		},
		adminMfaAuditLog: {
			create: vi.fn(async ({ data }) => {
				state.audits.push(data);
				return data;
			}),
		},
	};
	tx.$transaction = vi.fn(async (callback) => callback(tx));
	return tx;
});

vi.mock('./prisma.js', () => ({ default: prismaMock }));

const mfa = await import('./mfa.js');
const { decryptMfaSecret, encryptMfaSecret } = await import('./mfaCrypto.js');

const TEST_KEY = Buffer.alloc(32, 5).toString('base64');

function setAdmin(overrides = {}) {
	state.admin = {
		id: 1,
		employeeId: 10,
		role: 'admin',
		siteId: 1,
		tokenVersion: 1,
		mfaEnabled: true,
		mfaSecretEncrypted: null,
		mfaPendingSecretEncrypted: null,
		mfaPendingSecretExpiresAt: null,
		mfaEnrolledAt: null,
		mfaGraceStartedAt: null,
		mfaLastUsedTimeStep: null,
		mfaFailedAttempts: 0,
		mfaFailedWindowStartedAt: null,
		mfaLockedUntil: null,
		mfaRecoveryRequired: false,
		mfaRecoveryEmailVerifiedAt: null,
		mfaEmailOtpLastSentAt: null,
		mfaEmailOtpWindowStartedAt: null,
		mfaEmailOtpWindowCount: 0,
		mfaEmailOtpDailyWindowStartedAt: null,
		mfaEmailOtpDailyCount: 0,
		employee: { id: 10, employeeNo: 'EMP001', fullName: 'Admin Satu', email: 'admin@example.com' },
		site: { id: 1, name: 'Site A' },
		...overrides,
	};
}

function totpFor(secret, now) {
	return authenticator.clone({ epoch: now.getTime() }).generate(secret);
}

describe('MFA core', () => {
	beforeEach(() => {
		process.env.MFA_ENCRYPTION_KEY = TEST_KEY;
		process.env.ADMIN_AUTH_SECRET = 'test-admin-secret';
		state.challenge = {
			id: 'ch-1',
			adminId: 1,
			type: 'challenge',
			consumedAt: null,
			expiresAt: futureDate(5),
		};
		state.challengeUpdateCount = 1;
		state.backupCodes = [];
		state.otps = [];
		state.audits = [];
		setAdmin();
		vi.clearAllMocks();
	});

	it('computes grace period only for non-enabled admins within 7 days', () => {
		const started = new Date('2026-01-01T00:00:00.000Z');
		expect(mfa.isMfaGraceActive({ mfaGraceStartedAt: started }, new Date('2026-01-02T00:00:00.000Z'))).toBe(true);
		expect(mfa.isMfaGraceActive({ mfaGraceStartedAt: started }, new Date('2026-01-09T00:00:00.000Z'))).toBe(false);
		expect(mfa.getGraceEndsAt({ mfaEnabled: true, mfaGraceStartedAt: started })).toBeNull();
		expect(mfa.getGraceEndsAt({ mfaGraceStartedAt: null })).toBeNull();
		expect(mfa.computeGraceEndsAt({ mfaGraceStartedAt: started })?.toISOString()).toBe('2026-01-08T00:00:00.000Z');
	});

	it('generates 10 scrypt-hashed backup code records without plaintext', async () => {
		const { plainCodes, records } = await mfa.generateBackupCodeRecords(1);
		expect(plainCodes).toHaveLength(10);
		expect(records).toHaveLength(10);
		expect(new Set(records.map((r) => r.lookupHash)).size).toBe(10);
		for (const record of records) {
			expect(record.codeHash).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
			expect(record.codeHash).not.toContain(mfa.normalizeBackupCode(plainCodes[0]));
		}
	});

	it('generates setup data with encrypted pending secret and otpauth uri', async () => {
		setAdmin({ mfaEnabled: false });
		const data = await mfa.generateMfaSetupData(state.admin, { mode: 'initial' });
		expect(data.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
		expect(data.otpauthUri).toContain('Hub%20Karyawan%20Admin');
		expect(data.manualKey).toMatch(/^[A-Z2-7]+$/);
		expect(data.qrDataUrl).toMatch(/^data:image\/png;base64,/);
		expect(state.admin.mfaPendingSecretEncrypted).not.toContain(data.manualKey);
		expect(decryptMfaSecret(state.admin.mfaPendingSecretEncrypted, { adminId: 1, field: 'pending' })).toBe(
			data.manualKey,
		);
		expect(state.admin.mfaPendingSecretExpiresAt.getTime()).toBeGreaterThan(Date.now());
	});

	it('menolak setup MFA bila email admin belum diisi', async () => {
		setAdmin({ mfaEnabled: false, employee: { id: 10, employeeNo: 'EMP001', email: '' } });

		await expect(mfa.generateMfaSetupData(state.admin, { mode: 'initial' })).rejects.toMatchObject({
			code: 'MFA_EMAIL_REQUIRED',
			statusCode: 403,
		});
	});

	it('verifies TOTP once (replay protection) and resets failures on success', async () => {
		const secret = authenticator.generateSecret();
		const now = new Date();
		setAdmin({
			mfaSecretEncrypted: encryptMfaSecret(secret, { adminId: 1, field: 'secret' }),
			mfaFailedAttempts: 2,
			mfaFailedWindowStartedAt: new Date(now.getTime() - 60000),
		});
		const token = totpFor(secret, now);

		const first = await mfa.verifyMfaCode({
			adminId: 1,
			method: 'totp',
			code: token,
			consumeChallengeId: 'ch-1',
			challengeType: 'challenge',
			now,
		});
		expect(first.ok).toBe(true);
		expect(first.admin.mfaFailedAttempts).toBe(0);
		expect(state.challenge.consumedAt).toBeTruthy();

		// Token yang sama tidak boleh dipakai ulang (replay).
		state.challenge.consumedAt = null;
		const replay = await mfa.verifyMfaCode({
			adminId: 1,
			method: 'totp',
			code: token,
			consumeChallengeId: 'ch-1',
			challengeType: 'challenge',
			now,
		});
		expect(replay.ok).toBe(false);
		expect(replay.reason).toBe('invalid');
		expect(state.admin.mfaFailedAttempts).toBe(1);
	});

	it('rejects an invalid TOTP and records one failed attempt', async () => {
		const secret = authenticator.generateSecret();
		const now = new Date();
		setAdmin({
			mfaSecretEncrypted: encryptMfaSecret(secret, { adminId: 1, field: 'secret' }),
			mfaFailedAttempts: 0,
			mfaFailedWindowStartedAt: null,
		});
		const current = totpFor(secret, now);
		const invalidCode = current === '000000' ? '111111' : '000000';

		const result = await mfa.verifyMfaCode({
			adminId: 1,
			method: 'totp',
			code: invalidCode,
			consumeChallengeId: 'ch-1',
			challengeType: 'challenge',
			now,
		});

		expect(result.ok).toBe(false);
		expect(result.reason).toBe('invalid');
		expect(state.admin.mfaFailedAttempts).toBe(1);
		expect(state.challenge.consumedAt).toBeNull();
	});

	it('menolak email OTP yang sudah kedaluwarsa', async () => {
		const now = new Date();
		state.challenge = {
			id: 'ch-1',
			adminId: 1,
			type: 'setup_recovery',
			consumedAt: null,
			expiresAt: futureDate(30),
		};
		const request = await mfa.requestEmailOtp({
			adminId: 1,
			challengeId: 'ch-1',
			challengeType: 'setup_recovery',
			now,
		});
		expect(request.ok).toBe(true);

		const expiredAt = new Date(now.getTime() + 11 * 60 * 1000);
		const verify = await mfa.verifyEmailOtp({
			adminId: 1,
			challengeId: 'ch-1',
			challengeType: 'setup_recovery',
			code: request.code,
			now: expiredAt,
		});
		expect(verify.ok).toBe(false);
		expect(state.otps[0].consumedAt).toBeNull();
	});

	it('accepts a backup code once and rejects reuse', async () => {
		const { plainCodes, records } = await mfa.generateBackupCodeRecords(1);
		state.backupCodes = records.map((record, index) => ({ id: index + 1, ...record, usedAt: null }));
		setAdmin({ mfaSecretEncrypted: encryptMfaSecret('dummy-secret', { adminId: 1, field: 'secret' }) });

		const first = await mfa.verifyMfaCode({
			adminId: 1,
			method: 'backup_code',
			code: plainCodes[0],
			now: new Date(),
		});
		expect(first.ok).toBe(true);
		expect(state.backupCodes[0].usedAt).toBeTruthy();

		const second = await mfa.verifyMfaCode({
			adminId: 1,
			method: 'backup_code',
			code: plainCodes[0],
			now: new Date(),
		});
		expect(second.ok).toBe(false);
		expect(second.reason).toBe('invalid');
	});

	it('requests an email OTP respecting cooldown and verifies it as single-use recovery', async () => {
		const now = new Date();
		setAdmin({ mfaEmailOtpLastSentAt: new Date(now.getTime() - 10_000) });
		const tooSoon = await mfa.requestEmailOtp({
			adminId: 1,
			challengeId: 'ch-1',
			challengeType: 'challenge',
			now,
		});
		expect(tooSoon.ok).toBe(false);
		expect(tooSoon.reason).toBe('rate_limited');

		state.challenge = {
			id: 'ch-1',
			adminId: 1,
			type: 'setup_recovery',
			consumedAt: null,
			expiresAt: futureDate(10),
		};
		const later = new Date(now.getTime() + 60_000);
		const request = await mfa.requestEmailOtp({
			adminId: 1,
			challengeId: 'ch-1',
			challengeType: 'setup_recovery',
			now: later,
		});
		expect(request.ok).toBe(true);
		expect(request.code).toMatch(/^\d{6}$/);
		expect(state.otps[0].codeHash).not.toContain(request.code);
		expect(state.otps[0].codeHash.length).toBeLessThanOrEqual(128);

		const verify = await mfa.verifyEmailOtp({
			adminId: 1,
			challengeId: 'ch-1',
			challengeType: 'setup_recovery',
			code: request.code,
			now: later,
		});
		expect(verify.ok).toBe(true);
		expect(state.admin.mfaRecoveryRequired).toBe(true);
		expect(state.challenge.consumedAt).toBeTruthy();
		expect(state.otps[0].consumedAt).toBeTruthy();

		const reuse = await mfa.verifyEmailOtp({
			adminId: 1,
			challengeId: null,
			challengeType: 'setup_recovery',
			code: request.code,
			now: later,
		});
		expect(reuse.ok).toBe(false);
	});

	it('locks account after 5 failures within the window and rejects during lockout', async () => {
		const now = new Date();
		setAdmin({
			mfaFailedAttempts: 4,
			mfaFailedWindowStartedAt: new Date(now.getTime() - 60_000),
		});
		setAdmin({
			...state.admin,
			mfaFailedAttempts: 4,
			mfaFailedWindowStartedAt: new Date(now.getTime() - 60_000),
			mfaEnabled: true,
		});
		state.otps = [];
		const result = await mfa.verifyEmailOtp({
			adminId: 1,
			challengeId: null,
			challengeType: 'challenge',
			code: '000000',
			now,
		});
		expect(result.ok).toBe(false);
		expect(result.reason).toBe('locked');
		expect(state.admin.mfaLockedUntil.getTime()).toBeGreaterThan(now.getTime());
		expect(state.audits.some((a) => a.action === 'LOCKOUT')).toBe(true);

		const stateLocked = mfa.getLockoutState(state.admin, now);
		expect(stateLocked.locked).toBe(true);
		expect(stateLocked.retryAfterSeconds).toBeGreaterThan(0);
	});

	it('confirms setup, stores encrypted secret, rotates backup codes and increments tokenVersion', async () => {
		const now = new Date();
		setAdmin({ mfaEnabled: false });
		state.challenge = {
			id: 'setup-1',
			adminId: 1,
			type: 'setup_initial',
			consumedAt: null,
			expiresAt: futureDate(10),
		};
		const setup = await mfa.generateMfaSetupData(state.admin, { mode: 'initial', now });
		const code = totpFor(setup.manualKey, now);
		const result = await mfa.confirmMfaSetup({
			adminId: 1,
			challengeId: 'setup-1',
			challengeType: 'setup_initial',
			code,
			now,
		});
		expect(result.ok).toBe(true);
		expect(result.backupCodes).toHaveLength(10);
		expect(result.admin.mfaEnabled).toBe(true);
		expect(result.admin.mfaPendingSecretEncrypted).toBeNull();
		expect(result.admin.tokenVersion).toBe(2);
		expect(result.admin.mfaLastUsedTimeStep).not.toBeNull();
		expect(decryptMfaSecret(result.admin.mfaSecretEncrypted, { adminId: 1, field: 'secret' })).toBe(
			setup.manualKey,
		);
		expect(state.audits.some((a) => a.action === 'ENROLL')).toBe(true);
	});
});
