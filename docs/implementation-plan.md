# Chyme — Implementation Plan

**Status:** Phase 0 complete, Phase 1 in progress.
**Scope of this document:** what exists, what it means for Chyme, and exactly how
the remaining phases are built. Product and API documentation live in
[ACE-DOCS](../docs-link.md); this file is the engineering map.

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

### 3.2 What Chyme needs from the owner (open requirements)

| ID | Requirement | Why | Blocking |
| --- | --- | --- | --- |
| A1 | A **public client** registered for Chyme in Ace ID (via AIDC): `client_id`, and the redirect URIs `http://localhost:5173/auth/callback` plus the production callback URL | The PKCE flow needs a registered public client | Phase 2 |
| A2 | Confirmation that the deployment's issuer is `https://identity.ace-base.cc` (or the operator's origin) | Discovery and issuer pinning depend on it | Phase 2 |
| A3 | The **Ace ID userinfo/scopes** Chyme should request (`openid profile email` is the SDK default) | Decides which claims are available for the profile | Phase 2 |
| A4 | Whether Chyme needs **refresh-token rotation** or only short-lived access tokens on the server | Decides whether the backend stores refresh tokens | Phase 2 |
| A5 | A **Supabase project** for Chyme (new project or branch on `ace-id`) | Application data storage | Phase 2 |

Nothing else about Ace ID has to be invented: every endpoint Chyme calls is
either standard OIDC discovery/JWKS or a path confirmed in `tab-gl/AceID`.

### 3.3 How the Go backend verifies a token

`apps/api/internal/auth` (Phase 2) implements standard OIDC verification, with
the same rules the SDK enforces:

1. Fetch `{issuer}/.well-known/openid-configuration` (cached, issuer-pinned,
   size-limited, HTTPS-only except loopback).
2. Fetch the JWKS from `jwks_uri` (cached per URI; refetch on unknown `kid`,
   with a cooldown to stop a key-id flood).
3. Verify the ID token signature with the allowed asymmetric algorithms only.
4. Check `iss` (exact, trailing slash tolerated), `aud` (contains the client
   id), `exp` (with a small clock skew), `iat`, `azp` when `aud` is an array,
   and `nonce` when the client sent one.
5. Derive the user from `sub` only. Email and display name are presentation
   data, never identifiers.

An access token is validated the same way when it is a JWT; opaque access
tokens are validated against `userinfo_endpoint` with the token as the bearer.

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

### Phase 1 — Foundation *(in progress)*

1. Workspace: pnpm workspace, Go module, `apps/web` on Vite 8 + React 19 +
   Tailwind 4 + Astryx, `packages/shared` for the contract types.
2. Go API: config from the environment, Chi router, middleware chain, health
   and version endpoints, structured logging with redaction, CORS, rate limit,
   request timeouts, graceful shutdown.
3. Frontend: the Astryx shell, the Milk & Marigold theme (built with
   `astryx theme build`), Solar icons, Figtree + Instrument Serif, and the
   backend status panel that proves the two sides talk.
4. Tooling: `gofmt`, `go vet`, `go test -race`, `tsc --noEmit`, ESLint,
   Prettier, Vitest, and a committed theme with a drift check.

**Exit criteria:** `pnpm typecheck && pnpm lint && pnpm test && pnpm build` and
`make -C apps/api test` pass; the app loads with the real branding and shows a
live API status.

### Phase 2 — Authentication

1. `apps/api/internal/auth`: discovery + JWKS clients with caching, token
   verification, `azp`/`nonce`/`aud`/`exp` checks.
2. Middleware that resolves a request to a verified Ace ID user, plus a
   `users` upsert keyed on `sub`.
3. Frontend: `ace-id-sdk` sign-in (popup with a redirect fallback), session
   storage, an `AuthProvider`, and protected routes.
4. Apply `0001_initial_schema.sql` once A5 is decided; enable RLS.
5. Tests: token verification table tests (valid, expired, wrong audience,
   unknown `kid`, wrong issuer, `alg: none`, HMAC), and cross-user isolation.

### Phase 3 — Provider engine

1. `providers` package: contract, unified types, error normalization, registry.
2. OpenAI adapter: chat completions, streaming, models, error mapping.
3. Gemini adapter: `generateContent`, `streamGenerateContent`, models, mapping.
4. `GET /v1/models` serving the registry with capability metadata.
5. Tests against a recording proxy (no fabricated provider responses) plus
   live smoke tests when a real credential is available.

### Phase 4 — Vault

1. `internal/crypto`: AES-256-GCM, envelope encryption, KEK versioning.
2. Credential CRUD: connect, list (no plaintext), test, rotate, revoke.
3. Ownership checks on every operation; audit trail in `request_logs`.
4. Tests: no plaintext in responses, no plaintext in logs, cross-user access
   denied, wrong KEK fails closed, nonce never reused.

### Phase 5 — Chat

1. ReactBits components vendored where they improve the experience (streaming
   cursor, model comparison), the rest plain Astryx.
2. Streaming over SSE, model switcher, system instructions, generation
   settings, conversation persistence.

### Phase 6 — Developer API

1. OpenAI-compatible `POST /v1/chat/completions` (streaming and not).
2. Developer API key issuance and revocation (hashed at rest).
3. `openapi.yaml` for the whole surface, generated from the same types.

### Phase 7 — Insights and release

1. Usage aggregation, latency percentiles, provider error breakdown, cost
   estimates from a versioned pricing table (null when pricing is unknown).
2. Accessibility, performance, and security passes; threat-model review of the
   credential path.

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
| `internal/version/version.go` | Build identity (stamped with `-ldflags`). |
| `internal/platform/httpx/httpx.go` | JSON writer, error envelope, request-id context. |
| `internal/platform/httpserver/router.go` | Router, middleware chain, routes. |
| `internal/platform/httpserver/middleware.go` | Request id, logging, recovery, timeout, security headers, CORS, rate limit. |
| `internal/config/config_test.go`, `internal/platform/httpserver/server_test.go` | Configuration and HTTP behaviour tests. |
| `Makefile` | `build`, `run`, `test`, `vet`, `fmt`, `fmt-check`, `tidy`. |
| `.env.example` | Every environment variable, documented. |

### Created — `apps/web` (React)

| Path | Purpose |
| --- | --- |
| `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html` | Vite 8 + React 19 + Tailwind 4 app, `/v1` proxy to the Go API. |
| `src/index.css` | Astryx + Tailwind layer order, self-hosted fonts. |
| `src/main.tsx` | Mounts the app inside the theme provider. |
| `src/App.tsx` | The application shell: side navigation, modules, backend status. |
| `src/theme/chymeTheme.ts` | The Milk and Marigold theme source. |
| `src/theme/icons.tsx` | Solar Iconset registry for Astryx semantic icon names. |
| `src/theme/ThemeRoot.tsx` | Theme provider and colour-mode context. |
| `src/theme/generated/chyme.{css,js,d.ts}` | Compiled theme (`astryx theme build`), committed with a drift check. |
| `src/lib/api.ts`, `src/lib/api.test.ts` | API client and its tests. |
| `src/components/BackendStatus.tsx` | Live API health panel. |
| `src/components/ThemeModeToggle.tsx` | Light / dark / system switch. |
| `src/brand/ChymeWordmark.tsx` | Wordmark component. |
| `public/brand/chyme-mark.svg` | Placeholder mark (replace with the supplied artwork). |
| `src/App.test.tsx` | Render smoke test. |

### Created — `packages/shared`

| Path | Purpose |
| --- | --- |
| `package.json`, `tsconfig.json` | Package definition. |
| `src/index.ts` | The API contract types and `ApiError`. |

### Created — `supabase`

| Path | Purpose |
| --- | --- |
| `migrations/0001_initial_schema.sql` | The schema in §4 — authored, **not applied** (waiting on A5). |

### Next files (Phase 2)

`apps/api/internal/auth/{discovery.go,jwks.go,verify.go,claims.go,provider.go}` ·
`apps/api/internal/platform/httpserver/auth_middleware.go` ·
`apps/api/internal/store/{users.go,supabase.go}` ·
`apps/web/src/auth/{AceIdProvider.tsx,useSession.ts}` ·
`apps/web/src/auth/callback.tsx` ·
`apps/api/internal/auth/*_test.go`

---

## 8. Open decisions for the project owner

1. **Logo assets** (R1) — the official Chyme artwork, so the placeholder mark
   can be replaced.
2. **Ace ID client** (A1–A4) — a registered public client and the scopes Chyme
   should request.
3. **Supabase project** (A5) — a dedicated `chyme` project, or a branch on
   `ace-id`.
4. **Pricing source** for cost estimates — a maintained table in the
   repository, or a periodically synced upstream.
5. **Deployment target** — where the Go API and the built frontend run, which
   fixes the CORS list and the Ace ID redirect URI.
