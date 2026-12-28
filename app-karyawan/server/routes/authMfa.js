import { Router } from 'express';

import { createAdminAccessToken, mapAdminSession } from '../lib/adminSession.js';
import {
	SETUP_TTL_SECONDS,
	confirmMfaSetup,
	createMfaChallenge,
	createMfaSetupToken,
	generateMfaSetupData,
	requestEmailOtp,
	resolveMfaChallengeToken,
	resolveMfaSetupToken,
	skipMfaSetup,
	verifyEmailOtp,
	verifyMfaCode,
} from '../lib/mfa.js';
import { formatRetryAfter } from '../lib/formatRetryAfter.js';
import { sendMfaOtpEmail, sendMfaSecurityNotification } from '../lib/mfaEmail.js';
import prisma from '../lib/prisma.js';

const router = Router();

function normalizeString(value = '') {
	return String(value).trim();
}

function maskRecoveryEmail(email) {
	const normalized = normalizeString(email);
	const atIndex = normalized.indexOf('@');
	if (atIndex <= 0) return '';
	const local = normalized.slice(0, atIndex);
	const domain = normalized.slice(atIndex);
	const visible = local.slice(0, Math.min(2, local.length));
	return `${visible}${'*'.repeat(Math.max(local.length - visible.length, 1))}${domain}`;
}

function requestMeta(req) {
	const forwarded = req.headers['x-forwarded-for'];
	const ipAddress =
		(typeof forwarded === 'string' && forwarded.split(',')[0].trim()) ||
		req.ip ||
		req.socket?.remoteAddress ||
		null;
	const userAgent = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
	return { ipAddress, userAgent };
}

function setNoStore(res) {
	res.setHeader('Cache-Control', 'no-store, private');
	res.setHeader('Pragma', 'no-cache');
}

function sendRetryAfter(res, status, message, retryAfterSeconds) {
	res.setHeader('Retry-After', String(retryAfterSeconds));
	return res.status(status).json({ message, retryAfterSeconds });
}

function isMfaRole(role) {
	return role === 'admin' || role === 'super_admin';
}

function validateCodeByMethod(method, code) {
	const normalizedCode = normalizeString(code);
	if (method === 'totp') {
		return { valid: /^\d{6}$/.test(normalizedCode), code: normalizedCode };
	}
	if (method === 'backup_code') {
		const normalized = normalizedCode.replace(/[\s-]/g, '').toUpperCase();
		return { valid: /^[A-Z2-7]{12}$/.test(normalized), code: normalizedCode };
	}
	return { valid: false, code: normalizedCode };
}

function respondChallengeInvalid(res) {
	return res.status(401).json({
		message: 'Sesi verifikasi MFA sudah berakhir. Silakan login kembali.',
		code: 'MFA_TOKEN_INVALID',
	});
}

async function resolveChallengeOrFail(req, res, { now = new Date() } = {}) {
	const token = normalizeString(req.body?.challengeToken);
	if (!token) {
		res.status(400).json({ message: 'challengeToken wajib diisi.' });
		return null;
	}

	let context;
	try {
		context = await resolveMfaChallengeToken({ token, now });
	} catch (error) {
		if (error?.code === 'MFA_TOKEN_INVALID' || error?.code === 'MFA_TOKEN_EXPIRED') {
			respondChallengeInvalid(res);
			return null;
		}
		throw error;
	}

	if (!isMfaRole(context.admin.role)) {
		res.status(403).json({ message: 'Akun tidak memerlukan MFA.' });
		return null;
	}

	return context;
}

async function resolveOtpVerificationContextOrFail(req, res, { now = new Date() } = {}) {
	const hasChallengeToken = Boolean(normalizeString(req.body?.challengeToken));
	const hasSetupToken = Boolean(normalizeString(req.body?.setupToken));

	if (!hasChallengeToken && !hasSetupToken) {
		res.status(400).json({ message: 'challengeToken atau setupToken wajib diisi.' });
		return null;
	}

	if (hasChallengeToken) {
		const context = await resolveChallengeOrFail(req, res, { now });
		if (!context) return null;
		if (context.challenge.type !== 'challenge') {
			respondChallengeInvalid(res);
			return null;
		}
		return context;
	}

	const context = await resolveSetupOrFail(req, res, {
		now,
		allowedTypes: ['setup_recovery'],
	});
	if (!context) return null;
	return context;
}

async function resolveSetupOrFail(req, res, { now = new Date(), allowedTypes } = {}) {
	const token = normalizeString(req.body?.setupToken);
	if (!token) {
		res.status(400).json({ message: 'setupToken wajib diisi.' });
		return null;
	}

	let context;
	try {
		context = await resolveMfaSetupToken({ token, now, allowedTypes });
	} catch (error) {
		if (
			error?.code === 'MFA_TOKEN_INVALID' ||
			error?.code === 'MFA_TOKEN_EXPIRED' ||
			error?.code === 'MFA_CHALLENGE_TYPE_INVALID'
		) {
			respondChallengeInvalid(res);
			return null;
		}
		throw error;
	}

	if (!isMfaRole(context.admin.role)) {
		res.status(403).json({ message: 'Akun tidak memerlukan MFA.' });
		return null;
	}

	return context;
}

router.post('/verify', async (req, res, next) => {
	try {
		const now = new Date();
		const context = await resolveChallengeOrFail(req, res, { now });
		if (!context) return undefined;

		const { challenge, admin } = context;
		if (challenge.type !== 'challenge') {
			respondChallengeInvalid(res);
			return undefined;
		}

		const method = normalizeString(req.body?.method);
		if (method !== 'totp' && method !== 'backup_code') {
			return res.status(400).json({ message: 'Metode verifikasi tidak valid.' });
		}

		const format = validateCodeByMethod(method, req.body?.code);
		if (!format.valid) {
			return res.status(400).json({
				message: method === 'totp' ? 'Kode TOTP harus 6 digit angka.' : 'Format kode cadangan tidak valid.',
			});
		}

		const result = await verifyMfaCode({
			adminId: admin.id,
			method,
			code: format.code,
			consumeChallengeId: challenge.id,
			challengeType: 'challenge',
			action: 'VERIFY_FAIL',
			...requestMeta(req),
			now,
		});

		if (!result.ok) {
			if (result.reason === 'locked') {
				return sendRetryAfter(
					res,
					429,
					`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(result.retryAfterSeconds)}.`,
					result.retryAfterSeconds,
				);
			}
			if (result.reason === 'challenge_invalid') {
				respondChallengeInvalid(res);
				return undefined;
			}
			if (result.reason === 'not_enabled') {
				return res.status(409).json({
					message: 'MFA belum diaktifkan untuk akun ini. Silakan login ulang.',
					code: 'MFA_NOT_ENABLED',
				});
			}
			return res.status(401).json({ message: 'Kode verifikasi tidak valid.' });
		}

		const freshAdmin = result.admin || admin;
		const { token, expiresAt } = createAdminAccessToken(freshAdmin);

		setNoStore(res);
		return res.json({
			message: 'Verifikasi MFA berhasil.',
			tokenType: 'Bearer',
			accessToken: token,
			expiresAt,
			user: mapAdminSession(freshAdmin),
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/email-otp/request', async (req, res, next) => {
	try {
		const now = new Date();
		const context = await resolveOtpVerificationContextOrFail(req, res, { now });
		if (!context) return undefined;

		const { challenge, admin } = context;

		const genericMessage =
			'Jika email pemulihan tersedia, kode verifikasi telah dikirim. Periksa kotak masuk email Anda.';

		// Akun yang terkunci tetap ditolak walau email pemulihan belum diisi.
		const lock = getLockoutStateForRoute(admin, now);
		if (lock.locked) {
			return sendRetryAfter(
				res,
				429,
				`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(lock.retryAfterSeconds)}.`,
				lock.retryAfterSeconds,
			);
		}

		// Respons selalu generik, termasuk saat email admin belum diisi.
		const email = normalizeString(admin.employee?.email || '');
		if (!email) {
			return res.json({ message: genericMessage });
		}

		const result = await requestEmailOtp({
			adminId: admin.id,
			challengeId: challenge.id,
			challengeType: challenge.type,
			...requestMeta(req),
			now,
		});

		if (!result.ok) {
			if (result.reason === 'locked') {
				return sendRetryAfter(
					res,
					429,
					`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(result.retryAfterSeconds)}.`,
					result.retryAfterSeconds,
				);
			}
			if (result.reason === 'challenge_invalid') {
				respondChallengeInvalid(res);
				return undefined;
			}
			if (result.reason === 'rate_limited') {
				return sendRetryAfter(res, 429, result.message, result.retryAfterSeconds);
			}
			return res.status(400).json({ message: result.message || 'Permintaan kode tidak dapat diproses.' });
		}

		let emailResult = { ok: false };
		try {
			emailResult = await sendMfaOtpEmail({
				to: email,
				name: admin.employee?.fullName || '',
				code: result.code,
				expiresInMinutes: Math.round((result.expiresAt.getTime() - now.getTime()) / 60000),
			});
		} catch (emailError) {
			console.error('[MFA] Gagal mengirim email OTP:', emailError?.message || emailError);
		}

		if (!emailResult?.ok) {
			return sendRetryAfter(
				res,
				503,
				'Layanan email sedang tidak tersedia. Gunakan kode cadangan atau coba lagi beberapa saat lagi.',
				60,
			);
		}

		return res.json({ message: genericMessage });
	} catch (error) {
		return next(error);
	}
});

router.post('/email-otp/verify', async (req, res, next) => {
	try {
		const now = new Date();
		const context = await resolveOtpVerificationContextOrFail(req, res, { now });
		if (!context) return undefined;

		const { challenge, admin } = context;

		const code = normalizeString(req.body?.code);
		if (!/^\d{6}$/.test(code)) {
			return res.status(400).json({ message: 'Kode email harus 6 digit angka.' });
		}

		const result = await verifyEmailOtp({
			adminId: admin.id,
			challengeId: challenge.id,
			challengeType: challenge.type,
			code,
			...requestMeta(req),
			now,
		});

		if (!result.ok) {
			if (result.reason === 'locked') {
				return sendRetryAfter(
					res,
					429,
					`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(result.retryAfterSeconds)}.`,
					result.retryAfterSeconds,
				);
			}
			if (result.reason === 'challenge_invalid') {
				respondChallengeInvalid(res);
				return undefined;
			}
			return res.status(401).json({ message: 'Kode email tidak valid atau sudah kedaluwarsa.' });
		}

		const freshAdmin = await prisma.masterAdmin.findUnique({
			where: { id: admin.id },
			include: { employee: true, site: true },
		});
		const recoveryChallenge = await createMfaChallenge({
			adminId: admin.id,
			type: 'setup_recovery',
			ttlSeconds: SETUP_TTL_SECONDS,
			now,
		});
		const setupToken = createMfaSetupToken(freshAdmin, recoveryChallenge, {
			mode: 'recovery',
			canSkip: false,
			now,
		});

		setNoStore(res);
		return res.json({
			message: 'Verifikasi email berhasil. Silakan daftarkan ulang authenticator.',
			setupToken,
			expiresAt: recoveryChallenge.expiresAt.toISOString(),
			mode: 'recovery',
			canSkip: false,
			graceEndsAt: null,
			emailReady: Boolean(normalizeString(freshAdmin.employee?.email || '')),
			emailMasked: maskRecoveryEmail(freshAdmin.employee?.email),
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/setup/start', async (req, res, next) => {
	try {
		const now = new Date();
		const context = await resolveSetupOrFail(req, res, {
			now,
			allowedTypes: ['setup_initial', 'setup_recovery'],
		});
		if (!context) return undefined;

		const { challenge, admin, mode } = context;

		if (challenge.type === 'setup_initial' && admin.mfaEnabled) {
			return res.status(409).json({ message: 'MFA sudah aktif. Silakan login ulang.' });
		}

		const freshAdmin = await prisma.masterAdmin.findUnique({
			where: { id: admin.id },
			include: { employee: true },
		});
		if (!freshAdmin) {
			return res.status(404).json({ message: 'Akun admin tidak ditemukan.' });
		}

		const lock = getLockoutStateForRoute(freshAdmin, now);
		if (lock.locked) {
			return sendRetryAfter(
				res,
				429,
				`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(lock.retryAfterSeconds)}.`,
				lock.retryAfterSeconds,
			);
		}

		const { otpauthUri, qrDataUrl, manualKey } = await generateMfaSetupData(freshAdmin, {
			mode: challenge.type === 'setup_initial' ? mode || 'initial' : 'recovery',
			now,
		});

		setNoStore(res);
		return res.json({ otpauthUri, qrDataUrl, manualKey });
	} catch (error) {
		return next(error);
	}
});

router.post('/setup/confirm', async (req, res, next) => {
	try {
		const now = new Date();
		const context = await resolveSetupOrFail(req, res, {
			now,
			allowedTypes: ['setup_initial', 'setup_recovery'],
		});
		if (!context) return undefined;

		const { challenge, admin } = context;
		const code = normalizeString(req.body?.code);
		if (!/^\d{6}$/.test(code)) {
			return res.status(400).json({ message: 'Kode autentikator harus 6 digit angka.' });
		}

		const result = await confirmMfaSetup({
			adminId: admin.id,
			challengeId: challenge.id,
			challengeType: challenge.type,
			code,
			...requestMeta(req),
			now,
		});

		if (!result.ok) {
			if (result.reason === 'locked') {
				return sendRetryAfter(
					res,
					429,
					`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(result.retryAfterSeconds)}.`,
					result.retryAfterSeconds,
				);
			}
			if (result.reason === 'challenge_invalid') {
				respondChallengeInvalid(res);
				return undefined;
			}
			if (result.reason === 'pending_missing' || result.reason === 'pending_expired') {
				return res.status(400).json({
					message: 'Sesi pendaftaran sudah kedaluwarsa. Mulai ulang pemindaian QR.',
					code: 'MFA_PENDING_EXPIRED',
				});
			}
			if (result.reason === 'already_enabled') {
				return res.status(409).json({ message: 'MFA sudah aktif. Silakan login ulang.' });
			}
			return res.status(401).json({ message: 'Kode autentikator tidak valid.' });
		}

		const freshAdmin = result.admin;
		const { token, expiresAt } = createAdminAccessToken(freshAdmin);

		if (result.notifyEmail) {
			try {
				await sendMfaSecurityNotification({
					to: result.notifyEmail,
					name: freshAdmin.employee?.fullName || '',
					event: result.recovery ? 'REENROLL' : 'ENROLL',
					actorName: freshAdmin.employee?.fullName || null,
				});
			} catch (notificationError) {
				console.error('[MFA] Gagal mengirim notifikasi aktivasi MFA:', notificationError?.message || notificationError);
			}
		}

		setNoStore(res);
		return res.json({
			message: 'MFA berhasil diaktifkan.',
			tokenType: 'Bearer',
			accessToken: token,
			expiresAt,
			user: mapAdminSession(freshAdmin),
			backupCodes: result.backupCodes,
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/skip', async (req, res, next) => {
	try {
		const now = new Date();
		const context = await resolveSetupOrFail(req, res, {
			now,
			allowedTypes: ['setup_initial', 'setup_recovery'],
		});
		if (!context) return undefined;

		const { challenge, admin } = context;
		if (challenge.type !== 'setup_initial') {
			return res.status(403).json({ message: 'Pendaftaran MFA pemulihan tidak dapat dilewati.' });
		}
		const result = await skipMfaSetup({
			adminId: admin.id,
			challengeId: challenge.id,
			canSkip: context.payload?.canSkip === true,
			...requestMeta(req),
			now,
		});

		if (!result.ok) {
			if (result.reason === 'skip_not_allowed') {
				return res.status(403).json({ message: 'Pendaftaran MFA tidak dapat dilewati.' });
			}
			if (result.reason === 'challenge_invalid') {
				respondChallengeInvalid(res);
				return undefined;
			}
			if (result.reason === 'grace_expired') {
				return res.status(403).json({
					message: 'Masa tenggang sudah berakhir. Anda wajib mendaftarkan MFA.',
					code: 'MFA_GRACE_EXPIRED',
				});
			}
			if (result.reason === 'locked') {
				return sendRetryAfter(
					res,
					429,
					`Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(result.retryAfterSeconds)}.`,
					result.retryAfterSeconds,
				);
			}
			return res.status(400).json({ message: 'Pendaftaran MFA tidak dapat dilewati.' });
		}

		const { token, expiresAt } = createAdminAccessToken(result.admin);
		setNoStore(res);
		return res.json({
			message: 'Pendaftaran MFA dilewati untuk sementara.',
			tokenType: 'Bearer',
			accessToken: token,
			expiresAt,
			user: mapAdminSession(result.admin),
			mfaGraceEndsAt: result.mfaGraceEndsAt,
		});
	} catch (error) {
		return next(error);
	}
});

// Helper lokal agar route tidak mengimpor getLockoutState secara langsung
function getLockoutStateForRoute(admin, now) {
	if (admin.mfaLockedUntil && admin.mfaLockedUntil.getTime() > now.getTime()) {
		return {
			locked: true,
			retryAfterSeconds: Math.max(1, Math.ceil((admin.mfaLockedUntil.getTime() - now.getTime()) / 1000)),
		};
	}
	return { locked: false };
}

export default router;
