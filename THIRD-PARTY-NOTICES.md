# Third-party notices

Chyme is built on the following third-party work. Each project keeps its own
licence; the notices below are reproduced in summary.

## Astryx — MIT

<https://github.com/meta/astryx> · Copyright (c) Meta Platforms, Inc. and
affiliates.

Used as the design system: `@astryxdesign/core`, `@astryxdesign/theme-neutral`,
`@astryxdesign/cli`.

## React Bits — MIT + Commons Clause

<https://github.com/DavidHDev/react-bits> · Copyright (c) 2026 David Haz.

The components are used inside the Chyme application. They are not
redistributed, sublicensed, or sold as a standalone library or a hosted
service.

## Magic UI — MIT

<https://github.com/magicuidesign/magicui> · Copyright (c) Magic UI contributors.

The bento grid, magic card, dot pattern, marquee and shimmer button are
adapted into `apps/web/src/components/vendor/`. The adaptations are Chyme's
own — re-typed for TypeScript, restyled to the Chyme theme — and are used
inside the Chyme application. They are not redistributed as a library.

## Motion — MIT

<https://github.com/motiondivision/motion> · `motion`.

The entrance and interaction states on the landing page.

## GSAP — standard "no charge" licence

<https://github.com/greensock/GSAP> · `gsap`, `@gsap/react`.

The scroll orchestration on the landing page. GSAP's core and ScrollTrigger are
free to use; the club plugins are not installed and not used.

## Lenis — MIT

<https://github.com/darkroomengineering/lenis> · `lenis`.

The smooth scroll on the landing page.

## vgpu — MIT

<https://github.com/vercel-labs/vgpu> · `vgpu`.

The WebGPU surface the landing page's backdrop is drawn on, and the
`@vgpu/wgsl` build-time shader loader.

## three.js — MIT

<https://github.com/mrdoob/three.js> · `three`.

A peer dependency of `vgpu`, which uses it for its scene and client typing
surfaces.

## Solar Icons — MIT

<https://github.com/saoudi-h/solar-icons> · `@solar-icons/react`.

## Figtree — SIL Open Font License 1.1

<https://fonts.google.com/specimen/Figtree> · served from `@fontsource/figtree`.

## Instrument Serif — SIL Open Font License 1.1

<https://fonts.google.com/specimen/Instrument+Serif> · served from
`@fontsource/instrument-serif`.

## Ace ID SDK — MIT

<https://github.com/tab-gl/aid-sdk> · `ace-id-sdk`.

Used for the browser sign-in: discovery, PKCE, the authorization code exchange
and the ID token verification.

## jose — MIT

<https://github.com/panva/jose> · `jose`, used by the Ace ID SDK to verify ID
tokens against the provider's published keys.

## Chi — MIT

<https://github.com/go-chi/chi> · `github.com/go-chi/chi/v5`.

The full licence texts of the installed packages are kept in each package's own
`LICENSE` file under `node_modules/`.
