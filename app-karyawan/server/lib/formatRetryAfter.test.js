import { describe, expect, it } from 'vitest';

import { formatRetryAfter } from './formatRetryAfter.js';

describe('formatRetryAfter', () => {
	it('menampilkan detik bila kurang dari satu menit', () => {
		expect(formatRetryAfter(45)).toBe('45 detik');
		expect(formatRetryAfter(1)).toBe('1 detik');
	});

	it('menampilkan menit dan detik untuk sisa waktu panjang', () => {
		expect(formatRetryAfter(885)).toBe('14 menit 45 detik');
		expect(formatRetryAfter(61)).toBe('1 menit 1 detik');
	});

	it('menghilangkan bagian detik bila pas kelipatan menit', () => {
		expect(formatRetryAfter(60)).toBe('1 menit');
		expect(formatRetryAfter(900)).toBe('15 menit');
	});

	it('membulatkan ke atas dan menangani nilai tidak valid', () => {
		expect(formatRetryAfter(59.2)).toBe('1 menit');
		expect(formatRetryAfter(0)).toBe('0 detik');
		expect(formatRetryAfter(-5)).toBe('0 detik');
		expect(formatRetryAfter('abc')).toBe('0 detik');
	});
});
