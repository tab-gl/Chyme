/**
 * The developer API keys, as an authentication path.
 *
 * A developer key (issued by POST /v1/apikeys) works as a bearer credential
 * on every route the Ace ID token works on. Validation is entirely
 * server-side: the key is hashed and looked up, the record is checked for
 * revocation and expiry, and the owner is loaded from the database. No
 * claim inside the key is trusted, because a key carries no claims — it
 * carries an unguessable secret.
 */

import type { Keyring } from '../crypto/envelope';
import type { Supabase } from '../store/supabase';
import type { User } from '../store/types';
import { apiKeyByHash, touchAPIKeyLastUsed, userByID } from '../store/apikeys';
import { ErrNotFound } from '../store/types';
import { KeyRejected, type APIKeyResolver } from './index';

/** Authenticates developer keys against the database. */
export class KeyResolver implements APIKeyResolver {
  constructor(
    private readonly keyring: Keyring,
    private readonly database: Supabase,
  ) {}

  async resolveAPIKey(rawKey: string): Promise<User> {
    const hash = await this.keyring.developerKeyHash(rawKey);

    let key;
    try {
      key = await apiKeyByHash(this.database, hash);
    } catch (error) {
      if (error === ErrNotFound) {
        throw new KeyRejected();
      }
      throw error;
    }
    if (key.isRevoked) throw new KeyRejected();
    if (key.expiresAt && Date.now() >= key.expiresAt.getTime()) {
      throw new KeyRejected();
    }

    // Best-effort bookkeeping: a developer can see that their key works.
    void touchAPIKeyLastUsed(this.database, key.id, new Date());

    return userByID(this.database, key.userID);
  }
}

export const createKeyResolver = (keyring: Keyring, database: Supabase): APIKeyResolver =>
  new KeyResolver(keyring, database);
