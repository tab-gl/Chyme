/**
 * The heading of a landing page section.
 *
 * The eyebrow, the title, and the sentence under it, in the order a reader
 * takes them in.
 */

import type { ReactNode } from 'react';

import { TextReveal } from '../animation/TextReveal';

/**
 * Eyebrow is the small caps label above a heading.
 */
export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-[var(--color-border)] px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-[var(--color-text-secondary)]">
      {children}
    </span>
  );
}

interface SectionHeadingProps {
  /** eyebrow is the small label above the title. */
  eyebrow: string;
  /** title is the heading. */
  title: string;
  /** description is the sentence under the heading. */
  description?: string;
  /** align is how the heading is aligned. */
  align?: 'left' | 'center';
}

/**
 * SectionHeading is the head of a section.
 */
export function SectionHeading({
  eyebrow,
  title,
  description,
  align = 'center',
}: SectionHeadingProps) {
  const centred = align === 'center';

  return (
    <div className={centred ? 'mx-auto max-w-2xl text-center' : 'max-w-2xl'}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <TextReveal
        as="h2"
        className="mt-4 block text-balance text-3xl font-bold tracking-tight text-[var(--color-text-primary)] sm:text-4xl"
      >
        {title}
      </TextReveal>
      {description !== undefined && (
        <p className="mt-4 text-pretty leading-relaxed text-[var(--color-text-secondary)]">
          {description}
        </p>
      )}
    </div>
  );
}
