-- Chyme — tools and skills.
--
-- Authored in Phase 3 for Chyme Chat, alongside the encrypted credential
-- store that already exists in `provider_credentials`.
--
-- A tool is something the model may call. It is either run by Chyme,
-- against an endpoint the developer owns, or run by the developer's own
-- client. A skill is a named block of guidance that frames a conversation.
--
-- As with every other Chyme table, Row Level Security is enabled with no
-- client-facing policy: the Go API resolves the owner from the verified
-- Ace ID identity and is the only writer.

create table public.tools (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users (id) on delete cascade,
  name        text not null,
  description text not null default '',
  parameters  jsonb not null default '{}'::jsonb,
  execution   text not null default 'client',
  endpoint    text,
  method      text not null default 'POST',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, name)
);

create table public.skills (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.users (id) on delete cascade,
  name         text not null,
  description  text not null default '',
  instructions text not null default '',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (user_id, name)
);

create index tools_user_idx on public.tools (user_id);
create index skills_user_idx on public.skills (user_id);

alter table public.tools enable row level security;
alter table public.skills enable row level security;
