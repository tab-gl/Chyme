# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to the project owner (the Ace
Base maintainers of this repository). Do **not** open a public issue, and
do not include exploit details in public channels. Include:

- the affected component (`apps/web`, `apps/api` Workers port, `apps/api`
  Go service, `supabase/migrations`),
- a description of the impact and how to reproduce it,
- any relevant logs with credentials removed.

You will get an acknowledgement; fixes are prioritised by severity. Please
give the maintainers a reasonable window before public disclosure.

## What is in scope

| Area | Where |
| --- | --- |
| Credential vault (AES-256-GCM envelope encryption) | `apps/api/internal/crypto/envelope.go`, `apps/api/internal/vault/` |
| Developer API keys (HMAC-SHA256 at rest, shown once) | `apps/api/internal/auth/apikeys.go`, `apps/api/internal/platform/httpserver/apikeys.go` |
| OIDC verification (Ace ID, JWKS, `iss`/`aud`/`sub`/`exp`) | `apps/api/internal/oidc/` |
| Tool endpoints (SSRF guard, rounds, timeouts) | `apps/api/internal/chat/tools.go`, `apps/api/internal/chat/chat.go` |
| Row Level Security and service-role isolation | `supabase/migrations/`, `apps/api/internal/store/` |
| Request path (auth required, no client-supplied identity) | `apps/api/internal/platform/httpserver/` |

The credential-path threat model — assets, trust boundaries, ten threats
and their in-code mitigations, residual risks — is in
[`docs/threat-model.md`](docs/threat-model.md).

## What is expected of deployers

- The service role key and the master keys are server-side secrets; they
  are never browser-visible and never committed.
- The database only serves the service role: every table has RLS enabled
  and no client-facing policy.
- The browser holds no client secret; Chyme is a public OIDC client (PKCE).
- Provider base URLs are constants. Chyme never forwards a caller-supplied
  base URL.
- Provider credentials and authorization headers are never logged.
