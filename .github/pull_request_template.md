## What and why

<!-- One paragraph: what changed and why. Link the issue if there is one. -->

## Gate

- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm build` is green
- [ ] `node scripts/check-openapi.mjs` is green; Go-side contract conformance runs in CI (`go test` includes `contract_test.go`)
- [ ] `pnpm format:check` is clean
- [ ] UI changes: screenshots or a note on what was checked visually
- [ ] API changes: the OpenAPI contract (`apps/api/openapi/chyme.yaml`) is
      updated in the same PR
- [ ] No secrets, keys, tokens or filled `.env` files in the diff
- [ ] API changes: `apps/api/internal/platform/httpserver/contract_test.go` and the Go tests stay green

## Verification

<!-- What you actually ran. "CI is green" is fine; "should work" is not. -->
