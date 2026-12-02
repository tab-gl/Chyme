# Chyme — performance notes

The pass behind Phase 7 #2. Everything here was measured or verified in the
build sandbox; numbers are from `pnpm build` (Vite 8 / rolldown, `es2022`
target) on 2026-12-01. The bundle was **rebuilt after the merge with `main`
(2026-12-02) and `pnpm verify` stayed green**; the budget table is unchanged.

## What ships to a landing visitor

| Asset | Raw | Gzip | Notes |
| --- | --- | --- | --- |
| `assets/index-*.js` (entry) | ~377 kB | ~114 kB | App spine: router, landing page, theme, auth gate |
| `assets/animation-*.js` | ~302 kB | ~107 kB | gsap + Lenis + motion; split out so it caches independently |
| `assets/design-system-*.js` | ~1.0 MB | ~324 kB | Astryx components; cacheable between releases |
| `assets/chyme-aurora-*.js` | ~6 kB | ~2 kB | The WebGPU aurora, optional path |
| `assets/index-*.css` | ~389 kB | ~60 kB | Theme + Tailwind utilities, `light-dark()` tokens |
| Fonts (Figtree, Instrument Serif) | split woff2 | — | Self-hosted via `@fontsource`; no font CDN dependency |
| Per-page chunks | 4–13 kB each | 2–5 kB | One chunk per workspace page |
| `assets/WorkspaceShell-*.js` | ~19 kB | ~7 kB | Shell only; pages are separate chunks |

## What changed in this pass

1. **The workspace is a lazy chunk.** `App.tsx` lazy-imports `WorkspaceShell`,
   and `WorkspaceShell` lazy-imports every page. A landing visitor downloads
   none of it; the fallback is a paint-only spinner with
   `role="status"`/`aria-label`.
2. **Landing/workspace vendor split is explicit** in `vite.config.ts`: gsap,
   Lenis and motion in `animation`, Astryx in `design-system` — both keyed by
   content hash and expected to stay in the browser cache across releases.
3. **The landing keeps its entry eager** — it is the page a first-time
   visitor lands on; deferring it would buy nothing.
4. **The application no longer renders blank on a crash** — `ErrorBoundary`
   wraps the root; the fallback uses inline token fallbacks so it renders
   even if the theme chunk failed.
5. **Chat streams tool calls correctly under parallel calls** — the stream
   delta handler now accumulates `index`-keyed tool calls instead of keeping
   only the last delta; finish reasons map to OpenAI's `tool_calls`.
6. **Developer keys are 24 visible characters** (~52 bits on top of the
   `chyme_live_` marker), so the unique constraint on `prefix` cannot
   collide in practice; `key_hash` carries a unique index so the auth lookup
   is a point read, not a scan (migration `0005_api_keys_key_hash_key`).

## Known budgets, deliberate trade-offs

- The **design-system chunk (~1.0 MB raw / ~324 kB gzip)** is the largest
  single asset. Astryx is the component library the product is built on;
  pruning it would mean fighting the framework. It is cached aggressively
  and gzip is the transfer cost. If this becomes a measured problem, the
  next lever is `astryx doctor --built` plus per-component import audits.
- **Insights** reads at most 5,000 ledger rows (`requestLogSummary`); beyond
  that the numbers cap out rather than the worker timing out. A materialised
  rollup table is the correct fix when the ledger outgrows that window;
  tracked under residual risk R2 in `docs/threat-model.md`.
- **The WebGL/WebGPU aurora** loads lazily and degrades to the CSS gradient;
  `prefers-reduced-motion` disables all animation.

## Verification

- `pnpm build` — every chunk above is emitted as listed.
- `pnpm typecheck && pnpm lint && pnpm test` — green: API worker
  7 files / 73 tests, web 5 files / 18 tests. CI runs the same gate
  (`.github/workflows/ci.yml`).
- `/v1/health` is a liveness-only probe; the frontend polls it for the
  backend status dot and aborts on unmount.
