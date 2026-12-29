import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, vi, describe, it, expect } from 'vitest';

import LoggedUser from '../loggedUser';
import { Provider as SnackbarProvider } from '@/components/snackbar';
import FlashMessageToast from '@/components/snackbar/flashMessageToast';

const logoutMock = vi.fn();

vi.mock('@/contexts/authContext', () => ({
	useAuth: () => ({
		user: { name: 'Admin Test', role: 'admin', nik: 'CLC-068', mfaEnabled: true },
		logout: logoutMock,
	}),
}));

vi.mock('@/store', () => ({
	useDispatch: () => vi.fn(),
	useSelector: () => 'light',
}));

vi.mock('@/store/theme', () => ({
	setConfigKey: vi.fn((payload) => ({ type: 'theme/setConfigKey', payload })),
}));

vi.mock('@/store/theme/selectors', () => ({
	selectThemeMode: () => 'light',
}));

function renderLoggedUser() {
	return render(
		<MemoryRouter initialEntries={['/dashboard']}>
			<SnackbarProvider>
				<Routes>
					<Route path="/dashboard" element={<LoggedUser />} />
					<Route
						path="/login"
						element={
							<>
								<div>Halaman Login</div>
								<FlashMessageToast />
							</>
						}
					/>
				</Routes>
			</SnackbarProvider>
		</MemoryRouter>,
	);
}

describe('LoggedUser logout', () => {
	beforeEach(() => {
		window.sessionStorage.clear();
		logoutMock.mockClear();
	});

	it('shows a confirmation dialog before logging out', async () => {
		renderLoggedUser();

		fireEvent.click(screen.getByLabelText('Menu pengguna Admin Test'));
		fireEvent.click(screen.getByRole('menuitem', { name: /logout/i }));

		expect(screen.getByText('Konfirmasi Logout')).toBeTruthy();
		expect(logoutMock).not.toHaveBeenCalled();
		expect(screen.queryByText('Halaman Login')).toBeNull();
	});

	it('does not log out when the confirmation is cancelled', async () => {
		renderLoggedUser();

		fireEvent.click(screen.getByLabelText('Menu pengguna Admin Test'));
		fireEvent.click(screen.getByRole('menuitem', { name: /logout/i }));
		fireEvent.click(screen.getByRole('button', { name: 'Batal' }));

		expect(logoutMock).not.toHaveBeenCalled();
		await waitFor(() => {
			expect(screen.queryByText('Konfirmasi Logout')).toBeNull();
		});
	});

	it('shows a success toast after logging out', async () => {
		renderLoggedUser();

		fireEvent.click(screen.getByLabelText('Menu pengguna Admin Test'));
		fireEvent.click(screen.getByRole('menuitem', { name: /logout/i }));
		fireEvent.click(screen.getByRole('button', { name: 'Ya, Logout' }));

		expect(logoutMock).toHaveBeenCalledTimes(1);
		await waitFor(() => {
			expect(screen.getByText('Halaman Login')).toBeTruthy();
		});
		await waitFor(() => {
			expect(screen.getByText('Logout berhasil.')).toBeTruthy();
		});
	});
});
