import { Navigate, Outlet } from 'react-router-dom';

import AuthLoadingScreen from '@/components/auth/authLoadingScreen';
import { useEmployeeAuth } from '@/contexts/employeeAuthContext';

function EmployeePublicOnlyRoute() {
	const { isAuthenticated, authStatus } = useEmployeeAuth();

	if (authStatus === 'loading') {
		return <AuthLoadingScreen message="Memulihkan sesi karyawan..." />;
	}

	if (isAuthenticated) {
		return <Navigate to="/karyawan" replace />;
	}

	return <Outlet />;
}

export default EmployeePublicOnlyRoute;
