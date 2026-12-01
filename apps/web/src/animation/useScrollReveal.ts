/**
 * Scroll orchestration.
 *
 * GSAP's ScrollTrigger watches the scroll position and drives the animations
 * that belong to it: the panels that rise as they come into view, the
 * headline that drifts slower than the page.
 *
 * Two rules keep this cheap.
 *
 * The first is that everything animated on scroll moves with `transform` and
 * `opacity` only. Those are the two properties the compositor can animate
 * without repainting the element, which is the difference between a page
 * that glides and a page that stutters.
 *
 * The second is that the work stops when it is not needed. The triggers are
 * killed when the component unmounts, and nothing at all is set up when the
 * reader asked for less motion — the page is then simply a page.
 *
 * ScrollTrigger is used rather than an intersection observer on purpose: a
 * reader who jumps to the bottom of the page with the anchor bar must still
 * find every section visible. An observer only ever hears about elements
 * that crossed the viewport, and a jump can skip past them entirely.
 */

import { useEffect, useRef } from 'react';

import { gsap, prefersReducedMotion, registerGsapPlugins, ScrollTrigger } from './gsapPlugins';

/**
 * ScrollRevealOptions are the options of the hook.
 */
interface ScrollRevealOptions {
  /** y is how far the elements travel as they come into view, in pixels. */
  y?: number;
  /** duration is how long the reveal takes, in seconds. */
  duration?: number;
  /** stagger is the delay between the elements of a group, in seconds. */
  stagger?: number;
  /** start is where in the viewport the reveal begins. */
  start?: string;
}

/**
 * useScrollReveal animates the marked elements as the reader scrolls.
 *
 * Elements are marked with `data-reveal`. A container marked with
 * `data-reveal-group` staggers the elements inside it. The hook returns a
 * ref for the container that holds them.
 */
export function useScrollReveal(options: ScrollRevealOptions = {}) {
  const { y = 26, duration = 0.7, stagger = 0.08, start = 'top 88%' } = options;

  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }

    registerGsapPlugins();

    if (prefersReducedMotion()) {
      // The elements are already in their final place in the stylesheet, so
      // there is nothing to undo and nothing to animate.
      return;
    }

    const context = gsap.context(() => {
      const groups = gsap.utils.toArray<HTMLElement>('[data-reveal-group]', root);
      const groupElements = new Map<HTMLElement, HTMLElement[]>();

      for (const group of groups) {
        groupElements.set(group, gsap.utils.toArray<HTMLElement>('[data-reveal]', group));
      }

      const claimed = new Set<HTMLElement>();
      for (const elements of groupElements.values()) {
        for (const element of elements) {
          claimed.add(element);
        }
      }

      const reveal = (element: HTMLElement, delay: number) => {
        const extra = Number(element.dataset.revealDelay ?? 0);
        gsap.fromTo(
          element,
          { autoAlpha: 0, y },
          {
            autoAlpha: 1,
            y: 0,
            duration,
            delay: delay + extra,
            ease: 'power3.out',
            // Only transform and opacity are animated, so the compositor
            // carries the whole reveal.
            clearProps: 'transform',
            scrollTrigger: { trigger: element, start, once: true },
          },
        );
      };

      for (const [, elements] of groupElements) {
        elements.forEach((element, index) => {
          reveal(element, index * stagger);
        });
      }

      for (const element of gsap.utils.toArray<HTMLElement>('[data-reveal]', root)) {
        if (!claimed.has(element)) {
          reveal(element, 0);
        }
      }
    }, root);

    return () => {
      context.revert();
    };
  }, [duration, stagger, start, y]);

  return rootRef;
}

/**
 * useParallax drifts an element against the scroll.
 *
 * The movement is small on purpose: a parallax layer that travels too far
 * reads as a mistake rather than as depth.
 */
export function useParallax<T extends HTMLElement>(strength = 0.12) {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }

    registerGsapPlugins();

    if (prefersReducedMotion()) {
      return;
    }

    const context = gsap.context(() => {
      gsap.fromTo(
        node,
        { yPercent: -strength * 100 },
        {
          yPercent: strength * 100,
          ease: 'none',
          scrollTrigger: {
            trigger: node,
            start: 'top bottom',
            end: 'bottom top',
            scrub: 0.6,
          },
        },
      );
    }, node);

    return () => {
      context.revert();
    };
  }, [strength]);

  return ref;
}

/**
 * useScrollProgress tracks how far the page has been scrolled.
 *
 * The value is written into a ref rather than into state, so reading it
 * inside a render loop costs nothing.
 */
export function useScrollProgress(): { current: number } {
  const progress = useRef(0);

  useEffect(() => {
    const update = () => {
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      progress.current = scrollable > 0 ? Math.min(1, Math.max(0, window.scrollY / scrollable)) : 0;
    };

    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });

    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return progress;
}

/**
 * refreshScrollTriggers re-measures the scroll animations.
 *
 * The page changes height when the fonts load or when the window is
 * resized, and ScrollTrigger needs to be told about it.
 */
export function refreshScrollTriggers(): void {
  if (typeof window === 'undefined') {
    return;
  }
  ScrollTrigger.refresh();
}
