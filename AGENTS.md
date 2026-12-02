# AGENTS.md

Project-specific guidance for AI coding agents.

<!-- ASTRYX:START -->
Astryx v0.7.17 · 174 components
CLI: run every command as `pnpm exec astryx <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.
Before you deliver a build, run `astryx doctor --built <dir>`; don't deliver it if it fails.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then Tailwind utilities backed by tokens. No raw hex/px.
- THEMES: palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app (`editor set <name> spacing tight`), never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page: `editor how "<ask>"` names the `set … --on <part>` line. No app yet: `astryx experimental theme preview app <dir>` makes a starter app that shows the theme. To make or change a theme (colors, fonts, corners, spacing, a look from a picture), prefer the experimental theme editor over hand-written theme files: `astryx experimental theme editor new <name> --like neutral`, then `editor set <name> <thing> <value>` or `editor how "<what you want>"`; wire it with `astryx theme add <name>`; after each change look at it with `astryx experimental theme editor show <name> --png` (takes pictures of real components) and open the PNGs it writes; a theme change is not done until you have looked at the pictures. In code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any style={{…}}, raw <div>/<span>, imported .css/@apply, or hardcoded/arbitrary value (bg-[#fff], p-[13px]) with the component or a token-backed utility.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->

<!-- CHYME:START -->
## Chyme — project guidance

Layout:
- `apps/web` — React 19 + Vite 8 + Tailwind 4 + Astryx. Theme source lives in
  `apps/web/src/theme/chymeTheme.ts`; the compiled theme in `src/theme/generated`
  is committed, so run `pnpm theme:build` after editing the theme and
  `pnpm theme:check` to catch drift.
- `apps/api` — the backend. The Go service
  (`github.com/tab-gl/chyme/apps/api`, one dependency: Chi) is retained in
  tree; the Cloudflare Workers port in `apps/api/src` (TypeScript, Hono) is
  the active implementation and carries every feature. Do not delete or
  re-apply changes to the Go tree without explicit direction.
- `packages/shared` — the JSON contract both runtimes agree on.
- `supabase/migrations` — SQL migrations, authored in the repository and
  applied with the Supabase tooling.

Commands:
- `pnpm dev` — frontend on :5173 (proxies `/v1` to the backend).
- `pnpm dev:worker` — the Workers port on :8080 (`wrangler dev`; needs
  `apps/api/.dev.vars`, see `.dev.vars.example`).
- `make -C apps/api run` — the Go service on :8080.
- `pnpm typecheck && pnpm lint && pnpm test && pnpm build` — the whole gate.
- `pnpm verify` — the gate plus `scripts/check-openapi.mjs` and
  `scripts/check-contract.mjs` (contract ↔ router conformance).
- CI (`.github/workflows/ci.yml`) runs the gate on pushes and PRs; it uses no
  secrets and deploys nothing.

Rules:
- Never trust a client-provided user id. The user comes from a verified Ace ID
  token, and every ownership check happens in the Go API.
- Provider credentials are sealed with AES-256-GCM under envelope encryption.
  Plaintext credentials never reach the browser and never reach the logs.
- Provider base URLs are constants. Chyme never forwards a URL a client chose.
- Never log authorization headers, cookies, API keys, or provider error
  bodies.
- Start a page from an Astryx template (`astryx template <name> <path>`) and
  build it from Astryx components; avoid raw `<div>` layout and raw hex/px
  values.
- The design language is milk surfaces with the logo's orange accent: warm
  surfaces, one orange accent used sparingly, Figtree for interface text, Instrument Serif for
  editorial headings, Solar icons.
- The plan and the open requirements live in `docs/implementation-plan.md`.
<!-- CHYME:END -->

## Deploy

`docs/deploy-voroa.md` is the operative production runbook: the Go service in
`apps/api/` is the target, conventional HTTP server on Voroa, `PORT` injected
by the platform, health check `/readyz` (real dependency probes), keepalive
in-process (`CHYME_KEEPALIVE`). `docs/cutover.md` records the previous
Workers plan (kept as the fallback target). `apps/worker/` is explicitly
scoped legacy awaiting deletion after a verified production cutover. No step
in this repository deploys itself.
