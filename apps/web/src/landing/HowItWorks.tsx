/**
 * How it works.
 *
 * Three steps, in the order they actually happen: you connect a key, you
 * ask a question, and Chyme keeps the ledger.
 */

import { RevealGroup, RevealItem } from '../animation/TextReveal';
import { cn } from '../lib/cn';

const STEPS = [
  {
    number: '01',
    title: 'Connect the keys you own',
    body: 'Add a provider credential to the vault. Chyme seals it with your account key before it is stored, and never sends it back out again.',
  },
  {
    number: '02',
    title: 'Ask, and let the routing work',
    body: 'Call the endpoint with any model you like. Chyme resolves it, talks to the provider, and steps down the fallback chain if that provider cannot answer.',
  },
  {
    number: '03',
    title: 'Read the ledger',
    body: 'Every attempt — the ones that worked and the ones that did not — lands in the insights view with tokens, latency, and an estimated cost.',
  },
];

/**
 * HowItWorks explains the flow of the product.
 */
export function HowItWorks() {
  return (
    <section className="relative mx-auto w-full max-w-6xl px-5 py-24 sm:py-28">
      <div className="mx-auto max-w-2xl text-center">
        <span className="inline-flex items-center rounded-full border border-[var(--color-border)] px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-[var(--color-text-secondary)]">
          How it works
        </span>
        <h2 className="mt-4 text-balance text-3xl font-bold tracking-tight text-[var(--color-text-primary)] sm:text-4xl">
          Three steps, and none of them is plumbing.
        </h2>
      </div>

      <RevealGroup className="mt-14 grid gap-4 md:grid-cols-3">
        {STEPS.map((step) => (
          <RevealItem key={step.number}>
            <div className="group h-full rounded-2xl border border-[var(--color-border)] bg-[var(--color-background-card)] p-6 transition-[transform,box-shadow] duration-300 will-change-transform hover:-translate-y-1 hover:shadow-[0_18px_40px_-26px_rgba(0,0,0,0.5)]">
              <span
                className={cn(
                  'font-mono text-xs font-semibold tracking-[0.2em] text-[var(--color-accent)]',
                )}
              >
                {step.number}
              </span>
              <h3 className="mt-4 text-lg font-semibold tracking-tight text-[var(--color-text-primary)]">
                {step.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                {step.body}
              </p>
            </div>
          </RevealItem>
        ))}
      </RevealGroup>
    </section>
  );
}
