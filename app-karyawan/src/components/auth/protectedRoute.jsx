import { Navigate, Outlet, useLocation } from 'react-router-dom';

import AuthLoadingScreen from '@/components/auth/authLoadingScreen';
import { useAuth } from '@/contexts/authContext';

function ProtectedRoute() {
	const location = useLocation();
	const { isAuthenticated, authStatus } = useAuth();

	if (authStatus === 'loading') {
		return <AuthLoadingScreen />;
	}

	if (!isAuthenticated) {
		return <Navigate to="/login" replace state={{ from: location }} />;
	}

	return <Outlet />;
}

export default ProtectedRoute;
