/**
 * A field of dots.
 *
 * Adapted from MagicUI's `dot-pattern` (https://magicui.design), which is
 * MIT licensed. The pattern is drawn on a canvas rather than as a CSS
 * background, so it can fade and drift without repainting the page. The
 * canvas is drawn once per animation frame and cleared in between, which
 * keeps the cost low and lets the compositor handle everything else.
 */

import { type ComponentPropsWithoutRef, useEffect, useRef } from 'react';

import { cn } from '../../lib/cn';

/**
 * DotPatternProps are the props of the pattern.
 */
interface DotPatternProps extends ComponentPropsWithoutRef<'div'> {
  /** className adds to the wrapper's own classes. */
  className?: string;
  /** width is the width of the tile in pixels. */
  width?: number;
  /** height is the height of the tile in pixels. */
  height?: number;
  /** radius is the radius of a dot in pixels. */
  radius?: number;
  /** color is the colour of the dots. */
  color?: string;
  /** fade is how far the pattern fades towards the bottom, 0 to 1. */
  fade?: number;
  /** speed moves the pattern, in seconds per cycle. */
  speed?: number;
}

/**
 * DotPattern draws a drifting field of dots.
 */
export function DotPattern({
  className,
  width = 18,
  height = 18,
  radius = 1.1,
  color = 'rgba(120, 119, 198, 0.35)',
  fade = 3.4,
  speed = 0.25,
  ...props
}: DotPatternProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }

    let frame = 0;
    const offset = { x: 0, y: 0 };

    const reduceMotion =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;

    const draw = () => {
      const parent = canvas.parentElement;
      const rect = parent?.getBoundingClientRect();
      const canvasWidth = Math.max(1, Math.floor(rect?.width ?? window.innerWidth));
      const canvasHeight = Math.max(1, Math.floor(rect?.height ?? window.innerHeight));

      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      if (
        canvas.width !== canvasWidth * pixelRatio ||
        canvas.height !== canvasHeight * pixelRatio
      ) {
        canvas.width = canvasWidth * pixelRatio;
        canvas.height = canvasHeight * pixelRatio;
        canvas.style.width = `${canvasWidth}px`;
        canvas.style.height = `${canvasHeight}px`;
        context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      }

      context.clearRect(0, 0, canvasWidth, canvasHeight);

      const total = Math.ceil(canvasWidth / width) + Math.ceil(canvasHeight / height);
      const step = (Math.PI * 2) / Math.max(1, total);
      const count = Math.min(total, 400);

      for (let index = 0; index < count; index += 1) {
        const angle = index * step + offset.x * 0.25;
        const radiusValue =
          Math.min(canvasWidth, canvasHeight) * fade +
          (index / count) * (Math.min(canvasWidth, canvasHeight) * 0.9) * (1 + fade * 0.25);
        const x = canvasWidth / 2 + Math.cos(angle) * radiusValue;
        const y = canvasHeight / 2 + Math.sin(angle) * radiusValue;

        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fillStyle = color;
        context.globalAlpha = 0.55;
        context.fill();
      }
      context.globalAlpha = 1;
    };

    const animate = () => {
      offset.x += 0.004;
      offset.y += 0.0025;
      draw();
      frame = window.requestAnimationFrame(animate);
    };

    const start = () => {
      if (reduceMotion) {
        draw();
        return;
      }
      frame = window.requestAnimationFrame(animate);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const parent = canvas.parentElement;
      const rect = parent?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      offset.x = event.clientX - rect.left;
      offset.y = event.clientY - rect.top;
    };

    start();

    window.addEventListener('resize', draw);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', draw);
      window.removeEventListener('pointermove', handlePointerMove);
    };
  }, [color, fade, height, radius, speed, width]);

  return (
    <div
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
      {...props}
    >
      <canvas ref={canvasRef} className="size-full" aria-hidden="true" />
    </div>
  );
}
