/**
 * The workspace.
 *
 * The signed-in half of Chyme: the shell, the navigation, and the pages
 * behind it. The landing page lives at `/`; this is `/app` and its pages.
 */

import { AppShell } from '@astryxdesign/core/AppShell';
import { Badge } from '@astryxdesign/core/Badge';
import { Divider } from '@astryxdesign/core/Divider';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';

import { ChatDotsIcon } from '@solar-icons/react/bold/chat-dots';
import { FingerprintIcon } from '@solar-icons/react/bold/fingerprint';
import { GraphIcon } from '@solar-icons/react/bold/graph';
import { KeyIcon } from '@solar-icons/react/bold/key';
import { LayersIcon } from '@solar-icons/react/bold/layers';
import { MagicWandIcon } from '@solar-icons/react/bold/magic-wand';
import { ShieldCheckIcon } from '@solar-icons/react/bold/shield-check';
import { ArrowLeftIcon } from '@solar-icons/react/bold/arrow-left';

import { lazy, Suspense, type MouseEvent, type ReactNode } from 'react';

import { AccountPanel } from '../components/AccountPanel';
import { ThemeModeToggle } from '../components/ThemeModeToggle';
import { ChymeLogo } from '../brand/ChymeWordmark';
import type { AppRoute } from '../app/router';

// Every page is its own chunk: navigating to one downloads exactly what it
// needs, and the shell paints immediately.
const OverviewPage = lazy(() =>
  import('./pages/OverviewPage').then((module) => ({ default: module.OverviewPage })),
);
const ChatPage = lazy(() =>
  import('./pages/ChatPage').then((module) => ({ default: module.ChatPage })),
);
const VaultPage = lazy(() =>
  import('./pages/VaultPage').then((module) => ({ default: module.VaultPage })),
);
const ToolsPage = lazy(() =>
  import('./pages/ToolsPage').then((module) => ({ default: module.ToolsPage })),
);
const ModelsPage = lazy(() =>
  import('./pages/ModelsPage').then((module) => ({ default: module.ModelsPage })),
);
const InsightsPage = lazy(() =>
  import('./pages/InsightsPage').then((module) => ({ default: module.InsightsPage })),
);
const ApiKeysPage = lazy(() =>
  import('./pages/ApiKeysPage').then((module) => ({ default: module.ApiKeysPage })),
);

interface WorkspaceShellProps {
  /** The current route under /app. */
  route: AppRoute;
  /** Navigate to another page. */
  onNavigate: (path: AppRoute) => void;
  /** Navigate back to the landing page. */
  onOpenLanding: () => void;
}

const NAV_SECTIONS: ReadonlyArray<{
  title: string;
  items: ReadonlyArray<{
    route: AppRoute;
    label: string;
    icon: ReactNode;
    badge?: string;
  }>;
}> = [
  {
    title: 'Workspace',
    items: [
      { route: '/app', label: 'Overview', icon: <FingerprintIcon size={20} aria-hidden /> },
      { route: '/app/chat', label: 'Chat', icon: <ChatDotsIcon size={20} aria-hidden /> },
      { route: '/app/vault', label: 'Vault', icon: <ShieldCheckIcon size={20} aria-hidden /> },
      {
        route: '/app/tools',
        label: 'Tools & skills',
        icon: <MagicWandIcon size={20} aria-hidden />,
      },
      { route: '/app/models', label: 'Models', icon: <LayersIcon size={20} aria-hidden /> },
      { route: '/app/insights', label: 'Insights', icon: <GraphIcon size={20} aria-hidden /> },
      { route: '/app/keys', label: 'API keys', icon: <KeyIcon size={20} aria-hidden /> },
    ],
  },
];

/**
 * WorkspaceShell is the signed-in application.
 */
export function WorkspaceShell({ route, onNavigate, onOpenLanding }: WorkspaceShellProps) {
  const navigate = (path: AppRoute) => (event: MouseEvent) => {
    event.preventDefault();
    onNavigate(path);
  };

  return (
    <AppShell
      contentPadding={0}
      sideNav={
        <SideNav
          collapsible
          resizable={{ defaultWidth: 280, minWidth: 220, maxWidth: 380 }}
          header={
            <SideNavHeading
              heading="Chyme"
              icon={<ChymeLogo height={22} alt="" />}
              subheading="BYOK AI infrastructure"
            />
          }
          footer={
            <SideNavSection title="Appearance" isHeaderHidden>
              <ThemeModeToggle />
            </SideNavSection>
          }
        >
          {NAV_SECTIONS.map((section) => (
            <SideNavSection key={section.title} title={section.title} isHeaderHidden>
              {section.items.map((item) => (
                <SideNavItem
                  key={item.route}
                  label={item.label}
                  icon={item.icon}
                  href={item.route}
                  onClick={navigate(item.route)}
                  isSelected={route === item.route}
                  endContent={
                    item.badge ? <Badge variant="neutral" label={item.badge} /> : undefined
                  }
                />
              ))}
            </SideNavSection>
          ))}
          <Divider />
          <SideNavSection title="Account" isHeaderHidden>
            <AccountPanel />
            <SideNavItem
              label="Chyme home"
              icon={<ArrowLeftIcon size={20} aria-hidden />}
              href="/"
              onClick={(event: MouseEvent) => {
                event.preventDefault();
                onOpenLanding();
              }}
            />
          </SideNavSection>
        </SideNav>
      }
    >
      <Suspense fallback={<PageFallback />}>{renderRoute(route, onNavigate)}</Suspense>
    </AppShell>
  );
}

function PageFallback() {
  return (
    <div
      role="status"
      aria-label="Loading page"
      className="flex min-h-[20rem] items-center justify-center"
    >
      <span className="size-6 animate-spin rounded-full border-2 border-[var(--color-border-emphasized)] border-t-[var(--color-accent)]" />
    </div>
  );
}

function renderRoute(route: AppRoute, onNavigate: (path: AppRoute) => void) {
  const content = (() => {
    switch (route) {
      // The chat wants the whole height of the shell; the rest scroll naturally.
      case '/app/chat':
        return (
          <Layout
            height="fill"
            contentWidth={1100}
            content={
              <LayoutContent padding={6} isScrollable={false}>
                <ChatPage onNavigate={onNavigate} />
              </LayoutContent>
            }
          />
        );
      case '/app':
        return (
          <Layout
            height="fill"
            contentWidth={1180}
            content={
              <LayoutContent padding={6}>
                <OverviewPage onNavigate={onNavigate} />
              </LayoutContent>
            }
          />
        );
      case '/app/vault':
        return (
          <Layout
            height="auto"
            contentWidth={1100}
            content={
              <LayoutContent padding={6}>
                <VaultPage onNavigate={onNavigate} />
              </LayoutContent>
            }
          />
        );
      case '/app/tools':
        return (
          <Layout
            height="auto"
            contentWidth={1180}
            content={
              <LayoutContent padding={6}>
                <ToolsPage onNavigate={onNavigate} />
              </LayoutContent>
            }
          />
        );
      case '/app/models':
        return (
          <Layout
            height="auto"
            contentWidth={1180}
            content={
              <LayoutContent padding={6}>
                <ModelsPage onNavigate={onNavigate} />
              </LayoutContent>
            }
          />
        );
      case '/app/insights':
        return (
          <Layout
            height="auto"
            contentWidth={1180}
            content={
              <LayoutContent padding={6}>
                <InsightsPage onNavigate={onNavigate} />
              </LayoutContent>
            }
          />
        );
      case '/app/keys':
        return (
          <Layout
            height="auto"
            contentWidth={1100}
            content={
              <LayoutContent padding={6}>
                <ApiKeysPage onNavigate={onNavigate} />
              </LayoutContent>
            }
          />
        );
      default:
        return <OverviewPage onNavigate={onNavigate} />;
    }
  })();

  return content;
}
