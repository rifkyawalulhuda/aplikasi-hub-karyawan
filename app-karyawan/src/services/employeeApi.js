import {
	getStoredEmployeeAccessToken,
	isStoredEmployeeSessionExpired,
	readStoredEmployeeSession,
} from '@/services/employeeAuthStorage';
import { ensureEmployeeSessionRefreshed, expireEmployeeSession } from '@/services/employeeSessionService';

import apiRequest from './api';

function buildUnauthorizedError() {
	const error = new Error('Sesi login tidak ditemukan. Silakan login kembali.');
	error.status = 401;
	return error;
}

async function employeeAuthRequest(path, options = {}) {
	return apiRequest(`/employee-auth${path}`, options);
}

async function resolveEmployeeAccessToken() {
	const session = readStoredEmployeeSession();
	const accessToken = getStoredEmployeeAccessToken();

	if (!accessToken || !session?.accessToken || isStoredEmployeeSessionExpired(session)) {
		const refreshed = await ensureEmployeeSessionRefreshed();
		if (!refreshed?.accessToken) {
			expireEmployeeSession();
			throw buildUnauthorizedError();
		}
		return refreshed.accessToken;
	}

	return accessToken;
}

function performEmployeeMeRequest(path, options, accessToken) {
	return apiRequest(`/employee-me${path}`, {
		...options,
		headers: {
			...(options.headers || {}),
			Authorization: `Bearer ${accessToken}`,
		},
	});
}

async function employeeMeRequest(path, options = {}) {
	const accessToken = await resolveEmployeeAccessToken();

	try {
		return await performEmployeeMeRequest(path, options, accessToken);
	} catch (error) {
		if (error?.status !== 401) {
			throw error;
		}

		// Gangguan jaringan saat refresh bukan alasan memaksa logout; error
		// tersebut diteruskan apa adanya ke pemanggil.
		const refreshed = await ensureEmployeeSessionRefreshed({ force: true });

		if (!refreshed?.accessToken) {
			expireEmployeeSession();
			throw error;
		}

		return performEmployeeMeRequest(path, options, refreshed.accessToken);
	}
}

async function changeEmployeePassword(payload) {
	return employeeMeRequest('/change-password', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

async function updateEmployeeContactInfo(payload) {
	return employeeMeRequest('/profile', {
		method: 'PATCH',
		body: JSON.stringify(payload),
	});
}

export { changeEmployeePassword, employeeAuthRequest, employeeMeRequest, updateEmployeeContactInfo };
