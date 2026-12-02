/**
 * The middleware chain of the Chyme API: request id, structured logging,
 * security headers, CORS and a per-isolate rate limit.
 *
 * No middleware ever logs a credential: the Authorization header, cookies
 * and API keys are simply never read by the logger.
 */

import type { MiddlewareHandler } from 'hono';
import type { Config } from '../env';
import { TokenBucketStore } from '../lib/ratelimit';
import type { AppVariables } from '../lib/http';

export type AppMiddleware = MiddlewareHandler<{ Variables: AppVariables }>;

const REQUEST_ID_HEADER = 'X-Request-Id';

const sanitizeRequestID = (value: string | undefined): string => {
  const trimmed = (value ?? '').trim();
  if (!trimmed || trimmed.length > 128) return '';
  for (const ch of trimmed) {
    const ok =
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= '0' && ch <= '9') ||
      ch === '-' ||
      ch === '_' ||
      ch === '.';
    if (!ok) return '';
  }
  return trimmed;
};

const newRequestID = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** Sets headers on the final response, even when a handler returned its own Response. */
const withHeaders = (c: { res: Response }, headers: Record<string, string>): void => {
  const merged = new Headers(c.res.headers);
  for (const [name, value] of Object.entries(headers)) {
    if (!merged.has(name)) merged.set(name, value);
  }
  c.res = new Response(c.res.body, {
    status: c.res.status,
    statusText: c.res.statusText,
    headers: merged,
  });
};

/** Assigns every request a correlation id and echoes it back. */
export const requestId: AppMiddleware = async (c, next) => {
  const incoming = sanitizeRequestID(c.req.header(REQUEST_ID_HEADER));
  const id = incoming || newRequestID();
  c.set('requestId', id);
  await next();
  const headers = new Headers(c.res.headers);
  if (!headers.has(REQUEST_ID_HEADER)) headers.set(REQUEST_ID_HEADER, id);
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
};

/** The caller address, honouring the Cloudflare edge header. */
export const clientIP = (c: { req: { header: (name: string) => string | undefined } }): string => {
  const cf = c.req.header('CF-Connecting-IP');
  if (cf) return cf.trim();
  const forwarded = c.req.header('X-Forwarded-For');
  if (forwarded) return forwarded.split(',')[0]?.trim() ?? 'unknown';
  return 'unknown';
};

/** One structured log line per request. Never logs headers or query strings. */
export const logger = (): AppMiddleware => async (c, next) => {
  const started = Date.now();
  await next();
  const status = c.res.status;
  const duration = Date.now() - started;
  const line = {
    msg:
      status >= 500
        ? 'chyme: request failed'
        : status >= 400
          ? 'chyme: request rejected'
          : 'chyme: request',
    method: c.req.method,
    path: new URL(c.req.url).pathname,
    status,
    duration_ms: duration,
    request_id: c.get('requestId'),
    remote_ip: clientIP(c),
  };
  const serialized = JSON.stringify(line);
  if (status >= 500) console.error(serialized);
  else if (status >= 400) console.warn(serialized);
  // eslint-disable-next-line no-console -- the request logger is the whole point of this line.
  else console.log(serialized);
};

/** The response headers that apply to every route. */
export const securityHeaders: AppMiddleware = async (c, next) => {
  await next();
  withHeaders(c, {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
};

/**
 * Answers preflight requests and echoes the allowed origin.
 *
 * Only configured origins are allowed, and a request without an Origin
 * header never gets one back: the browser is the only party that sends it.
 */
export const cors = (allowedOrigins: string[]): AppMiddleware => {
  const allowed = new Set(allowedOrigins);
  return async (c, next) => {
    const origin = c.req.header('Origin');
    if (c.req.method === 'OPTIONS') {
      const headers: Record<string, string> = {};
      if (origin && allowed.has(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Credentials'] = 'true';
        headers['Vary'] = 'Origin';
        headers['Access-Control-Allow-Methods'] = 'GET, POST, PATCH, DELETE, OPTIONS';
        headers['Access-Control-Allow-Headers'] =
          'Accept, Authorization, Content-Type, X-Request-Id, X-Chyme-Api-Key';
        headers['Access-Control-Max-Age'] = '600';
      }
      return c.body(null, 204, headers);
    }
    await next();
    if (origin && allowed.has(origin)) {
      withHeaders(c, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        Vary: 'Origin',
      });
    }
  };
};

/** A per-isolate token bucket per client address. */
export const rateLimit = (config: Config): AppMiddleware => {
  const store = new TokenBucketStore(config.rateLimitRps, config.rateLimitBurst);
  return async (c, next) => {
    if (!store.allow(clientIP(c))) {
      c.header('Retry-After', '1');
      return c.json(
        {
          error: {
            code: 'rate_limited',
            message: 'Too many requests. Slow down and try again shortly.',
          },
        },
        429,
      );
    }
    await next();
  };
};
