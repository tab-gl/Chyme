/**
 * The feature bento.
 *
 * The grid is the shape of the product: a set of panels of different sizes
 * that together explain what Chyme does. The panels come from MagicUI's
 * bento grid and magic card — both MIT licensed — adapted to the Chyme
 * theme and to TypeScript.
 *
 * The hover light on each card is a radial gradient that follows the
 * pointer. It is painted on a separate layer, so the card's contents are
 * never repainted when the light moves.
 */

import type { ReactNode } from 'react';

import { RevealGroup, RevealItem } from '../animation/TextReveal';
import { BentoCard, BentoGrid } from '../components/vendor/BentoGrid';
import { DotPattern } from '../components/vendor/DotPattern';
import { MagicCard } from '../components/vendor/MagicCard';
import { CountUp } from '../components/vendor/CountUp';
import { cn } from '../lib/cn';
import { SectionHeading } from './SectionHeading';

import type { AppRoute } from '../app/router';

interface FeatureBentoProps {
  /** onOpenWorkspace moves to the workspace, optionally onto a given page. */
  onOpenWorkspace: (path?: AppRoute) => void;
}

/**
 * FeatureBento is the grid of product panels.
 */
export function FeatureBento({ onOpenWorkspace }: FeatureBentoProps) {
  return (
    <section
      id="features"
      className="relative mx-auto w-full max-w-6xl scroll-mt-20 px-5 py-20 sm:py-28"
    >
      <SectionHeading
        eyebrow="What Chyme does"
        title="Everything a model gateway needs, in one place."
        description="Chyme is not another chat window. It is the layer underneath every chat window — keys, routing, tools, skills, and the numbers to prove what it cost."
      />

      <RevealGroup className="mt-14">
        <BentoGrid columns={3}>
          {/* One endpoint */}
          <RevealItem className="sm:col-span-2 lg:col-span-2">
            <MagicCard className="h-full" gradientColor="rgba(248, 104, 0, 0.14)">
              <div className="flex h-full flex-col justify-between gap-6">
                <div className="max-w-md">
                  <Tag>One endpoint</Tag>
                  <h3 className="mt-3 text-xl font-semibold tracking-tight text-[var(--color-text-primary)]">
                    Talk to every provider the way you already talk to one.
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                    The same request works against OpenAI, Anthropic, Gemini, Groq, Mistral,
                    Cerebras, OpenRouter, and Hugging Face. The response comes back in the shape you
                    asked for.
                  </p>
                </div>
                <CodePanel
                  lines={[
                    { text: 'curl https://api.chyme.dev/v1/chat/completions \\', tone: 'muted' },
                    { text: '  -H "Authorization: Bearer $CHYME_KEY" \\', tone: 'muted' },
                    { text: '  -d \'{"model":"anthropic/claude-opus-4",', tone: 'plain' },
                    {
                      text: '       "messages":[{"role":"user","content":"hello"}]}\'',
                      tone: 'plain',
                    },
                  ]}
                />
              </div>
            </MagicCard>
          </RevealItem>

          {/* Failover */}
          <RevealItem>
            <MagicCard className="h-full" gradientColor="rgba(120, 119, 198, 0.18)">
              <div className="flex h-full flex-col justify-between gap-6">
                <div>
                  <Tag>Fails over on its own</Tag>
                  <h3 className="mt-3 text-lg font-semibold tracking-tight text-[var(--color-text-primary)]">
                    The next best model takes over.
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                    When a provider rate-limits, times out, or refuses, Chyme moves down the
                    fallback chain and keeps the answer coming.
                  </p>
                </div>
                <FailoverChain />
              </div>
            </MagicCard>
          </RevealItem>

          {/* Tokens pooled */}
          <RevealItem>
            <BentoCard className="h-full" label="Tokens pooled">
              <div className="flex h-full flex-col justify-between gap-6">
                <div>
                  <Tag>Tokens pooled</Tag>
                  <h3 className="mt-3 text-lg font-semibold tracking-tight text-[var(--color-text-primary)]">
                    One balance, wherever the work lands.
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                    Usage from every attempt is counted together, including the ones that failed, so
                    the numbers match what you were billed.
                  </p>
                </div>
                <div className="flex items-end gap-3">
                  <span className="text-4xl font-bold tracking-tight text-[var(--color-text-primary)]">
                    <CountUp to={8} />
                  </span>
                  <span className="pb-1 text-sm text-[var(--color-text-secondary)]">
                    providers, one
                    <br />
                    ledger
                  </span>
                </div>
              </div>
            </BentoCard>
          </RevealItem>

          {/* Tools */}
          <RevealItem>
            <MagicCard className="h-full" gradientColor="rgba(96, 165, 250, 0.16)">
              <div className="flex h-full flex-col justify-between gap-6">
                <div>
                  <Tag>Tools</Tag>
                  <h3 className="mt-3 text-lg font-semibold tracking-tight text-[var(--color-text-primary)]">
                    Let the model reach out.
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                    Register an HTTP endpoint and the model can call it. Chyme executes the round,
                    feeds the result back, and keeps the tool arguments out of the prompt.
                  </p>
                </div>
                <ToolSteps />
              </div>
            </MagicCard>
          </RevealItem>

          {/* Skills */}
          <RevealItem>
            <BentoCard className="h-full" label="Skills">
              <div className="flex h-full flex-col justify-between gap-6">
                <div>
                  <Tag>Skills</Tag>
                  <h3 className="mt-3 text-lg font-semibold tracking-tight text-[var(--color-text-primary)]">
                    Teach it once, reuse it everywhere.
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                    A skill is a named instruction with a model tier. Chyme picks the skill that
                    fits the model it ended up on.
                  </p>
                </div>
                <div className="space-y-2">
                  {[
                    { name: 'terse-review', tier: 'frontier' },
                    { name: 'fast-triage', tier: 'fast' },
                    { name: 'release-notes', tier: 'balanced' },
                  ].map((skill) => (
                    <div
                      key={skill.name}
                      className="flex items-center justify-between rounded-lg border border-[var(--color-border)] bg-[var(--color-background-body)]/60 px-3 py-2"
                    >
                      <code className="text-xs text-[var(--color-text-primary)]">{skill.name}</code>
                      <span className="text-[0.65rem] uppercase tracking-wide text-[var(--color-text-disabled)]">
                        {skill.tier}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </BentoCard>
          </RevealItem>

          {/* Encrypted */}
          <RevealItem className="sm:col-span-2 lg:col-span-2">
            <MagicCard className="h-full" gradientColor="rgba(52, 211, 153, 0.13)">
              <div className="flex h-full flex-col justify-between gap-6 md:flex-row md:items-end">
                <div className="max-w-md">
                  <Tag>Encrypted at rest</Tag>
                  <h3 className="mt-3 text-xl font-semibold tracking-tight text-[var(--color-text-primary)]">
                    Your keys are stored sealed, scoped to you, and never returned.
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
                    Every credential is wrapped in AES-256-GCM with its own key, bound to your
                    account. The API sends a key to the provider and keeps the plaintext to itself.
                  </p>
                  <button
                    type="button"
                    onClick={() => onOpenWorkspace('/app/vault')}
                    className={cn(
                      'mt-5 rounded-full border border-[var(--color-border-emphasized)] px-4 py-2',
                      'text-sm font-semibold text-[var(--color-text-primary)]',
                      'transition-[transform,box-shadow] duration-200 will-change-transform',
                      'hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-14px_rgba(0,0,0,0.4)]',
                    )}
                  >
                    Open the vault
                  </button>
                </div>
                <DotPattern className="hidden h-40 w-full max-w-56 md:block" />
              </div>
            </MagicCard>
          </RevealItem>
        </BentoGrid>
      </RevealGroup>
    </section>
  );
}

/**
 * Tag is the small label at the top of a panel.
 */
function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-[var(--color-border)] px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-[var(--color-text-secondary)]">
      {children}
    </span>
  );
}

/**
 * CodePanel shows a snippet of code.
 */
function CodePanel({ lines }: { lines: { text: string; tone: 'plain' | 'muted' }[] }) {
  return (
    <pre className="overflow-x-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-background-body)]/70 p-4 text-left text-[0.7rem] leading-relaxed text-[var(--color-text-secondary)]">
      <code>
        {lines.map((line, index) => (
          <span
            key={index}
            className={cn(
              'block whitespace-pre',
              line.tone === 'muted' && 'text-[var(--color-text-disabled)]',
            )}
          >
            {line.text}
          </span>
        ))}
      </code>
    </pre>
  );
}

/**
 * FailoverChain shows the order the models are tried in.
 */
function FailoverChain() {
  const steps = ['gpt-4.1', 'claude-opus-4', 'gemini-2.5-pro', 'llama-3.3-70b'];

  return (
    <div className="relative space-y-2">
      {steps.map((step, index) => (
        <div
          key={step}
          data-reveal
          className={cn(
            'flex items-center justify-between rounded-lg border px-3 py-2 text-xs',
            index === 0
              ? 'border-[var(--color-accent)]/40 bg-[var(--color-accent-muted)] text-[var(--color-text-primary)]'
              : 'border-[var(--color-border)] bg-[var(--color-background-body)]/60 text-[var(--color-text-secondary)]',
          )}
        >
          <code>{step}</code>
          <span className="text-[0.6rem] uppercase tracking-wide text-[var(--color-text-disabled)]">
            {index === 0 ? 'first' : `fallback ${index}`}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * ToolSteps shows the shape of a tool round.
 */
function ToolSteps() {
  const steps = [
    { label: 'model asks for a tool', accent: true },
    { label: 'chyme runs the endpoint', accent: false },
    { label: 'result goes back to the model', accent: false },
  ];

  return (
    <ol className="space-y-2">
      {steps.map((step, index) => (
        <li key={step.label} className="flex items-center gap-3 text-xs">
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-full text-[0.6rem] font-bold',
              step.accent
                ? 'bg-[var(--color-accent)] text-[var(--color-on-accent)]'
                : 'bg-[var(--color-background-body)] text-[var(--color-text-secondary)] ring-1 ring-[var(--color-border)]',
            )}
          >
            {index + 1}
          </span>
          <span className="text-[var(--color-text-secondary)]">{step.label}</span>
        </li>
      ))}
    </ol>
  );
}
