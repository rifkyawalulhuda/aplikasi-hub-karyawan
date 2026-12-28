import crypto from 'crypto';

import { getAdminAuthSecret } from './adminSession.js';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const HKDF_SALT = 'hub-karyawan-admin-mfa-v1';

function parseMfaEncryptionKey(rawValue) {
	const raw = typeof rawValue === 'string' ? rawValue.trim() : '';

	if (!raw) {
		throw Object.assign(
			new Error(
				'MFA_ENCRYPTION_KEY wajib diisi. Buat kunci 32 byte (base64/hex) dan simpan di environment server.',
			),
			{ code: 'MFA_ENCRYPTION_KEY_MISSING' },
		);
	}

	let keyBuffer;

	if (/^[0-9a-fA-F]{64}$/.test(raw)) {
		keyBuffer = Buffer.from(raw, 'hex');
	} else {
		if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
			throw Object.assign(
				new Error('MFA_ENCRYPTION_KEY tidak valid. Gunakan 32 byte yang di-encode base64 atau hex 64 karakter.'),
				{ code: 'MFA_ENCRYPTION_KEY_INVALID' },
			);
		}

		const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
		const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
		keyBuffer = Buffer.from(padded, 'base64');
	}

	if (keyBuffer.length !== KEY_BYTES) {
		throw Object.assign(
			new Error('MFA_ENCRYPTION_KEY tidak valid. Kunci harus tepat 32 byte (base64/hex).'),
			{ code: 'MFA_ENCRYPTION_KEY_INVALID' },
		);
	}

	return keyBuffer;
}

function getMfaEncryptionKey() {
	return parseMfaEncryptionKey(process.env.MFA_ENCRYPTION_KEY);
}

function assertMfaEncryptionKey(env = process.env) {
	parseMfaEncryptionKey(env.MFA_ENCRYPTION_KEY);
	return true;
}

function buildSecretAad(adminId, field) {
	const prefix = field === 'pending' ? 'mfa-pending-secret' : 'mfa-secret';
	return Buffer.from(`${prefix}:${adminId}`, 'utf8');
}

function normalizeField(field) {
	return field === 'pending' ? 'pending' : 'secret';
}

function encryptMfaSecret(plaintext, { adminId, field = 'secret' } = {}) {
	if (typeof plaintext !== 'string' || !plaintext) {
		throw Object.assign(new Error('Rahasia MFA tidak valid.'), { statusCode: 400 });
	}

	const key = getMfaEncryptionKey();
	const iv = crypto.randomBytes(IV_BYTES);
	const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
	const aad = buildSecretAad(adminId, normalizeField(field));
	cipher.setAAD(aad);

	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();

	return ['v1', iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

function decryptMfaSecret(payload, { adminId, field = 'secret' } = {}) {
	const parts = String(payload || '').split(':');

	if (parts.length !== 4 || parts[0] !== 'v1') {
		throw Object.assign(new Error('Data rahasia MFA tidak valid.'), { statusCode: 500 });
	}

	const [, encodedIv, encodedTag, encodedCiphertext] = parts;
	const key = getMfaEncryptionKey();
	const iv = Buffer.from(encodedIv, 'base64');
	const tag = Buffer.from(encodedTag, 'base64');
	const ciphertext = Buffer.from(encodedCiphertext, 'base64');

	if (iv.length !== IV_BYTES || tag.length !== 16) {
		throw Object.assign(new Error('Data rahasia MFA tidak valid.'), { statusCode: 500 });
	}

	try {
		const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
		decipher.setAAD(buildSecretAad(adminId, normalizeField(field)));
		decipher.setAuthTag(tag);
		return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
	} catch {
		throw Object.assign(new Error('Rahasia MFA gagal didekripsi.'), { statusCode: 500 });
	}
}

function deriveMfaKey(purpose, ikm) {
	const inputKey = ikm !== undefined ? ikm : getAdminAuthSecret();
	return Buffer.from(crypto.hkdfSync('sha256', inputKey, HKDF_SALT, `mfa:${purpose}`, KEY_BYTES));
}

function deriveMfaHmacKey(purpose) {
	return deriveMfaKey(purpose, getMfaEncryptionKey());
}

function hmacHex(key, value) {
	return crypto.createHmac('sha256', key).update(value).digest('hex');
}

function sha256Hex(value) {
	return crypto.createHash('sha256').update(value).digest('hex');
}

function mfaHmacHex(purpose, value) {
	return hmacHex(deriveMfaHmacKey(purpose), value);
}

class MfaError extends Error {
	constructor(message, { statusCode = 400, code = 'MFA_ERROR', retryAfterSeconds = null } = {}) {
		super(message);
		this.name = 'MfaError';
		this.statusCode = statusCode;
		this.code = code;
		this.retryAfterSeconds = retryAfterSeconds;
	}
}

function signMfaToken(purpose, payload, { expiresInSeconds } = {}) {
	const nowSeconds = Math.floor(Date.now() / 1000);
	const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
	const body = {
		...payload,
		iat: payload.iat ?? nowSeconds,
		exp: payload.exp ?? nowSeconds + (expiresInSeconds ?? 300),
	};
	const encodedPayload = Buffer.from(JSON.stringify(body)).toString('base64url');
	const key = deriveMfaKey(purpose);
	const signature = crypto
		.createHmac('sha256', key)
		.update(`${header}.${encodedPayload}`)
		.digest('base64url');
	return `${header}.${encodedPayload}.${signature}`;
}

function verifyMfaToken(purpose, token) {
	const [encodedHeader, encodedPayload, signature] = String(token || '').split('.');
	if (!encodedHeader || !encodedPayload || !signature) {
		throw new MfaError('Token MFA tidak valid. Silakan login kembali.', {
			statusCode: 401,
			code: 'MFA_TOKEN_INVALID',
		});
	}

	const expected = crypto
		.createHmac('sha256', deriveMfaKey(purpose))
		.update(`${encodedHeader}.${encodedPayload}`)
		.digest('base64url');
	const sigBuffer = Buffer.from(signature);
	const expBuffer = Buffer.from(expected);
	if (sigBuffer.length !== expBuffer.length || !crypto.timingSafeEqual(sigBuffer, expBuffer)) {
		throw new MfaError('Token MFA tidak valid. Silakan login kembali.', {
			statusCode: 401,
			code: 'MFA_TOKEN_INVALID',
		});
	}

	let header;
	let payload;
	try {
		header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
		payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
	} catch {
		throw new MfaError('Token MFA tidak valid. Silakan login kembali.', {
			statusCode: 401,
			code: 'MFA_TOKEN_INVALID',
		});
	}

	if (header?.alg !== 'HS256' || header?.typ !== 'JWT') {
		throw new MfaError('Token MFA tidak valid. Silakan login kembali.', {
			statusCode: 401,
			code: 'MFA_TOKEN_INVALID',
		});
	}

	if (!payload?.exp || Number(payload.exp) <= Math.floor(Date.now() / 1000)) {
		throw new MfaError('Sesi verifikasi MFA sudah kedaluwarsa. Silakan login kembali.', {
			statusCode: 401,
			code: 'MFA_TOKEN_EXPIRED',
		});
	}

	return payload;
}

export {
	MfaError,
	assertMfaEncryptionKey,
	decryptMfaSecret,
	deriveMfaHmacKey,
	deriveMfaKey,
	encryptMfaSecret,
	getMfaEncryptionKey,
	hmacHex,
	mfaHmacHex,
	parseMfaEncryptionKey,
	sha256Hex,
	signMfaToken,
	verifyMfaToken,
};
