import { useState } from 'react';

import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

import MailOutlineOutlinedIcon from '@mui/icons-material/MailOutlineOutlined';

import useCountdownUntil from '@/hooks/useCountdownUntil';
import { requestAdminMfaEmailOtp, verifyAdminMfaEmailOtp } from '@/services/mfaApi';
import { formatCountdown, getRetryAfterSeconds } from '@/utils/mfa';

function MfaEmailRecoveryForm({
	tokenPayload,
	emailMasked,
	emailReady = true,
	onVerified,
	onExpired,
	onCancel,
	cancelLabel = 'Kembali ke aplikasi authenticator',
}) {
	const [emailCode, setEmailCode] = useState('');
	const [requesting, setRequesting] = useState(false);
	const [verifying, setVerifying] = useState(false);
	const [requested, setRequested] = useState(false);
	const [message, setMessage] = useState('');
	const [errorMessage, setErrorMessage] = useState('');
	const [resendUntil, setResendUntil] = useState(0);
	const [lockUntil, setLockUntil] = useState(0);

	const resendRemaining = useCountdownUntil(resendUntil);
	const lockRemaining = useCountdownUntil(lockUntil);
	const locked = lockRemaining > 0;

	const handleRequestEmail = async () => {
		if (requesting || resendRemaining > 0) return;
		setRequesting(true);
		setErrorMessage('');
		setMessage('');
		try {
			const response = await requestAdminMfaEmailOtp(tokenPayload);
			setRequested(true);
			setMessage(response?.message || 'Jika email pemulihan tersedia, kode telah dikirim.');
			setResendUntil(Date.now() + 60 * 1000);
		} catch (error) {
			setErrorMessage(error?.message || 'Gagal mengirim kode email.');
			const retryAfter = getRetryAfterSeconds(error);
			if (retryAfter > 0) setResendUntil(Date.now() + retryAfter * 1000);
		} finally {
			setRequesting(false);
		}
	};

	const handleVerifyEmail = async (event) => {
		event.preventDefault();
		if (lockRemaining > 0) return;
		const normalized = String(emailCode || '').replace(/\D/g, '');
		if (!/^\d{6}$/.test(normalized)) {
			setErrorMessage('Kode email harus 6 digit angka.');
			return;
		}
		setVerifying(true);
		setErrorMessage('');
		try {
			const response = await verifyAdminMfaEmailOtp({ ...tokenPayload, code: normalized });
			setEmailCode('');
			onVerified(response);
		} catch (error) {
			const isExpired =
				error?.data?.code === 'MFA_CHALLENGE_INVALID' || error?.data?.code === 'MFA_TOKEN_EXPIRED';
			if (isExpired) {
				onExpired?.(error?.message || 'Sesi verifikasi sudah berakhir. Silakan login kembali.');
				return;
			}
			setErrorMessage(error?.message || 'Verifikasi email gagal.');
			const retryAfter = getRetryAfterSeconds(error);
			if (retryAfter > 0) setLockUntil(Date.now() + retryAfter * 1000);
		} finally {
			setVerifying(false);
		}
	};

	if (!emailReady) {
		return (
			<Alert severity="info">
				Email pemulihan belum tersedia. Hubungi Super Admin untuk melengkapi email akun Anda.
			</Alert>
		);
	}

	return (
		<Box component="form" onSubmit={handleVerifyEmail}>
			<Stack spacing={1.75}>
				{message ? <Alert severity="success">{message}</Alert> : null}
				{errorMessage ? (
					<Alert severity={locked ? 'warning' : 'error'}>
						{locked
							? `Terlalu banyak percobaan. Coba lagi dalam ${formatCountdown(lockRemaining)}.`
							: errorMessage}
					</Alert>
				) : null}
				<Typography variant="body2" color="text.secondary">
					{emailMasked
						? `Kode akan dikirim ke ${emailMasked} bila email tersebut tersedia.`
						: 'Kode akan dikirim ke email pemulihan yang terdaftar bila tersedia.'}
				</Typography>
				<Button
					variant="outlined"
					startIcon={requesting ? <CircularProgress size={16} /> : <MailOutlineOutlinedIcon />}
					disabled={requesting || resendRemaining > 0 || !emailReady}
					onClick={handleRequestEmail}
				>
					{(() => {
						if (requesting) return 'Mengirim...';
						if (resendRemaining > 0) return `Kirim ulang dalam ${formatCountdown(resendRemaining)}`;
						if (requested) return 'Kirim ulang kode';
						return 'Kirim kode ke email';
					})()}
				</Button>
				<TextField
					label="Kode email 6 digit"
					value={emailCode}
					onChange={(event) =>
						setEmailCode(
							String(event.target.value || '')
								.replace(/\D/g, '')
								.slice(0, 6),
						)
					}
					fullWidth
					disabled={verifying || locked}
					inputProps={{ inputMode: 'numeric', maxLength: 6, autoComplete: 'one-time-code' }}
					placeholder="123456"
				/>
				<Button
					type="submit"
					variant="contained"
					size="large"
					disabled={verifying || locked}
					startIcon={verifying ? <CircularProgress size={16} color="inherit" /> : null}
				>
					{verifying ? 'Memverifikasi...' : 'Verifikasi Email'}
				</Button>
				{onCancel ? (
					<Button variant="text" size="small" onClick={() => onCancel?.()} sx={{ alignSelf: 'flex-start' }}>
						{cancelLabel}
					</Button>
				) : null}
			</Stack>
		</Box>
	);
}

export default MfaEmailRecoveryForm;
