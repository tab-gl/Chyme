/**
 * GSAP setup.
 *
 * GSAP is the engine behind the scroll work on the landing page. It is
 * registered once, at module load, so the plugin is only ever attached a
 * single time — GSAP warns when a plugin is registered twice.
 */

import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

let registered = false;

/**
 * registerGsapPlugins attaches the GSAP plugins Chyme uses.
 */
export function registerGsapPlugins(): void {
  if (registered) {
    return;
  }
  gsap.registerPlugin(ScrollTrigger);
  registered = true;
}

/**
 * prefersReducedMotion reports whether the reader asked for less motion.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export { gsap, ScrollTrigger };
