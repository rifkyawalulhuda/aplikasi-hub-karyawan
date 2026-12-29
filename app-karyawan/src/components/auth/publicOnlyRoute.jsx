import { Navigate, Outlet } from 'react-router-dom';

import AuthLoadingScreen from '@/components/auth/authLoadingScreen';
import { useAuth } from '@/contexts/authContext';

function PublicOnlyRoute() {
	const { isAuthenticated, authStatus } = useAuth();

	if (authStatus === 'loading') {
		return <AuthLoadingScreen message="Memulihkan sesi admin..." />;
	}

	if (isAuthenticated) {
		return <Navigate to="/" replace />;
	}

	return <Outlet />;
}

export default PublicOnlyRoute;
