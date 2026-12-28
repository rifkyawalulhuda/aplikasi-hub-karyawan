import { Router } from 'express';

import { createAdminAccessToken, mapAdminSession } from '../lib/adminSession.js';
import {
	confirmAccountMfaSetup,
	generateMfaSetupData,
	getGraceEndsAt,
	getLockoutState,
	isMfaGraceActive,
	replaceBackupCodes,
	verifyAdminCodeOrThrow,
	verifyPasswordWithLockout,
} from '../lib/mfa.js';
import { formatRetryAfter } from '../lib/formatRetryAfter.js';
import { MfaError } from '../lib/mfaCrypto.js';
import { sendMfaSecurityNotification } from '../lib/mfaEmail.js';
import prisma from '../lib/prisma.js';

const router = Router();

router.use((req, res, next) => {
	if (req.admin?.role !== 'admin' && req.admin?.role !== 'super_admin') {
		return res.status(403).json({ message: 'Halaman Keamanan Akun hanya tersedia untuk role admin.' });
	}
	return next();
});

function normalizeString(value = '') {
	return String(value).trim();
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

function maskEmail(emailValue) {
	const email = normalizeString(emailValue);
	if (!email) return null;
	const [local, domain] = email.split('@');
	if (!domain) return '***';
	if (local.length <= 2) return `${local.slice(0, 1)}***@${domain}`;
	return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

function sendLocked(res, retryAfterSeconds) {
	res.setHeader('Retry-After', String(retryAfterSeconds));
	return res.status(429).json({
		message: `Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(retryAfterSeconds)}.`,
		retryAfterSeconds,
	});
}

function handleError(res, error) {
	if (error instanceof MfaError) {
		if (error.statusCode === 429 && error.retryAfterSeconds) {
			return sendLocked(res, error.retryAfterSeconds);
		}
		return res.status(error.statusCode || 400).json({
			message: error.message,
			...(error.code ? { code: error.code } : {}),
		});
	}
	throw error;
}

async function loadFreshAdmin(adminId) {
	return prisma.masterAdmin.findUnique({
		where: { id: adminId },
		include: { employee: true, site: true },
	});
}

function validateCodeFormat(method, code) {
	const normalized = normalizeString(code);
	if (method === 'totp') {
		return { valid: /^\d{6}$/.test(normalized), code: normalized };
	}
	if (method === 'backup_code') {
		return { valid: /^[A-Za-z2-7]{12}$/.test(normalized.replace(/[\s-]/g, '')), code: normalized };
	}
	return { valid: false, code: normalized };
}

router.get('/mfa', async (req, res, next) => {
	try {
		const admin = await loadFreshAdmin(req.admin.id);
		if (!admin) return res.status(404).json({ message: 'Akun admin tidak ditemukan.' });

		const backupCodesRemaining = await prisma.adminMfaBackupCode.count({
			where: { adminId: admin.id, usedAt: null },
		});

		res.setHeader('Cache-Control', 'no-store, private');
		return res.json({
			mfaEnabled: Boolean(admin.mfaEnabled),
			mfaEnrolledAt: admin.mfaEnrolledAt ? admin.mfaEnrolledAt.toISOString() : null,
			emailMasked: maskEmail(admin.employee?.email),
			backupCodesRemaining,
			graceEndsAt: getGraceEndsAt(admin)?.toISOString() || null,
			mfaGraceStartedAt: admin.mfaGraceStartedAt ? admin.mfaGraceStartedAt.toISOString() : null,
			mfaRecoveryRequired: Boolean(admin.mfaRecoveryRequired),
			role: admin.role,
			lockState: getLockoutState(admin),
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/mfa/setup/start', async (req, res, next) => {
	try {
		const now = new Date();
		const meta = requestMeta(req);
		let admin = await loadFreshAdmin(req.admin.id);
		if (!admin) return res.status(404).json({ message: 'Akun admin tidak ditemukan.' });

		const lock = getLockoutState(admin, now);
		if (lock.locked) {
			return sendLocked(res, lock.retryAfterSeconds);
		}

		if (!admin.mfaEnabled) {
			// Password hanya sah sebagai step-up selama masa tenggang. Setelah
			// tenggang lewat (atau sesudah reset Super Admin), daftar ulang MFA
			// wajib lewat alur login agar tidak bisa dilewati dengan password.
			if (admin.mfaRecoveryRequired || !isMfaGraceActive(admin, now)) {
				return res.status(403).json({
					message: 'Masa tenggang MFA sudah berakhir. Silakan login kembali untuk mendaftarkan MFA.',
					code: 'MFA_REQUIRED',
				});
			}
			const password = normalizeString(req.body?.password);
			if (!password) {
				return res.status(400).json({ message: 'Password saat ini wajib diisi.' });
			}
			const result = await verifyPasswordWithLockout({
				adminId: admin.id,
				password,
				...meta,
				now,
			});
			if (!result.ok) {
				if (result.reason === 'locked') return sendLocked(res, result.retryAfterSeconds);
				return res.status(401).json({ message: 'Password saat ini tidak valid.' });
			}
			admin = await loadFreshAdmin(req.admin.id);
		} else {
			const method = normalizeString(req.body?.method);
			if (method !== 'totp' && method !== 'backup_code') {
				return res.status(400).json({ message: 'Metode verifikasi tidak valid.' });
			}
			const format = validateCodeFormat(method, req.body?.verificationCode);
			if (!format.valid) {
				return res.status(400).json({
					message: method === 'totp' ? 'Kode TOTP harus 6 digit angka.' : 'Format kode cadangan tidak valid.',
				});
			}
			try {
				await verifyAdminCodeOrThrow({
					adminId: admin.id,
					method,
					code: format.code,
					action: 'REAUTH_FAIL',
					...meta,
					now,
				});
			} catch (error) {
				return handleError(res, error);
			}
			admin = await loadFreshAdmin(req.admin.id);
		}

		const { otpauthUri, qrDataUrl, manualKey } = await generateMfaSetupData(admin, {
			mode: 'account',
			now,
		});

		setNoStore(res);
		return res.json({ otpauthUri, qrDataUrl, manualKey });
	} catch (error) {
		return next(error);
	}
});

router.post('/mfa/setup/confirm', async (req, res, next) => {
	try {
		const now = new Date();
		const code = normalizeString(req.body?.code);
		if (!/^\d{6}$/.test(code)) {
			return res.status(400).json({ message: 'Kode autentikator harus 6 digit angka.' });
		}

		const result = await confirmAccountMfaSetup({
			adminId: req.admin.id,
			code,
			...requestMeta(req),
			now,
		});

		if (!result.ok) {
			if (result.reason === 'locked') return sendLocked(res, result.retryAfterSeconds);
			if (result.reason === 'pending_missing' || result.reason === 'pending_expired') {
				return res.status(400).json({
					message: 'Sesi pendaftaran sudah kedaluwarsa. Mulai ulang pemindaian QR.',
					code: 'MFA_PENDING_EXPIRED',
				});
			}
			return res.status(401).json({ message: 'Kode autentikator tidak valid.' });
		}

		if (result.notifyEmail) {
			try {
				await sendMfaSecurityNotification({
					to: result.notifyEmail,
					name: result.admin.employee?.fullName || '',
					event: result.wasEnabled ? 'REENROLL' : 'ENROLL',
					actorName: result.admin.employee?.fullName || null,
				});
			} catch (notificationError) {
				console.error('[MFA] Gagal mengirim notifikasi aktivasi MFA:', notificationError?.message || notificationError);
			}
		}

		const { token, expiresAt } = createAdminAccessToken(result.admin);
		setNoStore(res);
		return res.json({
			message: 'MFA berhasil diperbarui.',
			tokenType: 'Bearer',
			accessToken: token,
			expiresAt,
			user: mapAdminSession(result.admin),
			backupCodes: result.backupCodes,
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/mfa/backup-codes/regenerate', async (req, res, next) => {
	try {
		const now = new Date();
		const admin = await loadFreshAdmin(req.admin.id);
		if (!admin) return res.status(404).json({ message: 'Akun admin tidak ditemukan.' });
		if (!admin.mfaEnabled) {
			return res.status(400).json({ message: 'MFA belum aktif pada akun ini.' });
		}

		const method = normalizeString(req.body?.method);
		if (method !== 'totp' && method !== 'backup_code') {
			return res.status(400).json({ message: 'Metode verifikasi tidak valid.' });
		}
		const format = validateCodeFormat(method, req.body?.verificationCode);
		if (!format.valid) {
			return res.status(400).json({
				message: method === 'totp' ? 'Kode TOTP harus 6 digit angka.' : 'Format kode cadangan tidak valid.',
			});
		}

		try {
			await verifyAdminCodeOrThrow({
				adminId: admin.id,
				method,
				code: format.code,
				action: 'REAUTH_FAIL',
				...requestMeta(req),
				now,
			});
		} catch (error) {
			return handleError(res, error);
		}

		const backupCodes = await prisma.$transaction(async (tx) => {
			const codes = await replaceBackupCodes(tx, admin.id);
			await tx.adminMfaAuditLog.create({
				data: {
					actorAdminId: admin.id,
					targetAdminId: admin.id,
					action: 'BACKUP_REGEN',
					ipAddress: requestMeta(req).ipAddress,
					userAgent: requestMeta(req).userAgent,
				},
			});
			return codes;
		});

		setNoStore(res);
		return res.json({
			message: '10 kode cadangan baru berhasil dibuat. Simpan kode ini sekarang; tidak akan ditampilkan lagi.',
			backupCodes,
		});
	} catch (error) {
		return next(error);
	}
});

export default router;
