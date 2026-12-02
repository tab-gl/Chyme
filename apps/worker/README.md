# SUPERSEDED 2026-12-02

This hand-written runtime is **not** the Chyme API. It is kept only as a
temporary, scoped fallback while the audited port in `apps/api/` is deployed
behind `api.chyme.ace-base.cc` (see `docs/cutover.md`). The service was
renamed to `chyme-api-legacy` and it no longer claims the custom domain or a
cron. **Do not deploy it to the production route.** Delete this directory
once the cutover is verified.

# Chyme API on Cloudflare Workers

This was the hand-written edge subset. It no longer claims `api.chyme.ace-base.cc`;
the audited port in `apps/api/` does (see `docs/cutover.md`). Further edits here
will not reach production.

## Current endpoints

- `GET /healthz`
- `GET /readyz`
- `GET /v1/health`
- `GET /v1/version`
- `GET /v1/models`
- `GET /v1/me` (Ace ID OIDC + Chyme Supabase user provisioning)

The current workspace labels Chat, Vault, API keys, and Insights as **Planned**. Their Go implementations are not silently claimed as migrated; those routes will be ported in a later phase before those modules are enabled.

## Runtime configuration

Non-secret variables:

- `CHYME_ENV=production`
- `CHYME_VERSION=dev`
- `CHYME_ALLOWED_ORIGINS=https://chyme.ace-base.cc,http://localhost:5173`
- `SUPABASE_URL=https://kqwbobyxyukqzdftktjy.supabase.co`
- `ACE_ID_ISSUER=https://identity.ace-base.cc`
- `ACE_ID_CLIENT_ID` (required to enable `/v1/me`)
- `ACE_ID_AUDIENCE` (optional; defaults to the client ID)

Secret:

- `SUPABASE_SERVICE_ROLE_KEY` (server-side only; never use a `VITE_` variable)

Set secrets with `npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY`. Do not commit secret values.

## Supabase Free keepalive

A Cloudflare Cron Trigger runs every six hours and makes a read-only request to the Chyme `users` table. This can help keep a Supabase Free project from being paused for inactivity, but Supabase does not guarantee that synthetic activity will prevent pausing. The keepalive only runs after `SUPABASE_SERVICE_ROLE_KEY` is configured.

## Local development

Run `npx wrangler dev` from this directory. The frontend's Vite proxy can still target a local Go API with `CHYME_API_PROXY=http://localhost:8080`.

## Free plan limits

Workers do not sleep like a free VM, but the Free plan is quota-based: 100,000 requests/day and 10 ms CPU time per request. Check Cloudflare's current limits before relying on this for high-volume production traffic.
