import { getAppBaseUrl, getBrevoApiConfig, getSmtpConfig, getTransporter, sendViaBrevoApi } from './emailService.js';

const BRAND = {
	primary: '#123B66',
	primarySoft: '#E8F1FA',
	text: '#1E293B',
	muted: '#64748B',
	border: '#E2E8F0',
	bg: '#F7FBFF',
	white: '#FFFFFF',
	warningBg: '#FFF7E6',
	warningBorder: '#F5C26B',
	danger: '#B42318',
};

function escapeHtml(value = '') {
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function buildEmailShell({ title, lead, bodyHtml, footerHtml = '' }) {
	const appUrl = escapeHtml(getAppBaseUrl());
	return `<!DOCTYPE html>
<html lang="id">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.bg};font-family:'Segoe UI',Arial,sans-serif;color:${BRAND.text};">
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.bg};padding:32px 16px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background:${BRAND.white};border-radius:12px;overflow:hidden;border:1px solid ${BRAND.border};">
        <tr><td style="background:${BRAND.primary};padding:24px 32px;color:#fff;">
          <div style="font-size:13px;opacity:0.8;letter-spacing:0.4px;">HUB KARYAWAN &middot; KEAMANAN AKUN ADMIN</div>
          <h1 style="margin:6px 0 0;font-size:20px;font-weight:700;">${escapeHtml(title)}</h1>
        </td></tr>
        <tr><td style="padding:28px 32px;">
          ${lead ? `<p style="margin:0 0 18px;font-size:15px;line-height:1.6;">${lead}</p>` : ''}
          ${bodyHtml}
        </td></tr>
        <tr><td style="padding:18px 32px;border-top:1px solid ${BRAND.border};font-size:12px;color:${BRAND.muted};line-height:1.5;">
          ${footerHtml || `Email otomatis dari sistem Hub Karyawan. Jangan balas email ini. <a href="${appUrl}" style="color:${BRAND.primary};">${appUrl}</a>`}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function buildMfaOtpEmail({ code, expiresInMinutes = 10, name = '' }) {
	const safeName = escapeHtml(name || 'Admin');
	const safeCode = escapeHtml(code);
	const html = buildEmailShell({
		title: 'Kode Verifikasi Pemulihan MFA',
		lead: `Halo ${safeName}, kami menerima permintaan untuk masuk menggunakan kode verifikasi email.`,
		bodyHtml: `
          <div style="margin:0 0 18px;text-align:center;">
            <div style="display:inline-block;padding:16px 28px;border-radius:10px;background:${BRAND.primarySoft};border:1px dashed ${BRAND.primary};font-size:30px;letter-spacing:8px;font-weight:700;color:${BRAND.primary};">${safeCode}</div>
          </div>
          <p style="margin:0 0 10px;font-size:14px;line-height:1.6;">Kode ini berlaku selama <strong>${Number(expiresInMinutes) || 10} menit</strong> dan hanya dapat digunakan sekali.</p>
          <p style="margin:0;font-size:14px;line-height:1.6;color:${BRAND.danger};"><strong>Jangan bagikan kode ini kepada siapa pun</strong>, termasuk pihak yang mengaku sebagai IT Support. Jika Anda tidak merasa meminta kode ini, abaikan email ini dan segera laporkan ke Super Admin.</p>`,
		footerHtml: `Jika Anda tidak melakukan permintaan login, segera hubungi Super Admin. Email otomatis dari sistem Hub Karyawan.`,
	});
	const text = [
		`Halo ${name || 'Admin'},`,
		'',
		`Kode verifikasi pemulihan MFA Anda: ${code}`,
		`Kode berlaku ${Number(expiresInMinutes) || 10} menit dan hanya dapat digunakan sekali.`,
		'Jangan bagikan kode ini kepada siapa pun.',
		'Jika Anda tidak merasa meminta kode ini, segera hubungi Super Admin.',
	].join('\n');

	return { subject: 'Kode Verifikasi Pemulihan MFA Admin - Hub Karyawan', html, text };
}

const SECURITY_EVENT_COPY = {
	ENROLL: {
		title: 'MFA Berhasil Diaktifkan',
		lead: 'Autentikator (TOTP) untuk akun admin Anda telah aktif. Login berikutnya memerlukan kode dari aplikasi autentikator.',
		summary: 'MFA diaktifkan pada akun admin Anda.',
	},
	REENROLL: {
		title: 'Pendaftaran Ulang MFA Selesai',
		lead: 'Pendaftaran ulang autentikator telah berhasil. Kode cadangan lama sudah tidak berlaku dan sesi lama telah dicabut.',
		summary: 'Pendaftaran ulang MFA pada akun admin Anda.',
	},
	RESET_BY_SUPERADMIN: {
		title: 'MFA Direset oleh Super Admin',
		lead: 'Super Admin telah mereset konfigurasi MFA akun admin Anda. Anda wajib mendaftar ulang MFA pada login berikutnya.',
		summary: 'MFA pada akun admin Anda direset oleh Super Admin.',
	},
	EMAIL_CHANGE: {
		title: 'Email Akun Admin Diubah',
		lead: 'Email yang tertaut ke akun admin Anda telah diubah oleh Super Admin. Sesi lama telah dicabut.',
		summary: 'Email akun admin Anda diubah oleh Super Admin.',
	},
	ADMIN_LINK_CHANGE: {
		title: 'Tautan Karyawan Akun Admin Diubah',
		lead: 'Super Admin telah mengubah data karyawan yang tertaut ke akun admin Anda. Sesi lama telah dicabut.',
		summary: 'Tautan karyawan pada akun admin Anda diubah oleh Super Admin.',
	},
	ROLE_CHANGE: {
		title: 'Role Akun Admin Diubah',
		lead: 'Role akun admin Anda telah diubah oleh Super Admin. Sesi lama telah dicabut dan persyaratan keamanan mengikuti role baru.',
		summary: 'Role akun admin Anda diubah oleh Super Admin.',
	},
};

function buildMfaSecurityNotificationEmail({ event, name = '', newEmail = null, actorName = null }) {
	const copy = SECURITY_EVENT_COPY[event] || SECURITY_EVENT_COPY.ENROLL;
	const safeName = escapeHtml(name || 'Admin');
	const details = [];
	if (newEmail) {
		details.push(`<li style="margin:0 0 8px;"><strong>Email baru:</strong> ${escapeHtml(newEmail)}</li>`);
	}
	if (actorName) {
		details.push(`<li style="margin:0 0 8px;"><strong>Dilakukan oleh:</strong> ${escapeHtml(actorName)}</li>`);
	}
	details.push(`<li style="margin:0 0 8px;"><strong>Waktu:</strong> ${escapeHtml(new Date().toLocaleString('id-ID'))}</li>`);

	const html = buildEmailShell({
		title: copy.title,
		lead: `Halo ${safeName}, ${escapeHtml(copy.lead)}`,
		bodyHtml: `
          <ul style="margin:0 0 18px;padding-left:18px;font-size:14px;line-height:1.6;color:${BRAND.text};">${details.join('')}</ul>
          <div style="margin:0 0 18px;padding:14px 16px;border-radius:8px;background:${BRAND.warningBg};border:1px solid ${BRAND.warningBorder};font-size:14px;line-height:1.6;color:${BRAND.text};">
            Jika Anda tidak mengenali tindakan ini, segera hubungi Super Admin untuk mengamankan akun Anda.
          </div>`,
	});
	const text = [
		`Halo ${name || 'Admin'},`,
		'',
		copy.lead,
		newEmail ? `Email baru: ${newEmail}` : null,
		actorName ? `Dilakukan oleh: ${actorName}` : null,
		`Waktu: ${new Date().toLocaleString('id-ID')}`,
		'',
		'Jika Anda tidak mengenali tindakan ini, segera hubungi Super Admin untuk mengamankan akun Anda.',
	]
		.filter(Boolean)
		.join('\n');

	return { subject: `${copy.title} - Hub Karyawan`, html, text, summary: copy.summary };
}

async function sendSystemEmail({ to, toName = '', subject, html, text }) {
	const recipientEmail = String(to || '').trim();
	if (!recipientEmail) {
		return { ok: false, error: 'Email penerima belum tersedia.' };
	}

	try {
		const brevoConfig = getBrevoApiConfig();

		if (brevoConfig) {
			return await sendViaBrevoApi({
				recipientEmail,
				recipientName: toName || undefined,
				subject,
				htmlBody: html,
				textBody: text,
			});
		}

		const smtpConfig = getSmtpConfig();
		const transporter = getTransporter();

		if (!transporter || !smtpConfig.from) {
			return { ok: false, error: 'Konfigurasi SMTP belum lengkap.' };
		}

		await transporter.sendMail({
			from: smtpConfig.from,
			to: toName ? `"${String(toName).replace(/"/g, '\\"')}" <${recipientEmail}>` : recipientEmail,
			subject,
			html,
			text,
		});

		return { ok: true };
	} catch (error) {
		return { ok: false, error: error?.message || 'Gagal mengirim email.' };
	}
}

async function sendMfaOtpEmail({ to, name, code, expiresInMinutes = 10 }) {
	const email = buildMfaOtpEmail({ code, expiresInMinutes, name });
	const result = await sendSystemEmail({ to, toName: name, ...email });

	if (!result.ok) {
		// Jangan pernah mencatat kode OTP ke log.
		console.error('[MFA] Gagal mengirim email OTP:', result.error);
	}

	return result;
}

async function sendMfaSecurityNotification({ to, name, event, newEmail = null, actorName = null }) {
	const email = buildMfaSecurityNotificationEmail({ event, name, newEmail, actorName });
	const result = await sendSystemEmail({ to, toName: name, ...email });

	if (!result.ok) {
		console.error('[MFA] Gagal mengirim email notifikasi keamanan:', result.error);
	}

	return result;
}

async function sendMfaEmailChangeNotification({ oldEmail, name, newEmail, actorName = null }) {
	if (!oldEmail) {
		return { ok: false, error: 'Email lama tidak tersedia.' };
	}
	return sendMfaSecurityNotification({ to: oldEmail, name, event: 'EMAIL_CHANGE', newEmail, actorName });
}

export {
	buildMfaOtpEmail,
	buildMfaSecurityNotificationEmail,
	sendMfaEmailChangeNotification,
	sendMfaOtpEmail,
	sendMfaSecurityNotification,
	sendSystemEmail,
};
