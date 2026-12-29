import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';

function LogoutConfirmDialog({ open, onClose, onConfirm }) {
	return (
		<Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
			<DialogTitle sx={{ pb: 1 }}>Konfirmasi Logout</DialogTitle>
			<DialogContent sx={{ pt: '4px !important' }}>
				<DialogContentText>Anda yakin ingin keluar dari akun ini?</DialogContentText>
			</DialogContent>
			<DialogActions sx={{ px: 3, pb: 2 }}>
				<Button onClick={onClose} color="inherit">
					Batal
				</Button>
				<Button variant="contained" color="error" onClick={onConfirm}>
					Ya, Logout
				</Button>
			</DialogActions>
		</Dialog>
	);
}

export default LogoutConfirmDialog;
