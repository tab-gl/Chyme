/**
 * The provider strip.
 *
 * A quiet section that names every provider the API can reach, with the
 * wire format each one speaks. It is the answer to the question a developer
 * asks first: does this work with the thing I already use?
 */

import { RevealGroup, RevealItem } from '../animation/TextReveal';
import { PROVIDERS } from './providers';

/**
 * ProviderStrip lists the supported providers.
 */
export function ProviderStrip() {
  return (
    <section
      id="providers"
      className="relative border-y border-[var(--color-border)] bg-[var(--color-background-card)]/40"
    >
      <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center rounded-full border border-[var(--color-border)] px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-[var(--color-text-secondary)]">
            Providers
          </span>
          <h2 className="mt-4 text-balance text-3xl font-bold tracking-tight text-[var(--color-text-primary)] sm:text-4xl">
            Eight providers, two wire formats.
          </h2>
          <p className="mt-4 text-pretty leading-relaxed text-[var(--color-text-secondary)]">
            OpenAI-compatible providers are reached the way they expect. Anthropic-compatible ones
            are reached the way they expect. Chyme speaks both, and speaks your own endpoint too.
          </p>
        </div>

        <RevealGroup className="mt-12 grid grid-cols-2 gap-3 sm:grid-cols-4" delay={0.1}>
          {PROVIDERS.map((provider) => (
            <RevealItem key={provider.id}>
              <div className="group flex h-full flex-col justify-between gap-6 rounded-xl border border-[var(--color-border)] bg-[var(--color-background-card)] p-4 transition-[transform,box-shadow] duration-300 will-change-transform hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-24px_rgba(0,0,0,0.5)]">
                <div className="flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full transition-transform duration-300 group-hover:scale-125"
                    style={{ backgroundColor: provider.colour }}
                  />
                  <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                    {provider.name}
                  </span>
                </div>
                <span className="text-[0.65rem] uppercase tracking-[0.14em] text-[var(--color-text-disabled)]">
                  {provider.style}
                </span>
              </div>
            </RevealItem>
          ))}
        </RevealGroup>
      </div>
    </section>
  );
}
