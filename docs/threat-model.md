# Chyme — Threat model: the credential path

**Status:** reviewed 2026-12-02 against the Go implementation. Appendix A is
now historical: the edge runtime it documents was removed from the
repository on 2026-12-02 as part of the Voroa migration (the hosted
`chyme-api-legacy` service on Cloudflare may still exist until the owner
retires it). The implementation that is reviewed and that ships is the Go
service in `apps/api` (`internal/crypto/envelope.go`,
`internal/auth/`, `internal/store/`, `internal/oidc/`) — it carries the same
design the TypeScript port had, plus the developer-key path (`/v1/apikeys`)
that was ported before the port itself was retired.
**Scope:** how a developer's provider credentials get into Chyme, how they are
stored, how they are used, and how developer API keys are issued and spent.
Anything outside this path (the landing page, the marketing site, the pricing
catalogue) is out of scope.
**Audience:** anyone changing the vault, the envelope encryption, or the
authentication middleware — read this before you do.

---

## 1. Assets

| Asset | Where it lives | What an attacker gets from it |
| --- | --- | --- |
| Provider credentials (BYOK keys) | Supabase `provider_credentials`, sealed | Ability to spend the developer's own provider quota |
| Developer API keys (`chyme_live_…`) | Shown once at creation; only an HMAC-SHA256 hash is stored in `api_keys.key_hash` | Ability to act as the developer against Chyme |
| Key-encryption keys (KEKs, versioned) | Server environment (`CHYME_MASTER_KEY` and the rotation ring) | The one input missing after a database dump |
| Verified identity claims (`sub`, `email`) | Transient, in memory | Ability to impersonate the developer against the API |
| The usage ledger (`request_logs`) | Supabase `request_logs` | Reveals usage patterns; contains **no** secrets |
| Ace ID tokens presented by the browser | In memory on the client | Bearer access as that Ace ID subject until expiry |

## 2. Trust boundaries

```
Browser ──(Ace ID bearer, HTTPS)──► Chyme API ──(service role, PostgREST)──► Supabase
                                       │
                                       ├──(provider key, HTTPS)──► the model provider
                                       └──(cached JWKS + discovery)──► Ace ID
```

1. **Browser → API.** The only authority is the verified Ace ID access token
   (or a `chyme_live_…` developer key on API-key-authenticated routes). The
   browser never talks to Supabase, and never holds a service-role key.
2. **API → Supabase.** PostgREST with the service role. RLS is enabled on
   every table with **zero client policies**, so only this path can read or
   write; ownership is enforced again in the API layer, in code, on every
   query.
3. **API → providers.** The provider key is decrypted in memory, used for
   exactly that provider call, and never returned, logged, or persisted.
4. **API → Ace ID.** Discovery and JWKS are fetched from the pinned issuer,
   over HTTPS, size-limited, and cached; tokens signed with `none` or HMAC
   algorithms are refused.

## 3. Threats and the mitigations in place

### T1. The database is disclosed
An attacker reads `provider_credentials` directly.

**Mitigation.** Every credential is sealed with AES-256-GCM under a fresh
random 256-bit data key (DEK) per record; the DEK is wrapped by the active
KEK, which lives in the environment, not the database. The plaintext never
touches the disk. Nonces are generated fresh per seal (96-bit GCM nonce), and
the DEK is never reused across records.
**Also true.** `api_keys.key_hash` is an HMAC-SHA256 under the KEK with the
domain separator `chyme:api-key:v1:`; a dump yields neither a usable key nor
a reversible hash. Chyme developer keys additionally carry 192 bits of
entropy (`chyme_live_` + 24 random bytes, hex-encoded).

### T2. A sealed record is moved to another owner, provider, or label
An attacker with write access swaps or copies rows between accounts.

**Mitigation.** The AAD of both the ciphertext and the wrapped DEK is
`userID \x00 provider \x00 label \x00 keyVersion`. Opening a record under the
wrong owner, provider, label, or KEK version fails the GCM authentication tag
and yields `ErrInvalidSeal`. The error is deliberately identical for every
failure mode, so a caller cannot learn *why* a decrypt failed.

### T3. Cross-user access through the API
One developer reads or deletes another developer's credentials.

**Mitigation.** Every vault query filters on the user id derived from the
*verified* token (`sub` → Chyme user row), never from the request. No request
field, header, or path parameter can change the owner. The request log and
insights aggregations use the same filter (verified by test: another owner's
rows are excluded).

### T4. Secrets in logs
An operator or log drain sees a provider key.

**Mitigation.** The request logger never serializes headers or bodies. The
logger redacts `Authorization` and cookie values. Provider error bodies are
**never** forwarded to the browser — only the normalized code (e.g.
`rate_limited`) and a safe summary — which also strips any account details an
upstream error page might carry. Credentials are touched only inside the
adapter call; there is no code path that writes them to `request_logs`
(fingerprints are truncated SHA-256, one-way, for recognition only).

### T5. The developer API key is replayed after revocation or expiry
**Mitigation.** Authentication performs a database lookup on every request:
revoked or expired keys are rejected (401 `key_rejected`), `last_used_at` is
touched best-effort, and the revocation route flips `is_revoked` for that
owner only. List/issue/revoke all require the owner's verified identity.

### T6. Tampering with a ciphertext at rest
**Mitigation.** GCM is an authenticated scheme; any single-bit flip in the
ciphertext, nonce, or wrapped DEK fails verification. There is no padding
oracle surface (no CBC), and no "decrypt then check" ordering anywhere.

### T7. SSRF through the tool-calling surface
A tool definition pointing at an internal address turns Chyme into a proxy.

**Mitigation.** The default tool policy (`StrictToolPolicy`) requires HTTPS,
rejects private/loopback/link-local ranges after resolving the name once, and
connects to one of the resolved addresses — the name cannot answer differently
on the second resolution. Relaxation requires `CHYME_ALLOW_PRIVATE_TOOL_ENDPOINTS`
and is intended only for local development.

### T8. Forgery of identity (the whole facade)
**Mitigation.** RS*/PS*/ES*/EdDSA signatures only; `iss` pinned to the
configured issuer; `aud` must contain the client id; `azp` required for
multi-audience tokens; `exp`/`iat`/`nbf` enforced with bounded skew; opaque
access tokens validated via the provider's `userinfo_endpoint`, and a token
that *claims* to be a JWT is never downgraded to that path. A client-supplied
subject is ignored — proven by the middleware test that sends one and gets the
verified identity instead.

### T9. Denial of service
**Mitigation.** Per-IP token-bucket rate limiting on all routes (configurable),
request timeouts, bounded body reads (`readBounded`), a bounded page size on
the insights aggregation (`limit=5000`), and bounded provider responses.

### T10. Compromise of the KEK itself
**Mitigation (partial, honest).** The KEK is not stored with the data; losing
the database alone compromises nothing. Losing the KEK *and* the database
discloses everything, so KEKs live only in the environment/secret manager and
are **never** committed. A versioned keyring supports rotation: new writes use
the active version, old records still open with their own `key_version`.
Rotation runbook: generate the new KEK, add it as a new version with the old
one retained, promote it to active, re-seal (open + seal) the stored records,
then retire the old version. Automated re-sealing is **not built yet**.

## 4. Residual risks and accepted trade-offs

| # | Residual risk | Why it is accepted (for now) |
| --- | --- | --- |
| R1 | KEKs are environment variables, not a KMS/HSM. | Single-service deployment; the secret manager holds them. A KMS-backed keyring is the documented upgrade path. |
| R2 | The insights ledger is approximate at high volume (`limit=5000` newest rows). | It is an estimate surface by design; the page says so wherever money appears. |
| R3 | `fingerprint` allows an attacker who *has* the plaintext to recognise its record. | It reveals nothing without the plaintext; it exists so Chyme can de-duplicate without storing secrets. |
| R4 | Live Ace ID sign-in and live PostgREST round trips were verified against stubs, not the production issuer. | Sandbox network restrictions; the flow is covered by the local provider/database end-to-end test. First live round trip is on the owner (§8 of the implementation plan). |
| R5 | No audit trail of *who read* a credential (only that one was created/deleted/used via `request_logs`). | Per-access auditing would be the next hardening step; creation/deletion/usage are already visible in the ledger. |
| R6 | Service-role database access is a single high-value credential on the API host. | Required by Supabase; mitigated by RLS deny-all, ownership checks in code, and network isolation of the API. |

## 5. What would make this worse (anti-patterns to refuse)

- Decrypting a credential and caching the plaintext (e.g. in memory between
  requests, or in the insights path).
- Logging a request header, body, or provider error verbatim.
- Deriving ownership from a request parameter, header, or JWT body claim
  other than the verified `sub`.
- Falling back from a broken JWT signature to the opaque-token path.
- Accepting a tool endpoint without the strict policy check, or disabling the
  policy check because "the UI only shows HTTPS URLs".

## 6. Verification status

| Control | Verified by |
| --- | --- |
| Envelope seal/open, AAD binding, wrong-KEK failure | `apps/api/test/envelope.test.ts` |
| Vault isolation, no plaintext at rest, tamper rejection, wrong-KEK failure | `apps/api/test/vault.test.ts` (plaintext never in rows/responses, cross-user read denied, tamper fails closed, unknown KEK version fails closed), `apps/api/test/envelope.test.ts` (primitive-level seal/open and AAD behaviour) |
| API-key authentication, revocation, expiry | `apps/api/test/apikeys.test.ts` |
| Identity forgery refusal | `apps/api/test/oidc.test.ts`, `auth_flow` coverage in `apps/api/test/chat.test.ts` |
| Ledger ownership | `apps/api/test/insights.test.ts` |

## Appendix A — the pre-existing `apps/worker` edge runtime (not covered above)

`main` carries a hand-written JavaScript Worker (`apps/worker/index.js`, ~480
lines) from before this port. From the repo's own configuration:

- `apps/worker/wrangler.jsonc` names the service `chyme-api`, routes it to the
  custom domain **`api.chyme.ace-base.cc`**, and schedules a Supabase keepalive
  (`*/6h`) that authenticates with the **service-role key**.
- The root `vercel.json` rewrites `/v1/*`, `/healthz`, `/readyz` on the Vercel
  app to `https://api.chyme.ace-base.cc`.

So the production request path today is: browser → Vercel → edge worker →
(PostgREST for `/v1/me` only). This appendix records what that path does and
does **not** provide; it is not, and should not be read as, an endorsement of
merging the two implementations.

| # | Observation | Consequence |
| --- | --- | --- |
| W1 | **A second, hand-written implementation of the OIDC boundary** (discovery, JWKS selection, JWT verification, opaque-token fallback, userinfo). It shares no code or tests with the audited port. | Every clock-skew/`kid`/algorithm-confusion bug class that `apps/api/src/oidc/verifier.ts` defends against must be reasoned about twice. The worker fixes (e.g. `userinfo_endpoint` only required when needed) exist solely in the hand-written copy. |
| W2 | **`/readyz` returns `{"status":"ready"}` unconditionally** — it never touches the database. | An orchestrator would route traffic to a worker whose database connection is broken. (The port's `/readyz` probes with a 2 s bound and answers `503 not_ready`.) |
| W3 | **The pricing catalog is baked into the worker as a static copy** (dated 2026-11-30, matching the port's `apps/api/src/pricing/prices.ts`). Nothing in the worker verifies it, and it can silently drift from the port's copy. | The production pricing surface is served from an unpatched duplicate. Refreshing prices requires editing and redeploying the worker, and no test pins the two copies together. |
| W4 | **No automated tests, no type checking, no lint** — plain JavaScript, not built or gated by CI. | Regressions in the auth path would ship silently. CI added in PR #2 covers `apps/api` and `apps/web` only. |
| W5 | **Feature set is a strict subset** (`/healthz`, `/readyz`, `/v1/health`, `/v1/version`, `/v1/models`, `/v1/me`); chat, vault, tools, API keys and insights do not exist there. | The owner must decide which implementation serves `api.chyme.ace-base.cc`. Until they do, the deployed edge is not the audited one. |
| W6 | Rewrites are unconditional (`/v1/:path*`), so even the port's `/v1/chat` would be routed to the worker and 404 there. | Enabling workspace features in production requires either deploying the port to `api.chyme.ace-base.cc` or changing the rewrites. |

**Cutover state (2026-12-02, updated):** the owner chose the Voroa target — a
conventional Go HTTP server — instead of the Cloudflare path. The Go service
is adapted (`PORT` honoured, `/readyz` probes database and Ace ID discovery
with a 2 s bound, keepalive in-process), and the Workers code is **gone from
the repository**: `apps/api/src`, `apps/api/test`, `apps/worker`, the
wrangler configuration and the `.dev.vars` example were all deleted. The
production hostname `api.chyme.ace-base.cc` is still served by the legacy
Cloudflare edge service until the owner moves the domain — see
`docs/deploy-voroa.md`. The W1–W6 observations therefore continue to
describe the *deployed* edge until the domain moves; they no longer describe
anything in this repository, and the appendix is kept only so the risk that
still exists in production is written down honestly. The legacy service
remains the owner's to delete (`wrangler delete chyme-api-legacy`).
