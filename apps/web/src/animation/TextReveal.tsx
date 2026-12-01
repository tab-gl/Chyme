/**
 * Text that arrives a word at a time.
 *
 * Each word sits in a clipped box, and the word itself slides up into it.
 * The movement is a `transform`, so the compositor carries it — a reveal
 * that animates the text's own height or position would repaint the
 * headline on every frame instead.
 *
 * The words are revealed in the order they are read, which is what makes
 * the effect feel like the sentence is being spoken rather than dropped in.
 *
 * The reveal is driven by GSAP rather than by an intersection observer, so
 * a reader who jumps to the bottom of the page still finds every heading
 * in place.
 */

import { createElement, useEffect, useState, type ReactNode } from 'react';

import { gsap, prefersReducedMotion, registerGsapPlugins } from './gsapPlugins';

/**
 * TextRevealTrigger says when the words are revealed.
 */
type TextRevealTrigger = 'load' | 'scroll';

/**
 * rootCounters names each reveal on the page.
 */
const rootCounters = { current: 0 };

interface TextRevealProps {
  /** children are the words of the sentence. */
  children: string;
  /** as is the element the text is rendered as. */
  as?: 'span' | 'h1' | 'h2' | 'h3' | 'p' | 'div';
  /** className adds to the element's own classes. */
  className?: string;
  /** delay is how long the reveal waits before it starts, in seconds. */
  delay?: number;
  /** stagger is the delay between the words, in seconds. */
  stagger?: number;
  /** trigger is when the words are revealed. */
  trigger?: TextRevealTrigger;
}

/**
 * TextReveal animates a sentence word by word.
 */
export function TextReveal({
  children,
  as = 'span',
  className,
  delay = 0,
  stagger = 0.055,
  trigger = 'scroll',
}: TextRevealProps) {
  // The reveal finds its own words in the document, so the element itself
  // does not have to hand over a ref.
  const [rootId] = useState(() => {
    rootCounters.current += 1;
    return `chyme-reveal-${rootCounters.current}`;
  });

  const words = children.split(' ').filter((word) => word.length > 0);

  useEffect(() => {
    registerGsapPlugins();

    if (prefersReducedMotion()) {
      // The words are already in their final place in the stylesheet, so
      // there is nothing to undo and nothing to animate.
      return;
    }

    const root = document.querySelector<HTMLElement>(`[data-reveal-root="${rootId}"]`);
    if (!root) {
      return;
    }

    const wordElements = Array.from(root.querySelectorAll<HTMLElement>('[data-reveal-word]'));
    if (wordElements.length === 0) {
      return;
    }

    gsap.set(wordElements, { yPercent: 115 });

    const vars: gsap.TweenVars = {
      yPercent: 0,
      duration: 0.75,
      delay,
      stagger,
      ease: 'power3.out',
    };

    if (trigger === 'scroll') {
      vars.scrollTrigger = { trigger: root, start: 'top 88%', once: true };
    }

    const tween = gsap.to(wordElements, vars);

    return () => {
      tween.scrollTrigger?.kill();
      tween.kill();
      gsap.set(wordElements, { clearProps: 'transform' });
    };
  }, [children, delay, rootId, stagger, trigger]);

  const Tag = as;

  return createElement(
    Tag,
    { className, 'data-reveal-root': rootId },
    words.map((word, index) => (
      <span key={`${word}-${index}`}>
        <span className="inline-block overflow-hidden align-bottom">
          <span data-reveal-word className="inline-block will-change-transform">
            {word}
          </span>
        </span>
        {/* The space sits outside the clipped box, so the words still wrap. */}
        {index < words.length - 1 ? ' ' : ''}
      </span>
    )),
  );
}

/**
 * RevealGroup staggers the elements inside it as they come into view.
 */
export function RevealGroup({
  children,
  className,
  delay,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  return (
    <div className={className} data-reveal-group data-reveal-delay={delay}>
      {children}
    </div>
  );
}

/**
 * RevealItem is one child of a RevealGroup.
 */
export function RevealItem({
  children,
  className,
  delay,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  return (
    <div className={className} data-reveal data-reveal-delay={delay}>
      {children}
    </div>
  );
}
