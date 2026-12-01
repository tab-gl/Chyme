/**
 * Chyme — application shell.
 *
 * Phase 1 ships the frame, the brand, and the proof that the frontend and the
 * Go API talk to each other. The modules behind the navigation arrive in the
 * following phases.
 */

import { AppShell } from '@astryxdesign/core/AppShell';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { ChatDotsIcon } from '@solar-icons/react/bold/chat-dots';
import { FingerprintIcon } from '@solar-icons/react/bold/fingerprint';
import { GraphIcon } from '@solar-icons/react/bold/graph';
import { KeyIcon } from '@solar-icons/react/bold/key';
import { ServerIcon } from '@solar-icons/react/bold/server';
import { ShieldCheckIcon } from '@solar-icons/react/bold/shield-check';

import { AccountPanel } from './components/AccountPanel';
import { BackendStatus } from './components/BackendStatus';
import { ThemeModeToggle } from './components/ThemeModeToggle';
import { ChymeLogo, ChymeWordmark } from './brand/ChymeWordmark';

const MODULES = [
  {
    name: 'Chyme Chat',
    description:
      'One conversation across every provider, with streaming and side-by-side comparison.',
    icon: <ChatDotsIcon size={20} aria-hidden />,
  },
  {
    name: 'Chyme Vault',
    description:
      'Connect, test, and revoke provider credentials. Plaintext never leaves the server.',
    icon: <ShieldCheckIcon size={20} aria-hidden />,
  },
  {
    name: 'Chyme API',
    description: 'An OpenAI-compatible endpoint over every provider you connect.',
    icon: <ServerIcon size={20} aria-hidden />,
  },
  {
    name: 'Model Registry',
    description: 'Providers, models, context limits, and the capabilities each model actually has.',
    icon: <KeyIcon size={20} aria-hidden />,
  },
  {
    name: 'Chyme Insights',
    description: 'Request counts, latency, provider errors, and cost estimates.',
    icon: <GraphIcon size={20} aria-hidden />,
  },
] as const;

export default function App() {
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
          <SideNavSection title="Workspace" isHeaderHidden>
            <SideNavItem
              label="Overview"
              icon={<FingerprintIcon size={20} aria-hidden />}
              href="#"
              isSelected
            />
            <SideNavItem label="Chat" icon={<ChatDotsIcon size={20} aria-hidden />} href="#" />
            <SideNavItem label="Vault" icon={<ShieldCheckIcon size={20} aria-hidden />} href="#" />
            <SideNavItem label="API keys" icon={<KeyIcon size={20} aria-hidden />} href="#" />
            <SideNavItem label="Models" icon={<ServerIcon size={20} aria-hidden />} href="#" />
            <SideNavItem label="Insights" icon={<GraphIcon size={20} aria-hidden />} href="#" />
          </SideNavSection>
          <Divider />
          <SideNavSection title="Account" isHeaderHidden>
            <AccountPanel />
          </SideNavSection>
        </SideNav>
      }
    >
      <Layout
        height="fill"
        contentWidth={960}
        content={
          <LayoutContent padding={6}>
            <VStack gap={6}>
              <VStack gap={2}>
                <HStack gap={3} vAlign="center">
                  <ChymeWordmark isMarkOnly />
                  <Badge variant="neutral" label="Phase 2 · Identity" />
                </HStack>
                <Heading level={1} type="display-1">
                  Your keys. One interface.
                </Heading>
                <Text type="body" color="secondary">
                  Chyme unifies AI providers behind the credentials you already own — one workspace,
                  one developer API, and one place to manage every integration.
                </Text>
              </VStack>

              <BackendStatus />

              <VStack gap={3}>
                <Text type="label">Modules</Text>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {MODULES.map((module) => (
                    <Card key={module.name} padding={4}>
                      <VStack gap={2}>
                        <HStack gap={2} vAlign="center">
                          {module.icon}
                          <Text type="label">{module.name}</Text>
                        </HStack>
                        <Text type="supporting" color="secondary">
                          {module.description}
                        </Text>
                        <HStack gap={2} vAlign="center">
                          <Badge variant="neutral" label="Planned" />
                        </HStack>
                      </VStack>
                    </Card>
                  ))}
                </div>
              </VStack>
            </VStack>
          </LayoutContent>
        }
      />
    </AppShell>
  );
}
