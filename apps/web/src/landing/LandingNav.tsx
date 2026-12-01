/**
 * The landing page navigation.
 *
 * A thin bar that turns solid once the reader has left the top of the page.
 * The change is a background colour and a shadow, both of which are cheap,
 * and the bar itself is composited so it never repaints the page beneath.
 */

import { useEffect, useState } from 'react';

import { ChymeWordmark } from '../brand/ChymeWordmark';
import { cn } from '../lib/cn';

interface LandingNavProps {
  /** onOpenWorkspace moves to the workspace. */
  onOpenWorkspace: () => void;
}

const SECTIONS = [
  { id: 'features', label: 'Features' },
  { id: 'providers', label: 'Providers' },
  { id: 'developers', label: 'Developers' },
];

/**
 * LandingNav is the bar at the top of the landing page.
 */
export function LandingNav({ onOpenWorkspace }: LandingNavProps) {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 24);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  return (
    <header
      className={cn(
        'fixed inset-x-0 top-0 z-50',
        'transition-[background-color,box-shadow,border-color] duration-300',
        scrolled
          ? 'border-b border-[var(--color-border)] bg-[var(--color-background-body)]/80 backdrop-blur-xl'
          : 'border-b border-transparent',
      )}
    >
      <nav className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-5">
        <a
          href="#top"
          className="rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--color-accent)]"
          aria-label="Chyme, back to the top"
        >
          <ChymeWordmark height={26} />
        </a>

        <ul className="hidden items-center gap-7 md:flex">
          {SECTIONS.map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="text-sm text-[var(--color-text-secondary)] transition-colors duration-200 hover:text-[var(--color-text-primary)]"
              >
                {section.label}
              </a>
            </li>
          ))}
        </ul>

        <button
          type="button"
          onClick={onOpenWorkspace}
          className={cn(
            'rounded-full border border-[var(--color-border-emphasized)] bg-[var(--color-background-card)]',
            'px-4 py-2 text-sm font-semibold text-[var(--color-text-primary)]',
            'transition-[transform,box-shadow] duration-200 will-change-transform',
            'hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-14px_rgba(0,0,0,0.4)]',
          )}
        >
          Open the workspace
        </button>
      </nav>
    </header>
  );
}
