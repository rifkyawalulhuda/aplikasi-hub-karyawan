import Alert from '@mui/material/Alert';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';

import { formatCountdown } from '@/utils/mfa';

export const MFA_METHOD_OPTIONS = [
	{ value: 'totp', label: 'Aplikasi Authenticator' },
	{ value: 'backup_code', label: 'Kode Cadangan' },
];

function MfaCodeFields({
	method = 'totp',
	onMethodChange,
	code = '',
	onCodeChange,
	errorMessage,
	lockRemaining = 0,
	disabled = false,
	autoFocus = true,
	showMethodSwitch = true,
}) {
	const locked = lockRemaining > 0;
	const inputDisabled = disabled || locked;

	return (
		<Stack spacing={1.75}>
			{showMethodSwitch ? (
				<ToggleButtonGroup
					exclusive
					size="small"
					value={method}
					onChange={(_, value) => {
						if (value) onMethodChange?.(value);
					}}
					disabled={inputDisabled}
					aria-label="Metode verifikasi MFA"
				>
					{MFA_METHOD_OPTIONS.map((option) => (
						<ToggleButton key={option.value} value={option.value}>
							{option.label}
						</ToggleButton>
					))}
				</ToggleButtonGroup>
			) : null}

			<TextField
				label={method === 'backup_code' ? 'Kode cadangan' : 'Kode 6 digit'}
				value={code}
				onChange={(event) => onCodeChange?.(event.target.value)}
				disabled={inputDisabled}
				autoFocus={autoFocus}
				fullWidth
				autoComplete="one-time-code"
				inputProps={{
					inputMode: method === 'backup_code' ? 'text' : 'numeric',
					maxLength: method === 'backup_code' ? 14 : 6,
					autoCapitalize: 'characters',
				}}
				placeholder={method === 'backup_code' ? 'ABCD-EFGH-JKLM' : '123456'}
				helperText={
					method === 'backup_code'
						? 'Masukkan salah satu kode cadangan yang belum pernah dipakai.'
						: 'Masukkan kode dari aplikasi authenticator.'
				}
			/>

			{locked ? (
				<Alert severity="warning">
					Terlalu banyak percobaan. Coba lagi dalam {formatCountdown(lockRemaining)}.
				</Alert>
			) : null}
			{errorMessage && !locked ? <Alert severity="error">{errorMessage}</Alert> : null}
			{locked && errorMessage ? (
				<Typography variant="caption" color="text.secondary">
					{errorMessage}
				</Typography>
			) : null}
		</Stack>
	);
}

export default MfaCodeFields;
