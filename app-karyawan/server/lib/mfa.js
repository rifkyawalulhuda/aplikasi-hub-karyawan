import crypto from 'crypto';
import { promisify } from 'util';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';

import { createAdminAccessToken } from './adminSession.js';
import {
	MfaError,
	decryptMfaSecret,
	encryptMfaSecret,
	getMfaEncryptionKey,
	mfaHmacHex,
	signMfaToken,
	verifyMfaToken,
} from './mfaCrypto.js';
import { formatRetryAfter } from './formatRetryAfter.js';
import prisma from './prisma.js';
import { getAdminEmail, getAdminNik } from './adminIdentity.js';
import { verifyPassword } from './password.js';

const scryptAsync = promisify(crypto.scrypt);
const BACKUP_CODE_SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };

function scryptBackupCode(value, salt) {
	return scryptAsync(value, salt, 64, BACKUP_CODE_SCRYPT_OPTIONS);
}

const MFA_ROLES = new Set(['admin', 'super_admin']);
const CHALLENGE_TTL_SECONDS = 5 * 60;
const SETUP_TTL_SECONDS = 15 * 60;
const GRACE_PERIOD_DAYS = 7;
const GRACE_PERIOD_MS = GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000;
const EMAIL_OTP_TTL_MS = 10 * 60 * 1000;
const EMAIL_OTP_COOLDOWN_MS = 60 * 1000;
const EMAIL_OTP_WINDOW_MS = 15 * 60 * 1000;
const EMAIL_OTP_WINDOW_MAX = 3;
const EMAIL_OTP_DAILY_MS = 24 * 60 * 60 * 1000;
const EMAIL_OTP_DAILY_MAX = 10;
const FAILED_WINDOW_MS = 15 * 60 * 1000;
const FAILED_MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const TOTP_TOLERANCE_STEPS = 1;
const BACKUP_CODE_COUNT = 10;
const BACKUP_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

class ChallengeConsumptionError extends Error {
	constructor() {
		super('MFA challenge tidak dapat dikonsumsi.');
		this.name = 'ChallengeConsumptionError';
	}
}

function isMfaRole(role) {
	return MFA_ROLES.has(role);
}

function normalizeString(value = '') {
	return String(value).trim();
}

function getLockoutState(admin, now = new Date()) {
	if (admin.mfaLockedUntil && admin.mfaLockedUntil.getTime() > now.getTime()) {
		return {
			locked: true,
			retryAfterSeconds: Math.max(1, Math.ceil((admin.mfaLockedUntil.getTime() - now.getTime()) / 1000)),
		};
	}
	return { locked: false, retryAfterSeconds: 0 };
}

function getGraceEndsAt(admin) {
	if (!admin || admin.mfaEnabled || !admin.mfaGraceStartedAt) return null;
	return new Date(admin.mfaGraceStartedAt.getTime() + GRACE_PERIOD_MS);
}

function isMfaGraceActive(admin, now = new Date()) {
	const endsAt = getGraceEndsAt(admin);
	return Boolean(endsAt && now.getTime() < endsAt.getTime());
}

function computeGraceEndsAt(admin) {
	return getGraceEndsAt(admin);
}

async function ensureGraceStarted({ adminId, now = new Date() }) {
	return prisma.$transaction(async (tx) => {
		await lockAdminRow(tx, adminId);
		const admin = await tx.masterAdmin.findUnique({
			where: { id: adminId },
			include: { employee: true, site: true },
		});
		if (!admin) throw Object.assign(new Error('Admin tidak ditemukan.'), { statusCode: 404 });
		if (admin.mfaGraceStartedAt || admin.mfaEnabled) return admin;

		return tx.masterAdmin.update({
			where: { id: adminId },
			data: { mfaGraceStartedAt: now },
			include: { employee: true, site: true },
		});
	});
}

async function writeAudit(
	tx,
	{ actorAdminId = null, targetAdminId = null, action, ipAddress = null, userAgent = null },
) {
	await tx.adminMfaAuditLog.create({
		data: {
			actorAdminId,
			targetAdminId,
			action,
			ipAddress,
			userAgent,
		},
	});
}

async function lockAdminRow(tx, adminId) {
	await tx.$queryRaw`SELECT "id" FROM "master_admins" WHERE "id" = ${adminId} FOR UPDATE`;
}

function buildFailureUpdate(admin, now) {
	const windowStart = admin.mfaFailedWindowStartedAt;
	const windowActive = windowStart && now.getTime() - windowStart.getTime() <= FAILED_WINDOW_MS;

	let attempts;
	let nextWindowStart;

	if (!windowActive) {
		attempts = 1;
		nextWindowStart = now;
	} else {
		attempts = (admin.mfaFailedAttempts || 0) + 1;
		nextWindowStart = windowStart;
	}

	const locked = attempts >= FAILED_MAX_ATTEMPTS;
	const lockedUntil = locked ? new Date(now.getTime() + LOCKOUT_MS) : null;
	const retryAfterSeconds = locked ? Math.ceil(LOCKOUT_MS / 1000) : 0;

	return {
		attempts,
		locked,
		lockedUntil,
		retryAfterSeconds,
		data: {
			mfaFailedAttempts: attempts,
			mfaFailedWindowStartedAt: nextWindowStart,
			mfaLockedUntil: lockedUntil,
		},
	};
}

function successResetData(extra = {}) {
	return {
		mfaFailedAttempts: 0,
		mfaFailedWindowStartedAt: null,
		mfaLockedUntil: null,
		...extra,
	};
}

function totpStepAt(now) {
	return Math.floor(now.getTime() / 1000 / 30);
}

function verifyTotpToken(secret, token, now) {
	try {
		const check = authenticator.clone({
			secret,
			window: TOTP_TOLERANCE_STEPS,
			epoch: now.getTime(),
		});
		const delta = check.checkDelta(token, secret);
		if (delta === null || typeof delta !== 'number') return false;
		return { step: totpStepAt(now) + delta };
	} catch {
		return false;
	}
}

function normalizeBackupCode(code) {
	return normalizeString(code).replace(/[\s-]/g, '').toUpperCase();
}

function generateBackupCode() {
	const bytes = crypto.randomBytes(12);
	let raw = '';
	for (let i = 0; i < 12; i += 1) {
		raw += BACKUP_CODE_ALPHABET[bytes[i] % BACKUP_CODE_ALPHABET.length];
	}
	return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function backupLookupHash(adminId, code) {
	return mfaHmacHex('backup-lookup', `${adminId}:${normalizeBackupCode(code)}`);
}

async function verifyBackupCodeHash(codeHash, code) {
	const [salt, storedHash] = String(codeHash || '').split(':');
	if (!salt || !storedHash) return false;

	try {
		const derived = await scryptBackupCode(normalizeBackupCode(code), salt);
		const stored = Buffer.from(storedHash, 'hex');
		if (derived.length !== stored.length) return false;
		return crypto.timingSafeEqual(derived, stored);
	} catch {
		return false;
	}
}

function generateEmailOtpCode() {
	return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function emailOtpHash(adminId, otpId, code) {
	return `${otpId}:${mfaHmacHex('email-otp', `${adminId}:${otpId}:${String(code).trim()}`)}`;
}

function verifyEmailOtpHash(adminId, otpId, code, storedHash) {
	const [storedId, hash] = String(storedHash || '').split(':');
	if (!storedId || !hash || storedId !== otpId) return false;
	const expected = mfaHmacHex('email-otp', `${adminId}:${otpId}:${String(code).trim()}`);
	const a = Buffer.from(hash, 'hex');
	const b = Buffer.from(expected, 'hex');
	if (a.length !== b.length) return false;
	return crypto.timingSafeEqual(a, b);
}

async function generateBackupCodeRecords(adminId) {
	const records = [];
	const plainCodes = [];
	for (let i = 0; i < BACKUP_CODE_COUNT; i += 1) {
		const code = generateBackupCode();
		const plain = normalizeBackupCode(code);
		const salt = crypto.randomBytes(16).toString('hex');
		const derived = await scryptBackupCode(plain, salt);
		plainCodes.push(code);
		records.push({
			adminId,
			lookupHash: backupLookupHash(adminId, code),
			codeHash: `${salt}:${derived.toString('hex')}`,
		});
	}
	return { plainCodes, records };
}

async function replaceBackupCodes(tx, adminId) {
	const { plainCodes, records } = await generateBackupCodeRecords(adminId);
	await tx.adminMfaBackupCode.deleteMany({ where: { adminId } });
	await tx.adminMfaBackupCode.createMany({ data: records });
	return plainCodes;
}

// ─── Token sementara (challenge & setup) ────────────────────────────────────

function createMfaChallengeToken(admin, challenge, now = new Date()) {
	const iat = Math.floor(now.getTime() / 1000);
	const exp = Math.floor(challenge.expiresAt.getTime() / 1000);
	return signMfaToken(
		'mfa-challenge-token',
		{
			type: 'mfa-challenge',
			scope: 'mfa-challenge',
			sub: admin.id,
			tokenVersion: admin.tokenVersion,
			jti: challenge.id,
			iat,
			exp,
		},
		{ expiresInSeconds: CHALLENGE_TTL_SECONDS },
	);
}

function createMfaSetupToken(admin, challenge, { mode = 'initial', canSkip = false, now = new Date() } = {}) {
	const iat = Math.floor(now.getTime() / 1000);
	const exp = Math.floor(challenge.expiresAt.getTime() / 1000);
	const payload = {
		type: 'mfa-setup',
		scope: 'mfa-setup',
		mode,
		canSkip: Boolean(canSkip),
		sub: admin.id,
		tokenVersion: admin.tokenVersion,
		jti: challenge.id,
		iat,
		exp,
	};
	return signMfaToken('mfa-setup-token', payload, {
		expiresInSeconds: SETUP_TTL_SECONDS,
	});
}

function assertTokenPayload(payload, purpose, expectedType) {
	if (!payload || payload.type !== expectedType || payload.scope !== expectedType) {
		throw new MfaError('Token MFA tidak valid. Silakan login kembali.', { code: 'MFA_TOKEN_INVALID' });
	}
	return payload;
}

async function createMfaChallenge({ adminId, type, ttlSeconds, now = new Date() }) {
	const id = crypto.randomUUID();
	const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
	return prisma.adminMfaChallenge.create({
		data: { id, adminId, type, expiresAt },
	});
}

async function resolveMfaChallengeToken({ token, now = new Date(), allowedTypes }) {
	const payload = assertTokenPayload(verifyMfaToken('mfa-challenge-token', token), 'mfa-challenge', 'mfa-challenge');
	const challenge = await prisma.adminMfaChallenge.findUnique({
		where: { id: payload.jti },
		include: {
			admin: { include: { employee: true, site: true } },
		},
	});

	if (
		!challenge ||
		challenge.adminId !== payload.sub ||
		challenge.consumedAt ||
		challenge.expiresAt.getTime() <= now.getTime() ||
		!challenge.admin
	) {
		throw new MfaError('Sesi verifikasi MFA sudah berakhir. Silakan login kembali.', { code: 'MFA_TOKEN_INVALID' });
	}

	const permittedTypes = allowedTypes || ['challenge', 'recovery'];
	if (!permittedTypes.includes(challenge.type)) {
		throw new MfaError('Token verifikasi MFA tidak sesuai tipe.', { code: 'MFA_CHALLENGE_TYPE_INVALID' });
	}

	if (payload.tokenVersion !== challenge.admin.tokenVersion) {
		throw new MfaError('Sesi verifikasi MFA sudah tidak berlaku.', { code: 'MFA_TOKEN_INVALID' });
	}

	return { admin: challenge.admin, challenge, payload };
}

async function resolveMfaSetupToken({ token, now = new Date(), allowedTypes }) {
	const payload = assertTokenPayload(verifyMfaToken('mfa-setup-token', token), 'mfa-setup', 'mfa-setup');
	const challenge = await prisma.adminMfaChallenge.findUnique({
		where: { id: payload.jti },
		include: {
			admin: { include: { employee: true, site: true } },
		},
	});

	if (
		!challenge ||
		challenge.adminId !== payload.sub ||
		challenge.consumedAt ||
		challenge.expiresAt.getTime() <= now.getTime() ||
		!challenge.admin
	) {
		throw new MfaError('Sesi pendaftaran MFA sudah berakhir. Silakan mulai ulang.', { code: 'MFA_TOKEN_INVALID' });
	}

	if (challenge.type !== 'setup_initial' && challenge.type !== 'setup_recovery') {
		throw new MfaError('Token pendaftaran MFA tidak sesuai tipe.', { code: 'MFA_CHALLENGE_TYPE_INVALID' });
	}

	if (allowedTypes && !allowedTypes.includes(challenge.type)) {
		throw new MfaError('Token pendaftaran MFA tidak sesuai tipe.', { code: 'MFA_CHALLENGE_TYPE_INVALID' });
	}

	if (payload.tokenVersion !== challenge.admin.tokenVersion) {
		throw new MfaError('Sesi pendaftaran MFA sudah tidak berlaku.', { code: 'MFA_TOKEN_EXPIRED' });
	}

	if (payload.mode === 'recovery' && challenge.type !== 'setup_recovery') {
		throw new MfaError('Token pendaftaran MFA tidak sesuai tipe.', { code: 'MFA_CHALLENGE_TYPE_INVALID' });
	}

	if (payload.mode === 'initial' && challenge.type !== 'setup_initial') {
		throw new MfaError('Token pendaftaran MFA tidak sesuai tipe.', { code: 'MFA_CHALLENGE_TYPE_INVALID' });
	}

	if (challenge.type === 'setup_initial' && challenge.admin.mfaEnabled) {
		throw new MfaError('MFA sudah aktif. Silakan login ulang.', { code: 'MFA_CHALLENGE_TYPE_INVALID' });
	}

	return {
		admin: challenge.admin,
		challenge,
		payload,
		mode: challenge.type === 'setup_recovery' ? 'recovery' : 'initial',
	};
}

async function consumeChallenge(tx, { challengeId, adminId, challengeType, now }) {
	if (!challengeId) return true;
	const result = await tx.adminMfaChallenge.updateMany({
		where: {
			id: challengeId,
			adminId,
			type: challengeType,
			consumedAt: null,
			expiresAt: { gt: now },
		},
		data: { consumedAt: now },
	});
	if (result.count !== 1) {
		throw new ChallengeConsumptionError();
	}
	return true;
}

// ─── Verifikasi kode & lockout atomik ───────────────────────────────────────

async function verifyMfaCode({
	adminId,
	method,
	code,
	consumeChallengeId = null,
	challengeType = 'challenge',
	action = 'VERIFY_FAIL',
	ipAddress = null,
	userAgent = null,
	now = new Date(),
	extraOnSuccess = {},
}) {
	try {
		return await prisma.$transaction(async (tx) => {
			await lockAdminRow(tx, adminId);
			const admin = await tx.masterAdmin.findUnique({ where: { id: adminId } });
			if (!admin) return { ok: false, reason: 'not_found' };

			const lockState = getLockoutState(admin, now);
			if (lockState.locked) {
				return { ok: false, reason: 'locked', retryAfterSeconds: lockState.retryAfterSeconds };
			}

			if (!admin.mfaEnabled || !admin.mfaSecretEncrypted) {
				return { ok: false, reason: 'not_enabled' };
			}

			let valid = false;
			let usedBackupCodeId = null;
			let usedTimeStep = null;

			if (method === 'totp') {
				const secret = decryptMfaSecret(admin.mfaSecretEncrypted, {
					adminId,
					field: 'secret',
				});
				const verification = verifyTotpToken(secret, normalizeString(code), now);
				if (verification && verification.step > (admin.mfaLastUsedTimeStep ?? -1)) {
					valid = true;
					usedTimeStep = verification.step;
				}
			} else if (method === 'backup_code') {
				const lookupHash = backupLookupHash(adminId, code);
				const backupCode = await tx.adminMfaBackupCode.findFirst({
					where: { adminId, lookupHash, usedAt: null },
				});
				if (backupCode && (await verifyBackupCodeHash(backupCode.codeHash, code))) {
					valid = true;
					usedBackupCodeId = backupCode.id;
				}
			}

			if (!valid) {
				const failure = buildFailureUpdate(admin, now);
				await tx.masterAdmin.update({
					where: { id: adminId },
					data: failure.data,
				});
				await writeAudit(tx, {
					targetAdminId: adminId,
					action,
					ipAddress,
					userAgent,
				});
				if (failure.locked) {
					await writeAudit(tx, {
						targetAdminId: adminId,
						action: 'LOCKOUT',
						ipAddress,
						userAgent,
					});
					return {
						ok: false,
						reason: 'locked',
						retryAfterSeconds: failure.retryAfterSeconds,
					};
				}
				return { ok: false, reason: 'invalid' };
			}

			if (usedBackupCodeId) {
				const consumed = await tx.adminMfaBackupCode.updateMany({
					where: { id: usedBackupCodeId, usedAt: null },
					data: { usedAt: now },
				});
				if (consumed.count !== 1) {
					throw new ChallengeConsumptionError();
				}
			}

			if (usedTimeStep !== null && method === 'totp') {
				const updated = await tx.masterAdmin.updateMany({
					where: {
						id: adminId,
						OR: [{ mfaLastUsedTimeStep: null }, { mfaLastUsedTimeStep: { lt: usedTimeStep } }],
					},
					data: { mfaLastUsedTimeStep: usedTimeStep },
				});
				if (updated.count !== 1) {
					const failure = buildFailureUpdate(admin, now);
					await tx.masterAdmin.update({ where: { id: adminId }, data: failure.data });
					await writeAudit(tx, { targetAdminId: adminId, action, ipAddress, userAgent });
					return { ok: false, reason: 'invalid' };
				}
			}

			await consumeChallenge(tx, {
				challengeId: consumeChallengeId,
				adminId,
				challengeType,
				now,
			});

			const updated = await tx.masterAdmin.update({
				where: { id: adminId },
				data: successResetData(extraOnSuccess),
				include: { employee: true, site: true },
			});

			await writeAudit(tx, {
				targetAdminId: adminId,
				action: 'VERIFY_SUCCESS',
				ipAddress,
				userAgent,
			});

			return { ok: true, admin: updated };
		});
	} catch (error) {
		if (error instanceof ChallengeConsumptionError) {
			return { ok: false, reason: 'challenge_invalid' };
		}
		throw error;
	}
}

async function verifyPasswordWithLockout({
	adminId,
	password,
	ipAddress = null,
	userAgent = null,
	now = new Date(),
	action = 'REAUTH_FAIL',
}) {
	return prisma.$transaction(async (tx) => {
		await lockAdminRow(tx, adminId);
		const admin = await tx.masterAdmin.findUnique({ where: { id: adminId } });
		if (!admin) return { ok: false, reason: 'not_found' };

		const lockState = getLockoutState(admin, now);
		if (lockState.locked) {
			return { ok: false, reason: 'locked', retryAfterSeconds: lockState.retryAfterSeconds };
		}

		const valid = await verifyPassword(password, admin.password);
		if (!valid) {
			const failure = buildFailureUpdate(admin, now);
			await tx.masterAdmin.update({ where: { id: adminId }, data: failure.data });
			await writeAudit(tx, { actorAdminId: adminId, targetAdminId: adminId, action, ipAddress, userAgent });
			if (failure.locked) {
				await writeAudit(tx, { targetAdminId: adminId, action: 'LOCKOUT', ipAddress, userAgent });
				return { ok: false, reason: 'locked', retryAfterSeconds: failure.retryAfterSeconds };
			}
			return { ok: false, reason: 'invalid' };
		}

		const updated = await tx.masterAdmin.update({
			where: { id: adminId },
			data: successResetData(),
		});
		return { ok: true, admin: updated };
	});
}

async function verifyAdminCodeOrThrow(options) {
	const result = await verifyMfaCode(options);
	if (result.ok) return result.admin;
	if (result.reason === 'locked') {
		throw new MfaError(
			`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(result.retryAfterSeconds)}.`,
			{
			statusCode: 429,
			code: 'MFA_LOCKED',
			retryAfterSeconds: result.retryAfterSeconds,
		});
	}
	throw new MfaError('Kode verifikasi tidak valid.', { statusCode: 401, code: 'MFA_CODE_INVALID' });
}

// ─── Email OTP ───────────────────────────────────────────────────────────────

async function requestEmailOtp({
	adminId,
	challengeId,
	challengeType = 'challenge',
	ipAddress = null,
	userAgent = null,
	now = new Date(),
}) {
	return prisma.$transaction(async (tx) => {
		await lockAdminRow(tx, adminId);
		const admin = await tx.masterAdmin.findUnique({
			where: { id: adminId },
			include: { employee: true },
		});
		if (!admin) return { ok: false, reason: 'not_found', message: 'Akun admin tidak ditemukan.' };

		if (challengeId) {
			const challenge = await tx.adminMfaChallenge.findUnique({ where: { id: challengeId } });
			if (
				!challenge ||
				challenge.adminId !== adminId ||
				challenge.type !== challengeType ||
				challenge.consumedAt ||
				challenge.expiresAt.getTime() <= now.getTime()
			) {
				return { ok: false, reason: 'challenge_invalid' };
			}
		}

		const lockState = getLockoutState(admin, now);
		if (lockState.locked) {
			return { ok: false, reason: 'locked', retryAfterSeconds: lockState.retryAfterSeconds };
		}

		const email = normalizeString(getAdminEmail(admin));
		if (!email) {
			return { ok: false, reason: 'email_missing', message: 'Email admin belum diisi.' };
		}

		// Cooldown 60 detik
		if (admin.mfaEmailOtpLastSentAt) {
			const elapsed = now.getTime() - admin.mfaEmailOtpLastSentAt.getTime();
			if (elapsed < EMAIL_OTP_COOLDOWN_MS) {
				return {
					ok: false,
					reason: 'rate_limited',
					message: 'Tunggu sebelum meminta kode baru.',
					retryAfterSeconds: Math.max(1, Math.ceil((EMAIL_OTP_COOLDOWN_MS - elapsed) / 1000)),
				};
			}
		}

		// Maks 3 kirim per 15 menit
		let windowStartedAt = admin.mfaEmailOtpWindowStartedAt;
		let windowCount = admin.mfaEmailOtpWindowCount || 0;
		if (!windowStartedAt || now.getTime() - windowStartedAt.getTime() >= EMAIL_OTP_WINDOW_MS) {
			windowStartedAt = now;
			windowCount = 0;
		}
		if (windowCount >= EMAIL_OTP_WINDOW_MAX) {
			const retryAfterSeconds = Math.max(
				1,
				Math.ceil((windowStartedAt.getTime() + EMAIL_OTP_WINDOW_MS - now.getTime()) / 1000),
			);
			return {
				ok: false,
				reason: 'rate_limited',
				message: 'Batas permintaan kode per 15 menit tercapai. Coba lagi nanti.',
				retryAfterSeconds,
			};
		}

		// Maks 10 kirim per 24 jam
		let dailyStartedAt = admin.mfaEmailOtpDailyWindowStartedAt;
		let dailyCount = admin.mfaEmailOtpDailyCount || 0;
		if (!dailyStartedAt || now.getTime() - dailyStartedAt.getTime() >= EMAIL_OTP_DAILY_MS) {
			dailyStartedAt = now;
			dailyCount = 0;
		}
		if (dailyCount >= EMAIL_OTP_DAILY_MAX) {
			const retryAfterSeconds = Math.max(
				1,
				Math.ceil((dailyStartedAt.getTime() + EMAIL_OTP_DAILY_MS - now.getTime()) / 1000),
			);
			return {
				ok: false,
				reason: 'rate_limited',
				message: 'Batas permintaan kode harian tercapai. Coba lagi nanti.',
				retryAfterSeconds,
			};
		}

		// Hanguskan semua OTP aktif sebelumnya
		await tx.adminMfaEmailOtp.updateMany({
			where: { adminId, consumedAt: null },
			data: { consumedAt: now },
		});

		const otpId = crypto.randomUUID();
		const code = generateEmailOtpCode();
		const expiresAt = new Date(now.getTime() + EMAIL_OTP_TTL_MS);
		await tx.adminMfaEmailOtp.create({
			data: {
				id: otpId,
				adminId,
				codeHash: emailOtpHash(adminId, otpId, code),
				expiresAt,
			},
		});

		await tx.masterAdmin.update({
			where: { id: adminId },
			data: {
				mfaEmailOtpLastSentAt: now,
				mfaEmailOtpWindowStartedAt: windowStartedAt,
				mfaEmailOtpWindowCount: windowCount + 1,
				mfaEmailOtpDailyWindowStartedAt: dailyStartedAt,
				mfaEmailOtpDailyCount: dailyCount + 1,
			},
		});

		await writeAudit(tx, {
			targetAdminId: adminId,
			action: 'EMAIL_OTP_REQ',
			ipAddress,
			userAgent,
		});

		return { ok: true, code, expiresAt, email };
	});
}

async function verifyEmailOtp({
	adminId,
	challengeId,
	challengeType = 'challenge',
	code,
	ipAddress = null,
	userAgent = null,
	now = new Date(),
}) {
	try {
		return await prisma.$transaction(async (tx) => {
			await lockAdminRow(tx, adminId);
			const admin = await tx.masterAdmin.findUnique({ where: { id: adminId } });
			if (!admin) return { ok: false, reason: 'not_found' };

			const lockState = getLockoutState(admin, now);
			if (lockState.locked) {
				return { ok: false, reason: 'locked', retryAfterSeconds: lockState.retryAfterSeconds };
			}

			const otp = await tx.adminMfaEmailOtp.findFirst({
				where: { adminId, consumedAt: null },
				orderBy: { createdAt: 'desc' },
			});

			const valid =
				Boolean(otp) &&
				otp.expiresAt.getTime() > now.getTime() &&
				verifyEmailOtpHash(adminId, otp.id, code, otp.codeHash);

			if (!valid) {
				const failure = buildFailureUpdate(admin, now);
				await tx.masterAdmin.update({ where: { id: adminId }, data: failure.data });
				await writeAudit(tx, {
					targetAdminId: adminId,
					action: 'EMAIL_OTP_VERIFY_FAIL',
					ipAddress,
					userAgent,
				});
				if (failure.locked) {
					await writeAudit(tx, {
						targetAdminId: adminId,
						action: 'LOCKOUT',
						ipAddress,
						userAgent,
					});
					return { ok: false, reason: 'locked', retryAfterSeconds: failure.retryAfterSeconds };
				}
				return { ok: false, reason: 'invalid' };
			}

			await consumeChallenge(tx, { challengeId, adminId, challengeType, now });

			const consumed = await tx.adminMfaEmailOtp.updateMany({
				where: { id: otp.id, consumedAt: null },
				data: { consumedAt: now },
			});
			if (consumed.count !== 1) {
				throw new ChallengeConsumptionError();
			}

			await tx.masterAdmin.update({
				where: { id: adminId },
				data: successResetData({
					mfaRecoveryRequired: true,
					mfaRecoveryEmailVerifiedAt: now,
				}),
			});

			await writeAudit(tx, {
				targetAdminId: adminId,
				action: 'EMAIL_OTP_VERIFY_SUCCESS',
				ipAddress,
				userAgent,
			});

			return { ok: true };
		});
	} catch (error) {
		if (error instanceof ChallengeConsumptionError) {
			return { ok: false, reason: 'challenge_invalid' };
		}
		throw error;
	}
}

// ─── Setup TOTP (login wizard & halaman Keamanan Akun) ───────────────────────

async function generateMfaSetupData(admin, { mode = 'initial', now = new Date() } = {}) {
	if (!normalizeString(getAdminEmail(admin))) {
		throw new MfaError('Email admin wajib diisi sebelum mendaftarkan MFA.', {
			statusCode: 403,
			code: 'MFA_EMAIL_REQUIRED',
		});
	}

	const secret = authenticator.generateSecret();
	const labelBase = getAdminNik(admin) ? `${getAdminNik(admin)}` : String(admin.id);
	const otpauthUri = authenticator.keyuri(labelBase, 'Hub Karyawan Admin', secret);
	const qrDataUrl = await QRCode.toDataURL(otpauthUri);

	const encryptedPending = encryptMfaSecret(secret, {
		adminId: admin.id,
		field: 'pending',
	});
	const expiresAt = new Date(now.getTime() + SETUP_TTL_SECONDS * 1000);

	await prisma.masterAdmin.update({
		where: { id: admin.id },
		data: {
			mfaPendingSecretEncrypted: encryptedPending,
			mfaPendingSecretExpiresAt: expiresAt,
		},
	});

	return { otpauthUri, qrDataUrl, manualKey: secret, mode, expiresAt };
}

async function confirmMfaSetup({
	adminId,
	challengeId,
	challengeType,
	code,
	ipAddress = null,
	userAgent = null,
	now = new Date(),
}) {
	const recovery = challengeType === 'setup_recovery';
	try {
		const result = await prisma.$transaction(async (tx) => {
			await lockAdminRow(tx, adminId);
			const admin = await tx.masterAdmin.findUnique({
				where: { id: adminId },
				include: { employee: true, site: true },
			});
			if (!admin) return { ok: false, reason: 'not_found' };

			const lockState = getLockoutState(admin, now);
			if (lockState.locked) {
				return { ok: false, reason: 'locked', retryAfterSeconds: lockState.retryAfterSeconds };
			}

			if (!recovery && admin.mfaEnabled) {
				return { ok: false, reason: 'already_enabled' };
			}

			if (!admin.mfaPendingSecretEncrypted || !admin.mfaPendingSecretExpiresAt) {
				return { ok: false, reason: 'pending_missing' };
			}

			if (admin.mfaPendingSecretExpiresAt.getTime() <= now.getTime()) {
				return { ok: false, reason: 'pending_expired' };
			}

			let secret;
			try {
				secret = decryptMfaSecret(admin.mfaPendingSecretEncrypted, {
					adminId,
					field: 'pending',
				});
			} catch {
				return { ok: false, reason: 'pending_missing' };
			}

			const verification = verifyTotpToken(secret, normalizeString(code), now);
			if (!verification) {
				const failure = buildFailureUpdate(admin, now);
				await tx.masterAdmin.update({ where: { id: adminId }, data: failure.data });
				await writeAudit(tx, {
					targetAdminId: adminId,
					action: 'VERIFY_FAIL',
					ipAddress,
					userAgent,
				});
				if (failure.locked) {
					await writeAudit(tx, {
						targetAdminId: adminId,
						action: 'LOCKOUT',
						ipAddress,
						userAgent,
					});
					return { ok: false, reason: 'locked', retryAfterSeconds: failure.retryAfterSeconds };
				}
				return { ok: false, reason: 'invalid' };
			}

			await consumeChallenge(tx, { challengeId, adminId, challengeType, now });

			const encryptedSecret = encryptMfaSecret(secret, {
				adminId,
				field: 'secret',
			});

			const backupCodes = await replaceBackupCodes(tx, adminId);

			// Mode recovery: musnahkan seluruh sisa kredensial pemulihan lama.
			if (recovery) {
				await tx.adminMfaEmailOtp.deleteMany({ where: { adminId } });
			}

			const updated = await tx.masterAdmin.update({
				where: { id: adminId },
				data: {
					mfaEnabled: true,
					mfaSecretEncrypted: encryptedSecret,
					mfaPendingSecretEncrypted: null,
					mfaPendingSecretExpiresAt: null,
					mfaEnrolledAt: now,
					mfaLastUsedTimeStep: verification.step,
					mfaRecoveryRequired: false,
					mfaGraceStartedAt: null,
					mfaRecoveryEmailVerifiedAt: null,
					...successResetData(),
					tokenVersion: { increment: 1 },
				},
				include: { employee: true, site: true },
			});

			await writeAudit(tx, {
				targetAdminId: adminId,
				action: recovery ? 'RECOVERY_COMPLETE' : 'ENROLL',
				ipAddress,
				userAgent,
			});

			return {
				ok: true,
				admin: updated,
				backupCodes,
				recovery,
				notifyEmail: normalizeString(getAdminEmail(updated)) || null,
			};
		});
		return result;
	} catch (error) {
		if (error instanceof ChallengeConsumptionError) {
			return { ok: false, reason: 'challenge_invalid' };
		}
		throw error;
	}
}

async function confirmAccountMfaSetup({ adminId, code, ipAddress = null, userAgent = null, now = new Date() }) {
	return prisma.$transaction(async (tx) => {
		await lockAdminRow(tx, adminId);
		const admin = await tx.masterAdmin.findUnique({
			where: { id: adminId },
			include: { employee: true, site: true },
		});
		if (!admin) return { ok: false, reason: 'not_found' };

		const lockState = getLockoutState(admin, now);
		if (lockState.locked) {
			return { ok: false, reason: 'locked', retryAfterSeconds: lockState.retryAfterSeconds };
		}

		if (!admin.mfaPendingSecretEncrypted || !admin.mfaPendingSecretExpiresAt) {
			return { ok: false, reason: 'pending_missing' };
		}
		if (admin.mfaPendingSecretExpiresAt.getTime() <= now.getTime()) {
			return { ok: false, reason: 'pending_expired' };
		}

		let secret;
		try {
			secret = decryptMfaSecret(admin.mfaPendingSecretEncrypted, {
				adminId,
				field: 'pending',
			});
		} catch {
			return { ok: false, reason: 'pending_missing' };
		}

		const verification = verifyTotpToken(secret, normalizeString(code), now);
		if (!verification) {
			const failure = buildFailureUpdate(admin, now);
			await tx.masterAdmin.update({ where: { id: adminId }, data: failure.data });
			await writeAudit(tx, {
				targetAdminId: adminId,
				actorAdminId: adminId,
				action: 'REAUTH_FAIL',
				ipAddress,
				userAgent,
			});
			if (failure.locked) {
				await writeAudit(tx, {
					targetAdminId: adminId,
					action: 'LOCKOUT',
					ipAddress,
					userAgent,
				});
				return { ok: false, reason: 'locked', retryAfterSeconds: failure.retryAfterSeconds };
			}
			return { ok: false, reason: 'invalid' };
		}

		const wasEnabled = Boolean(admin.mfaEnabled);
		const encryptedSecret = encryptMfaSecret(secret, {
			adminId,
			field: 'secret',
		});
		const backupCodes = await replaceBackupCodes(tx, adminId);

		const updated = await tx.masterAdmin.update({
			where: { id: adminId },
			data: {
				mfaEnabled: true,
				mfaSecretEncrypted: encryptedSecret,
				mfaPendingSecretEncrypted: null,
				mfaPendingSecretExpiresAt: null,
				mfaEnrolledAt: now,
				mfaLastUsedTimeStep: verification.step,
				mfaRecoveryRequired: false,
				mfaGraceStartedAt: null,
				mfaRecoveryEmailVerifiedAt: null,
				...successResetData(),
				tokenVersion: { increment: 1 },
			},
			include: { employee: true, site: true },
		});

		const eventAction = admin.mfaRecoveryRequired
			? 'RECOVERY_COMPLETE'
			: wasEnabled
			? 'REENROLL_ACCOUNT'
			: 'ENROLL_ACCOUNT';
		await writeAudit(tx, {
			targetAdminId: adminId,
			actorAdminId: adminId,
			action: eventAction,
			ipAddress,
			userAgent,
		});

		return {
			ok: true,
			admin: updated,
			backupCodes,
			wasEnabled,
			notifyEmail: normalizeString(getAdminEmail(updated)) || null,
		};
	});
}

async function skipMfaSetup({
	adminId,
	challengeId,
	canSkip = false,
	ipAddress = null,
	userAgent = null,
	now = new Date(),
}) {
	if (!canSkip) {
		return { ok: false, reason: 'skip_not_allowed' };
	}
	try {
		return await prisma.$transaction(async (tx) => {
			await lockAdminRow(tx, adminId);
			const admin = await tx.masterAdmin.findUnique({
				where: { id: adminId },
				include: { employee: true, site: true },
			});
			if (!admin) return { ok: false, reason: 'not_found' };

			const lockState = getLockoutState(admin, now);
			if (lockState.locked) {
				return { ok: false, reason: 'locked', retryAfterSeconds: lockState.retryAfterSeconds };
			}

			if (admin.mfaEnabled || admin.mfaRecoveryRequired) {
				return { ok: false, reason: 'grace_expired' };
			}

			if (!isMfaGraceActive(admin, now)) {
				return { ok: false, reason: 'grace_expired' };
			}

			const updatedChallenge = await tx.adminMfaChallenge.updateMany({
				where: {
					id: challengeId,
					adminId,
					type: 'setup_initial',
					consumedAt: null,
					expiresAt: { gt: now },
				},
				data: { consumedAt: now },
			});
			if (updatedChallenge.count !== 1) {
				return { ok: false, reason: 'challenge_invalid' };
			}

			await writeAudit(tx, {
				targetAdminId: adminId,
				action: 'SKIP_GRACE',
				ipAddress,
				userAgent,
			});

			return {
				ok: true,
				admin,
				mfaGraceEndsAt: getGraceEndsAt(admin)?.toISOString() || null,
			};
		});
	} catch (error) {
		if (error instanceof ChallengeConsumptionError) {
			return { ok: false, reason: 'challenge_invalid' };
		}
		throw error;
	}
}

export {
	CHALLENGE_TTL_SECONDS,
	EMAIL_OTP_COOLDOWN_MS,
	EMAIL_OTP_DAILY_MAX,
	EMAIL_OTP_DAILY_MS,
	EMAIL_OTP_TTL_MS,
	EMAIL_OTP_WINDOW_MAX,
	EMAIL_OTP_WINDOW_MS,
	FAILED_MAX_ATTEMPTS,
	FAILED_WINDOW_MS,
	GRACE_PERIOD_DAYS,
	GRACE_PERIOD_MS,
	LOCKOUT_MS,
	SETUP_TTL_SECONDS,
	backupLookupHash,
	computeGraceEndsAt,
	confirmAccountMfaSetup,
	confirmMfaSetup,
	createAdminAccessToken,
	createMfaChallenge,
	createMfaChallengeToken,
	createMfaSetupToken,
	ensureGraceStarted,
	generateBackupCodeRecords,
	generateEmailOtpCode,
	generateMfaSetupData,
	getGraceEndsAt,
	getLockoutState,
	isMfaGraceActive,
	isMfaRole,
	normalizeBackupCode,
	replaceBackupCodes,
	requestEmailOtp,
	resolveMfaChallengeToken,
	resolveMfaSetupToken,
	skipMfaSetup,
	verifyAdminCodeOrThrow,
	verifyEmailOtp,
	verifyEmailOtpHash,
	verifyMfaCode,
	verifyPasswordWithLockout,
	verifyPassword,
};
