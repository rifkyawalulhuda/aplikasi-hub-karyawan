import { useEffect, useState } from 'react';

import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import QrCode2OutlinedIcon from '@mui/icons-material/QrCode2Outlined';

import useCountdownUntil from '@/hooks/useCountdownUntil';
import { downloadDataUrl, downloadTextFile, formatCountdown, getRetryAfterSeconds } from '@/utils/mfa';

async function copyToClipboard(text) {
	if (!text) return false;
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// fallback below
	}
	try {
		const textarea = document.createElement('textarea');
		textarea.value = text;
		textarea.style.position = 'fixed';
		textarea.style.opacity = '0';
		document.body.appendChild(textarea);
		textarea.select();
		const ok = document.execCommand('copy');
		document.body.removeChild(textarea);
		return ok;
	} catch {
		return false;
	}
}

function MfaSetupSteps({
	setupData,
	onConfirm,
	onFinish,
	onRestart,
	description,
	title = 'Aktifkan verifikasi dua langkah',
	backLabel = 'Kembali',
	onBack,
	skipVisible = false,
	skipLoading = false,
	skipError,
	onSkip,
	finishLabel = 'Selesai',
}) {
	const [step, setStep] = useState('qr');
	const [code, setCode] = useState('');
	const [errorMessage, setErrorMessage] = useState('');
	const [errorCode, setErrorCode] = useState('');
	const [lockUntil, setLockUntil] = useState(0);
	const [submitting, setSubmitting] = useState(false);
	const [restarting, setRestarting] = useState(false);
	const [backupCodes, setBackupCodes] = useState([]);
	const [confirmedResponse, setConfirmedResponse] = useState(null);
	const [acknowledged, setAcknowledged] = useState(false);
	const [copied, setCopied] = useState('');
	const [skipConfirmOpen, setSkipConfirmOpen] = useState(false);

	const lockRemaining = useCountdownUntil(lockUntil);

	useEffect(() => {
		setStep('qr');
		setCode('');
		setErrorMessage('');
		setErrorCode('');
		setLockUntil(0);
		setSubmitting(false);
		setRestarting(false);
		setBackupCodes([]);
		setConfirmedResponse(null);
		setAcknowledged(false);
		setCopied('');
	}, [setupData]);

	useEffect(() => {
		if (!copied) return undefined;
		const timer = setTimeout(() => setCopied(''), 2000);
		return () => clearTimeout(timer);
	}, [copied]);

	const handleConfirm = async (event) => {
		event.preventDefault();
		if (lockRemaining > 0) return;
		const normalizedCode = String(code || '').replace(/\D/g, '');
		if (!/^\d{6}$/.test(normalizedCode)) {
			setErrorMessage('Kode autentikator harus 6 digit angka.');
			setErrorCode('');
			return;
		}
		setSubmitting(true);
		setErrorMessage('');
		setErrorCode('');
		try {
			const response = await onConfirm(normalizedCode);
			const codes = Array.isArray(response?.backupCodes) ? response.backupCodes : [];
			if (!codes.length) {
				throw new Error('Kode cadangan tidak diterima dari server.');
			}
			setBackupCodes(codes);
			setConfirmedResponse(response);
			setStep('backup');
		} catch (error) {
			setErrorMessage(error?.message || 'Verifikasi gagal. Coba lagi.');
			setErrorCode(error?.data?.code || '');
			const retryAfter = getRetryAfterSeconds(error);
			if (retryAfter > 0) {
				setLockUntil(Date.now() + retryAfter * 1000);
			}
		} finally {
			setSubmitting(false);
		}
	};

	const handleRestart = async () => {
		if (!onRestart) return;
		setRestarting(true);
		setErrorMessage('');
		setErrorCode('');
		try {
			await onRestart();
		} catch (error) {
			setErrorMessage(error?.message || 'Gagal memulai ulang pendaftaran MFA.');
		} finally {
			setRestarting(false);
		}
	};

	const handleCopyCodes = async () => {
		const ok = await copyToClipboard(backupCodes.join('\n'));
		setCopied(ok ? 'codes' : '');
	};

	const handleDownloadCodes = () => {
		downloadTextFile(
			'mfa-backup-codes.txt',
			[
				'Kode cadangan MFA Hub Karyawan',
				'Simpan di tempat aman. Setiap kode hanya dapat digunakan satu kali.',
				'',
				...backupCodes,
			].join('\n'),
		);
	};

	const handleFinish = () => {
		if (!acknowledged || !confirmedResponse) return;
		onFinish?.(confirmedResponse);
	};

	let qrErrorMessage = errorMessage;
	if (errorCode !== 'MFA_PENDING_EXPIRED' && lockRemaining > 0) {
		qrErrorMessage = `Terlalu banyak percobaan. Coba lagi dalam ${formatCountdown(lockRemaining)}.`;
	}

	return (
		<Stack spacing={2.25}>
			<Stack direction="row" spacing={1.25} alignItems="center">
				<Box
					sx={{
						width: 40,
						height: 40,
						borderRadius: 2,
						display: 'grid',
						placeItems: 'center',
						bgcolor: 'primary.main',
						color: 'primary.contrastText',
						flexShrink: 0,
					}}
				>
					<QrCode2OutlinedIcon fontSize="small" />
				</Box>
				<Box>
					<Typography variant="h6" fontWeight={700}>
						{step === 'backup' ? 'Simpan kode cadangan' : title}
					</Typography>
					<Typography variant="body2" color="text.secondary">
						{step === 'backup'
							? 'Kode cadangan hanya ditampilkan sekali. Simpan sebelum melanjutkan.'
							: description ||
							  'Pindai QR dengan Google Authenticator, Microsoft Authenticator, atau aplikasi TOTP lain.'}
					</Typography>
				</Box>
			</Stack>

			{step === 'qr' ? (
				<>
					{qrErrorMessage ? <Alert severity="error">{qrErrorMessage}</Alert> : null}

					{setupData?.qrDataUrl ? (
						<Paper
							variant="outlined"
							sx={{
								p: 2,
								display: 'flex',
								flexDirection: { xs: 'column', sm: 'row' },
								alignItems: 'center',
								gap: 2,
							}}
						>
							<Box
								component="img"
								src={setupData.qrDataUrl}
								alt="Kode QR MFA"
								sx={{
									width: 200,
									height: 200,
									objectFit: 'contain',
									borderRadius: 2,
									bgcolor: '#fff',
									p: 1,
									flexShrink: 0,
								}}
							/>
							<Stack spacing={1.25} sx={{ width: '100%', minWidth: 0 }}>
								<Typography variant="subtitle2">Kunci manual</Typography>
								<TextField
									value={setupData.manualKey || ''}
									size="small"
									fullWidth
									InputProps={{ readOnly: true }}
									sx={{ '& .MuiInputBase-input': { fontFamily: 'monospace', letterSpacing: 1 } }}
								/>
								<Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
									<Button
										size="small"
										variant="outlined"
										startIcon={<ContentCopyOutlinedIcon />}
										onClick={async () => {
											const ok = await copyToClipboard(setupData.manualKey);
											setCopied(ok ? 'key' : '');
										}}
									>
										{copied === 'key' ? 'Tersalin' : 'Salin kunci'}
									</Button>
									<Button
										size="small"
										variant="outlined"
										startIcon={<DownloadOutlinedIcon />}
										onClick={() => downloadDataUrl('mfa-qr.png', setupData.qrDataUrl)}
									>
										Unduh QR
									</Button>
								</Stack>
								<Typography variant="caption" color="text.secondary">
									Jika QR tidak dapat dipindai, masukkan kunci manual di atas ke aplikasi
									authenticator.
								</Typography>
							</Stack>
						</Paper>
					) : (
						<Stack alignItems="center" py={4}>
							<CircularProgress />
						</Stack>
					)}

					<Box component="form" onSubmit={handleConfirm}>
						<Stack spacing={1.5}>
							<TextField
								label="Kode verifikasi 6 digit"
								value={code}
								onChange={(event) =>
									setCode(
										String(event.target.value || '')
											.replace(/\D/g, '')
											.slice(0, 6),
									)
								}
								fullWidth
								autoFocus
								disabled={submitting || lockRemaining > 0}
								inputProps={{ inputMode: 'numeric', maxLength: 6, autoComplete: 'one-time-code' }}
								placeholder="123456"
							/>
							<Button
								type="submit"
								variant="contained"
								size="large"
								disabled={submitting || lockRemaining > 0 || !setupData?.qrDataUrl}
								startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : null}
							>
								{submitting ? 'Memverifikasi...' : 'Verifikasi & Aktifkan'}
							</Button>
						</Stack>
					</Box>

					{errorCode === 'MFA_PENDING_EXPIRED' && onRestart ? (
						<Button
							variant="outlined"
							onClick={handleRestart}
							disabled={restarting}
							startIcon={restarting ? <CircularProgress size={16} /> : null}
						>
							{restarting ? 'Memuat QR baru...' : 'Mulai ulang pemindaian QR'}
						</Button>
					) : null}
				</>
			) : (
				<Stack spacing={2}>
					<Paper variant="outlined" sx={{ p: 2 }}>
						<Box
							component="ul"
							sx={{
								m: 0,
								p: 0,
								listStyle: 'none',
								display: 'grid',
								gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(2, minmax(0, 1fr))' },
								gap: 1,
							}}
						>
							{backupCodes.map((backupCode) => (
								<Box
									component="li"
									key={backupCode}
									sx={{
										fontFamily: 'monospace',
										fontSize: '0.95rem',
										letterSpacing: 1,
										px: 1.25,
										py: 0.75,
										borderRadius: 1.5,
										bgcolor: 'action.hover',
										textAlign: 'center',
									}}
								>
									{backupCode}
								</Box>
							))}
						</Box>
					</Paper>
					<Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
						<Button
							variant="outlined"
							size="small"
							startIcon={<ContentCopyOutlinedIcon />}
							onClick={handleCopyCodes}
						>
							{copied === 'codes' ? 'Tersalin' : 'Salin semua'}
						</Button>
						<Button
							variant="outlined"
							size="small"
							startIcon={<DownloadOutlinedIcon />}
							onClick={handleDownloadCodes}
						>
							Unduh .txt
						</Button>
					</Stack>
					<Alert severity="warning">
						Kode cadangan dapat dipakai untuk login jika perangkat authenticator hilang. Setiap kode hanya
						berlaku satu kali.
					</Alert>
					<FormControlLabel
						control={
							<Checkbox
								checked={acknowledged}
								onChange={(event) => setAcknowledged(event.target.checked)}
							/>
						}
						label="Saya sudah menyimpan kode cadangan ini di tempat aman."
					/>
					<Button variant="contained" size="large" disabled={!acknowledged} onClick={handleFinish}>
						{finishLabel}
					</Button>
				</Stack>
			)}

			{step === 'qr' ? (
				<Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap justifyContent="space-between">
					{onBack ? (
						<Button onClick={() => onBack?.()} disabled={submitting} color="inherit">
							{backLabel}
						</Button>
					) : (
						<span />
					)}
					{skipVisible && onSkip ? (
						<Button color="warning" onClick={() => setSkipConfirmOpen(true)} disabled={submitting}>
							Lewati untuk sementara
						</Button>
					) : null}
				</Stack>
			) : null}

			{skipError ? <Alert severity="error">{skipError}</Alert> : null}

			<Dialog open={skipConfirmOpen} onClose={() => setSkipConfirmOpen(false)} maxWidth="xs" fullWidth>
				<DialogTitle>Lewati pendaftaran MFA?</DialogTitle>
				<DialogContent>
					<Typography variant="body2" color="text.secondary">
						Anda tetap dapat login, tetapi akun belum terlindungi verifikasi dua langkah. Masa tenggang
						berlaku terbatas dan setelahnya pendaftaran MFA wajib diselesaikan.
					</Typography>
				</DialogContent>
				<DialogActions sx={{ px: 3, pb: 2.5 }}>
					<Button onClick={() => setSkipConfirmOpen(false)} disabled={skipLoading} color="inherit">
						Kembali
					</Button>
					<Button
						variant="contained"
						color="warning"
						disabled={skipLoading}
						onClick={() => {
							setSkipConfirmOpen(false);
							onSkip?.();
						}}
					>
						{skipLoading ? 'Memproses...' : 'Ya, lewati'}
					</Button>
				</DialogActions>
			</Dialog>
		</Stack>
	);
}

export default MfaSetupSteps;
