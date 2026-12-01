/**
 * A card that answers the pointer.
 *
 * Adapted from MagicUI's `magic-card` (https://magicui.design), which is
 * MIT licensed. The card is wrapped in a container that keeps the spotlight
 * behind the pointer; the spotlight is a soft radial gradient that moves
 * with the pointer. The gradient is painted on the compositor, so the card
 * stays smooth while it follows the mouse.
 */

import {
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useRef,
} from 'react';

import { cn } from '../../lib/cn';

/**
 * MagicCardProps are the props of the card.
 */
interface MagicCardProps extends ComponentPropsWithoutRef<'div'> {
  /** children are the contents of the card. */
  children: ReactNode;
  /** className adds to the card's own classes. */
  className?: string;
  /** gradientColor is the colour of the spotlight. */
  gradientColor?: string;
  /** showBorder draws a soft border that follows the pointer. */
  showBorder?: boolean;
}

/**
 * MagicCard follows the pointer with a soft light.
 */
export function MagicCard({
  children,
  className,
  gradientColor = 'rgba(120, 119, 198, 0.18)',
  showBorder = true,
  ...props
}: MagicCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const handlePointerMove = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const node = containerRef.current;
    if (!node) {
      return;
    }
    const bounds = node.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    node.style.setProperty('--pointer-x', `${x}px`);
    node.style.setProperty('--pointer-y', `${y}px`);
  }, []);

  return (
    <div
      ref={containerRef}
      onMouseMove={handlePointerMove}
      className={cn(
        'group relative w-full overflow-hidden rounded-2xl',
        'border border-[var(--color-border)] bg-[var(--color-background-card)]',
        'transition-[transform,box-shadow] duration-300 will-change-transform',
        'hover:-translate-y-0.5 hover:shadow-[0_16px_40px_-20px_rgba(0,0,0,0.4)]',
        className,
      )}
      {...props}
    >
      {showBorder && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-2xl opacity-0 transition-opacity duration-300 group-hover:opacity-100"
          style={{
            background:
              'radial-gradient(220px circle at var(--pointer-x, 50%) var(--pointer-y, 50%), var(--magic-gradient), transparent 72%)',
            ['--magic-gradient' as string]: gradientColor,
          }}
        />
      )}
      <div className="relative z-10 flex h-full flex-col justify-between p-5">{children}</div>
    </div>
  );
}
