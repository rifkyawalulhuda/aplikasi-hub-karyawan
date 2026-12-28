import { verifyAdminCodeOrThrow } from './mfa.js';
import { MfaError } from './mfaCrypto.js';
import prisma from './prisma.js';

function getRequestMeta(req) {
	const forwarded = req.headers['x-forwarded-for'];
	const ipAddress =
		(typeof forwarded === 'string' && forwarded.split(',')[0].trim()) ||
		req.ip ||
		req.socket?.remoteAddress ||
		null;
	const userAgent = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
	return { ipAddress, userAgent };
}

function validateMethodAndCode(methodValue, codeValue) {
	const method = String(methodValue || '').trim();
	const code = String(codeValue || '').trim();
	if (method !== 'totp' && method !== 'backup_code') {
		throw new MfaError('Metode verifikasi MFA tidak valid.', { statusCode: 400, code: 'MFA_METHOD_INVALID' });
	}
	if (method === 'totp' && !/^\d{6}$/.test(code)) {
		throw new MfaError('Kode TOTP harus 6 digit angka.', { statusCode: 400, code: 'MFA_CODE_FORMAT' });
	}
	if (method === 'backup_code' && !/^[A-Za-z2-7]{12}$/.test(code.replace(/[\s-]/g, ''))) {
		throw new MfaError('Format kode cadangan tidak valid.', { statusCode: 400, code: 'MFA_CODE_FORMAT' });
	}
	return { method, code };
}

async function requireActorMfa({
	req,
	method: methodValue,
	code: codeValue,
	action = 'REAUTH_FAIL',
	now = new Date(),
}) {
	const actor = await prisma.masterAdmin.findUnique({
		where: { id: req.admin.id },
		include: { employee: true },
	});
	if (!actor) {
		throw new MfaError('Akun admin tidak ditemukan.', { statusCode: 401, code: 'MFA_ACTOR_NOT_FOUND' });
	}
	if (!actor.mfaEnabled) {
		throw new MfaError('Aktifkan MFA pada akun Anda terlebih dahulu sebelum melakukan aksi ini.', {
			statusCode: 403,
			code: 'MFA_REQUIRED',
		});
	}
	if (String(methodValue || '').trim() === '' || String(codeValue || '').trim() === '') {
		throw new MfaError('Verifikasi MFA diperlukan untuk aksi ini (mfaVerificationCode & mfaMethod).', {
			statusCode: 400,
			code: 'MFA_VERIFICATION_REQUIRED',
		});
	}

	const { method, code } = validateMethodAndCode(methodValue, codeValue);

	return verifyAdminCodeOrThrow({
		adminId: actor.id,
		method,
		code,
		action,
		...getRequestMeta(req),
		now,
	});
}

function handleMfaRouteError(error, res) {
	if (error instanceof MfaError) {
		if (error.statusCode === 429 && error.retryAfterSeconds) {
			res.setHeader('Retry-After', String(error.retryAfterSeconds));
			return res.status(429).json({
				message: error.message,
				retryAfterSeconds: error.retryAfterSeconds,
			});
		}
		return res.status(error.statusCode || 400).json({
			message: error.message,
			...(error.code ? { code: error.code } : {}),
		});
	}
	return null;
}

export { getRequestMeta, handleMfaRouteError, requireActorMfa };
