const STORAGE_KEY = 'hub-karyawan-flash-message';

/**
 * Simpan pesan singkat yang harus ditampilkan pada halaman berikutnya.
 *
 * Snackbar yang di-enqueue tepat sebelum pindah route bisa hilang karena
 * container notistack ikut transisi unmount/remount. Menyimpan pesan di
 * sessionStorage lalu menampilkannya setelah halaman tujuan siap membuat
 * konfirmasi (mis. "Logout berhasil.") selalu terlihat.
 */
export function setFlashMessage(message, variant = 'success') {
	if (typeof window === 'undefined' || !message) return;

	try {
		window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ message, variant }));
	} catch {
		// sessionStorage bisa diblokir; abaikan agar logout tetap berjalan.
	}
}

export function consumeFlashMessage() {
	if (typeof window === 'undefined') return null;

	try {
		const raw = window.sessionStorage.getItem(STORAGE_KEY);
		if (!raw) return null;
		window.sessionStorage.removeItem(STORAGE_KEY);
		const parsed = JSON.parse(raw);
		if (!parsed?.message) return null;
		return {
			message: String(parsed.message),
			variant: typeof parsed.variant === 'string' ? parsed.variant : 'success',
		};
	} catch {
		return null;
	}
}

export default consumeFlashMessage;
