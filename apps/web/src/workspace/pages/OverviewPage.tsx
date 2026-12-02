/**
 * The workspace overview: who owns this, what is live, and the one number
 * that proves the front door works.
 */

import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { ChatDotsIcon } from '@solar-icons/react/bold/chat-dots';
import { GraphIcon } from '@solar-icons/react/bold/graph';
import { KeyIcon } from '@solar-icons/react/bold/key';
import { ServerIcon } from '@solar-icons/react/bold/server';
import { MagicWandIcon } from '@solar-icons/react/bold/magic-wand';
import { ShieldCheckIcon } from '@solar-icons/react/bold/shield-check';

import { BackendStatus } from '../../components/BackendStatus';
import { ModelRegistry } from '../../components/ModelRegistry';
import { ChymeWordmark } from '../../brand/ChymeWordmark';
import type { ReactNode } from 'react';

import type { AppRoute } from '../../app/router';

const MODULES: ReadonlyArray<{
  name: string;
  description: string;
  route: AppRoute;
  status: 'Live' | 'Soon';
  icon: ReactNode;
}> = [
  {
    name: 'Chyme Chat',
    description: 'One conversation across every provider you have connected, with failover.',
    route: '/app/chat',
    status: 'Live',
    icon: <ChatDotsIcon size={20} aria-hidden />,
  },
  {
    name: 'Chyme Vault',
    description:
      'Connect, list, and revoke provider credentials. Plaintext never leaves the server.',
    route: '/app/vault',
    status: 'Live',
    icon: <ShieldCheckIcon size={20} aria-hidden />,
  },
  {
    name: 'Tools & skills',
    description: 'The endpoints a model may call, and the instructions that frame a conversation.',
    route: '/app/tools',
    status: 'Live',
    icon: <MagicWandIcon size={20} aria-hidden />,
  },
  {
    name: 'Chyme Insights',
    description: 'Request counts, latency, provider errors, and cost estimates.',
    route: '/app/insights',
    status: 'Live',
    icon: <GraphIcon size={20} aria-hidden />,
  },
  {
    name: 'Chyme API keys',
    description: 'Issue and revoke the developer key that stands in for your provider keys.',
    route: '/app/keys',
    status: 'Live',
    icon: <KeyIcon size={20} aria-hidden />,
  },
  {
    name: 'Models',
    description: 'Every provider and published price Chyme knows about, with provenance.',
    route: '/app/models',
    status: 'Live',
    icon: <ServerIcon size={20} aria-hidden />,
  },
];

interface OverviewPageProps {
  /** Navigate to another page of the workspace. */
  onNavigate: (path: AppRoute) => void;
}

/**
 * OverviewPage is the workspace home.
 */
export function OverviewPage({ onNavigate }: OverviewPageProps) {
  return (
    <Layout
      height="fill"
      contentWidth={960}
      content={
        <LayoutContent padding={6}>
          <VStack gap={6}>
            <VStack gap={2}>
              <HStack gap={3} vAlign="center">
                <ChymeWordmark isMarkOnly />
                <Badge variant="neutral" label="Beta" />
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
                  <button
                    key={module.name}
                    type="button"
                    onClick={() => onNavigate(module.route)}
                    className="group rounded-[var(--radius-container)] text-left outline-none transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]"
                  >
                    <Card padding={4} height="100%" elevation="low">
                      <VStack gap={2} className="h-full">
                        <HStack gap={2} vAlign="center">
                          {module.icon}
                          <Text type="label">{module.name}</Text>
                        </HStack>
                        <Text type="supporting" color="secondary">
                          {module.description}
                        </Text>
                        <HStack gap={2} vAlign="center">
                          <Badge
                            variant={module.status === 'Live' ? 'success' : 'neutral'}
                            label={module.status}
                          />
                        </HStack>
                      </VStack>
                    </Card>
                  </button>
                ))}
              </div>
            </VStack>

            <ModelRegistry />
          </VStack>
        </LayoutContent>
      }
    />
  );
}
