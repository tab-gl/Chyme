/**
 * Smooth scrolling.
 *
 * Lenis takes over the scroll of the page and animates it, so a wheel or a
 * trackpad moves the page the way a reader expects rather than in the
 * jumpy way the browser does it by default.
 *
 * The page keeps working without it: the hook only takes over when the
 * browser can do it, and it stands down completely when the reader asked
 * for less motion.
 */

import { useEffect } from 'react';
import Lenis from 'lenis';

import { prefersReducedMotion } from './viewTransition';

/**
 * useSmoothScroll gives the page a smooth scroll.
 *
 * The scroller is torn down when the page unmounts, and it never starts
 * when the reader asked for less motion.
 */
export function useSmoothScroll(): void {
  useEffect(() => {
    if (prefersReducedMotion()) {
      return;
    }
    if (typeof window === 'undefined') {
      return;
    }

    const lenis = new Lenis({
      duration: 1.1,
      easing: (value: number) => Math.min(1, 1.001 - Math.pow(2, -10 * value)),
      smoothWheel: true,
      touchMultiplier: 1.4,
    });

    let frame = 0;
    const raf = (time: number) => {
      lenis.raf(time);
      frame = window.requestAnimationFrame(raf);
    };
    frame = window.requestAnimationFrame(raf);

    return () => {
      window.cancelAnimationFrame(frame);
      lenis.destroy();
    };
  }, []);
}
