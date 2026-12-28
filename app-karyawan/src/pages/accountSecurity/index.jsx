import { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useSnackbar } from 'notistack';

import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Breadcrumbs from '@mui/material/Breadcrumbs';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import Link from '@mui/material/Link';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import KeyOutlinedIcon from '@mui/icons-material/KeyOutlined';
import LockPersonOutlinedIcon from '@mui/icons-material/LockPersonOutlined';
import SecurityOutlinedIcon from '@mui/icons-material/SecurityOutlined';

import MfaCodeFields from '@/components/auth/mfaCodeFields';
import MfaSetupSteps from '@/components/auth/mfaSetupSteps';
import PageHeader from '@/components/pageHeader';
import { useAuth } from '@/contexts/authContext';
import useCountdownUntil from '@/hooks/useCountdownUntil';
import {
	confirmAccountMfaSetup,
	getAccountMfa,
	regenerateAccountMfaBackupCodes,
	startAccountMfaSetup,
} from '@/services/mfaApi';
import { downloadTextFile, formatCountdown, formatGraceDate, getRetryAfterSeconds } from '@/utils/mfa';

const MFA_ROLES = ['admin', 'super_admin'];

async function copyText(text) {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		try {
			const area = document.createElement('textarea');
			area.value = text;
			area.style.position = 'fixed';
			area.style.opacity = '0';
			document.body.appendChild(area);
			area.select();
			const ok = document.execCommand('copy');
			document.body.removeChild(area);
			return ok;
		} catch {
			return false;
		}
	}
}

function BackupCodesPanel({ codes, acknowledged, onAcknowledgeChange, onDownload, onCopy, copied }) {
	if (!codes?.length) return null;
	return (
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
					{codes.map((code) => (
						<Box
							component="li"
							key={code}
							sx={{
								fontFamily: 'monospace',
								letterSpacing: 1,
								px: 1.25,
								py: 0.75,
								borderRadius: 1.5,
								bgcolor: 'action.hover',
								textAlign: 'center',
							}}
						>
							{code}
						</Box>
					))}
				</Box>
			</Paper>
			<Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
				<Button size="small" variant="outlined" startIcon={<ContentCopyOutlinedIcon />} onClick={onCopy}>
					{copied ? 'Tersalin' : 'Salin semua'}
				</Button>
				<Button size="small" variant="outlined" startIcon={<DownloadOutlinedIcon />} onClick={onDownload}>
					Unduh .txt
				</Button>
			</Stack>
			<Alert severity="warning">
				Kode cadangan hanya ditampilkan sekali. Simpan di tempat aman; setiap kode hanya dapat dipakai satu
				kali.
			</Alert>
			{onAcknowledgeChange ? (
				<FormControlLabel
					control={
						<Checkbox
							checked={Boolean(acknowledged)}
							onChange={(event) => onAcknowledgeChange(event.target.checked)}
						/>
					}
					label="Saya sudah menyimpan kode cadangan ini di tempat aman."
				/>
			) : null}
		</Stack>
	);
}

function AccountSecurityPage() {
	const { user, updateSession } = useAuth();
	const { enqueueSnackbar } = useSnackbar();
	const isMfaRole = MFA_ROLES.includes(user?.role);

	const [account, setAccount] = useState(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState('');

	// Enrollment / re-enrollment wizard
	const [wizardOpen, setWizardOpen] = useState(false);
	const [wizardStep, setWizardStep] = useState('verify');
	const [verifyMethod, setVerifyMethod] = useState('totp');
	const [verifyCode, setVerifyCode] = useState('');
	const [password, setPassword] = useState('');
	const [verifyError, setVerifyError] = useState('');
	const [verifyLockUntil, setVerifyLockUntil] = useState(0);
	const [verifying, setVerifying] = useState(false);
	const [setupData, setSetupData] = useState(null);
	const [setupLoading, setSetupLoading] = useState(false);

	// Backup code regeneration
	const [regenOpen, setRegenOpen] = useState(false);
	const [regenStep, setRegenStep] = useState('verify');
	const [regenMethod, setRegenMethod] = useState('totp');
	const [regenCode, setRegenCode] = useState('');
	const [regenError, setRegenError] = useState('');
	const [regenLockUntil, setRegenLockUntil] = useState(0);
	const [regenSubmitting, setRegenSubmitting] = useState(false);
	const [newBackupCodes, setNewBackupCodes] = useState([]);
	const [codesAcknowledged, setCodesAcknowledged] = useState(false);
	const [copiedCodes, setCopiedCodes] = useState(false);

	const verifyLockRemaining = useCountdownUntil(verifyLockUntil);
	const regenLockRemaining = useCountdownUntil(regenLockUntil);

	const fetchAccount = useCallback(async () => {
		setLoadError('');
		try {
			const data = await getAccountMfa();
			setAccount(data);
		} catch (error) {
			setLoadError(error?.message || 'Gagal memuat informasi keamanan akun.');
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		if (!isMfaRole) return;
		setLoading(true);
		fetchAccount();
	}, [fetchAccount, isMfaRole]);

	if (!isMfaRole) {
		return <Navigate to="/dashboard" replace />;
	}

	const handleOpenWizard = () => {
		setWizardOpen(true);
		setWizardStep('verify');
		setVerifyMethod('totp');
		setVerifyCode('');
		setPassword('');
		setVerifyError('');
		setVerifyLockUntil(0);
		setSetupData(null);
	};

	const handleCloseWizard = () => {
		if (verifying || setupLoading) return;
		setWizardOpen(false);
		setSetupData(null);
		setPassword('');
		setVerifyCode('');
	};

	const handleStartSetup = async (event) => {
		event.preventDefault();
		if (verifyLockRemaining > 0) return;
		const enabled = Boolean(account?.mfaEnabled);
		if (!enabled) {
			if (!password) {
				setVerifyError('Password saat ini wajib diisi.');
				return;
			}
			setVerifying(true);
			setVerifyError('');
			try {
				const data = await startAccountMfaSetup({ password });
				setSetupData(data);
				setWizardStep('setup');
			} catch (error) {
				setVerifyError(error?.message || 'Password saat ini tidak valid.');
				const retryAfter = getRetryAfterSeconds(error);
				if (retryAfter > 0) setVerifyLockUntil(Date.now() + retryAfter * 1000);
			} finally {
				setVerifying(false);
			}
			return;
		}

		const normalizedCode = verifyMethod === 'backup_code' ? verifyCode.trim() : verifyCode.replace(/\s/g, '');
		if (verifyMethod === 'totp' && !/^\d{6}$/.test(normalizedCode)) {
			setVerifyError('Kode autentikator harus 6 digit angka.');
			return;
		}
		if (verifyMethod === 'backup_code' && !normalizedCode) {
			setVerifyError('Kode cadangan wajib diisi.');
			return;
		}

		setVerifying(true);
		setVerifyError('');
		try {
			const data = await startAccountMfaSetup({
				method: verifyMethod,
				verificationCode: verifyMethod === 'backup_code' ? normalizedCode.toUpperCase() : normalizedCode,
			});
			setSetupData(data);
			setWizardStep('setup');
		} catch (error) {
			setVerifyError(error?.message || 'Verifikasi kode gagal.');
			const retryAfter = getRetryAfterSeconds(error);
			if (retryAfter > 0) setVerifyLockUntil(Date.now() + retryAfter * 1000);
		} finally {
			setVerifying(false);
		}
	};

	const handleSetupConfirm = async (code) => confirmAccountMfaSetup({ code });

	const handleSetupRestart = async () => {
		setSetupLoading(true);
		try {
			if (!account?.mfaEnabled) {
				const data = await startAccountMfaSetup({ password });
				setSetupData(data);
			} else {
				const data = await startAccountMfaSetup({
					method: verifyMethod,
					verificationCode:
						verifyMethod === 'backup_code'
							? verifyCode.trim().toUpperCase()
							: verifyCode.replace(/\s/g, ''),
				});
				setSetupData(data);
			}
		} finally {
			setSetupLoading(false);
		}
	};

	const handleSetupFinish = async (response) => {
		updateSession({
			...(response.user || {}),
			...(response.accessToken
				? {
						accessToken: response.accessToken,
						expiresAt: response.expiresAt,
						tokenType: response.tokenType,
				  }
				: {}),
		});
		setWizardOpen(false);
		setSetupData(null);
		enqueueSnackbar(response?.message || 'MFA berhasil diperbarui.', { variant: 'success' });
		await fetchAccount();
	};

	const handleOpenRegen = () => {
		setRegenOpen(true);
		setRegenStep('verify');
		setRegenMethod('totp');
		setRegenCode('');
		setRegenError('');
		setRegenLockUntil(0);
		setNewBackupCodes([]);
		setCodesAcknowledged(false);
		setCopiedCodes(false);
	};

	const handleCloseRegen = () => {
		if (regenSubmitting) return;
		setRegenOpen(false);
		setNewBackupCodes([]);
		setRegenCode('');
	};

	const handleRegenerate = async (event) => {
		event.preventDefault();
		if (regenLockRemaining > 0) return;
		const normalizedCode = regenMethod === 'backup_code' ? regenCode.trim() : regenCode.replace(/\s/g, '');
		if (regenMethod === 'totp' && !/^\d{6}$/.test(normalizedCode)) {
			setRegenError('Kode autentikator harus 6 digit angka.');
			return;
		}
		if (regenMethod === 'backup_code' && !normalizedCode) {
			setRegenError('Kode cadangan wajib diisi.');
			return;
		}
		setRegenSubmitting(true);
		setRegenError('');
		try {
			const response = await regenerateAccountMfaBackupCodes({
				method: regenMethod,
				verificationCode: regenMethod === 'backup_code' ? normalizedCode.toUpperCase() : normalizedCode,
			});
			setNewBackupCodes(response?.backupCodes || []);
			setRegenStep('codes');
			await fetchAccount();
		} catch (error) {
			setRegenError(error?.message || 'Gagal membuat ulang kode cadangan.');
			const retryAfter = getRetryAfterSeconds(error);
			if (retryAfter > 0) setRegenLockUntil(Date.now() + retryAfter * 1000);
		} finally {
			setRegenSubmitting(false);
		}
	};

	const handleCopyNewCodes = async () => {
		const ok = await copyText(newBackupCodes.join('\n'));
		setCopiedCodes(ok);
		if (ok) setTimeout(() => setCopiedCodes(false), 2000);
	};

	const handleDownloadNewCodes = () => {
		downloadTextFile(
			'mfa-backup-codes.txt',
			[
				'Kode cadangan MFA Hub Karyawan',
				'Simpan di tempat aman. Setiap kode hanya dapat digunakan satu kali.',
				'',
				...newBackupCodes,
			].join('\n'),
		);
	};

	const mfaEnabled = Boolean(account?.mfaEnabled);

	return (
		<>
			<PageHeader title="Keamanan Akun">
				<Breadcrumbs aria-label="breadcrumb" sx={{ textTransform: 'uppercase' }}>
					<Link underline="hover" href="/dashboard">
						Dashboard
					</Link>
					<Typography color="text.tertiary">Pengaturan</Typography>
					<Typography color="text.tertiary">Keamanan Akun</Typography>
				</Breadcrumbs>
			</PageHeader>

			<Stack spacing={2.5} sx={{ pb: 4 }}>
				<Card sx={{ p: { xs: 2.5, md: 3.5 } }}>
					<Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 2 }}>
						<SecurityOutlinedIcon color="primary" />
						<Box>
							<Typography variant="h6" fontWeight={700}>
								Verifikasi Dua Langkah (MFA)
							</Typography>
							<Typography variant="body2" color="text.secondary">
								Lindungi akun admin dengan aplikasi authenticator (TOTP) dan kode cadangan.
							</Typography>
						</Box>
					</Stack>

					{loading ? (
						<Stack alignItems="center" py={6}>
							<CircularProgress />
						</Stack>
					) : null}
					{!loading && loadError ? (
						<Alert
							severity="error"
							action={
								<Button
									color="inherit"
									size="small"
									onClick={() => {
										setLoading(true);
										fetchAccount();
									}}
								>
									Coba lagi
								</Button>
							}
						>
							{loadError}
						</Alert>
					) : null}
					{!loading && !loadError ? (
						<Stack spacing={2.5}>
							<Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
								<Box sx={{ flex: 1 }}>
									<Typography variant="subtitle2" color="text.secondary">
										Status MFA
									</Typography>
									<Stack
										direction="row"
										spacing={1}
										alignItems="center"
										sx={{ mt: 0.5 }}
										flexWrap="wrap"
										useFlexGap
									>
										<Chip
											size="small"
											color={mfaEnabled ? 'success' : 'warning'}
											label={mfaEnabled ? 'Aktif' : 'Belum aktif'}
										/>
										{mfaEnabled && account?.mfaEnrolledAt ? (
											<Typography variant="body2" color="text.secondary">
												Terdaftar sejak {formatGraceDate(account.mfaEnrolledAt)}
											</Typography>
										) : null}
									</Stack>
								</Box>
								<Button
									variant="contained"
									startIcon={<LockPersonOutlinedIcon />}
									onClick={handleOpenWizard}
									disabled={wizardOpen}
								>
									{mfaEnabled ? 'Daftar Ulang MFA' : 'Aktifkan MFA'}
								</Button>
							</Stack>

							<Divider />

							<Box
								sx={{
									display: 'grid',
									gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
									gap: 2,
								}}
							>
								<Box>
									<Typography variant="subtitle2" color="text.secondary">
										Email pemulihan
									</Typography>
									<Typography variant="body1" sx={{ mt: 0.5 }}>
										{account?.emailMasked || 'Belum tersedia'}
									</Typography>
								</Box>
								<Box>
									<Typography variant="subtitle2" color="text.secondary">
										Sisa kode cadangan
									</Typography>
									<Typography variant="body1" sx={{ mt: 0.5 }}>
										{mfaEnabled ? `${account?.backupCodesRemaining ?? 0} kode` : '-'}
									</Typography>
								</Box>
							</Box>

							{!mfaEnabled && account?.graceEndsAt ? (
								<Alert severity="warning">
									Masa tenggang pendaftaran MFA berakhir pada {formatGraceDate(account.graceEndsAt)}.
									Setelah itu Anda wajib mendaftarkan MFA untuk dapat login.
								</Alert>
							) : null}
							{!mfaEnabled && account?.mfaRecoveryRequired ? (
								<Alert severity="error">
									Akun Anda wajib mendaftar ulang MFA sebelum dapat melanjutkan. Selesaikan
									pendaftaran sekarang.
								</Alert>
							) : null}
							{!account?.emailMasked ? (
								<Alert severity="info">
									Email pemulihan belum tersedia. Hubungi Super Admin untuk melengkapi email pada data
									karyawan Anda agar pemulihan MFA dapat digunakan.
								</Alert>
							) : null}

							{mfaEnabled ? (
								<>
									<Divider />
									<Stack
										direction={{ xs: 'column', sm: 'row' }}
										spacing={1.5}
										alignItems={{ sm: 'center' }}
										justifyContent="space-between"
									>
										<Box>
											<Typography variant="subtitle2">Kode cadangan</Typography>
											<Typography variant="body2" color="text.secondary">
												Buat ulang 10 kode cadangan baru. Kode lama akan hangus setelah
												verifikasi.
											</Typography>
										</Box>
										<Button
											variant="outlined"
											startIcon={<KeyOutlinedIcon />}
											onClick={handleOpenRegen}
										>
											Buat Ulang Kode Cadangan
										</Button>
									</Stack>
								</>
							) : null}

							{wizardOpen ? (
								<Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, mt: 1 }}>
									{wizardStep === 'verify' ? (
										<Stack spacing={2} component="form" onSubmit={handleStartSetup}>
											<Typography variant="subtitle1" fontWeight={700}>
												{mfaEnabled
													? 'Verifikasi kode saat ini'
													: 'Konfirmasi password saat ini'}
											</Typography>
											<Typography variant="body2" color="text.secondary">
												{mfaEnabled
													? 'Verifikasi dengan authenticator atau kode cadangan untuk mendaftarkan ulang MFA.'
													: 'Masukkan password akun Anda untuk memulai pendaftaran MFA.'}
											</Typography>

											{mfaEnabled ? (
												<MfaCodeFields
													method={verifyMethod}
													onMethodChange={(next) => {
														setVerifyMethod(next);
														setVerifyCode('');
														setVerifyError('');
													}}
													code={verifyCode}
													onCodeChange={setVerifyCode}
													errorMessage={verifyError}
													lockRemaining={verifyLockRemaining}
													disabled={verifying}
												/>
											) : (
												<>
													{verifyError && verifyLockRemaining <= 0 ? (
														<Alert severity="error">{verifyError}</Alert>
													) : null}
													{verifyLockRemaining > 0 ? (
														<Alert severity="warning">
															Terlalu banyak percobaan. Coba lagi dalam{' '}
															{formatCountdown(verifyLockRemaining)}.
														</Alert>
													) : null}
													<TextField
														label="Password saat ini"
														type="password"
														value={password}
														onChange={(event) => setPassword(event.target.value)}
														fullWidth
														autoComplete="current-password"
														disabled={verifying || verifyLockRemaining > 0}
													/>
												</>
											)}

											<Stack direction="row" spacing={1} justifyContent="flex-end">
												<Button
													onClick={handleCloseWizard}
													disabled={verifying}
													color="inherit"
												>
													Batal
												</Button>
												<Button
													type="submit"
													variant="contained"
													disabled={verifying || verifyLockRemaining > 0}
													startIcon={
														verifying ? (
															<CircularProgress size={16} color="inherit" />
														) : null
													}
												>
													{verifying ? 'Memverifikasi...' : 'Lanjutkan'}
												</Button>
											</Stack>
										</Stack>
									) : (
										<MfaSetupSteps
											setupData={setupData}
											onConfirm={handleSetupConfirm}
											onFinish={handleSetupFinish}
											onRestart={handleSetupRestart}
											onBack={handleCloseWizard}
											backLabel="Tutup"
											title={mfaEnabled ? 'Daftar ulang MFA' : 'Aktifkan verifikasi dua langkah'}
											description="Pindai QR dengan aplikasi authenticator lalu verifikasi kode 6 digit."
											finishLabel="Selesai"
										/>
									)}
								</Paper>
							) : null}
						</Stack>
					) : null}
				</Card>
			</Stack>

			<Dialog
				open={regenOpen}
				onClose={regenStep === 'codes' && !codesAcknowledged ? undefined : handleCloseRegen}
				fullWidth
				maxWidth="sm"
			>
				<DialogTitle>Buat Ulang Kode Cadangan</DialogTitle>
				<DialogContent>
					{regenStep === 'verify' ? (
						<Stack spacing={2} component="form" onSubmit={handleRegenerate} sx={{ pt: 1 }}>
							<Typography variant="body2" color="text.secondary">
								Verifikasi identitas Anda sebelum membuat kode cadangan baru.
							</Typography>
							<MfaCodeFields
								method={regenMethod}
								onMethodChange={(next) => {
									setRegenMethod(next);
									setRegenCode('');
									setRegenError('');
								}}
								code={regenCode}
								onCodeChange={setRegenCode}
								errorMessage={regenError}
								lockRemaining={regenLockRemaining}
								disabled={regenSubmitting}
							/>
							<DialogActions sx={{ px: 0, pb: 0 }}>
								<Button onClick={handleCloseRegen} disabled={regenSubmitting} color="inherit">
									Batal
								</Button>
								<Button
									type="submit"
									variant="contained"
									disabled={regenSubmitting || regenLockRemaining > 0}
									startIcon={regenSubmitting ? <CircularProgress size={16} color="inherit" /> : null}
								>
									{regenSubmitting ? 'Memproses...' : 'Buat Ulang'}
								</Button>
							</DialogActions>
						</Stack>
					) : (
						<Stack spacing={1} sx={{ pt: 1 }}>
							<BackupCodesPanel
								codes={newBackupCodes}
								acknowledged={codesAcknowledged}
								onAcknowledgeChange={setCodesAcknowledged}
								onCopy={handleCopyNewCodes}
								onDownload={handleDownloadNewCodes}
								copied={copiedCodes}
							/>
						</Stack>
					)}
				</DialogContent>
				{regenStep === 'codes' ? (
					<DialogActions sx={{ px: 3, pb: 2.5 }}>
						<Button
							variant="contained"
							disabled={!codesAcknowledged}
							onClick={() => {
								setRegenOpen(false);
								setNewBackupCodes([]);
							}}
						>
							Selesai
						</Button>
					</DialogActions>
				) : null}
			</Dialog>
		</>
	);
}

export default AccountSecurityPage;
