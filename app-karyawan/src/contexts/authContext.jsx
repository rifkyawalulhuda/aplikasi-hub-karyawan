import { createContext, useContext, useEffect, useMemo, useState } from 'react';

import {
	ADMIN_AUTH_STORAGE_KEY,
	ADMIN_SESSION_EXPIRED_EVENT,
	ADMIN_SESSION_REFRESHED_EVENT,
	clearAdminLogoutPending,
	clearStoredAdminSession,
	isAdminLogoutPending,
	isStoredAdminSessionExpired,
	markAdminLogoutPending,
	readStoredAdminSession,
	writeStoredAdminSession,
} from '@/services/adminAuthStorage';
import { refreshAdminSession, revokeAdminSession } from '@/services/adminSessionService';

const AuthContext = createContext(null);

function AuthProvider({ children }) {
	const [user, setUser] = useState(() => readStoredAdminSession());
	const [authStatus, setAuthStatus] = useState('loading');

	useEffect(() => {
		let cancelled = false;

		const bootstrap = async () => {
			// Logout yang sempat gagal karena offline harus diselesaikan dulu
			// dan tidak boleh berubah menjadi auto-login dari cookie perangkat.
			if (isAdminLogoutPending()) {
				try {
					const revoked = await revokeAdminSession();
					if (revoked) clearAdminLogoutPending();
				} catch {
					// Biarkan penanda; percobaan berikutnya mengulang revoke.
				}
				if (cancelled) return;
				clearStoredAdminSession();
				setUser(null);
				setAuthStatus('anonymous');
				return;
			}

			try {
				const session = await refreshAdminSession();
				if (cancelled) return;

				// refreshAdminSession() mengembalikan sesi yang sudah diratakan
				// ({ ...user, accessToken, expiresAt }), jadi jangan cek `.user`.
				if (session?.accessToken) {
					writeStoredAdminSession(session);
					setUser(session);
					setAuthStatus('authenticated');
					return;
				}

				clearStoredAdminSession();
				setUser(null);
				setAuthStatus('anonymous');
			} catch {
				if (cancelled) return;
				const storedSession = readStoredAdminSession();
				if (storedSession?.accessToken && !isStoredAdminSessionExpired(storedSession)) {
					setUser(storedSession);
					setAuthStatus('authenticated');
					return;
				}
				clearStoredAdminSession();
				setUser(null);
				setAuthStatus('anonymous');
			}
		};

		bootstrap();

		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		const handleStorage = (event) => {
			if (event.key !== ADMIN_AUTH_STORAGE_KEY) return;
			const nextUser = readStoredAdminSession();
			setUser(nextUser);
			setAuthStatus(nextUser?.accessToken ? 'authenticated' : 'anonymous');
		};

		const handleRefreshed = (event) => {
			if (!event.detail?.accessToken) return;
			setUser(event.detail);
			setAuthStatus('authenticated');
		};

		const handleExpired = () => {
			clearStoredAdminSession();
			setUser(null);
			setAuthStatus('anonymous');
		};

		window.addEventListener('storage', handleStorage);
		window.addEventListener(ADMIN_SESSION_REFRESHED_EVENT, handleRefreshed);
		window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpired);

		return () => {
			window.removeEventListener('storage', handleStorage);
			window.removeEventListener(ADMIN_SESSION_REFRESHED_EVENT, handleRefreshed);
			window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpired);
		};
	}, []);

	const value = useMemo(
		() => ({
			user,
			authStatus,
			isAuthenticated: authStatus === 'authenticated' && Boolean(user?.accessToken),
			login: (nextUser) => {
				clearAdminLogoutPending();
				writeStoredAdminSession(nextUser);
				setUser(nextUser);
				setAuthStatus('authenticated');
			},
			updateSession: (patch) => {
				setUser((currentUser) => {
					const nextUser = { ...(currentUser || {}), ...(patch || {}) };
					writeStoredAdminSession(nextUser);
					return nextUser;
				});
			},
			logout: async () => {
				// Tandai dulu: bila server tidak terjangkau, aplikasi tidak
				// boleh memulihkan sesi dari cookie perangkat saat dibuka lagi.
				markAdminLogoutPending();
				try {
					const revoked = await revokeAdminSession();
					if (revoked) clearAdminLogoutPending();
				} catch {
					// Penanda logout tetap tersimpan; revoke diulang saat boot.
				}
				clearStoredAdminSession();
				setUser(null);
				setAuthStatus('anonymous');
			},
		}),
		[user, authStatus],
	);

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

function useAuth() {
	const context = useContext(AuthContext);

	if (!context) {
		throw new Error('useAuth harus digunakan di dalam AuthProvider.');
	}

	return context;
}

export { AuthProvider, readStoredAdminSession, useAuth };
