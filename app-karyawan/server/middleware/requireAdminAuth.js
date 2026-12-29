import prisma from '../lib/prisma.js';
import { getAdminEmail, getAdminFullName, getAdminNik } from '../lib/adminIdentity.js';
import { verifyAdminAccessToken } from '../lib/adminSession.js';
import { assertAdminDeviceAccess } from '../lib/adminDevices.js';

async function requireAdminAuth(req, res, next) {
	try {
		const authorizationHeader = req.headers.authorization || '';
		const [scheme, token] = authorizationHeader.split(' ');

		if (scheme !== 'Bearer' || !token) {
			return res.status(401).json({ message: 'Akses ditolak. Silakan login admin terlebih dahulu.' });
		}

		const payload = verifyAdminAccessToken(token);

		// Token sementara MFA memakai kunci tanda tangan berbeda, tetapi tetap
		// ditolak secara eksplisit bila scope bukan token akses penuh.
		if (payload.scope !== 'admin-access') {
			return res.status(401).json({ message: 'Token tidak valid.' });
		}

		if (!(await assertAdminDeviceAccess(req, payload))) {
			return res.status(401).json({ message: 'Perangkat tidak dikenali. Silakan login kembali.' });
		}

		const admin = await prisma.masterAdmin.findUnique({
			where: { id: Number(payload.sub) },
			include: {
				employee: true,
			},
		});

		if (!admin) {
			return res.status(401).json({ message: 'Akun admin tidak ditemukan.' });
		}

		const expectedTokenVersion = admin.tokenVersion ?? 0;
		const tokenVersion = typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0;

		if (tokenVersion !== expectedTokenVersion) {
			return res.status(401).json({ message: 'Sesi sudah tidak berlaku. Silakan login kembali.' });
		}

		req.admin = {
			id: admin.id,
			role: admin.role,
			employeeId: admin.employeeId ?? null,
			siteId: admin.siteId ?? null,
			employee: admin.employee,
			fullName: getAdminFullName(admin),
			email: getAdminEmail(admin),
			employeeNo: getAdminNik(admin),
		};

		return next();
	} catch (error) {
		const status = error?.statusCode || 401;
		return res.status(status).json({
			message: error?.message || 'Akses ditolak. Silakan login kembali.',
		});
	}
}

export default requireAdminAuth;
