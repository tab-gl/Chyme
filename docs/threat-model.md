# Chyme — Threat model: the credential path

**Status:** reviewed 2026-12-01 against the implementation in
`apps/api/src/crypto/envelope.ts`, `apps/api/src/vault/vault.ts`,
`apps/api/src/store/apikeys.ts`, `apps/api/src/auth/apikeys.ts`, and
`apps/api/src/middleware/`.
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
| Key-encryption keys (KEKs, versioned) | Worker/environment secrets (`CHYME_API_KEK` and siblings) | The one input missing after a database dump |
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
