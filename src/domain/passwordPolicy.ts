export interface PasswordStrengthRequirement {
  id: 'length' | 'lower' | 'upper' | 'number' | 'symbol';
  label: string;
  met: boolean;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Enter password' | 'Weak' | 'Fair' | 'Strong' | 'Very strong';
  percent: number;
  isAcceptable: boolean;
  requirements: PasswordStrengthRequirement[];
}

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const requirements: PasswordStrengthRequirement[] = [
    {
      id: 'length',
      label: `At least ${MIN_PASSWORD_LENGTH} characters`,
      met: password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH,
    },
    {
      id: 'lower',
      label: 'Lowercase letter (a–z)',
      met: /[a-z]/.test(password),
    },
    {
      id: 'upper',
      label: 'Uppercase letter (A–Z)',
      met: /[A-Z]/.test(password),
    },
    {
      id: 'number',
      label: 'Number (0–9)',
      met: /\d/.test(password),
    },
    {
      id: 'symbol',
      label: 'Special character (!@#$…)',
      met: /[^A-Za-z0-9]/.test(password),
    },
  ];

  if (!password) {
    return {
      score: 0,
      label: 'Enter password',
      percent: 0,
      isAcceptable: false,
      requirements,
    };
  }

  const lengthOk = password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH;
  const varietyCount =
    Number(/[a-z]/.test(password)) +
    Number(/[A-Z]/.test(password)) +
    Number(/\d/.test(password)) +
    Number(/[^A-Za-z0-9]/.test(password));

  let score: 0 | 1 | 2 | 3 | 4 = 1;
  if (!lengthOk) {
    score = 1;
  } else if (varietyCount <= 1) {
    score = 1;
  } else if (varietyCount === 2) {
    score = 2;
  } else if (varietyCount === 3) {
    score = 3;
  } else {
    score = password.length >= 12 ? 4 : 3;
  }

  const labels: Record<0 | 1 | 2 | 3 | 4, PasswordStrengthResult['label']> = {
    0: 'Enter password',
    1: 'Weak',
    2: 'Fair',
    3: 'Strong',
    4: 'Very strong',
  };

  return {
    score,
    label: labels[score],
    percent: score * 25,
    isAcceptable: lengthOk && varietyCount >= 2,
    requirements,
  };
}

export function validateStrongPassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`;
  }
  const hasLetter = /[A-Za-z]/.test(password);
  const hasNumber = /\d/.test(password);
  if (!hasLetter || !hasNumber) {
    return 'Password must include both letters and numbers.';
  }
  return null;
}

export const GENERIC_PASSWORD_RESET_NOTICE =
  'If an account exists for that email address, we have sent a password reset link. Check your inbox and spam folder.';

export const OTP_POLICY_CONSTANTS = {
  codeDigits: 6,
  expiryMinutes: 5,
  maxAttempts: 5,
  resendCooldownSeconds: 60,
} as const;

export function parseAuthActionParams(search: string): {
  mode: 'resetPassword' | 'verifyEmail' | 'recoverEmail' | null;
  oobCode: string | null;
} {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const rawMode = params.get('mode');
  const rawCode = params.get('oobCode')?.trim() || '';
  const mode =
    rawMode === 'resetPassword' || rawMode === 'verifyEmail' || rawMode === 'recoverEmail'
      ? rawMode
      : null;
  return {
    mode,
    oobCode: rawCode && rawCode.length <= 2048 ? rawCode : null,
  };
}
