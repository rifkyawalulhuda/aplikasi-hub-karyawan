import {
	clearAdminDeviceCookie,
	createAdminDeviceSession,
	findTrustedDeviceByRequest,
	readAdminDeviceToken,
	refreshAdminDeviceSession,
	revokeDeviceByToken,
} from '../lib/adminDevices.js';

function setNoStore(res) {
	res.setHeader('Cache-Control', 'no-store, private');
	res.setHeader('Pragma', 'no-cache');
}

/**
 * Perbarui sesi admin yang sudah login tanpa meminta OTP lagi.
 *
 * Autentikasi utama adalah cookie perangkat HttpOnly yang hanya dibuat
 * setelah login + verifikasi MFA. Bearer token saja TIDAK cukup untuk
 * memperbarui sesi: token yang disalin ke perangkat/browser lain tidak boleh
 * berubah menjadi perangkat tepercaya tanpa login + OTP.
 */
async function handleAdminSession(req, res) {
	setNoStore(res);

	const trusted = await findTrustedDeviceByRequest(req);
	if (trusted) {
		try {
			return res.json(
				await refreshAdminDeviceSession({
					req,
					res,
					admin: trusted.device.admin,
					device: trusted.device,
					rawToken: trusted.token,
				}),
			);
		} catch (error) {
			clearAdminDeviceCookie(res);
			return res.status(401).json({ message: error?.message || 'Sesi perangkat tidak berlaku.' });
		}
	}

	clearAdminDeviceCookie(res);
	return res.status(401).json({ message: 'Sesi perangkat tidak ditemukan. Silakan login kembali.' });
}

/**
 * Logout mencabut perangkat saat ini saja. Perangkat lain tetap tepercaya
 * sesuai permintaan "login permanen" per perangkat.
 */
async function handleAdminLogout(req, res) {
	setNoStore(res);

	const token = readAdminDeviceToken(req);
	if (token) {
		await revokeDeviceByToken(token).catch(() => {});
	}

	clearAdminDeviceCookie(res);
	return res.status(204).end();
}

export { handleAdminLogout, handleAdminSession };
