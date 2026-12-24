import React, { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  auth,
  completeGoogleRedirectResult,
  linkGoogleToCurrentUser,
  reloadCurrentUser,
  signInWithGoogle,
  signOutGoogle,
} from '../firebase.ts';
import { mapFirebaseAuthErrorMessage } from '../domain/subscription.ts';

interface FirebaseAuthContextType {
  firebaseUser: User | null;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  authErrorCode: string | null;
  authNotice: string | null;
  signIn: (loginHint?: string) => Promise<User | null>;
  refreshEmailVerification: () => Promise<boolean>;
  linkGoogleAccount: () => Promise<boolean>;
  signOut: () => Promise<void>;
  clearAuthError: () => void;
  clearAuthNotice: () => void;
}

const FirebaseAuthContext = createContext<FirebaseAuthContextType | null>(null);

export const FirebaseAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authErrorCode, setAuthErrorCode] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  useEffect(() => {
    void completeGoogleRedirectResult().catch((err) => {
      if (err) {
        setAuthErrorCode(typeof err?.code === 'string' ? err.code : null);
        setAuthError(mapFirebaseAuthErrorMessage(err));
      }
    });

    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const signIn = async (loginHint?: string): Promise<User | null> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthErrorCode(null);
    setAuthNotice(null);
    try {
      const cred = await signInWithGoogle(loginHint);
      return cred?.user || null;
    } catch (err) {
      setAuthErrorCode(typeof (err as any)?.code === 'string' ? (err as any).code : null);
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return null;
    } finally {
      setAuthBusy(false);
    }
  };

  const refreshEmailVerification = async (): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const refreshed = await reloadCurrentUser();
      if (refreshed) {
        setFirebaseUser(refreshed);
        if (refreshed.emailVerified) {
          return true;
        }
        setAuthNotice('Your Google account email is not verified yet. Please verify it with Google and try again.');
      }
      return false;
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const linkGoogleAccount = async (): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const cred = await linkGoogleToCurrentUser();
      setFirebaseUser(cred.user);
      setAuthNotice('Google account linked successfully to your existing account.');
      return true;
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = async () => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      await signOutGoogle();
      setFirebaseUser(null);
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <FirebaseAuthContext.Provider
      value={{
        firebaseUser,
        authReady,
        authBusy,
        authError,
        authErrorCode,
        authNotice,
        signIn,
        refreshEmailVerification,
        linkGoogleAccount,
        signOut,
        clearAuthError: () => {
          setAuthError(null);
          setAuthErrorCode(null);
        },
        clearAuthNotice: () => setAuthNotice(null),
      }}
    >
      {children}
    </FirebaseAuthContext.Provider>
  );
};

export function useFirebaseAuth() {
  const ctx = useContext(FirebaseAuthContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used within FirebaseAuthProvider');
  }
  return ctx;
}
