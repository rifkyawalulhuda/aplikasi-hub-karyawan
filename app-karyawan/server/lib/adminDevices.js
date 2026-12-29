import crypto from 'crypto';

import prisma from './prisma.js';
import { hasAdminIdentity } from './adminIdentity.js';
import { createAdminAccessToken, getAdminAuthSecret, mapAdminSession } from './adminSession.js';

const ADMIN_DEVICE_COOKIE = 'hub_admin_device';
// "Permanen" secara praktis: 400 hari, diperbarui setiap sesi di-refresh.
// Browser modern membatasi umur cookie ke 400 hari.
const ADMIN_DEVICE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const ADMIN_DEVICE_COOKIE_PATH = '/api';

function parseCookies(headerValue = '') {
	const result = {};
	String(headerValue)
		.split(';')
		.forEach((part) => {
			const separator = part.indexOf('=');
			if (separator <= 0) return;
			const name = part.slice(0, separator).trim();
			if (!name || Object.prototype.hasOwnProperty.call(result, name)) return;
			const rawValue = part.slice(separator + 1).trim();
			try {
				result[name] = decodeURIComponent(rawValue);
			} catch {
				result[name] = rawValue;
			}
		});
	return result;
}

function readAdminDeviceToken(req) {
	const cookies = req?.cookies || parseCookies(req?.headers?.cookie);
	const token = cookies?.[ADMIN_DEVICE_COOKIE];
	return typeof token === 'string' && token ? token : null;
}

function hashAdminDeviceToken(token) {
	return crypto
		.createHmac('sha256', getAdminAuthSecret())
		.update(`admin-device:${String(token)}`)
		.digest('hex');
}

function getAdminDeviceCookieOptions() {
	return {
		httpOnly: true,
		sameSite: 'lax',
		secure: process.env.NODE_ENV === 'production',
		path: ADMIN_DEVICE_COOKIE_PATH,
		maxAge: ADMIN_DEVICE_MAX_AGE_MS,
	};
}

function setAdminDeviceCookie(res, token) {
	res.cookie(ADMIN_DEVICE_COOKIE, token, getAdminDeviceCookieOptions());
}

function clearAdminDeviceCookie(res) {
	res.clearCookie(ADMIN_DEVICE_COOKIE, {
		httpOnly: true,
		sameSite: 'lax',
		secure: process.env.NODE_ENV === 'production',
		path: ADMIN_DEVICE_COOKIE_PATH,
	});
}

function createDeviceToken() {
	return crypto.randomBytes(48).toString('base64url');
}

async function revokeDeviceByToken(token) {
	if (!token) return;
	await prisma.adminTrustedDevice.updateMany({
		where: { tokenHash: hashAdminDeviceToken(token), revokedAt: null },
		data: { revokedAt: new Date() },
	});
}

async function recordDeviceAudit({ adminId, req, action }) {
	try {
		await prisma.adminMfaAuditLog.create({
			data: {
				actorAdminId: adminId,
				targetAdminId: adminId,
				action,
				ipAddress: req?.ip ? String(req.ip).slice(0, 100) : null,
				userAgent: req?.headers?.['user-agent'] ? String(req.headers['user-agent']) : null,
			},
		});
	} catch {
		// Audit tidak boleh menggagalkan pembuatan sesi.
	}
}

async function findTrustedDeviceByRequest(req) {
	const token = readAdminDeviceToken(req);
	if (!token) return null;

	const device = await prisma.adminTrustedDevice.findUnique({
		where: { tokenHash: hashAdminDeviceToken(token) },
		include: {
			admin: {
				include: {
					employee: true,
					site: true,
				},
			},
		},
	});

	if (!device || device.revokedAt) return null;

	const adminTokenVersion = device.admin?.tokenVersion ?? 0;
	if (device.tokenVersion !== adminTokenVersion) {
		await prisma.adminTrustedDevice
			.updateMany({ where: { id: device.id, revokedAt: null }, data: { revokedAt: new Date() } })
			.catch(() => {});
		return null;
	}

	return { device, token };
}

async function assertAdminDeviceAccess(req, payload) {
	// Token lama (tanpa deviceId) tetap ditoleransi sampai kedaluwarsa; token
	// baru wajib disertai cookie perangkat yang cocok.
	if (!payload?.deviceId) return true;

	const token = readAdminDeviceToken(req);
	if (!token) return false;

	const device = await prisma.adminTrustedDevice.findUnique({
		where: { tokenHash: hashAdminDeviceToken(token) },
		select: { id: true, adminId: true, tokenVersion: true, revokedAt: true },
	});

	if (!device || device.revokedAt) return false;
	if (device.id !== String(payload.deviceId)) return false;
	if (device.adminId !== Number(payload.sub)) return false;
	if (device.tokenVersion !== (payload.tokenVersion ?? 0)) return false;

	return true;
}

function mapDeviceSession(admin, { accessToken, expiresAt }) {
	return {
		accessToken,
		expiresAt,
		tokenType: 'Bearer',
		user: mapAdminSession(admin),
	};
}

async function createAdminDeviceSession({ req, res, admin, message, extra = {} }) {
	if (!hasAdminIdentity(admin)) {
		throw Object.assign(new Error('Data akun admin tidak lengkap.'), { statusCode: 500 });
	}

	const previousToken = readAdminDeviceToken(req);
	if (previousToken) {
		// Satu browser satu perangkat tepercaya: ganti cookie lama dengan yang
		// baru agar login ulang tidak meninggalkan kepercayaan yatim.
		await revokeDeviceByToken(previousToken);
	}

	const token = createDeviceToken();
	const device = await prisma.adminTrustedDevice.create({
		data: {
			adminId: admin.id,
			tokenHash: hashAdminDeviceToken(token),
			tokenVersion: admin.tokenVersion ?? 0,
			userAgent: req?.headers?.['user-agent'] ? String(req.headers['user-agent']) : null,
			ipAddress: req?.ip ? String(req.ip).slice(0, 100) : null,
		},
	});

	setAdminDeviceCookie(res, token);
	await recordDeviceAudit({ adminId: admin.id, req, action: 'DEVICE_TRUSTED' });

	const { token: accessToken, expiresAt } = createAdminAccessToken(admin, { deviceId: device.id });

	return {
		...mapDeviceSession(admin, { accessToken, expiresAt }),
		...(message ? { message } : {}),
		...extra,
	};
}

async function refreshAdminDeviceSession({ req, res, admin, device, rawToken }) {
	if (!hasAdminIdentity(admin)) {
		throw Object.assign(new Error('Data akun admin tidak lengkap.'), { statusCode: 500 });
	}

	// Perpanjang umur cookie perangkat selama perangkat masih dipakai.
	setAdminDeviceCookie(res, rawToken);
	await prisma.adminTrustedDevice
		.update({
			where: { id: device.id },
			data: {
				lastSeenAt: new Date(),
				ipAddress: req?.ip ? String(req.ip).slice(0, 100) : undefined,
				userAgent: req?.headers?.['user-agent'] ? String(req.headers['user-agent']) : undefined,
			},
		})
		.catch(() => {});

	const { token: accessToken, expiresAt } = createAdminAccessToken(admin, { deviceId: device.id });
	return mapDeviceSession(admin, { accessToken, expiresAt });
}

export {
	ADMIN_DEVICE_COOKIE,
	ADMIN_DEVICE_COOKIE_PATH,
	ADMIN_DEVICE_MAX_AGE_MS,
	assertAdminDeviceAccess,
	clearAdminDeviceCookie,
	createAdminDeviceSession,
	findTrustedDeviceByRequest,
	hashAdminDeviceToken,
	readAdminDeviceToken,
	refreshAdminDeviceSession,
	revokeDeviceByToken,
};
