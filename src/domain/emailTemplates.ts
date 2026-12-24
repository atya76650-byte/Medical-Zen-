export interface VerificationEmailTemplateInput {
  recipientName?: string | null;
  code: string;
  expiryMinutes?: number;
  appName?: string;
}

export interface RenderedEmailTemplate {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSafeHttpsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return escapeHtml(parsed.toString());
    }
  } catch {
    // Reject malformed URLs
  }
  return '';
}

/**
 * Branded PharmaMedic / Medical Zen transactional OTP email template.
 * Ready for future server-side Worker/Blaze OTP dispatch. Never embeds passwords or secrets.
 */
export function buildVerificationCodeEmailTemplate(
  input: VerificationEmailTemplateInput
): RenderedEmailTemplate {
  const appName = (input.appName || 'PharmaMedic').trim();
  const safeAppName = escapeHtml(appName);
  const greetingName = (input.recipientName || '').trim() || 'there';
  const safeGreetingName = escapeHtml(greetingName);
  const cleanCode = input.code.replace(/\D/g, '').slice(0, 6);
  if (cleanCode.length !== 6) {
    throw new Error('Verification code must be exactly 6 digits.');
  }
  const expiryMinutes = Math.max(1, Math.min(30, Math.round(input.expiryMinutes ?? 5)));

  const subject = `${cleanCode} is your ${appName} verification code`;
  const text = [
    `Hello ${greetingName},`,
    '',
    `Use the verification code below to continue creating your ${appName} account:`,
    '',
    `Verification Code: ${cleanCode}`,
    '',
    `This code expires in ${expiryMinutes} minutes and can only be used once.`,
    'Do not share this code with anyone. Our team will never ask you for this code.',
    '',
    'If you did not request this registration, you can safely ignore this email.',
    '',
    `— ${appName} Security Team`,
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:24px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="background:#0f766e;padding:20px 24px;color:#ffffff;">
          <div style="font-size:18px;font-weight:700;letter-spacing:-0.01em;">${safeAppName}</div>
          <div style="font-size:12px;opacity:0.9;margin-top:2px;">Account Verification</div>
        </td>
      </tr>
      <tr>
        <td style="padding:28px 24px;">
          <p style="margin:0 0 12px;font-size:15px;">Hello ${safeGreetingName},</p>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#334155;">
            Enter this one-time verification code to verify your email address and continue setting up your ${safeAppName} account:
          </p>
          <div style="text-align:center;background:#f0fdfa;border:1px solid #99f6e4;border-radius:12px;padding:18px 16px;margin:0 0 20px;">
            <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:8px;color:#115e59;">${cleanCode}</span>
          </div>
          <p style="margin:0 0 10px;font-size:13px;line-height:1.5;color:#334155;">
            <strong>Expires in ${expiryMinutes} minutes.</strong> This code can only be used once.
          </p>
          <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:10px 12px;">
            <strong>Security notice:</strong> Never share this code with anyone. ${safeAppName} will never call or message you asking for your verification code.
          </p>
          <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">
            If you did not request this registration, you can safely ignore this email—no account will be created.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          ${safeAppName} Security Team &bull; Automated verification message
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}

/**
 * Branded Firebase native verification link email template (compatible with Firebase Console).
 */
export function buildNativeVerificationLinkEmailTemplate(input: {
  recipientName?: string | null;
  verificationUrl: string;
  appName?: string;
}): RenderedEmailTemplate {
  const appName = (input.appName || 'PharmaMedic').trim();
  const safeAppName = escapeHtml(appName);
  const greetingName = (input.recipientName || '').trim() || 'there';
  const safeGreetingName = escapeHtml(greetingName);
  const safeUrl = sanitizeSafeHttpsUrl(input.verificationUrl);
  if (!safeUrl) {
    throw new Error('Verification URL must use http or https.');
  }

  const subject = `Verify your email for ${appName}`;
  const text = [
    `Hello ${greetingName},`,
    '',
    `Please verify your email address to activate your ${appName} account:`,
    input.verificationUrl.trim(),
    '',
    'Do not share this link with anyone. If you did not request this registration, you can safely ignore this email.',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:24px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="background:#0f766e;padding:20px 24px;color:#ffffff;">
          <div style="font-size:18px;font-weight:700;">${safeAppName}</div>
          <div style="font-size:12px;opacity:0.9;margin-top:2px;">Verify Your Email Address</div>
        </td>
      </tr>
      <tr>
        <td style="padding:28px 24px;">
          <p style="margin:0 0 12px;font-size:15px;">Hello ${safeGreetingName},</p>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#334155;">
            Confirm your email address below to finish activating your ${safeAppName} account.
          </p>
          <div style="text-align:center;margin:0 0 22px;">
            <a href="${safeUrl}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:10px;">
              Verify Email Address
            </a>
          </div>
          <p style="margin:0 0 12px;font-size:12px;line-height:1.5;color:#64748b;">
            If you did not create a ${safeAppName} account, you can safely ignore this email.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}
