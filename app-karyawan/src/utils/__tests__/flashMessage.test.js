import { beforeEach, describe, expect, it } from 'vitest';

import { consumeFlashMessage, setFlashMessage } from '../flashMessage';

const STORAGE_KEY = 'hub-karyawan-flash-message';

beforeEach(() => {
	window.sessionStorage.clear();
});

describe('flashMessage', () => {
	it('stores a message and returns it once', () => {
		setFlashMessage('Logout berhasil.', 'success');

		expect(consumeFlashMessage()).toEqual({ message: 'Logout berhasil.', variant: 'success' });
		expect(consumeFlashMessage()).toBeNull();
	});

	it('defaults the variant to success', () => {
		setFlashMessage('Tersimpan.');

		expect(consumeFlashMessage()).toEqual({ message: 'Tersimpan.', variant: 'success' });
	});

	it('ignores malformed stored data', () => {
		window.sessionStorage.setItem(STORAGE_KEY, '{not-json');

		expect(consumeFlashMessage()).toBeNull();
		expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
	});

	it('does nothing when the message is empty', () => {
		setFlashMessage('');

		expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
	});
});
