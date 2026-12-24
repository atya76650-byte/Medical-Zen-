import type { NextFunction, Request, Response } from 'express';

/**
 * Bounded LRU cache with per-entry TTL.
 * Uses Map insertion order so reads refresh recency and evictions stay O(1).
 */
export class BoundedLruCache<V> {
  private readonly maxEntries: number;
  private readonly store = new Map<string, { value: V; expiresAtMs: number }>();

  constructor(maxEntries: number) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error('BoundedLruCache maxEntries must be a positive integer');
    }
    this.maxEntries = maxEntries;
  }

  public get(key: string, nowMs: number = Date.now()): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= nowMs) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: V, ttlMs: number, nowMs: number = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAtMs: nowMs + Math.max(0, ttlMs),
    });
  }

  public delete(key: string): void {
    this.store.delete(key);
  }

  public clear(): void {
    this.store.clear();
  }

  public get size(): number {
    return this.store.size;
  }
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSec: number;
}

/**
 * TEMPORARY PER-INSTANCE sliding-window rate limiter.
 *
 * IMPORTANT: State lives strictly inside this Node.js process. In multi-instance
 * Cloud Run deployments, each container tracks its own window independently.
 * Distributed quota enforcement requires a shared backing store (e.g., Firestore
 * transactions, Cloud Armor, or Redis/Memorystore) in a later phase.
 */
export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly buckets = new Map<string, number[]>();
  private lastSweepMs = 0;

  constructor(options: { maxRequests: number; windowMs: number; maxBuckets?: number }) {
    this.maxRequests = Math.max(1, Math.floor(options.maxRequests));
    this.windowMs = Math.max(1_000, Math.floor(options.windowMs));
    this.maxBuckets = Math.max(100, Math.floor(options.maxBuckets ?? 5_000));
  }

  private sweepExpired(nowMs: number): void {
    if (nowMs - this.lastSweepMs < this.windowMs) return;
    this.lastSweepMs = nowMs;
    const cutoff = nowMs - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((t) => t > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
    }
  }

  public consume(key: string, nowMs: number = Date.now()): RateLimitResult {
    this.sweepExpired(nowMs);
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key) || [];
    const active = existing.filter((t) => t > cutoff);

    // Refresh LRU order if key already exists, or evict oldest bucket if capped
    this.buckets.delete(key);
    while (this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }

    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const resetAtMs = oldest + this.windowMs;
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs,
        retryAfterSec: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);
    const oldest = active[0] ?? nowMs;
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      resetAtMs: oldest + this.windowMs,
      retryAfterSec: 0,
    };
  }
}

export function getClientIp(req: Request): string {
  const ip = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return ip.slice(0, 64) || 'unknown';
}

export function createRateLimitMiddleware(options: {
  name: string;
  limiter: SlidingWindowRateLimiter;
  keyFn: (req: Request) => string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const bucketKey = `${options.name}:${options.keyFn(req)}`;
    const result = options.limiter.consume(bucketKey);

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAtMs / 1000)));
    res.setHeader('X-RateLimit-Scope', 'per-instance');

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: 'rate-limit-exceeded',
        message: 'Too many requests. Please wait a moment and try again.',
        retryAfterSec: result.retryAfterSec,
      });
      return;
    }

    next();
  };
}

/**
 * Security and privacy response headers.
 * Note: Intentionally avoids X-Frame-Options: DENY on HTML SPA responses because
 * Google AI Studio preview renders the app inside an iframe. JSON API routes
 * receive X-Frame-Options: DENY and strict no-store privacy headers.
 */
export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase() === 'https';
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  if (req.path === '/i' || req.path.startsWith('/i/')) {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  } else if (req.path.startsWith('/api/')) {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (req.path === '/api/catalog/stats') {
      res.setHeader('Cache-Control', 'public, max-age=60');
    } else {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }

  next();
}

export function parseAllowedOrigins(rawEnv?: string): Set<string> {
  const out = new Set<string>();
  if (!rawEnv) return out;
  for (const part of rawEnv.split(',')) {
    const trimmed = part.trim().replace(/\/$/, '');
    if (!trimmed || trimmed === '*') continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        out.add(url.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return out;
}

function getRequestHost(req: Request): string | null {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const host = forwardedHost || String(req.headers.host || '').trim().toLowerCase();
  return host || null;
}

/**
 * Strict CORS middleware for /api/* routes.
 * Never sends wildcard Access-Control-Allow-Origin: *.
 */
export function createApiCorsMiddleware(allowedOrigins: Set<string> = new Set()) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!originHeader) {
      next();
      return;
    }

    let originNormalized: string;
    let originHost: string;
    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        res.status(403).json({ error: 'forbidden-origin', message: 'Origin is not permitted.' });
        return;
      }
      originNormalized = parsed.origin.toLowerCase();
      originHost = parsed.host.toLowerCase();
    } catch {
      res.status(403).json({ error: 'forbidden-origin', message: 'Malformed origin header.' });
      return;
    }

    const requestHost = getRequestHost(req);
    const isSameHost = Boolean(requestHost && originHost === requestHost);
    const isExplicitlyAllowed = allowedOrigins.has(originNormalized);

    if (!isSameHost && !isExplicitlyAllowed) {
      if (req.method === 'OPTIONS') {
        res.status(403).json({ error: 'forbidden-origin', message: 'Cross-origin request denied.' });
        return;
      }
      res.status(403).json({ error: 'forbidden-origin', message: 'Cross-origin request denied.' });
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', originNormalized);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

/**
 * Strip potentially sensitive tokens/paths/queries before writing minimal operational logs.
 */
export function sanitizeLogRoute(rawPath: string): string {
  const withoutQuery = rawPath.split('?')[0] || '/';
  return withoutQuery.slice(0, 120);
}

export function apiNotFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: 'not-found',
    message: `API endpoint not found.`,
    path: sanitizeLogRoute(req.path),
  });
}

/**
 * Centralized Express error handler.
 * Never returns HTML error pages, stack traces, filesystem paths, or raw upstream messages.
 */
export function sanitizedErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const errObj = err as { type?: string; status?: number; statusCode?: number; code?: string } | null;

  if (errObj?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    console.warn('API malformed JSON:', req.method, sanitizeLogRoute(req.path));
    res.status(400).json({
      error: 'invalid-json',
      message: 'Malformed JSON request body.',
    });
    return;
  }

  if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
    console.warn('API payload too large:', req.method, sanitizeLogRoute(req.path));
    res.status(413).json({
      error: 'payload-too-large',
      message: 'Request payload exceeds the allowed size limit.',
    });
    return;
  }

  const status =
    typeof errObj?.status === 'number' && errObj.status >= 400 && errObj.status < 600
      ? errObj.status
      : typeof errObj?.statusCode === 'number' && errObj.statusCode >= 400 && errObj.statusCode < 600
        ? errObj.statusCode
        : 500;

  // Never log raw error message or stack in case upstream responses carry secrets/PII.
  const safeCode =
    typeof errObj?.code === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(errObj.code)
      ? errObj.code
      : 'internal';
  console.error('API error:', req.method, sanitizeLogRoute(req.path), status, safeCode);

  res.status(status).json({
    error: status >= 500 ? 'internal' : 'request-failed',
    message: status >= 500 ? 'An unexpected server error occurred.' : 'The request could not be processed.',
  });
}

export function sanitizeUpstreamErrorMessage(fallback: string): string {
  return fallback;
}
