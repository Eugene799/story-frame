-- A duplicate checkout, or a checkout that completes while account deletion is
-- closing sessions, can create a provider subscription that is intentionally
-- cancelled without a billing_subscriptions row. Record that decision so the
-- provider's later subscription events (including the eventual deletion) are
-- acknowledged instead of retried forever while the account still exists.
--
-- These rows carry provider identifiers only. They are operational metadata,
-- not account content, so they have no auth.users foreign key and are not part
-- of the account export.

create table if not exists public.billing_orphaned_subscriptions (
  provider text not null check (char_length(provider) between 1 and 64),
  provider_subscription_id text not null check (char_length(provider_subscription_id) between 1 and 300),
  reason text not null check (char_length(reason) between 1 and 120),
  created_at timestamptz not null default now(),
  primary key (provider, provider_subscription_id)
);

alter table public.billing_orphaned_subscriptions enable row level security;
revoke all on public.billing_orphaned_subscriptions from anon, authenticated;
grant select, insert on public.billing_orphaned_subscriptions to service_role;
