import { Router } from 'express';

import {
	clearEmployeeDeviceCookie,
	createEmployeeDeviceSession,
	findTrustedEmployeeDeviceByRequest,
	readEmployeeDeviceToken,
	refreshEmployeeDeviceSession,
	revokeEmployeeDeviceByToken,
} from '../lib/employeeDevices.js';
import prisma from '../lib/prisma.js';
import { normalizeString } from '../lib/employeePortal.js';
import { hashPassword, needsPasswordHash, verifyPassword } from '../lib/password.js';

const router = Router();

function setNoStore(res) {
	res.setHeader('Cache-Control', 'no-store, private');
	res.setHeader('Pragma', 'no-cache');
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

		const employee = await prisma.employee.findFirst({
			where: {
				employeeNo: {
					equals: nik,
					mode: 'insensitive',
				},
			},
			include: {
				department: true,
				jobLevel: true,
			},
		});

		if (!employee || !(await verifyPassword(password, employee.password))) {
			return res.status(401).json({ message: 'NIK atau password tidak valid.' });
		}

		if (needsPasswordHash(employee.password)) {
			await prisma.employee.update({
				where: { id: employee.id },
				data: {
					password: await hashPassword(password),
				},
			});
		}

		setNoStore(res);
		const session = await createEmployeeDeviceSession({
			req,
			res,
			employee,
			message: 'Login berhasil.',
		});

		return res.json(session);
	} catch (error) {
		return next(error);
	}
});

/**
 * Perbarui sesi karyawan yang sudah login di perangkat tepercaya tanpa
 * meminta password lagi. Autentikasi utama adalah cookie perangkat HttpOnly;
 * Bearer token saja tidak cukup untuk memperbarui sesi di perangkat/browser
 * lain.
 */
router.post('/session', async (req, res, next) => {
	try {
		setNoStore(res);

		const trusted = await findTrustedEmployeeDeviceByRequest(req);
		if (trusted) {
			return res.json(
				await refreshEmployeeDeviceSession({
					req,
					res,
					employee: trusted.device.employee,
					device: trusted.device,
					rawToken: trusted.token,
				}),
			);
		}

		clearEmployeeDeviceCookie(res);
		return res.status(401).json({ message: 'Sesi perangkat tidak ditemukan. Silakan login kembali.' });
	} catch (error) {
		clearEmployeeDeviceCookie(res);
		return next(error);
	}
});

/**
 * Logout mencabut perangkat saat ini saja. Perangkat lain tetap tepercaya
 * sampai logout, perubahan password, atau pencabutan keamanan lainnya.
 */
router.post('/logout', async (req, res, next) => {
	try {
		setNoStore(res);

		const token = readEmployeeDeviceToken(req);
		if (token) {
			await revokeEmployeeDeviceByToken(token).catch(() => {});
		}

		clearEmployeeDeviceCookie(res);
		return res.status(204).end();
	} catch (error) {
		return next(error);
	}
});

export default router;
