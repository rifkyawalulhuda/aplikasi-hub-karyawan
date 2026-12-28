import { Router } from 'express';

import { computeMfaGraceEndsAt } from '../lib/adminSession.js';
import { handleMfaRouteError, getRequestMeta, requireActorMfa } from '../lib/mfaGuards.js';
import { sendMfaSecurityNotification } from '../lib/mfaEmail.js';
import { hashPassword } from '../lib/password.js';
import prisma from '../lib/prisma.js';
import requireSuperAdmin from '../middleware/requireSuperAdmin.js';

const router = Router();
const ALLOWED_ROLES = ['super_admin', 'admin', 'user'];
const MFA_ROLES = new Set(['admin', 'super_admin']);

function withAsync(handler) {
	return (req, res, next) => {
		Promise.resolve(handler(req, res, next)).catch(next);
	};
}

function normalizeString(value = '') {
	return String(value).trim().replace(/\s+/g, ' ');
}

function mapAdmin(record) {
	return {
		id: record.id,
		employeeId: record.employeeId,
		employeeName: record.employee.fullName,
		employeeNo: record.employee.employeeNo,
		email: record.employee.email || null,
		role: record.role,
		siteId: record.siteId ?? null,
		siteName: record.site?.name ?? null,
		mfaEnabled: Boolean(record.mfaEnabled),
		mfaEnrolledAt: record.mfaEnrolledAt ? record.mfaEnrolledAt.toISOString() : null,
		mfaRecoveryRequired: Boolean(record.mfaRecoveryRequired),
		graceEndsAt: computeMfaGraceEndsAt(record),
	};
}

function mfaCleanupFields() {
	return {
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
		mfaRecoveryRequired: false,
		mfaRecoveryEmailVerifiedAt: null,
		mfaEmailOtpLastSentAt: null,
		mfaEmailOtpWindowStartedAt: null,
		mfaEmailOtpWindowCount: 0,
		mfaEmailOtpDailyWindowStartedAt: null,
		mfaEmailOtpDailyCount: 0,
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

async function validatePayload(body, currentId = null) {
	const employeeId = Number(body.employeeId);
	const password = normalizeString(body.password);
	const role = normalizeString(body.role).toLowerCase();
	const siteId = body.siteId != null ? Number(body.siteId) : null;

	if (!Number.isInteger(employeeId)) {
		throw Object.assign(new Error('Nama wajib dipilih.'), { statusCode: 400 });
	}

	if (!password && !currentId) {
		throw Object.assign(new Error('Password wajib diisi.'), { statusCode: 400 });
	}

	if (!ALLOWED_ROLES.includes(role)) {
		throw Object.assign(new Error('Role tidak valid. Hanya super_admin, admin, atau user yang diperbolehkan.'), {
			statusCode: 400,
		});
	}

	// For admin or user roles, siteId is required
	if ((role === 'admin' || role === 'user') && !siteId) {
		throw Object.assign(new Error('Site wajib dipilih untuk role yang dipilih.'), { statusCode: 400 });
	}

	// Validate siteId references a valid MasterSite
	if (role === 'admin' || role === 'user') {
		const site = await prisma.masterSite.findUnique({ where: { id: siteId } });
		if (!site) {
			throw Object.assign(new Error('Site tidak valid.'), { statusCode: 400 });
		}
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
		...(password ? { password: await hashPassword(password) } : {}),
		role,
		// For super_admin, siteId is always null; for admin/user, use the provided siteId
		siteId: role === 'super_admin' ? null : siteId,
	};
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

			const email = normalizeString(updated.employee?.email || '');
			if (email) {
				try {
					await sendMfaSecurityNotification({
						to: email,
						name: updated.employee?.fullName || '',
						event: 'RESET_BY_SUPERADMIN',
						actorName: actor?.employee?.fullName || null,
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

			const data = await validatePayload(req.body, id);

			// Prevent super_admin from demoting themselves
			if (existing.id === req.admin.id && existing.role === 'super_admin' && data.role !== 'super_admin') {
				return res.status(400).json({ message: 'Super Admin tidak dapat menurunkan role diri sendiri.' });
			}

			const siteChanged = existing.siteId !== data.siteId;
			const employeeChanged = existing.employeeId !== data.employeeId;
			const roleChanged = existing.role !== data.role;
			const newRoleIsMfa = MFA_ROLES.has(data.role);
			const existingRoleIsMfa = MFA_ROLES.has(existing.role);
			const demotingToUser = roleChanged && data.role === 'user' && existingRoleIsMfa;
			const promotingToSuperAdmin = roleChanged && data.role === 'super_admin' && existing.role !== 'super_admin';
			const requiresCertifiedLinkChange = employeeChanged && (newRoleIsMfa || existingRoleIsMfa);
			const requiresStepUp =
				requiresCertifiedLinkChange ||
				(roleChanged && newRoleIsMfa) ||
				promotingToSuperAdmin;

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

			const shouldIncrementToken =
				!demotingToUser &&
				(!!data.password ||
					siteChanged ||
					employeeChanged ||
					roleChanged ||
					(promotingToSuperAdmin && !existing.mfaEnabled));

			const updateData = {
				...data,
				...(demotingToUser ? mfaCleanupFields() : {}),
				...(promotingToSuperAdmin && !existing.mfaEnabled
					? { mfaRecoveryRequired: true, mfaGraceStartedAt: null }
					: {}),
				...(shouldIncrementToken || demotingToUser ? { tokenVersion: { increment: 1 } } : {}),
			};

			const meta = getRequestMeta(req);
			const newEmployee = employeeChanged ? await getEmployeeOrThrow(data.employeeId) : null;
			const oldEmail = normalizeString(existing.employee?.email || '');
			const actor = await prisma.masterAdmin.findUnique({
				where: { id: req.admin.id },
				include: { employee: true },
			});

			const record = await prisma.$transaction(async (tx) => {
				if (demotingToUser) {
					await tx.adminMfaBackupCode.deleteMany({ where: { adminId: id } });
					await tx.adminMfaEmailOtp.deleteMany({ where: { adminId: id } });
					await tx.adminMfaChallenge.deleteMany({ where: { adminId: id } });
				}

				const updated = await tx.masterAdmin.update({
					where: { id },
					data: updateData,
					include: { employee: true, site: true },
				});

				if (roleChanged) {
					await tx.adminMfaAuditLog.create({
						data: {
							actorAdminId: req.admin.id,
							targetAdminId: id,
							action: 'ROLE_CHANGE',
							ipAddress: meta.ipAddress,
							userAgent: meta.userAgent,
						},
					});
				}

				if (requiresCertifiedLinkChange) {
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

			if (requiresCertifiedLinkChange && oldEmail) {
				try {
					await sendMfaSecurityNotification({
						to: oldEmail,
						name: existing.employee?.fullName || '',
						event: 'ADMIN_LINK_CHANGE',
						newEmail: newEmployee?.email || null,
						actorName: actor?.employee?.fullName || null,
					});
				} catch (error) {
					console.error('[MFA] Gagal mengirim notifikasi perubahan tautan admin:', error?.message || error);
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

		const existing = await prisma.masterAdmin.findUnique({
			where: { id },
		});

		if (!existing) {
			return res.status(404).json({ message: 'Master Admin tidak ditemukan.' });
		}

		await prisma.masterAdmin.delete({
			where: { id },
		});

		return res.status(204).send();
	}),
);

export default router;
