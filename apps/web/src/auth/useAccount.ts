/**
 * The signed-in account.
 *
 * The hook reads the Ace ID session, exchanges its access token for the
 * Chyme account, and keeps the two together: the account is only shown while
 * it belongs to the token that is currently in use.
 */

import { useAceIDSession } from 'ace-id-sdk/react';
import { useEffect, useState } from 'react';

import { getAccount, type AccountResponse } from '../lib/api';

interface AccountOutcome {
  token: string;
  account: AccountResponse | null;
}

/**
 * useAccount loads the Chyme account of the signed-in developer.
 */
export function useAccount(): { account: AccountResponse | null; loading: boolean } {
  const { session } = useAceIDSession();
  const token = session?.tokens.accessToken ?? null;
  const [outcome, setOutcome] = useState<AccountOutcome | null>(null);

  useEffect(() => {
    if (token === null) {
      return;
    }
    let cancelled = false;

    void getAccount(token)
      .then((account) => {
        if (!cancelled) {
          setOutcome({ token, account });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOutcome({ token, account: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const account = outcome !== null && outcome.token === token ? outcome.account : null;
  const loading = token !== null && (outcome === null || outcome.token !== token);
  return { account, loading };
}
