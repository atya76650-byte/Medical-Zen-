export interface BackendCallContext {
  projectId?: string;
  region?: string;
  databaseId?: string;
}

export interface BackendCallDiagnostics {
  functionName: string;
  code: string;
  rawCode: string;
  projectId?: string;
  region?: string;
  databaseId?: string;
  endpointHint?: string;
}

export class BackendCallError extends Error {
  public readonly code: string;
  public readonly details?: unknown;
  public readonly diagnostics?: BackendCallDiagnostics;

  constructor(
    code: string,
    message: string,
    details?: unknown,
    diagnostics?: BackendCallDiagnostics
  ) {
    super(message);
    this.name = 'BackendCallError';
    this.code = code;
    this.details = details;
    this.diagnostics = diagnostics;
  }
}

function buildEndpointHint(functionName: string, ctx?: BackendCallContext): string | undefined {
  if (!ctx?.projectId || !ctx?.region) return undefined;
  return `https://${ctx.region}-${ctx.projectId}.cloudfunctions.net/${functionName}`;
}

function sanitizeSafeText(text: string): string {
  // Never leak bearer tokens, API keys, or query credentials into error messages
  return text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]')
    .trim();
}

export function mapFirebaseCallableError(
  err: unknown,
  functionName: string,
  context?: BackendCallContext
): BackendCallError {
  if (err instanceof BackendCallError) {
    return err;
  }

  const rawCode = typeof (err as any)?.code === 'string' ? (err as any).code : 'unknown';
  const normalizedCode = rawCode.replace(/^functions\//, '');
  const rawMessage = sanitizeSafeText(
    err instanceof Error && err.message ? err.message : `Request to ${functionName} failed.`
  );
  const details = (err as any)?.details;
  const endpointHint = buildEndpointHint(functionName, context);

  const diagnostics: BackendCallDiagnostics = {
    functionName,
    code: normalizedCode,
    rawCode,
    ...(context?.projectId ? { projectId: context.projectId } : {}),
    ...(context?.region ? { region: context.region } : {}),
    ...(context?.databaseId ? { databaseId: context.databaseId } : {}),
    ...(endpointHint ? { endpointHint } : {}),
  };

  if (normalizedCode === 'unauthenticated') {
    return new BackendCallError(
      'unauthenticated',
      rawMessage || 'Please sign in with a verified email account to continue.',
      details,
      diagnostics
    );
  }

  if (normalizedCode === 'permission-denied') {
    return new BackendCallError(
      'permission-denied',
      rawMessage || 'You do not have permission to perform this action.',
      details,
      diagnostics
    );
  }

  if (normalizedCode === 'invalid-argument') {
    return new BackendCallError(
      'invalid-argument',
      rawMessage || 'Please check the submitted fields and try again.',
      details,
      diagnostics
    );
  }

  if (normalizedCode === 'already-exists') {
    return new BackendCallError(
      'already-exists',
      rawMessage || 'This record already exists.',
      details,
      diagnostics
    );
  }

  if (normalizedCode === 'resource-exhausted') {
    return new BackendCallError(
      'resource-exhausted',
      rawMessage || 'Too many requests. Please wait a moment and retry.',
      details,
      diagnostics
    );
  }

  if (normalizedCode === 'unavailable' || normalizedCode === 'deadline-exceeded') {
    const label =
      normalizedCode === 'deadline-exceeded'
        ? 'The cloud request timed out.'
        : 'Firebase cloud service is temporarily unavailable.';
    return new BackendCallError(
      normalizedCode,
      `${label} Check your connection and retry (${functionName}, ${normalizedCode}).`,
      details,
      diagnostics
    );
  }

  if (normalizedCode === 'failed-precondition') {
    if (rawMessage.includes('subscription_pending_approval')) {
      return new BackendCallError(
        'subscription_pending_approval',
        'Your pharmacy membership is pending administrator approval. View Billing & Plan for status.',
        details,
        diagnostics
      );
    }
    if (rawMessage.includes('subscription_suspended')) {
      return new BackendCallError(
        'subscription_suspended',
        'Your pharmacy subscription is currently suspended. Contact platform support or review Billing & Plan.',
        details,
        diagnostics
      );
    }
    if (rawMessage.includes('subscription_record_invalid')) {
      return new BackendCallError(
        'subscription_record_invalid',
        'Pharmacy subscription status or expiry date is invalid. Review Billing & Plan or contact Super Admin.',
        details,
        diagnostics
      );
    }
    if (rawMessage.includes('subscription_inactive')) {
      return new BackendCallError(
        'subscription_inactive',
        'Pharmacy subscription is inactive or expired. Renew your plan to modify records.',
        details,
        diagnostics
      );
    }
    return new BackendCallError('failed-precondition', rawMessage, details, diagnostics);
  }

  if (normalizedCode === 'not-found') {
    const msg =
      rawMessage.toLowerCase() === 'not-found' || rawMessage.toLowerCase() === 'not found'
        ? `Cloud Function "${functionName}" was not found${context?.region ? ` in region ${context.region}` : ''}. Confirm functions are deployed to the active Firebase project.`
        : rawMessage;
    return new BackendCallError('not-found', msg, details, diagnostics);
  }

  if (
    normalizedCode === 'internal' ||
    rawMessage.toLowerCase() === 'internal' ||
    rawMessage.toLowerCase().startsWith('internal [')
  ) {
    const target =
      context?.projectId && context?.region
        ? `${functionName} (${context.region}, project ${context.projectId})`
        : functionName;
    return new BackendCallError(
      'internal',
      `Cloud Function call failed for ${target}. This usually means the function is not deployed, CORS/network blocked the endpoint, the region/project config does not match, or the backend threw an unhandled error.`,
      details,
      { ...diagnostics, code: 'internal' }
    );
  }

  return new BackendCallError(normalizedCode, rawMessage, details, diagnostics);
}
