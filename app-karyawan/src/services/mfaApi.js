import apiRequest from './api';

function jsonBody(payload) {
	return JSON.stringify(payload);
}

export function loginAdmin({ nik, password }) {
	return apiRequest('/auth/login', {
		method: 'POST',
		body: jsonBody({ nik, password }),
	});
}

export function verifyAdminMfaChallenge({ challengeToken, method, code }) {
	return apiRequest('/auth/mfa/verify', {
		method: 'POST',
		body: jsonBody({ challengeToken, method, code }),
	});
}

export function requestAdminMfaEmailOtp({ challengeToken, setupToken }) {
	return apiRequest('/auth/mfa/email-otp/request', {
		method: 'POST',
		body: jsonBody({ ...(challengeToken ? { challengeToken } : {}), ...(setupToken ? { setupToken } : {}) }),
	});
}

export function verifyAdminMfaEmailOtp({ challengeToken, setupToken, code }) {
	return apiRequest('/auth/mfa/email-otp/verify', {
		method: 'POST',
		body: jsonBody({
			...(challengeToken ? { challengeToken } : {}),
			...(setupToken ? { setupToken } : {}),
			code,
		}),
	});
}

export function startAdminMfaSetup({ setupToken }) {
	return apiRequest('/auth/mfa/setup/start', {
		method: 'POST',
		body: jsonBody({ setupToken }),
	});
}

export function confirmAdminMfaSetup({ setupToken, code }) {
	return apiRequest('/auth/mfa/setup/confirm', {
		method: 'POST',
		body: jsonBody({ setupToken, code }),
	});
}

export function skipAdminMfaSetup({ setupToken }) {
	return apiRequest('/auth/mfa/skip', {
		method: 'POST',
		body: jsonBody({ setupToken }),
	});
}

export function getAccountMfa() {
	return apiRequest('/account/mfa');
}

export function startAccountMfaSetup(payload) {
	return apiRequest('/account/mfa/setup/start', {
		method: 'POST',
		body: jsonBody(payload),
	});
}

export function confirmAccountMfaSetup({ code }) {
	return apiRequest('/account/mfa/setup/confirm', {
		method: 'POST',
		body: jsonBody({ code }),
	});
}

export function regenerateAccountMfaBackupCodes({ method, verificationCode }) {
	return apiRequest('/account/mfa/backup-codes/regenerate', {
		method: 'POST',
		body: jsonBody({ method, verificationCode }),
	});
}

export function resetAdminMfa({ id, method, verificationCode }) {
	return apiRequest(`/master/admins/${id}/reset-mfa`, {
		method: 'POST',
		body: jsonBody({ mfaMethod: method, mfaVerificationCode: verificationCode }),
	});
}
