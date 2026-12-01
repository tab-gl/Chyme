const PROVIDERS = [
  { id: "openai", display_name: "OpenAI", auth_scheme: "bearer" },
  { id: "gemini", display_name: "Google Gemini", auth_scheme: "api_key" },
  { id: "anthropic", display_name: "Anthropic", auth_scheme: "api_key" },
  { id: "groq", display_name: "Groq", auth_scheme: "bearer" },
  { id: "mistral", display_name: "Mistral", auth_scheme: "bearer" },
  { id: "openrouter", display_name: "OpenRouter", auth_scheme: "bearer" },
  { id: "cerebras", display_name: "Cerebras", auth_scheme: "bearer" },
  { id: "huggingface", display_name: "Hugging Face", auth_scheme: "bearer" },
];

const VERIFIED_AT = "2026-11-30T00:00:00Z";
const OPENAI_SOURCE = "https://developers.openai.com/api/docs/pricing";
const OPENAI_OVERVIEW_SOURCE = "https://openai.com/api/pricing/";
const GEMINI_SOURCE = "https://ai.google.dev/gemini-api/docs/pricing";

function price(provider, model, modality, input, output, cached, source, tier, note, from, until) {
  const item = {
    provider,
    model,
    modality,
    input_per_million_usd: input,
    output_per_million_usd: output,
    currency: "USD",
    source_url: source,
    verified_at: VERIFIED_AT,
    from: from || VERIFIED_AT,
  };
  if (cached) item.cached_input_per_million_usd = cached;
  if (tier) item.tier = tier;
  if (note) item.note = note;
  if (until) item.until = until;
  return item;
}

const MODELS = [
  price("openai", "gpt-6.2-astra", "text", 8, 40, 0.4, OPENAI_SOURCE, "frontier"),
  price("openai", "gpt-6.2-sol", "text", 2, 10, 0.1, OPENAI_SOURCE, "balanced"),
  price("openai", "gpt-6-astra", "text", 10, 50, 1, OPENAI_SOURCE, "frontier"),
  price("openai", "gpt-6.1-sol", "text", 2, 10, 0.1, OPENAI_SOURCE, "balanced"),
  price("openai", "gpt-6.1-terra", "text", 1, 5, 0.05, OPENAI_OVERVIEW_SOURCE, "balanced"),
  price("openai", "gpt-6-luna", "text", 0.1, 0.5, 0.01, OPENAI_OVERVIEW_SOURCE, "fast"),
  price("openai", "gpt-image-2.6-sunburst", "image", 8, 30, 2, OPENAI_SOURCE, "specialist"),
  price("openai", "gpt-image-2.6-sunburst", "text", 5, 0, 1.25, OPENAI_SOURCE, "specialist"),
  price("openai", "gpt-image-2.6-flare", "image", 8, 30, 2, OPENAI_SOURCE, "specialist"),
  price("openai", "gpt-image-2.6-flare", "text", 5, 0, 1.25, OPENAI_SOURCE, "specialist"),
  price("openai", "gpt-realtime-2.1", "audio", 32, 64, 0.4, OPENAI_SOURCE, "specialist"),
  price("openai", "gpt-realtime-2.1", "text", 4, 24, 0.4, OPENAI_SOURCE, "specialist"),
  price("openai", "gpt-realtime-2.1-mini", "audio", 10, 20, 0.3, OPENAI_SOURCE, "specialist"),
  price("openai", "gpt-realtime-2.1-mini", "text", 0.6, 2.4, 0.06, OPENAI_SOURCE, "specialist"),
  price("gemini", "gemini-4-carbon", "text", 4, 20, 0.2, GEMINI_SOURCE, "frontier", "Price doubled on December 1, 2026.", "2026-12-01T00:00:00Z"),
  price("gemini", "gemini-4-argon", "text", 4, 20, 0.2, GEMINI_SOURCE, "frontier", "Price doubled on December 1, 2026.", "2026-12-01T00:00:00Z"),
  price("gemini", "gemini-4-neon", "text", 3, 15, 0.15, GEMINI_SOURCE, "balanced"),
  price("gemini", "gemini-4-hydrogen", "text", 1.5, 7.5, 0.075, GEMINI_SOURCE, "balanced"),
  price("gemini", "gemini-3.8-flash", "text", 0.75, 3.75, 0.075, GEMINI_SOURCE, "fast", "Price doubles on January 1, 2027.", VERIFIED_AT, "2027-01-01T00:00:00Z"),
  price("gemini", "gemini-3.6-flash", "text", 0.75, 3.75, 0.075, GEMINI_SOURCE, "fast", "Price doubles on January 1, 2027.", VERIFIED_AT, "2027-01-01T00:00:00Z"),
  price("gemini", "gemini-3.5-flash-lite", "text", 0.3, 2.5, 0.03, GEMINI_SOURCE, "fast"),
  price("gemini", "gemini-3.1-flash-lite", "text", 0.25, 1.5, 0.025, GEMINI_SOURCE, "fast"),
];

const MODEL_NOTICE =
  "Prices are the providers' published rates, read from their pricing pages on the verification date. Any cost Chyme computes from them is an estimate, not a bill.";

let discoveryMemo = null;
let jwksMemo = null;

const ALLOWED_ALGORITHMS = new Set([
  "RS256", "RS384", "RS512",
  "PS256", "PS384", "PS512",
  "ES256", "ES384", "ES512",
  "EdDSA",
]);

function json(body, status, headers) {
  const resultHeaders = new Headers(headers || {});
  resultHeaders.set("Content-Type", "application/json; charset=utf-8");
  resultHeaders.set("Cache-Control", "no-store");
  resultHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(body), { status: status || 200, headers: resultHeaders });
}

function errorBody(code, message, requestId) {
  return { error: { code, message, request_id: requestId } };
}

function corsHeaders(request, env) {
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
    "Access-Control-Max-Age": "86400",
    "Access-Control-Expose-Headers": "X-Request-ID",
    "Vary": "Origin",
  });
  const origin = request.headers.get("Origin");
  const allowed = String(env.CHYME_ALLOWED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (origin && allowed.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  return headers;
}

function base64UrlBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJsonSegment(segment) {
  return JSON.parse(new TextDecoder().decode(base64UrlBytes(segment)));
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("identity_provider_unavailable");
  return response.json();
}

async function getDiscovery(env) {
  const issuer = String(env.ACE_ID_ISSUER || "").replace(/\/$/, "");
  if (!issuer) throw new Error("auth_not_configured");
  if (discoveryMemo && discoveryMemo.expiresAt > Date.now() && discoveryMemo.issuer === issuer) {
    return discoveryMemo.value;
  }
  const value = await fetchJson(issuer + "/.well-known/openid-configuration");
  if (value.issuer !== issuer || !value.jwks_uri) {
    throw new Error("invalid_identity_configuration");
  }
  discoveryMemo = { issuer, value, expiresAt: Date.now() + 300000 };
  return value;
}

async function getJwks(discovery, force) {
  if (!force && jwksMemo && jwksMemo.expiresAt > Date.now() && jwksMemo.url === discovery.jwks_uri) {
    return jwksMemo.value;
  }
  const value = await fetchJson(discovery.jwks_uri);
  if (!Array.isArray(value.keys)) throw new Error("invalid_identity_keys");
  jwksMemo = { url: discovery.jwks_uri, value, expiresAt: Date.now() + 300000 };
  return value;
}

function algorithmParameters(alg) {
  const suffix = alg.slice(-3);
  const hash = "SHA-" + suffix;
  if (alg.startsWith("RS")) {
    return {
      importAlgorithm: { name: "RSASSA-PKCS1-v1_5", hash },
      verifyAlgorithm: { name: "RSASSA-PKCS1-v1_5" },
    };
  }
  if (alg.startsWith("PS")) {
    return {
      importAlgorithm: { name: "RSA-PSS", hash },
      verifyAlgorithm: { name: "RSA-PSS", saltLength: Number(suffix) / 8 },
    };
  }
  if (alg.startsWith("ES")) {
    const curve = suffix === "256" ? "P-256" : suffix === "384" ? "P-384" : "P-521";
    return {
      importAlgorithm: { name: "ECDSA", namedCurve: curve },
      verifyAlgorithm: { name: "ECDSA", hash },
    };
  }
  if (alg === "EdDSA") {
    return {
      importAlgorithm: { name: "Ed25519" },
      verifyAlgorithm: { name: "Ed25519" },
    };
  }
  throw new Error("unsupported_token_algorithm");
}

function selectJwk(keys, kid, alg) {
  const candidates = keys.filter((key) =>
    (!key.use || key.use === "sig") &&
    (!key.alg || key.alg === alg) &&
    (!key.key_ops || key.key_ops.includes("verify"))
  );
  if (kid) return candidates.find((key) => key.kid === kid) || null;
  return candidates.length === 1 ? candidates[0] : null;
}

async function verifyJwt(token, env, discovery) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("invalid_token");
  const header = decodeJsonSegment(parts[0]);
  if (!header || !ALLOWED_ALGORITHMS.has(header.alg) || header.crit) {
    throw new Error("invalid_token");
  }

  let jwks = await getJwks(discovery, false);
  let jwk = selectJwk(jwks.keys, header.kid, header.alg);
  if (!jwk) {
    jwks = await getJwks(discovery, true);
    jwk = selectJwk(jwks.keys, header.kid, header.alg);
  }
  if (!jwk) throw new Error("invalid_token");

  const params = algorithmParameters(header.alg);
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    params.importAlgorithm,
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    params.verifyAlgorithm,
    key,
    base64UrlBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!valid) throw new Error("invalid_token");

  const claims = decodeJsonSegment(parts[1]);
  const issuer = String(env.ACE_ID_ISSUER || "").replace(/\/$/, "");
  const clientId = String(env.ACE_ID_CLIENT_ID || "").trim();
  const audiences = Array.isArray(claims.aud)
    ? claims.aud
    : typeof claims.aud === "string" ? [claims.aud] : [];
  const acceptedAudiences = String(env.ACE_ID_AUDIENCE || clientId)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (claims.iss !== issuer || !audiences.some((aud) => acceptedAudiences.includes(aud))) {
    throw new Error("invalid_token");
  }
  if (audiences.length > 1 && claims.azp !== clientId) {
    throw new Error("invalid_token");
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp < now - 60) {
    throw new Error("invalid_token");
  }
  if (typeof claims.nbf === "number" && claims.nbf > now + 60) {
    throw new Error("invalid_token");
  }
  if (typeof claims.iat === "number" && claims.iat > now + 60) {
    throw new Error("invalid_token");
  }
  if (typeof claims.sub !== "string" || !claims.sub.trim()) {
    throw new Error("invalid_token");
  }
  return claims;
}

async function resolveIdentity(token, env) {
  const clientId = String(env.ACE_ID_CLIENT_ID || "").trim();
  if (!clientId) throw new Error("auth_not_configured");
  const discovery = await getDiscovery(env);

  if (token.split(".").length === 3) {
    return verifyJwt(token, env, discovery);
  }

  if (!discovery.userinfo_endpoint) throw new Error("invalid_token");
  const response = await fetch(discovery.userinfo_endpoint, {
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + token,
    },
  });
  if (!response.ok) throw new Error("invalid_token");
  const claims = await response.json();
  if (typeof claims.sub !== "string" || !claims.sub.trim()) {
    throw new Error("invalid_token");
  }
  return claims;
}

function bearerToken(header) {
  const parts = String(header || "").trim().split(/\s+/, 2);
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer" || !parts[1].trim()) {
    return null;
  }
  return parts[1].trim();
}

async function ensureUser(identity, env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("database_not_configured");
  }
  const payload = {
    ace_id_sub: identity.sub,
    updated_at: new Date().toISOString(),
  };
  if (typeof identity.email === "string" && identity.email) payload.email = identity.email;
  if (typeof identity.name === "string" && identity.name) payload.display_name = identity.name;
  if (typeof identity.picture === "string" && identity.picture) payload.avatar_url = identity.picture;

  const url = new URL("/rest/v1/users?on_conflict=ace_id_sub", env.SUPABASE_URL);
  const response = await fetch(url.toString(), {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=representation",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("database_unavailable");
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows[0]) throw new Error("database_unavailable");
  return rows[0];
}

function scopesFrom(identity) {
  const value = identity.scope || identity.scp || [];
  if (Array.isArray(value)) return value.filter((scope) => typeof scope === "string");
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean);
  return [];
}

async function handleMe(request, env, requestId) {
  const token = bearerToken(request.headers.get("Authorization"));
  if (!token) {
    return { status: 401, body: errorBody("missing_token", "This request needs an Ace ID access token.", requestId) };
  }
  let identity;
  try {
    identity = await resolveIdentity(token, env);
  } catch (error) {
    const code = error instanceof Error ? error.message : "invalid_token";
    if (code === "auth_not_configured") {
      return { status: 503, body: errorBody("auth_not_configured", "Ace ID authentication is not configured on this deployment.", requestId) };
    }
    return { status: 401, body: errorBody("invalid_token", "The Ace ID access token was rejected.", requestId) };
  }

  let user;
  try {
    user = await ensureUser(identity, env);
  } catch (error) {
    const code = error instanceof Error ? error.message : "database_unavailable";
    const message = code === "database_not_configured"
      ? "The Chyme database is not configured."
      : "The Chyme account could not be prepared for this request.";
    return { status: 503, body: errorBody("identity_unavailable", message, requestId) };
  }

  const result = {
    user: {
      id: user.id,
      ...(user.email ? { email: user.email } : {}),
      ...(user.display_name ? { display_name: user.display_name } : {}),
      ...(user.avatar_url ? { avatar_url: user.avatar_url } : {}),
    },
    scopes: scopesFrom(identity),
  };
  if (typeof identity.exp === "number") {
    result.expires_at = new Date(identity.exp * 1000).toISOString();
  }
  return { status: 200, body: result };
}

function modelResponse() {
  return {
    providers: PROVIDERS,
    models: MODELS,
    pricing_catalog_version: "2026-11-30",
    pricing_verified_at: VERIFIED_AT,
    notice: MODEL_NOTICE,
  };
}

export default {
  async scheduled(controller, env) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      console.warn(JSON.stringify({ message: "Supabase keepalive skipped: service secret is not configured" }));
      return;
    }
    try {
      const url = new URL("/rest/v1/users?select=id&limit=1", env.SUPABASE_URL);
      const response = await fetch(url.toString(), {
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
          Accept: "application/json",
        },
      });
      if (!response.ok) {
        console.error(JSON.stringify({ message: "Supabase keepalive failed", status: response.status }));
        return;
      }
      console.log(JSON.stringify({ message: "Supabase keepalive succeeded", cron: controller.cron }));
    } catch (error) {
      console.error(JSON.stringify({
        message: "Supabase keepalive failed",
        error: error instanceof Error ? error.message : "unknown_error",
      }));
    }
  },
  async fetch(request, env) {
    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    const headers = corsHeaders(request, env);
    headers.set("X-Request-ID", requestId);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Frame-Options", "DENY");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    let status = 200;
    let body;

    try {
      if (request.method === "GET" && url.pathname === "/healthz") {
        body = { status: "ok" };
      } else if (request.method === "GET" && url.pathname === "/readyz") {
        body = { status: "ready" };
      } else if (request.method === "GET" && url.pathname === "/v1/health") {
        body = {
          status: "ok",
          service: "chyme-api",
          version: env.CHYME_VERSION || "dev",
          commit: env.CHYME_COMMIT || "unknown",
          time: new Date().toISOString(),
          environment: env.CHYME_ENV || "production",
          auth_mode: "ace-id",
        };
      } else if (request.method === "GET" && url.pathname === "/v1/version") {
        body = {
          service: "chyme-api",
          version: env.CHYME_VERSION || "dev",
          commit: env.CHYME_COMMIT || "unknown",
          build_date: env.CHYME_BUILD_DATE || "unknown",
        };
      } else if (request.method === "GET" && url.pathname === "/v1/models") {
        body = modelResponse();
      } else if (request.method === "GET" && url.pathname === "/v1/me") {
        const result = await handleMe(request, env, requestId);
        status = result.status;
        body = result.body;
      } else {
        status = request.method === "GET" ? 404 : 405;
        body = errorBody(
          status === 404 ? "not_found" : "method_not_allowed",
          status === 404
            ? "The requested resource does not exist."
            : "That method is not allowed on this resource.",
          requestId
        );
      }
    } catch (error) {
      status = 500;
      body = errorBody("internal_error", "The request could not be completed.", requestId);
      console.error(JSON.stringify({
        message: "request failed",
        request_id: requestId,
        path: url.pathname,
        error: error instanceof Error ? error.message : "unknown_error",
      }));
    }

    console.log(JSON.stringify({
      message: "request completed",
      request_id: requestId,
      method: request.method,
      path: url.pathname,
      status,
      duration_ms: Date.now() - startedAt,
    }));
    return json(body, status, headers);
  },
};
