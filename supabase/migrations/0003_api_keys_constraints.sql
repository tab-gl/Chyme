-- 0003_api_keys_constraints.sql
--
-- This migration corresponds to the `api_keys_constraints` migration that was
-- applied to the live `chyme` project (version 20261201074419). The file is
-- reconstructed from the live schema so that the repository alone can rebuild
-- it. It is idempotent; do not apply it again to the live project.
--
-- What it added:
--   1. UNIQUE (prefix) — the visible key head doubles as an identifier.
--   2. UNIQUE (user_id, name) — one live key per user per name.
--   3. (user_id, created_at) index — the "list my keys, newest last" read.

begin;

create unique index if not exists api_keys_prefix_key
  on public.api_keys (prefix);

create unique index if not exists api_keys_user_name_key
  on public.api_keys (user_id, name);

create index if not exists api_keys_user_created_idx
  on public.api_keys (user_id, created_at);

commit;
