/**
 * The OAuth callback route.
 *
 * The Ace ID SDK performs the whole exchange: it validates the state and the
 * nonce, exchanges the authorization code with the code verifier, and
 * verifies the ID token against the provider's published keys. This component
 * only waits for the outcome and moves the browser on.
 */

import { useAceIDActions } from 'ace-id-sdk/react';
import { useEffect, useState } from 'react';

import { Heading, Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/Stack';

import { ChymeLogo } from '../brand/ChymeWordmark';

/**
 * AuthCallback finishes the sign-in and returns to the application.
 */
export function AuthCallback() {
  const { handleCallback } = useAceIDActions();
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void handleCallback()
      .then((result) => {
        if (cancelled) {
          return;
        }
        // The SDK validated that the target is on this origin.
        const target = result.returnTo ?? '/';
        window.location.replace(target);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setFailure(error instanceof Error ? error.message : 'The sign-in could not be completed.');
      });

    return () => {
      cancelled = true;
    };
  }, [handleCallback]);

  if (failure !== null) {
    return (
      <VStack gap={4} padding={6} align="center">
        <ChymeLogo height={32} alt="" />
        <Heading level={2} type="display-3">
          Sign-in failed
        </Heading>
        <Text type="body" color="secondary">
          {failure}
        </Text>
        <Text type="supporting" color="secondary">
          Return to the application and try signing in again.
        </Text>
      </VStack>
    );
  }

  return (
    <VStack gap={4} padding={6} align="center">
      <ChymeLogo height={32} alt="" />
      <Heading level={2} type="display-3">
        Signing you in
      </Heading>
      <Text type="body" color="secondary">
        Verifying your Ace ID session…
      </Text>
    </VStack>
  );
}
