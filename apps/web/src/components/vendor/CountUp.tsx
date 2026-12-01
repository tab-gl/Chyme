/**
 * A number that counts itself up.
 *
 * Adapted from ReactBits' `CountUp` (https://reactbits.dev), which is
 * published under the MIT licence with a Commons Clause. The implementation
 * here is Chyme's own: it uses Motion's `animate` on a motion value, and
 * the rendered text is derived from that value rather than kept in React
 * state, so the counter never re-renders the tree around it.
 *
 * The count only runs once, the first time the number comes into view. A
 * reader who asked for less motion is shown the final value straight away.
 */

import { animate, motion, useInView, useMotionValue, useTransform } from 'motion/react';
import { useEffect, useRef } from 'react';

import { prefersReducedMotion } from '../../animation/gsapPlugins';

interface CountUpProps {
  /** to is the number the counter finishes on. */
  to: number;
  /** from is the number the counter starts on. */
  from?: number;
  /** duration is how long the count takes, in seconds. */
  duration?: number;
  /** decimals is how many digits are shown after the point. */
  decimals?: number;
  /** prefix is written before the number. */
  prefix?: string;
  /** suffix is written after the number. */
  suffix?: string;
  /** separator is written between the thousands. */
  separator?: string;
  /** className adds to the number's own classes. */
  className?: string;
}

/**
 * CountUp counts to a number when it comes into view.
 */
export function CountUp({
  to,
  from = 0,
  duration = 1.6,
  decimals = 0,
  prefix = '',
  suffix = '',
  separator = ',',
  className,
}: CountUpProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInView(ref, { once: true, margin: '-12% 0px' });

  const value = useMotionValue(from);
  const text = useTransform(value, (latest) => format(latest, decimals, separator));

  useEffect(() => {
    if (!inView) {
      return;
    }
    if (prefersReducedMotion()) {
      value.set(to);
      return;
    }
    const controls = animate(value, to, { duration, ease: [0.16, 1, 0.3, 1] });
    return () => {
      controls.stop();
    };
  }, [duration, inView, to, value]);

  return (
    <span ref={ref} className={className} aria-label={`${prefix}${to}${suffix}`}>
      {prefix}
      <motion.span>{text}</motion.span>
      {suffix}
    </span>
  );
}

/**
 * format writes a number with its decimals and thousands separator.
 */
function format(value: number, decimals: number, separator: string): string {
  const fixed = value.toFixed(decimals);
  const parts = fixed.split('.');
  const whole = parts[0] ?? '0';
  const fraction = parts[1];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  return fraction ? `${grouped}.${fraction}` : grouped;
}
