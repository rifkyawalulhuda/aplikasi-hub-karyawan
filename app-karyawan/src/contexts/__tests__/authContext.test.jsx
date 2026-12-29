import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '@/contexts/authContext';
import { ADMIN_AUTH_STORAGE_KEY } from '@/services/adminAuthStorage';

vi.mock('@/services/adminSessionService', () => ({
	refreshAdminSession: vi.fn(),
	revokeAdminSession: vi.fn(),
}));

import { refreshAdminSession } from '@/services/adminSessionService';

function AuthProbe() {
	const { authStatus, isAuthenticated, user } = useAuth();

	return (
		<div>
			<span data-testid="status">{authStatus}</span>
			<span data-testid="authenticated">{String(isAuthenticated)}</span>
			<span data-testid="nik">{user?.nik || ''}</span>
		</div>
	);
}

describe('AuthProvider bootstrap', () => {
	beforeEach(() => {
		window.localStorage.clear();
		refreshAdminSession.mockReset();
	});

	it('memulihkan sesi dari respons refresh yang sudah diratakan', async () => {
		// refreshAdminSession() menormalisasi respons server menjadi
		// { ...user, accessToken, expiresAt } tanpa properti .user.
		refreshAdminSession.mockResolvedValue({
			id: 49,
			role: 'admin',
			name: 'Admin Dummy',
			nik: 'CLC001',
			accessToken: 'token-uji',
			expiresAt: '2030-01-01T00:00:00.000Z',
		});

		render(
			<AuthProvider>
				<AuthProbe />
			</AuthProvider>,
		);

		await waitFor(() => {
			expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
		});

		expect(screen.getByTestId('authenticated')).toHaveTextContent('true');
		expect(screen.getByTestId('nik')).toHaveTextContent('CLC001');
		expect(window.localStorage.getItem(ADMIN_AUTH_STORAGE_KEY)).toContain('token-uji');
	});

	it('menjadi anonymous bila perangkat tidak lagi tepercaya', async () => {
		refreshAdminSession.mockResolvedValue(null);

		render(
			<AuthProvider>
				<AuthProbe />
			</AuthProvider>,
		);

		await waitFor(() => {
			expect(screen.getByTestId('status')).toHaveTextContent('anonymous');
		});

		expect(screen.getByTestId('authenticated')).toHaveTextContent('false');
		expect(window.localStorage.getItem(ADMIN_AUTH_STORAGE_KEY)).toBeNull();
	});
});
