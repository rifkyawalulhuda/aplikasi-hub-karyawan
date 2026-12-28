import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	MfaError,
	assertMfaEncryptionKey,
	decryptMfaSecret,
	encryptMfaSecret,
	parseMfaEncryptionKey,
	signMfaToken,
	verifyMfaToken,
} from './mfaCrypto.js';

const TEST_KEY = Buffer.alloc(32, 7).toString('base64');

describe('mfaCrypto', () => {
	const originalKey = process.env.MFA_ENCRYPTION_KEY;
	const originalSecret = process.env.ADMIN_AUTH_SECRET;

	beforeEach(() => {
		process.env.MFA_ENCRYPTION_KEY = TEST_KEY;
		process.env.ADMIN_AUTH_SECRET = 'test-admin-secret';
	});

	afterEach(() => {
		if (originalKey === undefined) delete process.env.MFA_ENCRYPTION_KEY;
		else process.env.MFA_ENCRYPTION_KEY = originalKey;
		if (originalSecret === undefined) delete process.env.ADMIN_AUTH_SECRET;
		else process.env.ADMIN_AUTH_SECRET = originalSecret;
	});

	it('parses valid base64 and hex keys and rejects invalid ones', () => {
		expect(parseMfaEncryptionKey(TEST_KEY)).toHaveLength(32);
		expect(parseMfaEncryptionKey(Buffer.alloc(32, 1).toString('hex'))).toHaveLength(32);
		expect(() => parseMfaEncryptionKey('')).toThrow(/wajib diisi/i);
		expect(() => parseMfaEncryptionKey('short')).toThrow(/tidak valid/i);
		expect(() => assertMfaEncryptionKey({ MFA_ENCRYPTION_KEY: TEST_KEY })).not.toThrow();
	});

	it('encrypts/decrypts secret bound to adminId and field, and detects tampering', () => {
		const encrypted = encryptMfaSecret('JBSWY3DPEHPK3PXP', { adminId: 12, field: 'pending' });
		expect(encrypted).not.toContain('JBSWY3DPEHPK3PXP');
		expect(decryptMfaSecret(encrypted, { adminId: 12, field: 'pending' })).toBe('JBSWY3DPEHPK3PXP');
		expect(() => decryptMfaSecret(encrypted, { adminId: 13, field: 'pending' })).toThrow(/gagal didekripsi/i);
		expect(() => decryptMfaSecret(encrypted, { adminId: 12, field: 'secret' })).toThrow(/gagal didekripsi/i);

		const parts = encrypted.split(':');
		const tampered = [parts[0], parts[1], parts[2], `${parts[3].slice(0, -2)}AA`].join(':');
		expect(() => decryptMfaSecret(tampered, { adminId: 12, field: 'pending' })).toThrow();
	});

	it('fails decryption with a different encryption key', () => {
		const encrypted = encryptMfaSecret('secret-value', { adminId: 1 });
		process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
		expect(() => decryptMfaSecret(encrypted, { adminId: 1 })).toThrow(/gagal didekripsi/i);
	});

	it('signs and verifies tokens per purpose with expiry enforcement', () => {
		const token = signMfaToken('mfa-challenge-token', { sub: 5, type: 'mfa-challenge' }, { expiresInSeconds: 60 });
		const payload = verifyMfaToken('mfa-challenge-token', token);
		expect(payload.sub).toBe(5);
		expect(payload.type).toBe('mfa-challenge');

		expect(() => verifyMfaToken('mfa-setup-token', token)).toThrow(MfaError);

		const expired = signMfaToken(
			'mfa-challenge-token',
			{ sub: 5, type: 'mfa-challenge', exp: Math.floor(Date.now() / 1000) - 10 },
			{ expiresInSeconds: 60 },
		);
		expect(() => verifyMfaToken('mfa-challenge-token', expired)).toThrow(/kedaluwarsa/i);
	});

	it('rejects tampered token signatures', () => {
		const token = signMfaToken('mfa-setup', { sub: 1 }, { expiresInSeconds: 60 });
		const [header, body, signature] = token.split('.');
		const tamperedSignature = `${signature.slice(0, -1)}${signature.endsWith('a') ? 'b' : 'a'}`;
		expect(() => verifyMfaToken('mfa-setup', `${header}.${body}.${tamperedSignature}`)).toThrow(MfaError);
		expect(crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(signature))).toBe(true);
	});
});
