import { useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';

import Breadcrumbs from '@mui/material/Breadcrumbs';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CircularProgress from '@mui/material/CircularProgress';
import InputAdornment from '@mui/material/InputAdornment';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

import AddOutlinedIcon from '@mui/icons-material/AddOutlined';
import SearchOutlinedIcon from '@mui/icons-material/SearchOutlined';

import CardHeader from '@/components/cardHeader';
import DeleteConfirmDialog from '@/components/masterData/deleteConfirmDialog';
import PageHeader from '@/components/pageHeader';
import { useAuth } from '@/contexts/authContext';
import apiRequest from '@/services/api';
import { resetAdminMfa } from '@/services/mfaApi';

import AdminFormDialog from './adminFormDialog';
import AdminTable from './adminTable';
import ResetAdminMfaDialog from './resetAdminMfaDialog';

async function fetchAdmins() {
	return apiRequest('/master/admins');
}

async function fetchEmployeeOptions() {
	return apiRequest('/master/employees');
}

async function fetchSiteOptions() {
	return apiRequest('/master/sites').catch(() => []);
}

function AdminsPage() {
	const { enqueueSnackbar } = useSnackbar();
	const { user } = useAuth();
	const [rows, setRows] = useState([]);
	const [resetDialogOpen, setResetDialogOpen] = useState(false);
	const [resetTarget, setResetTarget] = useState(null);
	const [employeeOptions, setEmployeeOptions] = useState([]);
	const [siteOptions, setSiteOptions] = useState([]);
	const [loading, setLoading] = useState(true);
	const [submitting, setSubmitting] = useState(false);
	const [formOpen, setFormOpen] = useState(false);
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [selectedItem, setSelectedItem] = useState(null);
	const [searchKeyword, setSearchKeyword] = useState('');

	useEffect(() => {
		const init = async () => {
			setLoading(true);

			try {
				const [admins, employees, sites] = await Promise.all([
					fetchAdmins(),
					fetchEmployeeOptions(),
					fetchSiteOptions(),
				]);
				setRows(admins);
				setEmployeeOptions(employees);
				setSiteOptions(sites);
			} catch (error) {
				enqueueSnackbar(error.message, { variant: 'error' });
			} finally {
				setLoading(false);
			}
		};

		init();
	}, [enqueueSnackbar]);

	const normalizedKeyword = searchKeyword.trim().toLowerCase();
	const filteredRows = rows.filter((row) => {
		if (!normalizedKeyword) {
			return true;
		}

		const searchableValues = [row.id, row.employeeName, row.employeeNo, row.email, row.role];

		return searchableValues.some((value) =>
			String(value || '')
				.toLowerCase()
				.includes(normalizedKeyword),
		);
	});

	const closeFormDialog = () => {
		setFormOpen(false);
		setSelectedItem(null);
	};

	const closeDeleteDialog = () => {
		setDeleteOpen(false);
		setSelectedItem(null);
	};

	const closeResetDialog = () => {
		setResetDialogOpen(false);
		setResetTarget(null);
	};

	const handleResetMfa = async ({ method, verificationCode }) => {
		if (!resetTarget) return;
		const response = await resetAdminMfa({
			id: resetTarget.id,
			method,
			verificationCode,
		});
		if (response?.admin) {
			setRows((currentRows) =>
				currentRows.map((item) => (item.id === response.admin.id ? response.admin : item)),
			);
		}
		closeResetDialog();
		enqueueSnackbar(response?.message || 'MFA berhasil direset. Admin wajib mendaftar ulang MFA.', {
			variant: 'success',
		});
	};

	const canResetMfa = user?.role === 'super_admin';

	const handleSubmit = async (values) => {
		setSubmitting(true);

		try {
			const payload =
				values.role === 'super_admin'
					? {
							fullName: values.fullName,
							employeeNo: values.employeeNo,
							email: values.email,
							employeeId: null,
							password: values.password,
							role: values.role,
							siteId: null,
					  }
					: {
							employeeId: Number(values.employeeId),
							password: values.password,
							role: values.role,
							siteId: values.siteId ? Number(values.siteId) : null,
					  };
			if (values.mfaVerificationCode) {
				payload.mfaMethod = values.mfaMethod;
				payload.mfaVerificationCode = values.mfaVerificationCode;
			}
			let savedItem;

			if (selectedItem) {
				savedItem = await apiRequest(`/master/admins/${selectedItem.id}`, {
					method: 'PUT',
					body: JSON.stringify(payload),
				});
			} else {
				savedItem = await apiRequest('/master/admins', {
					method: 'POST',
					body: JSON.stringify(payload),
				});
			}

			setRows((currentRows) => {
				if (selectedItem) {
					return currentRows.map((item) => (item.id === savedItem.id ? savedItem : item));
				}

				return [...currentRows, savedItem].sort((a, b) => a.id - b.id);
			});
			closeFormDialog();
			enqueueSnackbar(`Master Admin berhasil ${selectedItem ? 'diperbarui' : 'ditambahkan'}.`, {
				variant: 'success',
			});
		} catch (error) {
			enqueueSnackbar(error.message, { variant: 'error' });
		} finally {
			setSubmitting(false);
		}
	};

	const handleDelete = async () => {
		if (!selectedItem) {
			return;
		}

		setSubmitting(true);

		try {
			await apiRequest(`/master/admins/${selectedItem.id}`, {
				method: 'DELETE',
			});
			setRows((currentRows) => currentRows.filter((item) => item.id !== selectedItem.id));
			closeDeleteDialog();
			enqueueSnackbar('Master Admin berhasil dihapus.', { variant: 'error' });
		} catch (error) {
			enqueueSnackbar(error.message, { variant: 'error' });
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<>
			<PageHeader title="Master Admin">
				<Breadcrumbs aria-label="breadcrumb" sx={{ textTransform: 'uppercase' }}>
					<Link underline="hover" href="#!">
						Data Master
					</Link>
					<Typography color="text.tertiary">Administrasi &amp; Akses</Typography>
					<Typography color="text.tertiary">Master Admin</Typography>
				</Breadcrumbs>
			</PageHeader>
			<Card sx={{ minHeight: '60vh', p: 3 }}>
				<CardHeader
					title="Master Admin"
					subtitle="Kelola akun Super Admin mandiri serta admin yang terhubung ke data master karyawan. Akun role user hanya ditampilkan."
					size="small"
					sx={{ mb: 2.5, alignItems: 'flex-start', gap: 1.5 }}
				>
					<Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} alignItems={{ md: 'center' }}>
						<TextField
							size="small"
							label="Cari Data"
							value={searchKeyword}
							onChange={(event) => setSearchKeyword(event.target.value)}
							placeholder="Nama, NIK, role..."
							sx={{ minWidth: { xs: '100%', md: 320 } }}
							InputProps={{
								startAdornment: (
									<InputAdornment position="start">
										<SearchOutlinedIcon fontSize="small" />
									</InputAdornment>
								),
							}}
						/>
						<Button variant="contained" startIcon={<AddOutlinedIcon />} onClick={() => setFormOpen(true)}>
							Tambah Data
						</Button>
					</Stack>
				</CardHeader>
				{loading ? (
					<Stack alignItems="center" justifyContent="center" py={10}>
						<CircularProgress />
					</Stack>
				) : (
					<AdminTable
						rows={filteredRows}
						canResetMfa={canResetMfa}
						currentAdminId={user?.id}
						onEdit={(item) => {
							setSelectedItem(item);
							setFormOpen(true);
						}}
						onDelete={(item) => {
							setSelectedItem(item);
							setDeleteOpen(true);
						}}
						onResetMfa={(item) => {
							setResetTarget(item);
							setResetDialogOpen(true);
						}}
					/>
				)}
			</Card>
			<AdminFormDialog
				open={formOpen}
				loading={submitting}
				initialValue={selectedItem}
				employeeOptions={employeeOptions}
				siteOptions={siteOptions}
				onClose={closeFormDialog}
				onSubmit={handleSubmit}
			/>
			<DeleteConfirmDialog
				open={deleteOpen}
				loading={submitting}
				title="Master Admin"
				itemName={selectedItem?.employeeName}
				onClose={closeDeleteDialog}
				onConfirm={handleDelete}
			/>
			<ResetAdminMfaDialog
				open={resetDialogOpen}
				admin={resetTarget}
				onClose={closeResetDialog}
				onSubmit={handleResetMfa}
			/>
		</>
	);
}

export default AdminsPage;
