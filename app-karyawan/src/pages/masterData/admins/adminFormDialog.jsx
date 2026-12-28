import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';

import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Grid from '@mui/material/Grid';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';

import MfaCodeFields from '@/components/auth/mfaCodeFields';
import FormInput from '@/components/formInput';

const ROLE_OPTIONS = [
	{ value: 'super_admin', label: 'super_admin' },
	{ value: 'admin', label: 'admin' },
	{ value: 'user', label: 'user' },
];

const MFA_ROLES = new Set(['admin', 'super_admin']);

function toDefaultValues(initialValue) {
	return {
		employeeId: initialValue?.employeeId || '',
		employeeNo: initialValue?.employeeNo || '',
		password: '',
		role: initialValue?.role || 'user',
		siteId: initialValue?.siteId || '',
		mfaMethod: 'totp',
		mfaVerificationCode: '',
	};
}

function AdminFormDialog({ open, loading, initialValue, employeeOptions, siteOptions, onClose, onSubmit }) {
	const isEditMode = Boolean(initialValue);
	const {
		control,
		handleSubmit,
		reset,
		setValue,
		watch,
		formState: { errors, dirtyFields },
	} = useForm({
		defaultValues: toDefaultValues(initialValue),
	});
	const [mfaError, setMfaError] = useState('');

	const selectedEmployeeId = watch('employeeId');
	const selectedRole = watch('role');
	const mfaMethod = watch('mfaMethod');
	const mfaVerificationCode = watch('mfaVerificationCode');
	const showSiteField = selectedRole === 'admin' || selectedRole === 'user';
	const selectedEmployee = employeeOptions.find((item) => item.id === Number(selectedEmployeeId)) || null;
	const requiresMfa =
		isEditMode &&
		(Boolean(dirtyFields.employeeId) || selectedRole !== (initialValue?.role || 'user')) &&
		(MFA_ROLES.has(initialValue?.role) || MFA_ROLES.has(selectedRole));

	useEffect(() => {
		reset(toDefaultValues(initialValue));
		setMfaError('');
	}, [initialValue, open, reset]);

	const handleValidSubmit = handleSubmit((values) => {
		if (requiresMfa) {
			const rawCode = String(values.mfaVerificationCode || '').trim();
			const normalized = values.mfaMethod === 'backup_code' ? rawCode.toUpperCase() : rawCode.replace(/\s/g, '');
			if (!normalized) {
				setMfaError('Kode verifikasi MFA wajib diisi.');
				return;
			}
			if (values.mfaMethod !== 'backup_code' && !/^\d{6}$/.test(normalized)) {
				setMfaError('Kode autentikator harus 6 digit angka.');
				return;
			}
			setMfaError('');
			onSubmit({ ...values, mfaVerificationCode: normalized });
			return;
		}
		onSubmit(values);
	});

	useEffect(() => {
		setValue('employeeNo', selectedEmployee?.employeeNo || '');
	}, [selectedEmployee, setValue]);

	return (
		<Dialog open={open} onClose={loading ? undefined : onClose} fullWidth maxWidth="sm">
			<DialogTitle>{isEditMode ? 'Edit Master Admin' : 'Tambah Master Admin'}</DialogTitle>
			<DialogContent>
				<Grid
					container
					spacing={2}
					component="form"
					id="master-admin-form"
					sx={{ pt: 1 }}
					onSubmit={handleValidSubmit}
				>
					<Grid item xs={12} md={6}>
						<Controller
							name="employeeId"
							control={control}
							rules={{ required: 'Nama wajib dipilih.' }}
							render={({ field }) => (
								<Autocomplete
									options={employeeOptions}
									getOptionLabel={(option) => option.fullName || ''}
									isOptionEqualToValue={(option, value) => option.id === value.id}
									value={employeeOptions.find((item) => item.id === Number(field.value)) || null}
									onChange={(_, option) => field.onChange(option?.id || '')}
									renderInput={(params) => (
										<TextField
											{...params}
											label="Nama"
											error={!!errors.employeeId}
											helperText={errors.employeeId ? errors.employeeId.message : ' '}
										/>
									)}
								/>
							)}
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="employeeNo"
							label="NIK"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							fullWidth
							disabled
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="password"
							label={isEditMode ? 'Password Baru' : 'Password'}
							type="password"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={isEditMode ? {} : { required: 'Password wajib diisi.' }}
							fullWidth
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="role"
							label="Role"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Role wajib dipilih.' }}
							fullWidth
							select
						>
							{ROLE_OPTIONS.map((option) => (
								<MenuItem key={option.value} value={option.value}>
									{option.label}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					{showSiteField && (
						<Grid item xs={12} md={6}>
							<FormInput
								name="siteId"
								label="Site"
								control={control}
								errors={errors}
								dirtyFields={dirtyFields}
								rules={{ required: 'Site wajib dipilih untuk role yang dipilih.' }}
								fullWidth
								select
							>
								{(siteOptions || []).map((option) => (
									<MenuItem key={option.id} value={option.id}>
										{option.name}
									</MenuItem>
								))}
							</FormInput>
						</Grid>
					)}
					{requiresMfa && (
						<Grid item xs={12}>
							<Stack spacing={1.5}>
								<Alert severity="info">
									Perubahan role atau data karyawan tertaut untuk akun admin/super admin memerlukan
									verifikasi MFA milik Anda.
								</Alert>
								<MfaCodeFields
									method={mfaMethod}
									onMethodChange={(nextMethod) => {
										setValue('mfaMethod', nextMethod, { shouldDirty: true });
										setValue('mfaVerificationCode', '');
										setMfaError('');
									}}
									code={mfaVerificationCode}
									onCodeChange={(nextCode) => {
										setValue('mfaVerificationCode', nextCode, { shouldDirty: true });
										setMfaError('');
									}}
									errorMessage={mfaError}
									disabled={loading}
								/>
							</Stack>
						</Grid>
					)}
				</Grid>
			</DialogContent>
			<DialogActions sx={{ px: 3, pb: 3 }}>
				<Button onClick={onClose} disabled={loading} color="inherit">
					Batal
				</Button>
				<Button type="submit" form="master-admin-form" variant="contained" disabled={loading}>
					{loading ? 'Menyimpan...' : 'Simpan'}
				</Button>
			</DialogActions>
		</Dialog>
	);
}

export default AdminFormDialog;
