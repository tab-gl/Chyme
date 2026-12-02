# Chyme — production backend cutover runbook

> **2026-12-02:** the owner's target for `api.chyme.ace-base.cc` changed to a
> conventional Go HTTP server on Voroa — see `docs/deploy-voroa.md`, which is
> now the operative runbook. This document is kept because the Workers path
> (`apps/api/src`) remains a valid fallback and the legacy scoping applies
> either way.

**State on this branch:** the cutover is *prepared*, not executed. This
sandbox has no Cloudflare credentials and cannot reach any production host,
so every step below that touches the live service is yours to run (or to
approve for automation under O4). Nothing in this repository deploys itself.

## Why

Production currently serves `api.chyme.ace-base.cc` from the hand-written,
untested edge runtime in `apps/worker/` (`chyme-api`), while the audited
Workers port of the full Chyme API lives in `apps/api/` (TypeScript/Hono,
covered by the gate: typecheck, lint, tests, build, contract checks in CI).
The Vercel rewrite in `vercel.json` forwards every `/v1/*` call to that edge
runtime, which implements health, models, `me` — and nothing else; `chat`,
`vault`, `tools`, `apikeys` and `insights` do not exist there.

This branch prepares the cutover so that a single `wrangler deploy` puts the
audited port behind `api.chyme.ace-base.cc`:

- `apps/api/wrangler.jsonc` now declares the production route, the
  production non-secret variables (`CHYME_ENV=production`,
  `CHYME_PUBLIC_URL`, `CHYME_CORS_ORIGINS`, the Ace ID issuer/client, the
  keepalive cron) and carries the port's `scheduled` keepalive.
- `apps/worker/` is **explicitly scoped** for retirement: the service was
  renamed `chyme-api-legacy`, its custom-domain route and its cron were
  removed, so re-deploying it from this tree can never re-claim
  `api.chyme.ace-base.cc` or fight the port over the keepalive. It is kept in
  the tree, untouched otherwise, purely as the reference for the code
  currently running until the cutover is verified — then delete it.
- `/readyz` now verifies the two dependencies that make the service able to
  serve — the database and the Ace ID discovery document — each with a 2
  second bound, and answers `503 not_ready` (naming which one failed)
  otherwise. It never serves a cached document.

## What the owner (or O4 automation) must do

1. **Authenticate locally.** `npx wrangler login` on your workstation, or
   export `CLOUDFLARE_API_TOKEN` with a token scoped to Workers on the
   `ace-base.cc` zone/account. Do not paste tokens into chat logs or issues;
   if this is automated later (O4), the token belongs in GitHub Actions
   secrets, like the Supabase keys.
2. **Set the secrets.** None are in git. In `apps/api`:
   - `npx wrangler secret put CHYME_MASTER_KEY` — paste
     `openssl rand -base64 32` output into the prompt. Generate it locally;
     do not share it. The dedicated `chyme` project has **zero** rows in
     `provider_credentials`, so any first key is safe. Keep `CHYME_MASTER_KEY_VERSION=v1`
     (already in `vars`).
   - `npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY` — value comes from
     your GitHub Actions secrets / Supabase dashboard. Never echo it into an
     issue or commit.
3. **Deploy the port.** `npx wrangler deploy` from `apps/api`. The custom
   domain route moves `api.chyme.ace-base.cc` to the port. The keepalive cron
   (`0 */6 * * *`) is picked up at the same time.
4. **Verify from a network that can reach production** (this sandbox cannot):
   ```sh
   curl -s https://api.chyme.ace-base.cc/healthz
   curl -s https://api.chyme.ace-base.cc/readyz          # expect 200, database ok, identity_provider ok
   curl -s https://api.chyme.ace-base.cc/v1/health
   curl -s https://api.chyme.ace-base.cc/v1/models       # expect the priced catalog, not a 404
   curl -s -o /dev/null -w "%{http_code}\n" https://api.chyme.ace-base.cc/v1/me   # expect 401
   curl -s https://chyme.ace-base.cc/ | head             # the Vercel frontend, which proxies /v1/* to the port
   ```
   Also verify browser sign-in (discovery → PKCE authorize → callback →
   `/v1/me` returns your profile), one `/v1/chat` call with a stored test
   credential if you have one, and the Vercel routing (`chyme.ace-base.cc` →
   frontend; network tab shows `/v1/*` 200s, not 404/405 from the legacy
   subset).
5. **If anything fails:** roll back with `npx wrangler rollback` (Workers
   versioning) — or re-deploy the previous version. The custom-domain route
   flips back. Do not delete the legacy worker until this check passes twice.
6. **After verification (still owner-approved):**
   - delete `apps/worker/` from the repository;
   - delete the `chyme-api-legacy` service (`npx wrangler delete chyme-api-legacy`)
     — keep the `chyme-api` name travelling with the port;
   - flip O4: a deployment workflow connected to the audited port (see below);
   - update `docs/implementation-plan.md` (this ledger entry) and
     `docs/threat-model.md` Appendix A.

## O4 hand-off (not done here, deliberately)

Once the cutover is verified and the production runtime is settled, O4 becomes
a normal CI/CD connection, not an architecture decision: a GitHub Actions job
with `cloudflare/wrangler-action@v3` + `CLOUDFLARE_API_TOKEN` in Actions
secrets (matching how O2 handles the Supabase key), building `apps/api` and
deploying on tag or on merge. It must deploy the **port**, never the legacy
worker.

## What was already done on this branch

- `/readyz` verifies database + Ace ID discovery (2 s bound, no cache).
- The port implements the free-tier keepalive as its `scheduled` handler.
- `apps/api/wrangler.jsonc` carries the production route, vars and cron.
- `apps/worker` scoped (renamed `chyme-api-legacy`, no route, no cron).
- The full gate (`pnpm verify`) is green, including the contract checks.
