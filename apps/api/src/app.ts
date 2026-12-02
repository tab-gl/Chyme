/**
 * The Chyme API: the routed Hono application.
 *
 * The middleware chain mirrors the Go implementation:
 * request id → logger → security headers → CORS → per-isolate rate limit.
 * (The Go `Timeout` middleware puts a deadline on the request context, which
 * cannot be honored inside a Worker; request-scoped timeouts are applied at
 * the provider and tool call sites instead.)
 *
 * Protected routes require an Ace ID bearer token. The token is verified
 * and the caller is resolved to a Chyme user before any handler runs, so no
 * handler has to repeat the ownership check.
 */

import { Hono } from 'hono';
import { loadConfig, ConfigError, type Bindings, type Config } from './env';
import { buildIdentity, NAME, VERSION } from './version';
import { requestId, logger, securityHeaders, cors, rateLimit } from './middleware/index';
import { writeError, writeJSON, type AppContext, type AppVariables } from './lib/http';
import { principalFrom, requireAuth, type Directory, type TokenResolver } from './auth/index';
import { createKeyResolver } from './auth/apikeys';
import { OidcVerifier } from './oidc/verifier';
import { Supabase } from './store/supabase';
import {
  insertSkill,
  insertTool,
  deleteSkill,
  deleteTool,
  listSkills,
  listTools,
  requestLogSummary,
  insertAPIKey,
  listAPIKeys,
  revokeAPIKey,
  ErrNotFound as ErrNotFoundStore,
} from './store';
import {
  PostgresVault,
  ErrNotFound,
  ErrExists,
  ErrNoKeyring,
  ErrInvalidLabel,
  ErrInvalidProvider,
} from './vault/vault';
import { Keyring } from './crypto/envelope';
import { defaultRegistry } from './providers/registry';
import { defaultCatalog } from './pricing/prices';
import { current as currentPrices } from './pricing/catalog';
import {
  Service,
  SkillStore,
  ToolStore,
  UsageRecorder,
  VaultCredentialSource,
  type ChatRequest,
} from './chat';
import { isProviderError } from './providers/errors';
import {
  parseOpenAI,
  openAIAnswer,
  openAIChunk,
  parseAnthropic,
  anthropicAnswer,
  anthropicStreamStart,
  anthropicStreamText,
  anthropicStreamTool,
  anthropicStreamEnd,
  anthropicStop,
} from './chat';
import { ChatStream } from './chat/stream';
import { ErrAllProvidersFailed, ErrNoModel, ErrUnknownModel, ErrNoCredential } from './chat/types';
import { safeEndpoint } from './chat/endpoint';
import { formatTimeSeconds } from './lib/time';

export interface Dependencies {
  config: Config;
  registry: ReturnType<typeof defaultRegistry>;
  pricing: ReturnType<typeof defaultCatalog>;
  verifier: TokenResolver | null;
  directory: Directory | null;
  database: Supabase | null;
  vault: PostgresVault | null;
  chat: Service | null;
  keyring: Keyring | null;
}

/** Resolve the collaborators for one Worker environment, mirroring the Go wiring. */
function buildDependencies(config: Config): Dependencies {
  const registry = defaultRegistry();
  const pricing = defaultCatalog();

  const deps: Dependencies = {
    config,
    registry,
    pricing,
    verifier: null,
    directory: null,
    database: null,
    vault: null,
    chat: null,
    keyring: null,
  };

  if (!config.aceIdIssuer || !config.aceIdClientId) {
    console.warn('chyme: ace id is not configured; protected routes are disabled');
    return deps;
  }

  deps.verifier = new OidcVerifier({
    issuer: config.aceIdIssuer,
    audiences: config.aceIdAudiences,
    userInfoEnabled: true,
  });

  if (!config.supabaseUrl) {
    console.warn('chyme: supabase is not configured; protected routes are disabled');
    return deps;
  }

  const directory = new Supabase({
    url: config.supabaseUrl,
    serviceRoleKey: config.supabaseServiceRoleKey,
  });
  deps.directory = directory;
  deps.database = directory;

  if (config.masterKeys.size > 0) {
    const keyring = new Keyring(config.masterKeyVersion, config.masterKeys);
    deps.keyring = keyring;
    deps.vault = new PostgresVault(directory, keyring);
  } else {
    console.warn('chyme: no master key is configured; credential encryption is disabled');
  }

  if (deps.vault) {
    deps.chat = new Service({
      registry,
      credentials: new VaultCredentialSource(deps.vault),
      skills: new SkillStore(directory),
      tools: new ToolStore(directory),
      catalog: pricing,
      usage: new UsageRecorder(directory),
      toolPolicy: { AllowPrivate: config.allowPrivateToolEndpoints },
    });
  } else {
    console.warn('chyme: the vault is not configured; chat is unavailable');
  }

  return deps;
}

export interface AppOverrides {
  /** Test hook: replace the wired dependencies. */
  dependencies?: Partial<Dependencies>;
}

const modelsNotice =
  "Prices are the providers' published rates, read from their pricing pages " +
  'on the verification date. Any cost Chyme computes from them is an estimate, not a bill.';

const chatAnswerID = (): string => `chatcmpl-${Date.now()}${Math.floor(Math.random() * 1000)}`;

export interface AppEnv {
  Bindings: Bindings;
  Variables: AppVariables;
}

/** Build the Hono application for one Worker environment. */
export function createApp(env: Bindings, overrides: AppOverrides = {}): Hono<AppEnv> {
  let config: Config | null = null;
  try {
    config = loadConfig(env);
  } catch (error) {
    const configError = error instanceof Error ? error : new Error(String(error));
    if (configError instanceof ConfigError) {
      console.error(
        JSON.stringify({ msg: 'chyme: configuration error', error: configError.message }),
      );
    } else {
      console.error(
        JSON.stringify({ msg: 'chyme: configuration error', error: String(configError) }),
      );
    }
  }

  const app = new Hono<AppEnv>();

  app.use('*', requestId);
  app.use('*', logger());
  app.use('*', securityHeaders);

  if (!config) {
    // Misconfigured deployments fail closed on every route.
    app.all('*', (c) =>
      writeError(
        c,
        500,
        'service_misconfigured',
        'The service is misconfigured and cannot serve requests.',
      ),
    );
    return app;
  }

  const deps = buildDependencies(config);
  Object.assign(deps, overrides.dependencies);

  app.use('*', cors(config.allowedOrigins));
  app.use('*', rateLimit(config));

  app.notFound((c) => writeError(c, 404, 'not_found', 'The requested resource does not exist.'));

  // --- public routes --------------------------------------------------------
  app.get('/healthz', (c) => writeJSON(c, 200, { status: 'ok' }));
  app.get('/readyz', async (c) => {
    // Both dependencies that make this service *able* to serve are probed
    // with a short bound: the database, and the identity provider behind
    // every protected route. Anything unconfigured stays ready so local
    // development keeps working; anything configured but dead is a 503.
    const PROBE_TIMEOUT_MS = 2_000;
    const checks: Record<string, 'ok' | 'unconfigured' | 'unreachable'> = {
      database: 'unconfigured',
      identity_provider: 'unconfigured',
    };

    if (deps.database) {
      try {
        await deps.database.probe(PROBE_TIMEOUT_MS);
        checks.database = 'ok';
      } catch {
        checks.database = 'unreachable';
      }
    }
    if (config.aceIdIssuer) {
      try {
        // Issuer configured but the verifier is not (e.g. client id
        // missing): every protected route is dead, so the deployment is
        // not ready, full stop.
        const probe = deps.verifier?.probe?.bind(deps.verifier);
        if (!probe) throw new Error('identity verifier unavailable');
        await probe(PROBE_TIMEOUT_MS);
        checks.identity_provider = 'ok';
      } catch {
        checks.identity_provider = 'unreachable';
      }
    }

    const failed = Object.entries(checks).filter(([, value]) => value === 'unreachable');
    if (failed.length > 0) {
      return writeError(
        c,
        503,
        'not_ready',
        `A required dependency is not reachable: ${failed.map(([name]) => name).join(', ')}.`,
      );
    }
    return writeJSON(c, 200, { status: 'ready', ...checks });
  });

  app.get('/v1/health', (c) =>
    writeJSON(c, 200, {
      status: 'ok',
      service: NAME,
      version: VERSION,
      commit: buildIdentity(env).commit,
      time: new Date().toISOString(),
      environment: config.environment,
      auth_mode: 'ace-id',
    }),
  );

  app.get('/v1/version', (c) =>
    writeJSON(c, 200, {
      service: NAME,
      version: VERSION,
      commit: buildIdentity(env).commit,
      build_date: buildIdentity(env).buildDate,
    }),
  );

  app.get('/v1/models', (c) => {
    const providers = deps.registry.all().map((provider) => ({
      id: provider.id(),
      display_name: provider.displayName(),
      auth_scheme: provider.authScheme(),
    }));
    return writeJSON(c, 200, {
      providers,
      models: currentPrices(deps.pricing, new Date()),
      pricing_catalog_version: deps.pricing.version,
      pricing_verified_at: deps.pricing.verified_at,
      notice: modelsNotice,
    });
  });

  // --- protected routes -------------------------------------------------------
  if (deps.verifier && deps.directory) {
    const keyResolvers =
      deps.keyring && deps.database ? [createKeyResolver(deps.keyring, deps.database)] : [];
    const protect = requireAuth(deps.verifier, deps.directory, keyResolvers);

    app.get('/v1/me', protect, (c) => {
      const principal = principalFrom(c);
      if (!principal) {
        return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
      }
      const user: Record<string, unknown> = { id: principal.user.id };
      if (principal.user.email) user['email'] = principal.user.email;
      if (principal.user.display_name) user['display_name'] = principal.user.display_name;
      if (principal.user.avatar_url) user['avatar_url'] = principal.user.avatar_url;

      const body: Record<string, unknown> = {
        user,
        scopes: principal.identity?.scopes ?? [],
      };
      if (principal.identity?.expiresAt) {
        body['expires_at'] = formatTimeSeconds(principal.identity.expiresAt);
      }
      return writeJSON(c, 200, body);
    });

    registerChatRoutes(app, deps);
    registerVaultRoutes(app, deps, protect);
    registerToolRoutes(app, deps, protect);
    registerSkillRoutes(app, deps, protect);
    registerInsightsRoute(app, deps, protect);
    registerApiKeyRoutes(app, deps, protect);
  } else {
    app.get('/v1/me', (c) =>
      writeError(
        c,
        503,
        'auth_not_configured',
        'Ace ID authentication is not configured on this deployment.',
      ),
    );
  }

  return app;
}

// --- developer API keys -------------------------------------------------------

const apiKeyPrefix = 'chyme_live_';
const apiKeyEntropyBytes = 24;
const apiKeyNameMax = 120;
const apiKeyScopesMax = 16;
const apiKeyScopeMax = 64;

interface APIKeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  is_revoked: boolean;
  last_used_at?: string;
  expires_at?: string;
  created_at: string;
}

const apiKeyView = (key: {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  isRevoked: boolean;
  lastUsedAt?: Date;
  expiresAt?: Date;
  createdAt?: Date;
}): APIKeyView => ({
  id: key.id,
  name: key.name,
  prefix: key.prefix,
  scopes: key.scopes,
  is_revoked: key.isRevoked,
  ...(key.lastUsedAt ? { last_used_at: key.lastUsedAt.toISOString() } : {}),
  ...(key.expiresAt ? { expires_at: key.expiresAt.toISOString() } : {}),
  created_at: key.createdAt ? key.createdAt.toISOString() : '',
});

const normalizeScopes = (scopes: unknown): string[] | null => {
  if (scopes === undefined || scopes === null) return [];
  if (!Array.isArray(scopes)) return null;
  if (scopes.length > apiKeyScopesMax) return null;
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of scopes) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === '') continue;
    if (trimmed.length > apiKeyScopeMax) return null;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
};

function registerApiKeyRoutes(
  app: Hono<AppEnv>,
  deps: Dependencies,
  protect: ReturnType<typeof requireAuth>,
): void {
  const databaseUnavailable = (c: AppContext): Response =>
    writeError(c, 503, 'database_unavailable', 'The Chyme database is not configured.');

  const readLimited = async (c: AppContext, limit: number): Promise<string | Response> => {
    const declared = Number(c.req.header('Content-Length') ?? 0);
    if (declared > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    return text;
  };

  app.get('/v1/apikeys', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    try {
      const keys = await listAPIKeys(deps.database, principal.user.id);
      return writeJSON(c, 200, { api_keys: keys.map(apiKeyView) });
    } catch {
      return writeError(c, 502, 'database_failed', 'The keys could not be listed.');
    }
  });

  app.post('/v1/apikeys', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);
    if (!deps.keyring) {
      return writeError(
        c,
        503,
        'encryption_unavailable',
        'The developer keys are not configured on this deployment.',
      );
    }

    const body = await readLimited(c, 64 << 10);
    if (body instanceof Response) return body;

    let payload: { name?: unknown; scopes?: unknown; expires_at?: unknown };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      return writeError(c, 400, 'invalid_request', 'The request body is not valid JSON.');
    }

    const name = String(payload.name ?? '').trim();
    if (!name) {
      return writeError(c, 400, 'invalid_request', 'A key needs a name.');
    }
    if (name.length > apiKeyNameMax) {
      return writeError(c, 400, 'invalid_request', 'A key name can be at most 120 characters.');
    }

    const scopes = normalizeScopes(payload.scopes);
    if (scopes === null) {
      return writeError(
        c,
        400,
        'invalid_request',
        'Scopes can be at most 16 entries of 64 characters each.',
      );
    }

    let expiresAt: Date | undefined;
    const rawExpires = typeof payload.expires_at === 'string' ? payload.expires_at.trim() : '';
    if (rawExpires) {
      const parsed = new Date(rawExpires);
      if (Number.isNaN(parsed.getTime())) {
        return writeError(c, 400, 'invalid_request', 'expires_at must be an RFC 3339 timestamp.');
      }
      if (Date.now() >= parsed.getTime()) {
        return writeError(c, 400, 'invalid_request', 'expires_at must be in the future.');
      }
      expiresAt = parsed;
    }

    // 24 random bytes, hex-encoded, behind a recognisable prefix. The full
    // key is returned once, in the 201 response, and never stored.
    const secret = crypto.getRandomValues(new Uint8Array(apiKeyEntropyBytes));
    const hex = [...secret].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const key = `${apiKeyPrefix}${hex}`;
    // The visible prefix doubles as a uniqueness marker, so it carries
    // ~52 bits of entropy: short enough to recognise at a glance, long
    // enough that the unique constraint on it never collides in practice.
    const prefix = key.slice(0, 24);

    let keyHash: string;
    try {
      keyHash = await deps.keyring.developerKeyHash(key);
    } catch {
      return writeError(
        c,
        503,
        'encryption_unavailable',
        'The developer keys are not configured on this deployment.',
      );
    }

    try {
      const stored = await insertAPIKey(deps.database, principal.user.id, {
        name,
        prefix,
        keyHash,
        scopes,
        ...(expiresAt ? { expiresAt } : {}),
      });
      return writeJSON(c, 201, { api_key: apiKeyView(stored), key });
    } catch {
      return writeError(c, 502, 'database_failed', 'The key could not be stored.');
    }
  });

  app.delete('/v1/apikeys/:id', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    const id = (c.req.param('id') ?? '').trim();
    if (!id) {
      return writeError(c, 400, 'invalid_request', 'Which key should be revoked?');
    }

    try {
      await revokeAPIKey(deps.database, principal.user.id, id);
      return writeJSON(c, 200, { revoked: true });
    } catch (error) {
      if (error === ErrNotFoundStore) {
        return writeError(
          c,
          404,
          'api_key_not_found',
          'That key does not exist, or it is not yours.',
        );
      }
      return writeError(c, 502, 'database_failed', 'The key could not be revoked.');
    }
  });
}

// --- chat ------------------------------------------------------------------

function registerChatRoutes(app: Hono<AppEnv>, deps: Dependencies): void {
  const protect = requireAuth(deps.verifier!, deps.directory!);

  const readBody = async (c: AppContext, limit: number): Promise<string | Response> => {
    const declared = Number(c.req.header('Content-Length') ?? 0);
    if (declared > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    return text;
  };

  const chatUnavailable = (c: AppContext): Response =>
    writeError(c, 503, 'chat_unavailable', 'Chyme Chat is not configured.');

  app.post('/v1/chat/completions', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.chat) return chatUnavailable(c);

    const body = await readBody(c, 4 << 20);
    if (body instanceof Response) return body;

    let request;
    try {
      request = parseOpenAI(body);
    } catch (error) {
      return writeError(
        c,
        400,
        'invalid_request',
        error instanceof Error ? error.message : 'The request body is invalid.',
      );
    }

    if (request.stream) {
      return streamOpenAI(c, deps, principal.user.id, request, chatAnswerID());
    }

    try {
      const response = await deps.chat.complete(principal.user.id, request);
      return writeJSON(c, 200, openAIAnswer(response, chatAnswerID(), new Date()));
    } catch (error) {
      return writeChatError(c, error);
    }
  });

  app.post('/v1/messages', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.chat) return chatUnavailable(c);

    const body = await readBody(c, 4 << 20);
    if (body instanceof Response) return body;

    let request;
    try {
      request = parseAnthropic(body);
    } catch (error) {
      return writeError(
        c,
        400,
        'invalid_request',
        error instanceof Error ? error.message : 'The request body is invalid.',
      );
    }

    if (request.stream) {
      return streamAnthropic(c, deps, principal.user.id, request, chatAnswerID());
    }

    try {
      const response = await deps.chat.complete(principal.user.id, request);
      return writeJSON(c, 200, anthropicAnswer(response, chatAnswerID(), response.model));
    } catch (error) {
      return writeChatError(c, error);
    }
  });
}

/** A provider failure is reported with Chyme's own code and a safe summary. */
function writeChatError(c: AppContext, error: unknown): Response {
  if (isProviderError(error)) {
    return writeError(c, error.httpStatus, error.code, error.message);
  }
  if (error instanceof ErrNoModel || error instanceof ErrUnknownModel) {
    return writeError(c, 400, 'invalid_request', error.message);
  }
  if (error instanceof ErrNoCredential) {
    return writeError(c, 404, 'credential_missing', error.message);
  }
  if (error instanceof ErrAllProvidersFailed) {
    return writeError(c, 502, 'all_providers_failed', 'Every model in the chain failed.');
  }
  return writeError(c, 502, 'chat_failed', 'The request could not be answered.');
}

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
} as const;

function sseEncode(name: string | null, payload: unknown): string {
  const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return `${name ? `event: ${name}\n` : ''}data: ${data}\n\n`;
}

/** Stream an answer in the OpenAI protocol. */
async function streamOpenAI(
  c: AppContext,
  deps: Dependencies,
  userID: string,
  request: ChatRequest,
  id: string,
): Promise<Response> {
  let stream: ChatStream;
  try {
    stream = await ChatStream.open(deps.chat!, userID, request);
  } catch (error) {
    return writeChatError(c, error);
  }

  const created = new Date();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (name: string | null, payload: unknown): void => {
        controller.enqueue(encoder.encode(sseEncode(name, payload)));
      };
      try {
        for (;;) {
          const event = await stream.next();
          if (event === null) break;
          switch (event.kind) {
            case 'text':
              send(null, openAIChunk(id, '', created, { content: event.text ?? '' }, null));
              break;
            case 'tool_call': {
              const call = event.toolCall;
              if (!call) continue;
              const argumentsText = call.arguments === '' ? '{}' : call.arguments;
              send(
                null,
                openAIChunk(
                  id,
                  '',
                  created,
                  {
                    tool_calls: [
                      {
                        index: 0,
                        id: call.id,
                        type: 'function',
                        function: { name: call.name, arguments: argumentsText },
                      },
                    ],
                  },
                  null,
                ),
              );
              break;
            }
            case 'usage':
              send(null, openAIChunk(id, '', created, {}, null));
              break;
            case 'finish': {
              const reason = event.finishReason ?? 'stop';
              const openAIReason =
                reason === 'tool_call'
                  ? 'tool_calls'
                  : reason === 'content_filter'
                    ? 'content_filter'
                    : reason;
              send(null, openAIChunk(id, '', created, {}, openAIReason));
              break;
            }
          }
        }
        send(null, '[DONE]');
      } catch {
        // The stream has already started, so the failure is reported
        // inside the stream rather than as a status code.
        send(null, { error: { code: 'stream_failed', message: 'The answer ended early.' } });
      } finally {
        await stream.close();
        controller.close();
      }
    },
  });

  return new Response(body, { status: 200, headers: SSE_HEADERS });
}

/** Stream an answer in the Anthropic protocol. */
async function streamAnthropic(
  c: AppContext,
  deps: Dependencies,
  userID: string,
  request: ChatRequest,
  id: string,
): Promise<Response> {
  let stream: ChatStream;
  try {
    stream = await ChatStream.open(deps.chat!, userID, request);
  } catch (error) {
    return writeChatError(c, error);
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (name: string | null, payload: unknown): void => {
        controller.enqueue(encoder.encode(sseEncode(name, payload)));
      };
      let started = false;
      const blockIndex = 0;
      try {
        for (;;) {
          const event = await stream.next();
          if (event === null) break;
          switch (event.kind) {
            case 'text': {
              if (!started) {
                const [name, payload] = anthropicStreamStart(id, '', {
                  prompt_tokens: 0,
                  completion_tokens: 0,
                });
                send(name, payload);
                started = true;
              }
              const [name, payload] = anthropicStreamText(blockIndex, event.text ?? '');
              send(name, payload);
              break;
            }
            case 'tool_call': {
              const call = event.toolCall;
              if (!call) continue;
              const [name, payload] = anthropicStreamTool(
                blockIndex,
                call.id,
                call.name,
                call.arguments,
              );
              send(name, payload);
              break;
            }
            case 'finish': {
              if (!started) {
                const [name, payload] = anthropicStreamStart(id, '', {
                  prompt_tokens: 0,
                  completion_tokens: 0,
                });
                send(name, payload);
                started = true;
              }
              const usage = stream.combinedUsage();
              const [endName, endPayload] = anthropicStreamEnd(event.finishReason ?? 'stop', usage);
              send(endName, endPayload);
              const [stopName, stopPayload] = anthropicStop();
              send(stopName, stopPayload);
              break;
            }
          }
        }
      } catch {
        send('error', {
          type: 'error',
          error: { type: 'stream_failed', message: 'The answer ended early.' },
        });
      } finally {
        await stream.close();
        controller.close();
      }
    },
  });

  return new Response(body, { status: 200, headers: SSE_HEADERS });
}

// --- vault -----------------------------------------------------------------

function registerVaultRoutes(
  app: Hono<AppEnv>,
  deps: Dependencies,
  protect: ReturnType<typeof requireAuth>,
): void {
  const readLimited = async (c: AppContext, limit: number): Promise<string | Response> => {
    const declared = Number(c.req.header('Content-Length') ?? 0);
    if (declared > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    return text;
  };

  const vaultUnavailable = (c: AppContext): Response =>
    writeError(c, 503, 'vault_unavailable', 'The Chyme Vault is not configured.');

  const writeVaultError = (c: AppContext, error: unknown): Response => {
    if (error === ErrNotFound) {
      return writeError(c, 404, 'credential_not_found', 'The credential was not found.');
    }
    if (error === ErrExists) {
      return writeError(
        c,
        409,
        'credential_exists',
        'A credential with that provider and label already exists.',
      );
    }
    if (error === ErrInvalidLabel || error === ErrInvalidProvider) {
      return writeError(c, 400, 'invalid_request', (error as Error).message);
    }
    if (error === ErrNoKeyring) {
      return writeError(
        c,
        503,
        'vault_unavailable',
        'The Chyme Vault has no master key configured.',
      );
    }
    return writeError(c, 502, 'vault_failed', 'The credential could not be stored.');
  };

  app.get('/v1/vault/credentials', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.vault) return vaultUnavailable(c);

    try {
      const credentials = await deps.vault.list(principal.user.id);
      return writeJSON(c, 200, { credentials });
    } catch {
      return writeError(c, 502, 'vault_failed', 'The credentials could not be read.');
    }
  });

  app.post('/v1/vault/credentials', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.vault) return vaultUnavailable(c);

    const body = await readLimited(c, 64 << 10);
    if (body instanceof Response) return body;

    let payload: { provider?: string; label?: string; secret?: string };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      return writeError(c, 400, 'invalid_request', 'The request body is not valid JSON.');
    }

    try {
      const credential = await deps.vault.create(
        principal.user.id,
        String(payload.provider ?? ''),
        String(payload.label ?? ''),
        String(payload.secret ?? ''),
      );
      return writeJSON(c, 201, { credential });
    } catch (error) {
      return writeVaultError(c, error);
    }
  });

  app.delete('/v1/vault/credentials/:id', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.vault) return vaultUnavailable(c);

    try {
      await deps.vault.delete(principal.user.id, c.req.param('id') ?? '');
      return writeJSON(c, 200, { deleted: true });
    } catch (error) {
      return writeVaultError(c, error);
    }
  });
}

// --- tools ------------------------------------------------------------------

function registerToolRoutes(
  app: Hono<AppEnv>,
  deps: Dependencies,
  protect: ReturnType<typeof requireAuth>,
): void {
  const databaseUnavailable = (c: AppContext): Response =>
    writeError(c, 503, 'database_unavailable', 'The Chyme database is not configured.');

  const readLimited = async (c: AppContext, limit: number): Promise<string | Response> => {
    const declared = Number(c.req.header('Content-Length') ?? 0);
    if (declared > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    return text;
  };

  app.get('/v1/tools', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    try {
      const tools = await listTools(deps.database, principal.user.id);
      return writeJSON(c, 200, { tools });
    } catch {
      return writeError(c, 502, 'database_failed', 'The tools could not be read.');
    }
  });

  app.post('/v1/tools', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    const body = await readLimited(c, 256 << 10);
    if (body instanceof Response) return body;

    let payload: {
      name?: string;
      description?: string;
      parameters?: unknown;
      execution?: string;
      endpoint?: string;
      method?: string;
    };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      return writeError(c, 400, 'invalid_request', 'The request body is not valid JSON.');
    }

    const name = String(payload.name ?? '').trim();
    if (!name) {
      return writeError(c, 400, 'invalid_request', 'A tool needs a name.');
    }

    let execution = String(payload.execution ?? '').trim();
    if (!execution) execution = 'client';
    if (execution !== 'http' && execution !== 'client') {
      return writeError(
        c,
        400,
        'invalid_request',
        'A tool is either run by Chyme or by the client.',
      );
    }

    const endpoint = String(payload.endpoint ?? '').trim();
    if (execution === 'http') {
      try {
        safeEndpoint(endpoint);
      } catch (error) {
        return writeError(
          c,
          400,
          'invalid_request',
          error instanceof Error ? error.message : 'The tool endpoint is not reachable.',
        );
      }
    }

    let method = String(payload.method ?? '')
      .trim()
      .toUpperCase();
    if (!method) method = 'POST';

    try {
      const tool = await insertTool(deps.database, principal.user.id, {
        name,
        description: String(payload.description ?? ''),
        parameters: payload.parameters ?? {},
        execution,
        endpoint: endpoint || undefined,
        method,
      });
      return writeJSON(c, 201, { tool });
    } catch {
      // Go parity: a duplicate tool surfaces as a failed store (502).
      return writeError(c, 502, 'database_failed', 'The tool could not be stored.');
    }
  });

  app.delete('/v1/tools/:id', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    try {
      await deleteTool(deps.database, principal.user.id, c.req.param('id') ?? '');
      return writeJSON(c, 200, { deleted: true });
    } catch {
      return writeError(c, 502, 'database_failed', 'The tool could not be removed.');
    }
  });
}

// --- skills -----------------------------------------------------------------

function registerSkillRoutes(
  app: Hono<AppEnv>,
  deps: Dependencies,
  protect: ReturnType<typeof requireAuth>,
): void {
  const databaseUnavailable = (c: AppContext): Response =>
    writeError(c, 503, 'database_unavailable', 'The Chyme database is not configured.');

  const readLimited = async (c: AppContext, limit: number): Promise<string | Response> => {
    const declared = Number(c.req.header('Content-Length') ?? 0);
    if (declared > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > limit) {
      return writeError(c, 413, 'invalid_request', 'The request body is too large.');
    }
    return text;
  };

  app.get('/v1/skills', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    try {
      const skills = await listSkills(deps.database, principal.user.id);
      return writeJSON(c, 200, { skills });
    } catch {
      return writeError(c, 502, 'database_failed', 'The skills could not be read.');
    }
  });

  app.post('/v1/skills', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    const body = await readLimited(c, 256 << 10);
    if (body instanceof Response) return body;

    let payload: { name?: string; description?: string; instructions?: string };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      return writeError(c, 400, 'invalid_request', 'The request body is not valid JSON.');
    }

    const name = String(payload.name ?? '').trim();
    if (!name) {
      return writeError(c, 400, 'invalid_request', 'A skill needs a name.');
    }

    try {
      const skill = await insertSkill(deps.database, principal.user.id, {
        name,
        description: String(payload.description ?? ''),
        instructions: String(payload.instructions ?? ''),
      });
      return writeJSON(c, 201, { skill });
    } catch {
      // Go parity: a duplicate skill surfaces as a failed store (502).
      return writeError(c, 502, 'database_failed', 'The skill could not be stored.');
    }
  });

  app.delete('/v1/skills/:id', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) return databaseUnavailable(c);

    try {
      await deleteSkill(deps.database, principal.user.id, c.req.param('id') ?? '');
      return writeJSON(c, 200, { deleted: true });
    } catch {
      return writeError(c, 502, 'database_failed', 'The skill could not be removed.');
    }
  });
}

// --- insights -----------------------------------------------------------------

function registerInsightsRoute(
  app: Hono<AppEnv>,
  deps: Dependencies,
  protect: ReturnType<typeof requireAuth>,
): void {
  app.get('/v1/insights', protect, async (c) => {
    const principal = principalFrom(c);
    if (!principal) {
      return writeError(c, 401, 'missing_token', 'This request needs an Ace ID access token.');
    }
    if (!deps.database) {
      return writeError(c, 503, 'database_unavailable', 'The Chyme database is not configured.');
    }

    let days = 30;
    const raw = c.req.query('days');
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 365) {
        days = Math.trunc(parsed);
      }
    }

    try {
      const summary = await requestLogSummary(
        deps.database,
        principal.user.id,
        new Date(Date.now() - days * 86_400_000),
      );
      return writeJSON(c, 200, {
        usage: summary,
        days,
        is_estimate: true,
        notice:
          "Cost figures are estimates computed from the providers' published prices. They are not a bill.",
        pricing_verified_at: deps.pricing.verified_at,
      });
    } catch {
      return writeError(c, 502, 'database_failed', 'The usage could not be read.');
    }
  });
}
