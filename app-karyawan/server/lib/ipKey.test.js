import { describe, expect, it } from 'vitest';

import { ipKey, normalizeIp } from './ipKey.js';

describe('ipKey', () => {
	it('menormalkan IPv6 panjang dan pendek ke key yang sama', () => {
		expect(normalizeIp('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8:0:0:0:0:0:1');
		expect(normalizeIp('2001:db8::1')).toBe('2001:db8:0:0:0:0:0:1');
		expect(ipKey('2001:DB8::1')).toBe('ip:2001:db8:0:0:0:0:0:1');
	});

	it('menormalkan IPv4 dan IPv4-mapped IPv6', () => {
		expect(ipKey(' 203.0.113.7 ')).toBe('ip:203.0.113.7');
		expect(ipKey('::ffff:203.0.113.7')).toBe('ip:203.0.113.7');
	});

	it('membuang zone id IPv6 dan memakai fallback aman', () => {
		expect(normalizeIp('fe80::1%eth0')).toBe('fe80:0:0:0:0:0:0:1');
		expect(ipKey(null)).toBe('ip:unknown');
		expect(ipKey('bukan-ip')).toBe('ip:unknown');
	});
});
