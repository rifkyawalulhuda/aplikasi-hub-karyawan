import { createContext, useContext, useEffect, useMemo, useState } from 'react';

import EMPLOYEE_AUTH_STORAGE_KEY from '@/constants/employeePortal';
import {
	EMPLOYEE_SESSION_EXPIRED_EVENT,
	EMPLOYEE_SESSION_REFRESHED_EVENT,
	clearEmployeeLogoutPending,
	clearStoredEmployeeSession,
	isEmployeeLogoutPending,
	isStoredEmployeeSessionExpired,
	readStoredEmployeeSession,
	writeStoredEmployeeSession,
} from '@/services/employeeAuthStorage';
import { ensureEmployeeSessionRefreshed, revokeEmployeeSession } from '@/services/employeeSessionService';

const EmployeeAuthContext = createContext(null);

function clearStoredSession() {
	clearStoredEmployeeSession();
}

function readStoredSession() {
	return readStoredEmployeeSession();
}

function EmployeeAuthProvider({ children }) {
	const [session, setSession] = useState(() => readStoredSession());
	const [authStatus, setAuthStatus] = useState('loading');

	useEffect(() => {
		let active = true;

		const readStoredShortSession = () => {
			const stored = readStoredSession();
			if (!stored?.accessToken || !stored?.user) return null;
			if (isStoredEmployeeSessionExpired(stored)) return null;
			return stored;
		};

		const bootstrapSession = async () => {
			setAuthStatus('loading');

			if (isEmployeeLogoutPending()) {
				const revoked = await revokeEmployeeSession();
				if (!active) return;
				if (!revoked) {
					// Tetap simpan penanda pending agar percobaan berikutnya
					// mencabut cookie perangkat yang mungkin masih ada.
					clearStoredSession();
					setSession(null);
					setAuthStatus('anonymous');
					return;
				}
				clearStoredSession();
				setSession(null);
				setAuthStatus('anonymous');
				return;
			}

			try {
				const refreshed = await ensureEmployeeSessionRefreshed({ force: true });
				if (!active) return;

				if (refreshed) {
					setSession(refreshed);
					setAuthStatus('authenticated');
					return;
				}

				// Perangkat tidak lagi tepercaya (pernah logout, ganti password,
				// atau cookie dihapus).
				clearStoredSession();
				setSession(null);
				setAuthStatus('anonymous');
			} catch {
				if (!active) return;
				const stored = readStoredShortSession();
				if (stored) {
					setSession(stored);
					setAuthStatus('authenticated');
				} else {
					setSession(null);
					setAuthStatus('anonymous');
				}
			}
		};

		bootstrapSession();

		const handleStorage = (event) => {
			if (event.key === EMPLOYEE_AUTH_STORAGE_KEY) {
				setSession(readStoredSession());
			}
		};
		const handleRefreshed = (event) => {
			if (event.detail) {
				setSession(event.detail);
				setAuthStatus('authenticated');
			}
		};
		const handleExpired = () => {
			clearStoredSession();
			clearEmployeeLogoutPending();
			setSession(null);
			setAuthStatus('anonymous');
		};

		window.addEventListener('storage', handleStorage);
		window.addEventListener(EMPLOYEE_SESSION_REFRESHED_EVENT, handleRefreshed);
		window.addEventListener(EMPLOYEE_SESSION_EXPIRED_EVENT, handleExpired);

		return () => {
			active = false;
			window.removeEventListener('storage', handleStorage);
			window.removeEventListener(EMPLOYEE_SESSION_REFRESHED_EVENT, handleRefreshed);
			window.removeEventListener(EMPLOYEE_SESSION_EXPIRED_EVENT, handleExpired);
		};
	}, []);

	const value = useMemo(
		() => ({
			session,
			user: session?.user || null,
			accessToken: session?.accessToken || null,
			isAuthenticated: Boolean(session?.accessToken && session?.user),
			authStatus,
			login: (nextSession) => {
				writeStoredEmployeeSession(nextSession);
				setSession(nextSession);
				setAuthStatus('authenticated');
			},
			logout: async () => {
				// Kosongkan UI lebih dulu; pencabutan perangkat di server tetap
				// dijalankan dan ditandai pending bila jaringan gagal.
				clearStoredSession();
				setSession(null);
				setAuthStatus('anonymous');
				await revokeEmployeeSession();
			},
		}),
		[session, authStatus],
	);

	return <EmployeeAuthContext.Provider value={value}>{children}</EmployeeAuthContext.Provider>;
}

function useEmployeeAuth() {
	const context = useContext(EmployeeAuthContext);

	if (!context) {
		throw new Error('useEmployeeAuth harus digunakan di dalam EmployeeAuthProvider.');
	}

	return context;
}

export { EmployeeAuthProvider, clearStoredSession, readStoredSession, useEmployeeAuth };
