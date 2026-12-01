-- Chyme — initial schema.
--
-- Authored in Phase 1, applied in Phase 2 once the Supabase project for
-- Chyme is confirmed (see docs/implementation-plan.md, requirement A5).
--
-- The browser never talks to Supabase directly: Row Level Security is enabled
-- with no client grants, and the Go API — which resolves the user from a
-- verified Ace ID token — is the only writer.

create extension if not exists pgcrypto;

-- One row per verified Ace ID identity. `ace_id_sub` is the only identifier
-- the product trusts; email and display name are presentation data.
create table public.users (
  id            uuid primary key default gen_random_uuid(),
  ace_id_sub    text not null unique,
  email         text,
  display_name  text,
  avatar_url    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Provider credentials (BYOK). The provider key is never stored in clear:
-- `ciphertext` is the provider key sealed with AES-256-GCM under a per-record
-- data key, and `wrapped_dek` is that data key wrapped by the key-encryption
-- key held outside the database.
create table public.provider_credentials (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.users (id) on delete cascade,
  provider          text not null,
  label             text not null,
  ciphertext        bytea not null,
  wrapped_dek       bytea not null,
  key_version       text not null,
  nonce             bytea not null,
  fingerprint       text,
  status            text not null default 'unverified',
  last_verified_at  timestamptz,
  last_error        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (user_id, provider, label)
);

-- Developer API keys for the unified endpoint. Only a hash of the key is
-- stored; the plaintext is shown once, at creation.
create table public.api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.users (id) on delete cascade,
  name         text not null,
  prefix       text not null,
  key_hash     text not null,
  scopes       text[] not null default '{}',
  is_revoked   boolean not null default false,
  last_used_at timestamptz,
  expires_at   timestamptz,
  created_at   timestamptz not null default now()
);

create table public.conversations (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references public.users (id) on delete cascade,
  title               text not null default 'New conversation',
  system_instructions text,
  settings            jsonb not null default '{}',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  role            text not null,
  content         jsonb not null,
  provider        text,
  model           text,
  usage           jsonb,
  latency_ms      integer,
  created_at      timestamptz not null default now()
);

-- Usage history for Chyme Insights.
create table public.request_logs (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.users (id) on delete cascade,
  provider          text not null,
  model             text not null,
  surface           text not null,
  status            text not null,
  error_code        text,
  prompt_tokens     integer,
  completion_tokens integer,
  latency_ms        integer,
  estimated_cost    numeric(12, 6),
  created_at        timestamptz not null default now()
);

create index request_logs_user_created_idx on public.request_logs (user_id, created_at desc);
create index messages_conversation_idx on public.messages (conversation_id, created_at);
create index credentials_user_idx on public.provider_credentials (user_id);
create index api_keys_user_idx on public.api_keys (user_id);
create index conversations_user_idx on public.conversations (user_id, updated_at desc);

-- Row Level Security: no client policy grants access. Only the service role
-- (used by the Go API) can read or write; ownership is enforced in the API.
alter table public.users enable row level security;
alter table public.provider_credentials enable row level security;
alter table public.api_keys enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.request_logs enable row level security;
