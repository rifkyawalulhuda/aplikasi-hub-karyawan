import { useCallback, useEffect, useRef, useState } from 'react';

import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import ArrowBackOutlinedIcon from '@mui/icons-material/ArrowBackOutlined';
import SecurityOutlinedIcon from '@mui/icons-material/SecurityOutlined';

import MfaSetupSteps from '@/components/auth/mfaSetupSteps';
import { confirmAdminMfaSetup, skipAdminMfaSetup, startAdminMfaSetup } from '@/services/mfaApi';

import MfaEmailRecoveryForm from './mfaEmailRecoveryForm';

function MfaSetupWizard({ setup, onComplete, onSkipComplete, onBack }) {
	const isRecovery = setup.mode === 'recovery';
	// Respons email OTP sudah menyelesaikan verifikasi email, jadi wizard
	// langsung masuk ke pemindaian QR tanpa meminta kode email lagi.
	const recoveryEmailVerified = isRecovery && setup.emailVerified === true;
	const emailReady = isRecovery || setup.emailReady !== false;
	const [token, setToken] = useState(setup.setupToken);
	let initialStage = 'loading';
	if (isRecovery && !recoveryEmailVerified) {
		initialStage = 'recovery-email';
	} else if (!emailReady) {
		initialStage = 'email-required';
	}
	const [stage, setStage] = useState(initialStage);
	const [setupData, setSetupData] = useState(null);
	const [loadError, setLoadError] = useState('');
	const [skipLoading, setSkipLoading] = useState(false);
	const [skipError, setSkipError] = useState('');
	const onBackRef = useRef(onBack);

	useEffect(() => {
		onBackRef.current = onBack;
	}, [onBack]);

	const startSetup = useCallback(async (tokenToUse) => {
		setLoadError('');
		setSetupData(null);
		setStage('loading');
		try {
			const data = await startAdminMfaSetup({ setupToken: tokenToUse });
			setSetupData(data);
			setStage('setup');
		} catch (error) {
			const isExpired =
				error?.data?.code === 'MFA_TOKEN_INVALID' ||
				error?.data?.code === 'MFA_TOKEN_EXPIRED' ||
				error?.data?.code === 'MFA_CHALLENGE_TYPE_INVALID';
			const message = isExpired
				? 'Sesi pendaftaran MFA sudah berakhir. Silakan login kembali.'
				: error?.message || 'Gagal memuat data pendaftaran MFA.';
			if (isExpired) {
				onBackRef.current?.(message);
				return;
			}
			setLoadError(message);
			setStage('error');
		}
	}, []);

	useEffect(() => {
		if (emailReady && (!isRecovery || recoveryEmailVerified)) {
			startSetup(setup.setupToken);
		}
	}, [emailReady, isRecovery, recoveryEmailVerified, setup.setupToken, startSetup]);

	const handleConfirm = async (code) => confirmAdminMfaSetup({ setupToken: token, code });

	const handleSkip = async () => {
		setSkipLoading(true);
		setSkipError('');
		try {
			const response = await skipAdminMfaSetup({ setupToken: token });
			onSkipComplete(response);
		} catch (error) {
			setSkipError(error?.message || 'Pendaftaran MFA tidak dapat dilewati.');
		} finally {
			setSkipLoading(false);
		}
	};

	if (stage === 'recovery-email') {
		return (
			<Stack spacing={2.25}>
				<Stack direction="row" spacing={1.25} alignItems="center">
					<SecurityOutlinedIcon color="primary" />
					<Typography variant="h5" fontWeight={700}>
						Pendaftaran ulang MFA
					</Typography>
				</Stack>
				<Typography variant="body2" color="text.secondary">
					Verifikasi email pemulihan Anda terlebih dahulu untuk mendaftarkan ulang aplikasi authenticator.
				</Typography>

				<MfaEmailRecoveryForm
					tokenPayload={{ setupToken: token }}
					emailMasked={setup.emailMasked}
					emailReady={setup.emailReady !== false}
					onVerified={(response) => {
						const nextToken = response?.setupToken;
						if (!nextToken) {
							setLoadError('Token pendaftaran ulang MFA tidak diterima.');
							setStage('error');
							return;
						}
						setToken(nextToken);
						startSetup(nextToken);
					}}
					onExpired={(message) => onBackRef.current?.(message)}
				/>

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

	if (stage === 'email-required') {
		return (
			<Stack spacing={2}>
				<Alert severity="warning">
					Email pemulihan belum tersedia. Lengkapi email akun Anda di Master Karyawan atau minta Super Admin
					melengkapinya sebelum mendaftarkan MFA.
				</Alert>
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

	if (stage === 'loading') {
		return (
			<Stack spacing={2} alignItems="center" py={4}>
				<CircularProgress />
				<Typography variant="body2" color="text.secondary">
					Menyiapkan pendaftaran MFA...
				</Typography>
			</Stack>
		);
	}

	if (stage === 'error') {
		return (
			<Stack spacing={2}>
				<Alert severity="error">{loadError || 'Gagal memuat pendaftaran MFA.'}</Alert>
				<Button variant="contained" onClick={() => startSetup(token)} sx={{ alignSelf: 'flex-start' }}>
					Coba lagi
				</Button>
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

	return (
		<MfaSetupSteps
			setupData={setupData}
			onConfirm={handleConfirm}
			onFinish={onComplete}
			onRestart={() => startSetup(token)}
			onBack={onBack}
			backLabel="Kembali ke login"
			description={
				isRecovery
					? 'Pindai QR dengan aplikasi authenticator Anda untuk mendaftarkan ulang MFA.'
					: 'Pindai QR dengan Google Authenticator, Microsoft Authenticator, atau aplikasi TOTP lain.'
			}
			skipVisible={!isRecovery && Boolean(setup.canSkip)}
			skipLoading={skipLoading}
			skipError={skipError}
			onSkip={handleSkip}
		/>
	);
}

export default MfaSetupWizard;
