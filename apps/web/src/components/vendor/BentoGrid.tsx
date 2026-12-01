/**
 * The bento grid.
 *
 * Adapted from MagicUI's `bento-grid` (https://magicui.design), which is
 * MIT licensed, to the Chyme theme and to TypeScript. The layout is the
 * same: a grid of cards that each take a different number of columns and
 * rows, so the page reads as a set of related panels rather than a stack.
 */

import { type ComponentPropsWithoutRef, type ReactNode } from 'react';

import { cn } from '../../lib/cn';

/**
 * BentoGridProps are the props of the grid.
 */
interface BentoGridProps extends ComponentPropsWithoutRef<'div'> {
  /** children are the cards. */
  children: ReactNode;
  /** className adds to the grid's own classes. */
  className?: string;
  /** columns is how many columns the grid has on a wide screen. */
  columns?: 2 | 3 | 4;
}

/**
 * BentoGrid lays the cards out.
 */
export function BentoGrid({ children, className, columns = 3, ...props }: BentoGridProps) {
  const columnsClass =
    columns === 2
      ? 'sm:grid-cols-2'
      : columns === 4
        ? 'sm:grid-cols-2 lg:grid-cols-4'
        : 'sm:grid-cols-2 lg:grid-cols-3';

  return (
    <div
      className={cn('grid w-full auto-rows-[minmax(11rem,auto)] gap-3', columnsClass, className)}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * BentoCardProps are the props of a card.
 */
interface BentoCardProps extends ComponentPropsWithoutRef<'div'> {
  /** children are the contents of the card. */
  children: ReactNode;
  /** className adds to the card's own classes. */
  className?: string;
  /** colSpan is how many columns the card takes. */
  colSpan?: 1 | 2 | 3 | 4;
  /** rowSpan is how many rows the card takes. */
  rowSpan?: 1 | 2;
  /** label names the card. */
  label?: string;
}

/**
 * BentoCard is one panel of the grid.
 */
export function BentoCard({
  children,
  className,
  colSpan = 1,
  rowSpan = 1,
  label,
  ...props
}: BentoCardProps) {
  return (
    <div
      className={cn(
        'group relative flex flex-col justify-between overflow-hidden rounded-2xl',
        'border border-[var(--color-border)] bg-[var(--color-background-card)]',
        'p-4 transition-[transform,box-shadow] duration-300 will-change-transform',
        'hover:-translate-y-0.5 hover:shadow-[0_12px_32px_-16px_rgba(0,0,0,0.35)]',
        colSpan === 2 && 'sm:col-span-2',
        colSpan === 3 && 'sm:col-span-2 lg:col-span-3',
        colSpan === 4 && 'sm:col-span-2 lg:col-span-4',
        rowSpan === 2 && 'sm:row-span-2',
        className,
      )}
      {...props}
    >
      {label !== undefined && <span className="sr-only">{label}</span>}
      {children}
    </div>
  );
}
