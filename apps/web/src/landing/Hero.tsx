/**
 * The hero.
 *
 * The headline arrives a word at a time over the aurora backdrop, and the
 * buttons underneath answer the pointer with a small magnetic pull. Nothing
 * here animates a property the compositor cannot carry.
 */

import { motion } from 'motion/react';
import { useRef } from 'react';
import { useTheme } from '@astryxdesign/core/theme';

import { Aurora } from '../components/vendor/Aurora';
import { ShinyText } from '../components/vendor/ShinyText';
import { StarBorder } from '../components/vendor/StarBorder';
import { TextReveal, RevealGroup, RevealItem } from '../animation/TextReveal';
import { cn } from '../lib/cn';
import { Marquee } from '../components/vendor/Marquee';
import { HeroConsole } from './HeroConsole';
import { PROVIDERS } from './providers';

interface HeroProps {
  /** onOpenWorkspace moves to the workspace. */
  onOpenWorkspace: () => void;
}

const AURORA_STOPS = ['#E8590C', '#F86800', '#FFC24B'];

/**
 * Hero is the first thing a reader sees.
 */
export function Hero({ onOpenWorkspace }: HeroProps) {
  const { mode, token } = useTheme();
  const light = mode === 'light';
  const textAccent = token('--color-text-accent') || '#E8590C';
  const accent = token('--color-accent') || '#E8590C';
  const onAccent = token('--color-on-accent') || '#241103';
  const borderTrack = light ? 'rgba(36, 17, 3, 0.4)' : 'rgba(255, 226, 179, 0.35)';

  return (
    <section id="top" className="relative isolate overflow-hidden pt-32 pb-20 sm:pt-40">
      <Aurora
        className="pointer-events-none absolute inset-0 -z-10"
        colorStops={AURORA_STOPS}
        height={0.45}
        layers={2}
        lightMode={light}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-40 bg-gradient-to-b from-[var(--color-background-body)] to-transparent"
      />

      <div className="mx-auto w-full max-w-6xl px-5">
        <div className="mx-auto max-w-3xl text-center">
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
            className="mb-7 inline-flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-background-card)]/70 px-3.5 py-1.5 text-xs font-medium text-[var(--color-text-secondary)] backdrop-blur"
          >
            <span className="relative flex size-1.5">
              <span
                aria-hidden="true"
                className="absolute inline-flex size-full rounded-full bg-[var(--color-accent)] motion-safe:animate-[chyme-pulse-ring_2.4s_ease-out_infinite]"
              />
              <span className="relative inline-flex size-1.5 rounded-full bg-[var(--color-accent)]" />
            </span>
            Bring your own keys — every provider, one endpoint
          </motion.div>

          <h1 className="text-balance text-4xl font-bold leading-[1.05] tracking-tight text-[var(--color-text-primary)] sm:text-6xl">
            <TextReveal as="span" className="block">
              Every model you can reach.
            </TextReveal>
            <ShinyText
              text="One key that never leaves."
              color={textAccent}
              shineColor={light ? '#FFF3E0' : '#FFFFFF'}
              speed={2.6}
              trigger="loop"
              className="font-editorial block"
            />
          </h1>

          <RevealGroup className="mx-auto mt-7 max-w-2xl" delay={0.45}>
            <RevealItem>
              <p className="text-pretty text-base leading-relaxed text-[var(--color-text-secondary)] sm:text-lg">
                Chyme speaks to every OpenAI- and Anthropic-compatible provider you have a key for,
                pools your tokens into one endpoint, and moves to the next best model the moment one
                of them fails.
              </p>
            </RevealItem>

            <RevealItem>
              <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
                <MagneticCta onClick={onOpenWorkspace} accent={accent} onAccent={onAccent} track={borderTrack}>
                  Open the workspace
                </MagneticCta>
                <a
                  href="#developers"
                  className={cn(
                    'rounded-full border border-[var(--color-border)] px-5 py-2.5 text-sm font-semibold',
                    'text-[var(--color-text-primary)] transition-[transform,box-shadow] duration-200 will-change-transform',
                    'hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-14px_rgba(0,0,0,0.35)]',
                  )}
                >
                  See the API
                </a>
              </div>
            </RevealItem>
          </RevealGroup>
        </div>

        <div className="mt-12 sm:mt-14">
          <HeroConsole />
        </div>

        <div className="mt-14 sm:mt-16">
          <p className="mb-4 text-center text-xs font-medium uppercase tracking-[0.18em] text-[var(--color-text-disabled)]">
            Works with the providers you already use
          </p>
          <Marquee duration={38} pauseOnHover>
            {PROVIDERS.map((provider) => (
              <span
                key={provider.id}
                className="flex items-center gap-2 whitespace-nowrap text-sm font-medium text-[var(--color-text-secondary)]"
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: provider.colour }}
                />
                {provider.name}
              </span>
            ))}
          </Marquee>
        </div>
      </div>
    </section>
  );
}

/**
 * MagneticCta pulls a little towards the pointer.
 *
 * The pull is small on purpose — enough to feel alive, not enough to make
 * the button feel loose. The light that travels the outline is a StarBorder,
 * so the call to action reads the same on any background. The movement is a
 * `transform`, so it is free.
 */
function MagneticCta({
  children,
  onClick,
  accent,
  onAccent,
  track,
}: {
  children: React.ReactNode;
  onClick: () => void;
  accent: string;
  onAccent: string;
  track: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);

  return (
    <div
      ref={ref}
      className="inline-block will-change-transform"
      onMouseMove={(event) => {
        const node = ref.current;
        if (!node) {
          return;
        }
        const bounds = node.getBoundingClientRect();
        const x = (event.clientX - bounds.left - bounds.width / 2) / bounds.width;
        const y = (event.clientY - bounds.top - bounds.height / 2) / bounds.height;
        node.style.transform = `translate3d(${x * 6}px, ${y * 4 - 1}px, 0)`;
      }}
      onMouseLeave={() => {
        const node = ref.current;
        if (node) {
          node.style.transform = 'translate3d(0, 0, 0)';
        }
      }}
    >
      <StarBorder
        as="button"
        onClick={onClick}
        radius={999}
        thickness={1.5}
        duration={3.6}
        glow={0.7}
        hover="lap"
        backgroundColor={accent}
        textColor={onAccent}
        borderColor={track}
        color="#FFE9C7"
        className="text-sm font-semibold focus-visible:outline-[var(--color-accent)]"
      >
        {children}
      </StarBorder>
    </div>
  );
}
