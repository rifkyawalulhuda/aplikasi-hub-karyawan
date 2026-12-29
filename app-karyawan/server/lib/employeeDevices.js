import crypto from 'crypto';

import prisma from './prisma.js';
import { mapEmployeePortalSession } from './employeePortal.js';
import { createEmployeeAccessToken, getEmployeeAuthSecret } from './employeeSession.js';

const EMPLOYEE_DEVICE_COOKIE = 'hub_employee_device';
// "Permanen" secara praktis: 400 hari, diperbarui setiap sesi di-refresh.
// Browser modern membatasi umur cookie ke 400 hari.
const EMPLOYEE_DEVICE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const EMPLOYEE_DEVICE_COOKIE_PATH = '/api';

const EMPLOYEE_SESSION_INCLUDE = {
	department: true,
	jobLevel: true,
};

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

function readEmployeeDeviceToken(req) {
	const cookies = req?.cookies || parseCookies(req?.headers?.cookie);
	const token = cookies?.[EMPLOYEE_DEVICE_COOKIE];
	return typeof token === 'string' && token ? token : null;
}

function hashEmployeeDeviceToken(token) {
	return crypto
		.createHmac('sha256', getEmployeeAuthSecret())
		.update(`employee-device:${String(token)}`)
		.digest('hex');
}

function getEmployeeDeviceCookieOptions() {
	return {
		httpOnly: true,
		sameSite: 'lax',
		secure: process.env.NODE_ENV === 'production',
		path: EMPLOYEE_DEVICE_COOKIE_PATH,
		maxAge: EMPLOYEE_DEVICE_MAX_AGE_MS,
	};
}

function setEmployeeDeviceCookie(res, token) {
	res.cookie(EMPLOYEE_DEVICE_COOKIE, token, getEmployeeDeviceCookieOptions());
}

function clearEmployeeDeviceCookie(res) {
	res.clearCookie(EMPLOYEE_DEVICE_COOKIE, {
		httpOnly: true,
		sameSite: 'lax',
		secure: process.env.NODE_ENV === 'production',
		path: EMPLOYEE_DEVICE_COOKIE_PATH,
	});
}

function createDeviceToken() {
	return crypto.randomBytes(48).toString('base64url');
}

async function revokeEmployeeDeviceByToken(token) {
	if (!token) return;
	await prisma.employeeTrustedDevice.updateMany({
		where: { tokenHash: hashEmployeeDeviceToken(token), revokedAt: null },
		data: { revokedAt: new Date() },
	});
}

async function findTrustedEmployeeDeviceByRequest(req) {
	const token = readEmployeeDeviceToken(req);
	if (!token) return null;

	const device = await prisma.employeeTrustedDevice.findUnique({
		where: { tokenHash: hashEmployeeDeviceToken(token) },
		include: {
			employee: {
				include: EMPLOYEE_SESSION_INCLUDE,
			},
		},
	});

	if (!device || device.revokedAt) return null;

	const employeeTokenVersion = device.employee?.tokenVersion ?? 0;
	if (device.tokenVersion !== employeeTokenVersion) {
		await prisma.employeeTrustedDevice
			.updateMany({ where: { id: device.id, revokedAt: null }, data: { revokedAt: new Date() } })
			.catch(() => {});
		return null;
	}

	return { device, token };
}

async function assertEmployeeDeviceAccess(req, payload) {
	// Token lama (tanpa deviceId) tetap ditoleransi sampai kedaluwarsa; token
	// baru wajib disertai cookie perangkat yang cocok.
	if (!payload?.deviceId) return true;

	const token = readEmployeeDeviceToken(req);
	if (!token) return false;

	const device = await prisma.employeeTrustedDevice.findUnique({
		where: { tokenHash: hashEmployeeDeviceToken(token) },
		select: { id: true, employeeId: true, tokenVersion: true, revokedAt: true },
	});

	if (!device || device.revokedAt) return false;
	if (device.id !== String(payload.deviceId)) return false;
	if (device.employeeId !== Number(payload.sub)) return false;
	if (device.tokenVersion !== Number(payload.tv ?? 0)) return false;

	return true;
}

function mapDeviceSession(employee, { accessToken, expiresAt }) {
	return {
		accessToken,
		expiresAt,
		tokenType: 'Bearer',
		user: mapEmployeePortalSession(employee),
	};
}

async function createEmployeeDeviceSession({ req, res, employee, message, extra = {} }) {
	if (!employee?.id) {
		throw Object.assign(new Error('Data karyawan tidak lengkap.'), { statusCode: 500 });
	}

	const previousToken = readEmployeeDeviceToken(req);
	if (previousToken) {
		// Satu browser satu perangkat tepercaya: ganti cookie lama dengan yang
		// baru agar login ulang tidak meninggalkan kepercayaan yatim.
		await revokeEmployeeDeviceByToken(previousToken).catch(() => {});
	}

	const token = createDeviceToken();
	const employeeWithRelations =
		employee.department && employee.jobLevel
			? employee
			: await prisma.employee.findUnique({
					where: { id: employee.id },
					include: EMPLOYEE_SESSION_INCLUDE,
				});

	if (!employeeWithRelations) {
		throw Object.assign(new Error('Data karyawan tidak ditemukan.'), { statusCode: 404 });
	}

	const device = await prisma.employeeTrustedDevice.create({
		data: {
			employeeId: employee.id,
			tokenHash: hashEmployeeDeviceToken(token),
			tokenVersion: employee.tokenVersion ?? 0,
			userAgent: req?.headers?.['user-agent'] ? String(req.headers['user-agent']) : null,
			ipAddress: req?.ip ? String(req.ip).slice(0, 100) : null,
		},
	});

	setEmployeeDeviceCookie(res, token);

	const { token: accessToken, expiresAt } = createEmployeeAccessToken(employeeWithRelations, {
		deviceId: device.id,
	});

	return {
		...mapDeviceSession(employeeWithRelations, { accessToken, expiresAt }),
		...(message ? { message } : {}),
		...extra,
	};
}

async function refreshEmployeeDeviceSession({ req, res, employee, device, rawToken }) {
	setEmployeeDeviceCookie(res, rawToken);
	await prisma.employeeTrustedDevice
		.update({
			where: { id: device.id },
			data: {
				lastSeenAt: new Date(),
				ipAddress: req?.ip ? String(req.ip).slice(0, 100) : undefined,
				userAgent: req?.headers?.['user-agent'] ? String(req.headers['user-agent']) : undefined,
			},
		})
		.catch(() => {});

	const { token: accessToken, expiresAt } = createEmployeeAccessToken(employee, {
		deviceId: device.id,
	});
	return mapDeviceSession(employee, { accessToken, expiresAt });
}

export {
	EMPLOYEE_DEVICE_COOKIE,
	EMPLOYEE_DEVICE_COOKIE_PATH,
	EMPLOYEE_DEVICE_MAX_AGE_MS,
	assertEmployeeDeviceAccess,
	clearEmployeeDeviceCookie,
	createEmployeeDeviceSession,
	findTrustedEmployeeDeviceByRequest,
	hashEmployeeDeviceToken,
	readEmployeeDeviceToken,
	refreshEmployeeDeviceSession,
	revokeEmployeeDeviceByToken,
};
