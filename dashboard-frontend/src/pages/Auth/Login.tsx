import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import LoginForm from '../../components/auth/LoginForm';
import { useAuth } from '../../contexts/AuthContext';

const Login: React.FC = () => {
  const location = useLocation();
  const { user, loading } = useAuth();

  // Show nothing while loading
  if (loading) {
    return null;
  }

  // If user is already authenticated, redirect to the page that asked for the login
  if (user) {
    return <Navigate to={location.state?.from ?? '/device-farm/#/'} replace />;
  }

  return <LoginForm />;
};

export default Login;
