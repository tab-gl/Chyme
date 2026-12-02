/**
 * Configuration of the Chyme API, resolved from the Worker environment.
 *
 * Every value has a documented variable in `.dev.vars.example`. The loader
 * fails fast on malformed values: a Worker that cannot reach its identity
 * provider or cannot decrypt credentials must not accept traffic either, so
 * a malformed configuration turns every request into a `500
 * service_misconfigured` (and is logged in full) instead of silently
 * degrading.
 *
 * Durations accept Go-style strings (`60s`, `5m`, `1h`) or a bare number of
 * milliseconds, e.g. `CHYME_REQUEST_TIMEOUT=60s`.
 */

export type Environment = 'development' | 'production';

export interface Bindings {
  CHYME_ENV?: string;
  CHYME_PUBLIC_URL?: string;
  CHYME_CORS_ORIGINS?: string;
  CHYME_LOG_LEVEL?: string;
  CHYME_REQUEST_TIMEOUT?: string;
  CHYME_RATE_LIMIT_RPS?: string;
  CHYME_RATE_LIMIT_BURST?: string;
  CHYME_ALLOW_PRIVATE_TOOL_ENDPOINTS?: string;
  CHYME_COMMIT?: string;
  CHYME_BUILD_DATE?: string;
  ACE_ID_ISSUER?: string;
  ACE_ID_CLIENT_ID?: string;
  ACE_ID_REDIRECT_URI?: string;
  ACE_ID_AUDIENCE?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  CHYME_MASTER_KEY?: string;
  CHYME_MASTER_KEY_VERSION?: string;
  CHYME_MASTER_KEYS?: string;
}

export interface Config {
  environment: Environment;
  publicUrl: string;
  allowedOrigins: string[];
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  requestTimeoutMs: number;
  rateLimitRps: number;
  rateLimitBurst: number;
  allowPrivateToolEndpoints: boolean;
  aceIdIssuer: string;
  aceIdClientId: string;
  aceIdRedirectUri: string;
  aceIdAudiences: string[];
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  masterKeys: Map<string, Uint8Array>;
  masterKeyVersion: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_RATE_LIMIT_RPS = 20;
export const DEFAULT_RATE_LIMIT_BURST = 40;

const splitList = (value: string | undefined): string[] => {
  if (!value) return [];
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
};

const bool = (value: string | undefined, fallback: boolean): boolean => {
  const raw = (value ?? '').trim().toLowerCase();
  switch (raw) {
    case '1':
    case 'true':
    case 'yes':
    case 'on':
      return true;
    case '0':
    case 'false':
    case 'no':
    case 'off':
      return false;
    default:
      return fallback;
  }
};

/** parseDuration reads a Go-style duration or a bare millisecond count. */
export function parseDuration(value: string | undefined, fallbackMs: number): number {
  if (!value || !value.trim()) return fallbackMs;
  const raw = value.trim();
  if (/^\d+$/.test(raw)) return Number(raw);
  const match = /^(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)$/.exec(raw);
  if (!match) {
    throw new ConfigError(`chyme: a duration such as "60s" was expected, got ${raw}`);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  const factors: Record<string, number> = {
    ns: 1e-6,
    us: 1e-3,
    µs: 1e-3,
    ms: 1,
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
  };
  const factor = unit ? factors[unit] : undefined;
  if (!factor) throw new ConfigError(`chyme: the duration unit is not supported, got ${raw}`);
  const ms = amount * factor;
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new ConfigError(`chyme: the duration must be positive, got ${raw}`);
  }
  return Math.round(ms);
}

const number = (value: string | undefined, fallback: number, name: string): number => {
  if (!value || !value.trim()) return fallback;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed)) {
    throw new ConfigError(`chyme: ${name} must be a number, got ${value}`);
  }
  return parsed;
};

const integer = (value: string | undefined, fallback: number, name: string): number => {
  if (!value || !value.trim()) return fallback;
  const parsed = Number(value.trim());
  if (!Number.isInteger(parsed)) {
    throw new ConfigError(`chyme: ${name} must be an integer, got ${value}`);
  }
  return parsed;
};

function validateAbsoluteURL(name: string, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`chyme: ${name} must be a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError(`chyme: ${name} must use http or https, got ${parsed.protocol}`);
  }
  if (!parsed.host) {
    throw new ConfigError(`chyme: ${name} must include a host`);
  }
  return value;
}

/** Decode a base64 (standard alphabet) key-encryption key, expecting 32 bytes. */
export function decodeMasterKey(encoded: string): Uint8Array {
  let raw: Uint8Array;
  try {
    raw = Uint8Array.from(atob(encoded.trim()), (c) => c.charCodeAt(0));
  } catch {
    throw new ConfigError('chyme: the master key must be base64 encoded');
  }
  if (raw.length !== 32) {
    throw new ConfigError(`chyme: the master key must decode to 32 bytes, got ${raw.length}`);
  }
  return raw;
}

/**
 * Load and validate the configuration. Any malformed value throws a
 * ConfigError naming the offending variable — never the value's secrets.
 */
export function loadConfig(env: Bindings): Config {
  const environment = (env.CHYME_ENV ?? 'development').trim();
  if (environment !== 'development' && environment !== 'production') {
    throw new ConfigError(
      `chyme: CHYME_ENV must be "development" or "production", got "${environment}"`,
    );
  }

  const logLevel = (env.CHYME_LOG_LEVEL ?? 'info').trim().toLowerCase();
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) {
    throw new ConfigError(
      `chyme: CHYME_LOG_LEVEL must be debug, info, warn or error, got "${logLevel}"`,
    );
  }

  const publicUrl = validateAbsoluteURL(
    'CHYME_PUBLIC_URL',
    (env.CHYME_PUBLIC_URL ?? 'http://localhost:8080').trim(),
  );
  const allowedOrigins = splitList(env.CHYME_CORS_ORIGINS ?? 'http://localhost:5173');
  for (const origin of allowedOrigins) validateAbsoluteURL('CHYME_CORS_ORIGINS', origin);

  const aceIdIssuer = (env.ACE_ID_ISSUER ?? '').trim().replace(/\/+$/, '');
  if (aceIdIssuer) validateAbsoluteURL('ACE_ID_ISSUER', aceIdIssuer);
  const supabaseUrl = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  if (supabaseUrl) validateAbsoluteURL('SUPABASE_URL', supabaseUrl);

  const aceIdClientId = (env.ACE_ID_CLIENT_ID ?? '').trim();
  let aceIdAudiences = splitList(env.ACE_ID_AUDIENCE);
  if (aceIdAudiences.length === 0 && aceIdClientId) {
    // A public client authenticates with its own identifier, so the client
    // id is the audience an Ace ID token carries unless the operator
    // configures a resource audience explicitly.
    aceIdAudiences = [aceIdClientId];
  }

  const requestTimeoutMs = parseDuration(env.CHYME_REQUEST_TIMEOUT, DEFAULT_REQUEST_TIMEOUT_MS);
  const rateLimitRps = number(
    env.CHYME_RATE_LIMIT_RPS,
    DEFAULT_RATE_LIMIT_RPS,
    'CHYME_RATE_LIMIT_RPS',
  );
  const rateLimitBurst = integer(
    env.CHYME_RATE_LIMIT_BURST,
    DEFAULT_RATE_LIMIT_BURST,
    'CHYME_RATE_LIMIT_BURST',
  );
  if (rateLimitRps < 0) throw new ConfigError('chyme: CHYME_RATE_LIMIT_RPS must not be negative');
  if (rateLimitBurst < 0)
    throw new ConfigError('chyme: CHYME_RATE_LIMIT_BURST must not be negative');

  const masterKeyVersion = (env.CHYME_MASTER_KEY_VERSION ?? 'v1').trim() || 'v1';
  const masterKeys = new Map<string, Uint8Array>();
  const singleMasterKey = (env.CHYME_MASTER_KEY ?? '').trim();
  if (singleMasterKey) {
    masterKeys.set(masterKeyVersion, decodeMasterKey(singleMasterKey));
  }
  for (const entry of splitList(env.CHYME_MASTER_KEYS)) {
    const cut = entry.indexOf(':');
    const version = cut === -1 ? '' : entry.slice(0, cut).trim();
    const encoded = cut === -1 ? '' : entry.slice(cut + 1).trim();
    if (!version || !encoded) {
      throw new ConfigError(
        `chyme: CHYME_MASTER_KEYS entries must look like version:base64key, got "${entry}"`,
      );
    }
    try {
      masterKeys.set(version, decodeMasterKey(encoded));
    } catch (cause) {
      if (cause instanceof ConfigError) {
        throw new ConfigError(`${cause.message} (version ${version})`);
      }
      throw cause;
    }
  }
  if (masterKeys.size > 0 && !masterKeys.has(masterKeyVersion)) {
    throw new ConfigError(`chyme: the active master key version "${masterKeyVersion}" has no key`);
  }

  return {
    environment: environment as Environment,
    publicUrl,
    allowedOrigins,
    logLevel: logLevel as Config['logLevel'],
    requestTimeoutMs,
    rateLimitRps,
    rateLimitBurst,
    allowPrivateToolEndpoints: bool(env.CHYME_ALLOW_PRIVATE_TOOL_ENDPOINTS, false),
    aceIdIssuer,
    aceIdClientId,
    aceIdRedirectUri: (env.ACE_ID_REDIRECT_URI ?? '').trim(),
    aceIdAudiences,
    supabaseUrl,
    supabaseServiceRoleKey: (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim(),
    masterKeys,
    masterKeyVersion,
  };
}
