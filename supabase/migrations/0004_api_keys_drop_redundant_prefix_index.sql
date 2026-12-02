-- 0004_api_keys_drop_redundant_prefix_index.sql
--
-- This migration corresponds to the `api_keys_drop_redundant_prefix_index`
-- migration that was applied to the live `chyme` project (version
-- 20261201074443). The file is reconstructed from the live schema so that the
-- repository alone can rebuild it. It is idempotent; do not apply it again to
-- the live project.
--
-- What it did: dropped the standalone non-unique index on `prefix`, which the
-- UNIQUE index `api_keys_prefix_key` from 0003 made redundant. The constraint
-- itself is kept — uniqueness of the visible key head is a property the
-- issuer relies on.

drop index if exists public.api_keys_prefix_idx;
