/**
 * View transitions, done the way transitions.dev does it.
 *
 * The View Transitions API lets the browser take a picture of the page
 * before and after a change and animate between the two. What the browser
 * animates is decided by the names given to the elements: two elements with
 * the same name are understood as the same thing, before and after.
 *
 * The rule that matters for speed is the one the recipes keep repeating:
 * animate `transform` and `opacity`, and nothing else. Those two are
 * composited by the graphics processor, so the animation runs on the GPU
 * even when the page behind it is busy. A filter, a mask or a clip-path
 * takes the element off the compositor and repaints it on every frame,
 * which is exactly what makes a transition stutter.
 *
 * So the transition CSS in this file moves and fades. It does not blur.
 */

import { useCallback, useState } from 'react';

/**
 * supportsViewTransitions reports whether the browser has the API.
 */
export function supportsViewTransitions(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  return typeof document.startViewTransition === 'function';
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

/**
 * startViewTransition runs a change inside a view transition.
 *
 * When the browser has no API, or the reader asked for less motion, the
 * change is simply made. The page then behaves the same either way, which
 * is the point of the fallback.
 */
export async function startViewTransition(change: () => void | Promise<void>): Promise<void> {
  if (!supportsViewTransitions() || prefersReducedMotion()) {
    await change();
    return;
  }

  const transition = document.startViewTransition(change);

  try {
    await transition.ready;
  } catch {
    // A transition that cannot start is not worth failing a change over.
  }
  await transition.finished.catch(() => undefined);
}

/**
 * useViewTransition returns a function that runs a change inside a view
 * transition.
 */
export function useViewTransition(): (change: () => void | Promise<void>) => Promise<void> {
  return useCallback(async (change: () => void | Promise<void>) => {
    await startViewTransition(change);
  }, []);
}

/**
 * useUniqueViewTransitionName builds a name that is unique on the page.
 *
 * The name has to be unique on the page, because the browser matches the
 * elements by name. A counter keeps the names apart without the caller
 * having to think about it.
 */
const nameCounters = new Map<string, number>();

/**
 * useUniqueViewTransitionName builds a name that is unique on the page.
 */
export function useUniqueViewTransitionName(prefix: string): string {
  const [name] = useState(() => {
    const count = (nameCounters.get(prefix) ?? 0) + 1;
    nameCounters.set(prefix, count);
    return `${prefix}-${count}`;
  });

  return name;
}
