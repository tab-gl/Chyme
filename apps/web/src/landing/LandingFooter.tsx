/**
 * The landing page footer.
 */

import { ChymeWordmark } from '../brand/ChymeWordmark';

import type { AppRoute } from '../app/router';

interface LandingFooterProps {
  /** onOpenWorkspace moves to the workspace, optionally onto a given page. */
  onOpenWorkspace: (path?: AppRoute) => void;
}

const LINKS: ReadonlyArray<{
  title: string;
  items: ReadonlyArray<{ label: string; href: string; external?: boolean }>;
}> = [
  {
    title: 'Product',
    items: [
      { label: 'Features', href: '#features' },
      { label: 'Providers', href: '#providers' },
      { label: 'Developers', href: '#developers' },
    ],
  },
  {
    title: 'Workspace',
    items: [
      { label: 'Overview', href: '/app' },
      { label: 'Chat', href: '/app/chat' },
      { label: 'Vault', href: '/app/vault' },
      { label: 'Insights', href: '/app/insights' },
    ],
  },
  {
    title: 'Project',
    items: [{ label: 'GitHub', href: 'https://github.com/tab-gl/chyme', external: true }],
  },
] as const;

/**
 * LandingFooter closes the landing page.
 */
export function LandingFooter({ onOpenWorkspace }: LandingFooterProps) {
  return (
    <footer className="border-t border-[var(--color-border)] bg-[var(--color-background-card)]/40">
      <div className="mx-auto w-full max-w-6xl px-5 py-14">
        <div className="flex flex-col gap-10 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-xs">
            <ChymeWordmark height={26} />
            <p className="mt-4 text-sm leading-relaxed text-[var(--color-text-secondary)]">
              Bring-your-own-key infrastructure for AI providers. One endpoint, every model, and a
              ledger you can trust.
            </p>
          </div>

          <div className="flex gap-14">
            {LINKS.map((column) => (
              <div key={column.title}>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--color-text-disabled)]">
                  {column.title}
                </p>
                <ul className="mt-4 space-y-2.5">
                  {column.items.map((item) => (
                    <li key={`${column.title}-${item.label}`}>
                      <a
                        href={item.href}
                        {...('external' in item && item.external
                          ? { target: '_blank', rel: 'noreferrer' }
                          : {})}
                        onClick={(event) => {
                          if (item.href.startsWith('/')) {
                            event.preventDefault();
                            onOpenWorkspace(item.href as AppRoute);
                          }
                        }}
                        className="text-sm text-[var(--color-text-secondary)] transition-colors duration-200 hover:text-[var(--color-text-primary)]"
                      >
                        {item.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-12 flex flex-col gap-3 border-t border-[var(--color-border)] pt-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-[var(--color-text-disabled)]">
            © {new Date().getFullYear()} Chyme. Keys stay yours.
          </p>
          <p className="text-xs text-[var(--color-text-disabled)]">
            Built with Motion, GSAP, Lenis, and React Bits.
          </p>
        </div>
      </div>
    </footer>
  );
}
