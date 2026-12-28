import { useState } from 'react';

import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import ArrowBackOutlinedIcon from '@mui/icons-material/ArrowBackOutlined';
import MailOutlineOutlinedIcon from '@mui/icons-material/MailOutlineOutlined';
import SecurityOutlinedIcon from '@mui/icons-material/SecurityOutlined';

import MfaCodeFields from '@/components/auth/mfaCodeFields';
import useCountdownUntil from '@/hooks/useCountdownUntil';
import { verifyAdminMfaChallenge } from '@/services/mfaApi';
import { getRetryAfterSeconds } from '@/utils/mfa';

import MfaEmailRecoveryForm from './mfaEmailRecoveryForm';

function MfaChallengeForm({ challenge, onVerified, onSetupRequired, onBack }) {
	const emailReady = challenge?.emailReady !== false;
	const emailMasked = challenge?.emailMasked || '';
	const [method, setMethod] = useState('totp');
	const [code, setCode] = useState('');
	const [errorMessage, setErrorMessage] = useState('');
	const [submitting, setSubmitting] = useState(false);
	const [lockUntil, setLockUntil] = useState(0);

	const lockRemaining = useCountdownUntil(lockUntil);
	const locked = lockRemaining > 0;

	const handleMethodChange = (nextMethod) => {
		setMethod(nextMethod);
		setErrorMessage('');
		setCode('');
	};

	const handleVerify = async (event) => {
		event.preventDefault();
		if (locked) return;

		const normalized = String(code || '').trim();

		if (method === 'backup_code') {
			if (!normalized) {
				setErrorMessage('Kode cadangan wajib diisi.');
				return;
			}
		} else if (!/^\d{6}$/.test(normalized.replace(/\s/g, ''))) {
			setErrorMessage('Kode autentikator harus 6 digit angka.');
			return;
		}

		setSubmitting(true);
		setErrorMessage('');
		try {
			const response = await verifyAdminMfaChallenge({
				challengeToken: challenge.challengeToken,
				method: method === 'backup_code' ? 'backup_code' : 'totp',
				code: method === 'backup_code' ? normalized.toUpperCase() : normalized.replace(/\s/g, ''),
			});
			onVerified(response);
		} catch (error) {
			const isExpired =
				error?.data?.code === 'MFA_CHALLENGE_INVALID' || error?.data?.code === 'MFA_TOKEN_EXPIRED';
			if (isExpired) {
				onBack?.('Sesi verifikasi MFA sudah berakhir. Silakan masuk kembali dengan kredensial Anda.');
				return;
			}
			setErrorMessage(error?.message || 'Verifikasi gagal.');
			const retryAfter = getRetryAfterSeconds(error);
			if (retryAfter > 0) setLockUntil(Date.now() + retryAfter * 1000);
		} finally {
			setSubmitting(false);
		}
	};

	const handleEmailVerified = (response) => {
		// Email OTP adalah jalur pemulihan: responsnya membawa setupToken untuk
		// mendaftarkan ulang authenticator, bukan access token.
		if (response?.setupToken) {
			onSetupRequired?.(response);
			return;
		}
		onVerified?.(response);
	};

	const handleExpired = (message) => {
		onBack?.(message);
	};

	return (
		<Stack spacing={2.25}>
			<Stack direction="row" spacing={1.25} alignItems="center">
				<SecurityOutlinedIcon color="primary" />
				<Typography variant="h5" fontWeight={700}>
					Verifikasi dua langkah
				</Typography>
			</Stack>
			<Typography variant="body2" color="text.secondary">
				Masukkan kode dari aplikasi authenticator, kode cadangan, atau kode yang dikirim ke email pemulihan.
			</Typography>

			{method === 'email_otp' ? (
				<MfaEmailRecoveryForm
					tokenPayload={{ challengeToken: challenge.challengeToken }}
					emailMasked={emailMasked}
					emailReady={emailReady}
					onVerified={handleEmailVerified}
					onExpired={handleExpired}
					onCancel={() => handleMethodChange('totp')}
				/>
			) : (
				<Box component="form" onSubmit={handleVerify}>
					<Stack spacing={2}>
						<MfaCodeFields
							method={method}
							onMethodChange={handleMethodChange}
							code={code}
							onCodeChange={setCode}
							errorMessage={errorMessage}
							lockRemaining={lockRemaining}
							disabled={submitting}
						/>
						<Button
							type="submit"
							variant="contained"
							size="large"
							disabled={submitting || locked}
							startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : null}
						>
							{submitting ? 'Memverifikasi...' : 'Verifikasi'}
						</Button>
					</Stack>
				</Box>
			)}

			{!emailReady ? (
				<Alert severity="info">
					Email pemulihan belum tersedia. Hubungi Super Admin untuk melengkapi email akun Anda.
				</Alert>
			) : null}

			{method !== 'email_otp' ? (
				<Button
					variant="text"
					size="small"
					startIcon={<MailOutlineOutlinedIcon />}
					onClick={() => handleMethodChange('email_otp')}
					disabled={!emailReady}
					sx={{ alignSelf: 'flex-start' }}
				>
					Kehilangan akses ke authenticator?
				</Button>
			) : null}

			<Button
				variant="text"
				color="inherit"
				startIcon={<ArrowBackOutlinedIcon />}
				onClick={() => onBack?.()}
				sx={{ alignSelf: 'flex-start' }}
			>
				Kembali ke login
			</Button>
		</Stack>
	);
}

export default MfaChallengeForm;
