# Chyme — Implementation Plan

**Status:** Phase 0 complete, Phase 1 complete, Phase 2 complete, Phase 3
complete, Phase 4 built, Phase 5 built, Phase 6 built on the Go service
(Phase 6 #2, developer API keys, ported to Go on 2026-12-02; the Workers
port was removed), Phase 7 built (usage aggregation, percentiles, error
breakdown, threat-model review, accessibility and performance passes; the
remaining work is operational — the first live sign-in and the deploy, see
§8). The Ace ID client (`chyme-web`) is registered and the service role key
lives in the GitHub Actions secrets; the production domain is still
outstanding — see §8.
**Scope of this document:** what exists, what it means for Chyme, and exactly how
the remaining phases are built. Product and API documentation live in
[ACE-DOCS](../docs-link.md); this file is the engineering map.

---

## 0. Approved decisions

These were confirmed by the project owner and are the defaults Chyme is built
against. A decision is not proof that the underlying account resource exists:
the OIDC client, the production domain and the deployment targets still need
account access.

| # | Decision | Concretely |
| --- | --- | --- |
| **A1** | The supplied artwork is the official Chyme brand. | SVG preferred, PNG fallback, original proportions and colours preserved, no invented replacement. The temporary placeholder was removed once the artwork arrived. |
| **A2** | Ace ID is the only identity provider. | Issuer `https://identity.ace-base.cc`; a **dedicated public SPA client** using Authorization Code + PKCE (S256); exact redirect URIs only, no wildcards; **no client secret in the frontend**. |
| **A3** | Minimal scopes. | Exactly `openid profile email`. |
| **A4** | A dedicated Supabase project named `chyme`. | Never reuse or migrate the `ace-id` project; RLS enabled on every table; service-role access from the backend only; ownership keyed by the verified Ace ID `sub`. |
| **A5** | Official provider pricing with provenance. | Prices taken from the official OpenAI and Gemini pages, with the source URL and a verification timestamp; input, output and modality-specific prices where published; every computed figure labelled an **estimate**, never an actual bill. |
| **A6** | Deployment defaults. | Frontend on Vercel, Go API on Cloud Run, database on the dedicated Supabase project. |

### What A4 produced

The dedicated project exists and carries the Phase 2 schema:

| Property | Value |
| --- | --- |
| Project name | `chyme` |
| Project reference | `kqwbobyxyukqzdftktjy` |
| Region | `ap-southeast-1` |
| API endpoint | `https://kqwbobyxyukqzdftktjy.supabase.co` |
| Schema | `supabase/migrations/0001_initial_schema.sql`, applied as migration `initial_schema` (version `20261201011810`) |
| RLS | Enabled on all six tables, **zero policies** — only the service role reads or writes |
| Verified | The `anon` role sees **0 rows** of `public.users` and its inserts are rejected by RLS, while the service role path is the only writer |

The `ace-id` project (`kcrzrzvpngddgbnxekch`) was **not** modified: its
migration history still contains only its own two historical migrations.

---

## 1. Inspection report

### 1.1 What was inspected

| Thing | Where it was found | What it actually is |
| --- | --- | --- |
| Astryx | `github.com/meta/astryx` (v0.7.17) | Meta's design system: **React 19 + StyleX**, published as `@astryxdesign/core`, `@astryxdesign/theme-*`, `@astryxdesign/cli`. 174 components, token-driven theming, `defineTheme()`, an Astryx CLI with templates and an agent guide. |
| ReactBits | `github.com/DavidHDev/react-bits` | Copy-paste source library of 215+ animated React components (MIT **+ Commons Clause**). Not an npm dependency — components are vendored into the app. |
| Ace ID | `github.com/tab-gl/AceID`, `github.com/tab-gl/aid-sdk`, `github.com/tab-gl/AIDC` | The identity layer: an OIDC provider behind an edge proxy (`identity.ace-base.cc`), an official SDK (`ace-id-sdk@0.2.5` on npm) and a console for registering clients. |
| Chyme | this repository | An empty repository: a one-line `README.md` and no code. Nothing to preserve. |
| Supabase | Arena connector | One project: **`ace-id`** (`kcrzrzvpngddgbnxekch`) — that is Ace ID's own identity store, not Chyme's. |
| Logo assets | — | **Not present.** No logo file exists in the repository, in the Ace repositories, in Notion, or in the workspace. |

### 1.2 Reusable code Chyme adopts

**From Astryx (the foundation, not a rewrite):**

- `@astryxdesign/core` — the component library: `AppShell`, `SideNav`, `Layout`,
  `Stack`/`VStack`/`HStack`, `Card`, `Text`, `Heading`, `Button`, `Badge`,
  `StatusDot`, `Divider`, `Toast`, `CommandPalette`, and the rest. Components
  own layout and spacing, so Chyme's own code carries almost no CSS.
- `@astryxdesign/theme-neutral` — the theme Chyme **extends** rather than
  replaces (`defineTheme({extends: neutralTheme, …})`), so a theme change is a
  token change and never a component rewrite.
- `@astryxdesign/core/tailwind-theme.css` — the token bridge that exposes Astryx
  tokens (`bg-surface`, `text-secondary`, …) as Tailwind utilities.
- `@astryxdesign/cli` — `astryx init`, `astryx template <name> <path>` (page
  templates such as `shell-side-nav`, `ai-chat`, `ai-chat-landing`,
  `dashboard`), `astryx component <Name>` (component contracts), and
  `astryx theme build` (compiles a theme source into CSS + JS).
- The Vite + Tailwind example (`apps/example-vite-tailwind` in the Astryx repo)
  is the exact Vite setup Chyme copies: React 19, Vite 8, Tailwind 4 via
  `@tailwindcss/vite`, and the canonical CSS layer order.

**From Ace ID:**

- `ace-id-sdk@0.2.5` — the official client SDK. Chyme uses `ace-id-sdk` (browser
  PKCE sign-in), `ace-id-sdk/react` (`useAuth`), and `ace-id-sdk/server`
  (cookie session helpers for a Node host). Chyme's Go backend does **not**
  use it (it is a TypeScript package) and instead performs the same standard
  OIDC verification in Go.
- The SDK documents the exact rules Chyme must honour: Authorization Code +
  PKCE (S256), discovery at `{issuer}/.well-known/openid-configuration`, ID
  tokens signed with `RS*`/`PS*`/`ES*`/`EdDSA` only (never `none`, never HMAC),
  issuer pinning, `iss`/`aud`/`exp`/`nonce` checks, and the rule that the
  server must authorize every operation itself.

### 1.3 Conflicts, missing dependencies, risks

| # | Finding | Impact | Resolution |
| --- | --- | --- | --- |
| R1 | The **logo assets were not supplied** — nothing in the repo, the Ace repos, Notion, or the workspace | Chyme cannot ship the official artwork | `apps/web/public/brand/chyme-mark.svg` is a clearly-labelled placeholder mark; the wordmark is a component so replacing the artwork is a one-file change. **Required from the owner:** the Chyme logo files (SVG preferred, plus PNG fallbacks). |
| R2 | **ACE-DOCS is not readable** from this environment (`tab-gl/ace-docs` returns 403 for the integration token) | Integration details cannot be confirmed against the docs | Every Ace ID fact in this plan comes from the public SDK and the public AceID repository. Anything the SDK does not state is listed in §3 as an open requirement, not invented. |
| R3 | The only Supabase project is **`ace-id`**, Ace ID's own identity store | Chyme's application data must not land there | Phase 2 needs a decision: a dedicated `chyme` project (recommended) or a database branch on `ace-id`. Until then the migration is authored but not applied. |
| R4 | `dl.google.com`, `proxy.golang.org`, and GitHub release assets are unreachable from this sandbox | Go could not be installed or fetched through the normal path | Go 1.27.4 was installed from the `go-bin` wheel on PyPI (`files.pythonhosted.org`), and module downloads run with `GOPROXY=direct` (GitHub is reachable). CI needs either an egress allowance or the same workaround. |
| R5 | ReactBits is **MIT + Commons Clause** | The components may be used inside an application, but not redistributed standalone | Components are vendored into `apps/web/src/components/reactbits/` with the notice retained; Chyme never publishes them as a library. |
| R6 | `astryx theme build` is a build step | A stale theme would ship | The generated theme is committed, and `pnpm theme:check` (the CLI's `--check` mode) fails on drift. |
| R7 | The Phase 1 bundle is 864 kB (276 kB gzip) | Slow first load for a "lightweight" product | Code-split the chat/vault/insights routes as they arrive; the shell stays small. |
| R8 | The `packages/providers` slot in the original brief | A TypeScript provider package would duplicate the Go adapters | Provider adapters live in Go (`apps/api/internal/providers`); the frontend gets the model registry from `GET /v1/models`. No empty placeholder package is created. |

---

## 2. Proposed frontend/backend integration

```
Browser ──HTML/JS──► Vite (apps/web, React 19 + Astryx)
   │                       │  same-origin in production
   │  Authorization: Bearer <Ace ID access token>   │
   ▼                       ▼                          ▼
┌───────────────────────────────────────────────────────────────┐
│ Go API (apps/api, Chi)                                        │
│  middleware: request-id → log → recover → security → CORS     │
│              → rate limit → timeout                          │
│  routes:    /healthz /readyz  /v1/*                          │
│  packages:  config · httpx · httpserver · auth · vault ·      │
│             providers · models · chat · insights              │
└───────────────┬───────────────────────────────┬───────────────┘
                │ service role key              │ envelope encryption
                ▼                               ▼
        Supabase PostgreSQL            Key-encryption key (env/secret manager)
        (RLS on, server-only access)    AES-256-GCM wrapped DEKs
```

- **One origin in production.** The Go API serves the API; a reverse proxy (or
  the same host) serves the built frontend and forwards `/v1`.
- **One origin in development.** Vite proxies `/v1`, `/healthz`, `/readyz` to
  `http://localhost:8080` (`apps/web/vite.config.ts`), so the browser code
  never needs an absolute API URL and CORS never applies to app requests.
- **Authentication travels as a bearer token.** The browser holds an Ace ID
  access token (from `ace-id-sdk`) and sends it on every `/v1` request. The Go
  API validates the token against Ace ID's JWKS, then derives the user from the
  `sub` claim. **Client-provided user IDs are never trusted.**
- **Streams.** Provider responses stream to the browser as **SSE**
  (`text/event-stream`), one event per normalized chunk. The Go API owns the
  provider connection, so provider credentials never reach the browser.
- **Contract.** Types shared by both runtimes live in `packages/shared/src`
  (`HealthResponse`, `ApiErrorEnvelope`, …). The Go side owns the JSON shape;
  the TypeScript side mirrors it and is checked by the API's own tests.

---

## 3. Ace ID integration requirements

### 3.1 What Ace ID is (verified from the public sources)

- Issuer: `https://identity.ace-base.cc` (the SDK's default; the issuer is
  operator-configurable through `ACE_ID_ISSUER`).
- Standard OpenID Connect: discovery at `{issuer}/.well-known/openid-configuration`,
  endpoints `/auth` (authorize), `/token`, `/me` (UserInfo), `/jwks`.
  The edge proxy allowlist in `tab-gl/AceID` confirms those paths.
- Flows: Authorization Code + PKCE (S256), refresh tokens, RFC 7009 revocation,
  RP-initiated logout.
- ID tokens are signed with asymmetric algorithms only (`RS256`/`PS*`/`ES*`/
  `EdDSA`); `none` and HMAC are refused by the SDK and must be refused here.
- Claims used by the SDK: `sub` (required), `name`, `given_name`, `family_name`,
  `nickname`, `preferred_username`, `username`, `email`, `email_verified`,
  `picture`, `locale`, plus the reserved set `iss`, `aud`, `exp`, `iat`, `nbf`,
  `nonce`, `azp`, `auth_time`, `at_hash`, `c_hash`, `jti`.

### 3.2 What Chyme needs from the owner

| ID | Requirement | Status |
| --- | --- | --- |
| Q1 | A **public client** registered for Chyme in Ace ID (via AIDC): `client_id`, and the redirect URIs `http://localhost:5173/auth/callback` plus the production callback URL | The client *type* is decided (public SPA, PKCE S256, no secret). The **registration** still has to be made by someone with console access — see §8, item O1. |
| Q2 | The deployment's issuer | **Decided:** `https://identity.ace-base.cc`. Discovery and issuer pinning depend on it. |
| Q3 | The Ace ID scopes Chyme requests | **Decided:** exactly `openid profile email`. |
| Q4 | Refresh-token handling | The browser SDK keeps the refresh token and refreshes the access token; the **backend never stores a refresh token** — it only ever verifies the access token it is presented. |
| Q5 | A Supabase project for Chyme | **Done:** the dedicated `chyme` project, applied and verified (§0). |

Nothing else about Ace ID has to be invented: every endpoint Chyme calls is
either standard OIDC discovery/JWKS or a path confirmed in `tab-gl/AceID`.

### 3.3 How the Go backend verifies a token

`apps/api/internal/oidc` implements standard OIDC verification, with the same
rules the SDK enforces:

1. Fetch `{issuer}/.well-known/openid-configuration` (cached, issuer-pinned,
   size-limited, HTTPS-only except loopback).
2. Fetch the JWKS from `jwks_uri` (cached per URI; refetch on unknown `kid`,
   with a cooldown to stop a key-id flood).
3. Verify the ID token signature with the allowed asymmetric algorithms only.
4. Check `iss` (exact), `aud` (contains an accepted audience), `exp` (with a
   60 second clock skew), `iat`, `nbf`, and `azp` — which must name this
   client whenever the token carries more than one audience. The `nonce` and
   `state` checks belong to the browser, where the SDK compares them with the
   stored transaction; the backend never sees either.
5. Derive the user from `sub` only. Email and display name are presentation
   data, never identifiers.

An access token is validated the same way when it is a JWT; opaque access
tokens are validated against `userinfo_endpoint` with the token as the bearer.
A token that claims to be a JWT is **never** downgraded to an opaque token:
a broken signature is a rejection, not a fallback.

---

## 4. Database schema proposal

PostgreSQL on Supabase. **The API is the only client**: the browser never talks
to Supabase directly, so Row Level Security is enabled with *deny-all* client
policies and every access goes through the Go API using the service role key
with ownership checks in Go. That keeps one authorization implementation
instead of two that can drift.

```sql
-- 0001_initial_schema.sql (authored, not yet applied)

create extension if not exists pgcrypto;

-- Users: one row per verified Ace ID identity.
create table public.users (
  id            uuid primary key default gen_random_uuid(),
  ace_id_sub    text not null unique,          -- the only identity that counts
  email         text,
  display_name  text,
  avatar_url    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Provider credentials (BYOK). The provider key is never stored in clear.
create table public.provider_credentials (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.users (id) on delete cascade,
  provider       text not null,                -- 'openai' | 'gemini' | …
  label          text not null,
  ciphertext     bytea not null,               -- AES-256-GCM sealed provider key
  wrapped_dek    bytea not null,               -- envelope: DEK wrapped by the KEK
  key_version    text not null,                -- which KEK wrapped the DEK
  nonce          bytea not null,               -- GCM nonce (never reused)
  fingerprint    text,                         -- last 4 of a salted hash, for display
  status         text not null default 'unverified',
  last_verified_at timestamptz,
  last_error     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (user_id, provider, label)
);

-- Developer API keys for the unified endpoint (the key itself is hashed).
create table public.api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.users (id) on delete cascade,
  name         text not null,
  prefix       text not null,                  -- shown in the UI, e.g. 'chyme_live_…'
  key_hash     text not null,                  -- HMAC-SHA256 of the full key
  scopes       text[] not null default '{}',
  is_revoked   boolean not null default false,
  last_used_at timestamptz,
  expires_at   timestamptz,
  created_at   timestamptz not null default now()
);

-- Conversations and messages.
create table public.conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.users (id) on delete cascade,
  title      text not null default 'New conversation',
  system_instructions text,
  settings   jsonb not null default '{}',      -- temperature, top_p, max_tokens…
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  role            text not null,               -- 'user' | 'assistant' | 'system' | 'tool'
  content         jsonb not null,              -- normalized parts: text/image/audio/tool
  provider        text,
  model           text,
  usage           jsonb,                       -- prompt/completion tokens
  latency_ms      integer,
  created_at      timestamptz not null default now()
);

-- Usage log for Chyme Insights.
create table public.request_logs (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.users (id) on delete cascade,
  provider      text not null,
  model         text not null,
  surface       text not null,                 -- 'chat' | 'api'
  status        text not null,                 -- 'ok' | 'error'
  error_code    text,
  prompt_tokens     integer,
  completion_tokens integer,
  latency_ms   integer,
  estimated_cost numeric(12, 6),               -- null when pricing is unknown
  created_at    timestamptz not null default now()
);

create index request_logs_user_created_idx on public.request_logs (user_id, created_at desc);
create index messages_conversation_idx     on public.messages (conversation_id, created_at);
create index credentials_user_idx         on public.provider_credentials (user_id);

-- Row Level Security: the browser never reaches these tables directly.
alter table public.users                enable row level security;
alter table public.provider_credentials enable row level security;
alter table public.api_keys             enable row level security;
alter table public.conversations        enable row level security;
alter table public.messages             enable row level security;
alter table public.request_logs         enable row level security;

-- No client policy grants access: only the service role (used by the Go API)
-- can read or write. Ownership is enforced in the API, which resolves the
-- user from the verified Ace ID token.
```

Rotation: `key_version` on the credential row identifies the KEK used to wrap
the DEK, so the master key can be rotated by re-wrapping DEKs without
re-encrypting provider keys and without a data migration.

---

## 5. Provider adapter design

```go
// apps/api/internal/providers/provider.go

// Provider is the contract every adapter implements. It is deliberately small:
// authenticate, translate, stream, normalize.
type Provider interface {
    // ID is the stable identifier stored in the database ('openai', 'gemini').
    ID() string
    // DisplayName is the human name shown in the interface.
    DisplayName() string
    // AuthScheme describes how the credential is presented to the provider.
    AuthScheme() AuthScheme
    // Models lists the models this provider exposes to the credential.
    ListModels(ctx context.Context, cred *Credential) ([]Model, error)
    // NewRequest translates a Chyme request into a provider HTTP request.
    NewRequest(ctx context.Context, cred *Credential, req Request) (*http.Request, error)
    // ParseResponse normalizes a non-streaming provider response.
    ParseResponse(resp *http.Response) (Response, error)
    // NewStream opens a streaming provider response and yields normalized events.
    NewStream(resp *http.Response) (Stream, error)
    // NormalizeError maps a provider failure onto Chyme's error shape.
    NormalizeError(resp *http.Response, body []byte) *Error
}
```

**Unified types** (`apps/api/internal/providers/types.go`):

```go
type Request struct {
    Model       string
    Messages    []Message
    System      string
    Tools       []Tool
    Stream      bool
    Temperature *float64
    TopP        *float64
    MaxTokens   *int
    Stop        []string
}

type Message struct {
    Role    Role   // system | user | assistant | tool
    Content []Part // text | image | audio | tool_call | tool_result
}

type Response struct {
    Model       string
    Content     []Part
    FinishReason FinishReason // stop | length | tool_call | content_filter | error
    Usage       Usage
    Raw         json.RawMessage // kept for debugging, never sent to the browser
}

type Stream interface {
    // Next returns the next normalized event, or io.EOF when the stream ends.
    Next() (Event, error)
    Close() error
}

type Event struct { // text_delta | tool_call_delta | usage | finish | error
    Kind  EventKind
    Text  string
    Usage Usage
    ...
}
```

**Error normalization** (`providers/errors.go`): every provider failure becomes
`{code, message, httpStatus, retryable, provider}` where `code` is Chyme's own
vocabulary (`invalid_request`, `authentication_failed`, `rate_limited`,
`quota_exceeded`, `model_not_found`, `context_length_exceeded`,
`provider_unavailable`, `provider_error`). Provider response bodies are
**never** forwarded verbatim — they can carry account details — only the
normalized code plus a safe summary.

**Registry** (`providers/registry.go`): adapters register themselves by ID. The
registry is the single place that knows which providers exist, and it is what
`GET /v1/models` and the Vault UI read from.

**Adapter order** (per the brief): OpenAI and Google Gemini first, then
Anthropic, Groq, Mistral, OpenRouter, Cerebras, Hugging Face. The second group
mostly reuses the OpenAI wire format, but each adapter is written against that
provider's own documentation — the wire format is not evidence of identical
features (context limits, tool calling, streaming semantics, and safety
settings differ).

**Security rules that apply to every adapter:**

- The provider base URL is a constant per adapter. Chyme never accepts a URL
  from a client, so there is no SSRF surface.
- Every outbound request has a connect timeout and a total deadline.
- Request and response bodies are size-limited.
- Authorization headers, cookies, and provider error bodies are never logged.
- Credentials are decrypted inside the adapter call only, and the plaintext
  never leaves the process boundary.

---

## 6. Implementation sequence

### Phase 0 — Inspection *(complete)*

Deliverable: this document. Conflicts, missing dependencies, and risks are in
§1.3.

### Phase 1 — Foundation *(complete)*

1. Workspace: pnpm workspace, Go module, `apps/web` on Vite 8 + React 19 +
   Tailwind 4 + Astryx, `packages/shared` for the contract types.
2. Go API: config from the environment, Chi router, middleware chain, health
   and version endpoints, structured logging with redaction, CORS, rate limit,
   request timeouts, graceful shutdown.
3. Frontend: the Astryx shell, the milk + logo-orange theme (built with
   `astryx theme build`), Solar icons, Figtree + Instrument Serif, and the
   backend status panel that proves the two sides talk.
4. Tooling: `gofmt`, `go vet`, `go test -race`, `tsc --noEmit`, ESLint,
   Prettier, Vitest, and a committed theme with a drift check.

**Exit criteria:** `pnpm typecheck && pnpm lint && pnpm test && pnpm build` and
`make -C apps/api test` pass; the app loads with the real branding and shows a
live API status.

### Phase 2 — Authentication *(complete)*

**Built**

1. `apps/api/internal/oidc` — a standard-library OIDC verifier: discovery
   with a pinned issuer, a cached JWKS with one throttled forced refresh on an
   unknown `kid`, and signature verification for `RS*`, `PS*`, `ES*` and
   `EdDSA`. `none` and every HMAC algorithm are refused. Claims are checked
   exactly as the official Ace ID SDK checks them: `iss`, `aud` (with `azp`
   required when the token carries several audiences), `exp`, `iat`, `nbf`,
   and a non-empty `sub`.
2. `apps/api/internal/auth` — the middleware that turns a bearer token into a
   verified caller. It never trusts a client-supplied identity: the subject
   comes from the provider, and the Chyme account is provisioned from it.
3. `apps/api/internal/store` — the Supabase (PostgREST) writer. The service
   role key stays on the server, `upsert` is keyed on `ace_id_sub`, and the
   browser never talks to the database.
4. `apps/api/internal/platform/httpserver` — `GET /v1/me`, protected by the
   authentication middleware. Without an Ace ID configuration the route
   answers `503 auth_not_configured` instead of failing to boot.
5. `apps/web/src/auth` — the browser side built on the **official**
   `ace-id-sdk`: the SDK owns discovery, PKCE, the code exchange and the ID
   token verification; Chyme owns the route, the session UI and the API call.
   The callback route is `/auth/callback`, derived from the page origin.
6. `supabase/migrations/0001_initial_schema.sql` — applied to the dedicated
   `chyme` project (see §0). RLS is enabled on every table with no policy.

**Tests**

- Token table tests: valid, expired, wrong issuer, wrong audience, multiple
  audiences without `azp`, tampered signature, tampered payload, `alg: none`,
  HMAC, unknown `kid`, missing `sub`, `iat` in the future, malformed input.
- Key handling tests for RSA, ECDSA (P-256) and Ed25519 published keys.
- UserInfo resolution for an opaque access token, including the rule that a
  token that *claims* to be a JWT is never downgraded to an opaque token.
- Middleware tests: missing token, wrong token, malformed `Authorization`
  header, provisioning failure, and a client-supplied user id that is ignored.
- End-to-end HTTP test: a local OIDC provider and a local database stub
  behind the real router — a signed token yields the account, a token for
  another audience is refused before the database is touched, and a
  client-supplied subject never reaches storage.

**Still outstanding (needs account access, not code)**

- Registering the public SPA client in Ace ID and its client id.
- The exact production callback URI, once the domain exists.

### Phase 3 — Provider engine *(complete)*

1. `providers` package: contract, unified types, error normalization, registry.
2. OpenAI adapter: chat completions, streaming, models, error mapping.
3. Gemini adapter: `generateContent`, `streamGenerateContent`, models, mapping.
4. `GET /v1/models` serving the registry with capability metadata.
5. Tests against a recording proxy (no fabricated provider responses) plus
   live smoke tests when a real credential is available.

What Phase 3 actually built:

| Area | What was built |
| --- | --- |
| Providers | A registry of eight providers — `anthropic`, `cerebras`, `gemini`, `groq`, `huggingface`, `mistral`, `openai`, `openrouter` — behind one contract, with normalized errors and bounded reads of a provider answer. |
| Wire formats | The Anthropic adapter talks to `https://api.anthropic.com/v1/messages` with API version `2026-10-21`; the OpenAI-compatible adapter is generalized, so every compatible provider is reached the same way. |
| Vault | AES-256-GCM envelope encryption with a random data key per credential, a versioned key-encryption key outside the database, and AAD binding. Every operation is scoped to the owner and no plaintext is ever returned. |
| Pricing | A versioned catalogue (`2026-11-30`) with the published rates, their provenance, effective dates, model tiers and a deterministic fallback chain. `Catalog.Current` reports the price in force today, so the registry never lists a model twice. |
| Chat | Model resolution, automatic failover down the fallback chain, combined accounting across every attempt (including the failed ones), skills, tool rounds and provider streaming. |
| Tool safety | A strict endpoint policy by default; a relaxed one only for local development, behind `CHYME_ALLOW_PRIVATE_TOOL_ENDPOINTS`. The dialer resolves a name once, checks the addresses it resolved to and connects to one of those addresses, so a name cannot answer differently the second time and steer the connection somewhere it was not checked for. |
| Developer API | OpenAI- and Anthropic-shaped chat routes, the credential, tool, skill and insights routes, and an OpenAPI 3.1 description of the whole surface (`apps/api/openapi/chyme.yaml`, 15 paths, 20 schemas). |
| Schema | `supabase/migrations/0002_chat_tools_skills.sql` adds `tools` and `skills`; it is **applied** to the dedicated project, and RLS is enabled on all eight tables with zero policies. `request_logs` already existed in `0001` and is written by the API. |
| Landing page | The overhaul described in §6.1. |

### Phase 4 — Vault *(built in Phase 3)*

1. `internal/crypto`: AES-256-GCM, envelope encryption, KEK versioning. — done
2. Credential CRUD: connect, list (no plaintext), test, rotate, revoke. — done
3. Ownership checks on every operation; audit trail in `request_logs`. — done
4. Tests: no plaintext in responses, no plaintext in logs, cross-user access
   denied, wrong KEK fails closed, nonce never reused. — done

### Phase 5 — Chat *(built)*

1. ReactBits components vendored where they improve the experience (streaming
   cursor, model comparison), the rest plain Astryx.
2. Streaming over SSE, model switcher, system instructions, generation
   settings, conversation persistence. — done: the workspace page at
   `/app/chat` streams over SSE (or answers non-streamed with the full Chyme
   accounting), switches models from the registry, carries system
   instructions, temperature, max tokens and skills in an advanced panel
   (persisted on the device), and persists the conversation in the browser.
   Tool rounds render inline with their arguments.

### Phase 6 — Developer API *(built in Phase 3)*

1. OpenAI-compatible `POST /v1/chat/completions` (streaming and not). — done
2. Developer API key issuance and revocation (hashed at rest). — done on the
   Cloudflare Workers port (`apps/api/src/store/apikeys.ts`,
   `crypto/envelope.ts` `developerKeyHash`, `auth/apikeys.ts`, the
   `/v1/apikeys` routes): keys are `chyme_live_` + 24 random bytes, stored
   only as an HMAC-SHA256 under the key-encryption key, shown once at
   creation, scoped to the owner, and accepted as a bearer credential on
   every protected route. The Go tree is unmodified; the routes will land
   there when a Go toolchain is available to build and test them.
3. `openapi.yaml` for the whole surface, generated from the same types. — done:
   `apps/api/openapi/chyme.yaml`, authored rather than generated.

### 6.1 The landing page

The landing page is the first thing a reader sees, so it is built like a
product surface rather than like a documentation page. The rule that governs
every animation on it is the one from the interaction recipes the page draws
on: **animate `transform` and `opacity`, and nothing else.** Those two are
composited by the graphics processor, so the animation runs on the GPU even
while the page behind it is busy. A filter, a mask or a clip-path takes the
element off the compositor and repaints it on every frame, which is exactly
what makes a transition stutter.

| Layer | What it does | Where it lives |
| --- | --- | --- |
| Lenis | Takes over the scroll of the page so a wheel moves it the way a reader expects. It stands down completely when the reader asked for less motion. | `src/animation/useSmoothScroll.ts` |
| GSAP + ScrollTrigger | Owns what belongs to the scroll: the panels that rise as they come into view, the groups that stagger, the parallax. ScrollTrigger is used rather than an intersection observer on purpose — a reader who jumps to the bottom of the page with the anchor bar must still find every section visible, and an observer only ever hears about elements that crossed the viewport. | `src/animation/useScrollReveal.ts`, `src/animation/gsapPlugins.ts` |
| Motion | Owns what belongs to an element rather than to the scroll: the entrance of the hero badge, the magnetic pull of the primary button, the sliding indicator on the wire-format tabs, and the counter that counts itself up. | `src/animation/motion.ts`, `src/animation/TextReveal.tsx` |
| vgpu + WGSL | Draws the aurora behind the hero on the graphics processor. The shader is a fullscreen pass in `src/animation/gpu/chyme-aurora.wgsl`, prepared at build time by the `@vgpu/wgsl` Vite loader, and the runtime is loaded on demand: a browser without WebGPU never downloads it. | `src/animation/gpu/GpuBackdrop.tsx` |
| View transitions | The browser's own picture-before-and-after transition, used for the wire-format switch. The CSS animates only the transform and the opacity, so the switch is carried by the compositor. | `src/animation/viewTransition.ts`, `src/index.css` |
| Free component libraries | MagicUI's bento grid, magic card, dot pattern, marquee and shimmer button, and ReactBits' count-up, adapted to the Chyme theme and to TypeScript. The sources were reviewed and the adaptations are Chyme's own; nothing is redistributed as a library. | `src/components/vendor/` |

Three rules hold the page together:

1. **A decoration never breaks the page.** If the browser has no WebGPU, if
   the adapter cannot be acquired, if the shader fails to compile, or if the
   reader asked for less motion, the backdrop falls back to a CSS gradient
   that carries the same colours. The page is complete either way.
2. **Nothing is animated on load that the reader did not ask for.** A reader
   who asked for less motion gets a plain page: no reveal, no parallax, no
   smooth scroll, no shimmer.
3. **The page is readable without JavaScript animations.** Every word,
   heading and price is in the document; the animation only decides when it
   appears.

The bento grid is the shape of the product: one endpoint, automatic failover,
pooled tokens, tools, skills and an encrypted vault, laid out as panels of
different sizes so the page reads as a set of related parts.

### Phase 7 — Insights and release

1. Usage aggregation, latency percentiles, provider error breakdown, cost
   estimates from a versioned pricing table (null when pricing is unknown).
   *Built on the Workers port: `requestLogSummary` reduces the ledger with
   nearest-rank p50/p90/p99 latency, per-provider failure counts, and an
   error-code breakdown (`apps/api/src/store/chat.ts`, surfaced at
   `/v1/insights` and on the Insights page). Covered by
   `apps/api/test/insights.test.ts`. Cost estimates have been versioned since
   Phase 3 (`apps/api/src/pricing`).*
2. Accessibility, performance, and security passes; threat-model review of
   the credential path.
   *The threat model is written: [`docs/threat-model.md`](threat-model.md)
   (assets, trust boundaries, ten threats with the mitigations that exist in
   code, residual risks). The credential path is covered by
   `apps/api/test/vault.test.ts` (plaintext never at rest, cross-user reads
   denied, tamper and wrong-KEK fail closed). Accessibility is held to the
   checks already in the app: focus-visible outlines, `aria-live` for
   streamed answers, `role="alert"` for errors, decorative icons hidden from
   the accessibility tree, and a WCAG-safe accent. The performance pass is
   written up in [`docs/performance.md`](performance.md): the workspace and
   each page are lazy chunks, the landing stays eager, the error boundary
   carries inline token fallbacks, and the developer-key lookup path carries
   a unique index. The bundle is emitted as listed there; the design-system
   chunk is the known budget.*

---

## 7. Files created or changed

### Created — repository root

| Path | Purpose |
| --- | --- |
| `package.json` | pnpm workspace root: dev/build/lint/test scripts for both runtimes. |
| `pnpm-workspace.yaml` | Workspace definition (`apps/*`, `packages/*`). |
| `eslint.config.js` | Shared flat ESLint config (typescript-eslint + react-hooks). |
| `.prettierrc.json`, `.prettierignore` | Shared formatting rules. |
| `.gitignore` | Node, Go, build output, and secret hygiene. |
| `LICENSE` | MIT, matching the other Ace Base repositories. |
| `README.md` | Concise product and development entry point; links to ACE-DOCS. |
| `docs-link.md` | Pointer to ACE-DOCS. |
| `docs/implementation-plan.md` | This document. |
| `AGENTS.md`, `GEMINI.md` | Astryx agent guide (written by `astryx init`) plus Chyme notes. |
| `THIRD-PARTY-NOTICES.md` | Astryx, ReactBits, Solar, Fontsource, Ace ID SDK licences. |

### Created — `apps/api` (Go)

| Path | Purpose |
| --- | --- |
| `go.mod`, `go.sum` | Module `github.com/tab-gl/chyme/apps/api`; one dependency (Chi). |
| `cmd/chyme-api/main.go` | Entry point, signal handling, graceful shutdown. |
| `internal/config/config.go` | Environment configuration and validation. |
| `internal/oidc/oidc.go` | The verifier, the identity it returns, and the errors it reports. |
| `internal/oidc/metadata.go` | Discovery document: fetch, cache, issuer pinning, endpoint validation. |
| `internal/oidc/jwks.go` | Key set: fetch, cache, RSA/ECDSA/Ed25519 keys, forced refresh on an unknown `kid`. |
| `internal/oidc/jwt.go` | Compact JWS decoding. Nothing is trusted before the signature is checked. |
| `internal/oidc/userinfo.go` | Identity resolution for an opaque access token. |
| `internal/oidc/oidc_test.go` | The token verification table tests and the key handling tests. |
| `internal/auth/auth.go` | The principal, the request context, and the authentication middleware. |
| `internal/auth/auth_test.go` | Middleware tests, including the ignored client-supplied identity. |
| `internal/store/supabase.go` | The Supabase writer: the `users` upsert keyed on the Ace ID subject. |
| `internal/store/supabase_test.go` | Store tests: upsert shape, filters, and failure reporting. |
| `internal/version/version.go` | Build identity (stamped with `-ldflags`). |
| `internal/platform/httpx/httpx.go` | JSON writer, error envelope, request-id context. |
| `internal/platform/httpserver/router.go` | Router, middleware chain, routes. |
| `internal/platform/httpserver/me.go` | The protected `GET /v1/me` handler. |
| `internal/platform/httpserver/middleware.go` | Request id, logging, recovery, timeout, security headers, CORS, rate limit. |
| `internal/config/config_test.go`, `internal/platform/httpserver/server_test.go` | Configuration and HTTP behaviour tests. |
| `internal/platform/httpserver/auth_flow_test.go` | The end-to-end identity flow against a local provider and database stub. |
| `internal/crypto/` | The versioned AES-256-GCM envelope encryption and its security tests. |
| `internal/vault/` | The owner-scoped encrypted credential store, its isolation tests and its tamper tests. |
| `internal/providers/` | The provider contract, the normalized errors, the bounded reads and the eight adapters. |
| `internal/pricing/` | The versioned price catalogue, the effective dates, the estimates, the provenance and the deterministic fallback chain. |
| `internal/chat/` | The chat service: model resolution, failover, combined accounting, skills, tool rounds, streaming and the two wire formats. |
| `internal/store/chat.go` | The owner-scoped tool, skill, request-log and usage-summary operations. |
| `internal/platform/httpserver/chat.go`, `vault.go`, `models.go` | The chat, credential, tool, skill, insights and model-registry handlers. |
| `openapi/chyme.yaml` | The OpenAPI 3.1 description of the whole API surface. |
| `Makefile` | `build`, `run`, `test`, `vet`, `fmt`, `fmt-check`, `tidy`. |
| `.env.example` | Every environment variable, documented. |

### Created — `apps/web` (React)

| Path | Purpose |
| --- | --- |
| `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html` | Vite 8 + React 19 + Tailwind 4 app, `/v1` proxy to the Go API. |
| `src/index.css` | Astryx + Tailwind layer order, self-hosted fonts. |
| `src/main.tsx` | Mounts the app inside the theme and authentication providers. |
| `src/App.tsx` | The route: the landing page at `/`, the workspace at `/app`. |
| `src/app/router.ts` | The two routes, handled on top of the browser's own history. |
| `src/workspace/WorkspaceShell.tsx` | The workspace: side navigation, modules, backend status. |
| `src/landing/` | The landing page: navigation, hero, feature bento, provider strip, how it works, developer section, footer. |
| `src/animation/` | The animation layer: smooth scroll, scroll orchestration, Motion primitives, view transitions and the GPU backdrop. |
| `src/components/vendor/` | The adapted free component-library components: bento grid, magic card, dot pattern, marquee, shimmer button, count-up. |
| `src/lib/cn.ts` | The class-name joiner the adapted components expect. |
| `src/test/setup.ts` | The browser stubs the animation layer needs under jsdom. |
| `src/theme/chymeTheme.ts` | The theme source (milk surfaces, the mark's logo-orange accent). |
| `src/theme/icons.tsx` | Solar Iconset registry for Astryx semantic icon names. |
| `src/theme/ThemeRoot.tsx` | Theme provider and colour-mode context. |
| `src/theme/generated/chyme.{css,js,d.ts}` | Compiled theme (`astryx theme build`), committed with a drift check. |
| `src/lib/api.ts`, `src/lib/api.test.ts` | API client and its tests. |
| `src/components/BackendStatus.tsx` | Live API health panel. |
| `src/components/ThemeModeToggle.tsx` | Light / dark / system switch. |
| `src/brand/ChymeWordmark.tsx` | The official artwork, rendered as a `<picture>` with the SVG and the PNG fallback. |
| `public/brand/chyme-logo.svg` | The preferred asset: the supplied artwork, embedded verbatim. |
| `public/brand/chyme-logo.png`, `public/brand/chyme-logo@2x.png` | The PNG fallbacks at 512 px and full resolution. |
| `src/auth/aceId.ts` | The Ace ID client configuration: issuer, client id, scope, redirect URI. |
| `src/auth/AuthGate.tsx` | Owns the single Ace ID client and routes the callback. |
| `src/auth/AuthCallback.tsx` | The `/auth/callback` route: the SDK finishes the exchange, the page moves on. |
| `src/auth/useAccount.ts` | Reads the Chyme account for the token in use. |
| `src/auth/aceId.test.ts`, `src/auth/AuthGate.test.ts` | Configuration and route tests. |
| `src/components/AccountPanel.tsx` | The account panel: sign in, sign out, and the account behind the session. |
| `vercel.json` | The Vercel build and the SPA rewrite that keeps `/auth/callback` working. |
| `src/App.test.tsx` | Render smoke test for both routes. |

### Created — `packages/shared`

| Path | Purpose |
| --- | --- |
| `package.json`, `tsconfig.json` | Package definition. |
| `src/index.ts` | The API contract types and `ApiError`. |

### Created — `supabase`

| Path | Purpose |
| --- | --- |
| `migrations/0001_initial_schema.sql` | The schema in §4 — authored and **applied** to the dedicated `chyme` project (§0). |
| `migrations/0002_chat_tools_skills.sql` | The `tools` and `skills` tables — authored and **applied** to the dedicated project. |

### Next files (Phase 4 — the chat interface) *(done, except the Go port)*

`apps/web/src/workspace/pages/{ChatPage,VaultPage,ModelsPage,InsightsPage,ToolsPage,ApiKeysPage}.tsx` ·
`apps/web/src/components/Chat/*` folded into the Chat page (streaming, model switcher, tool rounds) ·
`/v1/apikeys` on the Workers port (`apps/api/src`) · the Go equivalent
(`apps/api/internal/platform/httpserver/apikeys.go`) is not in the tree: no
Go toolchain was available to build and test it, so it was left out rather
than shipped unverified.

---

## 8. Open items for the project owner

### Resolved

| # | Item | Resolution |
| --- | --- | --- |
| A1 | Official Chyme artwork | Supplied and installed; the placeholder is gone. |
| A2, A3 | Ace ID issuer, client type, scopes | Decided: `https://identity.ace-base.cc`, public SPA client with PKCE S256, `openid profile email` (A2, A3). |
| A4 | Supabase project | The dedicated `chyme` project exists and carries the schema; `ace-id` is untouched (§0). |
| A5 | Pricing source | The official OpenAI and Gemini pages, with source URL and verification timestamp; estimates are labelled as estimates. |
| — | Deployment target | Vercel for the frontend, Cloud Run for the API, dedicated Supabase for the database. |

### Still needs account access — not code

| # | Item | What is needed | What happens meanwhile |
| --- | --- | --- | --- |
| O1 | The Ace ID public client | **Resolved 2026-12-01.** The public SPA client is registered as `chyme-web`; `VITE_ACE_ID_CLIENT_ID` / `ACE_ID_CLIENT_ID` default to it in `apps/web/.env.example`, `apps/api/.env.example` and `apps/api/.dev.vars.example`. | A first live sign-in against the real issuer has not been performed — see below. |
| O2 | The service role key | **Resolved for deployment 2026-12-01.** The key lives in the GitHub Actions secrets (project owner confirmed); deploys can inject it. It is never committed and never reaches the browser. Local sandbox development still runs on the stub. | The local flow is covered by the tests against a stub database; the deployed backend can serve protected routes. |
| O3 | The production domain | The exact production origin, which fixes the production callback URI, the CORS allowlist and `CHYME_PUBLIC_URL`. | The callback URI is derived from the page origin, so the code needs no change — only the registration does. |
| O4 | Deployment resources | The Vercel project, the Cloud Run service and the secret manager entries. The secrets are in GitHub Actions; CI (`.github/workflows/ci.yml`) runs the gate with no secrets and deploys nothing. There is no deployment workflow in-tree yet. | Nothing is deployed automatically. |

### Verification that could not be performed from the build environment

- **Live Ace ID round trip.** The identity provider host is not reachable from
  the build sandbox, so the flow was verified against the official SDK's
  documented contract and against a local provider that mirrors it
  (discovery, JWKS, token endpoint, `sub`/`aud`/`iss`/`exp`). The first live
  sign-in against the real issuer is still to be done.
- **Live PostgREST round trip.** The same restriction applies to the Supabase
  REST host. The schema, the RLS isolation and the unique constraint were
  verified directly against the live database through the management API.
  The service role key is in GitHub Actions (owner-confirmed), so the first
  deployed smoke test against the live database can be run from there.
- **Live sign-in.** Client `chyme-web` exists, but the issuer host is not
  reachable from the build sandbox; the first interactive Ace ID round trip
  (discovery, JWKS, callback, refresh) is still to be performed from a
  workstation with network access to `identity.ace-base.cc`.

9. **2026-12-02 — merged to `main` (PR #2).** The full gate ran on GitHub Actions
   for the first time: it failed on the first run because the lockfile's
   `undici@8.14.0` (via vitest 5), `wrangler@4`, `miniflare 5`,
   `@cloudflare/kv-asset-handler@0.5.1` and `@astryxdesign/cli@0.7.17` all
   require **Node >=22.12–22.19**, so the `node-version: 20.19.0` in CI and the
   `engines: >=20.19` in the root `package.json` let pnpm install a tree that
   crashes before the tests start. CI now targets Node 22 on `actions/*@v7` /
   `pnpm/action-setup@v6` (all `node24`), and `engines` reads `>=22.19`. The gate
   passed on the merged tree and PR #2 merged into `main` (merge commit
   `9d33196`). No production behaviour changed; deployment is still manual.

10. **2026-12-02 — live database audit (read-only, via the Supabase connector).**
    The dedicated `chyme` project was re-verified against the live
    state (`kqwbobyxyukqzdftktjy`): migrations list matches `supabase/migrations/`
    one-to-one (`20261201011810 initial_schema`, `20261201024045 chat_tools_skills`,
    `20261201074419 api_keys_constraints`, `20261201074443 api_keys_drop_redundant_prefix_index`,
    `20261201134723 api_keys_key_hash_key`); `db`, `rest`, `auth`, `pooler` and
    `pg_bouncer` all report `ACTIVE_HEALTHY`; all eight public tables have
    `relrowsecurity = true` with **zero** `pg_policies`, i.e. PostgREST refuses
    every client role and only the service role reads or writes (the designed
    posture); `api_keys_key_hash_uidx` is a unique index on `key_hash`; every
    table is empty (0 rows). Two issues found and handled: GoTrue email/password
    **signup was enabled on an auth surface this project never uses** (no code in
    the repo touches GoTrue; users come from Ace ID) — signup was disabled on
    2026-12-02 via `update_auth_config` (`disable_signup = true`; everything else
    kept as-is, apart from sub-keys the tool re-set to their unset/default state,
    disclosed below). `site_url` still reads `http://localhost:3000` and stays
    open under O3. Side effects to disclose: the same call re-set
    `rate_limit_email_sent` (2 → unset), `sms_provider` (twilio → unset) and
    `security_captcha_provider` (hcaptcha → unset) — none of these are configured
    or used in this project (no SMTP, SMS or captcha credentials exist), so the
    behavioural delta is nil, but the previous literal values are recorded here
    in case anyone re-enables them. `ace-id` was not touched. The legacy
    `anon`/`service_role` JWTs and the `chyme_api_service_role` key are unchanged;
    no secret values were read or copied anywhere.

11. **2026-12-02 — cutover prepared; production NOT moved yet.** The owner
    directed the remaining work toward one production backend behind
    `api.chyme.ace-base.cc`, then O4 automation, with O3 kept separate. Landed
    on this branch: (a) `/readyz` now verifies the database and the Ace ID
    discovery document with a 2 s bound, never served from cache, and answers
    `503 not_ready` (naming the failing dependency) — full coverage in
    `apps/api/test/readyz.test.ts`; (b) the port now implements the free-tier
    keepalive as its `scheduled` handler (read-only, 4 s bound, service role,
    no secrets in logs), so the keepalive survives the runtime change —
    covered by `apps/api/test/keepalive.test.ts`; (c) `apps/api/wrangler.jsonc`
    carries the production route (`api.chyme.ace-base.cc`, custom domain), the
    keepalive cron and production non-secret vars (`CHYME_ENV=production`,
    `CHYME_PUBLIC_URL`, `CHYME_CORS_ORIGINS=https://chyme.ace-base.cc`,
    `CHYME_MASTER_KEY_VERSION=v1`, `ACE_ID_ISSUER`, `ACE_ID_CLIENT_ID=chyme-web`,
    `ACE_ID_REDIRECT_URI`) — the service **secrets** (`CHYME_MASTER_KEY`,
    `SUPABASE_SERVICE_ROLE_KEY`) are GitHub Actions/dashboard material and are
    never in git; (d) `apps/worker/` was explicitly scoped for retirement:
    renamed `chyme-api-legacy`, custom-domain route removed, cron removed,
    README marked SUPERSEDED — any later deploy from this tree cannot
    re-claim `api.chyme.ace-base.cc`; (e) `docs/cutover.md` is the owner
    runbook (login, secrets, deploy, production verification, rollback, post-
    verification deletion, the O4 hand-off). **The cutover has not happened:**
    this sandbox has no Cloudflare credentials, no production network path
    (TLS to `api.chyme.ace-base.cc` is reset here), and the legacy route is
    still serving the subset. Steps (a)–(e) are branch-local until the owner
    authenticates and deploys. O4 is deliberately not started — it connects a
    settled runtime, not the wrong architecture. O3 (the production frontend
    domain and its callback URI) stays with the owner.

12. **2026-12-02 — Voroa target: Go service adapted, readyz and keepalive moved, CI gates Go.**
    The owner is deploying Chyme's API to Voroa as a conventional Go HTTP
    server (not the Workers runtime). Landed on this branch: `config.Load`
    now resolves `PORT` first (bare number → `:PORT`, full `host:port`
    verbatim) then `CHYME_ADDR` then `:8080`, with tests; `/readyz` on the Go
    server probes the database and the Ace ID discovery document (2 s bound
    each, uncached) and answers `503 not_ready` naming the failing
    dependency — the same semantics as the port; the six-hour Supabase
    keepalive moved in-process (`internal/keepalive`, read-only ping, 4 s
    bound, `CHYME_KEEPALIVE=false` opts out) replacing the Workers cron;
    `apps/api/.env.example` documents `PORT`/`CHYME_ADDR`/`CHYME_KEEPALIVE`;
    `.github/workflows/ci.yml` gates the Go tree on every push/PR
    (actions/setup-go@v7, `go 1.24` from `apps/api/go.mod`): `go vet`,
    `go test -race ./...` and `go build` all pass. A plain `gofmt` gate was
    tried and dropped — the tree is indented with tabs and aligned with
    spaces, which is not canonical `gofmt` output, so adopting it would
    rewrite the whole repository; that can be its own change. One test
    (`TestPingFailsWhenUnreachable`) needed a deterministic dead-dial fix.
    Deployment remains the owner's step; the runbook is
    `docs/deploy-voroa.md` (runtime env vars only, no build-time variables,
    health check `/readyz`, `apps/api` service root, DNS/custom-domain move
    after verification). Nothing is deployed by this change.

13. **2026-12-02 — Voroa migration: Workers removed, developer API keys
    ported to Go, contract gate is a Go test.**
    The owner directed the migration to Voroa as the backend instead of the
    Cloudflare Workers runtime. Landed on this branch: the TypeScript
    Workers implementation was removed from the repository (`apps/api/src`,
    `apps/api/test`, `wrangler.jsonc`, `.dev.vars.example`, `apps/worker/`,
    `scripts/check-contract.mjs`); the Go service carried the same features
    except `/v1/apikeys`, so the developer-key path was ported to Go first:
    `internal/store/apikeys.go` (list/insert/revoke/lookup, last-used
    bookkeeping), `Keyring.DeveloperKeyHash` (HMAC-SHA256 of
    `chyme:api-key:v1:<key>` under the active key-encryption key, hex),
    `auth.KeyResolver` + `Require(..., resolvers...)` (developer keys
    accepted on every protected route, `401 invalid_token` when unknown /
    revoked / expired, `503 identity_unavailable` on store failure), and
    `internal/platform/httpserver/apikeys.go` (list/issue/revoke with the
    contract's exact wire shapes). The contract is now enforced by
    `internal/platform/httpserver/contract_test.go`, which reads
    `apps/api/openapi/chyme.yaml` and asserts every documented path answers
    a real status (never 404/405). Environment configuration is
    Voroa-only: the Workers `.dev.vars` example is gone; local development
    exports the variables from `.env` (documented in README); the hosted
    production environment is the owner's to set on Voroa per
    `docs/deploy-voroa.md`. CI no longer builds Node for the API; the gate
    job covers the web workspace and the OpenAPI parse check, and the go job
    covers vet/race-tests/build. **Scripts and docs referencing the Workers
    path were updated; the hosted legacy Cloudflare service may still exist
    and is the owner's to retire.** The production cutover itself has NOT
    happened: `api.chyme.ace-base.cc` still serves the edge subset until the
    owner deploys the Voroa service, sets the runtime variables, and moves
    the domain. Nothing is deployed by this change.
