import { Navigate, Outlet, useLocation } from 'react-router-dom';

import AuthLoadingScreen from '@/components/auth/authLoadingScreen';
import { useEmployeeAuth } from '@/contexts/employeeAuthContext';

function EmployeeProtectedRoute() {
	const location = useLocation();
	const { isAuthenticated, authStatus } = useEmployeeAuth();

	if (authStatus === 'loading') {
		return <AuthLoadingScreen message="Memulihkan sesi karyawan..." />;
	}

	if (!isAuthenticated) {
		return <Navigate to="/karyawan/login" replace state={{ from: location }} />;
	}

	return <Outlet />;
}

export default EmployeeProtectedRoute;
