/**
 * Motion.
 *
 * Motion (the library formerly known as Framer Motion) handles the states
 * that belong to an element rather than to the scroll: how a panel arrives,
 * how a button answers the pointer, how a number counts itself up.
 *
 * The same rule applies here as everywhere else in the animation layer:
 * transform and opacity are animated, so the compositor carries the work.
 */

import type { Transition, Variants } from 'motion/react';

/**
 * easing is the curve Chyme uses for entrances.
 *
 * It starts quickly and settles slowly, which reads as confident rather
 * than as slow.
 */
export const easing = [0.22, 1, 0.36, 1] as const;

/**
 * spring is the spring used for interactions that follow the pointer.
 */
export const spring: Transition = {
  type: 'spring',
  stiffness: 320,
  damping: 28,
  mass: 0.8,
};

/**
 * fadeUp is the entrance used by most of the landing page.
 */
export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 24 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.6, ease: easing },
  },
};

/**
 * fadeIn is the plain entrance, for elements that should not move.
 */
export const fadeIn: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.7, ease: easing } },
};

/**
 * scaleIn is the entrance used by cards that grow into place.
 */
export const scaleIn: Variants = {
  hidden: { opacity: 0, scale: 0.94 },
  visible: {
    opacity: 1,
    scale: 1,
    transition: { duration: 0.55, ease: easing },
  },
};

/**
 * staggerChildren is the delay between the children of a list.
 */
export const staggerChildren = (delay = 0.08): Variants => ({
  hidden: {},
  visible: { transition: { staggerChildren: delay, delayChildren: 0.05 } },
});
