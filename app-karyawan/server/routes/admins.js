import { Router } from 'express';

import { getAdminEmail, getAdminFullName, getAdminNik } from '../lib/adminIdentity.js';
import { computeMfaGraceEndsAt } from '../lib/adminSession.js';
import { handleMfaRouteError, getRequestMeta, requireActorMfa } from '../lib/mfaGuards.js';
import { sendMfaSecurityNotification } from '../lib/mfaEmail.js';
import { hashPassword } from '../lib/password.js';
import prisma from '../lib/prisma.js';
import requireSuperAdmin from '../middleware/requireSuperAdmin.js';

const router = Router();
const CREATABLE_ROLES = new Set(['super_admin', 'admin']);
const MFA_ROLES = new Set(['admin', 'super_admin']);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function withAsync(handler) {
	return (req, res, next) => {
		Promise.resolve(handler(req, res, next)).catch(next);
	};
}

function normalizeString(value = '') {
	return String(value).trim().replace(/\s+/g, ' ');
}

function normalizeNik(value = '') {
	return normalizeString(value).toUpperCase();
}

function mapAdmin(record) {
	return {
		id: record.id,
		employeeId: record.employeeId ?? null,
		employeeName: getAdminFullName(record),
		employeeNo: getAdminNik(record),
		email: getAdminEmail(record) || null,
		role: record.role,
		siteId: record.siteId ?? null,
		siteName: record.site?.name ?? null,
		mfaEnabled: Boolean(record.mfaEnabled),
		mfaEnrolledAt: record.mfaEnrolledAt ? record.mfaEnrolledAt.toISOString() : null,
		mfaRecoveryRequired: Boolean(record.mfaRecoveryRequired),
		graceEndsAt: computeMfaGraceEndsAt(record),
	};
}

async function getEmployeeOrThrow(employeeId) {
	const employee = await prisma.employee.findUnique({
		where: { id: employeeId },
	});

	if (!employee) {
		throw Object.assign(new Error('Nama wajib dipilih.'), { statusCode: 400 });
	}

	return employee;
}

async function assertSuperAdminNikAvailable(employeeNo, currentId = null) {
	const [adminDuplicate, employeeDuplicate] = await Promise.all([
		prisma.masterAdmin.findFirst({
			where: {
				role: 'super_admin',
				employeeNo: { equals: employeeNo, mode: 'insensitive' },
				...(currentId ? { NOT: { id: currentId } } : {}),
			},
		}),
		prisma.employee.findFirst({
			where: { employeeNo: { equals: employeeNo, mode: 'insensitive' } },
		}),
	]);

	if (adminDuplicate || employeeDuplicate) {
		throw Object.assign(
			new Error('NIK sudah dipakai akun lain. NIK Super Admin harus unik dan tidak boleh sama dengan NIK karyawan.'),
			{ statusCode: 409 },
		);
	}
}

function validateEmail(email, required = true) {
	if (!email) {
		if (required) {
			throw Object.assign(new Error('Email wajib diisi.'), { statusCode: 400 });
		}
		return null;
	}

	if (!EMAIL_PATTERN.test(email)) {
		throw Object.assign(new Error('Format email tidak valid.'), { statusCode: 400 });
	}

	return email;
}

async function validateSuperAdminPayload(body, currentId = null) {
	const fullName = normalizeString(body.fullName);
	const employeeNo = normalizeNik(body.employeeNo);
	const email = validateEmail(normalizeString(body.email));
	const password = normalizeString(body.password);
	const siteId = body.siteId != null ? Number(body.siteId) : null;

	if (!fullName) {
		throw Object.assign(new Error('Nama wajib diisi.'), { statusCode: 400 });
	}
	if (!employeeNo) {
		throw Object.assign(new Error('NIK wajib diisi.'), { statusCode: 400 });
	}
	if (!password && !currentId) {
		throw Object.assign(new Error('Password wajib diisi.'), { statusCode: 400 });
	}
	if (siteId) {
		throw Object.assign(new Error('Super Admin tidak memiliki site.'), { statusCode: 400 });
	}

	await assertSuperAdminNikAvailable(employeeNo, currentId);

	return {
		fullName,
		employeeNo,
		email,
		employeeId: null,
		role: 'super_admin',
		siteId: null,
		...(password ? { password: await hashPassword(password) } : {}),
	};
}

async function validateAdminPayload(body, currentId = null) {
	const employeeId = Number(body.employeeId);
	const password = normalizeString(body.password);
	const siteId = body.siteId != null ? Number(body.siteId) : null;

	if (!Number.isInteger(employeeId) || employeeId <= 0) {
		throw Object.assign(new Error('Nama wajib dipilih.'), { statusCode: 400 });
	}
	if (!siteId) {
		throw Object.assign(new Error('Site wajib dipilih untuk role admin.'), { statusCode: 400 });
	}
	if (!password && !currentId) {
		throw Object.assign(new Error('Password wajib diisi.'), { statusCode: 400 });
	}

	const site = await prisma.masterSite.findUnique({ where: { id: siteId } });
	if (!site) {
		throw Object.assign(new Error('Site tidak valid.'), { statusCode: 400 });
	}

	await getEmployeeOrThrow(employeeId);

	const duplicate = await prisma.masterAdmin.findFirst({
		where: {
			employeeId,
			...(currentId ? { NOT: { id: currentId } } : {}),
		},
	});

	if (duplicate) {
		throw Object.assign(new Error('Nama sudah terdaftar sebagai Master Admin.'), { statusCode: 409 });
	}

	return {
		employeeId,
		role: 'admin',
		siteId,
		...(password ? { password: await hashPassword(password) } : {}),
	};
}

async function validatePayload(body, current = null) {
	const requestedRole = normalizeString(body.role).toLowerCase() || (current ? current.role : '');

	if (!requestedRole) {
		throw Object.assign(new Error('Role wajib dipilih.'), { statusCode: 400 });
	}
	if (current?.role === 'user') {
		throw Object.assign(new Error('Akun role user hanya dapat dilihat dan tidak dapat diubah.'), { statusCode: 403 });
	}
	if (requestedRole === 'user') {
		throw Object.assign(new Error('Akun role user tidak dapat dibuat dari halaman Master Admin.'), {
			statusCode: 400,
		});
	}
	if (!CREATABLE_ROLES.has(requestedRole)) {
		throw Object.assign(new Error('Role tidak valid. Hanya super_admin atau admin yang diperbolehkan.'), {
			statusCode: 400,
		});
	}
	if (current && requestedRole !== current.role) {
		throw Object.assign(new Error('Role akun tidak dapat diubah setelah akun dibuat.'), { statusCode: 400 });
	}

	if (requestedRole === 'super_admin') {
		return validateSuperAdminPayload(body, current?.id || null);
	}

	return validateAdminPayload(body, current?.id || null);
}

router.get(
	'/',
	requireSuperAdmin,
	withAsync(async (req, res) => {
		const records = await prisma.masterAdmin.findMany({
			include: {
				employee: true,
				site: true,
			},
			orderBy: { id: 'asc' },
		});

		return res.json(records.map(mapAdmin));
	}),
);

router.post(
	'/',
	requireSuperAdmin,
	withAsync(async (req, res) => {
		const data = await validatePayload(req.body);
		const record = await prisma.masterAdmin.create({
			data,
			include: {
				employee: true,
				site: true,
			},
		});

		return res.status(201).json(mapAdmin(record));
	}),
);

router.post(
	'/:id/reset-mfa',
	requireSuperAdmin,
	withAsync(async (req, res, next) => {
		try {
			const id = Number(req.params.id);
			if (Number.isNaN(id)) {
				return res.status(400).json({ message: 'ID tidak valid.' });
			}
			if (id === req.admin.id) {
				return res.status(400).json({ message: 'Tidak dapat mereset MFA akun sendiri.' });
			}

			const target = await prisma.masterAdmin.findUnique({
				where: { id },
				include: { employee: true, site: true },
			});
			if (!target) {
				return res.status(404).json({ message: 'Master Admin tidak ditemukan.' });
			}
			if (!MFA_ROLES.has(target.role)) {
				return res.status(400).json({ message: 'Akun ini bukan admin/super admin sehingga tidak memiliki MFA.' });
			}

			try {
				await requireActorMfa({
					req,
					method: req.body?.mfaMethod,
					code: req.body?.mfaVerificationCode,
					action: 'REAUTH_FAIL',
					now: new Date(),
				});
			} catch (error) {
				const handled = handleMfaRouteError(error, res);
				if (handled !== null) return handled;
				throw error;
			}

			const actor = await prisma.masterAdmin.findUnique({
				where: { id: req.admin.id },
				include: { employee: true },
			});
			const meta = getRequestMeta(req);

			const updated = await prisma.$transaction(async (tx) => {
				await tx.adminMfaBackupCode.deleteMany({ where: { adminId: id } });
				await tx.adminMfaEmailOtp.deleteMany({ where: { adminId: id } });
				await tx.adminMfaChallenge.deleteMany({ where: { adminId: id } });

				const record = await tx.masterAdmin.update({
					where: { id },
					data: {
						mfaEnabled: false,
						mfaSecretEncrypted: null,
						mfaPendingSecretEncrypted: null,
						mfaPendingSecretExpiresAt: null,
						mfaEnrolledAt: null,
						mfaGraceStartedAt: null,
						mfaLastUsedTimeStep: null,
						mfaFailedAttempts: 0,
						mfaFailedWindowStartedAt: null,
						mfaLockedUntil: null,
						mfaRecoveryRequired: true,
						mfaRecoveryEmailVerifiedAt: null,
						mfaEmailOtpLastSentAt: null,
						mfaEmailOtpWindowStartedAt: null,
						mfaEmailOtpWindowCount: 0,
						mfaEmailOtpDailyWindowStartedAt: null,
						mfaEmailOtpDailyCount: 0,
						tokenVersion: { increment: 1 },
					},
					include: { employee: true, site: true },
				});

				await tx.adminMfaAuditLog.create({
					data: {
						actorAdminId: req.admin.id,
						targetAdminId: id,
						action: 'RESET_BY_SUPERADMIN',
						ipAddress: meta.ipAddress,
						userAgent: meta.userAgent,
					},
				});

				return record;
			});

			const email = normalizeString(getAdminEmail(updated));
			if (email) {
				try {
					await sendMfaSecurityNotification({
						to: email,
						name: getAdminFullName(updated),
						event: 'RESET_BY_SUPERADMIN',
						actorName: actor ? getAdminFullName(actor) : null,
					});
				} catch (error) {
					console.error('[MFA] Gagal mengirim notifikasi reset:', error?.message || error);
				}
			}

			return res.json({
				message: 'MFA berhasil direset. Admin wajib mendaftar ulang MFA pada login berikutnya.',
				admin: mapAdmin(updated),
			});
		} catch (error) {
			return next(error);
		}
	}),
);

router.put(
	'/:id',
	requireSuperAdmin,
	withAsync(async (req, res, next) => {
		try {
			const id = Number(req.params.id);

			if (Number.isNaN(id)) {
				return res.status(400).json({ message: 'ID tidak valid.' });
			}

			const existing = await prisma.masterAdmin.findUnique({
				where: { id },
				include: { employee: true, site: true },
			});

			if (!existing) {
				return res.status(404).json({ message: 'Master Admin tidak ditemukan.' });
			}

			const data = await validatePayload(req.body, existing);

			const siteChanged = existing.siteId !== data.siteId;
			const employeeChanged = (existing.employeeId ?? null) !== (data.employeeId ?? null);
			const identityChanged =
				existing.role === 'super_admin' &&
				(getAdminFullName(existing) !== data.fullName ||
					normalizeNik(getAdminNik(existing)) !== data.employeeNo ||
					normalizeString(getAdminEmail(existing)) !== normalizeString(data.email));
			const emailChanged =
				existing.role === 'super_admin' && normalizeString(getAdminEmail(existing)) !== normalizeString(data.email);
			const requiresStepUp = identityChanged || (employeeChanged && MFA_ROLES.has(existing.role));

			const now = new Date();
			if (requiresStepUp) {
				try {
					await requireActorMfa({
						req,
						method: req.body?.mfaMethod,
						code: req.body?.mfaVerificationCode,
						action: 'REAUTH_FAIL',
						now,
					});
				} catch (error) {
					const handled = handleMfaRouteError(error, res);
					if (handled !== null) return handled;
					throw error;
				}
			}

			const shouldIncrementToken = Boolean(data.password) || siteChanged || employeeChanged || identityChanged;

			const updateData = {
				...data,
				...(shouldIncrementToken ? { tokenVersion: { increment: 1 } } : {}),
			};

			const meta = getRequestMeta(req);
			const newEmployee = employeeChanged && data.employeeId ? await getEmployeeOrThrow(data.employeeId) : null;
			const oldEmail = normalizeString(getAdminEmail(existing));
			const actor = await prisma.masterAdmin.findUnique({
				where: { id: req.admin.id },
				include: { employee: true },
			});

			const record = await prisma.$transaction(async (tx) => {
				const updated = await tx.masterAdmin.update({
					where: { id },
					data: updateData,
					include: { employee: true, site: true },
				});

				if (identityChanged || (employeeChanged && MFA_ROLES.has(existing.role))) {
					await tx.adminMfaAuditLog.create({
						data: {
							actorAdminId: req.admin.id,
							targetAdminId: id,
							action: 'ADMIN_LINK_CHANGE',
							ipAddress: meta.ipAddress,
							userAgent: meta.userAgent,
						},
					});
				}

				return updated;
			});

			if (oldEmail && (emailChanged || (employeeChanged && MFA_ROLES.has(existing.role)))) {
				try {
					await sendMfaSecurityNotification({
						to: oldEmail,
						name: getAdminFullName(existing),
						event: 'ADMIN_LINK_CHANGE',
						newEmail: data.email || newEmployee?.email || null,
						actorName: actor ? getAdminFullName(actor) : null,
					});
				} catch (error) {
					console.error('[MFA] Gagal mengirim notifikasi perubahan identitas admin:', error?.message || error);
				}
			}

			return res.json(mapAdmin(record));
		} catch (error) {
			return next(error);
		}
	}),
);

router.delete(
	'/:id',
	requireSuperAdmin,
	withAsync(async (req, res) => {
		const id = Number(req.params.id);

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		if (id === req.admin.id) {
			return res.status(400).json({ message: 'Tidak dapat menghapus akun sendiri.' });
		}

		const existing = await prisma.masterAdmin.findUnique({
			where: { id },
		});

		if (!existing) {
			return res.status(404).json({ message: 'Master Admin tidak ditemukan.' });
		}

		if (existing.role === 'user') {
			return res.status(403).json({
				message: 'Akun role user hanya dapat dilihat dan tidak dapat dihapus dari halaman Master Admin.',
			});
		}

		if (existing.role === 'super_admin') {
			const superAdminCount = await prisma.masterAdmin.count({ where: { role: 'super_admin' } });
			if (superAdminCount <= 1) {
				return res.status(400).json({ message: 'Super Admin terakhir tidak dapat dihapus.' });
			}
		}

		await prisma.masterAdmin.delete({
			where: { id },
		});

		return res.status(204).send();
	}),
);

export default router;
