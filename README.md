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
| Backend   | Go, Chi, Server-Sent Events, REST + OpenAPI                    |
| Data      | Supabase PostgreSQL with Row Level Security                    |
| Auth      | Ace ID (OIDC authorization code + PKCE)                        |

## Repository layout

```
apps/
  web/          # React + Vite frontend (Astryx design system, Milk & Marigold theme)
  api/          # Go backend (module: github.com/tab-gl/chyme/apps/api)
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
cp apps/api/.env.example apps/api/.env   # then fill in values
pnpm dev                     # frontend on http://localhost:5173
pnpm dev:api                 # backend  on http://localhost:8080
```

The frontend dev server proxies `/v1` and `/healthz` to the Go API, so the
browser talks to a single origin during development.

## Documentation

Product and API documentation live in **ACE-DOCS** — see
[`docs-link.md`](docs-link.md). Implementation notes and the current build
plan live in [`docs/implementation-plan.md`](docs/implementation-plan.md).

## Security

Provider credentials are encrypted with AES-256-GCM using server-side envelope
encryption; master keys never live in the database and plaintext credentials
never reach the browser. Report security issues to the project owner.

## License

MIT — see [LICENSE](LICENSE). Third-party notices live in
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
