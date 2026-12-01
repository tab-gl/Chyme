/**
 * The account panel.
 *
 * It shows who is signed in and offers the one action that belongs to it:
 * signing in or signing out. Everything it displays comes from the verified
 * Ace ID session or from the Chyme account the API resolved for it.
 */

import { useAceIDActions, useAceIDSession } from 'ace-id-sdk/react';

import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';

import { LogoutIcon } from '@solar-icons/react/bold/logout';
import { FingerprintIcon } from '@solar-icons/react/bold/fingerprint';

import { isAceIdConfigured } from '../auth/aceId';
import { useAccount } from '../auth/useAccount';

/**
 * AccountPanel renders the signed-in account and its actions.
 *
 * The component is split in two so the Ace ID hooks are only used when the
 * identity provider is actually configured: without a client id there is no
 * session to read, and the SDK throws when its hooks are used outside a
 * provider.
 */
export function AccountPanel() {
  if (!isAceIdConfigured()) {
    return <UnconfiguredAccount />;
  }
  return <SignedInAccount />;
}

/**
 * UnconfiguredAccount explains that sign-in is not available yet.
 */
function UnconfiguredAccount() {
  return (
    <VStack gap={2}>
      <Text type="label">Ace ID</Text>
      <Text type="supporting" color="secondary">
        No Ace ID client id is configured. Set VITE_ACE_ID_CLIENT_ID to enable sign-in.
      </Text>
    </VStack>
  );
}

/**
 * SignedInAccount shows the session and the Chyme account behind it.
 */
function SignedInAccount() {
  const { user, isAuthenticated, status } = useAceIDSession();
  const { signIn, signOut } = useAceIDActions();
  const { account, loading } = useAccount();

  if (status === 'loading') {
    return (
      <VStack gap={2}>
        <Text type="label">Account</Text>
        <Text type="supporting" color="secondary">
          Checking your session…
        </Text>
      </VStack>
    );
  }

  if (!isAuthenticated || user === null) {
    return (
      <VStack gap={2}>
        <Text type="label">Account</Text>
        <Button
          label="Sign in with Ace ID"
          variant="secondary"
          size="sm"
          icon={<FingerprintIcon size={18} aria-hidden />}
          clickAction={() => signIn({ returnTo: window.location.pathname })}
        />
      </VStack>
    );
  }

  const name =
    account?.user.display_name || user.name || user.preferredUsername || 'Ace ID developer';
  const email = account?.user.email || user.email || '';
  const avatarUrl = account?.user.avatar_url || user.picture || '';

  return (
    <VStack gap={3}>
      <Text type="label">Account</Text>
      <HStack gap={2} vAlign="center">
        <Avatar name={name} {...(avatarUrl ? { src: avatarUrl } : {})} size="sm" alt="" />
        <VStack gap={0}>
          <Text type="body">{name}</Text>
          {email ? (
            <Text type="supporting" color="secondary">
              {email}
            </Text>
          ) : null}
        </VStack>
      </HStack>
      {loading ? (
        <Text type="supporting" color="secondary">
          Loading your Chyme account…
        </Text>
      ) : null}
      <Button
        label="Sign out"
        variant="ghost"
        size="sm"
        icon={<LogoutIcon size={18} aria-hidden />}
        clickAction={() => signOut()}
      />
    </VStack>
  );
}
