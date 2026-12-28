import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import MfaChallengeForm from '../mfaChallengeForm';

describe('MfaChallengeForm', () => {
	it('membuka alur email pemulihan saat pengguna kehilangan authenticator', () => {
		render(
			<MfaChallengeForm
				challenge={{ challengeToken: 'signed-token', emailReady: true }}
				onVerified={vi.fn()}
				onBack={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByText('Kehilangan akses ke authenticator?'));

		expect(screen.getByLabelText('Kode email 6 digit')).toBeInTheDocument();
	});

	it('menampilkan petunjuk super admin bila email pemulihan belum tersedia', () => {
		render(
			<MfaChallengeForm
				challenge={{ challengeToken: 'signed-token', emailReady: false }}
				onVerified={vi.fn()}
				onBack={vi.fn()}
			/>,
		);

		expect(screen.getByText(/Hubungi Super Admin/i)).toBeInTheDocument();
	});
});
