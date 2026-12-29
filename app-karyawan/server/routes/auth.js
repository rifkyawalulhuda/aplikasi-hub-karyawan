import { Router } from 'express';

import { createAdminDeviceSession } from '../lib/adminDevices.js';
import {
	CHALLENGE_TTL_SECONDS,
	SETUP_TTL_SECONDS,
	computeGraceEndsAt,
	createMfaChallenge,
	createMfaChallengeToken,
	createMfaSetupToken,
	ensureGraceStarted,
	getLockoutState,
	isMfaGraceActive,
	isMfaRole,
} from '../lib/mfa.js';
import { formatRetryAfter } from '../lib/formatRetryAfter.js';
import { hashPassword, needsPasswordHash, verifyPassword } from '../lib/password.js';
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

function setNoStore(res) {
	res.setHeader('Cache-Control', 'no-store, private');
	res.setHeader('Pragma', 'no-cache');
}

function sendLockoutResponse(res, lockState) {
	res.setHeader('Retry-After', String(lockState.retryAfterSeconds));
	return res.status(429).json({
		message: `Terlalu banyak percobaan verifikasi. Coba lagi dalam ${formatRetryAfter(lockState.retryAfterSeconds)}.`,
		retryAfterSeconds: lockState.retryAfterSeconds,
	});
}

router.post('/login', async (req, res, next) => {
	try {
		const nik = normalizeString(req.body?.nik);
		const password = normalizeString(req.body?.password);

		if (!nik) {
			return res.status(400).json({ message: 'NIK wajib diisi.' });
		}

		if (!password) {
			return res.status(400).json({ message: 'Password wajib diisi.' });
		}

		const admin = await prisma.masterAdmin.findFirst({
			where: {
				employee: {
					employeeNo: {
						equals: nik,
						mode: 'insensitive',
					},
				},
			},
			include: {
				employee: true,
				site: true,
			},
		});

		if (!admin || !(await verifyPassword(password, admin.password))) {
			return res.status(401).json({ message: 'NIK atau password tidak valid.' });
		}

		if (needsPasswordHash(admin.password)) {
			await prisma.masterAdmin.update({
				where: { id: admin.id },
				data: {
					password: await hashPassword(password),
				},
			});
		}

		// Role user (read-only) tidak memakai MFA. Perangkat tetap ditandai
		// tepercaya agar sesi berlanjut tanpa logout otomatis.
		if (!isMfaRole(admin.role)) {
			// Sesi perangkat baru hanya dibuat setelah password terbukti benar;
			// OTP tidak diminta untuk role user sesuai kontrak MFA.
			setNoStore(res);
			return res.json(
				await createAdminDeviceSession({
					req,
					res,
					admin,
					message: 'Login berhasil.',
				}),
			);
		}

		const now = new Date();
		const lockState = getLockoutState(admin, now);
		if (lockState.locked) {
			return sendLockoutResponse(res, lockState);
		}

		const forcedSetup = Boolean(admin.mfaRecoveryRequired);

		// mfaRecoveryRequired didahulukan: setelah pemulihan email OTP (atau
		// promosi wajib), login tidak boleh lagi meminta TOTP lama, karena seed
		// authenticator harus diganti lewat wizard pendaftaran ulang.
		if (forcedSetup && admin.mfaEnabled && admin.mfaRecoveryEmailVerifiedAt) {
			const challenge = await createMfaChallenge({
				adminId: admin.id,
				type: 'setup_recovery',
				ttlSeconds: SETUP_TTL_SECONDS,
				now,
			});
			const setupToken = createMfaSetupToken(admin, challenge, {
				mode: 'recovery',
				canSkip: false,
				now,
			});

			setNoStore(res);
			return res.json({
				requiresMfaSetup: true,
				mfaSetupRequired: true,
				mfaRequired: false,
				mfaSetupRequiredType: 'recovery',
				setupToken,
				expiresAt: challenge.expiresAt.toISOString(),
				mode: 'recovery',
				emailVerified: true,
				emailReady: Boolean(normalizeString(admin.employee?.email || '')),
				emailMasked: maskRecoveryEmail(admin.employee?.email || ''),
				canSkip: false,
				graceEndsAt: null,
			});
		}

		if (admin.mfaEnabled) {
			const challenge = await createMfaChallenge({
				adminId: admin.id,
				type: 'challenge',
				ttlSeconds: CHALLENGE_TTL_SECONDS,
				now,
			});
			const challengeToken = createMfaChallengeToken(admin, challenge, now);

			const recoveryEmail = normalizeString(admin.employee?.email || '');
			return res.json({
				mfaRequired: true,
				challengeToken,
				expiresAt: challenge.expiresAt.toISOString(),
				emailReady: Boolean(recoveryEmail),
				emailMasked: maskRecoveryEmail(recoveryEmail),
			});
		}

		const emailReady = Boolean(String(admin.employee?.email || '').trim());
		// Login selalu menawarkan pendaftaran awal. Jalur setup_recovery dengan
		// email sudah terverifikasi ditangani di atas sebelum cabang TOTP.
		let setupAdmin = admin;
		let canSkip = false;
		let graceEndsAt = null;

		if (!forcedSetup) {
			setupAdmin = await ensureGraceStarted({ adminId: admin.id, now });
			canSkip = isMfaGraceActive(setupAdmin, now);
			graceEndsAt = computeGraceEndsAt(setupAdmin)?.toISOString() || null;
		}

		const setupChallenge = await createMfaChallenge({
			adminId: setupAdmin.id,
			type: 'setup_initial',
			ttlSeconds: SETUP_TTL_SECONDS,
			now,
		});
		const setupToken = createMfaSetupToken(setupAdmin, setupChallenge, {
			mode: 'initial',
			canSkip,
			now,
		});

		setNoStore(res);
		return res.json({
			requiresMfaSetup: true,
			mfaSetupRequired: true,
			mfaRequired: false,
			mfaSetupRequiredType: 'initial',
			setupToken,
			expiresAt: setupChallenge.expiresAt.toISOString(),
			mode: 'initial',
			canSkip,
			graceEndsAt,
			emailReady,
		});
	} catch (error) {
		return next(error);
	}
});

export default router;
