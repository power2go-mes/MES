import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '../types';
import {
  setAccessToken,
  supabase,
  resolveLoginEmail,
} from '../lib/supabaseBrowser';
import { setClientPermissionUser } from '../lib/clientPermissionGuard';

export type AuthState = 'AUTH_LOADING' | 'AUTHENTICATED' | 'UNAUTHENTICATED';

export interface AuthContextValue {
  state: AuthState;
  currentUser: User | null;
  user: User | null;
  profile: User | null;
  isAuthenticated: boolean;
  authLoading: boolean;
  isLoading: boolean;
  pendingToken: string | null;
  error: string | null;
  profileError: string | null;
  login: (identifier: string, password: string) => Promise<{ success: boolean; error?: string; pendingToken?: string }>;
  retryProfile: () => Promise<boolean>;
  verifyOtp: (token: string, otp: string) => Promise<{ success: boolean; error?: string }>;
  resendOtp: (token: string) => Promise<{ resendInSec?: number; error?: string; message?: string }>;
  logout: () => Promise<{ error?: string | null }>;
  hasPermission: (perm: string) => boolean;
  subscribeAuthState: () => () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function mapProfile(authUser: { id: string; email?: string | null }, profile: any): User {
  const email = profile.email || authUser.email || '';
  const roleId = profile.role_id;
  return {
    id: authUser.id,
    name: profile.full_name || email.split('@')[0] || 'Operator',
    username: profile.username || email.split('@')[0] || 'operator',
    email,
    roleId,
    role: roleId.replace(/^role-/, ''),
    permissions: Array.isArray(profile.role?.permissions) ? profile.role.permissions : [],
    badgeId: profile.badge_id || '',
    status: profile.status,
  };
}

async function loadProfile(userId: string, authUser: { id: string; email?: string | null }): Promise<User> {
  if (!supabase) throw new Error('MES authentication is unavailable. Please sign in again.');
  const { data, error } = await supabase
    .from('profiles')
    .select('*, role:roles(id, name, description, status, role_permissions(permission_id))')
    .eq('id', userId)
    .maybeSingle();
  if (error) {
    console.error('MES profile lookup failed.', error);
    throw new Error('MES could not load your profile. Check your connection and retry.');
  }
  if (!data) {
    throw new Error('Your account does not have a MES profile. Contact your MES administrator.');
  }
  if (typeof data.role_id !== 'string' || !data.role_id.trim()) {
    throw new Error('Your MES profile has no assigned role. Contact your MES administrator.');
  }
  if (data.status !== 'ACTIVE' && data.status !== 'INACTIVE') {
    throw new Error('Your MES profile has an invalid account status. Contact your MES administrator.');
  }
  const profile = {
    ...data,
    role: { ...data.role, permissions: (data.role?.role_permissions || []).map((grant: any) => grant.permission_id) },
  };
  return mapProfile(authUser, profile);
}

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [subStore, setSubStore] = useState<{ unsubscribe: () => void } | null>(null);
  const lastAppliedSession = useRef<string | null>(null);
  const pendingSessionApplication = useRef<{ key: string; promise: Promise<void> } | null>(null);

  const isAuthenticated = !!currentUser;
  const state: AuthState = authLoading ? 'AUTH_LOADING' : isAuthenticated ? 'AUTHENTICATED' : 'UNAUTHENTICATED';

  useEffect(() => {
    setClientPermissionUser(currentUser);
    return () => setClientPermissionUser(null);
  }, [currentUser]);

  const applySession = useCallback(async (session: { access_token: string; user: { id: string; email?: string | null } } | null) => {
    if (!session) {
      lastAppliedSession.current = null;
      pendingSessionApplication.current = null;
      setAccessToken(null);
      setCurrentUser(null);
      setProfileError(null);
      return;
    }
    const sessionKey = `${session.user.id}:${session.access_token}`;
    if (lastAppliedSession.current === sessionKey) return;
    if (pendingSessionApplication.current?.key === sessionKey) {
      await pendingSessionApplication.current.promise;
      return;
    }
    setAccessToken(session.access_token);
    const application = (async () => {
      try {
        const mapped = await loadProfile(session.user.id, session.user);
        if (pendingSessionApplication.current?.key !== sessionKey) return;
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem('p2g_activeView', JSON.stringify('ceo-monitoring'));
          } catch {
            // Ignore storage errors
          }
        }
        setCurrentUser(mapped);
        setProfileError(null);
        lastAppliedSession.current = sessionKey;
      } catch (sessionError) {
        if (pendingSessionApplication.current?.key === sessionKey) {
          setAccessToken(null);
          setCurrentUser(null);
          setProfileError(sessionError instanceof Error
            ? sessionError.message
            : 'MES could not load your profile. Check your connection and retry.');
        }
        throw sessionError;
      }
    })();
    pendingSessionApplication.current = { key: sessionKey, promise: application };
    try {
      await application;
    } finally {
      if (pendingSessionApplication.current?.key === sessionKey) {
        pendingSessionApplication.current = null;
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    const boot = async () => {
      try {
        if (supabase) {
          const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (cancelled) return;
          await applySession(sessionData.session);
          return;
        }
        await applySession(null);
      } catch (bootError) {
        if (!cancelled) {
          setCurrentUser(null);
          setAccessToken(null);
          console.error('MES could not restore the authenticated session.', bootError);
          setError('MES could not verify your session. Please sign in again.');
        }
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    };

    void boot();

    // Set up persistent auth state listener
    if (supabase) {
      const sub = supabase.auth.onAuthStateChange((event, session) => {
        if (cancelled) return;
        void applySession(session).catch(sessionError => {
          console.error('MES session could not be initialized.', sessionError);
        });
      });

      // Store unsubscribe for cleanup - use a ref pattern via setSubStore
      setSubStore({
        unsubscribe: () => {
          sub.data?.subscription?.unsubscribe?.();
        },
      });
      unsubscribe = () => sub.data?.subscription?.unsubscribe?.();
    }

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [applySession]);

  const login = async (identifier: string, password: string) => {
    setIsLoading(true);
    setError(null);
    setProfileError(null);
    try {
      if (!supabase) {
        const message = 'Authentication is unavailable because Supabase is not configured.';
        setError(message);
        return { success: false, error: message };
      }
      const trimmed = identifier.trim();
      const email = trimmed.includes('@') ? trimmed : await resolveLoginEmail(trimmed);
      const { data, error: authError } = await supabase.auth.signInWithPassword({ email, password });
      if (authError) {
        setError(authError.message);
        return { success: false, error: authError.message };
      }
      if (!data.session) {
        setError('No session returned');
        return { success: false, error: 'No session returned' };
      }
      await applySession(data.session);
      return { success: true };
    } catch (err: any) {
      const message = err?.message || 'Login failed';
      setError(message);
      return { success: false, error: message };
    } finally {
      setIsLoading(false);
    }
  };

  const retryProfile = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      if (!supabase) {
        throw new Error('MES authentication is unavailable. Please sign in again.');
      }
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        console.error('MES session lookup failed while retrying profile load.', sessionError);
        throw new Error('MES could not verify your session. Please sign in again.');
      }
      if (!data.session) {
        setAccessToken(null);
        setCurrentUser(null);
        throw new Error('Your sign-in has expired. Please sign in again.');
      }
      lastAppliedSession.current = null;
      await applySession(data.session);
      return true;
    } catch (retryError) {
      setProfileError(retryError instanceof Error
        ? retryError.message
        : 'MES could not load your profile. Check your connection and retry.');
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [applySession]);

  const verifyOtp = async (token: string, otp: string) => {
    setIsLoading(true);
    setError(null);
    try {
      if (supabase && (pendingEmail || token.includes('@'))) {
        const email = pendingEmail || token;
        const { data, error: otpError } = await supabase.auth.verifyOtp({
          email,
          token: otp,
          type: 'email',
        });
        if (otpError) {
          setError(otpError.message);
          return { success: false, error: otpError.message };
        }
        if (data.session) {
          await applySession(data.session);
          setPendingToken(null);
          setPendingEmail(null);
          return { success: true };
        }
      }

      return { success: false, error: 'OTP verification suppressed - use Supabase verification only' };
    } catch (err: any) {
      const message = err?.message || 'Verification failed';
      setError(message);
      return { success: false, error: message };
    } finally {
      setIsLoading(false);
    }
  };

  const resendOtp = async (token: string) => {
    try {
      if (supabase && (pendingEmail || token.includes('@'))) {
        const email = pendingEmail || token;
        const { error: resendError } = await supabase.auth.resend({ type: 'signup', email });
        if (resendError) return { error: resendError.message };
        return { message: 'Code sent', resendInSec: 60 };
      }
      return { error: 'Resend only supported with Supabase session and email' };
    } catch (err: any) {
      return { error: err?.message || 'Failed to resend code' };
    }
  };

  const logout = async () => {
    try {
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem('p2g_activeView', JSON.stringify('ceo-monitoring'));
        } catch {
          // Ignore storage errors
        }
      }
      if (supabase) await supabase.auth.signOut();
      setAccessToken(null);
      setCurrentUser(null);
      setPendingToken(null);
      setPendingEmail(null);
      setProfileError(null);
      setError(null);
      return { error: null };
    } catch (err: any) {
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem('p2g_activeView', JSON.stringify('ceo-monitoring'));
        } catch {
          // Ignore storage errors
        }
      }
      setCurrentUser(null);
      setAccessToken(null);
      return { error: err?.message || 'Logout failed' };
    }
  };

  const hasPermission = useCallback(
    (perm: string) => {
      if (!currentUser) return false;
      if (currentUser.role === 'admin' || currentUser.roleId === 'role-admin') return true;
      return currentUser.permissions?.includes(perm) || currentUser.permissions?.includes('ALL') || false;
    },
    [currentUser]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      currentUser,
      user: currentUser,
      profile: currentUser,
      isAuthenticated,
      authLoading,
      isLoading,
      pendingToken,
      error,
      profileError,
      login,
      retryProfile,
      verifyOtp,
      resendOtp,
      logout,
      hasPermission,
      subscribeAuthState: () => {
        if (subStore?.unsubscribe) {
          return subStore.unsubscribe;
        }
        return () => {};
      },
    }),
    [state, currentUser, isAuthenticated, authLoading, isLoading, pendingToken, error, profileError, login, retryProfile, verifyOtp, resendOtp, logout, hasPermission, subStore]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
