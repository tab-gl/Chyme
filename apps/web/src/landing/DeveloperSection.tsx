/**
 * The developer section.
 *
 * Two tabs, two wire formats, and a switch between them that uses the
 * browser's own view transitions: the browser takes a picture of the panel
 * before the change and one after, and animates between them. Only the
 * transform and the opacity are animated, so the switch runs on the
 * graphics processor.
 *
 * A browser without the API simply swaps the panels. The content is the
 * same either way.
 */

import { motion } from 'motion/react';
import { useState } from 'react';

import { startViewTransition } from '../animation/viewTransition';
import { RevealGroup, RevealItem } from '../animation/TextReveal';
import { cn } from '../lib/cn';

type WireFormat = 'openai' | 'anthropic';

interface DeveloperSectionProps {
  /** onOpenWorkspace moves to the workspace. */
  onOpenWorkspace: () => void;
}

const OPENAI_EXAMPLE = `POST /v1/chat/completions
Authorization: Bearer $CHYME_KEY
Content-Type: application/json

{
  "model": "openai/gpt-4.1",
  "messages": [
    { "role": "user", "content": "Ship it." }
  ],
  "stream": true
}`;

const ANTHROPIC_EXAMPLE = `POST /v1/messages
Authorization: Bearer $CHYME_KEY
Content-Type: application/json

{
  "model": "anthropic/claude-opus-4",
  "max_tokens": 1024,
  "system": [
    { "type": "text", "text": "You are careful." }
  ],
  "messages": [
    { "role": "user", "content": "Ship it." }
  ],
  "stream": true
}`;

/**
 * DeveloperSection shows how the API is called.
 */
export function DeveloperSection({ onOpenWorkspace }: DeveloperSectionProps) {
  const [format, setFormat] = useState<WireFormat>('openai');

  const choose = (next: WireFormat) => {
    if (next === format) {
      return;
    }
    // The transition wraps the state change, so the browser can animate
    // from the old panel to the new one.
    void startViewTransition(() => {
      setFormat(next);
    });
  };

  return (
    <section id="developers" className="relative mx-auto w-full max-w-6xl px-5 py-24 sm:py-32">
      <div className="grid gap-12 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-center">
        <div>
          <span className="inline-flex items-center rounded-full border border-[var(--color-border)] px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-[var(--color-text-secondary)]">
            For developers
          </span>
          <h2 className="mt-4 text-balance text-3xl font-bold tracking-tight text-[var(--color-text-primary)] sm:text-4xl">
            A drop-in endpoint for the rest of your stack.
          </h2>
          <p className="mt-4 text-pretty leading-relaxed text-[var(--color-text-secondary)]">
            Point your existing OpenAI or Anthropic client at Chyme and change nothing else. The
            routes, the bodies, and the streaming events are the ones you already know — with the
            provider fields Chyme adds on top.
          </p>

          <RevealGroup className="mt-8 space-y-3" delay={0.1}>
            {[
              {
                title: 'One key, every provider',
                body: 'The workspace key stands in for the provider keys. Revoke it once and every integration stops.',
              },
              {
                title: 'Streaming in both shapes',
                body: 'Server-sent events in the OpenAI chunk format or the Anthropic event format — pick the one your client expects.',
              },
              {
                title: 'Documented and typed',
                body: 'The API ships an OpenAPI 3.1 description, so your editor knows the routes before you finish typing them.',
              },
            ].map((item) => (
              <RevealItem key={item.title}>
                <div className="flex gap-3">
                  <span
                    aria-hidden="true"
                    className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]"
                  />
                  <div>
                    <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                      {item.title}
                    </p>
                    <p className="mt-1 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                      {item.body}
                    </p>
                  </div>
                </div>
              </RevealItem>
            ))}
          </RevealGroup>

          <button
            type="button"
            onClick={onOpenWorkspace}
            className={cn(
              'mt-8 inline-flex items-center gap-2 rounded-full bg-[var(--color-accent)] px-5 py-2.5',
              'text-sm font-semibold text-[var(--color-on-dark)]',
              'transition-[transform,box-shadow] duration-200 will-change-transform',
              'hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-16px_rgba(0,0,0,0.45)]',
            )}
          >
            Get a key
          </button>
        </div>

        <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-background-card)] p-2 shadow-[0_24px_60px_-40px_rgba(0,0,0,0.6)]">
          <div
            role="tablist"
            aria-label="Wire format"
            className="relative flex gap-1 rounded-xl bg-[var(--color-background-body)] p-1"
          >
            {(
              [
                { id: 'openai' as const, label: 'OpenAI-compatible' },
                { id: 'anthropic' as const, label: 'Anthropic-compatible' },
              ] satisfies { id: WireFormat; label: string }[]
            ).map((tab) => {
              const active = tab.id === format;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => choose(tab.id)}
                  className={cn(
                    'relative z-10 flex-1 rounded-lg px-4 py-2 text-sm font-medium transition-colors duration-200',
                    active
                      ? 'text-[var(--color-text-primary)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]',
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="wire-format-pill"
                      className="absolute inset-0 -z-10 rounded-lg border border-[var(--color-border)] bg-[var(--color-background-card)]"
                      transition={{ type: 'spring', stiffness: 340, damping: 32 }}
                    />
                  )}
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="mt-2 overflow-hidden rounded-xl bg-[var(--color-background-body)] p-5">
            <pre
              key={format}
              className="overflow-x-auto text-[0.72rem] leading-relaxed text-[var(--color-text-secondary)]"
            >
              <code>{format === 'openai' ? OPENAI_EXAMPLE : ANTHROPIC_EXAMPLE}</code>
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}
