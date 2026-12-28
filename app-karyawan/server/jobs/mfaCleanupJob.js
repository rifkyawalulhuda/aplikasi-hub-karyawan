import cron from 'node-cron';

import prisma from '../lib/prisma.js';

const CHALLENGE_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_AUDIT_RETENTION_DAYS = 365;

function resolveAuditRetentionDays(env = process.env) {
	const parsed = Number(env.MFA_AUDIT_RETENTION_DAYS);
	return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_AUDIT_RETENTION_DAYS;
}

async function runMfaCleanup({ now = new Date(), prismaClient = prisma, env = process.env } = {}) {
	const cutoff = new Date(now.getTime() - CHALLENGE_RETENTION_MS);

	// Challenge dan OTP yang sudah kedaluwarsa/terpakai lebih dari 24 jam
	// dihapus; baris yang masih aktif dalam 24 jam terakhir dipertahankan.
	const [challenges, emailOtps] = await Promise.all([
		prismaClient.adminMfaChallenge.deleteMany({
			where: {
				OR: [{ expiresAt: { lt: cutoff } }, { consumedAt: { lt: cutoff } }],
			},
		}),
		prismaClient.adminMfaEmailOtp.deleteMany({
			where: {
				OR: [{ expiresAt: { lt: cutoff } }, { consumedAt: { lt: cutoff } }],
			},
		}),
	]);

	const auditRetentionDays = resolveAuditRetentionDays(env);
	const auditCutoff = new Date(now.getTime() - auditRetentionDays * 24 * 60 * 60 * 1000);
	const auditLogs = await prismaClient.adminMfaAuditLog.deleteMany({
		where: { createdAt: { lt: auditCutoff } },
	});

	return {
		deletedChallenges: challenges.count,
		deletedEmailOtps: emailOtps.count,
		deletedAuditLogs: auditLogs.count,
		auditRetentionDays,
	};
}

function initMfaCleanupJob() {
	if (process.env.INSTANCE_ID && String(process.env.INSTANCE_ID) !== '0') {
		return null;
	}

	const task = cron.schedule('15 2 * * *', async () => {
		try {
			const result = await runMfaCleanup();
			console.log(
				`[MFA Cleanup] Selesai: challenge=${result.deletedChallenges}, emailOtp=${result.deletedEmailOtps}, audit=${result.deletedAuditLogs} (retensi ${result.auditRetentionDays} hari).`,
			);
		} catch (error) {
			console.error('[MFA Cleanup] Gagal:', error?.message || error);
		}
	});

	return task;
}

export { DEFAULT_AUDIT_RETENTION_DAYS, initMfaCleanupJob, resolveAuditRetentionDays, runMfaCleanup };
