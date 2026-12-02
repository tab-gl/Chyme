/**
 * The sign-in gate for the workspace's data pages.
 *
 * Chyme is a public OIDC client, and every page that talks to a protected
 * route needs the verified Ace ID session. This boundary renders exactly
 * one of three states — the page with its token, a sign-in invitation, or
 * the configuration notice — so no page has to re-implement the branch.
 */

import { useAceIDActions, useAceIDSession } from 'ace-id-sdk/react';
import type { ReactNode } from 'react';

import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/Stack';

import { FingerprintIcon } from '@solar-icons/react/bold/fingerprint';

import { isAceIdConfigured } from '../auth/aceId';

interface RequireAuthProps {
  /** The page, rendered with the access token once a session exists. */
  children: (token: string) => ReactNode;
  /** What the page is for, used in the sign-in invitation. */
  purpose: string;
}

/**
 * RequireAuth renders the protected page or the state that precedes it.
 */
export function RequireAuth({ children, purpose }: RequireAuthProps) {
  if (!isAceIdConfigured()) {
    return (
      <Card padding={6}>
        <EmptyState
          icon={<FingerprintIcon size={28} aria-hidden />}
          title="Sign-in is not configured yet"
          description={`This deployment has no Ace ID client id, so ${purpose} stays locked. Set VITE_ACE_ID_CLIENT_ID in the frontend environment and the matching id on the API to enable it.`}
          headingLevel={2}
        />
      </Card>
    );
  }
  return <ConfiguredGate purpose={purpose}>{children}</ConfiguredGate>;
}

function ConfiguredGate({ children, purpose }: RequireAuthProps) {
  const { session, status } = useAceIDSession();
  const { signIn } = useAceIDActions();
  const token = session?.tokens.accessToken ?? null;

  if (status === 'loading') {
    return (
      <Card padding={6}>
        <VStack gap={3} hAlign="center">
          <Spinner size="md" aria-label="Checking your session" />
          <Text type="supporting" color="secondary">
            Checking your Chyme session…
          </Text>
        </VStack>
      </Card>
    );
  }

  if (!token) {
    return (
      <Card padding={6}>
        <EmptyState
          icon={<FingerprintIcon size={28} aria-hidden />}
          title="Sign in to continue"
          description={`${purpose} is only visible to the account that owns the data. Sign in with Ace ID and this page wakes up.`}
          headingLevel={2}
          actions={
            <Button
              label="Sign in with Ace ID"
              variant="primary"
              icon={<FingerprintIcon size={18} aria-hidden />}
              clickAction={() => signIn({ returnTo: window.location.pathname })}
            />
          }
        />
      </Card>
    );
  }

  return <>{children(token)}</>;
}
