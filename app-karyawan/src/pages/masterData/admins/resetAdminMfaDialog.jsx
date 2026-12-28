import { useEffect, useState } from 'react';

import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';

import MfaCodeFields from '@/components/auth/mfaCodeFields';
import useCountdownUntil from '@/hooks/useCountdownUntil';
import { getRetryAfterSeconds } from '@/utils/mfa';

function ResetAdminMfaDialog({ open, admin, onClose, onSubmit }) {
	const [method, setMethod] = useState('totp');
	const [code, setCode] = useState('');
	const [errorMessage, setErrorMessage] = useState('');
	const [lockUntil, setLockUntil] = useState(0);
	const [submitting, setSubmitting] = useState(false);
	const lockRemaining = useCountdownUntil(lockUntil);

	useEffect(() => {
		if (open) {
			setMethod('totp');
			setCode('');
			setErrorMessage('');
			setLockUntil(0);
			setSubmitting(false);
		}
	}, [open, admin?.id]);

	const handleClose = () => {
		if (submitting) return;
		onClose?.();
	};

	const handleSubmit = async (event) => {
		event.preventDefault();
		if (lockRemaining > 0 || submitting) return;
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
			await onSubmit({
				method,
				verificationCode: method === 'backup_code' ? normalized.toUpperCase() : normalized.replace(/\s/g, ''),
			});
		} catch (error) {
			setErrorMessage(error?.message || 'Gagal mereset MFA.');
			const retryAfter = getRetryAfterSeconds(error);
			if (retryAfter > 0) setLockUntil(Date.now() + retryAfter * 1000);
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<Dialog open={open} onClose={submitting ? undefined : handleClose} fullWidth maxWidth="sm">
			<DialogTitle>Reset MFA</DialogTitle>
			<DialogContent>
				<Stack spacing={2} component="form" onSubmit={handleSubmit} sx={{ pt: 1 }}>
					<Alert severity="warning">
						Reset MFA untuk <strong>{admin?.employeeName || 'admin terpilih'}</strong>. Verifikasi
						menggunakan kode autentikator atau kode cadangan milik Super Admin yang sedang login. Secret
						TOTP dan seluruh kode cadangan milik admin ini akan dihapus. Admin wajib mendaftar ulang MFA
						pada login berikutnya.
					</Alert>
					<MfaCodeFields
						method={method}
						onMethodChange={(next) => {
							setMethod(next);
							setCode('');
							setErrorMessage('');
						}}
						code={code}
						onCodeChange={setCode}
						errorMessage={errorMessage}
						lockRemaining={lockRemaining}
						disabled={submitting}
					/>
					<DialogActions sx={{ px: 0, pb: 0 }}>
						<Button onClick={handleClose} disabled={submitting} color="inherit">
							Batal
						</Button>
						<Button
							type="submit"
							color="error"
							variant="contained"
							disabled={submitting || lockRemaining > 0}
							startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : null}
						>
							{submitting ? 'Memproses...' : 'Reset MFA'}
						</Button>
					</DialogActions>
				</Stack>
			</DialogContent>
		</Dialog>
	);
}

export default ResetAdminMfaDialog;
