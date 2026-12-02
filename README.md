# Chyme

**One interface, one developer API, and one place to manage AI integrations —
powered by your own API keys (BYOK).**

Chyme is a lightweight, developer-focused AI infrastructure platform by
[Ace Base](https://ace-base.cc). It unifies AI providers behind a single
interface so you bring the keys, the models, and the spend.

- **Chyme Chat** — one workspace across providers, with streaming and model comparison.
- **Chyme Vault** — connect, test, and revoke provider credentials. Keys never leave the server.
- **Chyme API** — an OpenAI-compatible developer endpoint over every connected provider.
- **Model Registry** — provider and model discovery with real capability metadata.
- **Chyme Insights** — request counts, latency, provider errors, and cost estimates.

## Stack

| Layer     | Choice                                                        |
| --------- | ------------------------------------------------------------- |
| Frontend  | React 19, TypeScript, Vite, Tailwind CSS 4, Astryx, ReactBits |
| Backend   | Cloudflare Worker (TypeScript, Hono); the Go service is retained in-tree |
| Data      | Supabase PostgreSQL with Row Level Security                    |
| Auth      | Ace ID (OIDC authorization code + PKCE)                        |

## Repository layout

```
apps/
  web/          # React + Vite frontend (Astryx design system, logo-orange theme)
  api/          # Go backend (module: github.com/tab-gl/chyme/apps/api)
                #   and its Cloudflare Workers port (src/, test/)
packages/
  shared/       # Shared TypeScript types and utilities
supabase/
  migrations/   # Versioned SQL migrations
docs/           # Implementation notes
```

## Local development

Requirements: Node 20.19+, pnpm 10, Go 1.24+.

```bash
pnpm install                 # install frontend dependencies
cp apps/api/.dev.vars.example apps/api/.dev.vars   # then fill in values
pnpm dev                     # frontend on http://localhost:5173
pnpm dev:worker              # backend  on http://localhost:8080 (wrangler dev)

pnpm typecheck && pnpm lint && pnpm test && pnpm build   # the full gate
node scripts/check-openapi.mjs                          # contract sanity check
```

The frontend dev server proxies `/v1` and `/healthz` to the backend on
`:8080`, so the browser talks to a single origin during development. The
example configuration defaults the Ace ID client id to `chyme-web`, the
registered public SPA client. `pnpm dev:api` (Go) and `make -C apps/api test`
remain available for the Go service.

## Documentation

Product and API documentation live in **ACE-DOCS** — see
[`docs-link.md`](docs-link.md). Implementation notes and the current build
plan live in [`docs/implementation-plan.md`](docs/implementation-plan.md).
The threat model for the credential path lives in
[`docs/threat-model.md`](docs/threat-model.md); the performance pass is in
[`docs/performance.md`](docs/performance.md). The production backend cutover
runbook lives in [`docs/cutover.md`](docs/cutover.md) (Workers) and the Voroa runbook
[`docs/deploy-voroa.md`](docs/deploy-voroa.md). CI runs the full gate on
pushes and pull requests without secrets or deploys
(`.github/workflows/ci.yml`). `pnpm verify` runs the same gate plus the
OpenAPI contract checks locally.

## Security

Provider credentials are encrypted with AES-256-GCM using server-side envelope
encryption; master keys never live in the database and plaintext credentials
never reach the browser. In scope, reporting route, and the deployer's
obligations live in [`SECURITY.md`](SECURITY.md).

## License

MIT — see [LICENSE](LICENSE). Third-party notices live in
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
