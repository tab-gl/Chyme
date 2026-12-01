/**
 * A button with a light running across it.
 *
 * Adapted from MagicUI's `shimmer-button` (https://magicui.design), which is
 * MIT licensed. The shimmer is a moving gradient behind the label, drawn
 * with `background-position` on a compositor-friendly layer, so the button
 * animates without costing a repaint of the text on top of it.
 */

import { type ComponentPropsWithoutRef, type ReactNode } from 'react';

import { cn } from '../../lib/cn';

/**
 * ShimmerButtonProps are the props of the button.
 */
interface ShimmerButtonProps extends ComponentPropsWithoutRef<'button'> {
  /** children are the label. */
  children: ReactNode;
  /** className adds to the button's own classes. */
  className?: string;
  /** shimmerColor is the colour of the light. */
  shimmerColor?: string;
  /** shimmerSize is how far the light sits from the middle. */
  shimmerSize?: string;
  /** shimmerDuration is how long the light takes to cross. */
  shimmerDuration?: string;
  /** borderRadius rounds the corners. */
  borderRadius?: string;
}

/**
 * ShimmerButton draws a button with a travelling light.
 */
export function ShimmerButton({
  children,
  className,
  shimmerColor = 'rgba(255,255,255,0.22)',
  shimmerSize = '0.1em',
  shimmerDuration = '2.4s',
  borderRadius = '9999px',
  ...props
}: ShimmerButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'group relative z-0 inline-flex items-center justify-center overflow-hidden',
        'px-5 py-2.5 text-sm font-semibold',
        'rounded-full border border-[var(--color-border-emphasized)]',
        'bg-[var(--color-background-surface)] text-[var(--color-on-dark)]',
        'transition-[transform,box-shadow,opacity] duration-200 will-change-transform',
        'hover:-translate-y-0.5 active:translate-y-0',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]',
        'disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      style={
        {
          '--shimmer-color': shimmerColor,
          '--shimmer-size': shimmerSize,
          '--shimmer-duration': shimmerDuration,
          borderRadius,
          '--radius': borderRadius,
        } as React.CSSProperties
      }
      {...props}
    >
      <span
        aria-hidden="true"
        className="absolute inset-0 z-[-1] opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        style={{
          background:
            'linear-gradient(90deg, transparent, var(--shimmer-color), transparent) 0 0 / 200% 100% no-repeat',
          animation: 'chyme-shimmer var(--shimmer-duration) linear infinite',
        }}
      />
      {children}
    </button>
  );
}
