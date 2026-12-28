import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import MfaSetupSteps from '../mfaSetupSteps';

const setupData = {
	qrDataUrl: 'data:image/png;base64,AAAA',
	manualKey: 'ABCDEFGHIJKLMNOP',
};

describe('MfaSetupSteps', () => {
	it('menampilkan kode cadangan sekali dan mewajibkan konfirmasi sebelum selesai', async () => {
		const onConfirm = vi.fn().mockResolvedValue({ backupCodes: ['AAAA-BBBB-CCCC'] });
		const onFinish = vi.fn();

		render(<MfaSetupSteps setupData={setupData} onConfirm={onConfirm} onFinish={onFinish} />);

		fireEvent.change(screen.getByLabelText('Kode verifikasi 6 digit'), {
			target: { value: '123456' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Verifikasi & Aktifkan' }));

		await waitFor(() => {
			expect(onConfirm).toHaveBeenCalledWith('123456');
		});
		expect(await screen.findByText('AAAA-BBBB-CCCC')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Selesai' })).toBeDisabled();

		fireEvent.click(screen.getByLabelText('Saya sudah menyimpan kode cadangan ini di tempat aman.'));
		fireEvent.click(screen.getByRole('button', { name: 'Selesai' }));

		expect(onFinish).toHaveBeenCalledWith({ backupCodes: ['AAAA-BBBB-CCCC'] });
	});
});
