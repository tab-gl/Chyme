## What and why

<!-- One paragraph: what changed and why. Link the issue if there is one. -->

## Gate

- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm build` is green
- [ ] `node scripts/check-openapi.mjs && node scripts/check-contract.mjs` is green
- [ ] `pnpm format:check` is clean
- [ ] UI changes: screenshots or a note on what was checked visually
- [ ] API changes: the OpenAPI contract (`apps/api/openapi/chyme.yaml`) is
      updated in the same PR
- [ ] No secrets, keys, tokens or filled `.env` files in the diff
- [ ] The Go tree is untouched (or the PR says explicitly why it changed)

## Verification

<!-- What you actually ran. "CI is green" is fine; "should work" is not. -->
