import getApiBaseUrl from './apiConfig';
import { getStoredAdminAccessToken } from './adminAuthStorage';
import { expireAdminSession, persistRefreshedAdminSession, refreshAdminSession } from './adminSessionService';

export { getApiBaseUrl };

function buildRequestError({ status, data, responseText }) {
	const fallbackMessage = responseText
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/^Error:\s*/i, '')
		.trim();
	const error = new Error(data?.message || fallbackMessage || 'Request failed.');
	error.status = status;
	error.data = data || null;
	return error;
}

function getDownloadFileName(contentDisposition, fallbackFileName = 'download.xlsx') {
	if (!contentDisposition) {
		return fallbackFileName;
	}

	const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);

	if (utf8Match?.[1]) {
		return decodeURIComponent(utf8Match[1]);
	}

	const asciiMatch = contentDisposition.match(/filename="?([^";]+)"?/i);

	if (asciiMatch?.[1]) {
		return asciiMatch[1];
	}

	return fallbackFileName;
}

function shouldAttachAdminAuth(path) {
	const normalizedPath = String(path || '');

	return (
		!normalizedPath.includes('/auth/login') &&
		!normalizedPath.includes('/auth/mfa') &&
		!normalizedPath.includes('/auth/session') &&
		!normalizedPath.includes('/auth/logout') &&
		!normalizedPath.includes('/employee-auth') &&
		!normalizedPath.includes('/employee-me')
	);
}

function buildHeaders(path, options = {}) {
	const isFormData = options.body instanceof FormData;
	const headers = isFormData
		? {
				...(options.headers || {}),
		  }
		: {
				'Content-Type': 'application/json',
				...(options.headers || {}),
		  };
	const adminAccessToken = shouldAttachAdminAuth(path) ? getStoredAdminAccessToken() : null;

	if (adminAccessToken && !headers.Authorization) {
		headers.Authorization = `Bearer ${adminAccessToken}`;
	}

	return headers;
}

let adminSessionRefreshInFlight = null;
let adminSessionRefreshCooldownUntil = 0;
const ADMIN_SESSION_REFRESH_COOLDOWN_MS = 15 * 1000;

/**
 * Refresh sesi sekali untuk banyak request paralel. 401 berarti perangkat
 * tidak lagi tepercaya; error jaringan/429 tidak boleh memaksa logout.
 */
async function ensureAdminSessionRefreshed() {
	if (Date.now() < adminSessionRefreshCooldownUntil) return null;

	if (!adminSessionRefreshInFlight) {
		adminSessionRefreshInFlight = refreshAdminSession()
			.then((session) => {
				if (!session) {
					adminSessionRefreshCooldownUntil = Date.now() + ADMIN_SESSION_REFRESH_COOLDOWN_MS;
					expireAdminSession();
					return null;
				}
				persistRefreshedAdminSession(session);
				return session;
			})
			.catch(() => {
				adminSessionRefreshCooldownUntil = Date.now() + ADMIN_SESSION_REFRESH_COOLDOWN_MS;
				return null;
			})
			.finally(() => {
				adminSessionRefreshInFlight = null;
			});
	}

	return adminSessionRefreshInFlight;
}

function shouldRefreshAfterUnauthorized(path) {
	return shouldAttachAdminAuth(path);
}

export async function downloadFile(url, fallbackFileName = 'download.xlsx') {
	const performRequest = () =>
		fetch(url, {
			credentials: 'include',
			headers: buildHeaders(url),
		});

	let response = await performRequest();

	if (response.status === 401 && shouldRefreshAfterUnauthorized(url)) {
		const refreshed = await ensureAdminSessionRefreshed();
		if (refreshed) {
			response = await performRequest();
		}
	}

	const contentType = response.headers.get('content-type') || '';

	if (!response.ok) {
		const data = contentType.includes('application/json') ? await response.json() : null;
		const responseText = contentType.includes('application/json') ? '' : await response.text();
		throw buildRequestError({
			status: response.status,
			data,
			responseText,
		});
	}

	const blob = await response.blob();
	const objectUrl = window.URL.createObjectURL(blob);
	const link = document.createElement('a');

	link.href = objectUrl;
	link.download = getDownloadFileName(response.headers.get('content-disposition'), fallbackFileName);
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	window.URL.revokeObjectURL(objectUrl);
}

/**
 * Appends a siteId query parameter to a URL path.
 * If siteId is null/undefined, returns the path unchanged.
 * Handles paths that already contain query parameters.
 */
export function appendSiteIdParam(path, siteId) {
	if (siteId == null) {
		return path;
	}

	const separator = path.includes('?') ? '&' : '?';
	return `${path}${separator}siteId=${siteId}`;
}

async function apiRequest(path, options = {}) {
	const performRequest = () =>
		fetch(`${getApiBaseUrl()}${path}`, {
			...options,
			credentials: 'include',
			headers: buildHeaders(path, options),
		});

	let response = await performRequest();

	if (response.status === 401 && shouldRefreshAfterUnauthorized(path)) {
		const refreshed = await ensureAdminSessionRefreshed();
		if (refreshed) {
			response = await performRequest();
		}
	}

	if (response.status === 204) {
		return null;
	}

	const contentType = response.headers.get('content-type') || '';
	const responseText = contentType.includes('application/json') ? '' : await response.text();
	const data = contentType.includes('application/json') ? await response.json() : null;

	if (!response.ok) {
		throw buildRequestError({
			status: response.status,
			data,
			responseText,
		});
	}

	return data;
}

export default apiRequest;
