/**
 * The closing call to action.
 *
 * One panel, one decision: open the workspace, or read how the API works
 * first. Nothing here invents a metric or a testimonial — the panel sells
 * the product the same way the rest of the page does, with the facts it
 * already stated.
 */

import { ArrowRightIcon } from '@solar-icons/react/bold/arrow-right';
import { ShieldCheckIcon } from '@solar-icons/react/bold/shield-check';

import { DotPattern } from '../components/vendor/DotPattern';
import { cn } from '../lib/cn';

interface CtaBandProps {
  /** onOpenWorkspace moves to the workspace. */
  onOpenWorkspace: () => void;
}

const OPENAPI_URL = 'https://github.com/tab-gl/chyme/blob/main/apps/api/openapi/chyme.yaml';

const ASSURANCES = [
  'No client secret in the browser',
  'Keys stored sealed, scoped to you',
  'Costs labelled as estimates, never a bill',
];

/**
 * CtaBand closes the page with the one action that matters.
 */
export function CtaBand({ onOpenWorkspace }: CtaBandProps) {
  return (
    <section className="relative mx-auto w-full max-w-6xl px-5 pb-20 sm:pb-28">
      <div
        className={cn(
          'relative isolate overflow-hidden rounded-3xl border border-[var(--color-border-emphasized)]',
          'bg-[var(--color-background-card)] px-6 py-16 text-center sm:px-12 sm:py-20',
        )}
      >
        {/* Ambient accent light behind the headline. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-0 -z-10 h-72 w-[42rem] -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{
            background:
              'radial-gradient(closest-side, var(--color-accent-muted) 0%, transparent 72%)',
          }}
        />
        <DotPattern className="absolute inset-0 -z-10 opacity-60" />

        <p className="text-[0.65rem] font-semibold uppercase tracking-[0.18em] text-[var(--color-text-disabled)]">
          Get started
        </p>
        <h2 className="mx-auto mt-4 max-w-2xl text-balance text-3xl font-bold tracking-tight text-[var(--color-text-primary)] sm:text-5xl">
          Your first request is{' '}
          <span className="font-editorial text-[var(--color-text-accent)]">ten minutes</span> away.
        </h2>
        <p className="mx-auto mt-5 max-w-xl text-pretty leading-relaxed text-[var(--color-text-secondary)]">
          Bring a provider key, pick a model, and watch Chyme route the call. If a provider cannot
          answer, the next one will — and the ledger will tell you what it cost.
        </p>

        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onOpenWorkspace}
            className={cn(
              'group inline-flex items-center gap-2 rounded-full bg-[var(--color-accent)] px-6 py-3',
              'text-sm font-semibold text-[var(--color-on-accent)]',
              'transition-[transform,box-shadow] duration-200 will-change-transform',
              'hover:-translate-y-0.5 hover:shadow-[0_16px_36px_-16px_rgba(0,0,0,0.45)]',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]',
            )}
          >
            Open the workspace
            <ArrowRightIcon
              size={17}
              aria-hidden
              className="transition-transform duration-200 group-hover:translate-x-0.5"
            />
          </button>
          <a
            href={OPENAPI_URL}
            target="_blank"
            rel="noreferrer"
            className={cn(
              'rounded-full border border-[var(--color-border-emphasized)] px-6 py-3 text-sm font-semibold',
              'text-[var(--color-text-primary)] transition-[transform,box-shadow] duration-200 will-change-transform',
              'hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-14px_rgba(0,0,0,0.35)]',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]',
            )}
          >
            Read the OpenAPI
          </a>
        </div>

        <ul className="mt-9 flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
          {ASSURANCES.map((assurance) => (
            <li
              key={assurance}
              className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)]"
            >
              <ShieldCheckIcon size={15} aria-hidden className="text-[var(--color-accent)]" />
              {assurance}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
