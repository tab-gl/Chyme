/**
 * The authentication gate.
 *
 * It owns the single Ace ID client, decides whether the current URL is the
 * OAuth callback, and gives the application the authenticated session. Every
 * other part of the frontend reads the session from here.
 */

import { AceIDProvider } from 'ace-id-sdk/react';
import type { AID } from 'ace-id-sdk';
import { useState, type ReactNode } from 'react';

import { AuthCallback } from './AuthCallback';
import { ACE_ID_REDIRECT_PATH, createAceIdClient, isAceIdConfigured } from './aceId';

/**
 * isCallbackPath reports whether the browser is on the OAuth callback route.
 */
export function isCallbackPath(pathname: string = window.location.pathname): boolean {
  return pathname === ACE_ID_REDIRECT_PATH || pathname === `${ACE_ID_REDIRECT_PATH}/`;
}

interface AuthGateProps {
  children: ReactNode;
}

/**
 * AuthGate wraps the application in the Ace ID session.
 *
 * When Ace ID is not configured, the children are rendered without a session.
 * The application keeps working in that state — the public endpoints still
 * answer — and the account panel explains what is missing.
 */
export function AuthGate({ children }: AuthGateProps) {
  // The client is built once, during the first render. It performs no
  // network request until a sign-in or a callback asks it to.
  const [client] = useState<AID | null>(() => {
    if (!isAceIdConfigured()) {
      return null;
    }
    try {
      return createAceIdClient();
    } catch {
      // A client that cannot be built leaves the application unauthenticated.
      // The account panel reports the missing configuration.
      return null;
    }
  });

  if (client === null) {
    return <>{children}</>;
  }

  return (
    <AceIDProvider client={client}>{isCallbackPath() ? <AuthCallback /> : children}</AceIDProvider>
  );
}
