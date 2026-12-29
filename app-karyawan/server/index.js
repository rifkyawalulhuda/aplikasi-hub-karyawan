import 'dotenv/config';
import compression from 'compression';
import cors from 'cors';
import crypto from 'crypto';
import express from 'express';
import helmet from 'helmet';
import http from 'http';
import rateLimit from 'express-rate-limit';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

import prisma from './lib/prisma.js';
import { assertMfaEncryptionKey, verifyMfaToken } from './lib/mfaCrypto.js';
import { ipKey } from './lib/ipKey.js';
import authRouter from './routes/auth.js';
import authMfaRouter from './routes/authMfa.js';
import { handleAdminLogout, handleAdminSession } from './routes/authSession.js';
import accountSecurityRouter from './routes/accountSecurity.js';
import { initMfaCleanupJob } from './jobs/mfaCleanupJob.js';
import adminsRouter from './routes/admins.js';
import employeeAuthRouter from './routes/employeeAuth.js';
import employeeDocumentsRouter from './routes/employeeDocuments.js';
import employeeLeaveBalanceSeedsRouter from './routes/employeeLeaveBalanceSeeds.js';
import employeeLeaveDatabaseRouter from './routes/employeeLeaveDatabase.js';
import employeeLeavesRouter from './routes/employeeLeaves.js';
import emailWorkflowFailuresRouter from './routes/emailWorkflowFailures.js';
import globalSearchRouter from './routes/globalSearch.js';
import jobRequirementsRouter from './routes/jobRequirements.js';
import notificationsRouter from './routes/notifications.js';
import employeeTrainingsRouter from './routes/employeeTrainings.js';
import licenseCertificationsRouter from './routes/licenseCertifications.js';
import unitLicenseCertificationsRouter from './routes/unitLicenseCertifications.js';
import employeeMeRouter from './routes/employeeMe.js';
import guidanceRecordsRouter from './routes/guidanceRecords.js';
import groupShiftsRouter from './routes/groupShifts.js';
import vendorsRouter from './routes/vendors.js';
import employeesRouter from './routes/employees.js';
import masterDataRouter from './routes/masterData.js';
import masterTrainingsRouter from './routes/masterTrainings.js';
import masterSkillsRouter from './routes/masterSkills.js';
import skillAssessmentPeriodsRouter from './routes/skillAssessmentPeriods.js';
import warningLettersRouter from './routes/warningLetters.js';
import requireAdminAuth from './middleware/requireAdminAuth.js';
import requireSuperAdmin from './middleware/requireSuperAdmin.js';
import requireWriteRole from './middleware/requireWriteRole.js';
import siteApprovalConfigsRouter from './routes/siteApprovalConfigs.js';
import siteProfileRouter from './routes/siteProfile.js';
import sitesRouter from './routes/sites.js';
import b3WasteRecordsRouter from './routes/b3WasteRecords.js';
import b3WasteTypesRouter from './routes/b3WasteTypes.js';
import nonB3WasteRecordsRouter from './routes/nonB3WasteRecords.js';
import nonB3WasteTypesRouter from './routes/nonB3WasteTypes.js';
import dashboardRouter from './routes/dashboard.js';
import deliverySlipsRouter from './routes/deliverySlips.js';
import emailNotificationSettingsRouter from './routes/emailNotificationSettings.js';
import { initExpiryNotificationJob } from './jobs/expiryNotificationJob.js';
import { findMissingProductionEnv, resolveTrustProxy } from './lib/httpConfig.js';

const missingProductionEnv = findMissingProductionEnv();

if (missingProductionEnv.length > 0) {
	console.error(
		`[startup] Variabel environment wajib belum diisi: ${missingProductionEnv.join(', ')}. ` +
			'Server tidak dijalankan agar tidak memakai nilai default yang tidak aman.',
	);
	process.exit(1);
}

try {
	assertMfaEncryptionKey();
} catch (error) {
	console.error(`[startup] ${error?.message || 'MFA_ENCRYPTION_KEY tidak valid.'} Server tidak dijalankan.`);
	process.exit(1);
}

const app = express();
const port = Number(process.env.PORT || 4000);

// Trust reverse proxy (nginx/Cloudflare) in production so express-rate-limit
// can read the real client IP from X-Forwarded-For without throwing
// ERR_ERL_UNEXPECTED_X_FORWARDED_FOR. Override with TRUST_PROXY (false, a hop
// count, or an Express subnet list) when the deployment differs.
app.set('trust proxy', resolveTrustProxy(process.env.TRUST_PROXY));
const DEFAULT_ALLOWED_ORIGINS = [
	'http://localhost:5173',
	'http://127.0.0.1:5173',
	'https://aplikasi-hub.my.id',
	'https://www.aplikasi-hub.my.id',
	'https://pwa.aplikasi-hub.my.id',
	'https://pwa-karyawan*.vercel.app',
	'https://admin.aplikasi-hub.my.id',
	'https://app.aplikasi-hub.my.id',
];

function parseAllowedOrigins(rawValue = '') {
	const parsed = rawValue
		.split(',')
		.map((item) => item.trim().replace(/\/+$/, ''))
		.filter(Boolean);

	return [...new Set([...DEFAULT_ALLOWED_ORIGINS, ...parsed])];
}

function escapeRegex(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildOriginPattern(originPattern) {
	const normalizedPattern = String(originPattern || '')
		.trim()
		.replace(/\/+$/, '');

	if (!normalizedPattern) {
		return null;
	}

	if (!normalizedPattern.includes('*')) {
		return normalizedPattern;
	}

	return new RegExp(`^${escapeRegex(normalizedPattern).replace(/\\\*/g, '.*')}$`);
}

const allowedOrigins = parseAllowedOrigins(process.env.CORS_ALLOWED_ORIGINS || '');
const allowedOriginPatterns = allowedOrigins.map(buildOriginPattern).filter(Boolean);

function isOriginAllowed(origin) {
	const normalizedOrigin = String(origin || '')
		.trim()
		.replace(/\/+$/, '');

	return allowedOriginPatterns.some((allowedOriginPattern) => {
		if (allowedOriginPattern instanceof RegExp) {
			return allowedOriginPattern.test(normalizedOrigin);
		}

		return allowedOriginPattern === normalizedOrigin;
	});
}

app.use(
	cors({
		origin(origin, callback) {
			if (!origin) {
				callback(null, true);
				return;
			}

			if (isOriginAllowed(origin)) {
				callback(null, true);
				return;
			}

			callback(
				Object.assign(new Error(`Origin ${origin} tidak diizinkan oleh CORS.`), {
					statusCode: 403,
				}),
			);
		},
		credentials: true,
	}),
);

// Security headers
app.use(
	helmet({
		contentSecurityPolicy: false,
		crossOriginEmbedderPolicy: false,
	}),
);

// Response compression
app.use(compression());

// JSON body size limit (prevent large payload DoS)
app.use(express.json({ limit: '1mb' }));

function rateLimitHandler(message) {
	return (req, res, next, options) => {
		const resetSeconds = Number(res.getHeader('RateLimit-Reset'));
		const retryAfterSeconds =
			Number.isFinite(resetSeconds) && resetSeconds > 0
				? Math.ceil(resetSeconds)
				: Math.ceil((options?.windowMs || 15 * 60 * 1000) / 1000);
		res.setHeader('Retry-After', String(retryAfterSeconds));
		return res.status(429).json({ message, retryAfterSeconds });
	};
}

function hashRateLimitKey(prefix, value) {
	return crypto.createHash('sha256').update(`${prefix}:${value}`).digest('hex');
}

function extractAdminIdFromMfaToken(req) {
	const token = req.body?.challengeToken || req.body?.setupToken;
	if (!token || typeof token !== 'string') return null;
	try {
		const encodedPayload = token.split('.')[1];
		if (!encodedPayload) return null;
		const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
		if (payload?.type === 'mfa-challenge') {
			const verified = verifyMfaToken('mfa-challenge-token', token);
			return verified?.sub ? String(verified.sub) : null;
		}
		if (payload?.type === 'mfa-setup') {
			const verified = verifyMfaToken('mfa-setup-token', token);
			return verified?.sub ? String(verified.sub) : null;
		}
		return null;
	} catch {
		return null;
	}
}

// Rate limiting untuk endpoint auth
const authRateLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 20, // max 20 login attempts per IP per window
	standardHeaders: true,
	legacyHeaders: false,
	handler: rateLimitHandler('Terlalu banyak percobaan login. Coba lagi dalam 15 menit.'),
});

const loginIpRateLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: 50,
	standardHeaders: true,
	legacyHeaders: false,
	keyGenerator: (req) => ipKey(req.ip),
	handler: rateLimitHandler('Terlalu banyak percobaan login. Coba lagi dalam 15 menit.'),
});

const loginNikRateLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: 10,
	standardHeaders: true,
	legacyHeaders: false,
	keyGenerator: (req) => {
		const nik = String(req.body?.nik || '').trim().toLowerCase();
		if (!nik) return ipKey(req.ip);
		return hashRateLimitKey('login-nik', nik);
	},
	handler: rateLimitHandler('Terlalu banyak percobaan login untuk NIK ini. Coba lagi dalam 15 menit.'),
});

const mfaIpRateLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: 100,
	standardHeaders: true,
	legacyHeaders: false,
	keyGenerator: (req) => ipKey(req.ip),
	handler: rateLimitHandler('Terlalu banyak percobaan verifikasi MFA. Coba lagi dalam 15 menit.'),
});

const mfaAdminRateLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: 20,
	standardHeaders: true,
	legacyHeaders: false,
	keyGenerator: (req) => {
		const adminId = extractAdminIdFromMfaToken(req);
		if (!adminId) return ipKey(req.ip);
		return `mfa-admin:${adminId}`;
	},
	handler: rateLimitHandler('Terlalu banyak percobaan verifikasi MFA. Coba lagi dalam 15 menit.'),
});

const sessionRateLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	// Banyak admin di balik satu IP kantor (NAT) bisa membuka aplikasi
	// bersamaan; batas ini hanya untuk menahan penyalahgunaan, bukan membatasi
	// jumlah admin yang sah.
	max: 300,
	standardHeaders: true,
	legacyHeaders: false,
	keyGenerator: (req) => ipKey(req.ip),
	handler: rateLimitHandler('Terlalu banyak permintaan sesi. Coba lagi dalam 15 menit.'),
});

const accountMfaRateLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: 20,
	standardHeaders: true,
	legacyHeaders: false,
	keyGenerator: (req) => `account-mfa-admin:${req.admin?.id ?? ipKey(req.ip)}`,
	handler: rateLimitHandler('Terlalu banyak percobaan verifikasi. Coba lagi dalam 15 menit.'),
});

// General API rate limiter (prevent abuse)
const apiRateLimiter = rateLimit({
	windowMs: 1 * 60 * 1000, // 1 minute
	max: 200, // max 200 requests per IP per minute
	standardHeaders: true,
	legacyHeaders: false,
	message: { message: 'Terlalu banyak request. Coba lagi nanti.' },
});

app.use('/api', apiRateLimiter);

// Request timeout (30 seconds)
app.use((req, res, next) => {
	req.setTimeout(30000);
	res.setTimeout(30000);
	next();
});

app.get('/api/health', async (req, res) => {
	try {
		await prisma.$queryRaw`SELECT 1`;
		const memUsage = process.memoryUsage();
		return res.json({
			status: 'ok',
			uptime: Math.floor(process.uptime()),
			memory: {
				rss: Math.round(memUsage.rss / 1024 / 1024),
				heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
				heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
			},
		});
	} catch (error) {
		return res.status(500).json({
			status: 'error',
			message: 'Database connection failed.',
		});
	}
});

app.post('/api/auth/session', sessionRateLimiter, handleAdminSession);
app.post('/api/auth/logout', sessionRateLimiter, handleAdminLogout);
app.use('/api/auth/mfa', mfaIpRateLimiter, mfaAdminRateLimiter, authMfaRouter);
app.use('/api/auth', loginIpRateLimiter, loginNikRateLimiter, authRouter);
app.use('/api/employee-auth', authRateLimiter, employeeAuthRouter);
app.use('/api/account', requireAdminAuth, accountMfaRateLimiter, accountSecurityRouter);
app.use('/api/employee-me', employeeMeRouter);
app.use('/api/global-search', requireAdminAuth, requireWriteRole, globalSearchRouter);
app.use('/api/dashboard', requireAdminAuth, requireWriteRole, dashboardRouter);
app.use('/api/notifications', requireAdminAuth, notificationsRouter);
app.use('/api/admin/email-workflow-failures', requireAdminAuth, requireWriteRole, emailWorkflowFailuresRouter);
app.use('/api/master/employees', requireAdminAuth, requireWriteRole, employeesRouter);
app.use('/api/master/admins', requireAdminAuth, requireSuperAdmin, adminsRouter);
app.use('/api/master/group-shifts', requireAdminAuth, requireWriteRole, groupShiftsRouter);
app.use('/api/master/master-vendors', requireAdminAuth, requireWriteRole, vendorsRouter);
app.use('/api/master/employee-documents', requireAdminAuth, requireWriteRole, employeeDocumentsRouter);
app.use('/api/master/site-approval-configs', requireAdminAuth, requireWriteRole, siteApprovalConfigsRouter);
app.use('/api/master/site-profile', requireAdminAuth, requireWriteRole, siteProfileRouter);
app.use('/api/master/sites', requireAdminAuth, requireSuperAdmin, sitesRouter);
app.use('/api/master/master-trainings', requireAdminAuth, requireWriteRole, masterTrainingsRouter);
app.use('/api/master/master-skills', requireAdminAuth, requireWriteRole, masterSkillsRouter);
app.use('/api/master/skill-assessment-periods', requireAdminAuth, requireWriteRole, skillAssessmentPeriodsRouter);
app.use('/api/master', requireAdminAuth, requireWriteRole, masterDataRouter);
app.use('/api/data-karyawan/guidance-records', requireAdminAuth, requireWriteRole, guidanceRecordsRouter);
app.use('/api/data-karyawan/job-requirement', requireAdminAuth, requireWriteRole, jobRequirementsRouter);
app.use('/api/data-karyawan/warning-letters', requireAdminAuth, requireWriteRole, warningLettersRouter);
app.use('/api/data-karyawan/employee-leaves', requireAdminAuth, requireWriteRole, employeeLeavesRouter);
app.use('/api/data-karyawan/employee-leave-database', requireAdminAuth, requireWriteRole, employeeLeaveDatabaseRouter);
app.use('/api/data-karyawan/employee-leave-balance-seeds', requireAdminAuth, requireWriteRole, employeeLeaveBalanceSeedsRouter);
app.use('/api/data-karyawan/pelatihan-karyawan', requireAdminAuth, requireWriteRole, employeeTrainingsRouter);
app.use('/api/data-karyawan/license-certifications', requireAdminAuth, requireWriteRole, licenseCertificationsRouter);
app.use('/api/data-unit/license-certifications', requireAdminAuth, requireWriteRole, unitLicenseCertificationsRouter);
app.use('/api/b3-waste/records', requireAdminAuth, requireWriteRole, b3WasteRecordsRouter);
app.use('/api/b3-waste/types', requireAdminAuth, requireWriteRole, b3WasteTypesRouter);
app.use('/api/non-b3-waste/records', requireAdminAuth, requireWriteRole, nonB3WasteRecordsRouter);
app.use('/api/non-b3-waste/types', requireAdminAuth, requireWriteRole, nonB3WasteTypesRouter);
app.use('/api/dokumen/lembar-pengiriman', requireAdminAuth, requireWriteRole, deliverySlipsRouter);
app.use('/api/admin/email-notification-settings', requireAdminAuth, requireWriteRole, emailNotificationSettingsRouter);

// Initialize cron jobs
initExpiryNotificationJob();
initMfaCleanupJob();

// Serve static frontend build (production only)
const distPath = join(__dirname, '..', 'dist');
if (existsSync(distPath)) {
	// Assets (JS/CSS dengan content-hash) boleh di-cache lama
	// index.html TIDAK boleh di-cache agar deploy baru langsung terlihat
	app.use(express.static(distPath, {
		maxAge: '1d',
		etag: true,
		setHeaders: (res, filePath) => {
			if (filePath.endsWith('index.html')) {
				res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
				res.setHeader('Pragma', 'no-cache');
				res.setHeader('Expires', '0');
			}
		},
	}));
	// SPA fallback: semua non-API route diarahkan ke index.html
	app.get(/^(?!\/api).*$/, (req, res) => {
		res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
		res.setHeader('Pragma', 'no-cache');
		res.setHeader('Expires', '0');
		res.sendFile(join(distPath, 'index.html'));
	});
}

app.use((error, req, res, next) => {
	if (res.headersSent) {
		return next(error);
	}

	console.error(error);

	if (error?.code === 'P2002') {
		return res.status(409).json({
			message: 'Data sudah ada.',
		});
	}

	if (error?.code === 'P2003') {
		return res.status(409).json({
			message: 'Data tidak bisa dihapus karena masih digunakan oleh data lain.',
		});
	}

	if (error?.statusCode) {
		return res.status(error.statusCode).json({
			message: error.message,
		});
	}

	return res.status(500).json({
		message: 'Terjadi kesalahan pada server.',
	});
});

const server = http.createServer(app);

server.on('error', (error) => {
	if (error?.code === 'EADDRINUSE') {
		console.warn(`Port ${port} sudah dipakai proses lain. Server dev tidak dijalankan ulang.`);
		return;
	}

	throw error;
});

server.listen(port, () => {
	console.log(`API server running on http://localhost:${port}`);
});

