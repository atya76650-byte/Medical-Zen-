import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  evaluatePasswordStrength,
  parseAuthActionParams,
  validateStrongPassword,
  GENERIC_PASSWORD_RESET_NOTICE,
  OTP_POLICY_CONSTANTS,
} from './passwordPolicy.ts';
import {
  buildNativeVerificationLinkEmailTemplate,
  buildVerificationCodeEmailTemplate,
} from './emailTemplates.ts';

test('evaluatePasswordStrength scores empty, weak, fair, strong, and very strong passwords', () => {
  const empty = evaluatePasswordStrength('');
  assert.equal(empty.score, 0);
  assert.equal(empty.isAcceptable, false);
  assert.equal(empty.label, 'Enter password');

  const short = evaluatePasswordStrength('Ab1!');
  assert.equal(short.score, 1);
  assert.equal(short.isAcceptable, false);

  const lettersOnly = evaluatePasswordStrength('onlylowercaseletters');
  assert.equal(lettersOnly.score, 1);
  assert.equal(lettersOnly.isAcceptable, false);

  const fair = evaluatePasswordStrength('pharmacy123');
  assert.equal(fair.score, 2);
  assert.equal(fair.isAcceptable, true);

  const strong = evaluatePasswordStrength('Pharma123');
  assert.equal(strong.score, 3);
  assert.equal(strong.isAcceptable, true);

  const veryStrong = evaluatePasswordStrength('Pharma!2026#Safe');
  assert.equal(veryStrong.score, 4);
  assert.equal(veryStrong.percent, 100);
  assert.equal(veryStrong.isAcceptable, true);
  assert.equal(
    veryStrong.requirements.every((req) => req.met),
    true
  );
});

test('validateStrongPassword enforces length and letter+number policy', () => {
  assert.match(validateStrongPassword('a1') ?? '', new RegExp(`${MIN_PASSWORD_LENGTH}`));
  assert.match(
    validateStrongPassword('a1'.repeat(Math.ceil((MAX_PASSWORD_LENGTH + 2) / 2))) ?? '',
    new RegExp(`${MAX_PASSWORD_LENGTH}`)
  );
  assert.match(validateStrongPassword('onlyletters') ?? '', /letters and numbers/i);
  assert.match(validateStrongPassword('1234567890') ?? '', /letters and numbers/i);
  assert.equal(validateStrongPassword('Pharma2026'), null);
});

test('parseAuthActionParams validates mode and bounds oobCode length', () => {
  assert.deepEqual(parseAuthActionParams('?mode=resetPassword&oobCode=abc_123'), {
    mode: 'resetPassword',
    oobCode: 'abc_123',
  });
  assert.deepEqual(parseAuthActionParams('?mode=verifyEmail&oobCode=xyz999'), {
    mode: 'verifyEmail',
    oobCode: 'xyz999',
  });
  assert.deepEqual(parseAuthActionParams('?mode=evil&oobCode=abc'), {
    mode: null,
    oobCode: 'abc',
  });
  assert.deepEqual(parseAuthActionParams(`?mode=resetPassword&oobCode=${'x'.repeat(2049)}`), {
    mode: 'resetPassword',
    oobCode: null,
  });
});

test('security constants prevent user enumeration and match OTP specification', () => {
  assert.match(GENERIC_PASSWORD_RESET_NOTICE, /if an account exists/i);
  assert.equal(OTP_POLICY_CONSTANTS.codeDigits, 6);
  assert.equal(OTP_POLICY_CONSTANTS.expiryMinutes, 5);
  assert.equal(OTP_POLICY_CONSTANTS.maxAttempts, 5);
  assert.equal(OTP_POLICY_CONSTANTS.resendCooldownSeconds, 60);
});

test('buildVerificationCodeEmailTemplate escapes HTML, includes required notices, and rejects invalid codes', () => {
  const rendered = buildVerificationCodeEmailTemplate({
    recipientName: '<script>alert(1)</script>',
    code: '482910',
    expiryMinutes: 5,
    appName: 'PharmaMedic',
  });

  assert.equal(rendered.subject, '482910 is your PharmaMedic verification code');
  assert.equal(rendered.html.includes('482910'), true);
  assert.equal(rendered.html.includes('Expires in 5 minutes'), true);
  assert.match(rendered.html, /never share this code/i);
  assert.match(rendered.html, /did not request this registration/i);
  assert.equal(rendered.html.includes('<script>'), false);
  assert.equal(rendered.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);

  assert.throws(() =>
    buildVerificationCodeEmailTemplate({
      code: '123',
    })
  );
});

test('buildNativeVerificationLinkEmailTemplate validates URL scheme and escapes markup', () => {
  const rendered = buildNativeVerificationLinkEmailTemplate({
    recipientName: '<b>Owner</b>',
    verificationUrl: 'https://pharma.example.com/verify?oobCode=abc&mode=verifyEmail',
    appName: 'PharmaMedic',
  });
  assert.equal(rendered.subject, 'Verify your email for PharmaMedic');
  assert.equal(rendered.html.includes('<b>Owner</b>'), false);
  assert.equal(rendered.html.includes('&lt;b&gt;Owner&lt;/b&gt;'), true);
  assert.equal(
    rendered.html.includes('https://pharma.example.com/verify?oobCode=abc&amp;mode=verifyEmail'),
    true
  );

  assert.throws(() =>
    buildNativeVerificationLinkEmailTemplate({
      verificationUrl: 'javascript:alert(1)',
    })
  );
});
