import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

function AuthLoadingScreen({ message = 'Memeriksa sesi perangkat...' }) {
	return (
		<Box sx={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
			<Stack spacing={2} alignItems="center">
				<CircularProgress size={32} />
				<Typography variant="body2" color="text.secondary">
					{message}
				</Typography>
			</Stack>
		</Box>
	);
}

export default AuthLoadingScreen;
