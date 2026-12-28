import { isIP } from 'net';

// express-rate-limit v7 belum mengekspor `ipKeyGenerator`, jadi normalisasi
// IPv6 dilakukan di sini agar key limiter konsisten untuk bentuk panjang
// (`2001:db8:0:0:0:0:0:1`) maupun pendek (`2001:db8::1`).
function expandIpv6(value) {
	const raw = value.toLowerCase();
	const parts = raw.split('::');

	if (parts.length > 2) return null;

	const head = parts[0] ? parts[0].split(':') : [];
	const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
	const groups = [...head];

	if (parts.length === 2) {
		const missing = 8 - head.length - tail.length;
		if (missing < 0) return null;
		for (let index = 0; index < missing; index += 1) groups.push('0');
		groups.push(...tail);
	}

	if (groups.length !== 8) return null;

	const normalized = [];
	for (const group of groups) {
		if (!/^[0-9a-f]{0,4}$/i.test(group)) return null;
		normalized.push(Number.parseInt(group || '0', 16).toString(16));
	}

	return normalized.join(':');
}

function normalizeIp(value) {
	const raw = String(value || '')
		.trim()
		.toLowerCase();

	if (!raw) return null;

	const withoutZone = raw.includes('%') ? raw.slice(0, raw.indexOf('%')) : raw;
	const mappedIpv4 = withoutZone.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);

	if (mappedIpv4 && isIP(mappedIpv4[1]) === 4) {
		return mappedIpv4[1];
	}

	if (isIP(withoutZone) === 4) return withoutZone;
	if (isIP(withoutZone) !== 6) return null;

	const expanded = expandIpv6(withoutZone);

	return expanded || withoutZone;
}

function ipKey(value) {
	return `ip:${normalizeIp(value) || 'unknown'}`;
}

export { ipKey, normalizeIp };
