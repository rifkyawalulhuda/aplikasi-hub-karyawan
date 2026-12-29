import { useMemo } from 'react';

import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

import DeleteOutlineOutlinedIcon from '@mui/icons-material/DeleteOutlineOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import RestartAltOutlinedIcon from '@mui/icons-material/RestartAltOutlined';

import EnhancedTable, { createRowNumberColumn } from '@/components/dataTable';
import { formatGraceDate } from '@/utils/mfa';

function AdminTable({ rows, onEdit, onDelete, onResetMfa, canResetMfa = false, currentAdminId = null }) {
	const columns = useMemo(
		() => [
			createRowNumberColumn(),
			{ field: 'employeeName', headerName: 'NAMA', minWidth: 220, flex: 1 },
			{ field: 'employeeNo', headerName: 'NIK', minWidth: 140 },
			{
				field: 'role',
				headerName: 'ROLE',
				minWidth: 120,
				renderCell: (params) => {
					const role = String(params.value || '').toLowerCase();
					if (role === 'super_admin') {
						return <Chip size="small" color="primary" label="super_admin" />;
					}
					if (role === 'admin') {
						return <Chip size="small" color="info" variant="outlined" label="admin" />;
					}
					return <Chip size="small" color="default" variant="outlined" label={role || '-'} />;
				},
			},
			{
				field: 'email',
				headerName: 'EMAIL',
				minWidth: 200,
				flex: 0.8,
				renderCell: (params) => {
					const row = params.row || {};
					const isMfaRole = ['admin', 'super_admin'].includes(row.role);
					if (!row.email && isMfaRole) {
						return (
							<Typography variant="caption" color="error" fontWeight={600}>
								Email belum diisi
							</Typography>
						);
					}
					return params.value || '-';
				},
			},
			{
				field: 'mfaEnabled',
				headerName: 'MFA',
				minWidth: 160,
				renderCell: (params) => {
					const row = params.row || {};
					if (row.mfaRecoveryRequired) {
						return <Chip size="small" color="error" variant="outlined" label="Wajib daftar ulang" />;
					}
					if (row.mfaEnabled) {
						return <Chip size="small" color="success" label="Aktif" />;
					}
					if (row.graceEndsAt) {
						const graceEndsAt = new Date(row.graceEndsAt);
						if (graceEndsAt.getTime() > Date.now()) {
							return (
								<Chip
									size="small"
									color="info"
									variant="outlined"
									label={`Masa tenggang s.d. ${formatGraceDate(row.graceEndsAt)}`}
								/>
							);
						}
					}
					return <Chip size="small" color="warning" variant="outlined" label="Belum aktif" />;
				},
			},
		],
		[],
	);

	if (rows.length === 0) {
		return (
			<Stack py={8} alignItems="center" spacing={1}>
				<Typography variant="h6">Belum ada data master admin</Typography>
				<Typography variant="body2" color="text.secondary">
					Tambahkan master admin pertama dari form input.
				</Typography>
			</Stack>
		);
	}

	const getActions = (row) => {
		// Role user adalah akun lama yang hanya boleh dilihat.
		if (row?.role === 'user') {
			return [];
		}

		const actions = [
			{
				key: 'edit',
				label: 'Edit',
				icon: <EditOutlinedIcon fontSize="small" color="primary" />,
				onClick: onEdit,
			},
		];
		if (
			canResetMfa &&
			['admin', 'super_admin'].includes(row?.role) &&
			row?.id &&
			row.id !== currentAdminId &&
			onResetMfa
		) {
			actions.push({
				key: 'reset-mfa',
				label: 'Reset MFA',
				icon: <RestartAltOutlinedIcon fontSize="small" color="warning" />,
				onClick: onResetMfa,
			});
		}
		if (row?.id !== currentAdminId) {
			actions.push({
				key: 'delete',
				label: 'Hapus',
				icon: <DeleteOutlineOutlinedIcon fontSize="small" color="error" />,
				onClick: onDelete,
			});
		}
		return actions;
	};

	return (
		<EnhancedTable
			rows={rows}
			columns={columns}
			columnResizeKey="master-admin-table"
			getContextMenuActions={getActions}
			height={520}
		/>
	);
}

export default AdminTable;
