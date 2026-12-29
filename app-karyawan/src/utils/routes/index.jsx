import { lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';

import ScrollToTopOnRouteChange from '@hocs/withScrollTopOnRouteChange';
import withLazyLoadably from '@hocs/withLazyLoadably';

import ProtectedRoute from '@/components/auth/protectedRoute';
import PublicOnlyRoute from '@/components/auth/publicOnlyRoute';
import EmployeeProtectedRoute from '@/components/auth/employeeProtectedRoute';
import EmployeePublicOnlyRoute from '@/components/auth/employeePublicOnlyRoute';
import EmployeeAuthLayout from '@/components/layouts/employeeAuthLayout';
import EmployeeMobileLayout from '@/components/layouts/employeeMobileLayout';
import EmployeePortalProviderLayout from '@/components/layouts/employeePortalProviderLayout';
import MinimalLayout from '@/components/layouts/minimalLayout';
import MainLayout from '@/components/layouts/mainLayout';

const LoginPage = withLazyLoadably(lazy(() => import('@/pages/login')));
const EmployeeLoginPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/login')));
const EmployeeDashboardPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/dashboard')));
const EmployeeProfilePage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/profile')));
const EmployeeGuidanceRecordsPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/guidanceRecords')));
const EmployeeWarningLettersPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/warningLetters')));
const EmployeeTrainingRecordsPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/trainingRecords')));
const EmployeeLeaveCenterPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/leaveCenter')));
const EmployeeLeaveRequestDetailPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeMobile/leaveRequestDetail')),
);
const EmployeeLeavePrintPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/leavePrint')));
const EmployeeLeaveApprovalDetailPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeMobile/leaveApprovalDetail')),
);
const MasterUnitsPage = withLazyLoadably(lazy(() => import('@/pages/masterData/masterUnits')));
const MasterVendorsPage = withLazyLoadably(lazy(() => import('@/pages/masterData/masterVendors')));
const AdminsPage = withLazyLoadably(lazy(() => import('@/pages/masterData/admins')));
const MasterDataDokumenCombinedPage = withLazyLoadably(
	lazy(() => import('@/pages/masterData/masterDataDokumenCombined')),
);
const GuidanceRecordsPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/guidanceRecords')));
const GuidanceRecordDetailPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/guidanceRecords/detail')));
const GuidanceRecordBulkPrintPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeData/guidanceRecords/bulkPrint')),
);
const WarningLettersPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/warningLetters')));
const WarningLetterDetailPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/warningLetters/detail')));
const WarningLetterBulkPrintPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeData/warningLetters/bulkPrint')),
);
const AdminNotificationsPage = withLazyLoadably(lazy(() => import('@/pages/adminNotifications')));
const LicenseCertificationsPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/licenseCertifications')));
const TrainingRecordsPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/trainingRecords')));
const EmployeeDetailListPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/employeeDetail')));
const EmployeeDetailPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/employeeDetail/detail')));
const JobRequirementRecapPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/jobRequirement')));
const MasterTrainingPage = withLazyLoadably(lazy(() => import('@/pages/masterData/masterTraining')));
const LeaveCombinedPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/leaveCombined')));
const EmployeeLeavePrintAdminPage = withLazyLoadably(lazy(() => import('@/pages/employeeData/leaveFlow/print')));
const UnitLicenseCertificationsPage = withLazyLoadably(lazy(() => import('@/pages/unitData/licenseCertifications')));
const DepartmentLeavesPage = withLazyLoadably(lazy(() => import('@/pages/employeeMobile/departmentLeaves')));
const SiteApprovalConfigPage = withLazyLoadably(lazy(() => import('@/pages/masterData/siteApprovalConfig')));
const EmailNotificationSettingsPage = withLazyLoadably(
	lazy(() => import('@/pages/masterData/emailNotificationSettings')),
);
const MasterDataKaryawanCombinedPage = withLazyLoadably(
	lazy(() => import('@/pages/masterData/masterDataKaryawanCombined')),
);
const LimbahB3CombinedPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeData/pencatatanLimbahB3/LimbahB3Combined')),
);
const LimbahNonB3CombinedPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeData/pencatatanLimbahNonB3/LimbahNonB3Combined')),
);
const PencatatanLimbahNonB3PrintPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeData/pencatatanLimbahNonB3/PencatatanLimbahNonB3Print')),
);
const NeracaLimbahB3PrintPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeData/pencatatanLimbahB3/NeracaLimbahB3Print')),
);
const PencatatanLimbahB3PrintPage = withLazyLoadably(
	lazy(() => import('@/pages/employeeData/pencatatanLimbahB3/PencatatanLimbahB3Print')),
);
const DashboardPage = withLazyLoadably(lazy(() => import('@/pages/dashboard')));
const AccountSecurityPage = withLazyLoadably(lazy(() => import('@/pages/accountSecurity')));
const LembarPengirimanPage = withLazyLoadably(lazy(() => import('@/pages/dokumen/lembarPengiriman')));
const LembarPengirimanPrintPage = withLazyLoadably(lazy(() => import('@/pages/dokumen/lembarPengiriman/print')));
const LembarPengirimanBulkPrintPage = withLazyLoadably(
	lazy(() => import('@/pages/dokumen/lembarPengiriman/bulkPrint')),
);

function Router() {
	return (
		<BrowserRouter>
			<ScrollToTopOnRouteChange>
				<Routes>
					<Route element={<EmployeePortalProviderLayout />}>
						<Route element={<EmployeePublicOnlyRoute />}>
							<Route element={<EmployeeAuthLayout />}>
								<Route path="/karyawan/login" element={<EmployeeLoginPage />} />
							</Route>
						</Route>
						<Route element={<EmployeeProtectedRoute />}>
							<Route path="/karyawan/cuti/:id/print" element={<EmployeeLeavePrintPage />} />
							<Route path="/karyawan" element={<EmployeeMobileLayout />}>
								<Route index element={<EmployeeDashboardPage />} />
								<Route path="cuti" element={<EmployeeLeaveCenterPage />} />
								<Route path="cuti/approval/:approvalId" element={<EmployeeLeaveApprovalDetailPage />} />
								<Route path="cuti/:id" element={<EmployeeLeaveRequestDetailPage />} />
								<Route path="profil" element={<EmployeeProfilePage />} />
								<Route path="bimbingan-pengarahan" element={<EmployeeGuidanceRecordsPage />} />
								<Route path="pelatihan" element={<EmployeeTrainingRecordsPage />} />
								<Route path="surat-peringatan" element={<EmployeeWarningLettersPage />} />
								<Route path="cuti-departemen" element={<DepartmentLeavesPage />} />
							</Route>
						</Route>
					</Route>
					<Route element={<PublicOnlyRoute />}>
						<Route element={<MinimalLayout />}>
							<Route path="/login" element={<LoginPage />} />
						</Route>
					</Route>
					<Route element={<ProtectedRoute />}>
						<Route
							path="/print/data-karyawan/bimbingan-pengarahan"
							element={<GuidanceRecordBulkPrintPage />}
						/>
						<Route
							path="/print/data-karyawan/data-surat-peringatan"
							element={<WarningLetterBulkPrintPage />}
						/>
						<Route
							path="/print/data-karyawan/cuti-karyawan/:id"
							element={<EmployeeLeavePrintAdminPage />}
						/>
						<Route path="/print/limbah-b3/neraca" element={<NeracaLimbahB3PrintPage />} />
						<Route path="/print/limbah-b3/pencatatan" element={<PencatatanLimbahB3PrintPage />} />
						<Route path="/print/limbah-non-b3/pencatatan" element={<PencatatanLimbahNonB3PrintPage />} />
						<Route
							path="/print/dokumen/lembar-pengiriman-massal"
							element={<LembarPengirimanBulkPrintPage />}
						/>
						<Route path="/print/dokumen/lembar-pengiriman/:id" element={<LembarPengirimanPrintPage />} />
						<Route path="/" element={<MainLayout />}>
							<Route index element={<Navigate to="/dashboard" replace />} />
							<Route path="dashboard" element={<DashboardPage />} />
							<Route
								path="data-master/master-data-karyawan/employees"
								element={<MasterDataKaryawanCombinedPage />}
							/>
							<Route path="data-master/administrasi-akses/master-admin" element={<AdminsPage />} />
							<Route
								path="data-master/master-data-karyawan/admins"
								element={<Navigate to="/data-master/administrasi-akses/master-admin" replace />}
							/>
							<Route
								path="data-master/master-data-karyawan/sites"
								element={<MasterDataKaryawanCombinedPage />}
							/>
							<Route
								path="data-master/master-data-karyawan/work-locations"
								element={<MasterDataKaryawanCombinedPage />}
							/>
							<Route
								path="data-master/master-data-karyawan/departments"
								element={<MasterDataKaryawanCombinedPage />}
							/>
							<Route
								path="data-master/master-data-karyawan/job-roles"
								element={<MasterDataKaryawanCombinedPage />}
							/>
							<Route
								path="data-master/master-data-karyawan/job-levels"
								element={<MasterDataKaryawanCombinedPage />}
							/>
							<Route
								path="data-master/master-data-karyawan/group-shifts"
								element={<MasterDataKaryawanCombinedPage />}
							/>
							<Route
								path="data-master/master-data-karyawan/site-approval-config"
								element={<SiteApprovalConfigPage />}
							/>
							<Route path="pengaturan/email-notifikasi" element={<EmailNotificationSettingsPage />} />
							<Route path="pengaturan/keamanan" element={<AccountSecurityPage />} />
							<Route path="data-master/master-data-unit/master-unit" element={<MasterUnitsPage />} />
							<Route path="data-master/master-data-unit/master-vendor" element={<MasterVendorsPage />} />
							<Route
								path="data-master/master-data-dokumen/master-dok-pkb"
								element={<MasterDataDokumenCombinedPage />}
							/>
							<Route
								path="data-master/master-data-dokumen/master-dok-karyawan"
								element={<MasterDataDokumenCombinedPage />}
							/>
							<Route
								path="data-master/master-data-dokumen/master-cuti-karyawan"
								element={<MasterDataDokumenCombinedPage />}
							/>
							<Route
								path="data-master/master-data-dokumen/master-hari-libur"
								element={<MasterDataDokumenCombinedPage />}
							/>
							<Route
								path="data-master/master-data-dokumen/jenis-limbah-b3"
								element={<MasterDataDokumenCombinedPage />}
							/>
							<Route
								path="data-master/master-data-dokumen/jenis-limbah-non-b3"
								element={<MasterDataDokumenCombinedPage />}
							/>
							<Route path="data-karyawan/bimbingan-pengarahan" element={<GuidanceRecordsPage />} />
							<Route
								path="data-karyawan/bimbingan-pengarahan/:id"
								element={<GuidanceRecordDetailPage />}
							/>
							<Route path="data-karyawan/data-surat-peringatan" element={<WarningLettersPage />} />
							<Route path="data-karyawan/detail-karyawan" element={<EmployeeDetailListPage />} />
							<Route path="data-karyawan/detail-karyawan/:id" element={<EmployeeDetailPage />} />
							<Route path="data-karyawan/job-requirement" element={<JobRequirementRecapPage />} />
							<Route
								path="data-master/master-data-karyawan/master-training"
								element={<MasterTrainingPage />}
							/>
							<Route path="data-karyawan/lisensi-sertifikasi" element={<LicenseCertificationsPage />} />
							<Route path="data-karyawan/pelatihan-karyawan" element={<TrainingRecordsPage />} />
							<Route path="notifikasi" element={<AdminNotificationsPage />} />
							<Route path="data-karyawan/cuti-karyawan" element={<LeaveCombinedPage />} />
							<Route path="data-karyawan/cuti-karyawan/flow" element={<LeaveCombinedPage />} />
							<Route path="limbah-b3/pencatatan" element={<LimbahB3CombinedPage />} />
							<Route path="limbah-b3/neraca" element={<LimbahB3CombinedPage />} />
							<Route path="limbah-non-b3/pencatatan" element={<LimbahNonB3CombinedPage />} />
							<Route path="limbah-non-b3/neraca" element={<LimbahNonB3CombinedPage />} />
							<Route path="dokumen/lembar-pengiriman" element={<LembarPengirimanPage />} />
							<Route
								path="data-unit/lisensi-sertifikasi-unit"
								element={<UnitLicenseCertificationsPage />}
							/>
							<Route
								path="data-karyawan/data-surat-peringatan/:id"
								element={<WarningLetterDetailPage />}
							/>
							<Route
								path="data-karyawan/bimbingan-pengarahan/formulir-catatan-bimbingan-karyawan"
								element={<Navigate to="/data-karyawan/bimbingan-pengarahan" replace />}
							/>
						</Route>
					</Route>
					<Route path="*" element={<Navigate to="/" replace />} />
				</Routes>
			</ScrollToTopOnRouteChange>
		</BrowserRouter>
	);
}

export default Router;
