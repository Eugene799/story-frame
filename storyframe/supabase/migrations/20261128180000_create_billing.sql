-- Phase 15: subscription state, fake/provider checkout sessions, and webhook
-- idempotency. Browser sessions never read these server-owned rows directly;
-- the billing routes return a narrow public projection.
--
-- Included allowances remain provisional until Phase 14 measures full
-- workflows. The plan catalog itself is server configuration; these rows record
-- the selected plan, period, seats, and provider identifiers only.

create table if not exists public.billing_subscriptions (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  plan_id text not null check (plan_id in ('creator', 'pro', 'studio')),
  term text not null check (term in ('month', 'year')),
  status text not null check (status in ('active', 'past_due', 'canceled')),
  seats integer not null check (seats >= 1 and seats <= 10000),
  current_period_start timestamptz not null,
  current_period_end timestamptz not null,
  cancel_at_period_end boolean not null default false,
  provider text not null check (char_length(provider) between 1 and 64),
  provider_customer_id text check (provider_customer_id is null or char_length(provider_customer_id) <= 300),
  provider_subscription_id text check (provider_subscription_id is null or char_length(provider_subscription_id) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists billing_subscriptions_provider_subscription_key
  on public.billing_subscriptions (provider_subscription_id)
  where provider_subscription_id is not null;

alter table public.billing_subscriptions enable row level security;
revoke all on public.billing_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.billing_subscriptions to service_role;

create table if not exists public.billing_checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  plan_id text not null check (plan_id in ('creator', 'pro', 'studio')),
  term text not null check (term in ('month', 'year')),
  seats integer not null check (seats >= 1 and seats <= 10000),
  amount_usd numeric(12, 2) not null check (amount_usd >= 0),
  status text not null default 'pending' check (status in ('pending', 'completed', 'expired')),
  provider text not null check (char_length(provider) between 1 and 64),
  provider_session_id text not null check (char_length(provider_session_id) between 1 and 300),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create unique index if not exists billing_checkout_idempotency_key
  on public.billing_checkout_sessions (owner_id, idempotency_key);

create unique index if not exists billing_checkout_provider_session_key
  on public.billing_checkout_sessions (provider_session_id);

create index if not exists billing_checkout_owner_created_idx
  on public.billing_checkout_sessions (owner_id, created_at desc);

alter table public.billing_checkout_sessions enable row level security;
revoke all on public.billing_checkout_sessions from anon, authenticated;
grant select, insert, update on public.billing_checkout_sessions to service_role;

create table if not exists public.billing_events (
  id uuid primary key default gen_random_uuid(),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 300),
  event_type text not null check (char_length(event_type) between 1 and 120),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create unique index if not exists billing_events_provider_event_key
  on public.billing_events (provider_event_id);

alter table public.billing_events enable row level security;
revoke all on public.billing_events from anon, authenticated;
grant select, insert, update on public.billing_events to service_role;

-- A plan can be changed only by a verified server webhook. The application
-- re-reads the event id before processing and records the processed marker
-- after the state transition, so provider retries are acknowledged without a
-- second entitlement grant.
