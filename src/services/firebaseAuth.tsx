import React, { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  auth,
  completeGoogleRedirectResult,
  linkGoogleToCurrentUser,
  linkPasswordToCurrentUser,
  registerWithEmailPassword,
  reloadCurrentUser,
  resendVerificationEmail,
  sendResetPasswordEmail,
  verifyResetActionCode,
  completePasswordResetAction,
  applyEmailVerificationCode,
  signInWithEmailPassword,
  signInWithGoogle,
  signOutGoogle,
} from '../firebase.ts';
import {
  isValidRegistrationEmail,
  mapFirebaseAuthErrorMessage,
} from '../domain/subscription.ts';
import {
  GENERIC_PASSWORD_RESET_NOTICE,
  validateStrongPassword,
} from '../domain/passwordPolicy.ts';

interface FirebaseAuthContextType {
  firebaseUser: User | null;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  authErrorCode: string | null;
  authNotice: string | null;
  signIn: (loginHint?: string) => Promise<User | null>;
  signInWithEmail: (email: string, password: string, rememberMe?: boolean) => Promise<User | null>;
  signUpWithEmail: (email: string, password: string, displayName?: string) => Promise<User | null>;
  sendPasswordReset: (email: string) => Promise<boolean>;
  verifyResetCode: (oobCode: string) => Promise<string | null>;
  confirmPasswordReset: (oobCode: string, newPassword: string) => Promise<boolean>;
  verifyEmailActionCode: (oobCode: string) => Promise<boolean>;
  resendVerification: () => Promise<boolean>;
  refreshEmailVerification: () => Promise<boolean>;
  linkGoogleAccount: () => Promise<boolean>;
  linkPasswordAccount: (newPassword: string) => Promise<boolean>;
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

  const signInWithEmail = async (
    email: string,
    password: string,
    rememberMe: boolean = true
  ): Promise<User | null> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthErrorCode(null);
    setAuthNotice(null);
    try {
      if (!isValidRegistrationEmail(email)) {
        setAuthError('Please enter a valid email address.');
        return null;
      }
      if (!password) {
        setAuthError('Please enter your password.');
        return null;
      }
      const cred = await signInWithEmailPassword(email, password, rememberMe);
      return cred.user;
    } catch (err) {
      setAuthErrorCode(typeof (err as any)?.code === 'string' ? (err as any).code : null);
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return null;
    } finally {
      setAuthBusy(false);
    }
  };

  const signUpWithEmail = async (
    email: string,
    password: string,
    displayName?: string
  ): Promise<User | null> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthErrorCode(null);
    setAuthNotice(null);
    try {
      if (!isValidRegistrationEmail(email)) {
        setAuthError('Please enter a valid email address (Gmail or any other provider).');
        return null;
      }
      const passwordIssue = validateStrongPassword(password);
      if (passwordIssue) {
        setAuthError(passwordIssue);
        return null;
      }
      const cred = await registerWithEmailPassword(email, password, displayName);
      setAuthNotice(
        `Account created! We sent a verification link to ${cred.user.email || email.trim()}. Open the link in your inbox (or spam folder), then click "I've Verified My Email".`
      );
      return cred.user;
    } catch (err) {
      setAuthErrorCode(typeof (err as any)?.code === 'string' ? (err as any).code : null);
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return null;
    } finally {
      setAuthBusy(false);
    }
  };

  const sendPasswordReset = async (email: string): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      if (!isValidRegistrationEmail(email)) {
        setAuthError('Enter a valid email address to receive a password reset link.');
        return false;
      }
      try {
        await sendResetPasswordEmail(email);
      } catch (innerErr: any) {
        const code = String(innerErr?.code || '');
        // Do not reveal whether an email address is registered
        if (code !== 'auth/user-not-found') {
          throw innerErr;
        }
      }
      setAuthNotice(GENERIC_PASSWORD_RESET_NOTICE);
      return true;
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const verifyResetCode = async (oobCode: string): Promise<string | null> => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      return await verifyResetActionCode(oobCode);
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return null;
    } finally {
      setAuthBusy(false);
    }
  };

  const confirmPasswordReset = async (oobCode: string, newPassword: string): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const passwordIssue = validateStrongPassword(newPassword);
      if (passwordIssue) {
        setAuthError(passwordIssue);
        return false;
      }
      await completePasswordResetAction(oobCode, newPassword);
      setAuthNotice('Your password has been updated. Sign in with your new password.');
      return true;
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const verifyEmailActionCode = async (oobCode: string): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      await applyEmailVerificationCode(oobCode);
      const refreshed = await reloadCurrentUser();
      if (refreshed) {
        setFirebaseUser(refreshed);
      }
      setAuthNotice('Email verified successfully! Continuing to your workspace.');
      return true;
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const resendVerification = async (): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      await resendVerificationEmail();
      setAuthNotice('Verification email sent again. Open the link in your inbox or spam folder, then re-check.');
      return true;
    } catch (err) {
      setAuthError(mapFirebaseAuthErrorMessage(err));
      return false;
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
        setAuthNotice('Email is not verified yet. Please click the verification link sent to your inbox.');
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

  const linkPasswordAccount = async (newPassword: string): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const passwordIssue = validateStrongPassword(newPassword);
      if (passwordIssue) {
        setAuthError(passwordIssue);
        return false;
      }
      const cred = await linkPasswordToCurrentUser(newPassword);
      setFirebaseUser(cred.user);
      setAuthNotice('Password sign-in has been linked to your existing account. Your UID and records remain unchanged.');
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
        signInWithEmail,
        signUpWithEmail,
        sendPasswordReset,
        verifyResetCode,
        confirmPasswordReset,
        verifyEmailActionCode,
        resendVerification,
        refreshEmailVerification,
        linkGoogleAccount,
        linkPasswordAccount,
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
