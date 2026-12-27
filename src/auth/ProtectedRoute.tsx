import { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from './AuthContext';
import Security from '../pages/Security';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="centered">Loading…</div>;
  if (!user) return <Navigate to="/login" replace />;
  // Required by the administrator: nothing else opens until it is set up (the server refuses too).
  const s = user.security;
  if (s?.required && !(s.twoStep && s.passwordOk)) return <Security forced />;
  return <>{children}</>;
}
