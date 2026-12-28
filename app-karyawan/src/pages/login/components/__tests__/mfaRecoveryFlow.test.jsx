import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import MfaChallengeForm from '../mfaChallengeForm';
import MfaSetupWizard from '../mfaSetupWizard';

const api = vi.hoisted(() => ({
	requestAdminMfaEmailOtp: vi.fn(),
	verifyAdminMfaChallenge: vi.fn(),
	verifyAdminMfaEmailOtp: vi.fn(),
	startAdminMfaSetup: vi.fn(),
	confirmAdminMfaSetup: vi.fn(),
	skipAdminMfaSetup: vi.fn(),
}));

vi.mock('@/services/mfaApi', () => api);

const challenge = {
	challengeToken: 'challenge-token-1',
	emailReady: true,
	emailMasked: 'ad***@example.com',
};

describe('alur pemulihan email MFA', () => {
	it('mengarahkan hasil verifikasi email OTP ke pendaftaran ulang, bukan login selesai', async () => {
		api.requestAdminMfaEmailOtp.mockResolvedValue({ message: 'Kode telah dikirim.' });
		api.verifyAdminMfaEmailOtp.mockResolvedValue({
			message: 'Verifikasi email berhasil.',
			setupToken: 'setup-recovery-1',
			mode: 'recovery',
			canSkip: false,
		});

		const onVerified = vi.fn();
		const onSetupRequired = vi.fn();

		render(
			<MfaChallengeForm
				challenge={challenge}
				onVerified={onVerified}
				onSetupRequired={onSetupRequired}
				onBack={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Kehilangan akses ke authenticator?' }));
		await waitFor(() => expect(screen.getByLabelText('Kode email 6 digit')).toBeInTheDocument());

		fireEvent.change(screen.getByLabelText('Kode email 6 digit'), { target: { value: '123456' } });
		fireEvent.click(screen.getByRole('button', { name: 'Verifikasi Email' }));

		await waitFor(() =>
			expect(onSetupRequired).toHaveBeenCalledWith(
				expect.objectContaining({ setupToken: 'setup-recovery-1', mode: 'recovery' }),
			),
		);
		expect(onVerified).not.toHaveBeenCalled();
	});

	it('langsung membuka QR saat setup pemulihan sudah melewati verifikasi email', async () => {
		api.startAdminMfaSetup.mockResolvedValue({
			otpauthUri: 'otpauth://totp/test',
			qrDataUrl: 'data:image/png;base64,AAAA',
			manualKey: 'ABCDEFGHIJKLMNOP',
		});

		render(
			<MfaSetupWizard
				setup={{
					setupToken: 'setup-recovery-1',
					mode: 'recovery',
					emailVerified: true,
					emailReady: true,
					emailMasked: 'ad***@example.com',
				}}
				onComplete={vi.fn()}
				onSkipComplete={vi.fn()}
				onBack={vi.fn()}
			/>,
		);

		await waitFor(() => expect(api.startAdminMfaSetup).toHaveBeenCalledWith({ setupToken: 'setup-recovery-1' }));
		expect(screen.queryByText(/Verifikasi email pemulihan/i)).not.toBeInTheDocument();
		expect(await screen.findByDisplayValue('ABCDEFGHIJKLMNOP')).toBeInTheDocument();
	});
});
