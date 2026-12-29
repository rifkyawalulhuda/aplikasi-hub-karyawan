import { Router } from 'express';

import prisma from '../lib/prisma.js';
import {
	buildEmployeePortalProfile,
	formatDisciplineDocumentTitle,
	mapEmployeeGuidanceRecord,
	mapEmployeeTrainingRecord,
	mapEmployeeWarningLetter,
} from '../lib/employeePortal.js';
import { getEmployeePortalBaseUrl, queueAndSendEmail } from '../lib/emailService.js';
import {
	buildSubmittedEmail,
	buildStageActivationEmail,
	buildRejectedEmail,
	buildApprovedEmail,
} from '../lib/emailTemplates.js';
import { sendLeaveWhatsAppNotification } from '../lib/whatsappService.js';
import {
	createLeaveRequestRevision,
	getActiveApprovals,
	getLeaveRequestOrThrow,
	listOverlappingLeaveEmployeeIds,
	listApprovalsForEmployee,
	mapApprovalRow,
	mapLeaveRequestDetail,
	mapLeaveRequestSummary,
	normalizeString,
	toDateOnly,
} from '../lib/leaveWorkflow.js';
import {
	applyApprovedLeaveToDatabase,
	getLeaveDatabaseBalance,
	listLeaveTypeBalancesForEmployeeYear,
} from '../lib/leaveDatabase.js';
import { evaluateJobRequirement } from '../lib/jobRequirement.js';
import {
	getPushConfig,
	removeEmployeePushSubscription,
	saveEmployeePushSubscription,
	sendEmployeePushNotification,
} from '../lib/pushNotificationService.js';
import requireEmployeeAuth from '../middleware/requireEmployeeAuth.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { createEmployeeDeviceSession } from '../lib/employeeDevices.js';

const router = Router();
const EXCLUDED_FALLBACK_JOB_ROLES = ['Dy. Dept. Manager', 'Dept. Manager', 'Site/Div. Manager'];
const SPECIAL_REPLACEMENT_JOB_ROLE_GROUPS = {
	'dy. dept. manager': ['General Foreman', 'Section Chief', 'Dy. Dept. Manager', 'Dept. Manager'],
	'dept. manager': ['Section Chief', 'Dy. Dept. Manager', 'Dept. Manager', 'Site/Div. Manager'],
	'site/div. manager': ['Dy. Dept. Manager', 'Dept. Manager', 'Site/Div. Manager'],
};

router.use(requireEmployeeAuth);

function buildEmployeeTrainingParticipantFilter(employee) {
	return {
		OR: [
			{
				employeeId: employee.id,
			},
			{
				participantName: {
					contains: employee.fullName,
					mode: 'insensitive',
				},
			},
			{
				participantName: {
					contains: employee.employeeNo,
					mode: 'insensitive',
				},
			},
		],
	};
}

async function getEmployeeTrainingRecordOrThrow(employee, id, tx = prisma) {
	const record = await tx.employeeTraining.findFirst({
		where: {
			id,
			participants: {
				some: buildEmployeeTrainingParticipantFilter(employee),
			},
		},
		include: {
			participants: {
				include: {
					employee: true,
				},
				orderBy: { id: 'asc' },
			},
		},
	});

	if (!record) {
		throw Object.assign(new Error('Data pelatihan karyawan tidak ditemukan.'), { statusCode: 404 });
	}

	return record;
}

function buildLeaveRequestUrl(leaveRequestId) {
	return `${getEmployeePortalBaseUrl()}/karyawan/cuti/${leaveRequestId}`;
}

function buildLeaveApprovalUrl(approvalId) {
	return `${getEmployeePortalBaseUrl()}/karyawan/cuti/approval/${approvalId}`;
}

function validateChangePasswordPayload(payload = {}) {
	const currentPassword = normalizeString(payload.currentPassword || '');
	const newPassword = normalizeString(payload.newPassword || '');
	const confirmNewPassword = normalizeString(payload.confirmNewPassword || '');

	if (!currentPassword) {
		throw Object.assign(new Error('Password Saat Ini wajib diisi.'), { statusCode: 400 });
	}

	if (!newPassword) {
		throw Object.assign(new Error('Password Baru wajib diisi.'), { statusCode: 400 });
	}

	if (!confirmNewPassword) {
		throw Object.assign(new Error('Konfirmasi Password Baru wajib diisi.'), { statusCode: 400 });
	}

	if (newPassword !== confirmNewPassword) {
		throw Object.assign(new Error('Konfirmasi password baru tidak cocok.'), { statusCode: 400 });
	}

	if (newPassword === currentPassword) {
		throw Object.assign(new Error('Password baru tidak boleh sama dengan password saat ini.'), { statusCode: 400 });
	}

	return {
		currentPassword,
		newPassword,
		confirmNewPassword,
	};
}

function validateEmailFormat(value = '') {
	const normalizedEmail = normalizeString(value || '');

	if (!normalizedEmail) {
		return null;
	}

	const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

	if (!emailPattern.test(normalizedEmail)) {
		throw Object.assign(new Error('Format email tidak valid.'), { statusCode: 400 });
	}

	return normalizedEmail;
}

function validateSelfServiceProfilePayload(payload = {}) {
	const phoneNumber = normalizeString(payload.phoneNumber || '');
	const email = validateEmailFormat(payload.email);

	if (!phoneNumber) {
		throw Object.assign(new Error('Kontak wajib diisi.'), { statusCode: 400 });
	}

	return {
		phoneNumber,
		email,
	};
}

function buildSelfServiceChangeSummary({
	changeType,
	previousPhoneNumber = '',
	nextPhoneNumber = '',
	previousEmail = '',
	nextEmail = '',
}) {
	if (changeType === 'PASSWORD') {
		return 'Password akun diperbarui melalui Portal Karyawan.';
	}

	const segments = [];

	if (previousPhoneNumber !== nextPhoneNumber) {
		segments.push(`Kontak dari "${previousPhoneNumber || '-'}" menjadi "${nextPhoneNumber || '-'}"`);
	}

	if (previousEmail !== nextEmail) {
		segments.push(`Email dari "${previousEmail || '-'}" menjadi "${nextEmail || '-'}"`);
	}

	if (!segments.length) {
		return 'Data profil diperbarui melalui Portal Karyawan.';
	}

	return `${segments.join(' dan ')}.`;
}

async function createSelfServiceChangeLog(tx = prisma, { employeeId, changeType, summary }) {
	return tx.employeeSelfServiceChangeLog.create({
		data: {
			employeeId,
			changeType,
			summary,
		},
	});
}

async function getLeaveTypeOrThrow(id, tx = prisma) {
	const leaveType = await tx.masterCutiKaryawan.findUnique({
		where: { id },
	});

	if (!leaveType) {
		throw Object.assign(new Error('Jenis cuti tidak ditemukan.'), { statusCode: 400 });
	}

	return leaveType;
}

function validateLeavePayload(payload = {}) {
	const masterCutiKaryawanId = Number(payload.masterCutiKaryawanId);
	const leaveDays = Number(payload.leaveDays);
	const rawReplacementEmployeeIds = Array.isArray(payload.replacementEmployeeIds)
		? payload.replacementEmployeeIds
		: typeof payload.replacementEmployeeId !== 'undefined' && payload.replacementEmployeeId !== null
		? [payload.replacementEmployeeId]
		: [];
	const replacementEmployeeIds = rawReplacementEmployeeIds.map((value) => Number(value));
	const periodStart = toDateOnly(payload.periodStart);
	const periodEnd = toDateOnly(payload.periodEnd);
	const notes = normalizeString(payload.notes || '');
	const leaveAddress = normalizeString(payload.leaveAddress || '');
	const leaveReason = normalizeString(payload.leaveReason || '');

	if (!Number.isInteger(masterCutiKaryawanId)) {
		throw Object.assign(new Error('Jenis cuti wajib dipilih.'), { statusCode: 400 });
	}

	if (!Number.isInteger(leaveDays) || leaveDays <= 0) {
		throw Object.assign(new Error('Jumlah cuti wajib diisi dengan angka yang valid.'), { statusCode: 400 });
	}

	if (!leaveAddress) {
		throw Object.assign(new Error('Alamat selama cuti wajib diisi.'), { statusCode: 400 });
	}

	if (!leaveReason) {
		throw Object.assign(new Error('Alasan cuti wajib diisi.'), { statusCode: 400 });
	}

	if (replacementEmployeeIds.length === 0) {
		throw Object.assign(new Error('Minimal 1 pengganti selama cuti wajib dipilih.'), { statusCode: 400 });
	}

	if (replacementEmployeeIds.length > 4) {
		throw Object.assign(new Error('Maksimal 4 pengganti selama cuti dapat dipilih.'), { statusCode: 400 });
	}

	if (replacementEmployeeIds.some((value) => !Number.isInteger(value))) {
		throw Object.assign(new Error('Data pengganti selama cuti tidak valid.'), { statusCode: 400 });
	}

	if (new Set(replacementEmployeeIds).size !== replacementEmployeeIds.length) {
		throw Object.assign(new Error('Pengganti selama cuti tidak boleh duplikat.'), { statusCode: 400 });
	}

	if (!periodStart) {
		throw Object.assign(new Error('Periode cuti dari wajib diisi.'), { statusCode: 400 });
	}

	if (!periodEnd) {
		throw Object.assign(new Error('Periode cuti sampai wajib diisi.'), { statusCode: 400 });
	}

	if (periodEnd.getTime() < periodStart.getTime()) {
		throw Object.assign(new Error('Periode cuti sampai tidak boleh lebih kecil dari periode cuti dari.'), {
			statusCode: 400,
		});
	}

	return {
		masterCutiKaryawanId,
		leaveDays,
		replacementEmployeeIds,
		periodStart,
		periodEnd,
		leaveAddress,
		leaveReason,
		notes: notes || null,
	};
}

function normalizeJobRoleName(value = '') {
	return normalizeString(value).toLowerCase();
}

function buildCaseInsensitiveJobRoleFilter(jobRoleNames = []) {
	return jobRoleNames.map((jobRoleName) => ({
		jobRole: {
			name: {
				equals: jobRoleName,
				mode: 'insensitive',
			},
		},
	}));
}

function mapReplacementOption(employee) {
	return {
		id: employee.id,
		fullName: employee.fullName,
		employeeNo: employee.employeeNo,
		departmentName: employee.department?.name || '',
		jobRoleName: employee.jobRole?.name || '',
		groupShiftName: employee.groupShift?.groupShiftName || '',
	};
}

async function getReplacementRequesterOrThrow(employeeId, tx = prisma) {
	const employee = await tx.employee.findUnique({
		where: { id: employeeId },
		include: {
			department: true,
			groupShift: true,
			jobRole: true,
		},
	});

	if (!employee) {
		throw Object.assign(new Error('Karyawan tidak ditemukan.'), { statusCode: 404 });
	}

	return employee;
}

function buildReplacementCandidateWhere(employee) {
	const requesterJobRoleName = normalizeJobRoleName(employee.jobRole?.name);
	const specialJobRoleNames = SPECIAL_REPLACEMENT_JOB_ROLE_GROUPS[requesterJobRoleName];

	if (specialJobRoleNames) {
		return {
			id: { not: employee.id },
			...(requesterJobRoleName === 'dy. dept. manager' ? { departmentId: employee.departmentId } : {}),
			OR: buildCaseInsensitiveJobRoleFilter(specialJobRoleNames),
		};
	}

	if (employee.groupShiftId && employee.jobRoleId) {
		return {
			id: { not: employee.id },
			departmentId: employee.departmentId,
			groupShiftId: employee.groupShiftId,
			jobRoleId: employee.jobRoleId,
		};
	}

	if (employee.jobRoleId) {
		return {
			id: { not: employee.id },
			departmentId: employee.departmentId,
			jobRoleId: employee.jobRoleId,
		};
	}

	return {
		id: { not: employee.id },
		departmentId: employee.departmentId,
		NOT: {
			OR: buildCaseInsensitiveJobRoleFilter(EXCLUDED_FALLBACK_JOB_ROLES),
		},
	};
}

async function getReplacementOptionSet(employeeId, { periodStart = null, periodEnd = null, tx = prisma } = {}) {
	const employee = await getReplacementRequesterOrThrow(employeeId, tx);
	const candidates = await tx.employee.findMany({
		where: { ...buildReplacementCandidateWhere(employee), siteId: employee.siteId },
		include: {
			department: true,
			jobRole: true,
			groupShift: true,
		},
		orderBy: [{ fullName: 'asc' }, { employeeNo: 'asc' }],
	});

	let filteredCandidates = candidates;
	if (periodStart && periodEnd) {
		const overlappingEmployeeIds = await listOverlappingLeaveEmployeeIds(tx, {
			employeeIds: candidates.map((item) => item.id),
			periodStart,
			periodEnd,
		});
		const overlappingEmployeeIdSet = new Set(overlappingEmployeeIds);

		filteredCandidates = candidates.filter((item) => !overlappingEmployeeIdSet.has(item.id));
	}

	let message = '';
	if (!periodStart || !periodEnd) {
		message = 'Pilih periode cuti terlebih dahulu untuk melihat kandidat pengganti yang valid.';
	} else if (filteredCandidates.length === 0) {
		message = 'Tidak ada kandidat pengganti yang valid untuk periode cuti yang dipilih.';
	}

	return {
		requester: employee,
		replacementOptions: filteredCandidates.map(mapReplacementOption),
		replacementOptionsMessage: message,
	};
}

async function getAvailableLeaveTypeOptions(employeeId, year, tx = prisma) {
	const balances = await listLeaveTypeBalancesForEmployeeYear(tx, employeeId, year);

	return balances
		.filter((item) => item.currentBalance > 0)
		.sort((left, right) => left.reference.leaveType.localeCompare(right.reference.leaveType))
		.map((item) => ({
			id: item.masterCutiKaryawanId,
			leaveType: item.reference.leaveType,
			availableLeaveBalance: item.currentBalance,
			referenceId: item.reference.id,
			referencePeriodStart: item.reference.periodStart,
			referencePeriodEnd: item.reference.periodEnd,
		}));
}

async function assertReplacementEmployeesValid(
	employeeId,
	replacementEmployeeIds,
	{ periodStart, periodEnd } = {},
	tx = prisma,
) {
	const { replacementOptions } = await getReplacementOptionSet(employeeId, {
		periodStart,
		periodEnd,
		tx,
	});
	const optionMap = new Map(replacementOptions.map((item) => [item.id, item]));

	if (periodStart && periodEnd && replacementOptions.length === 0) {
		throw Object.assign(new Error('Tidak ada kandidat pengganti yang valid untuk periode cuti yang dipilih.'), {
			statusCode: 400,
		});
	}

	const seenIds = new Set();
	const matches = replacementEmployeeIds.map((replacementEmployeeId) => {
		if (seenIds.has(replacementEmployeeId)) {
			throw Object.assign(new Error('Pengganti selama cuti tidak boleh duplikat.'), {
				statusCode: 400,
			});
		}

		seenIds.add(replacementEmployeeId);
		const match = optionMap.get(replacementEmployeeId);

		if (!match) {
			throw Object.assign(
				new Error('Pengganti selama cuti tidak valid atau sedang bentrok pada periode yang dipilih.'),
				{
					statusCode: 400,
				},
			);
		}

		return match;
	});

	return matches;
}

async function getAvailableLeaveBalanceOrThrow(employeeId, masterCutiKaryawanId, year, tx = prisma) {
	const balance = await getLeaveDatabaseBalance(tx, employeeId, year, masterCutiKaryawanId);

	if (!balance) {
		throw Object.assign(new Error('Saldo cuti untuk jenis cuti ini belum tersedia.'), {
			statusCode: 400,
		});
	}

	return balance;
}

function getReplacementEmployeesForRecord(record) {
	return (record.replacementAssignments || [])
		.filter((item) => item.revisionNo === record.revisionNo)
		.slice()
		.sort((left, right) => {
			if (left.sequenceNo !== right.sequenceNo) {
				return left.sequenceNo - right.sequenceNo;
			}

			return left.id - right.id;
		})
		.map((item) => item.replacementEmployee);
}

function formatReplacementEmployeesForEmail(record) {
	const replacements = getReplacementEmployeesForRecord(record);

	if (!replacements.length) {
		return '-';
	}

	return replacements.map((item, index) => `${index + 1}. ${item.fullName} (${item.employeeNo})`).join('\n');
}

async function sendSubmittedPush(record) {
	await sendEmployeePushNotification(prisma, {
		employeeIds: [record.employeeId],
		title: `Pengajuan cuti dikirim: ${record.requestNumber}`,
		body: `Pengajuan cuti ${record.masterCutiKaryawan.leaveType} berhasil dikirim dan sedang diproses.`,
		url: `/karyawan/cuti/${record.id}`,
		tag: `leave-submitted-${record.id}-${record.revisionNo}`,
	});
}

async function sendStageActivationPush(record) {
	const activeApprovals = getActiveApprovals(record);

	await Promise.allSettled(
		activeApprovals.map((approval) =>
			sendEmployeePushNotification(prisma, {
				employeeIds: [approval.approverEmployeeId],
				title: `Approval cuti: ${record.requestNumber}`,
				body: `${record.employee.fullName} menunggu persetujuan Anda.`,
				url: `/karyawan/cuti/approval/${approval.id}`,
				tag: `leave-approval-${approval.id}-${record.revisionNo}`,
			}),
		),
	);
}

async function sendRejectedPush(record) {
	await sendEmployeePushNotification(prisma, {
		employeeIds: [record.employeeId],
		title: `Cuti ditolak: ${record.requestNumber}`,
		body: 'Pengajuan cuti Anda ditolak. Silakan cek detail untuk resubmit atau cancel.',
		url: `/karyawan/cuti/${record.id}`,
		tag: `leave-rejected-${record.id}-${record.revisionNo}`,
	});
}

async function sendApprovedPush(record) {
	await sendEmployeePushNotification(prisma, {
		employeeIds: [record.employeeId],
		title: `Cuti disetujui: ${record.requestNumber}`,
		body: `Pengajuan cuti Anda sudah selesai di-approve. Sisa cuti: ${record.remainingLeave}.`,
		url: `/karyawan/cuti/${record.id}`,
		tag: `leave-approved-${record.id}-${record.revisionNo}`,
	});
}

async function sendSubmittedEmail(record) {
	const replacements = getReplacementEmployeesForRecord(record);
	await queueAndSendEmail(prisma, {
		event: 'LEAVE_REQUEST_SUBMITTED_EMAIL',
		entityType: 'LEAVE_REQUEST',
		employeeLeaveId: record.id,
		revisionNo: record.revisionNo,
		recipientEmail: record.employee.email || '',
		recipientName: record.employee.fullName,
		subject: `Pengajuan cuti ${record.requestNumber} berhasil dikirim`,
		htmlBody: buildSubmittedEmail({
			record,
			replacements,
			detailUrl: buildLeaveRequestUrl(record.id),
		}),
		textBody: [
			`Halo ${record.employee.fullName},`,
			'',
			`Pengajuan cuti Anda dengan nomor ${record.requestNumber} telah dikirim.`,
			`Jenis cuti: ${record.masterCutiKaryawan.leaveType}`,
			`Periode: ${record.periodStart.toLocaleDateString('id-ID')} - ${record.periodEnd.toLocaleDateString('id-ID')}`,
			`Jumlah cuti: ${record.leaveDays} hari`,
			`Alamat selama cuti: ${record.leaveAddress || '-'}`,
			`Alasan cuti: ${record.leaveReason || '-'}`,
			'Pengganti selama cuti:',
			formatReplacementEmployeesForEmail(record),
			'',
			`Lihat detail: ${buildLeaveRequestUrl(record.id)}`,
		].join('\n'),
	});
}

async function sendStageActivationEmails(record) {
	const activeApprovals = getActiveApprovals(record);
	const replacements = getReplacementEmployeesForRecord(record);

	await Promise.allSettled(
		activeApprovals.map((approval) =>
			queueAndSendEmail(prisma, {
				event: 'LEAVE_APPROVAL_STAGE_EMAIL',
				entityType: 'LEAVE_APPROVAL',
				employeeLeaveId: record.id,
				employeeLeaveApprovalId: approval.id,
				revisionNo: record.revisionNo,
				recipientEmail: approval.approverEmployee.email || '',
				recipientName: approval.approverEmployee.fullName,
				subject: `Approval cuti menunggu tindakan: ${record.requestNumber}`,
				htmlBody: buildStageActivationEmail({
					record,
					approval,
					replacements,
					approvalUrl: buildLeaveApprovalUrl(approval.id),
				}),
				textBody: [
					`Halo ${approval.approverEmployee.fullName},`,
					'',
					`Ada pengajuan cuti yang membutuhkan persetujuan Anda.`,
					`Nomor request: ${record.requestNumber}`,
					`Karyawan: ${record.employee.fullName} (${record.employee.employeeNo})`,
					`Jenis cuti: ${record.masterCutiKaryawan.leaveType}`,
					`Periode: ${record.periodStart.toLocaleDateString('id-ID')} - ${record.periodEnd.toLocaleDateString('id-ID')}`,
					`Jumlah cuti: ${record.leaveDays} hari`,
					`Alamat selama cuti: ${record.leaveAddress || '-'}`,
					`Alasan cuti: ${record.leaveReason || '-'}`,
					'Pengganti selama cuti:',
					formatReplacementEmployeesForEmail(record),
					'',
					`Buka approval: ${buildLeaveApprovalUrl(approval.id)}`,
				].join('\n'),
			}),
		),
	);
}

async function sendRejectedEmail(record) {
	const replacements = getReplacementEmployeesForRecord(record);
	await queueAndSendEmail(prisma, {
		event: 'LEAVE_REQUEST_REJECTED_EMAIL',
		entityType: 'LEAVE_REQUEST',
		employeeLeaveId: record.id,
		revisionNo: record.revisionNo,
		recipientEmail: record.employee.email || '',
		recipientName: record.employee.fullName,
		subject: `Pengajuan cuti ${record.requestNumber} ditolak`,
		htmlBody: buildRejectedEmail({
			record,
			replacements,
			detailUrl: buildLeaveRequestUrl(record.id),
		}),
		textBody: [
			`Halo ${record.employee.fullName},`,
			'',
			`Pengajuan cuti Anda dengan nomor ${record.requestNumber} ditolak.`,
			`Alasan reject: ${record.rejectionNote || '-'}`,
			`Jenis cuti: ${record.masterCutiKaryawan.leaveType}`,
			`Alamat selama cuti: ${record.leaveAddress || '-'}`,
			`Alasan cuti: ${record.leaveReason || '-'}`,
			'Pengganti selama cuti:',
			formatReplacementEmployeesForEmail(record),
			'',
			'Anda dapat membuka detail pengajuan untuk melakukan resubmit atau cancel.',
			`Detail: ${buildLeaveRequestUrl(record.id)}`,
		].join('\n'),
	});
}

async function sendApprovedEmail(record) {
	const replacements = getReplacementEmployeesForRecord(record);
	await queueAndSendEmail(prisma, {
		event: 'LEAVE_REQUEST_APPROVED_EMAIL',
		entityType: 'LEAVE_REQUEST',
		employeeLeaveId: record.id,
		revisionNo: record.revisionNo,
		recipientEmail: record.employee.email || '',
		recipientName: record.employee.fullName,
		subject: `Pengajuan cuti ${record.requestNumber} selesai di-approve`,
		htmlBody: buildApprovedEmail({
			record,
			replacements,
			detailUrl: buildLeaveRequestUrl(record.id),
		}),
		textBody: [
			`Halo ${record.employee.fullName},`,
			'',
			`Pengajuan cuti Anda dengan nomor ${record.requestNumber} telah selesai di-approve.`,
			`Jenis cuti: ${record.masterCutiKaryawan.leaveType}`,
			`Alamat selama cuti: ${record.leaveAddress || '-'}`,
			`Alasan cuti: ${record.leaveReason || '-'}`,
			'Pengganti selama cuti:',
			formatReplacementEmployeesForEmail(record),
			`Sisa cuti setelah approval: ${record.remainingLeave}`,
			'',
			`Detail: ${buildLeaveRequestUrl(record.id)}`,
		].join('\n'),
	});
}

// --- WhatsApp Notifications via Fonnte ---

function formatDateId(date) {
	if (!date) return '-';
	return new Date(date).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
}

async function sendSubmittedWhatsApp(record) {
	const phone = record.employee.phoneNumber;
	const name = record.employee.fullName;
	const portalUrl = `${getEmployeePortalBaseUrl()}/karyawan/cuti/${record.id}`;

	const message = [
		`✅ *Pengajuan Cuti Terkirim*`,
		'',
		`Halo ${name},`,
		`Pengajuan cuti Anda telah berhasil dikirim.`,
		'',
		`📋 No. Request: ${record.requestNumber}`,
		`📝 Jenis Cuti: ${record.masterCutiKaryawan.leaveType}`,
		`📅 Periode: ${formatDateId(record.periodStart)} - ${formatDateId(record.periodEnd)}`,
		`⏱️ Jumlah: ${record.leaveDays} hari`,
		'',
		`Silakan tunggu proses approval dari atasan.`,
		'',
		`🔗 Detail: ${portalUrl}`,
	].join('\n');

	await sendLeaveWhatsAppNotification({ phoneNumber: phone, employeeName: name, message });
}

async function sendStageActivationWhatsApp(record) {
	const activeApprovals = getActiveApprovals(record);
	const portalUrl = getEmployeePortalBaseUrl();

	await Promise.allSettled(
		activeApprovals.map((approval) => {
			const phone = approval.approverEmployee.phoneNumber;
			const name = approval.approverEmployee.fullName;

			const message = [
				`📨 *Approval Cuti Menunggu Tindakan Anda*`,
				'',
				`Halo ${name},`,
				`Ada pengajuan cuti yang membutuhkan persetujuan Anda.`,
				'',
				`📋 No. Request: ${record.requestNumber}`,
				`👤 Karyawan: ${record.employee.fullName} (${record.employee.employeeNo})`,
				`📝 Jenis Cuti: ${record.masterCutiKaryawan.leaveType}`,
				`📅 Periode: ${formatDateId(record.periodStart)} - ${formatDateId(record.periodEnd)}`,
				`⏱️ Jumlah: ${record.leaveDays} hari`,
				'',
				`Silakan buka Portal Karyawan untuk approve/reject.`,
				'',
				`🔗 ${portalUrl}/karyawan/cuti/approval/${approval.id}`,
			].join('\n');

			return sendLeaveWhatsAppNotification({ phoneNumber: phone, employeeName: name, message });
		}),
	);
}

async function sendRejectedWhatsApp(record) {
	const phone = record.employee.phoneNumber;
	const name = record.employee.fullName;
	const portalUrl = `${getEmployeePortalBaseUrl()}/karyawan/cuti/${record.id}`;

	const message = [
		`❌ *Pengajuan Cuti Ditolak*`,
		'',
		`Halo ${name},`,
		`Pengajuan cuti Anda telah ditolak.`,
		'',
		`📋 No. Request: ${record.requestNumber}`,
		`📝 Jenis Cuti: ${record.masterCutiKaryawan.leaveType}`,
		`📅 Periode: ${formatDateId(record.periodStart)} - ${formatDateId(record.periodEnd)}`,
		`💬 Alasan: ${record.rejectionNote || '-'}`,
		'',
		`Anda dapat melakukan resubmit atau cancel melalui portal.`,
		'',
		`🔗 Detail: ${portalUrl}`,
	].join('\n');

	await sendLeaveWhatsAppNotification({ phoneNumber: phone, employeeName: name, message });
}

async function sendApprovedWhatsApp(record) {
	const phone = record.employee.phoneNumber;
	const name = record.employee.fullName;
	const portalUrl = `${getEmployeePortalBaseUrl()}/karyawan/cuti/${record.id}`;

	const message = [
		`🎉 *Pengajuan Cuti Disetujui*`,
		'',
		`Halo ${name},`,
		`Pengajuan cuti Anda telah disetujui sepenuhnya.`,
		'',
		`📋 No. Request: ${record.requestNumber}`,
		`📝 Jenis Cuti: ${record.masterCutiKaryawan.leaveType}`,
		`📅 Periode: ${formatDateId(record.periodStart)} - ${formatDateId(record.periodEnd)}`,
		`⏱️ Jumlah: ${record.leaveDays} hari`,
		`📊 Sisa Cuti: ${record.remainingLeave}`,
		'',
		`Selamat menikmati cuti Anda! 🙏`,
		'',
		`🔗 Detail: ${portalUrl}`,
	].join('\n');

	await sendLeaveWhatsAppNotification({ phoneNumber: phone, employeeName: name, message });
}

function buildEmployeeActiveLeaveProcess({
	approverApproval = null,
	approverCount = 0,
	requesterRecord = null,
	requesterCount = 0,
}) {
	if (approverApproval) {
		const approval = mapApprovalRow(approverApproval, approverApproval.approverEmployeeId);
		const request = mapLeaveRequestSummary(approverApproval.employeeLeave);

		return {
			role: 'APPROVER',
			roleLabel: 'Perlu tindakan Anda',
			title: 'Approval Cuti Aktif',
			status: approval.status,
			statusLabel: approval.statusLabel,
			stageLabel: approval.stageLabel,
			requestId: request.id,
			approvalId: approval.id,
			requestNumber: request.requestNumber,
			leaveType: request.leaveType,
			employeeName: request.employeeName,
			employeeNo: request.employeeNo,
			periodStart: request.periodStart,
			periodEnd: request.periodEnd,
			targetPath: `/karyawan/cuti/approval/${approval.id}`,
			targetKind: 'APPROVAL',
			isActionRequired: true,
			totalActiveCount: approverCount,
			description: `${request.employeeName} menunggu persetujuan Anda pada tahap ${approval.stageLabel}.`,
		};
	}

	if (requesterRecord) {
		const request = mapLeaveRequestSummary(requesterRecord);
		const approvalSuffix = request.activeApproverNames ? ` Menunggu ${request.activeApproverNames}.` : '';

		return {
			role: 'REQUESTER',
			roleLabel: 'Pengajuan Anda',
			title: 'Proses Cuti Aktif',
			status: request.status,
			statusLabel: request.statusLabel,
			stageLabel: request.activeStageLabel || '',
			requestId: request.id,
			approvalId: null,
			requestNumber: request.requestNumber,
			leaveType: request.leaveType,
			employeeName: request.employeeName,
			employeeNo: request.employeeNo,
			periodStart: request.periodStart,
			periodEnd: request.periodEnd,
			targetPath: `/karyawan/cuti/${request.id}`,
			targetKind: 'REQUEST',
			isActionRequired: false,
			totalActiveCount: requesterCount,
			description: `${request.leaveType} sedang di tahap ${
				request.activeStageLabel || 'proses approval'
			}.${approvalSuffix}`,
		};
	}

	return null;
}

router.get('/dashboard', async (req, res, next) => {
	try {
		const [
			guidanceCount,
			warningLetterCount,
			leaveRequestCount,
			guidanceRecords,
			warningLetters,
			requesterActiveLeaves,
			approverPendingApprovals,
		] = await Promise.all([
			prisma.guidanceRecord.count({
				where: { employeeId: req.employee.id },
			}),
			prisma.warningLetter.count({
				where: { employeeId: req.employee.id },
			}),
			prisma.employeeLeave.count({
				where: { employeeId: req.employee.id },
			}),
			prisma.guidanceRecord.findMany({
				where: { employeeId: req.employee.id },
				orderBy: [{ meetingDate: 'desc' }, { id: 'desc' }],
				take: 3,
			}),
			prisma.warningLetter.findMany({
				where: { employeeId: req.employee.id },
				include: {
					employee: {
						include: {
							department: true,
							jobRole: true,
							jobLevel: true,
						},
					},
					superiorEmployee: {
						include: {
							jobLevel: true,
						},
					},
				},
				orderBy: [{ letterDate: 'desc' }, { id: 'desc' }],
				take: 3,
			}),
			prisma.employeeLeave.findMany({
				where: {
					employeeId: req.employee.id,
					status: { in: ['SUBMITTED', 'IN_APPROVAL'] },
				},
				include: {
					employee: {
						include: {
							department: true,
							jobLevel: true,
						},
					},
					masterCutiKaryawan: true,
					approvals: {
						include: {
							approverEmployee: {
								include: {
									jobLevel: true,
								},
							},
						},
						orderBy: [{ revisionNo: 'desc' }, { stageOrder: 'asc' }, { id: 'asc' }],
					},
				},
				orderBy: [{ submittedAt: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }],
				take: 5,
			}),
			prisma.employeeLeaveApproval.findMany({
				where: {
					approverEmployeeId: req.employee.id,
					status: 'PENDING',
				},
				include: {
					approverEmployee: {
						include: {
							jobLevel: true,
						},
					},
					employeeLeave: {
						include: {
							employee: {
								include: {
									department: true,
									jobLevel: true,
								},
							},
							masterCutiKaryawan: true,
							approvals: {
								include: {
									approverEmployee: {
										include: {
											jobLevel: true,
										},
									},
								},
								orderBy: [{ revisionNo: 'desc' }, { stageOrder: 'asc' }, { id: 'asc' }],
							},
						},
					},
				},
				orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
				take: 10,
			}),
		]);

		const actionablePendingApprovals = approverPendingApprovals.filter(
			(item) =>
				item.employeeLeave.revisionNo === item.revisionNo &&
				item.employeeLeave.currentStageOrder === item.stageOrder &&
				['SUBMITTED', 'IN_APPROVAL'].includes(item.employeeLeave.status),
		);
		const approverActiveApproval = actionablePendingApprovals[0] || null;
		const requesterActiveRecord = requesterActiveLeaves[0] || null;
		const activeLeaveProcess = buildEmployeeActiveLeaveProcess({
			approverApproval: approverActiveApproval,
			approverCount: actionablePendingApprovals.length,
			requesterRecord: requesterActiveRecord,
			requesterCount: requesterActiveLeaves.length,
		});

		return res.json({
			profile: buildEmployeePortalProfile(req.employee),
			summary: {
				guidanceCount,
				warningLetterCount,
				leaveRequestCount,
				activeLeaveProcess,
			},
			recentGuidanceRecords: guidanceRecords.map(mapEmployeeGuidanceRecord),
			recentWarningLetters: warningLetters.map(mapEmployeeWarningLetter),
		});
	} catch (error) {
		return next(error);
	}
});

router.get('/profile', async (req, res, next) => {
	try {
		const adminAccount = await prisma.masterAdmin.findUnique({
			where: { employeeId: req.employee.id },
			select: { role: true },
		});
		const emailManagedBySuperAdmin = Boolean(
			adminAccount && ['admin', 'super_admin'].includes(adminAccount.role),
		);
		return res.json({
			...buildEmployeePortalProfile(req.employee),
			emailManagedBySuperAdmin,
		});
	} catch (error) {
		return next(error);
	}
});

router.patch('/profile', async (req, res, next) => {
	try {
		const { phoneNumber, email } = validateSelfServiceProfilePayload(req.body);
		const currentPhoneNumber = normalizeString(req.employee.phoneNumber || '');
		const currentEmail = normalizeString(req.employee.email || '');
		// Field email yang tidak dikirim berarti "tanpa perubahan" (mis. akun
		// admin yang hanya mengubah kontak); hanya kirim eksplisit yang dihitung.
		const emailProvided = Object.prototype.hasOwnProperty.call(req.body || {}, 'email');
		const nextEmailComparable = emailProvided ? email || '' : currentEmail;
		const nextEmail = emailProvided ? email || null : req.employee.email || null;
		const hasPhoneChanged = currentPhoneNumber !== phoneNumber;
		const hasEmailChanged = currentEmail !== nextEmailComparable;

		if (hasEmailChanged) {
			const adminAccount = await prisma.masterAdmin.findUnique({
				where: { employeeId: req.employee.id },
				select: { role: true },
			});
			if (adminAccount && ['admin', 'super_admin'].includes(adminAccount.role)) {
				return res.status(403).json({
					message:
						'Email akun admin/super admin tidak dapat diubah melalui Portal Karyawan. Hubungi Super Admin.',
				});
			}
		}

		if (!hasPhoneChanged && !hasEmailChanged) {
			return res.json({
				message: 'Tidak ada perubahan kontak atau email.',
				profile: buildEmployeePortalProfile(req.employee),
			});
		}

		const changeType = hasPhoneChanged && hasEmailChanged ? 'CONTACT_EMAIL' : hasPhoneChanged ? 'CONTACT' : 'EMAIL';
		const updatedEmployee = await prisma.$transaction(async (tx) => {
			const employee = await tx.employee.update({
				where: { id: req.employee.id },
				data: {
					phoneNumber,
					email: nextEmail,
				},
				include: {
					department: true,
					groupShift: true,
					workLocation: true,
					jobRole: true,
					jobLevel: true,
				},
			});

			await createSelfServiceChangeLog(tx, {
				employeeId: req.employee.id,
				changeType,
				summary: buildSelfServiceChangeSummary({
					changeType,
					previousPhoneNumber: currentPhoneNumber,
					nextPhoneNumber: phoneNumber,
					previousEmail: currentEmail,
					nextEmail: nextEmailComparable,
				}),
			});

			return employee;
		});

		return res.json({
			message: 'Kontak dan email berhasil diperbarui.',
			profile: buildEmployeePortalProfile(updatedEmployee),
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/change-password', async (req, res, next) => {
	try {
		const { currentPassword, newPassword } = validateChangePasswordPayload(req.body);

		if (!(await verifyPassword(currentPassword, req.employee.password))) {
			return res.status(400).json({ message: 'Password Saat Ini tidak sesuai.' });
		}

		const updatedEmployee = await prisma.$transaction(async (tx) => {
			const employee = await tx.employee.update({
				where: { id: req.employee.id },
				data: {
					password: await hashPassword(newPassword),
					tokenVersion: { increment: 1 },
				},
			});

			await createSelfServiceChangeLog(tx, {
				employeeId: req.employee.id,
				changeType: 'PASSWORD',
				summary: buildSelfServiceChangeSummary({
					changeType: 'PASSWORD',
				}),
			});

			return employee;
		});

		// Password berubah menaikkan tokenVersion sehingga semua perangkat lain
		// otomatis keluar. Perangkat yang sedang dipakai tetap tepercaya dengan
		// cookie perangkat baru.
		const session = await createEmployeeDeviceSession({
			req,
			res,
			employee: updatedEmployee,
		});

		return res.json({
			message: 'Password berhasil diperbarui.',
			accessToken: session.accessToken,
			expiresAt: session.expiresAt,
		});
	} catch (error) {
		return next(error);
	}
});

router.get('/guidance-records', async (req, res, next) => {
	try {
		const records = await prisma.guidanceRecord.findMany({
			where: { employeeId: req.employee.id },
			orderBy: [{ meetingDate: 'desc' }, { id: 'desc' }],
		});

		return res.json(records.map(mapEmployeeGuidanceRecord));
	} catch (error) {
		return next(error);
	}
});

router.get('/warning-letters', async (req, res, next) => {
	try {
		const records = await prisma.warningLetter.findMany({
			where: { employeeId: req.employee.id },
			include: {
				employee: {
					include: {
						department: true,
						jobRole: true,
						jobLevel: true,
					},
				},
				superiorEmployee: {
					include: {
						jobLevel: true,
					},
				},
			},
			orderBy: [{ letterDate: 'desc' }, { id: 'desc' }],
		});

		return res.json(records.map(mapEmployeeWarningLetter));
	} catch (error) {
		return next(error);
	}
});

router.get('/job-requirement', async (req, res, next) => {
	try {
		const [profile, activePeriod, assessments, trainingParticipants] = await Promise.all([
			prisma.jobRequirementProfile.findUnique({
				where: { grade: req.employee.grade },
				include: {
					skills: { orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }] },
					trainings: {
						include: { masterTraining: true },
						orderBy: { sortOrder: 'asc' },
					},
				},
			}),
			prisma.skillAssessmentPeriod.findFirst({
				where: { isActive: true },
				orderBy: { startDate: 'desc' },
				select: { id: true, name: true },
			}),
			prisma.employeeSkillAssessment.findMany({
				where: { employeeId: req.employee.id },
			}),
			prisma.employeeTrainingParticipant.findMany({
				where: buildEmployeeTrainingParticipantFilter(req.employee),
				include: { employeeTraining: { include: { masterTraining: true } } },
			}),
		]);

		// Only the active period feeds the status shown to the employee; older
		// periods are history and would otherwise be mixed into the same grade.
		// With no active period there is no current measurement at all.
		const currentAssessments = activePeriod
			? assessments.filter((assessment) => assessment.periodId === activePeriod.id)
			: [];

		const evaluation = evaluateJobRequirement({
			employee: req.employee,
			profile,
			assessments: currentAssessments,
			employeeTrainings: trainingParticipants.map((participant) => ({
				material: participant.employeeTraining?.material || '',
				masterTraining: participant.employeeTraining?.masterTraining || null,
			})),
		});

		return res.json({
			gradeLabel: evaluation.gradeLabel,
			periodName: activePeriod?.name ?? null,
			status: evaluation.status,
			statusLabel: evaluation.statusLabel,
			mandatoryMet: evaluation.mandatoryMet,
			percentOverall: evaluation.percentOverall,
			categories: evaluation.categories.map(({ key, label, mandatory, total, met, percent }) => ({
				key,
				label,
				mandatory,
				total,
				met,
				percent,
			})),
			unmetItems: evaluation.unmetItems.map(
				({ categoryLabel, label, required, actual, result, mandatory }) => ({
					categoryLabel,
					label,
					required,
					actual,
					result,
					mandatory,
				}),
			),
			sourceFormNo: profile?.sourceFormNo || null,
			sourceRev: profile?.sourceRev || null,
			effectiveDate: profile?.effectiveDate || null,
		});
	} catch (error) {
		return next(error);
	}
});

router.get('/training-records', async (req, res, next) => {	try {
		const records = await prisma.employeeTraining.findMany({
			where: {
				participants: {
					some: buildEmployeeTrainingParticipantFilter(req.employee),
				},
			},
			include: {
				participants: {
					include: {
						employee: true,
					},
					orderBy: { id: 'asc' },
				},
			},
			orderBy: [{ startDate: 'desc' }, { endDate: 'desc' }, { id: 'desc' }],
		});

		return res.json(records.map((record) => mapEmployeeTrainingRecord(record, req.employee)));
	} catch (error) {
		return next(error);
	}
});

router.get('/training-records/:id', async (req, res, next) => {
	try {
		const id = Number(req.params.id);

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		const record = await getEmployeeTrainingRecordOrThrow(req.employee, id);
		return res.json(mapEmployeeTrainingRecord(record, req.employee));
	} catch (error) {
		return next(error);
	}
});

router.get('/leave-requests', async (req, res, next) => {
	try {
		const { status, startDate, endDate } = req.query;
		const currentYear = new Date().getFullYear();

		const whereClause = {
			employeeId: req.employee.id,
		};

		if (status) {
			whereClause.status = status;
		}

		if (startDate || endDate) {
			whereClause.periodStart = {};
			if (startDate) {
				whereClause.periodStart.gte = new Date(startDate);
			}
			if (endDate) {
				whereClause.periodStart.lte = new Date(`${endDate}T23:59:59.999Z`);
			}
		}

		const [balance, rows] = await Promise.all([
			getLeaveDatabaseBalance(prisma, req.employee.id, currentYear).catch(() => null),
			prisma.employeeLeave.findMany({
				where: whereClause,
				include: {
					employee: true,
					masterCutiKaryawan: true,
					replacementAssignments: {
						include: {
							replacementEmployee: true,
						},
						orderBy: [{ revisionNo: 'desc' }, { sequenceNo: 'asc' }, { id: 'asc' }],
					},
					approvals: {
						include: {
							approverEmployee: true,
						},
					},
				},
				orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
			}),
		]);

		return res.json({
			year: currentYear,
			balance,
			rows: rows.map(mapLeaveRequestSummary),
		});
	} catch (error) {
		return next(error);
	}
});

router.get('/leave-form-options', async (req, res, next) => {
	try {
		const now = new Date();
		const currentYear = now.getFullYear();
		const periodStart = toDateOnly(req.query?.periodStart);
		const periodEnd = toDateOnly(req.query?.periodEnd);
		const [leaveTypeOptions, replacementOptionSet] = await Promise.all([
			getAvailableLeaveTypeOptions(req.employee.id, currentYear),
			getReplacementOptionSet(req.employee.id, {
				periodStart,
				periodEnd,
			}),
		]);

		return res.json({
			submissionDate: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
				now.getDate(),
			).padStart(2, '0')}`,
			year: currentYear,
			leaveTypeOptions,
			replacementOptions: replacementOptionSet.replacementOptions,
			replacementOptionsMessage: replacementOptionSet.replacementOptionsMessage,
		});
	} catch (error) {
		return next(error);
	}
});

router.get('/leave-requests/:id', async (req, res, next) => {
	try {
		const id = Number(req.params.id);

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		const record = await getLeaveRequestOrThrow(prisma, id);

		if (record.employeeId !== req.employee.id) {
			return res.status(403).json({ message: 'Anda tidak memiliki akses ke request cuti ini.' });
		}

		return res.json(mapLeaveRequestDetail(record, req.employee.id));
	} catch (error) {
		return next(error);
	}
});

router.post('/leave-requests', async (req, res, next) => {
	try {
		const payload = validateLeavePayload(req.body);
		await getLeaveTypeOrThrow(payload.masterCutiKaryawanId);
		const leaveYear = payload.periodStart.getUTCFullYear();

		const result = await prisma.$transaction(async (tx) => {
			const availableBalance = await getAvailableLeaveBalanceOrThrow(
				req.employee.id,
				payload.masterCutiKaryawanId,
				leaveYear,
				tx,
			);
			await assertReplacementEmployeesValid(
				req.employee.id,
				payload.replacementEmployeeIds,
				{
					periodStart: payload.periodStart,
					periodEnd: payload.periodEnd,
				},
				tx,
			);

			if (payload.leaveDays > availableBalance.currentBalance) {
				throw Object.assign(new Error('Jumlah cuti tidak cukup untuk jenis cuti yang dipilih.'), {
					statusCode: 400,
				});
			}

			const workflow = await createLeaveRequestRevision(tx, {
				employeeId: req.employee.id,
				masterCutiKaryawanId: payload.masterCutiKaryawanId,
				leaveDays: payload.leaveDays,
				periodStart: payload.periodStart,
				periodEnd: payload.periodEnd,
			});

			const leaveRequest = await tx.employeeLeave.create({
				data: {
					requestNumber: `CT-${Date.now()}`,
					employeeId: req.employee.id,
					masterCutiKaryawanId: payload.masterCutiKaryawanId,
					leaveYear: workflow.leaveYear,
					revisionNo: 1,
					status: 'IN_APPROVAL',
					leaveDays: payload.leaveDays,
					periodStart: payload.periodStart,
					periodEnd: payload.periodEnd,
					balanceBefore: workflow.balanceBefore,
					remainingLeave: workflow.remainingLeave,
					currentStageOrder: workflow.stages[0]?.stageOrder || null,
					notes: payload.notes,
					leaveAddress: payload.leaveAddress,
					leaveReason: payload.leaveReason,
					replacementEmployeeId: payload.replacementEmployeeIds[0],
					submittedAt: new Date(),
				},
			});

			await tx.employeeLeave.update({
				where: { id: leaveRequest.id },
				data: {
					requestNumber: `CT-${new Date().getFullYear()}-${String(leaveRequest.id).padStart(6, '0')}`,
				},
			});

			await tx.employeeLeaveRevision.create({
				data: {
					employeeLeaveId: leaveRequest.id,
					revisionNo: 1,
					masterCutiKaryawanId: payload.masterCutiKaryawanId,
					status: 'IN_APPROVAL',
					leaveDays: payload.leaveDays,
					periodStart: payload.periodStart,
					periodEnd: payload.periodEnd,
					balanceBefore: workflow.balanceBefore,
					remainingLeave: workflow.remainingLeave,
					notes: payload.notes,
					leaveAddress: payload.leaveAddress,
					leaveReason: payload.leaveReason,
					replacementEmployeeId: payload.replacementEmployeeIds[0],
					submittedAt: new Date(),
				},
			});

			await tx.employeeLeaveReplacementAssignee.createMany({
				data: payload.replacementEmployeeIds.map((replacementEmployeeId, index) => ({
					employeeLeaveId: leaveRequest.id,
					revisionNo: 1,
					replacementEmployeeId,
					sequenceNo: index + 1,
				})),
			});

			await tx.employeeLeaveApproval.createMany({
				data: workflow.stages.flatMap((stage) =>
					stage.approvers.map((approver) => ({
						employeeLeaveId: leaveRequest.id,
						revisionNo: 1,
						stageOrder: stage.stageOrder,
						stageType: stage.stageType,
						approverEmployeeId: approver.id,
						status: stage.stageOrder === workflow.stages[0].stageOrder ? 'PENDING' : 'WAITING',
					})),
				),
			});

			return leaveRequest.id;
		});

		const record = await getLeaveRequestOrThrow(prisma, result);
		await Promise.allSettled([
			sendSubmittedEmail(record),
			sendStageActivationEmails(record),
			sendSubmittedPush(record),
			sendStageActivationPush(record),
			sendSubmittedWhatsApp(record),
			sendStageActivationWhatsApp(record),
		]);

		return res.status(201).json(mapLeaveRequestDetail(record, req.employee.id));
	} catch (error) {
		return next(error);
	}
});

router.post('/leave-requests/:id/resubmit', async (req, res, next) => {
	try {
		const id = Number(req.params.id);

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		const payload = validateLeavePayload(req.body);
		await getLeaveTypeOrThrow(payload.masterCutiKaryawanId);

		const result = await prisma.$transaction(async (tx) => {
			const existing = await getLeaveRequestOrThrow(tx, id);

			if (existing.employeeId !== req.employee.id) {
				throw Object.assign(new Error('Anda tidak memiliki akses ke request cuti ini.'), {
					statusCode: 403,
				});
			}

			if (existing.status !== 'REJECTED') {
				throw Object.assign(new Error('Hanya request cuti berstatus rejected yang dapat di-resubmit.'), {
					statusCode: 400,
				});
			}

			const nextRevisionNo = existing.revisionNo + 1;
			const leaveYear = payload.periodStart.getUTCFullYear();
			const availableBalance = await getAvailableLeaveBalanceOrThrow(
				req.employee.id,
				payload.masterCutiKaryawanId,
				leaveYear,
				tx,
			);
			await assertReplacementEmployeesValid(
				req.employee.id,
				payload.replacementEmployeeIds,
				{
					periodStart: payload.periodStart,
					periodEnd: payload.periodEnd,
				},
				tx,
			);

			if (payload.leaveDays > availableBalance.currentBalance) {
				throw Object.assign(new Error('Jumlah cuti tidak cukup untuk jenis cuti yang dipilih.'), {
					statusCode: 400,
				});
			}

			const workflow = await createLeaveRequestRevision(tx, {
				employeeId: req.employee.id,
				employeeLeaveId: existing.id,
				masterCutiKaryawanId: payload.masterCutiKaryawanId,
				leaveDays: payload.leaveDays,
				periodStart: payload.periodStart,
				periodEnd: payload.periodEnd,
			});

			await tx.employeeLeave.update({
				where: { id },
				data: {
					masterCutiKaryawanId: payload.masterCutiKaryawanId,
					leaveYear: workflow.leaveYear,
					revisionNo: nextRevisionNo,
					status: 'IN_APPROVAL',
					leaveDays: payload.leaveDays,
					periodStart: payload.periodStart,
					periodEnd: payload.periodEnd,
					balanceBefore: workflow.balanceBefore,
					remainingLeave: workflow.remainingLeave,
					currentStageOrder: workflow.stages[0]?.stageOrder || null,
					notes: payload.notes,
					leaveAddress: payload.leaveAddress,
					leaveReason: payload.leaveReason,
					replacementEmployeeId: payload.replacementEmployeeIds[0],
					rejectionNote: null,
					submittedAt: new Date(),
					rejectedAt: null,
					cancelledAt: null,
					approvedAt: null,
				},
			});

			await tx.employeeLeaveRevision.create({
				data: {
					employeeLeaveId: id,
					revisionNo: nextRevisionNo,
					masterCutiKaryawanId: payload.masterCutiKaryawanId,
					status: 'IN_APPROVAL',
					leaveDays: payload.leaveDays,
					periodStart: payload.periodStart,
					periodEnd: payload.periodEnd,
					balanceBefore: workflow.balanceBefore,
					remainingLeave: workflow.remainingLeave,
					notes: payload.notes,
					leaveAddress: payload.leaveAddress,
					leaveReason: payload.leaveReason,
					replacementEmployeeId: payload.replacementEmployeeIds[0],
					submittedAt: new Date(),
				},
			});

			await tx.employeeLeaveReplacementAssignee.createMany({
				data: payload.replacementEmployeeIds.map((replacementEmployeeId, index) => ({
					employeeLeaveId: id,
					revisionNo: nextRevisionNo,
					replacementEmployeeId,
					sequenceNo: index + 1,
				})),
			});

			await tx.employeeLeaveApproval.createMany({
				data: workflow.stages.flatMap((stage) =>
					stage.approvers.map((approver) => ({
						employeeLeaveId: id,
						revisionNo: nextRevisionNo,
						stageOrder: stage.stageOrder,
						stageType: stage.stageType,
						approverEmployeeId: approver.id,
						status: stage.stageOrder === workflow.stages[0].stageOrder ? 'PENDING' : 'WAITING',
					})),
				),
			});

			return id;
		});

		const record = await getLeaveRequestOrThrow(prisma, result);
		await Promise.allSettled([
			sendSubmittedEmail(record),
			sendStageActivationEmails(record),
			sendSubmittedPush(record),
			sendStageActivationPush(record),
			sendSubmittedWhatsApp(record),
			sendStageActivationWhatsApp(record),
		]);

		return res.json(mapLeaveRequestDetail(record, req.employee.id));
	} catch (error) {
		return next(error);
	}
});

router.post('/leave-requests/:id/cancel', async (req, res, next) => {
	try {
		const id = Number(req.params.id);

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		await prisma.$transaction(async (tx) => {
			const existing = await getLeaveRequestOrThrow(tx, id);

			if (existing.employeeId !== req.employee.id) {
				throw Object.assign(new Error('Anda tidak memiliki akses ke request cuti ini.'), {
					statusCode: 403,
				});
			}

			if (existing.status === 'APPROVED' || existing.status === 'CANCELLED') {
				throw Object.assign(new Error('Request cuti ini tidak dapat dibatalkan lagi.'), {
					statusCode: 400,
				});
			}

			await tx.employeeLeave.update({
				where: { id },
				data: {
					status: 'CANCELLED',
					currentStageOrder: null,
					cancelledAt: new Date(),
				},
			});

			await tx.employeeLeaveRevision.update({
				where: {
					employeeLeaveId_revisionNo: {
						employeeLeaveId: id,
						revisionNo: existing.revisionNo,
					},
				},
				data: {
					status: 'CANCELLED',
					cancelledAt: new Date(),
				},
			});

			await tx.employeeLeaveApproval.updateMany({
				where: {
					employeeLeaveId: id,
					revisionNo: existing.revisionNo,
					status: {
						in: ['WAITING', 'PENDING'],
					},
				},
				data: {
					status: 'CANCELLED',
				},
			});
		});

		const record = await getLeaveRequestOrThrow(prisma, id);
		return res.json(mapLeaveRequestDetail(record, req.employee.id));
	} catch (error) {
		return next(error);
	}
});

router.get('/leave-approvals', async (req, res, next) => {
	try {
		const { status, startDate, endDate } = req.query;
		const rows = await listApprovalsForEmployee(req.employee.id, { status, startDate, endDate });
		return res.json(rows);
	} catch (error) {
		return next(error);
	}
});

router.get('/leave-approvals/:id', async (req, res, next) => {
	try {
		const id = Number(req.params.id);

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		const approval = await prisma.employeeLeaveApproval.findUnique({
			where: { id },
			include: {
				approverEmployee: {
					include: {
						jobLevel: true,
					},
				},
				employeeLeave: {
					include: {
						employee: {
							include: {
								jobLevel: true,
								department: true,
							},
						},
						masterCutiKaryawan: true,
						replacementAssignments: {
							include: {
								replacementEmployee: true,
							},
							orderBy: [{ revisionNo: 'desc' }, { sequenceNo: 'asc' }, { id: 'asc' }],
						},
						revisions: {
							include: {
								masterCutiKaryawan: true,
								replacementAssignments: {
									include: {
										replacementEmployee: true,
									},
									orderBy: [{ sequenceNo: 'asc' }, { id: 'asc' }],
								},
							},
						},
						approvals: {
							include: {
								approverEmployee: {
									include: {
										jobLevel: true,
										department: true,
									},
								},
							},
						},
						emailOutbox: true,
					},
				},
			},
		});

		if (!approval) {
			return res.status(404).json({ message: 'Approval cuti tidak ditemukan.' });
		}

		if (approval.approverEmployeeId !== req.employee.id) {
			return res.status(403).json({ message: 'Anda tidak memiliki akses ke approval ini.' });
		}

		return res.json({
			approval: mapApprovalRow(approval, req.employee.id),
			request: mapLeaveRequestDetail(approval.employeeLeave, req.employee.id),
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/leave-approvals/:id/approve', async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		const actionNote = normalizeString(req.body?.note || '');

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		const result = await prisma.$transaction(async (tx) => {
			const approval = await tx.employeeLeaveApproval.findUnique({
				where: { id },
				include: {
					employeeLeave: {
						include: {
							employee: { select: { siteId: true } },
						},
					},
				},
			});

			if (!approval) {
				throw Object.assign(new Error('Approval cuti tidak ditemukan.'), { statusCode: 404 });
			}

			if (approval.approverEmployeeId !== req.employee.id) {
				throw Object.assign(new Error('Anda tidak memiliki akses untuk approval ini.'), {
					statusCode: 403,
				});
			}

			if (req.employee.siteId !== approval.employeeLeave.employee.siteId) {
				throw Object.assign(new Error('Akses ditolak. Data tidak termasuk dalam site Anda.'), {
					statusCode: 403,
				});
			}

			if (approval.status !== 'PENDING') {
				throw Object.assign(new Error('Approval ini sudah tidak aktif untuk diproses.'), {
					statusCode: 409,
				});
			}

			if (
				approval.employeeLeave.revisionNo !== approval.revisionNo ||
				approval.employeeLeave.currentStageOrder !== approval.stageOrder ||
				!['SUBMITTED', 'IN_APPROVAL'].includes(approval.employeeLeave.status)
			) {
				throw Object.assign(new Error('Tahap approval ini sudah tidak aktif.'), {
					statusCode: 409,
				});
			}

			const updated = await tx.employeeLeaveApproval.updateMany({
				where: {
					id,
					status: 'PENDING',
				},
				data: {
					status: 'APPROVED',
					actionNote: actionNote || null,
					actedAt: new Date(),
				},
			});

			if (updated.count !== 1) {
				throw Object.assign(new Error('Approval ini sudah diproses oleh approver lain.'), {
					statusCode: 409,
				});
			}

			await tx.employeeLeaveApproval.updateMany({
				where: {
					employeeLeaveId: approval.employeeLeaveId,
					revisionNo: approval.revisionNo,
					stageOrder: approval.stageOrder,
					id: { not: id },
					status: 'PENDING',
				},
				data: {
					status: 'LOCKED',
				},
			});

			const nextStage = await tx.employeeLeaveApproval.findFirst({
				where: {
					employeeLeaveId: approval.employeeLeaveId,
					revisionNo: approval.revisionNo,
					stageOrder: {
						gt: approval.stageOrder,
					},
					status: 'WAITING',
				},
				orderBy: {
					stageOrder: 'asc',
				},
			});

			if (nextStage) {
				await tx.employeeLeave.update({
					where: { id: approval.employeeLeaveId },
					data: {
						status: 'IN_APPROVAL',
						currentStageOrder: nextStage.stageOrder,
					},
				});

				await tx.employeeLeaveRevision.update({
					where: {
						employeeLeaveId_revisionNo: {
							employeeLeaveId: approval.employeeLeaveId,
							revisionNo: approval.revisionNo,
						},
					},
					data: {
						status: 'IN_APPROVAL',
					},
				});

				await tx.employeeLeaveApproval.updateMany({
					where: {
						employeeLeaveId: approval.employeeLeaveId,
						revisionNo: approval.revisionNo,
						stageOrder: nextStage.stageOrder,
						status: 'WAITING',
					},
					data: {
						status: 'PENDING',
					},
				});
			} else {
				const approvedAt = new Date();
				const leaveDatabaseResult = await applyApprovedLeaveToDatabase(tx, {
					employeeId: approval.employeeLeave.employeeId,
					masterCutiKaryawanId: approval.employeeLeave.masterCutiKaryawanId,
					year: approval.employeeLeave.leaveYear,
					employeeLeaveId: approval.employeeLeaveId,
					leaveDays: approval.employeeLeave.leaveDays,
					periodStart: approval.employeeLeave.periodStart,
					periodEnd: approval.employeeLeave.periodEnd,
					changeDate: approvedAt,
					notes: approval.employeeLeave.notes
						? `${approval.employeeLeave.notes}\n\nRef Workflow: ${approval.employeeLeave.requestNumber}`
						: `Ref Workflow: ${approval.employeeLeave.requestNumber}`,
				});

				await tx.employeeLeave.update({
					where: { id: approval.employeeLeaveId },
					data: {
						status: 'APPROVED',
						currentStageOrder: null,
						remainingLeave: leaveDatabaseResult.balanceAfter,
						approvedAt,
					},
				});

				await tx.employeeLeaveRevision.update({
					where: {
						employeeLeaveId_revisionNo: {
							employeeLeaveId: approval.employeeLeaveId,
							revisionNo: approval.revisionNo,
						},
					},
					data: {
						status: 'APPROVED',
						remainingLeave: leaveDatabaseResult.balanceAfter,
						approvedAt,
					},
				});
			}

			return approval.employeeLeaveId;
		});

		const record = await getLeaveRequestOrThrow(prisma, result);

		if (record.status === 'APPROVED') {
			await Promise.allSettled([
				sendApprovedEmail(record),
				sendApprovedPush(record),
				sendApprovedWhatsApp(record),
			]);
		} else {
			await Promise.allSettled([
				sendStageActivationEmails(record),
				sendStageActivationPush(record),
				sendStageActivationWhatsApp(record),
			]);
		}

		const approval = await prisma.employeeLeaveApproval.findUnique({
			where: { id },
			include: {
				approverEmployee: {
					include: {
						jobLevel: true,
					},
				},
			},
		});

		return res.json({
			approval: mapApprovalRow(approval, req.employee.id),
			request: mapLeaveRequestDetail(record, req.employee.id),
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/leave-approvals/:id/reject', async (req, res, next) => {
	try {
		const id = Number(req.params.id);
		const actionNote = normalizeString(req.body?.note || '');

		if (Number.isNaN(id)) {
			return res.status(400).json({ message: 'ID tidak valid.' });
		}

		if (!actionNote) {
			return res.status(400).json({ message: 'Catatan reject wajib diisi.' });
		}

		const result = await prisma.$transaction(async (tx) => {
			const approval = await tx.employeeLeaveApproval.findUnique({
				where: { id },
				include: {
					employeeLeave: {
						include: {
							employee: { select: { siteId: true } },
						},
					},
				},
			});

			if (!approval) {
				throw Object.assign(new Error('Approval cuti tidak ditemukan.'), { statusCode: 404 });
			}

			if (approval.approverEmployeeId !== req.employee.id) {
				throw Object.assign(new Error('Anda tidak memiliki akses untuk approval ini.'), {
					statusCode: 403,
				});
			}

			if (req.employee.siteId !== approval.employeeLeave.employee.siteId) {
				throw Object.assign(new Error('Akses ditolak. Data tidak termasuk dalam site Anda.'), {
					statusCode: 403,
				});
			}

			if (approval.status !== 'PENDING') {
				throw Object.assign(new Error('Approval ini sudah tidak aktif untuk diproses.'), {
					statusCode: 409,
				});
			}

			if (
				approval.employeeLeave.revisionNo !== approval.revisionNo ||
				approval.employeeLeave.currentStageOrder !== approval.stageOrder ||
				!['SUBMITTED', 'IN_APPROVAL'].includes(approval.employeeLeave.status)
			) {
				throw Object.assign(new Error('Tahap approval ini sudah tidak aktif.'), {
					statusCode: 409,
				});
			}

			const updated = await tx.employeeLeaveApproval.updateMany({
				where: {
					id,
					status: 'PENDING',
				},
				data: {
					status: 'REJECTED',
					actionNote,
					actedAt: new Date(),
				},
			});

			if (updated.count !== 1) {
				throw Object.assign(new Error('Approval ini sudah diproses oleh approver lain.'), {
					statusCode: 409,
				});
			}

			await tx.employeeLeaveApproval.updateMany({
				where: {
					employeeLeaveId: approval.employeeLeaveId,
					revisionNo: approval.revisionNo,
					stageOrder: approval.stageOrder,
					id: { not: id },
					status: 'PENDING',
				},
				data: {
					status: 'LOCKED',
				},
			});

			await tx.employeeLeaveApproval.updateMany({
				where: {
					employeeLeaveId: approval.employeeLeaveId,
					revisionNo: approval.revisionNo,
					status: 'WAITING',
				},
				data: {
					status: 'CANCELLED',
				},
			});

			await tx.employeeLeave.update({
				where: { id: approval.employeeLeaveId },
				data: {
					status: 'REJECTED',
					currentStageOrder: null,
					rejectionNote: actionNote,
					rejectedAt: new Date(),
				},
			});

			await tx.employeeLeaveRevision.update({
				where: {
					employeeLeaveId_revisionNo: {
						employeeLeaveId: approval.employeeLeaveId,
						revisionNo: approval.revisionNo,
					},
				},
				data: {
					status: 'REJECTED',
					rejectionNote: actionNote,
					rejectedAt: new Date(),
				},
			});

			return approval.employeeLeaveId;
		});

		const record = await getLeaveRequestOrThrow(prisma, result);
		await Promise.allSettled([sendRejectedEmail(record), sendRejectedPush(record), sendRejectedWhatsApp(record)]);

		const approval = await prisma.employeeLeaveApproval.findUnique({
			where: { id },
			include: {
				approverEmployee: {
					include: {
						jobLevel: true,
					},
				},
			},
		});

		return res.json({
			approval: mapApprovalRow(approval, req.employee.id),
			request: mapLeaveRequestDetail(record, req.employee.id),
		});
	} catch (error) {
		return next(error);
	}
});

function getEmployeePriority(item) {
	switch (item.category) {
		case 'WARNING_LETTER':
			return 500;
		case 'LEAVE_REJECTED':
			return 400;
		case 'LEAVE_APPROVAL_PENDING':
			return 300;
		case 'LEAVE_APPROVED':
			return 200;
		case 'GUIDANCE_RECORD':
			return 100;
		default:
			return 0;
	}
}

function compareEmployeeNotifications(left, right) {
	const unreadDelta = Number(left.isRead) - Number(right.isRead);

	if (unreadDelta !== 0) {
		return unreadDelta;
	}

	const priorityDelta = getEmployeePriority(right) - getEmployeePriority(left);

	if (priorityDelta !== 0) {
		return priorityDelta;
	}

	const leftTime = new Date(left.sortDate).getTime();
	const rightTime = new Date(right.sortDate).getTime();

	return rightTime - leftTime;
}

function formatLongDateForNotice(value) {
	if (!value) return '-';
	const parsed = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(parsed.getTime())) return '-';
	return parsed.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' });
}

function createPendingApprovalNotification(approval) {
	const activatedAt = approval.updatedAt || approval.createdAt;

	return {
		id: `emp-approval-pending-${approval.id}-${activatedAt.toISOString()}`,
		category: 'LEAVE_APPROVAL_PENDING',
		severity: 'warning',
		title: `Approval menunggu tindakan: ${approval.employeeLeave.requestNumber}`,
		description: `Permohonan cuti ${approval.employeeLeave.employee.fullName} menunggu persetujuan Anda.`,
		targetPath: `/karyawan/cuti/approval/${approval.id}`,
		targetSearch: '',
		dateLabel: `Sejak: ${formatLongDateForNotice(activatedAt)}`,
		sortDate: activatedAt.toISOString(),
		href: `/karyawan/cuti/approval/${approval.id}`,
	};
}

function createApprovedLeaveNotification(record) {
	const approvedAt = record.approvedAt || record.updatedAt || record.createdAt;

	return {
		id: `emp-leave-approved-${record.id}-${approvedAt.toISOString()}`,
		category: 'LEAVE_APPROVED',
		severity: 'success',
		title: `Cuti Disetujui: ${record.requestNumber}`,
		description: `Permohonan cuti Anda telah disetujui.`,
		targetPath: `/karyawan/cuti/${record.id}`,
		targetSearch: '',
		dateLabel: `Approved: ${formatLongDateForNotice(approvedAt)}`,
		sortDate: approvedAt.toISOString(),
		href: `/karyawan/cuti/${record.id}`,
	};
}

function createRejectedLeaveNotification(record) {
	const rejectedAt = record.rejectedAt || record.updatedAt || record.createdAt;

	return {
		id: `emp-leave-rejected-${record.id}-rev-${record.revisionNo}-${rejectedAt.toISOString()}`,
		category: 'LEAVE_REJECTED',
		severity: 'error',
		title: `Cuti Ditolak: ${record.requestNumber}`,
		description: `Permohonan cuti Anda ditolak. Silakan cek detailnya.`,
		targetPath: `/karyawan/cuti/${record.id}`,
		targetSearch: '',
		dateLabel: `Rejected: ${formatLongDateForNotice(rejectedAt)}`,
		sortDate: rejectedAt.toISOString(),
		href: `/karyawan/cuti/${record.id}`,
	};
}

function createGuidanceNotification(record) {
	const { meetingDate } = record;

	return {
		id: `emp-guidance-${record.id}-${meetingDate.toISOString()}`,
		category: 'GUIDANCE_RECORD',
		severity: 'info',
		title: `Catatan Bimbingan Baru`,
		description: `Ada catatan ${record.category === 'GUIDANCE' ? 'bimbingan' : 'pengarahan'} baru untuk Anda.`,
		targetPath: `/karyawan/bimbingan-pengarahan`,
		targetSearch: '',
		dateLabel: `Tanggal: ${formatLongDateForNotice(meetingDate)}`,
		sortDate: meetingDate.toISOString(),
		href: `/karyawan/bimbingan-pengarahan`,
	};
}

function createWarningLetterNotification(record) {
	const { letterDate } = record;
	const documentTitle = formatDisciplineDocumentTitle(record);
	const isWarning = record.category === 'WARNING_LETTER';
	const description = isWarning
		? `Anda menerima Surat Peringatan ke-${record.warningLevel}.`
		: `Anda menerima ${documentTitle}.`;

	return {
		id: `emp-warning-${record.id}-${letterDate.toISOString()}`,
		category: 'WARNING_LETTER',
		severity: 'error',
		title: `${documentTitle} Baru`,
		description,
		targetPath: `/karyawan/surat-peringatan`,
		targetSearch: '',
		dateLabel: `Tanggal: ${formatLongDateForNotice(letterDate)}`,
		sortDate: letterDate.toISOString(),
		href: `/karyawan/surat-peringatan`,
	};
}

async function buildEmployeeLiveNotifications(employeeId) {
	const threshold14Days = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
	const threshold30Days = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

	const [pendingApprovals, approvedLeaves, rejectedLeaves, guidances, warnings] = await Promise.all([
		prisma.employeeLeaveApproval.findMany({
			where: {
				approverEmployeeId: employeeId,
				status: 'PENDING',
			},
			include: {
				employeeLeave: {
					include: { employee: true },
				},
			},
			orderBy: [{ createdAt: 'desc' }],
		}),
		prisma.employeeLeave.findMany({
			where: {
				employeeId,
				status: 'APPROVED',
				approvedAt: { gte: threshold14Days },
			},
			orderBy: [{ approvedAt: 'desc' }],
		}),
		prisma.employeeLeave.findMany({
			where: {
				employeeId,
				status: 'REJECTED',
				updatedAt: { gte: threshold14Days },
			},
			orderBy: [{ updatedAt: 'desc' }],
		}),
		prisma.guidanceRecord.findMany({
			where: {
				employeeId,
				meetingDate: { gte: threshold14Days },
			},
			orderBy: [{ meetingDate: 'desc' }],
		}),
		prisma.warningLetter.findMany({
			where: {
				employeeId,
				letterDate: { gte: threshold30Days },
			},
			orderBy: [{ letterDate: 'desc' }],
		}),
	]);

	return [
		...pendingApprovals.map(createPendingApprovalNotification),
		...approvedLeaves.map(createApprovedLeaveNotification),
		...rejectedLeaves.map(createRejectedLeaveNotification),
		...guidances.map(createGuidanceNotification),
		...warnings.map(createWarningLetterNotification),
	];
}

async function attachEmployeeReadState(employeeId, items) {
	if (!items.length) return [];

	const reads = await prisma.adminNotificationReadState.findMany({
		where: {
			employeeId,
			notificationId: { in: items.map((item) => item.id) },
		},
		select: { notificationId: true, readAt: true },
	});
	const readMap = new Map(reads.map((item) => [item.notificationId, item.readAt]));

	return items.map((item) => ({
		...item,
		isRead: readMap.has(item.id),
		readAt: readMap.get(item.id)?.toISOString() || null,
	}));
}

async function markEmployeeNotificationsRead(employeeId, notificationIds = []) {
	const uniqueNotificationIds = [...new Set(notificationIds.map((value) => String(value).trim()).filter(Boolean))];
	if (!uniqueNotificationIds.length) return;

	await prisma.adminNotificationReadState.createMany({
		data: uniqueNotificationIds.map((notificationId) => ({
			employeeId,
			notificationId,
			readAt: new Date(),
		})),
		skipDuplicates: true,
	});
}

router.get('/notifications', async (req, res, next) => {
	try {
		const employeeId = req.employee.id;
		const items = await attachEmployeeReadState(employeeId, await buildEmployeeLiveNotifications(employeeId));
		const sortedItems = items.sort(compareEmployeeNotifications);

		return res.json({
			totalCount: sortedItems.length,
			unreadCount: sortedItems.filter((item) => !item.isRead).length,
			items: sortedItems.slice(0, 50),
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/notifications/read', async (req, res, next) => {
	try {
		const employeeId = req.employee.id;
		const notificationId = String(req.body?.notificationId || '').trim();

		if (!notificationId) {
			return res.status(400).json({ message: 'notificationId wajib diisi.' });
		}

		await markEmployeeNotificationsRead(employeeId, [notificationId]);
		return res.status(204).send();
	} catch (error) {
		return next(error);
	}
});

router.post('/notifications/read-all', async (req, res, next) => {
	try {
		const employeeId = req.employee.id;
		const notificationIds = Array.isArray(req.body?.notificationIds) ? req.body.notificationIds : [];

		await markEmployeeNotificationsRead(employeeId, notificationIds);
		return res.status(204).send();
	} catch (error) {
		return next(error);
	}
});

router.get('/push-config', async (req, res, next) => {
	try {
		const config = getPushConfig();

		return res.json({
			enabled: config.enabled,
			vapidPublicKey: config.enabled ? config.publicKey : '',
		});
	} catch (error) {
		return next(error);
	}
});

router.post('/push-subscriptions', async (req, res, next) => {
	try {
		const subscription = req.body?.subscription;

		if (!subscription) {
			return res.status(400).json({ message: 'subscription wajib diisi.' });
		}

		await saveEmployeePushSubscription(prisma, {
			employeeId: req.employee.id,
			subscription,
			userAgent: String(req.headers['user-agent'] || ''),
		});

		return res.status(204).send();
	} catch (error) {
		return next(error);
	}
});

router.post('/push-test', async (req, res, next) => {
	try {
		const activeSubscriptionCount = await prisma.employeePushSubscription.count({
			where: {
				employeeId: req.employee.id,
				isActive: true,
			},
		});

		if (activeSubscriptionCount === 0) {
			return res.status(400).json({
				message: 'Belum ada perangkat aktif untuk push. Klik "Aktifkan Push" dulu di menu notifikasi.',
			});
		}

		const result = await sendEmployeePushNotification(prisma, {
			employeeIds: [req.employee.id],
			title: 'Tes Push Sankyu Hub Karyawan',
			body: 'Jika notifikasi ini muncul, push notification di perangkat Anda sudah aktif.',
			url: '/karyawan/cuti',
			tag: `push-test-${req.employee.id}-${Date.now()}`,
		});

		return res.json({
			message: 'Permintaan test push sudah diproses.',
			subscriptions: activeSubscriptionCount,
			...result,
		});
	} catch (error) {
		return next(error);
	}
});

router.delete('/push-subscriptions', async (req, res, next) => {
	try {
		const endpoint = String(req.body?.endpoint || '').trim();

		if (!endpoint) {
			return res.status(400).json({ message: 'endpoint wajib diisi.' });
		}

		await removeEmployeePushSubscription(prisma, {
			employeeId: req.employee.id,
			endpoint,
		});

		return res.status(204).send();
	} catch (error) {
		return next(error);
	}
});

// GET /department-leaves — daftar karyawan sedepartemen yang IN_APPROVAL atau APPROVED (period aktif/akan datang)
router.get('/department-leaves', async (req, res, next) => {
	try {
		const today = new Date();
		today.setHours(0, 0, 0, 0);

		const departmentId = req.employee.departmentId;

		if (!departmentId) {
			return res.json([]);
		}

		const leaves = await prisma.employeeLeave.findMany({
			where: {
				employee: { departmentId, siteId: req.employee.siteId },
				status: { in: ['IN_APPROVAL', 'APPROVED'] },
				OR: [{ status: 'IN_APPROVAL' }, { periodEnd: { gte: today } }],
			},
			include: {
				employee: {
					select: {
						id: true,
						fullName: true,
						employeeNo: true,
						jobLevel: { select: { name: true } },
					},
				},
				masterCutiKaryawan: { select: { leaveType: true } },
			},
			orderBy: [{ status: 'asc' }, { periodStart: 'asc' }],
		});

		const result = leaves.map((l) => ({
			id: l.id,
			requestNumber: l.requestNumber,
			status: l.status,
			employeeId: l.employee.id,
			employeeName: l.employee.fullName,
			employeeNo: l.employee.employeeNo,
			jobLevelName: l.employee.jobLevel?.name || null,
			leaveType: l.masterCutiKaryawan.leaveType,
			periodStart: l.periodStart,
			periodEnd: l.periodEnd,
			leaveDays: l.leaveDays,
		}));

		return res.json(result);
	} catch (error) {
		return next(error);
	}
});

export default router;
