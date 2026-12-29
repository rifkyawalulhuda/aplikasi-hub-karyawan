import crypto from 'crypto';

import { getAdminEmail, getAdminFullName, getAdminNik } from './adminIdentity.js';

const DEFAULT_ADMIN_SECRET = 'dev-admin-auth-secret';
const TOKEN_TTL_SECONDS = 60 * 60 * 12;
const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

function getAdminAuthSecret() {
	const configuredSecret = process.env.ADMIN_AUTH_SECRET;

	if (configuredSecret) {
		return configuredSecret;
	}

	if (process.env.NODE_ENV === 'production') {
		throw new Error('ADMIN_AUTH_SECRET wajib diisi pada environment production.');
	}

	return DEFAULT_ADMIN_SECRET;
}

function toBase64Url(value) {
	return Buffer.from(value).toString('base64url');
}

function fromBase64Url(value) {
	return Buffer.from(String(value), 'base64url').toString('utf8');
}

function signTokenPayload(encodedHeader, encodedPayload) {
	return crypto
		.createHmac('sha256', getAdminAuthSecret())
		.update(`${encodedHeader}.${encodedPayload}`)
		.digest('base64url');
}

function computeMfaGraceEndsAt(record, now = new Date()) {
	if (!record || record.mfaEnabled || !record.mfaGraceStartedAt) {
		return null;
	}

	const startedAt = record.mfaGraceStartedAt instanceof Date ? record.mfaGraceStartedAt : new Date(record.mfaGraceStartedAt);

	if (Number.isNaN(startedAt.getTime())) {
		return null;
	}

	const endsAt = new Date(startedAt.getTime() + GRACE_PERIOD_MS);
	return endsAt.getTime() > now.getTime() ? endsAt.toISOString() : null;
}

function createAdminAccessToken(admin, options = {}) {
	const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
	const issuedAt = Math.floor(Date.now() / 1000);
	const deviceId = options?.deviceId ? String(options.deviceId) : null;
	const payload = toBase64Url(
		JSON.stringify({
			sub: String(admin.id),
			employeeId: admin.employeeId,
			role: admin.role,
			siteId: admin.siteId ?? null,
			tokenVersion: typeof admin.tokenVersion === 'number' ? admin.tokenVersion : 0,
			// Token terikat perangkat: hanya berlaku bersama cookie perangkat
			// yang cocok. Token lama tanpa deviceId tetap diterima sampai
			// kedaluwarsa agar rilis tidak memaksa logout massal.
			...(deviceId ? { deviceId } : {}),
			scope: 'admin-access',
			type: 'admin-access',
			iat: issuedAt,
			exp: issuedAt + TOKEN_TTL_SECONDS,
		}),
	);
	const signature = signTokenPayload(header, payload);

	return {
		token: `${header}.${payload}.${signature}`,
		expiresAt: new Date((issuedAt + TOKEN_TTL_SECONDS) * 1000).toISOString(),
	};
}

function verifyAdminAccessToken(token) {
	if (!token) {
		throw Object.assign(new Error('Token tidak ditemukan.'), { statusCode: 401 });
	}

	const [encodedHeader, encodedPayload, signature] = String(token).split('.');

	if (!encodedHeader || !encodedPayload || !signature) {
		throw Object.assign(new Error('Token tidak valid.'), { statusCode: 401 });
	}

	const expectedSignature = signTokenPayload(encodedHeader, encodedPayload);
	const signatureBuffer = Buffer.from(signature);
	const expectedBuffer = Buffer.from(expectedSignature);

	if (signatureBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) {
		throw Object.assign(new Error('Token tidak valid.'), { statusCode: 401 });
	}

	let header;

	try {
		header = JSON.parse(fromBase64Url(encodedHeader));
	} catch {
		throw Object.assign(new Error('Token tidak valid.'), { statusCode: 401 });
	}

	if (header?.alg !== 'HS256' || header?.typ !== 'JWT') {
		throw Object.assign(new Error('Token tidak valid.'), { statusCode: 401 });
	}

	let payload;

	try {
		payload = JSON.parse(fromBase64Url(encodedPayload));
	} catch {
		throw Object.assign(new Error('Token tidak valid.'), { statusCode: 401 });
	}

	if (payload.type !== 'admin-access' || payload.scope !== 'admin-access' || !payload.sub) {
		throw Object.assign(new Error('Token tidak valid.'), { statusCode: 401 });
	}

	if (!payload.exp || Number(payload.exp) <= Math.floor(Date.now() / 1000)) {
		throw Object.assign(new Error('Sesi login sudah berakhir. Silakan login kembali.'), { statusCode: 401 });
	}

	if ((payload.role === 'admin' || payload.role === 'user') && payload.siteId == null) {
		throw Object.assign(new Error('Konteks site tidak valid.'), { statusCode: 401 });
	}

	return payload;
}

function mapAdminSession(record) {
	return {
		id: record.id,
		role: record.role,
		employeeId: record.employeeId ?? null,
		name: getAdminFullName(record),
		nik: getAdminNik(record),
		siteId: record.siteId,
		siteName: record.site?.name,
		email: getAdminEmail(record) || null,
		mfaEnabled: Boolean(record.mfaEnabled),
		mfaGraceEndsAt: computeMfaGraceEndsAt(record),
	};
}

export {
	GRACE_PERIOD_MS,
	computeMfaGraceEndsAt,
	createAdminAccessToken,
	getAdminAuthSecret,
	mapAdminSession,
	verifyAdminAccessToken,
};
