/**
 * The landing page.
 *
 * The page is put together from the animation layer: Lenis smooths the
 * scroll, GSAP drives what belongs to the scroll, Motion handles the states
 * that belong to an element, and the aurora backdrop is drawn on the graphics
 * processor. Each layer stands down on its own when the browser cannot do
 * what it asks, so the page always works.
 */

import { useSmoothScroll } from '../animation/useSmoothScroll';
import { useScrollReveal } from '../animation/useScrollReveal';
import { CtaBand } from './CtaBand';
import { DeveloperSection } from './DeveloperSection';
import { FeatureBento } from './FeatureBento';
import { Hero } from './Hero';
import { HowItWorks } from './HowItWorks';
import { LandingFooter } from './LandingFooter';
import { LandingNav } from './LandingNav';
import { ProviderStrip } from './ProviderStrip';

import type { AppRoute } from '../app/router';

interface LandingPageProps {
  /** onOpenWorkspace moves to the workspace, optionally onto a given page. */
  onOpenWorkspace: (path?: AppRoute) => void;
}

/**
 * LandingPage is the page a reader lands on.
 */
export function LandingPage({ onOpenWorkspace }: LandingPageProps) {
  useSmoothScroll();
  const revealRoot = useScrollReveal();

  return (
    <div ref={revealRoot} className="relative min-h-screen overflow-x-clip">
      <LandingNav onOpenWorkspace={onOpenWorkspace} />
      <main>
        <Hero onOpenWorkspace={onOpenWorkspace} />
        <FeatureBento onOpenWorkspace={onOpenWorkspace} />
        <ProviderStrip />
        <HowItWorks />
        <DeveloperSection onOpenWorkspace={onOpenWorkspace} />
        <CtaBand onOpenWorkspace={() => onOpenWorkspace()} />
      </main>
      <LandingFooter onOpenWorkspace={onOpenWorkspace} />
    </div>
  );
}
