/**
 * A moving strip of names.
 *
 * Adapted from MagicUI's `marquee` (https://magicui.design), which is MIT
 * licensed. The strip is duplicated once and translated with a single
 * `transform`, so the compositor can carry the whole loop on the GPU.
 */

import { type ComponentPropsWithoutRef, type ReactNode } from 'react';

import { cn } from '../../lib/cn';

/**
 * MarqueeProps are the props of the strip.
 */
interface MarqueeProps extends ComponentPropsWithoutRef<'div'> {
  /** children are the repeated items. */
  children: ReactNode;
  /** className adds to the strip's own classes. */
  className?: string;
  /** reverse runs the strip the other way. */
  reverse?: boolean;
  /** pauseOnHover stops the strip while the pointer is over it. */
  pauseOnHover?: boolean;
  /** duration is how long one pass takes. */
  duration?: number;
  /** repeat is how many copies of the children there are. */
  repeat?: number;
}

/**
 * Marquee scrolls its children sideways.
 */
export function Marquee({
  children,
  className,
  reverse = false,
  pauseOnHover = true,
  duration = 32,
  repeat = 2,
  ...props
}: MarqueeProps) {
  return (
    <div className={cn('group relative flex w-full overflow-hidden', className)} {...props}>
      <div
        className={cn(
          'flex shrink-0 items-center gap-8 pr-8',
          'animate-[chyme-marquee_linear]',
          pauseOnHover && 'group-hover:[animation-play-state:paused]',
        )}
        style={{
          animationDuration: `${duration}s`,
          animationDirection: reverse ? 'reverse' : 'normal',
          minWidth: '100%',
        }}
      >
        {Array.from({ length: repeat }, (_, index) => (
          <div key={index} className="flex shrink-0 items-center gap-8" aria-hidden={index > 0}>
            {children}
          </div>
        ))}
      </div>
    </div>
  );
}
