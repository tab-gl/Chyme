# Chyme — deploying the Go API to Voroa

**State on this branch:** the Go service is *ready to deploy*, not deployed.
This sandbox has no Voroa access and no network path to production, so every
step that touches Voroa is the owner's. Nothing in this repository deploys
itself.

**Target decided by the owner (2026-12-02):** a conventional HTTP server —
not the Cloudflare Workers runtime — behind `api.chyme.ace-base.cc`. The Go
implementation in `apps/api` is what ships, and as of 2026-12-02 it is the
**only** implementation in the repository — the Workers port and the
hand-written legacy edge runtime were removed. One production backend, one
pipeline, one identity system.

## What is done on this branch

- **Voroa's `PORT` is honoured.** `config.Load` resolves `PORT` first (a
  bare number becomes `:PORT`; a full `host:port` is used verbatim), then
  `CHYME_ADDR`, then `:8080`. `PORT` must **not** be set in the dashboard.
- **`/healthz`** (liveness, always 200) and **`/readyz`** (readiness) exist.
  Readiness now verifies the **database** and the **Ace ID discovery
  document**, each with a 2 s bound, and answers `503 not_ready` naming the
  failing dependency otherwise. `/readyz` is the path to use as the health
  check, not `/healthz`.
- **The six-hour Supabase keepalive moved off the Worker** and into the Go
  process as an in-process, read-only PostgREST ping every six hours
  (`internal/keepalive`, bounded to 4 s, service-role key, no secrets in
  logs, never fatal). No Voroa Scheduled Task is required. Disable with
  `CHYME_KEEPALIVE=false` on hosts that provide their own scheduling.
- **Supabase and Ace ID integration is unchanged** — same variables, same
  deny-all RLS posture, same ownership by the verified token `sub`.
- **CI now builds and tests the Go service** (`go` job in
  `.github/workflows/ci.yml`: `go vet`, `go test -race ./...`, `go build`),
  and `go test` includes `contract_test.go`, which reads
  `apps/api/openapi/chyme.yaml` and asserts every documented path answers a
  real status rather than a 404/405 — the Go-side contract gate.
- **Developer API keys work on the Go service** (2026-12-02): issue, list
  and revoke at `POST|GET|DELETE /v1/apikeys`, `chyme_live_` keys stored as
  HMAC-SHA256 under the key-encryption key, accepted on every protected
  route alongside Ace ID tokens.

## The Voroa onboarding screen

| Setting | Value |
| --- | --- |
| Repository | `tab-gl/Chyme` |
| Branch | `main` |
| Runtime | Automatic Go (`go 1.24`, read from `apps/api/go.mod`) |
| Service root / work directory | **`apps/api`** — the module lives there |
| Build command | leave blank (Voroa builds the Go module automatically) |
| Start command | leave blank (automatic: the built binary) |
| Install command | leave blank — **never `npm install`** for this service |
| Auto-deploy | **off** until the first deployment is verified |
| Build-time variables | **none** — no secrets at build time, ever |
| Runtime variables | see below — all runtime, all in Voroa's secret UI |
| Health check path | `/readyz` (expects HTTP 200) |

## Runtime environment variables (all of them)

Non-secret (may live in a visible block):

| Name | Value |
| --- | --- |
| `CHYME_ENV` | `production` |
| `CHYME_PUBLIC_URL` | `https://api.chyme.ace-base.cc` |
| `CHYME_CORS_ORIGINS` | `https://chyme.ace-base.cc` |
| `CHYME_LOG_LEVEL` | `info` |
| `CHYME_KEEPALIVE` | `true` |
| `CHYME_RATE_LIMIT_RPS` / `CHYME_RATE_LIMIT_BURST` | `20` / `40` (defaults) |
| `ACE_ID_ISSUER` | `https://identity.ace-base.cc` |
| `ACE_ID_CLIENT_ID` | `chyme-web` |
| `ACE_ID_REDIRECT_URI` | `https://chyme.ace-base.cc/auth/callback` |
| `ACE_ID_AUDIENCE` | leave empty (defaults to `chyme-web`) |
| `SUPABASE_URL` | `https://kqwbobyxyukqzdftktjy.supabase.co` |

Secret (secret UI / runtime only):

| Name | Source |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | GitHub Actions secrets / Supabase dashboard — never paste into chat, issues or git |
| `CHYME_MASTER_KEY` | generate locally: `openssl rand -base64 32` — never share it; the `chyme` database is empty, so a first key is safe |
| `CHYME_MASTER_KEY_VERSION` | `v1` (name only, not secret) |

Do **not** set `PORT` (Voroa injects it) and do **not** set `CHYME_ADDR`.

## Cutover order (Voroa vs Cloudflare)

`api.chyme.ace-base.cc` can only serve one origin. The safe sequence:

1. Merge and deploy the adapted server on Voroa **without** moving the DNS
   record — verify it on its Voroa hostname first: `/readyz` must report
   `database: ok` and `identity_provider: ok`; `/v1/me` without a token must
   answer 401; a real Ace ID sign-in must provision the user.
2. Only then move the custom domain to Voroa (DNS/custom-domain setting in
   Voroa; the exact mechanism is Voroa-side) and verify again from the
   public domain — including one authenticated `/v1/chat` round trip.
3. After the public domain is healthy, retire the Cloudflare path: delete
   the `chyme-api-legacy` service and the `chyme-api` Worker, and remove the
   old route — otherwise the domain inevitably flapping back to the edge
   subset is the one way this can go wrong. (The repository's Workers code
   was already removed; this step deletes the hosted services.)
4. Rollback: re-point DNS to whatever was verified before, or re-deploy the
   previous Voroa build; the keepalive is the only ambient state and is
   idempotent.

## What was deliberately not done

- No Voroa service was created or modified; no DNS changed by the
  repository. The owner creates the service, pastes the runtime variables
  from above, and points the custom domain at the Voroa service.
- The legacy `chyme-api-legacy` service still exists on Cloudflare and
  still serves `api.chyme.ace-base.cc` until the owner moves the domain.
- O3 (owner's production-domain decision for the **frontend**) and O4
  (deployment automation in GitHub after the runtime is settled) are
  unchanged and stay with the owner.
- Live Ace ID sign-in still needs a real browser and network access; it
  cannot be performed from the build sandbox. It is the first thing to verify
  after the Voroa health check goes green.
