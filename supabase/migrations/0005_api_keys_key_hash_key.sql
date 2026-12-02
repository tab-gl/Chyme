-- 0005_api_keys_key_hash_key.sql
--
-- This migration corresponds to the `api_keys_key_hash_key` migration applied
-- to the live `chyme` project (version 20261201134723). It was authored and
-- applied in the same change; the file is kept in the repository so the
-- schema can be rebuilt from here. It is additive and idempotent.
--
-- The developer-key lookup path authenticates every API request with
--
--     SELECT … FROM api_keys WHERE key_hash = $1
--
-- `key_hash` is the HMAC-SHA256 of the presented key under the key-encryption
-- key. It is the only high-entropy value looked up on that path, and until
-- now it had no index and no uniqueness guarantee: every authenticated
-- request was a sequential scan, and two rows could in principle carry the
-- same hash.
--
-- This migration adds the unique index. It is additive and touches no data;
-- 192-bit codes cannot collide in practice, so the build cannot fail on
-- existing rows.

create unique index if not exists api_keys_key_hash_uidx
  on public.api_keys (key_hash);
