// Format sisa waktu tunggu untuk pesan pengguna, mis. 885 -> "14 menit 45 detik".
export function formatRetryAfter(retryAfterSeconds) {
	const safeSeconds = Math.max(0, Math.ceil(Number(retryAfterSeconds) || 0));
	if (safeSeconds < 60) {
		return `${safeSeconds} detik`;
	}

	const minutes = Math.floor(safeSeconds / 60);
	const seconds = safeSeconds % 60;
	if (seconds === 0) {
		return `${minutes} menit`;
	}
	return `${minutes} menit ${seconds} detik`;
}
