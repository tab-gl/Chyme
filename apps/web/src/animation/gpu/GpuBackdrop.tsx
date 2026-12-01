/**
 * The GPU backdrop.
 *
 * A slow aurora behind the landing page, drawn by a WGSL shader through
 * Vercel Labs' vgpu. The shader runs on the graphics processor, so the
 * backdrop costs the page almost nothing: the CPU only writes four numbers
 * per frame.
 *
 * The backdrop is a decoration, and a decoration is never allowed to break
 * the page. If the browser has no WebGPU, if the adapter cannot be acquired,
 * if the shader fails to compile, or if the reader asked for less motion,
 * the component falls back to a CSS gradient that carries the same colours.
 * The page is complete either way.
 *
 * The whole vgpu runtime is loaded on demand. A browser without WebGPU never
 * downloads it.
 */

import { useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { cn } from '../../lib/cn';

/**
 * GpuBackdropProps are the props of the backdrop.
 */
interface GpuBackdropProps {
  /** className adds to the wrapper's own classes. */
  className?: string;
  /** opacity is how strongly the backdrop shows through. */
  opacity?: number;
}

/**
 * supportsWebGPU reports whether the browser can run the shader.
 */
export function supportsWebGPU(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return typeof (navigator as Navigator & { gpu?: unknown }).gpu !== 'undefined';
}

/**
 * GpuBackdrop draws the landing page backdrop.
 */
export function GpuBackdrop({ className, opacity = 1 }: GpuBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduced = useReducedMotion();
  const [state, setState] = useState<'pending' | 'running' | 'fallback'>(() =>
    supportsWebGPU() ? 'pending' : 'fallback',
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || reduced || !supportsWebGPU()) {
      // A moving backdrop is exactly what the reader asked not to see, so
      // the CSS gradient stands in for it.
      return;
    }

    let cancelled = false;
    let cleanup: (() => void) | undefined;

    const start = async () => {
      try {
        const [{ init, surface, effect, frameLoop, clock }, { default: shader }] =
          await Promise.all([import('vgpu'), import('./chyme-aurora.wgsl')]);

        if (cancelled) {
          return;
        }

        const gpu = await init({ powerPreference: 'low-power' });
        if (cancelled) {
          gpu.dispose();
          return;
        }

        const canvasSurface = surface(gpu, canvas, {
          dpr: [1, 1.75],
          alphaMode: 'premultiplied',
        });

        const aurora = effect(gpu, shader, {
          label: 'chyme-aurora',
          set: { uniforms: { time: 0, width: 1, height: 1, scroll: 0 } },
        });

        const timer = clock(gpu);

        const handle = frameLoop(
          gpu,
          (currentFrame) => {
            const size = canvasSurface.size;
            aurora.set({
              uniforms: {
                time: timer.time,
                width: size[0],
                height: size[1],
                scroll: getScrollProgress(),
              },
            });
            currentFrame.pass(canvasSurface, aurora);
          },
          { fps: 60 },
        );

        if (cancelled) {
          handle.stop();
          aurora.dispose();
          canvasSurface.dispose();
          gpu.dispose();
          return;
        }

        setState('running');

        cleanup = () => {
          handle.stop();
          aurora.dispose();
          canvasSurface.dispose();
          gpu.dispose();
        };
      } catch {
        // Any failure at all leaves the CSS gradient in place.
        if (!cancelled) {
          setState('fallback');
        }
      }
    };

    void start();

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [reduced]);

  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-0 overflow-hidden',
        'bg-[radial-gradient(120%_80%_at_50%_-10%,var(--color-background-purple),transparent_60%)]',
        'bg-[radial-gradient(90%_60%_at_85%_10%,var(--color-background-pink),transparent_55%)]',
        className,
      )}
      style={{ opacity }}
    >
      <canvas
        ref={canvasRef}
        className={cn(
          'size-full transition-opacity duration-700',
          state === 'running' ? 'opacity-100' : 'opacity-0',
        )}
      />
      {state === 'fallback' && (
        <div className="absolute inset-0 bg-[radial-gradient(70%_50%_at_30%_20%,rgba(226,168,61,0.18),transparent_60%)]" />
      )}
    </div>
  );
}

/**
 * getScrollProgress reports how far the page has been scrolled, 0 to 1.
 */
function getScrollProgress(): number {
  if (typeof window === 'undefined') {
    return 0;
  }
  const scrollable = document.documentElement.scrollHeight - window.innerHeight;
  if (scrollable <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, window.scrollY / scrollable));
}
