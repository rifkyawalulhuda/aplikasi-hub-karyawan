import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import MfaCodeFields from '../mfaCodeFields';

describe('MfaCodeFields', () => {
	it('menampilkan peringatan dan menonaktifkan input saat terkunci', () => {
		render(<MfaCodeFields method="totp" code="" onCodeChange={() => {}} lockRemaining={30} />);

		expect(screen.getByText(/Terlalu banyak percobaan/i)).toBeInTheDocument();
		expect(screen.getByLabelText('Kode 6 digit')).toBeDisabled();
	});

	it('memanggil perubahan metode saat memilih kode cadangan', () => {
		const onMethodChange = vi.fn();
		render(<MfaCodeFields method="totp" code="" onCodeChange={() => {}} onMethodChange={onMethodChange} />);

		fireEvent.click(screen.getByText('Kode Cadangan'));

		expect(onMethodChange).toHaveBeenCalledWith('backup_code');
	});
});
