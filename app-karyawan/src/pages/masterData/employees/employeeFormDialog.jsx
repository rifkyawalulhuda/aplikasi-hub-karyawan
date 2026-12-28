import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';

import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Grid from '@mui/material/Grid';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';

import MfaCodeFields from '@/components/auth/mfaCodeFields';
import FormInput from '@/components/formInput';
import { useAuth } from '@/contexts/authContext';
import {
	DEFAULT_EMPLOYMENT_TYPE,
	DEFAULT_GRADE,
	EDUCATION_LEVEL_OPTIONS,
	EMPLOYMENT_TYPE_OPTIONS,
	formatEmploymentTypeLabel,
	formatGradeLabel,
	GENDER_OPTIONS,
	GRADE_OPTIONS,
} from '@/constants/employeeMaster';

function toDefaultValues(initialValue) {
	return {
		employeeNo: initialValue?.employeeNo || '',
		password: '',
		fullName: initialValue?.fullName || '',
		employmentType: formatEmploymentTypeLabel(initialValue?.employmentType || DEFAULT_EMPLOYMENT_TYPE),
		siteId: initialValue?.siteId || '',
		departmentId: initialValue?.departmentId || '',
		groupShiftId: initialValue?.groupShiftId || '',
		birthDate: initialValue?.birthDate || '',
		gender: initialValue?.gender || 'MALE',
		workLocationId: initialValue?.workLocationId || '',
		jobRoleId: initialValue?.jobRoleId || '',
		jobLevelId: initialValue?.jobLevelId || '',
		educationLevel: initialValue?.educationLevel || 'SMA',
		grade: formatGradeLabel(initialValue?.grade || DEFAULT_GRADE),
		joinDate: initialValue?.joinDate || '',
		phoneNumber: initialValue?.phoneNumber || '',
		email: initialValue?.email || '',
		mfaMethod: 'totp',
		mfaVerificationCode: '',
	};
}

function EmployeeFormDialog({ open, loading, initialValue, options, onClose, onSubmit }) {
	const isEditMode = Boolean(initialValue);
	const { user } = useAuth();
	const isSuperAdmin = user?.role === 'super_admin';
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

	useEffect(() => {
		reset(toDefaultValues(initialValue));
		setMfaError('');
	}, [initialValue, open, reset]);

	const selectedSiteId = watch('siteId');
	const emailValue = watch('email');
	const mfaMethod = watch('mfaMethod');
	const mfaVerificationCode = watch('mfaVerificationCode');
	const isAdminEmail = Boolean(initialValue?.isMfaAdmin);
	const emailDisabled = isAdminEmail && !isSuperAdmin;
	const emailChanged = isEditMode && emailValue !== (initialValue?.email || '');
	const requiresMfa = isEditMode && isAdminEmail && isSuperAdmin && emailChanged;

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
		const { mfaMethod: _mfaMethod, mfaVerificationCode: _mfaVerificationCode, ...rest } = values;
		onSubmit(rest);
	});

	// Organization masters (department, work location, job role, group shift) are per-site.
	// Super admin sees every site's rows, so narrow the dropdowns to the chosen site.
	const scopedOptions = useMemo(() => {
		if (!isSuperAdmin || selectedSiteId === '' || selectedSiteId == null) {
			return options;
		}

		const matchesSite = (item) => String(item.siteId) === String(selectedSiteId);

		return {
			...options,
			departments: options.departments.filter(matchesSite),
			workLocations: options.workLocations.filter(matchesSite),
			jobRoles: options.jobRoles.filter(matchesSite),
			groupShifts: options.groupShifts.filter(matchesSite),
		};
	}, [options, isSuperAdmin, selectedSiteId]);

	return (
		<Dialog open={open} onClose={loading ? undefined : onClose} fullWidth maxWidth="md">
			<DialogTitle>{isEditMode ? 'Edit Master Karyawan' : 'Tambah Master Karyawan'}</DialogTitle>
			<DialogContent>
				<Grid
					container
					spacing={2}
					component="form"
					id="employee-master-form"
					sx={{ pt: 1 }}
					onSubmit={handleValidSubmit}
				>
					<Grid item xs={12} md={6}>
						<FormInput
							name="employeeNo"
							label="Employee No"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Employee No wajib diisi.' }}
							fullWidth
							autoFocus
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="password"
							label={isEditMode ? 'Password Baru' : 'Password'}
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={isEditMode ? {} : { required: 'Password wajib diisi.' }}
							fullWidth
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="fullName"
							label="Fullname"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Fullname wajib diisi.' }}
							fullWidth
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="employmentType"
							label="Employment Type"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Employment Type wajib dipilih.' }}
							fullWidth
							select
						>
							{EMPLOYMENT_TYPE_OPTIONS.map((option) => (
								<MenuItem key={option.value} value={option.value}>
									{option.label}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					{isSuperAdmin && (
						<Grid item xs={12} md={6}>
							<FormInput
								name="siteId"
								label="Site"
								control={control}
								errors={errors}
								dirtyFields={dirtyFields}
								rules={{ required: 'Site wajib dipilih.' }}
								fullWidth
								select
							>
								{(options.sites || []).map((option) => (
									<MenuItem key={option.id} value={option.id}>
										{option.name}
									</MenuItem>
								))}
							</FormInput>
						</Grid>
					)}
					<Grid item xs={12} md={6}>
						<FormInput
							name="departmentId"
							label="Department"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Department wajib dipilih.' }}
							fullWidth
							select
						>
							{scopedOptions.departments.map((option) => (
								<MenuItem key={option.id} value={option.id}>
									{option.name}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="groupShiftId"
							label="Group Shift"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							fullWidth
							select
						>
							<MenuItem value="">-</MenuItem>
							{scopedOptions.groupShifts.map((option) => (
								<MenuItem key={option.id} value={option.id}>
									{option.groupShiftName}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="birthDate"
							label="Birth Date"
							type="date"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Birth Date wajib diisi.' }}
							fullWidth
							InputLabelProps={{ shrink: true }}
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="gender"
							label="Gender"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Gender wajib dipilih.' }}
							fullWidth
							select
						>
							{GENDER_OPTIONS.map((option) => (
								<MenuItem key={option.value} value={option.value}>
									{option.label}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="workLocationId"
							label="Work Location"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Work Location wajib dipilih.' }}
							fullWidth
							select
						>
							{scopedOptions.workLocations.map((option) => (
								<MenuItem key={option.id} value={option.id}>
									{option.name}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="jobRoleId"
							label="Job Role"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Job Role wajib dipilih.' }}
							fullWidth
							select
						>
							{scopedOptions.jobRoles.map((option) => (
								<MenuItem key={option.id} value={option.id}>
									{option.name}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="jobLevelId"
							label="Job Level"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Job Level wajib dipilih.' }}
							fullWidth
							select
						>
							{options.jobLevels.map((option) => (
								<MenuItem key={option.id} value={option.id}>
									{option.name}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="educationLevel"
							label="Education Level"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Education Level wajib dipilih.' }}
							fullWidth
							select
						>
							{EDUCATION_LEVEL_OPTIONS.map((option) => (
								<MenuItem key={option.value} value={option.value}>
									{option.label}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="grade"
							label="Grade"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Grade wajib dipilih.' }}
							fullWidth
							select
						>
							{GRADE_OPTIONS.map((option) => (
								<MenuItem key={option.value} value={option.value}>
									{option.label}
								</MenuItem>
							))}
						</FormInput>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="joinDate"
							label="Join Date"
							type="date"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Join Date wajib diisi.' }}
							fullWidth
							InputLabelProps={{ shrink: true }}
						/>
					</Grid>
					<Grid item xs={12} md={6}>
						<FormInput
							name="phoneNumber"
							label="Phone Number"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							rules={{ required: 'Phone Number wajib diisi.' }}
							fullWidth
						/>
					</Grid>
					<Grid item xs={12}>
						<FormInput
							name="email"
							label="Email"
							control={control}
							errors={errors}
							dirtyFields={dirtyFields}
							fullWidth
							disabled={emailDisabled}
						/>
						{emailDisabled ? (
							<Alert severity="info" sx={{ mt: 1 }}>
								Email karyawan yang tertaut ke akun admin/super admin hanya dapat diubah oleh Super
								Admin.
							</Alert>
						) : null}
						{isAdminEmail && isSuperAdmin && !emailDisabled ? (
							<Alert severity="info" sx={{ mt: 1 }}>
								Perubahan email akun admin/super admin memerlukan verifikasi MFA milik Anda.
							</Alert>
						) : null}
					</Grid>
					{requiresMfa && (
						<Grid item xs={12}>
							<Stack spacing={1.5}>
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
				<Button type="submit" form="employee-master-form" variant="contained" disabled={loading}>
					{loading ? 'Menyimpan...' : 'Simpan'}
				</Button>
			</DialogActions>
		</Dialog>
	);
}

export default EmployeeFormDialog;
